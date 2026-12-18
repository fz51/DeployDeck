use russh::client::{self, Handle};
use russh::keys::{load_secret_key, PrivateKeyWithHashAlg};
use russh::{Channel, ChannelMsg};
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::FileAttributes;
use serde::Serialize;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

use crate::error::{CoreError, CoreResult};
use crate::models::Server;
use crate::store::{expand_home, Store};

pub type LogCallback = Arc<dyn Fn(&str) + Send + Sync>;

/// 对单参数执行严格 POSIX 单引号安全转义（确保空格、引号、$、`、分号等字符均按字面传递）
pub fn shell_escape(s: &str) -> String {
    if s.is_empty() {
        return "''".to_string();
    }
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// `shell_escape` 的兼容别名
pub fn shell_quote(s: &str) -> String {
    shell_escape(s)
}

struct ClientHandler;

impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &russh::keys::ssh_key::PublicKey,
    ) -> Result<bool, Self::Error> {
        Ok(true)
    }
}

#[derive(Clone)]
pub struct SshRunner {
    server: Server,
    timeout_sec: u64,
    store: Arc<Store>,
}

pub struct ExecOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

pub struct PtyHandle {
    pub channel: Channel<client::Msg>,
    _handle: Handle<ClientHandler>,
    _jump_handles: Vec<Handle<ClientHandler>>,
}

/// 已建立的 SSH 隧道主连接（支持复用并多路打开 direct-tcpip 转发通道，兼容跳板机）
pub struct SshTunnelSession {
    handle: Handle<ClientHandler>,
    _jump_handles: Vec<Handle<ClientHandler>>,
}

impl SshTunnelSession {
    pub async fn open_direct_tcpip(
        &self,
        remote_host: &str,
        remote_port: u16,
        originator_ip: &str,
        originator_port: u16,
    ) -> CoreResult<Channel<client::Msg>> {
        self.handle
            .channel_open_direct_tcpip(
                remote_host,
                remote_port as u32,
                originator_ip,
                originator_port as u32,
            )
            .await
            .map_err(|e| {
                CoreError::Ssh(format!(
                    "打开 SSH 端口转发通道失败 ({remote_host}:{remote_port}): {e}"
                ))
            })
    }

    pub fn is_closed(&self) -> bool {
        self.handle.is_closed()
    }

    pub async fn disconnect(self) {
        let _ = self
            .handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct RemoteFileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub mode: String,
    pub modified_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SftpListResult {
    pub cwd: String,
    pub entries: Vec<RemoteFileEntry>,
}

impl SshRunner {
    pub fn new(server: Server, timeout_sec: u64, store: Arc<Store>) -> Self {
        Self {
            server,
            timeout_sec: timeout_sec.max(5),
            store,
        }
    }

    pub fn server(&self) -> &Server {
        &self.server
    }

    async fn connect(&self) -> CoreResult<(Handle<ClientHandler>, Vec<Handle<ClientHandler>>)> {
        self.connect_server(&self.server, 0).await
    }

    fn connect_server<'a>(
        &'a self,
        srv: &'a Server,
        depth: u8,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<
                    Output = CoreResult<(Handle<ClientHandler>, Vec<Handle<ClientHandler>>)>,
                > + Send
                + 'a,
        >,
    > {
        Box::pin(async move {
            if depth > 3 {
                return Err(CoreError::Ssh("跳板机嵌套层级超过上限（最多 3 层）".into()));
            }
            let port = if srv.port == 0 { 22 } else { srv.port };
            let mut config = client::Config::default();
            config.keepalive_interval = Some(Duration::from_secs(20));
            config.inactivity_timeout = Some(Duration::from_secs(300));
            let config = Arc::new(config);

            let dur = Duration::from_secs(self.timeout_sec);
            let mut jump_handles = Vec::new();

            let mut handle = if let Some(jump_id) =
                srv.jump_host_id.as_deref().filter(|s| !s.trim().is_empty())
            {
                let jump_srv = self.store.get_server_decrypted(jump_id)?;
                let (jump_handle, mut nested) = self.connect_server(&jump_srv, depth + 1).await?;
                let tcp_chan = timeout(
                    dur,
                    jump_handle.channel_open_direct_tcpip(&srv.host, port as u32, "127.0.0.1", 0),
                )
                .await
                .map_err(|_| CoreError::Ssh(format!("跳板机隧道连接超时 ({}:{})", srv.host, port)))?
                .map_err(|e| CoreError::Ssh(format!("跳板机隧道打开失败: {e}")))?;

                let h = timeout(
                    dur,
                    client::connect_stream(config, tcp_chan.into_stream(), ClientHandler),
                )
                .await
                .map_err(|_| CoreError::Ssh(format!("经跳板机 SSH 握手超时 ({}:{})", srv.host, port)))?
                .map_err(|e| CoreError::Ssh(format!("经跳板机 SSH 握手失败: {e}")))?;

                jump_handles.push(jump_handle);
                jump_handles.append(&mut nested);
                h
            } else {
                timeout(
                    dur,
                    client::connect(config, (srv.host.as_str(), port), ClientHandler),
                )
                .await
                .map_err(|_| CoreError::Ssh(format!("SSH 连接超时 ({}:{})", srv.host, port)))?
                .map_err(|e| CoreError::Ssh(format!("SSH 连接失败 ({}:{}): {e}", srv.host, port)))?
            };

            authenticate(&mut handle, srv).await?;
            Ok((handle, jump_handles))
        })
    }

    /// 在目标主机通过 bash 执行脚本，实时流式回传 stdout / stderr，支持取消
    pub async fn run_script(
        &self,
        script: &str,
        use_sudo: bool,
        cancel: Option<&CancellationToken>,
        log_cb: Option<LogCallback>,
    ) -> CoreResult<ExecOutput> {
        let (handle, _jumps) = self.connect().await?;
        let mut channel = handle
            .channel_open_session()
            .await
            .map_err(|e| CoreError::Ssh(format!("打开 SSH 会话失败: {e}")))?;

        let need_sudo = use_sudo && self.server.use_sudo && self.server.user != "root";
        let (cmd, payload) = if need_sudo {
            if let Some(pw) = self.server.password.as_deref().filter(|p| !p.is_empty()) {
                ("sudo -S -p '' bash -s", format!("{pw}\n{script}\n"))
            } else {
                ("sudo -n bash -s", format!("{script}\n"))
            }
        } else {
            ("bash -s", format!("{script}\n"))
        };

        channel
            .exec(true, cmd)
            .await
            .map_err(|e| CoreError::Ssh(format!("启动远端脚本失败: {e}")))?;
        channel
            .data(payload.as_bytes())
            .await
            .map_err(|e| CoreError::Ssh(format!("写入远端脚本内容失败: {e}")))?;
        let _ = channel.eof().await;

        let mut stdout = String::new();
        let mut stderr = String::new();
        let mut out_line_buf = String::new();
        let mut err_line_buf = String::new();
        let mut exit_code: i32 = 0;

        loop {
            let next_msg = if let Some(tok) = cancel {
                tokio::select! {
                    _ = tok.cancelled() => {
                        let _ = channel.close().await;
                        return Err(CoreError::Ssh("任务已被用户取消".into()));
                    }
                    msg = channel.wait() => msg
                }
            } else {
                channel.wait().await
            };

            let Some(msg) = next_msg else {
                break;
            };
            match msg {
                ChannelMsg::Data { data } => {
                    let chunk = String::from_utf8_lossy(&data);
                    stdout.push_str(&chunk);
                    flush_lines(&chunk, &mut out_line_buf, &log_cb);
                }
                ChannelMsg::ExtendedData { data, .. } => {
                    let chunk = String::from_utf8_lossy(&data);
                    stderr.push_str(&chunk);
                    flush_lines(&chunk, &mut err_line_buf, &log_cb);
                }
                ChannelMsg::ExitStatus { exit_status } => {
                    exit_code = exit_status as i32;
                }
                _ => {}
            }
        }

        if let Some(cb) = &log_cb {
            if !out_line_buf.trim().is_empty() {
                cb(out_line_buf.trim_end());
            }
            if !err_line_buf.trim().is_empty() {
                cb(err_line_buf.trim_end());
            }
        }

        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;

        Ok(ExecOutput {
            exit_code,
            stdout,
            stderr,
        })
    }

    /// 优先以普通用户执行远端脚本；失败且开启 sudo（且非 root）时自动使用 sudo 回退重试
    pub async fn run_script_with_sudo_fallback(&self, script: &str) -> CoreResult<ExecOutput> {
        let out = self.run_script(script, false, None, None).await?;
        if out.exit_code == 0 {
            return Ok(out);
        }
        if self.server.use_sudo && self.server.user != "root" {
            return self.run_script(script, true, None, None).await;
        }
        Ok(out)
    }

    /// 在目标主机执行脚本并将原始二进制 stdout 流式落盘到本地文件（避免大归档占用内存或破坏二进制字节）
    pub async fn run_script_stdout_to_file(
        &self,
        script: &str,
        use_sudo: bool,
        local_out_path: &Path,
    ) -> CoreResult<(i32, u64, String)> {
        if let Some(parent) = local_out_path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        let (handle, _jumps) = self.connect().await?;
        let mut channel = handle
            .channel_open_session()
            .await
            .map_err(|e| CoreError::Ssh(format!("打开 SSH 会话失败: {e}")))?;

        let need_sudo = use_sudo && self.server.use_sudo && self.server.user != "root";
        let (cmd, payload) = if need_sudo {
            if let Some(pw) = self.server.password.as_deref().filter(|p| !p.is_empty()) {
                ("sudo -S -p '' bash -s", format!("{pw}\n{script}\n"))
            } else {
                ("sudo -n bash -s", format!("{script}\n"))
            }
        } else {
            ("bash -s", format!("{script}\n"))
        };

        channel
            .exec(true, cmd)
            .await
            .map_err(|e| CoreError::Ssh(format!("启动远端脚本失败: {e}")))?;
        channel
            .data(payload.as_bytes())
            .await
            .map_err(|e| CoreError::Ssh(format!("写入远端脚本内容失败: {e}")))?;
        let _ = channel.eof().await;

        let mut out_file = tokio::fs::File::create(local_out_path).await?;
        let mut bytes_written: u64 = 0;
        let mut stderr = String::new();
        let mut exit_code: i32 = 0;

        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => {
                    out_file.write_all(&data).await?;
                    bytes_written += data.len() as u64;
                }
                ChannelMsg::ExtendedData { data, .. } => {
                    stderr.push_str(&String::from_utf8_lossy(&data));
                }
                ChannelMsg::ExitStatus { exit_status } => {
                    exit_code = exit_status as i32;
                }
                _ => {}
            }
        }
        out_file.flush().await?;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;

        Ok((exit_code, bytes_written, stderr))
    }

    /// 优先普通用户执行并将二进制 stdout 写入本地文件；失败且开启 sudo 时自动回退重试
    pub async fn run_script_stdout_to_file_with_sudo_fallback(
        &self,
        script: &str,
        local_out_path: &Path,
    ) -> CoreResult<(i32, u64, String)> {
        let res = self
            .run_script_stdout_to_file(script, false, local_out_path)
            .await?;
        if res.0 == 0 {
            return Ok(res);
        }
        if self.server.use_sudo && self.server.user != "root" {
            return self
                .run_script_stdout_to_file(script, true, local_out_path)
                .await;
        }
        Ok(res)
    }

    /// 通过原生 SFTP 直接将本地文件分块流式上传至远端路径（适用于 /tmp 临时归档中转，单连接低内存）
    pub async fn sftp_upload_direct_file(
        &self,
        local_path: &Path,
        remote_path: &str,
    ) -> CoreResult<u64> {
        let mut src = tokio::fs::File::open(local_path).await.map_err(|e| {
            CoreError::BadRequest(format!("无法读取本地文件 ({}): {e}", local_path.display()))
        })?;
        let (handle, _jumps, sftp) = self.open_sftp().await?;
        let mut dst = sftp
            .create(remote_path)
            .await
            .map_err(|e| CoreError::Ssh(format!("创建远端 SFTP 文件失败 ({remote_path}): {e}")))?;

        let mut buf = vec![0u8; 256 * 1024];
        let mut total: u64 = 0;
        loop {
            let n = src.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            dst.write_all(&buf[..n])
                .await
                .map_err(|e| CoreError::Ssh(format!("SFTP 写入失败 ({remote_path}): {e}")))?;
            total += n as u64;
        }
        dst.flush()
            .await
            .map_err(|e| CoreError::Ssh(format!("SFTP flush 失败: {e}")))?;
        let _ = dst.shutdown().await;
        let _ = sftp.close().await;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        Ok(total)
    }

    /// 通过原生 SFTP 上传本地文件到远端指定路径（非 root 自动经 /tmp 中转提权落盘）
    pub async fn upload_file(
        &self,
        local_path: &Path,
        remote_path: &str,
        mode: u32,
        cancel: Option<&CancellationToken>,
        log_cb: Option<LogCallback>,
    ) -> CoreResult<()> {
        let meta = tokio::fs::metadata(local_path).await.map_err(|e| {
            CoreError::BadRequest(format!("无法读取本地文件 ({}): {e}", local_path.display()))
        })?;
        let size_mb = meta.len() as f64 / (1024.0 * 1024.0);
        if let Some(cb) = &log_cb {
            cb(&format!(
                "[SFTP] 上传 {} ({:.2} MB) -> {}",
                local_path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("file"),
                size_mb,
                remote_path
            ));
        }

        let need_sudo = self.server.use_sudo && self.server.user != "root";
        let remote_dir = remote_path
            .rsplit_once('/')
            .map(|(d, _)| if d.is_empty() { "/" } else { d })
            .unwrap_or("/");
        let remote_base = remote_path
            .rsplit_once('/')
            .map(|(_, b)| b)
            .unwrap_or(remote_path);

        if !need_sudo {
            let mkdir_out = self
                .run_script(&format!("mkdir -p {}", shell_quote(remote_dir)), false, cancel, None)
                .await?;
            if mkdir_out.exit_code != 0 {
                return Err(CoreError::Ssh(format!(
                    "创建远端目录失败 ({remote_dir}): {}",
                    mkdir_out.stderr.trim()
                )));
            }
        }

        let staging_path = if need_sudo {
            format!(
                "/tmp/deploydeck_up_{}_{}",
                chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0),
                remote_base
            )
        } else {
            remote_path.to_string()
        };

        let (handle, _jumps) = self.connect().await?;
        let chan = handle
            .channel_open_session()
            .await
            .map_err(|e| CoreError::Ssh(format!("打开 SFTP 通道失败: {e}")))?;
        chan.request_subsystem(true, "sftp")
            .await
            .map_err(|e| CoreError::Ssh(format!("请求 SFTP 子系统失败: {e}")))?;
        let sftp = SftpSession::new(chan.into_stream())
            .await
            .map_err(|e| CoreError::Ssh(format!("初始化 SFTP 会话失败: {e}")))?;

        let mut src = tokio::fs::File::open(local_path).await?;
        let mut dst = sftp
            .create(&staging_path)
            .await
            .map_err(|e| CoreError::Ssh(format!("创建远端 SFTP 文件失败 ({staging_path}): {e}")))?;

        let mut buf = vec![0u8; 256 * 1024];
        loop {
            if let Some(tok) = cancel {
                if tok.is_cancelled() {
                    return Err(CoreError::Ssh("上传已取消".into()));
                }
            }
            let n = src.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            dst.write_all(&buf[..n])
                .await
                .map_err(|e| CoreError::Ssh(format!("SFTP 写入失败: {e}")))?;
        }
        dst.flush()
            .await
            .map_err(|e| CoreError::Ssh(format!("SFTP flush 失败: {e}")))?;
        let _ = dst.shutdown().await;
        let _ = sftp.close().await;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;

        let perm = if mode == 0 { 0o644 } else { mode };
        if need_sudo {
            let mv_script = format!(
                "mkdir -p {} && mv -f {} {} && chmod {:04o} {}",
                shell_quote(remote_dir),
                shell_quote(&staging_path),
                shell_quote(remote_path),
                perm,
                shell_quote(remote_path)
            );
            let out = self.run_script(&mv_script, true, cancel, None).await?;
            if out.exit_code != 0 {
                return Err(CoreError::Ssh(format!(
                    "远端提权落盘失败: {} {}",
                    out.stderr.trim(),
                    out.stdout.trim()
                )));
            }
        } else {
            let _ = self
                .run_script(
                    &format!("chmod {:04o} {}", perm, shell_quote(remote_path)),
                    false,
                    cancel,
                    None,
                )
                .await;
        }
        Ok(())
    }

    /// 上传文本内容到远端文件（overwrite=false 时保留远端已有文件）
    pub async fn upload_text(
        &self,
        content: &str,
        remote_path: &str,
        mode: u32,
        overwrite: bool,
        cancel: Option<&CancellationToken>,
    ) -> CoreResult<()> {
        if !overwrite {
            let check = self
                .run_script(&format!("test -f {}", shell_quote(remote_path)), true, cancel, None)
                .await?;
            if check.exit_code == 0 {
                return Ok(());
            }
        }
        let tmp_path = std::env::temp_dir().join(format!(
            "deploydeck_txt_{}.tmp",
            uuid::Uuid::new_v4().simple()
        ));
        tokio::fs::write(&tmp_path, content.as_bytes()).await?;
        let res = self
            .upload_file(&tmp_path, remote_path, mode, cancel, None)
            .await;
        let _ = tokio::fs::remove_file(&tmp_path).await;
        res
    }

    /// 打开交互式应急 SSH PTY 会话
    pub async fn open_pty(&self, cols: u32, rows: u32) -> CoreResult<PtyHandle> {
        let (handle, jumps) = self.connect().await?;
        let channel = handle
            .channel_open_session()
            .await
            .map_err(|e| CoreError::Ssh(format!("打开 PTY 通道失败: {e}")))?;
        channel
            .request_pty(
                true,
                "xterm-256color",
                cols.max(40),
                rows.max(12),
                0,
                0,
                &[],
            )
            .await
            .map_err(|e| CoreError::Ssh(format!("请求 PTY 失败: {e}")))?;
        channel
            .request_shell(true)
            .await
            .map_err(|e| CoreError::Ssh(format!("启动远端 Shell 失败: {e}")))?;

        Ok(PtyHandle {
            channel,
            _handle: handle,
            _jump_handles: jumps,
        })
    }

    /// 建立用于 SSH 本地端口转发（direct-tcpip）的长连接会话
    pub async fn open_tunnel_session(&self) -> CoreResult<SshTunnelSession> {
        let (handle, jumps) = self.connect().await?;
        Ok(SshTunnelSession {
            handle,
            _jump_handles: jumps,
        })
    }

    async fn open_sftp(
        &self,
    ) -> CoreResult<(Handle<ClientHandler>, Vec<Handle<ClientHandler>>, SftpSession)> {
        let (handle, jumps) = self.connect().await?;
        let chan = handle
            .channel_open_session()
            .await
            .map_err(|e| CoreError::Ssh(format!("打开 SFTP 通道失败: {e}")))?;
        chan.request_subsystem(true, "sftp")
            .await
            .map_err(|e| CoreError::Ssh(format!("请求 SFTP 子系统失败: {e}")))?;
        let sftp = SftpSession::new(chan.into_stream())
            .await
            .map_err(|e| CoreError::Ssh(format!("初始化 SFTP 会话失败: {e}")))?;
        Ok((handle, jumps, sftp))
    }

    /// 列出远端 SFTP 目录（HexHub 风格远程文件管理器）
    pub async fn sftp_list_dir(&self, path: &str) -> CoreResult<SftpListResult> {
        let (handle, _jumps, sftp) = self.open_sftp().await?;
        let req_path = if path.trim().is_empty() || path.trim() == "~" {
            "."
        } else {
            path.trim()
        };
        let cwd = sftp
            .canonicalize(req_path)
            .await
            .unwrap_or_else(|_| req_path.to_string());
        let rd = sftp
            .read_dir(&cwd)
            .await
            .map_err(|e| CoreError::Ssh(format!("读取远端目录失败 ({cwd}): {e}")))?;

        let mut entries = Vec::new();
        for item in rd {
            let meta = item.metadata();
            let ftype = item.file_type();
            let perm_bits = meta.permissions.unwrap_or(0) & 0o777;
            let modified_at = meta
                .mtime
                .and_then(|ts| chrono::DateTime::from_timestamp(ts as i64, 0))
                .map(|dt| {
                    dt.with_timezone(&chrono::Local)
                        .format("%Y-%m-%d %H:%M")
                        .to_string()
                })
                .unwrap_or_default();
            entries.push(RemoteFileEntry {
                name: item.file_name(),
                path: item.path(),
                is_dir: ftype.is_dir(),
                is_symlink: ftype.is_symlink(),
                size: meta.len(),
                mode: format!("{perm_bits:04o}"),
                modified_at,
            });
        }
        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        let _ = sftp.close().await;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        Ok(SftpListResult { cwd, entries })
    }

    /// 读取远端文本文件（供在线查看与编辑配置）
    pub async fn sftp_read_text(&self, remote_path: &str, max_bytes: usize) -> CoreResult<String> {
        let (handle, _jumps, sftp) = self.open_sftp().await?;
        let mut f = sftp
            .open(remote_path)
            .await
            .map_err(|e| CoreError::Ssh(format!("打开远端文件失败 ({remote_path}): {e}")))?;
        let mut buf = Vec::new();
        let mut chunk = vec![0u8; 64 * 1024];
        loop {
            let n = f
                .read(&mut chunk)
                .await
                .map_err(|e| CoreError::Ssh(format!("读取远端文件失败: {e}")))?;
            if n == 0 {
                break;
            }
            if buf.len() + n > max_bytes {
                let _ = sftp.close().await;
                let _ = handle
                    .disconnect(russh::Disconnect::ByApplication, "", "en")
                    .await;
                return Err(CoreError::BadRequest(format!(
                    "文件体积超过在线编辑限制（{} KB），请使用下载功能",
                    max_bytes / 1024
                )));
            }
            buf.extend_from_slice(&chunk[..n]);
        }
        let _ = sftp.close().await;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        String::from_utf8(buf)
            .map_err(|_| CoreError::BadRequest("该文件包含二进制内容，不支持作为文本在线编辑".into()))
    }

    /// 保存远端文本文件（支持自动 sudo 提权回退）
    pub async fn sftp_write_text(&self, remote_path: &str, content: &str) -> CoreResult<()> {
        let (handle, _jumps, sftp) = self.open_sftp().await?;
        let direct = sftp.write(remote_path, content.as_bytes()).await;
        let _ = sftp.close().await;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        if direct.is_ok() {
            return Ok(());
        }
        if self.server.use_sudo && self.server.user != "root" {
            return self.upload_text(content, remote_path, 0o644, true, None).await;
        }
        Err(CoreError::Ssh(format!(
            "写入远端文件失败 ({remote_path}): {}",
            direct.unwrap_err()
        )))
    }

    /// 通过 SFTP 下载远端文件到本地路径（同时读取文件权限位，权限不足时自动回退 sudo cat）
    pub async fn sftp_download_file_with_mode(
        &self,
        remote_path: &str,
        local_path: &Path,
    ) -> CoreResult<(u64, Option<u32>)> {
        if let Some(parent) = local_path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        let (handle, _jumps, sftp) = self.open_sftp().await?;
        let open_res = sftp.open(remote_path).await;
        let mut src = match open_res {
            Ok(f) => f,
            Err(open_err) => {
                let _ = sftp.close().await;
                let _ = handle
                    .disconnect(russh::Disconnect::ByApplication, "", "en")
                    .await;
                if self.server.use_sudo && self.server.user != "root" {
                    let (code, bytes, stderr) = self
                        .run_script_stdout_to_file(
                            &format!("cat -- {}", shell_escape(remote_path)),
                            true,
                            local_path,
                        )
                        .await?;
                    if code == 0 {
                        return Ok((bytes, None));
                    }
                    let _ = tokio::fs::remove_file(local_path).await;
                    return Err(CoreError::Ssh(format!(
                        "读取远端文件失败 ({remote_path}): {}",
                        stderr.trim()
                    )));
                }
                return Err(CoreError::Ssh(format!(
                    "打开远端文件失败 ({remote_path}): {open_err}"
                )));
            }
        };
        let mode = src
            .metadata()
            .await
            .ok()
            .and_then(|m| m.permissions)
            .map(|p| p & 0o777)
            .filter(|&p| p != 0);
        let mut dst = tokio::fs::File::create(local_path).await?;
        let mut buf = vec![0u8; 256 * 1024];
        let mut total: u64 = 0;
        loop {
            let n = src
                .read(&mut buf)
                .await
                .map_err(|e| CoreError::Ssh(format!("SFTP 读取失败: {e}")))?;
            if n == 0 {
                break;
            }
            dst.write_all(&buf[..n]).await?;
            total += n as u64;
        }
        dst.flush().await?;
        let _ = sftp.close().await;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        Ok((total, mode))
    }

    /// 通过 SFTP 下载远端文件到本地路径
    pub async fn sftp_download_file(&self, remote_path: &str, local_path: &Path) -> CoreResult<u64> {
        let (bytes, _) = self
            .sftp_download_file_with_mode(remote_path, local_path)
            .await?;
        Ok(bytes)
    }

    /// 创建远端目录
    pub async fn sftp_mkdir(&self, remote_path: &str) -> CoreResult<()> {
        let (handle, _jumps, sftp) = self.open_sftp().await?;
        let res = sftp.create_dir(remote_path).await;
        let _ = sftp.close().await;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        if res.is_ok() {
            return Ok(());
        }
        let out = self
            .run_script(&format!("mkdir -p {}", shell_quote(remote_path)), true, None, None)
            .await?;
        if out.exit_code != 0 {
            return Err(CoreError::Ssh(format!(
                "创建远端目录失败: {}",
                out.stderr.trim()
            )));
        }
        Ok(())
    }

    /// 删除远端文件或目录（目录支持递归删除）
    pub async fn sftp_remove(&self, remote_path: &str, is_dir: bool) -> CoreResult<()> {
        let trimmed = remote_path.trim();
        if trimmed.is_empty() || trimmed == "/" || trimmed == "/*" {
            return Err(CoreError::BadRequest("拒绝删除根目录或空路径".into()));
        }
        if !is_dir {
            let (handle, _jumps, sftp) = self.open_sftp().await?;
            let res = sftp.remove_file(trimmed).await;
            let _ = sftp.close().await;
            let _ = handle
                .disconnect(russh::Disconnect::ByApplication, "", "en")
                .await;
            if res.is_ok() {
                return Ok(());
            }
        }
        let out = self
            .run_script(&format!("rm -rf {}", shell_quote(trimmed)), true, None, None)
            .await?;
        if out.exit_code != 0 {
            return Err(CoreError::Ssh(format!(
                "删除远端路径失败: {}",
                out.stderr.trim()
            )));
        }
        Ok(())
    }

    /// 重命名或移动远端文件/目录
    pub async fn sftp_rename(&self, old_path: &str, new_path: &str) -> CoreResult<()> {
        let (handle, _jumps, sftp) = self.open_sftp().await?;
        let res = sftp.rename(old_path, new_path).await;
        let _ = sftp.close().await;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        if res.is_ok() {
            return Ok(());
        }
        let out = self
            .run_script(
                &format!("mv {} {}", shell_quote(old_path), shell_quote(new_path)),
                true,
                None,
                None,
            )
            .await?;
        if out.exit_code != 0 {
            return Err(CoreError::Ssh(format!(
                "重命名远端路径失败: {}",
                out.stderr.trim()
            )));
        }
        Ok(())
    }

    /// 修改远端文件/目录权限（优先原生 SFTP set_metadata，失败则自动 sudo chmod 回退）
    pub async fn sftp_chmod(&self, remote_path: &str, mode: u32) -> CoreResult<()> {
        let trimmed = remote_path.trim();
        if trimmed.is_empty() {
            return Err(CoreError::BadRequest("远端路径不能为空".into()));
        }
        if mode > 0o7777 {
            return Err(CoreError::BadRequest(format!("非法权限值: {mode:o}")));
        }

        let (handle, _jumps, sftp) = self.open_sftp().await?;
        let attrs = FileAttributes {
            permissions: Some(mode),
            ..Default::default()
        };
        let res = sftp.set_metadata(trimmed, attrs).await;
        let _ = sftp.close().await;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        if res.is_ok() {
            return Ok(());
        }

        let out = self
            .run_script(
                &format!("chmod {:04o} {}", mode, shell_quote(trimmed)),
                true,
                None,
                None,
            )
            .await?;
        if out.exit_code != 0 {
            return Err(CoreError::Ssh(format!(
                "修改远端权限失败: {}",
                out.stderr.trim()
            )));
        }
        Ok(())
    }

    /// 将原始字节写入远端文件（支持浏览器/Finder 拖拽直传，非 root 自动经 /tmp 提权落盘）
    pub async fn sftp_write_bytes(&self, remote_path: &str, bytes: &[u8]) -> CoreResult<u64> {
        let trimmed = remote_path.trim();
        if trimmed.is_empty() || trimmed == "/" {
            return Err(CoreError::BadRequest("目标远端文件路径非法".into()));
        }

        let (handle, _jumps, sftp) = self.open_sftp().await?;
        let direct_res: Result<(), String> = match sftp.create(trimmed).await {
            Ok(mut dst) => {
                let mut write_err: Option<String> = None;
                for chunk in bytes.chunks(256 * 1024) {
                    if let Err(e) = dst.write_all(chunk).await {
                        write_err = Some(e.to_string());
                        break;
                    }
                }
                if write_err.is_none() {
                    if let Err(e) = dst.flush().await {
                        write_err = Some(e.to_string());
                    }
                }
                let _ = dst.shutdown().await;
                write_err.map(Err).unwrap_or(Ok(()))
            }
            Err(e) => Err(e.to_string()),
        };
        let _ = sftp.close().await;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;

        if direct_res.is_ok() {
            return Ok(bytes.len() as u64);
        }

        let need_sudo = self.server.use_sudo && self.server.user != "root";
        if !need_sudo {
            return Err(CoreError::Ssh(format!(
                "写入远端文件失败 ({trimmed}): {}",
                direct_res.unwrap_err()
            )));
        }

        let remote_dir = trimmed
            .rsplit_once('/')
            .map(|(d, _)| if d.is_empty() { "/" } else { d })
            .unwrap_or("/");
        let remote_base = trimmed
            .rsplit_once('/')
            .map(|(_, b)| b)
            .unwrap_or(trimmed);
        let staging_path = format!(
            "/tmp/deploydeck_raw_{}_{}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0),
            remote_base
        );

        let (handle2, _jumps2, sftp2) = self.open_sftp().await?;
        let mut dst = sftp2
            .create(&staging_path)
            .await
            .map_err(|e| CoreError::Ssh(format!("创建远端临时文件失败 ({staging_path}): {e}")))?;
        for chunk in bytes.chunks(256 * 1024) {
            dst.write_all(chunk)
                .await
                .map_err(|e| CoreError::Ssh(format!("SFTP 写入临时文件失败: {e}")))?;
        }
        dst.flush()
            .await
            .map_err(|e| CoreError::Ssh(format!("SFTP flush 失败: {e}")))?;
        let _ = dst.shutdown().await;
        let _ = sftp2.close().await;
        let _ = handle2
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;

        let mv_script = format!(
            "mkdir -p {} && mv -f {} {} && chmod 0644 {}",
            shell_quote(remote_dir),
            shell_quote(&staging_path),
            shell_quote(trimmed),
            shell_quote(trimmed)
        );
        let out = self.run_script(&mv_script, true, None, None).await?;
        if out.exit_code != 0 {
            return Err(CoreError::Ssh(format!(
                "远端提权落盘失败: {} {}",
                out.stderr.trim(),
                out.stdout.trim()
            )));
        }
        Ok(bytes.len() as u64)
    }

    /// 通过 SFTP 读取远端文件原始字节（供跨主机直传或小文件流读取）
    pub async fn sftp_read_bytes(&self, remote_path: &str, max_bytes: usize) -> CoreResult<Vec<u8>> {
        let trimmed = remote_path.trim();
        if trimmed.is_empty() {
            return Err(CoreError::BadRequest("远端文件路径不能为空".into()));
        }
        let (handle, _jumps, sftp) = self.open_sftp().await?;
        let mut f = sftp
            .open(trimmed)
            .await
            .map_err(|e| CoreError::Ssh(format!("打开远端文件失败 ({trimmed}): {e}")))?;
        let mut buf = Vec::new();
        let mut chunk = vec![0u8; 256 * 1024];
        loop {
            let n = f
                .read(&mut chunk)
                .await
                .map_err(|e| CoreError::Ssh(format!("读取远端文件失败: {e}")))?;
            if n == 0 {
                break;
            }
            if max_bytes > 0 && buf.len() + n > max_bytes {
                let _ = sftp.close().await;
                let _ = handle
                    .disconnect(russh::Disconnect::ByApplication, "", "en")
                    .await;
                return Err(CoreError::BadRequest(format!(
                    "文件体积超过限制（{} MB）",
                    (max_bytes / (1024 * 1024)).max(1)
                )));
            }
            buf.extend_from_slice(&chunk[..n]);
        }
        let _ = sftp.close().await;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        Ok(buf)
    }

    /// 创建远端空文件（文件已存在时保持原内容不被清空，失败自动回退 sudo touch）
    pub async fn sftp_create_file(&self, remote_path: &str) -> CoreResult<()> {
        let trimmed = remote_path.trim();
        if trimmed.is_empty() || trimmed == "/" {
            return Err(CoreError::BadRequest("远端文件路径非法".into()));
        }
        let (handle, _jumps, sftp) = self.open_sftp().await?;
        if sftp.try_exists(trimmed).await.unwrap_or(false) {
            let _ = sftp.close().await;
            let _ = handle
                .disconnect(russh::Disconnect::ByApplication, "", "en")
                .await;
            return Ok(());
        }
        let res = match sftp.create(trimmed).await {
            Ok(mut f) => {
                let _ = f.shutdown().await;
                Ok(())
            }
            Err(e) => Err(e),
        };
        let _ = sftp.close().await;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        if res.is_ok() {
            return Ok(());
        }

        let out = self
            .run_script(&format!("touch {}", shell_quote(trimmed)), true, None, None)
            .await?;
        if out.exit_code != 0 {
            return Err(CoreError::Ssh(format!(
                "创建远端文件失败: {}",
                out.stderr.trim()
            )));
        }
        Ok(())
    }
}

async fn try_password_or_kbd_auth(
    handle: &mut Handle<ClientHandler>,
    user: &str,
    pw: &str,
) -> Result<bool, String> {
    match handle.authenticate_password(user, pw).await {
        Ok(auth) if auth.success() => return Ok(true),
        Ok(_) => {}
        Err(e) => return Err(format!("密码认证失败: {e}")),
    }

    // 许多云主机默认启用 keyboard-interactive 而非直接 password
    match handle
        .authenticate_keyboard_interactive_start(user, None::<String>)
        .await
    {
        Ok(mut resp) => {
            for _ in 0..4 {
                match resp {
                    russh::client::KeyboardInteractiveAuthResponse::Success => return Ok(true),
                    russh::client::KeyboardInteractiveAuthResponse::Failure { .. } => {
                        return Ok(false)
                    }
                    russh::client::KeyboardInteractiveAuthResponse::InfoRequest {
                        prompts, ..
                    } => {
                        let answers = vec![pw.to_string(); prompts.len()];
                        match handle
                            .authenticate_keyboard_interactive_respond(answers)
                            .await
                        {
                            Ok(next) => resp = next,
                            Err(e) => return Err(format!("交互式密码认证失败: {e}")),
                        }
                    }
                }
            }
            Ok(false)
        }
        Err(_) => Ok(false),
    }
}

async fn try_key_auth(handle: &mut Handle<ClientHandler>, srv: &Server) -> Result<bool, String> {
    let candidate_path = if !srv.key_path.trim().is_empty() {
        Some(expand_home(&srv.key_path))
    } else {
        ["~/.ssh/id_ed25519", "~/.ssh/id_rsa"]
            .iter()
            .map(|p| expand_home(p))
            .find(|p| p.is_file())
    };
    let Some(kp) = candidate_path else {
        return Err("未找到可用的 SSH 私钥文件".into());
    };
    let secret_key = load_secret_key(&kp, srv.key_passphrase.as_deref())
        .map_err(|e| format!("读取或解析私钥失败 ({}): {e}", kp.display()))?;
    let hash_alg = handle
        .best_supported_rsa_hash()
        .await
        .ok()
        .flatten()
        .flatten();
    let auth = handle
        .authenticate_publickey(
            &srv.user,
            PrivateKeyWithHashAlg::new(Arc::new(secret_key), hash_alg),
        )
        .await
        .map_err(|e| format!("公钥认证失败: {e}"))?;
    if auth.success() {
        Ok(true)
    } else {
        Err(format!("服务器拒绝私钥 ({})", kp.display()))
    }
}

async fn authenticate(handle: &mut Handle<ClientHandler>, srv: &Server) -> CoreResult<()> {
    let mut last_err: String;
    let has_pw = srv
        .password
        .as_deref()
        .filter(|p| !p.is_empty())
        .is_some();

    if srv.auth_type == "password" {
        if let Some(pw) = srv.password.as_deref().filter(|p| !p.is_empty()) {
            match try_password_or_kbd_auth(handle, &srv.user, pw).await {
                Ok(true) => return Ok(()),
                Ok(false) => last_err = "密码认证被服务器拒绝（请检查用户名与密码）".into(),
                Err(e) => last_err = e,
            }
        } else {
            last_err = "当前主机配置为密码认证，但未保存密码".into();
        }
    } else {
        match try_key_auth(handle, srv).await {
            Ok(true) => return Ok(()),
            Ok(false) => last_err = "公钥认证未通过".into(),
            Err(e) => last_err = e,
        }
        if has_pw {
            if let Some(pw) = srv.password.as_deref().filter(|p| !p.is_empty()) {
                match try_password_or_kbd_auth(handle, &srv.user, pw).await {
                    Ok(true) => return Ok(()),
                    Ok(false) => last_err = format!("{last_err}；密码回退亦被拒绝"),
                    Err(e) => last_err = format!("{last_err}；{e}"),
                }
            }
        }
    }

    if last_err.is_empty() {
        last_err = "未提供有效的 SSH 私钥或密码".into();
    }
    Err(CoreError::Ssh(format!(
        "认证失败 ({}@{}): {last_err}",
        srv.user, srv.host
    )))
}

fn flush_lines(chunk: &str, buf: &mut String, cb: &Option<LogCallback>) {
    let Some(cb) = cb else { return };
    buf.push_str(chunk);
    while let Some(pos) = buf.find('\n') {
        let line = buf[..pos].trim_end_matches('\r').to_string();
        buf.drain(..=pos);
        cb(&line);
    }
}
