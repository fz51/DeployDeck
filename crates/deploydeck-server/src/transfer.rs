use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Path as AxumPath, Query, Request, State},
    http::{header, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use deploydeck_core::store::expand_home;
use futures_util::StreamExt;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    net::{SocketAddr, UdpSocket},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tokio::{io::AsyncWriteExt, net::TcpListener, task::JoinHandle};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharedFileItem {
    pub id: String,
    pub name: String,
    pub local_path: String,
    pub size_bytes: u64,
    pub added_at: DateTime<Utc>,
    pub download_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReceivedFileItem {
    pub id: String,
    pub name: String,
    pub saved_path: String,
    pub size_bytes: u64,
    pub from_ip: String,
    pub received_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TextClipItem {
    pub id: String,
    pub sender: String,
    pub text: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TransferStatus {
    pub running: bool,
    pub port: u16,
    pub bound_addr: String,
    pub pin: String,
    pub require_pin: bool,
    pub receive_dir: String,
    pub urls: Vec<String>,
    pub shared_files: Vec<SharedFileItem>,
    pub received_files: Vec<ReceivedFileItem>,
    pub text_clips: Vec<TextClipItem>,
}

struct TransferInner {
    running: bool,
    port: u16,
    bound_addr: String,
    pin: String,
    require_pin: bool,
    receive_dir: PathBuf,
    shared_files: Vec<SharedFileItem>,
    received_files: Vec<ReceivedFileItem>,
    text_clips: Vec<TextClipItem>,
    handle: Option<JoinHandle<()>>,
}

#[derive(Clone)]
pub struct TransferHub {
    inner: Arc<Mutex<TransferInner>>,
}

fn gen_pin() -> String {
    let mut rng = rand::thread_rng();
    format!("{:06}", rng.gen_range(100_000..=999_999))
}

fn default_receive_dir() -> PathBuf {
    dirs::download_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("DeployDeck-Transfer")
}

fn detect_lan_ips() -> Vec<String> {
    let mut ips = Vec::new();
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                let s = addr.ip().to_string();
                if !s.starts_with("127.") && s != "0.0.0.0" {
                    ips.push(s);
                }
            }
        }
    }
    if ips.is_empty() {
        ips.push("127.0.0.1".to_string());
    }
    ips
}

fn sanitize_filename(raw: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("upload.bin")
        .trim();
    let cleaned: String = base
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | '\0' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        format!("file-{}", Utc::now().timestamp())
    } else {
        cleaned
    }
}

fn unique_dest_path(dir: &Path, filename: &str) -> (PathBuf, String) {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return (candidate, filename.to_string());
    }
    let stem = Path::new(filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(filename);
    let ext = Path::new(filename)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    for idx in 1..10_000 {
        let next_name = if ext.is_empty() {
            format!("{stem} ({idx})")
        } else {
            format!("{stem} ({idx}).{ext}")
        };
        let p = dir.join(&next_name);
        if !p.exists() {
            return (p, next_name);
        }
    }
    let fallback = format!("{}-{filename}", Utc::now().timestamp());
    (dir.join(&fallback), fallback)
}

fn percent_encode_filename(name: &str) -> String {
    let mut out = String::new();
    for b in name.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

impl TransferHub {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(TransferInner {
                running: false,
                port: 19830,
                bound_addr: String::new(),
                pin: gen_pin(),
                require_pin: true,
                receive_dir: default_receive_dir(),
                shared_files: Vec::new(),
                received_files: Vec::new(),
                text_clips: Vec::new(),
                handle: None,
            })),
        }
    }

    pub fn status(&self) -> TransferStatus {
        let g = self.inner.lock().unwrap();
        let urls = if g.running {
            let suffix = if g.require_pin {
                format!("/?pin={}", g.pin)
            } else {
                String::new()
            };
            detect_lan_ips()
                .into_iter()
                .map(|ip| format!("http://{ip}:{}{suffix}", g.port))
                .collect()
        } else {
            Vec::new()
        };
        TransferStatus {
            running: g.running,
            port: g.port,
            bound_addr: g.bound_addr.clone(),
            pin: g.pin.clone(),
            require_pin: g.require_pin,
            receive_dir: g.receive_dir.to_string_lossy().to_string(),
            urls,
            shared_files: g.shared_files.clone(),
            received_files: g.received_files.clone(),
            text_clips: g.text_clips.clone(),
        }
    }

    pub async fn start(
        &self,
        port: Option<u16>,
        receive_dir: Option<String>,
        require_pin: Option<bool>,
    ) -> Result<TransferStatus, String> {
        let target_port = {
            let mut g = self.inner.lock().unwrap();
            if let Some(old) = g.handle.take() {
                old.abort();
            }
            if let Some(p) = port.filter(|&p| p > 0) {
                g.port = p;
            }
            if let Some(dir) = receive_dir.filter(|s| !s.trim().is_empty()) {
                g.receive_dir = expand_home(&dir);
            }
            if let Some(req) = require_pin {
                g.require_pin = req;
            }
            if g.pin.is_empty() {
                g.pin = gen_pin();
            }
            let _ = std::fs::create_dir_all(&g.receive_dir);
            g.port
        };

        let bind_str = format!("0.0.0.0:{target_port}");
        let listener = match TcpListener::bind(&bind_str).await {
            Ok(l) => l,
            Err(_) => TcpListener::bind("0.0.0.0:0")
                .await
                .map_err(|e| format!("启动局域网互传服务失败: {e}"))?,
        };
        let actual_addr: SocketAddr = listener
            .local_addr()
            .map_err(|e| format!("读取监听地址失败: {e}"))?;

        let router = build_drop_router(self.clone());
        let handle = tokio::spawn(async move {
            if let Err(e) = axum::serve(listener, router).await {
                tracing::error!("LAN transfer server error: {e}");
            }
        });

        {
            let mut g = self.inner.lock().unwrap();
            g.running = true;
            g.port = actual_addr.port();
            g.bound_addr = actual_addr.to_string();
            g.handle = Some(handle);
        }
        Ok(self.status())
    }

    pub fn stop(&self) -> TransferStatus {
        let mut g = self.inner.lock().unwrap();
        if let Some(h) = g.handle.take() {
            h.abort();
        }
        g.running = false;
        g.bound_addr.clear();
        drop(g);
        self.status()
    }

    pub fn add_shared_paths(&self, paths: Vec<String>) -> Result<TransferStatus, String> {
        let mut g = self.inner.lock().unwrap();
        for raw in paths {
            let p = expand_home(&raw);
            let meta = std::fs::metadata(&p)
                .map_err(|e| format!("无法读取文件 ({}): {e}", p.display()))?;
            if !meta.is_file() {
                return Err(format!("目前仅支持共享单个文件（{} 是目录）", p.display()));
            }
            let p_str = p.to_string_lossy().to_string();
            if g.shared_files.iter().any(|f| f.local_path == p_str) {
                continue;
            }
            let name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("file")
                .to_string();
            g.shared_files.insert(
                0,
                SharedFileItem {
                    id: Uuid::new_v4().simple().to_string()[..10].to_string(),
                    name,
                    local_path: p_str,
                    size_bytes: meta.len(),
                    added_at: Utc::now(),
                    download_count: 0,
                },
            );
        }
        drop(g);
        Ok(self.status())
    }

    pub fn remove_shared(&self, id: &str) -> TransferStatus {
        {
            let mut g = self.inner.lock().unwrap();
            g.shared_files.retain(|f| f.id != id);
        }
        self.status()
    }

    pub fn remove_received(&self, id: &str) -> TransferStatus {
        {
            let mut g = self.inner.lock().unwrap();
            g.received_files.retain(|f| f.id != id);
        }
        self.status()
    }

    pub fn add_clip(&self, sender: &str, text: &str) -> Result<TransferStatus, String> {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Err("文本内容不能为空".into());
        }
        {
            let mut g = self.inner.lock().unwrap();
            g.text_clips.insert(
                0,
                TextClipItem {
                    id: Uuid::new_v4().simple().to_string()[..10].to_string(),
                    sender: if sender.trim().is_empty() {
                        "本机桌面端".to_string()
                    } else {
                        sender.trim().to_string()
                    },
                    text: trimmed.to_string(),
                    created_at: Utc::now(),
                },
            );
            if g.text_clips.len() > 50 {
                g.text_clips.truncate(50);
            }
        }
        Ok(self.status())
    }

    pub fn remove_clip(&self, id: &str) -> TransferStatus {
        {
            let mut g = self.inner.lock().unwrap();
            g.text_clips.retain(|c| c.id != id);
        }
        self.status()
    }

    fn verify_pin(&self, provided: Option<&str>) -> bool {
        let g = self.inner.lock().unwrap();
        if !g.require_pin {
            return true;
        }
        provided.map(str::trim) == Some(g.pin.as_str())
    }
}

#[derive(Deserialize)]
struct PinQuery {
    pin: Option<String>,
    name: Option<String>,
}

fn build_drop_router(hub: TransferHub) -> Router {
    Router::new()
        .route("/", get(drop_web_index))
        .route("/drop/state", get(drop_state))
        .route("/drop/download/{id}", get(drop_download))
        .route(
            "/drop/upload",
            post(drop_upload).layer(DefaultBodyLimit::disable()),
        )
        .route("/drop/clips", post(drop_add_clip))
        .with_state(hub)
}

async fn drop_web_index() -> Html<&'static str> {
    Html(DROP_WEB_HTML)
}

async fn drop_state(State(hub): State<TransferHub>, Query(q): Query<PinQuery>) -> Response {
    if !hub.verify_pin(q.pin.as_deref()) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "访问码错误或未输入", "require_pin": true })),
        )
            .into_response();
    }
    let st = hub.status();
    Json(json!({
        "ok": true,
        "shared_files": st.shared_files,
        "received_files": st.received_files,
        "text_clips": st.text_clips,
    }))
    .into_response()
}

async fn drop_download(
    State(hub): State<TransferHub>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<PinQuery>,
) -> Response {
    if !hub.verify_pin(q.pin.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "Invalid PIN").into_response();
    }
    let found = {
        let mut g = hub.inner.lock().unwrap();
        if let Some(item) = g.shared_files.iter_mut().find(|f| f.id == id) {
            item.download_count += 1;
            Some((item.name.clone(), PathBuf::from(&item.local_path), item.size_bytes))
        } else {
            None
        }
    };
    let Some((name, path, size)) = found else {
        return (StatusCode::NOT_FOUND, "File not found").into_response();
    };
    let file = match tokio::fs::File::open(&path).await {
        Ok(f) => f,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Cannot open file: {e}"),
            )
                .into_response()
        }
    };
    let stream = ReaderStream::with_capacity(file, 256 * 1024);
    let body = Body::from_stream(stream);
    let encoded = percent_encode_filename(&name);
    let mut resp = Response::new(body);
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    if let Ok(v) = HeaderValue::from_str(&size.to_string()) {
        resp.headers_mut().insert(header::CONTENT_LENGTH, v);
    }
    if let Ok(v) = HeaderValue::from_str(&format!(
        "attachment; filename=\"{}\"; filename*=UTF-8''{}",
        name.replace('"', "_"),
        encoded
    )) {
        resp.headers_mut().insert(header::CONTENT_DISPOSITION, v);
    }
    resp
}

async fn drop_upload(
    State(hub): State<TransferHub>,
    Query(q): Query<PinQuery>,
    req: Request,
) -> Response {
    if !hub.verify_pin(q.pin.as_deref()) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "访问码错误" })),
        )
            .into_response();
    }
    let receive_dir = {
        let g = hub.inner.lock().unwrap();
        g.receive_dir.clone()
    };
    if let Err(e) = tokio::fs::create_dir_all(&receive_dir).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("创建接收目录失败: {e}") })),
        )
            .into_response();
    }

    let raw_name = q.name.as_deref().unwrap_or("upload.bin");
    let safe_name = sanitize_filename(raw_name);
    let (dest_path, final_name) = unique_dest_path(&receive_dir, &safe_name);

    let mut file = match tokio::fs::File::create(&dest_path).await {
        Ok(f) => f,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("创建目标文件失败: {e}") })),
            )
                .into_response()
        }
    };

    let mut stream = req.into_body().into_data_stream();
    let mut written: u64 = 0;
    while let Some(chunk_res) = stream.next().await {
        match chunk_res {
            Ok(bytes) => {
                if let Err(e) = file.write_all(&bytes).await {
                    let _ = tokio::fs::remove_file(&dest_path).await;
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "error": format!("写入失败: {e}") })),
                    )
                        .into_response();
                }
                written += bytes.len() as u64;
            }
            Err(e) => {
                let _ = tokio::fs::remove_file(&dest_path).await;
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": format!("接收上传流中断: {e}") })),
                )
                    .into_response();
            }
        }
    }
    let _ = file.flush().await;

    let item = ReceivedFileItem {
        id: Uuid::new_v4().simple().to_string()[..10].to_string(),
        name: final_name,
        saved_path: dest_path.to_string_lossy().to_string(),
        size_bytes: written,
        from_ip: "局域网设备".to_string(),
        received_at: Utc::now(),
    };
    {
        let mut g = hub.inner.lock().unwrap();
        g.received_files.insert(0, item.clone());
        if g.received_files.len() > 100 {
            g.received_files.truncate(100);
        }
    }
    Json(json!({ "ok": true, "file": item })).into_response()
}

#[derive(Deserialize)]
struct DropClipBody {
    text: String,
    sender: Option<String>,
}

async fn drop_add_clip(
    State(hub): State<TransferHub>,
    Query(q): Query<PinQuery>,
    Json(body): Json<DropClipBody>,
) -> Response {
    if !hub.verify_pin(q.pin.as_deref()) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "访问码错误" })),
        )
            .into_response();
    }
    let sender = body.sender.as_deref().unwrap_or("局域网设备");
    match hub.add_clip(sender, &body.text) {
        Ok(st) => Json(json!({ "ok": true, "text_clips": st.text_clips })).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

const DROP_WEB_HTML: &str = r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
<title>DeployDeck 局域网文件快传</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif; background:#0b101b; color:#e2e8f0; }
  .wrap { max-width:680px; margin:0 auto; padding:20px 16px 60px; }
  .brand { display:flex; align-items:center; justify-content:space-between; margin-bottom:18px; }
  .brand h1 { font-size:18px; margin:0; color:#f8fafc; }
  .badge { font-size:11px; padding:3px 8px; border-radius:999px; background:rgba(56,189,248,.16); color:#7dd3fc; }
  .card { background:#131b2c; border:1px solid rgba(148,163,184,.16); border-radius:14px; padding:16px; margin-bottom:14px; }
  .card h2 { margin:0 0 10px; font-size:14px; color:#f1f5f9; }
  .drop { border:2px dashed rgba(56,189,248,.4); border-radius:12px; padding:24px 16px; text-align:center; background:rgba(14,165,233,.06); cursor:pointer; }
  .drop:hover { border-color:#38bdf8; }
  .btn { border:0; background:#0284c7; color:#fff; padding:8px 14px; border-radius:8px; font-size:13px; font-weight:600; cursor:pointer; }
  .btn:disabled { opacity:.45; }
  .btn-ghost { background:transparent; border:1px solid rgba(148,163,184,.28); color:#cbd5e1; }
  .row { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:10px 0; border-top:1px solid rgba(148,163,184,.1); }
  .row:first-of-type { border-top:0; }
  .fname { font-size:13px; font-weight:500; word-break:break-all; }
  .meta { font-size:11px; color:#94a3b8; margin-top:2px; }
  input, textarea { width:100%; background:#0b101b; border:1px solid rgba(148,163,184,.25); color:#f1f5f9; border-radius:8px; padding:9px 10px; font-size:13px; }
  .prog { height:6px; background:#1e293b; border-radius:99px; overflow:hidden; margin-top:10px; display:none; }
  .prog > div { height:100%; background:#38bdf8; width:0%; transition:width .15s; }
  .toast { position:fixed; bottom:20px; left:50%; transform:translateX(-50%); background:#0f172a; border:1px solid #38bdf8; color:#e0f2fe; padding:8px 14px; border-radius:10px; font-size:12px; display:none; }
  .pin-box { display:none; gap:8px; margin-bottom:14px; }
</style>
</head>
<body>
<div class="wrap">
  <div class="brand">
    <h1>DeployDeck 局域网快传</h1>
    <span class="badge">纯局域网直传 · 不限速</span>
  </div>

  <div id="pinBox" class="card pin-box">
    <h2 style="margin-bottom:8px;">输入 6 位配对访问码</h2>
    <div style="display:flex;gap:8px;">
      <input id="pinInput" placeholder="输入电脑端显示的 6 位访问码" />
      <button class="btn" onclick="savePin()">连接</button>
    </div>
  </div>

  <div class="card">
    <h2>发送文件到电脑</h2>
    <div class="drop" onclick="document.getElementById('fileInput').click()">
      <div style="font-size:14px;font-weight:600;color:#7dd3fc;">点击选择或拖拽文件到此处</div>
      <div class="meta" style="margin-top:4px;">支持同时选择多个文件，流式写入电脑接收目录</div>
      <input id="fileInput" type="file" multiple style="display:none" onchange="uploadFiles(this.files)" />
    </div>
    <div id="progWrap" class="prog"><div id="progBar"></div></div>
    <div id="progText" class="meta" style="margin-top:6px;"></div>
  </div>

  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
      <h2 style="margin:0;">电脑共享的文件（点击下载）</h2>
      <button class="btn btn-ghost" style="padding:4px 10px;font-size:11px;" onclick="refresh()">刷新</button>
    </div>
    <div id="sharedList" class="meta">加载中...</div>
  </div>

  <div class="card">
    <h2>双向文本 / 链接速传</h2>
    <textarea id="clipText" rows="2" placeholder="输入文字、命令或链接发送到电脑..."></textarea>
    <div style="margin-top:8px;display:flex;justify-content:flex-end;">
      <button class="btn" onclick="sendClip()">发送文本</button>
    </div>
    <div id="clipList" style="margin-top:10px;"></div>
  </div>
</div>
<div id="toast" class="toast"></div>
<script>
const params = new URLSearchParams(location.search);
let pin = params.get('pin') || localStorage.getItem('dd_transfer_pin') || '';
if (params.get('pin')) localStorage.setItem('dd_transfer_pin', pin);

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(window._t);
  window._t = setTimeout(() => el.style.display = 'none', 2600);
}
function fmtSize(n) {
  if (!n) return '0 B';
  const u = ['B','KB','MB','GB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(i === 0 ? 0 : 1) + ' ' + u[i];
}
function esc(s) { return (s||'').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
function savePin() {
  pin = document.getElementById('pinInput').value.trim();
  localStorage.setItem('dd_transfer_pin', pin);
  refresh();
}
async function refresh() {
  try {
    const res = await fetch('/drop/state?pin=' + encodeURIComponent(pin));
    if (res.status === 401) {
      document.getElementById('pinBox').style.display = 'block';
      document.getElementById('sharedList').innerHTML = '请输入访问码后查看';
      return;
    }
    document.getElementById('pinBox').style.display = 'none';
    const data = await res.json();
    const shared = data.shared_files || [];
    document.getElementById('sharedList').innerHTML = shared.length === 0
      ? '<div class="meta">电脑端暂未添加共享文件</div>'
      : shared.map(f => `<div class="row"><div><div class="fname">${esc(f.name)}</div><div class="meta">${fmtSize(f.size_bytes)} · 已下载 ${f.download_count} 次</div></div><a class="btn" style="text-decoration:none;white-space:nowrap;" href="/drop/download/${encodeURIComponent(f.id)}?pin=${encodeURIComponent(pin)}">下载</a></div>`).join('');
    const clips = data.text_clips || [];
    document.getElementById('clipList').innerHTML = clips.map(c => `<div class="row"><div style="min-width:0;flex:1;"><div class="fname" style="white-space:pre-wrap;">${esc(c.text)}</div><div class="meta">${esc(c.sender)}</div></div><button class="btn btn-ghost" style="padding:4px 10px;font-size:11px;white-space:nowrap;" onclick='copyText(${JSON.stringify(c.text)})'>复制</button></div>`).join('');
  } catch (e) {}
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); toast('已复制'); } catch { toast('请长按文本手动复制'); }
}
async function uploadFiles(files) {
  if (!files || !files.length) return;
  const wrap = document.getElementById('progWrap');
  const bar = document.getElementById('progBar');
  const txt = document.getElementById('progText');
  wrap.style.display = 'block';
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    txt.textContent = `正在上传 (${i+1}/${files.length}): ${file.name} (${fmtSize(file.size)})`;
    await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/drop/upload?name=' + encodeURIComponent(file.name) + '&pin=' + encodeURIComponent(pin));
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) bar.style.width = Math.round(ev.loaded * 100 / ev.total) + '%';
      };
      xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(xhr.responseText || xhr.status));
      xhr.onerror = () => reject(new Error('网络错误'));
      xhr.send(file);
    }).catch(e => toast('上传失败: ' + e.message));
  }
  bar.style.width = '100%';
  txt.textContent = `已全部发送 ${files.length} 个文件到电脑`;
  document.getElementById('fileInput').value = '';
  toast('发送成功');
  refresh();
}
async function sendClip() {
  const el = document.getElementById('clipText');
  const text = el.value.trim();
  if (!text) return;
  const res = await fetch('/drop/clips?pin=' + encodeURIComponent(pin), {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ text, sender: '手机/局域网浏览器' })
  });
  if (res.ok) { el.value = ''; toast('文本已发送'); refresh(); }
  else toast('发送失败');
}
const drop = document.querySelector('.drop');
drop.addEventListener('dragover', e => { e.preventDefault(); drop.style.borderColor = '#38bdf8'; });
drop.addEventListener('dragleave', () => { drop.style.borderColor = 'rgba(56,189,248,.4)'; });
drop.addEventListener('drop', e => { e.preventDefault(); uploadFiles(e.dataTransfer.files); });
refresh();
setInterval(refresh, 3500);
</script>
</body>
</html>
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transfer_hub_clips_share_and_pin_guard() {
        let hub = TransferHub::new();
        let st = hub.status();
        assert!(!st.running);
        assert_eq!(st.pin.len(), 6);
        assert!(hub.verify_pin(Some(&st.pin)));
        assert!(!hub.verify_pin(Some("000000-bad")));

        // Add & remove clip
        let st2 = hub.add_clip("本机桌面端", "hello deploydeck").unwrap();
        assert_eq!(st2.text_clips.len(), 1);
        let clip_id = st2.text_clips[0].id.clone();
        let st3 = hub.remove_clip(&clip_id);
        assert!(st3.text_clips.is_empty());

        // Filename sanitization prevents path traversal
        assert_eq!(sanitize_filename("../../etc/passwd"), "passwd");
        assert_eq!(sanitize_filename("report 2026.pdf"), "report 2026.pdf");
    }
}
