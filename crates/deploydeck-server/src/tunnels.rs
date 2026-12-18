use chrono::{DateTime, Utc};
use deploydeck_core::{
    error::{CoreError, CoreResult},
    models::TunnelConfig,
    ssh::SshTunnelSession,
    DeployEngine,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::{net::TcpListener, task::JoinHandle};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TunnelInfo {
    pub id: String,
    pub server_id: String,
    pub name: String,
    pub local_host: String,
    pub local_port: u16,
    pub remote_host: String,
    pub remote_port: u16,
    pub active_conns: usize,
    pub status: String, // running | error
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub created_at: DateTime<Utc>,
}

struct ActiveTunnel {
    id: String,
    server_id: String,
    name: String,
    local_host: String,
    local_port: u16,
    remote_host: String,
    remote_port: u16,
    active_conns: Arc<AtomicUsize>,
    status: Arc<Mutex<(String, Option<String>)>>,
    created_at: DateTime<Utc>,
    cancel: CancellationToken,
    handle: JoinHandle<()>,
}

impl ActiveTunnel {
    fn snapshot(&self) -> TunnelInfo {
        let (status, error) = self.status.lock().unwrap().clone();
        TunnelInfo {
            id: self.id.clone(),
            server_id: self.server_id.clone(),
            name: self.name.clone(),
            local_host: self.local_host.clone(),
            local_port: self.local_port,
            remote_host: self.remote_host.clone(),
            remote_port: self.remote_port,
            active_conns: self.active_conns.load(Ordering::Relaxed),
            status,
            error,
            created_at: self.created_at,
        }
    }
}

struct ConnGuard(Arc<AtomicUsize>);

impl ConnGuard {
    fn acquire(counter: Arc<AtomicUsize>) -> Self {
        counter.fetch_add(1, Ordering::Relaxed);
        Self(counter)
    }
}

impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

/// 真实 SSH 本地端口转发（Local Port Forwarding: -L local_host:local_port:remote_host:remote_port）管理器
#[derive(Clone, Default)]
pub struct TunnelManager {
    inner: Arc<Mutex<HashMap<String, ActiveTunnel>>>,
}

impl TunnelManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn list(&self, server_id: Option<&str>) -> Vec<TunnelInfo> {
        let guard = self.inner.lock().unwrap();
        let mut items: Vec<TunnelInfo> = guard
            .values()
            .filter(|t| {
                server_id.map_or(true, |sid| sid.trim().is_empty() || t.server_id == sid)
            })
            .map(ActiveTunnel::snapshot)
            .collect();
        items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        items
    }

    pub async fn start(&self, engine: DeployEngine, cfg: TunnelConfig) -> CoreResult<TunnelInfo> {
        let server_id = cfg.server_id.trim().to_string();
        if server_id.is_empty() {
            return Err(CoreError::BadRequest("缺少服务器 ID".into()));
        }
        if cfg.remote_port == 0 {
            return Err(CoreError::BadRequest("远端目标端口不能为 0".into()));
        }

        let local_host = if cfg.local_host.trim().is_empty() {
            "127.0.0.1".to_string()
        } else {
            cfg.local_host.trim().to_string()
        };
        let remote_host = if cfg.remote_host.trim().is_empty() {
            "127.0.0.1".to_string()
        } else {
            cfg.remote_host.trim().to_string()
        };

        // 先验证并建立 SSH 长连接，确保凭据与网络可达后再占用本地端口
        let runner = engine.ssh_runner(&server_id)?;
        let initial_session = runner.open_tunnel_session().await?;

        let listener = match TcpListener::bind((local_host.as_str(), cfg.local_port)).await {
            Ok(l) => l,
            Err(e) => {
                initial_session.disconnect().await;
                return Err(CoreError::BadRequest(format!(
                    "本地端口绑定失败 ({local_host}:{}): {e}",
                    cfg.local_port
                )));
            }
        };

        let actual_local_port = listener
            .local_addr()
            .map_err(|e| CoreError::Internal(format!("读取本地监听端口失败: {e}")))?
            .port();

        let id = if !cfg.id.trim().is_empty() {
            let candidate = cfg.id.trim().to_string();
            let exists = self.inner.lock().unwrap().contains_key(&candidate);
            if exists {
                format!("tun-{}", &Uuid::new_v4().simple().to_string()[..8])
            } else {
                candidate
            }
        } else {
            format!("tun-{}", &Uuid::new_v4().simple().to_string()[..8])
        };

        let name = if cfg.name.trim().is_empty() {
            format!("{local_host}:{actual_local_port} → {remote_host}:{}", cfg.remote_port)
        } else {
            cfg.name.trim().to_string()
        };

        let created_at = Utc::now();
        let active_conns = Arc::new(AtomicUsize::new(0));
        let status = Arc::new(Mutex::new(("running".to_string(), None::<String>)));
        let cancel = CancellationToken::new();

        let loop_cancel = cancel.clone();
        let loop_conns = active_conns.clone();
        let loop_status = status.clone();
        let loop_remote_host = remote_host.clone();
        let loop_remote_port = cfg.remote_port;
        let loop_id = id.clone();

        let shared_session: Arc<tokio::sync::Mutex<Option<SshTunnelSession>>> =
            Arc::new(tokio::sync::Mutex::new(Some(initial_session)));

        let handle = tokio::spawn(async move {
            loop {
                let accepted = tokio::select! {
                    _ = loop_cancel.cancelled() => {
                        break;
                    }
                    res = listener.accept() => res,
                };

                let (mut tcp_stream, peer_addr) = match accepted {
                    Ok(pair) => pair,
                    Err(err) => {
                        tracing::warn!("tunnel {loop_id} accept error: {err}");
                        if let Ok(mut st) = loop_status.lock() {
                            *st = ("error".into(), Some(format!("接收连接失败: {err}")));
                        }
                        tokio::time::sleep(Duration::from_millis(200)).await;
                        continue;
                    }
                };

                let _ = tcp_stream.set_nodelay(true);
                let conn_conns = loop_conns.clone();
                let conn_status = loop_status.clone();
                let conn_cancel = loop_cancel.clone();
                let conn_session = shared_session.clone();
                let conn_runner = runner.clone();
                let target_host = loop_remote_host.clone();
                let target_port = loop_remote_port;
                let tid = loop_id.clone();

                tokio::spawn(async move {
                    let _guard = ConnGuard::acquire(conn_conns);
                    let peer_ip = peer_addr.ip().to_string();
                    let peer_port = peer_addr.port();

                    let channel = open_or_reconnect_direct_tcpip(
                        &conn_session,
                        &conn_runner,
                        &target_host,
                        target_port,
                        &peer_ip,
                        peer_port,
                    )
                    .await;

                    let channel = match channel {
                        Ok(ch) => {
                            if let Ok(mut st) = conn_status.lock() {
                                if st.0 != "running" || st.1.is_some() {
                                    *st = ("running".into(), None);
                                }
                            }
                            ch
                        }
                        Err(err) => {
                            tracing::warn!(
                                "tunnel {tid} forward {peer_addr} -> {target_host}:{target_port} failed: {err}"
                            );
                            if let Ok(mut st) = conn_status.lock() {
                                st.1 = Some(err.to_string());
                            }
                            return;
                        }
                    };

                    let mut ssh_stream = channel.into_stream();
                    tokio::select! {
                        _ = conn_cancel.cancelled() => {}
                        _ = tokio::io::copy_bidirectional(&mut tcp_stream, &mut ssh_stream) => {}
                    }
                });
            }

            if let Some(sess) = shared_session.lock().await.take() {
                sess.disconnect().await;
            }
        });

        let active = ActiveTunnel {
            id: id.clone(),
            server_id,
            name,
            local_host,
            local_port: actual_local_port,
            remote_host,
            remote_port: cfg.remote_port,
            active_conns,
            status,
            created_at,
            cancel,
            handle,
        };
        let info = active.snapshot();
        self.inner.lock().unwrap().insert(id, active);
        Ok(info)
    }

    pub async fn stop(&self, id: &str) -> CoreResult<()> {
        let entry = self
            .inner
            .lock()
            .unwrap()
            .remove(id)
            .ok_or_else(|| CoreError::NotFound(format!("未找到运行中的 SSH 隧道: {id}")))?;
        stop_active_tunnel(entry).await;
        Ok(())
    }

    pub async fn stop_by_server(&self, server_id: &str) {
        let entries: Vec<ActiveTunnel> = {
            let mut guard = self.inner.lock().unwrap();
            let ids: Vec<String> = guard
                .iter()
                .filter(|(_, t)| t.server_id == server_id)
                .map(|(k, _)| k.clone())
                .collect();
            ids.into_iter()
                .filter_map(|id| guard.remove(&id))
                .collect()
        };
        for entry in entries {
            stop_active_tunnel(entry).await;
        }
    }
}

async fn stop_active_tunnel(entry: ActiveTunnel) {
    entry.cancel.cancel();
    let mut handle = entry.handle;
    if tokio::time::timeout(Duration::from_secs(2), &mut handle)
        .await
        .is_err()
    {
        handle.abort();
    }
}

async fn open_or_reconnect_direct_tcpip(
    shared_session: &tokio::sync::Mutex<Option<SshTunnelSession>>,
    runner: &deploydeck_core::ssh::SshRunner,
    remote_host: &str,
    remote_port: u16,
    peer_ip: &str,
    peer_port: u16,
) -> CoreResult<russh::Channel<russh::client::Msg>> {
    let mut guard = shared_session.lock().await;
    if let Some(sess) = guard.as_ref() {
        if !sess.is_closed() {
            if let Ok(ch) = sess
                .open_direct_tcpip(remote_host, remote_port, peer_ip, peer_port)
                .await
            {
                return Ok(ch);
            }
        }
    }
    // 现有 SSH 会话已断开或转发失败，自动重连一次
    if let Some(old) = guard.take() {
        old.disconnect().await;
    }
    let fresh = runner.open_tunnel_session().await?;
    let ch = fresh
        .open_direct_tcpip(remote_host, remote_port, peer_ip, peer_port)
        .await?;
    *guard = Some(fresh);
    Ok(ch)
}
