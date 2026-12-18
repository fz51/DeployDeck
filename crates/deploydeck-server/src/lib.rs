pub mod transfer;
pub mod tunnels;

use axum::{
    body::Bytes,
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        DefaultBodyLimit, Path, Query, Request, State,
    },
    http::{header, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{delete, get, post, put},
    Json, Router,
};
use deploydeck_core::{
    error::CoreError,
    models::{
        AppSettings, BackupBundle, CommandSnippet, Environment, Server, Service, TunnelConfig,
        Workflow, Workspace,
    },
    monitor,
    nativehost::{self, default_version, effective_deploy_root, DeployOptions},
    packages,
    sftp_ops::{self, SftpCopyFromReq},
    store::expand_home,
    tasks::{LaunchMeta, TaskEvent},
    templates,
    workflow::{self, WorkflowRunParams},
    DeployEngine,
};
use futures_util::{SinkExt, Stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    convert::Infallible,
    net::{SocketAddr, UdpSocket},
    path::PathBuf,
    time::Duration,
};
use tokio::net::TcpListener;
use tower_http::cors::CorsLayer;
use transfer::TransferHub;
use tunnels::TunnelManager;

#[derive(Clone)]
pub struct AppState {
    pub engine: DeployEngine,
    pub transfer: TransferHub,
    pub tunnels: TunnelManager,
    pub desktop_token: String,
    pub mode: String, // desktop-embedded | headless-hub
    pub app_version: String,
}

struct ApiError(CoreError);

impl From<CoreError> for ApiError {
    fn from(err: CoreError) -> Self {
        Self(err)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        match self.0 {
            CoreError::BadRequest(msg) => {
                (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response()
            }
            CoreError::NotFound(msg) => {
                (StatusCode::NOT_FOUND, Json(json!({ "error": msg }))).into_response()
            }
            CoreError::Conflict {
                message,
                running_task,
            } => (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": message,
                    "code": "TASK_CONFLICT",
                    "running_task": running_task
                })),
            )
                .into_response(),
            CoreError::Ssh(msg) => (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "error": msg })),
            )
                .into_response(),
            other => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": other.to_string() })),
            )
                .into_response(),
        }
    }
}

type ApiResult<T> = Result<T, ApiError>;

pub fn build_router(state: AppState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(tower_http::cors::Any)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::ACCEPT,
        ]);

    let public = Router::new()
        .route("/api/v1/health", get(health))
        .route("/api/v1/system/handshake", get(system_handshake));

    let protected = Router::new()
        // 移动端预留配对信息与本机工具链检测
        .route("/api/v1/mobile/pairing-info", get(mobile_pairing_info))
        .route("/api/v1/system/toolchain", get(system_toolchain))
        // 设置与备份
        .route("/api/v1/settings", get(get_settings).put(update_settings))
        .route("/api/v1/settings/rotate-token", post(rotate_token))
        .route("/api/v1/backup/export", get(export_backup))
        .route("/api/v1/backup/import", post(import_backup))
        // 工作空间与模板
        .route(
            "/api/v1/workspaces",
            get(list_workspaces).post(create_workspace),
        )
        .route(
            "/api/v1/workspaces/import-prokeeper",
            post(import_prokeeper),
        )
        .route(
            "/api/v1/workspaces/from-template",
            post(create_workspace_from_template),
        )
        .route(
            "/api/v1/workspaces/{id}",
            put(update_workspace).delete(delete_workspace),
        )
        .route("/api/v1/presets/workflows", get(list_workflow_templates))
        // 环境
        .route(
            "/api/v1/environments",
            get(list_environments).post(create_environment),
        )
        .route(
            "/api/v1/environments/{id}",
            put(update_environment).delete(delete_environment),
        )
        // 服务
        .route("/api/v1/services", get(list_services).post(create_service))
        .route(
            "/api/v1/services/{id}",
            put(update_service).delete(delete_service),
        )
        .route("/api/v1/microapps", get(get_microapps))
        // 服务器管家与监控
        .route("/api/v1/servers", get(list_servers).post(create_server))
        .route(
            "/api/v1/servers/{id}",
            put(update_server).delete(delete_server),
        )
        .route("/api/v1/servers/{id}/check", post(check_server))
        .route("/api/v1/servers/{id}/metrics", get(server_metrics))
        .route("/api/v1/servers/{id}/init", post(init_server))
        .route("/api/v1/servers/{id}/status", get(server_status))
        .route(
            "/api/v1/servers/{id}/logs/{service_id}",
            get(server_service_logs),
        )
        .route(
            "/api/v1/servers/{id}/config/{service_id}",
            get(read_server_config).post(save_server_config),
        )
        .route(
            "/api/v1/servers/{id}/releases/prune",
            post(prune_server_releases),
        )
        .route(
            "/api/v1/servers/{id}/releases/{service_id}",
            get(list_server_releases),
        )
        .route(
            "/api/v1/servers/{id}/releases/{service_id}/delete",
            post(delete_server_releases),
        )
        .route("/api/v1/servers/{id}/terminal", get(server_terminal_ws))
        // HexHub 风格远程 SFTP 文件管理
        .route("/api/v1/servers/{id}/sftp/list", get(sftp_list_dir))
        .route("/api/v1/servers/{id}/sftp/read", get(sftp_read_text))
        .route("/api/v1/servers/{id}/sftp/write", post(sftp_write_text))
        .route("/api/v1/servers/{id}/sftp/upload", post(sftp_upload_file))
        .route("/api/v1/servers/{id}/sftp/upload-dir", post(sftp_upload_dir))
        .route(
            "/api/v1/servers/{id}/sftp/upload-raw",
            post(sftp_upload_raw).layer(DefaultBodyLimit::disable()),
        )
        .route("/api/v1/servers/{id}/sftp/download", post(sftp_download_file))
        .route(
            "/api/v1/servers/{id}/sftp/download-dir",
            post(sftp_download_dir),
        )
        .route("/api/v1/servers/{id}/sftp/mkdir", post(sftp_mkdir))
        .route("/api/v1/servers/{id}/sftp/touch", post(sftp_touch))
        .route("/api/v1/servers/{id}/sftp/chmod", post(sftp_chmod))
        .route("/api/v1/servers/{id}/sftp/remove", post(sftp_remove))
        .route("/api/v1/servers/{id}/sftp/rename", post(sftp_rename))
        .route("/api/v1/servers/{id}/sftp/copy-from", post(sftp_copy_from))
        .route("/api/v1/servers/{id}/sftp/compress", post(sftp_compress))
        .route("/api/v1/servers/{id}/sftp/extract", post(sftp_extract))
        // 本机文件系统浏览（HexHub 本地↔远端 双栏 SFTP）
        .route("/api/v1/local/fs/list", get(local_fs_list))
        // HexHub 风格持久化命令片段库
        .route("/api/v1/snippets", get(list_snippets).post(create_snippet))
        .route(
            "/api/v1/snippets/{id}",
            put(update_snippet).delete(delete_snippet),
        )
        // SSH 本地端口转发隧道
        .route("/api/v1/tunnels", get(list_tunnels))
        .route("/api/v1/tunnels/start", post(start_tunnel))
        .route("/api/v1/tunnels/{id}/stop", post(stop_tunnel))
        // 工具集：本地局域网文件互传与双向文本速传
        .route("/api/v1/transfer/status", get(transfer_status))
        .route("/api/v1/transfer/start", post(transfer_start))
        .route("/api/v1/transfer/stop", post(transfer_stop))
        .route("/api/v1/transfer/share", post(transfer_share))
        .route("/api/v1/transfer/share/{id}", delete(transfer_unshare))
        .route("/api/v1/transfer/received/{id}", delete(transfer_remove_received))
        .route("/api/v1/transfer/clips", post(transfer_add_clip))
        .route("/api/v1/transfer/clips/{id}", delete(transfer_remove_clip))
        // 自定义发布流程
        .route(
            "/api/v1/workflows",
            get(list_workflows).post(create_workflow),
        )
        .route(
            "/api/v1/workflows/{id}",
            put(update_workflow).delete(delete_workflow),
        )
        .route("/api/v1/workflows/to-yaml", post(workflow_to_yaml))
        .route("/api/v1/workflows/from-yaml", post(workflow_from_yaml))
        // 本地离线包
        .route("/api/v1/packages", get(list_local_packages))
        .route("/api/v1/packages/delete", post(delete_local_packages))
        .route("/api/v1/packages/prune", post(prune_local_packages))
        // 发布预览与异步任务流
        .route("/api/v1/deploy/preview", post(deploy_preview))
        .route("/api/v1/tasks", get(list_tasks))
        .route("/api/v1/tasks/deploy", post(launch_deploy_task))
        .route("/api/v1/tasks/action", post(launch_action_task))
        .route("/api/v1/tasks/workflow", post(launch_workflow_task))
        .route("/api/v1/tasks/{id}", get(get_task))
        .route("/api/v1/tasks/{id}/cancel", post(cancel_task))
        .route("/api/v1/tasks/{id}/stream", get(stream_task))
        .route_layer(middleware::from_fn_with_state(state.clone(), auth_guard));

    public.merge(protected).layer(cors).with_state(state)
}

/// 启动内嵌 HTTP/SSE/WS 服务并返回实际监听地址
pub async fn start_embedded_server(
    state: AppState,
    bind_addr: &str,
) -> anyhow::Result<(SocketAddr, tokio::task::JoinHandle<()>)> {
    let listener = TcpListener::bind(bind_addr).await?;
    let local_addr = listener.local_addr()?;
    let router = build_router(state);
    let handle = tokio::spawn(async move {
        if let Err(err) = axum::serve(listener, router).await {
            tracing::error!("deploydeck-server error: {err}");
        }
    });
    Ok((local_addr, handle))
}

async fn auth_guard(State(state): State<AppState>, req: Request, next: Next) -> Response {
    if req.method() == Method::OPTIONS {
        return next.run(req).await;
    }
    let remote_settings = state.engine.store.get_settings().remote_api;
    let bearer = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
        .map(str::to_string);

    let query_token = req.uri().query().and_then(|q| {
        q.split('&').find_map(|pair| {
            let (k, v) = pair.split_once('=')?;
            if k == "token" {
                Some(v.to_string())
            } else {
                None
            }
        })
    });

    let provided = bearer.or(query_token).unwrap_or_default();
    let valid_desktop = !state.desktop_token.is_empty() && provided == state.desktop_token;
    let valid_remote = !remote_settings.token.is_empty() && provided == remote_settings.token;

    if valid_desktop || valid_remote {
        return next.run(req).await;
    }

    (
        StatusCode::UNAUTHORIZED,
        Json(json!({ "error": "未授权访问：缺少或无效的认证令牌" })),
    )
        .into_response()
}

fn detect_lan_ip() -> Option<String> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    let addr = sock.local_addr().ok()?;
    Some(addr.ip().to_string())
}

// ---------- System & Mobile Handshake ----------

async fn health(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "app": "DeployDeck",
        "version": state.app_version,
        "mode": state.mode,
        "data_dir": state.engine.store.data_dir(),
    }))
}

async fn system_handshake(State(state): State<AppState>) -> Json<Value> {
    let settings = state.engine.store.get_settings();
    Json(json!({
        "app": "DeployDeck",
        "display_name": "发布台",
        "protocol_version": "1.0",
        "version": state.app_version,
        "mode": state.mode,
        "device_name": settings.remote_api.device_name,
        "remote_api_enabled": settings.remote_api.enabled,
        "capabilities": [
            "workspaces",
            "environments",
            "native_host_deploy",
            "custom_workflows",
            "offline_packages",
            "server_metrics",
            "remote_config",
            "rollback",
            "sse_logs",
            "terminal_pty",
            "sftp",
            "snippets",
            "ssh_tunnels"
        ]
    }))
}

#[derive(Deserialize)]
struct ToolchainQuery {
    refresh: Option<bool>,
}

async fn system_toolchain(Query(q): Query<ToolchainQuery>) -> Json<Value> {
    let refresh = q.refresh.unwrap_or(false);
    let report = tokio::task::spawn_blocking(move || nativehost::detect_local_toolchain(refresh))
        .await
        .ok();
    Json(json!({ "toolchain": report }))
}

async fn mobile_pairing_info(State(state): State<AppState>) -> Json<Value> {
    let settings = state.engine.store.get_settings();
    let mut endpoints = vec![format!("http://127.0.0.1:{}", settings.remote_api.port)];
    if let Some(ip) = detect_lan_ip() {
        endpoints.insert(0, format!("http://{ip}:{}", settings.remote_api.port));
    }
    Json(json!({
        "protocol_version": "1.0",
        "enabled": settings.remote_api.enabled,
        "device_name": settings.remote_api.device_name,
        "bind_host": settings.remote_api.bind_host,
        "port": settings.remote_api.port,
        "endpoints": endpoints,
        "token": settings.remote_api.token,
        "capabilities": ["deploy", "workflows", "server_metrics", "rollback", "sse_logs"]
    }))
}

// ---------- Settings & Backup ----------

async fn get_settings(State(state): State<AppState>) -> Json<AppSettings> {
    Json(state.engine.store.get_settings())
}

async fn update_settings(
    State(state): State<AppState>,
    Json(body): Json<AppSettings>,
) -> ApiResult<Json<AppSettings>> {
    Ok(Json(state.engine.store.update_settings(body)?))
}

async fn rotate_token(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    let token = state.engine.store.rotate_remote_token()?;
    Ok(Json(json!({ "token": token })))
}

#[derive(Deserialize)]
struct ExportQuery {
    #[serde(default)]
    include_secrets: bool,
}

async fn export_backup(
    State(state): State<AppState>,
    Query(q): Query<ExportQuery>,
) -> Json<BackupBundle> {
    Json(state.engine.store.export_backup(q.include_secrets))
}

async fn import_backup(
    State(state): State<AppState>,
    Json(bundle): Json<BackupBundle>,
) -> ApiResult<Json<Value>> {
    state.engine.store.import_backup(bundle)?;
    Ok(Json(json!({ "ok": true })))
}

// ---------- Workspaces ----------

async fn list_workspaces(State(state): State<AppState>) -> Json<Value> {
    Json(json!({ "workspaces": state.engine.store.list_workspaces() }))
}

async fn create_workspace(
    State(state): State<AppState>,
    Json(ws): Json<Workspace>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let saved = state.engine.store.save_workspace(ws)?;
    Ok((StatusCode::CREATED, Json(json!({ "workspace": saved }))))
}

async fn update_workspace(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(mut ws): Json<Workspace>,
) -> ApiResult<Json<Value>> {
    ws.id = id;
    let saved = state.engine.store.save_workspace(ws)?;
    Ok(Json(json!({ "workspace": saved })))
}

async fn delete_workspace(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    state.engine.store.delete_workspace(&id)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct ImportProKeeperReq {
    #[serde(default)]
    repo_root: String,
    #[serde(default)]
    name: Option<String>,
}

async fn import_prokeeper(
    State(state): State<AppState>,
    Json(req): Json<ImportProKeeperReq>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let ws = state
        .engine
        .store
        .import_prokeeper_preset(&req.repo_root, req.name.as_deref())?;
    let envs = state.engine.store.list_environments(Some(&ws.id));
    let services = state.engine.store.list_services(Some(&ws.id));
    let workflows = state.engine.store.list_workflows(Some(&ws.id));
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "workspace": ws,
            "environments": envs,
            "services": services,
            "workflows": workflows
        })),
    ))
}

async fn list_workflow_templates() -> ApiResult<Json<Value>> {
    Ok(Json(json!({ "templates": templates::workflow_templates()? })))
}

// ---------- Environments ----------

#[derive(Deserialize)]
struct WsFilter {
    workspace_id: Option<String>,
}

async fn list_environments(
    State(state): State<AppState>,
    Query(q): Query<WsFilter>,
) -> Json<Value> {
    Json(json!({
        "environments": state.engine.store.list_environments(q.workspace_id.as_deref())
    }))
}

async fn create_environment(
    State(state): State<AppState>,
    Json(env): Json<Environment>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let saved = state.engine.store.save_environment(env)?;
    Ok((StatusCode::CREATED, Json(json!({ "environment": saved }))))
}

async fn update_environment(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(mut env): Json<Environment>,
) -> ApiResult<Json<Value>> {
    env.id = id;
    let saved = state.engine.store.save_environment(env)?;
    Ok(Json(json!({ "environment": saved })))
}

async fn delete_environment(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    state.engine.store.delete_environment(&id)?;
    Ok(Json(json!({ "ok": true })))
}

// ---------- Services ----------

async fn list_services(
    State(state): State<AppState>,
    Query(q): Query<WsFilter>,
) -> Json<Value> {
    Json(json!({
        "services": state.engine.store.list_services(q.workspace_id.as_deref())
    }))
}

async fn create_service(
    State(state): State<AppState>,
    Json(svc): Json<Service>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let saved = state.engine.store.save_service(svc)?;
    Ok((StatusCode::CREATED, Json(json!({ "service": saved }))))
}

async fn update_service(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(mut svc): Json<Service>,
) -> ApiResult<Json<Value>> {
    svc.id = id;
    let saved = state.engine.store.save_service(svc)?;
    Ok(Json(json!({ "service": saved })))
}

async fn delete_service(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<WsFilter>,
) -> ApiResult<Json<Value>> {
    state
        .engine
        .store
        .delete_service(q.workspace_id.as_deref(), &id)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct MicroAppsQuery {
    workspace_id: Option<String>,
    env_id: Option<String>,
    server_id: Option<String>,
}

async fn get_microapps(
    State(state): State<AppState>,
    Query(q): Query<MicroAppsQuery>,
) -> Json<Value> {
    let services = state.engine.store.list_services(q.workspace_id.as_deref());
    let env = q
        .env_id
        .as_deref()
        .and_then(|id| state.engine.store.get_environment(id));
    let srv = q
        .server_id
        .as_deref()
        .and_then(|id| state.engine.store.get_server_sanitized(id));
    Json(nativehost::generate_microapps_config(
        &services,
        srv.as_ref(),
        env.as_ref(),
    ))
}

// ---------- Servers & Monitor ----------

#[derive(Deserialize)]
struct EnvQuery {
    env_id: Option<String>,
    workspace_id: Option<String>,
    lines: Option<usize>,
}

async fn list_servers(State(state): State<AppState>) -> Json<Value> {
    Json(json!({ "servers": state.engine.store.list_servers() }))
}

async fn create_server(
    State(state): State<AppState>,
    Json(srv): Json<Server>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let saved = state.engine.store.save_server(srv)?;
    Ok((StatusCode::CREATED, Json(json!({ "server": saved }))))
}

async fn update_server(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(mut srv): Json<Server>,
) -> ApiResult<Json<Value>> {
    srv.id = id;
    let saved = state.engine.store.save_server(srv)?;
    Ok(Json(json!({ "server": saved })))
}

async fn delete_server(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    state.engine.store.delete_server(&id)?;
    state.tunnels.stop_by_server(&id).await;
    Ok(Json(json!({ "ok": true })))
}

async fn check_server(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<EnvQuery>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    let env = q
        .env_id
        .as_deref()
        .and_then(|eid| state.engine.store.get_environment(eid));
    let root = effective_deploy_root(env.as_ref(), runner.server());
    let res = monitor::check_server(&runner, &root).await?;
    Ok(Json(serde_json::to_value(res).unwrap()))
}

async fn server_metrics(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<EnvQuery>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    let env = q
        .env_id
        .as_deref()
        .and_then(|eid| state.engine.store.get_environment(eid));
    let root = effective_deploy_root(env.as_ref(), runner.server());
    let metrics = monitor::collect_metrics(&runner, &root).await;
    Ok(Json(serde_json::to_value(metrics).unwrap()))
}

async fn init_server(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<EnvQuery>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let srv = state.engine.store.get_server_decrypted(&id)?;
    let env = q
        .env_id
        .as_deref()
        .and_then(|eid| state.engine.store.get_environment(eid));
    let engine = state.engine.clone();
    let srv_name = srv.name.clone();
    let ws_id = q.workspace_id.unwrap_or_default();
    let env_id = q.env_id.unwrap_or_default();

    let summary = state.engine.tasks.launch(
        LaunchMeta {
            title: format!("初始化服务器 {srv_name}"),
            action: "init".into(),
            workspace_id: ws_id,
            env_id,
            server_id: id.clone(),
            server_name: srv_name,
            service_ids: vec!["all".into()],
            version: String::new(),
        },
        move |handle| async move {
            let runner = engine.ssh_runner(&id)?;
            nativehost::init_server(
                &runner,
                env.as_ref(),
                Some(&handle.cancel),
                Some(handle.log_callback()),
                Some(handle.progress_callback()),
            )
            .await
        },
    )?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "task": summary }))))
}

async fn server_status(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<EnvQuery>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    let env = q
        .env_id
        .as_deref()
        .and_then(|eid| state.engine.store.get_environment(eid));
    let root = effective_deploy_root(env.as_ref(), runner.server());
    let doc = nativehost::fetch_remote_status(&runner, &root).await?;
    Ok(Json(doc))
}

async fn server_service_logs(
    State(state): State<AppState>,
    Path((id, service_id)): Path<(String, String)>,
    Query(q): Query<EnvQuery>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    let env = q
        .env_id
        .as_deref()
        .and_then(|eid| state.engine.store.get_environment(eid));
    let root = effective_deploy_root(env.as_ref(), runner.server());
    let text = nativehost::remote_service_action(
        &runner,
        &root,
        "logs",
        &service_id,
        None,
        None,
        q.lines.unwrap_or(200),
        None,
        None,
    )
    .await?;
    Ok(Json(json!({ "logs": text })))
}

async fn read_server_config(
    State(state): State<AppState>,
    Path((id, service_id)): Path<(String, String)>,
    Query(q): Query<EnvQuery>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    let env = q
        .env_id
        .as_deref()
        .and_then(|eid| state.engine.store.get_environment(eid));
    let root = effective_deploy_root(env.as_ref(), runner.server());
    let cfg = nativehost::read_remote_config(&runner, &root, &service_id).await?;
    Ok(Json(serde_json::to_value(cfg).unwrap()))
}

#[derive(Deserialize)]
struct SaveConfigReq {
    env_id: Option<String>,
    workspace_id: Option<String>,
    application_properties: Option<String>,
    service_env: Option<String>,
    #[serde(default)]
    restart_after: bool,
}

async fn save_server_config(
    State(state): State<AppState>,
    Path((id, service_id)): Path<(String, String)>,
    Json(req): Json<SaveConfigReq>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    let env = req
        .env_id
        .as_deref()
        .and_then(|eid| state.engine.store.get_environment(eid));
    let root = effective_deploy_root(env.as_ref(), runner.server());
    let svc = state
        .engine
        .store
        .get_service(req.workspace_id.as_deref(), &service_id);
    let res = nativehost::save_remote_config(
        &runner,
        &root,
        svc.as_ref(),
        &service_id,
        req.application_properties.as_deref(),
        req.service_env.as_deref(),
        req.restart_after,
    )
    .await?;
    Ok(Json(res))
}

async fn list_server_releases(
    State(state): State<AppState>,
    Path((id, service_id)): Path<(String, String)>,
    Query(q): Query<EnvQuery>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    let env = q
        .env_id
        .as_deref()
        .and_then(|eid| state.engine.store.get_environment(eid));
    let root = effective_deploy_root(env.as_ref(), runner.server());
    let svc = state
        .engine
        .store
        .get_service(q.workspace_id.as_deref(), &service_id);
    let data = nativehost::fetch_remote_releases(
        &runner,
        &root,
        &service_id,
        svc.as_ref().map(|s| s.category.as_str()),
    )
    .await?;
    Ok(Json(data))
}

#[derive(Deserialize)]
struct DeleteReleasesReq {
    env_id: Option<String>,
    workspace_id: Option<String>,
    versions: Vec<String>,
    #[serde(default = "default_true_bool")]
    delete_package: bool,
}

fn default_true_bool() -> bool {
    true
}

async fn delete_server_releases(
    State(state): State<AppState>,
    Path((id, service_id)): Path<(String, String)>,
    Json(req): Json<DeleteReleasesReq>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    let env = req
        .env_id
        .as_deref()
        .and_then(|eid| state.engine.store.get_environment(eid));
    let root = effective_deploy_root(env.as_ref(), runner.server());
    let svc = state
        .engine
        .store
        .get_service(req.workspace_id.as_deref(), &service_id);
    let res = nativehost::delete_remote_releases(
        &runner,
        &root,
        &service_id,
        svc.as_ref().map(|s| s.category.as_str()),
        &req.versions,
        req.delete_package,
    )
    .await?;
    Ok(Json(res))
}

#[derive(Deserialize)]
struct PruneReleasesReq {
    env_id: Option<String>,
    workspace_id: Option<String>,
    #[serde(default = "default_all")]
    service_id: String,
    #[serde(default = "default_keep_1")]
    keep: usize,
    #[serde(default = "default_true_bool")]
    delete_packages: bool,
}

fn default_all() -> String {
    "all".into()
}
fn default_keep_1() -> usize {
    1
}

async fn prune_server_releases(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<PruneReleasesReq>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    let env = req
        .env_id
        .as_deref()
        .and_then(|eid| state.engine.store.get_environment(eid));
    let root = effective_deploy_root(env.as_ref(), runner.server());
    let svc = if req.service_id != "all" {
        state
            .engine
            .store
            .get_service(req.workspace_id.as_deref(), &req.service_id)
    } else {
        None
    };
    let res = nativehost::prune_remote_releases(
        &runner,
        &root,
        &req.service_id,
        svc.as_ref().map(|s| s.category.as_str()),
        req.keep,
        req.delete_packages,
    )
    .await?;
    Ok(Json(res))
}

// ---------- Interactive Emergency SSH PTY WebSocket ----------

#[derive(Deserialize)]
struct TerminalQuery {
    cols: Option<u32>,
    rows: Option<u32>,
}

async fn server_terminal_ws(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<TerminalQuery>,
    ws: WebSocketUpgrade,
) -> ApiResult<Response> {
    // 先校验服务器存在
    let _ = state.engine.store.get_server_decrypted(&id)?;
    let engine = state.engine.clone();
    let cols = q.cols.unwrap_or(110);
    let rows = q.rows.unwrap_or(32);
    Ok(ws.on_upgrade(move |socket| handle_terminal_socket(socket, engine, id, cols, rows)))
}

#[derive(Deserialize)]
struct TermClientMsg {
    #[serde(rename = "type")]
    msg_type: String,
    data: Option<String>,
    cols: Option<u32>,
    rows: Option<u32>,
}

async fn handle_terminal_socket(
    socket: WebSocket,
    engine: DeployEngine,
    server_id: String,
    cols: u32,
    rows: u32,
) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let runner = match engine.ssh_runner(&server_id) {
        Ok(r) => r,
        Err(e) => {
            let _ = ws_tx
                .send(Message::Text(format!("\r\n[连接错误] {e}\r\n").into()))
                .await;
            return;
        }
    };
    let mut pty = match runner.open_pty(cols, rows).await {
        Ok(p) => p,
        Err(e) => {
            let _ = ws_tx
                .send(Message::Text(format!("\r\n[SSH PTY 启动失败] {e}\r\n").into()))
                .await;
            return;
        }
    };

    loop {
        tokio::select! {
            msg = ws_rx.next() => {
                match msg {
                    Some(Ok(Message::Text(txt))) => {
                        if let Ok(parsed) = serde_json::from_str::<TermClientMsg>(&txt) {
                            match parsed.msg_type.as_str() {
                                "input" => {
                                    if let Some(d) = parsed.data {
                                        if pty.channel.data(d.as_bytes()).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                                "resize" => {
                                    if let (Some(c), Some(r)) = (parsed.cols, parsed.rows) {
                                        let _ = pty.channel.window_change(c.max(20), r.max(8), 0, 0).await;
                                    }
                                }
                                _ => {}
                            }
                        } else if pty.channel.data(txt.as_bytes()).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Binary(bin))) => {
                        if pty.channel.data(&bin[..]).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => {
                        let _ = pty.channel.close().await;
                        break;
                    }
                    _ => {}
                }
            }
            ch_msg = pty.channel.wait() => {
                match ch_msg {
                    Some(russh::ChannelMsg::Data { data }) => {
                        let text = String::from_utf8_lossy(&data).to_string();
                        if ws_tx.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    Some(russh::ChannelMsg::ExtendedData { data, .. }) => {
                        let text = String::from_utf8_lossy(&data).to_string();
                        if ws_tx.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    Some(russh::ChannelMsg::Eof) | Some(russh::ChannelMsg::Close) | None => {
                        let _ = ws_tx.send(Message::Text("\r\n[会话已结束]\r\n".into())).await;
                        break;
                    }
                    _ => {}
                }
            }
        }
    }
}

// ---------- Workflows ----------

async fn list_workflows(
    State(state): State<AppState>,
    Query(q): Query<WsFilter>,
) -> Json<Value> {
    Json(json!({
        "workflows": state.engine.store.list_workflows(q.workspace_id.as_deref())
    }))
}

async fn create_workflow(
    State(state): State<AppState>,
    Json(wf): Json<Workflow>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let saved = state.engine.store.save_workflow(wf)?;
    Ok((StatusCode::CREATED, Json(json!({ "workflow": saved }))))
}

async fn update_workflow(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(mut wf): Json<Workflow>,
) -> ApiResult<Json<Value>> {
    wf.id = id;
    let saved = state.engine.store.save_workflow(wf)?;
    Ok(Json(json!({ "workflow": saved })))
}

async fn delete_workflow(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    state.engine.store.delete_workflow(&id)?;
    Ok(Json(json!({ "ok": true })))
}

async fn workflow_to_yaml(Json(wf): Json<Workflow>) -> ApiResult<Json<Value>> {
    let yaml = workflow::export_yaml(&wf)?;
    Ok(Json(json!({ "yaml": yaml })))
}

#[derive(Deserialize)]
struct FromYamlReq {
    workspace_id: String,
    yaml: String,
}

async fn workflow_from_yaml(Json(req): Json<FromYamlReq>) -> ApiResult<Json<Value>> {
    let wf = workflow::parse_yaml(&req.yaml, &req.workspace_id)?;
    Ok(Json(json!({ "workflow": wf })))
}

// ---------- Local Packages ----------

#[derive(Deserialize)]
struct PkgQuery {
    project_id: Option<String>,
    workspace_id: Option<String>,
}

async fn list_local_packages(
    State(state): State<AppState>,
    Query(q): Query<PkgQuery>,
) -> ApiResult<Json<Value>> {
    let known_ids: Vec<String> = state
        .engine
        .store
        .list_services(q.workspace_id.as_deref())
        .into_iter()
        .map(|s| s.id)
        .collect();
    let res = packages::list_packages(
        &state.engine.store.packages_dir(),
        q.project_id.as_deref(),
        &known_ids,
    )?;
    Ok(Json(serde_json::to_value(res).unwrap()))
}

#[derive(Deserialize)]
struct PkgDeleteReq {
    filenames: Vec<String>,
}

async fn delete_local_packages(
    State(state): State<AppState>,
    Json(req): Json<PkgDeleteReq>,
) -> ApiResult<Json<Value>> {
    let res = packages::delete_packages(&state.engine.store.packages_dir(), &req.filenames)?;
    Ok(Json(serde_json::to_value(res).unwrap()))
}

#[derive(Deserialize)]
struct PkgPruneReq {
    #[serde(default = "default_keep_2")]
    keep: usize,
    project_id: Option<String>,
    workspace_id: Option<String>,
}

fn default_keep_2() -> usize {
    2
}

async fn prune_local_packages(
    State(state): State<AppState>,
    Json(req): Json<PkgPruneReq>,
) -> ApiResult<Json<Value>> {
    let known_ids: Vec<String> = state
        .engine
        .store
        .list_services(req.workspace_id.as_deref())
        .into_iter()
        .map(|s| s.id)
        .collect();
    let res = packages::prune_packages(
        &state.engine.store.packages_dir(),
        req.keep,
        req.project_id.as_deref(),
        &known_ids,
    )?;
    Ok(Json(serde_json::to_value(res).unwrap()))
}

// ---------- Deploy Preview & Tasks ----------

async fn deploy_preview(
    State(state): State<AppState>,
    Json(opts): Json<DeployOptions>,
) -> ApiResult<Json<Value>> {
    let ws = state.engine.store.get_workspace(&opts.workspace_id);
    let env = opts
        .env_id
        .as_deref()
        .and_then(|id| state.engine.store.get_environment(id));
    let srv = opts
        .server_id
        .as_deref()
        .and_then(|id| state.engine.store.get_server_sanitized(id));
    let services = state.engine.store.list_services(Some(&opts.workspace_id));
    let preview = nativehost::preview_deploy(
        ws.as_ref(),
        env.as_ref(),
        srv.as_ref(),
        &services,
        &opts.service_ids,
        opts.version.as_deref(),
        opts.package_only,
    )?;
    Ok(Json(serde_json::to_value(preview).unwrap()))
}

async fn launch_deploy_task(
    State(state): State<AppState>,
    Json(mut opts): Json<DeployOptions>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let ver = opts
        .version
        .as_deref()
        .filter(|v| !v.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(default_version);
    opts.version = Some(ver.clone());

    let all_services = state.engine.store.list_services(Some(&opts.workspace_id));
    let (_, selected) =
        nativehost::validate_and_select_services(&all_services, &opts.service_ids, Some(&ver))?;
    let selected_ids: Vec<String> = selected.iter().map(|s| s.id.clone()).collect();
    opts.service_ids = selected_ids.clone();

    let engine = state.engine.clone();
    if opts.package_only {
        let summary = state.engine.tasks.launch(
            LaunchMeta {
                title: format!("离线打包 ({} 项) @ {ver}", selected_ids.len()),
                action: "package".into(),
                workspace_id: opts.workspace_id.clone(),
                env_id: opts.env_id.clone().unwrap_or_default(),
                server_id: "local".into(),
                server_name: "本机离线包".into(),
                service_ids: selected_ids,
                version: ver,
            },
            move |handle| async move {
                let _ = nativehost::package_services_only(
                    engine.store.clone(),
                    &opts,
                    Some(&handle.cancel),
                    Some(handle.log_callback()),
                    Some(handle.progress_callback()),
                )
                .await?;
                Ok(())
            },
        )?;
        return Ok((StatusCode::ACCEPTED, Json(json!({ "task": summary }))));
    }

    let sid = opts
        .server_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| CoreError::BadRequest("请先选择目标服务器".into()))?;
    let srv = state.engine.store.get_server_decrypted(&sid)?;
    let srv_name = srv.name.clone();

    let summary = state.engine.tasks.launch(
        LaunchMeta {
            title: format!("一键发布 ({} 项) -> {srv_name} @ {ver}", selected_ids.len()),
            action: "deploy".into(),
            workspace_id: opts.workspace_id.clone(),
            env_id: opts.env_id.clone().unwrap_or_default(),
            server_id: sid.clone(),
            server_name: srv_name,
            service_ids: selected_ids,
            version: ver,
        },
        move |handle| async move {
            let runner = engine.ssh_runner(&sid)?;
            let _ = nativehost::deploy_services(
                engine.store.clone(),
                &runner,
                &opts,
                Some(&handle.cancel),
                Some(handle.log_callback()),
                Some(handle.progress_callback()),
            )
            .await?;
            Ok(())
        },
    )?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "task": summary }))))
}

#[derive(Deserialize)]
struct ActionTaskReq {
    workspace_id: Option<String>,
    env_id: Option<String>,
    server_id: String,
    action: String,
    #[serde(default = "default_all")]
    service_id: String,
    target_release: Option<String>,
}

async fn launch_action_task(
    State(state): State<AppState>,
    Json(req): Json<ActionTaskReq>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let srv = state.engine.store.get_server_decrypted(&req.server_id)?;
    let env = req
        .env_id
        .as_deref()
        .and_then(|eid| state.engine.store.get_environment(eid));
    let root = effective_deploy_root(env.as_ref(), &srv);
    let svc = state
        .engine
        .store
        .get_service(req.workspace_id.as_deref(), &req.service_id);
    let cat_hint = svc.map(|s| s.category);

    let engine = state.engine.clone();
    let srv_name = srv.name.clone();
    let sid = req.server_id.clone();
    let action = req.action.clone();
    let service_id = req.service_id.clone();
    let target_release = req.target_release.clone();

    let summary = state.engine.tasks.launch(
        LaunchMeta {
            title: format!("{} {} @ {srv_name}", action.to_uppercase(), service_id),
            action: action.clone(),
            workspace_id: req.workspace_id.unwrap_or_default(),
            env_id: req.env_id.unwrap_or_default(),
            server_id: sid.clone(),
            server_name: srv_name,
            service_ids: vec![service_id.clone()],
            version: target_release.clone().unwrap_or_default(),
        },
        move |handle| async move {
            let pcb = handle.progress_callback();
            let lcb = handle.log_callback();
            pcb(
                &format!("正在执行 {} {}", action.to_uppercase(), service_id),
                &service_id,
                0,
                1,
            );
            let runner = engine.ssh_runner(&sid)?;
            let out = nativehost::remote_service_action(
                &runner,
                &root,
                &action,
                &service_id,
                cat_hint.as_deref(),
                target_release.as_deref(),
                200,
                Some(&handle.cancel),
                Some(lcb.clone()),
            )
            .await?;
            if !out.is_empty() {
                for line in out.lines() {
                    lcb(line);
                }
            }
            pcb(
                &format!("已完成 {} {}", action.to_uppercase(), service_id),
                &service_id,
                1,
                1,
            );
            Ok(())
        },
    )?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "task": summary }))))
}

#[derive(Deserialize)]
struct WorkflowRunReq {
    workflow_id: String,
    env_id: Option<String>,
    server_id: Option<String>,
    version: Option<String>,
    #[serde(default)]
    variables: HashMap<String, String>,
    service_ids: Option<Vec<String>>,
}

async fn launch_workflow_task(
    State(state): State<AppState>,
    Json(req): Json<WorkflowRunReq>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let wf = state
        .engine
        .store
        .get_workflow(&req.workflow_id)
        .ok_or_else(|| CoreError::NotFound(format!("未找到自定义流程: {}", req.workflow_id)))?;
    let ws = state.engine.store.get_workspace(&wf.workspace_id);
    let env = req
        .env_id
        .as_deref()
        .and_then(|eid| state.engine.store.get_environment(eid));
    let server = match req.server_id.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(sid) => Some(state.engine.store.get_server_decrypted(sid)?),
        None => None,
    };

    let server_id = server
        .as_ref()
        .map(|s| s.id.clone())
        .unwrap_or_else(|| "local".into());
    let server_name = server
        .as_ref()
        .map(|s| s.name.clone())
        .unwrap_or_else(|| "本地执行".into());
    let ver = req
        .version
        .as_deref()
        .filter(|v| !v.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(default_version);

    let engine = state.engine.clone();
    let wf_name = wf.name.clone();
    let ws_id = wf.workspace_id.clone();

    let summary = state.engine.tasks.launch(
        LaunchMeta {
            title: format!("执行流程「{wf_name}」-> {server_name}"),
            action: "workflow".into(),
            workspace_id: ws_id,
            env_id: req.env_id.clone().unwrap_or_default(),
            server_id,
            server_name,
            service_ids: req.service_ids.clone().unwrap_or_default(),
            version: ver.clone(),
        },
        move |handle| async move {
            let _ = workflow::run_workflow(
                engine.store.clone(),
                WorkflowRunParams {
                    workflow: wf,
                    workspace: ws,
                    env,
                    server,
                    version: Some(ver),
                    override_vars: req.variables,
                    service_ids_override: req.service_ids,
                },
                Some(&handle.cancel),
                Some(handle.log_callback()),
                Some(handle.progress_callback()),
            )
            .await?;
            Ok(())
        },
    )?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "task": summary }))))
}

async fn list_tasks(
    State(state): State<AppState>,
    Query(q): Query<WsFilter>,
) -> Json<Value> {
    let tasks = state.engine.tasks.list_recent(40);
    let history = state
        .engine
        .store
        .list_history(50, q.workspace_id.as_deref());
    Json(json!({
        "tasks": tasks,
        "history": history
    }))
}

async fn get_task(State(state): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let (summary, logs) = state.engine.tasks.get_snapshot(&id)?;
    Ok(Json(json!({ "task": summary, "logs": logs })))
}

async fn cancel_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let summary = state.engine.tasks.cancel_task(&id)?;
    Ok(Json(json!({ "task": summary })))
}

async fn stream_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Sse<impl Stream<Item = Result<Event, Infallible>>>> {
    let (summary, snapshot, mut rx) = state.engine.tasks.subscribe(&id)?;

    let stream = async_stream::stream! {
        let prog_json = serde_json::to_string(&json!({ "task": summary })).unwrap_or_default();
        yield Ok(Event::default().event("progress").data(prog_json));

        for line in snapshot {
            let data = serde_json::to_string(&json!({ "line": line })).unwrap_or_default();
            yield Ok(Event::default().event("log").data(data));
        }

        if summary.status != "running" {
            let done = serde_json::to_string(&json!({
                "status": summary.status,
                "error": summary.error,
                "task": summary
            })).unwrap_or_default();
            yield Ok(Event::default().event("done").data(done));
            return;
        }

        loop {
            match rx.recv().await {
                Ok(TaskEvent::Progress { task }) => {
                    let data = serde_json::to_string(&json!({ "task": task })).unwrap_or_default();
                    yield Ok(Event::default().event("progress").data(data));
                }
                Ok(TaskEvent::Log { line }) => {
                    let data = serde_json::to_string(&json!({ "line": line })).unwrap_or_default();
                    yield Ok(Event::default().event("log").data(data));
                }
                Ok(TaskEvent::Done { status, error, task }) => {
                    let data = serde_json::to_string(&json!({
                        "status": status,
                        "error": error,
                        "task": task
                    })).unwrap_or_default();
                    yield Ok(Event::default().event("done").data(data));
                    break;
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    };

    let _ = HeaderValue::from_static("no-cache");
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15))))
}

// ---------- Generic Workspace Templates ----------

#[derive(Deserialize)]
struct CreateFromTemplateReq {
    template_id: String,
    name: Option<String>,
    #[serde(default)]
    repo_root: String,
}

async fn create_workspace_from_template(
    State(state): State<AppState>,
    Json(body): Json<CreateFromTemplateReq>,
) -> ApiResult<Json<Value>> {
    let ws = state.engine.store.create_workspace_from_template(
        &body.template_id,
        body.name.as_deref(),
        &body.repo_root,
    )?;
    let envs = state.engine.store.list_environments(Some(&ws.id));
    let services = state.engine.store.list_services(Some(&ws.id));
    let workflows = state.engine.store.list_workflows(Some(&ws.id));
    Ok(Json(json!({
        "workspace": ws,
        "environments": envs,
        "services": services,
        "workflows": workflows,
    })))
}

// ---------- HexHub-Style SFTP File Browser ----------

#[derive(Deserialize)]
struct SftpPathQuery {
    #[serde(default)]
    path: String,
}

async fn sftp_list_dir(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<SftpPathQuery>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    let res = runner.sftp_list_dir(&q.path).await?;
    Ok(Json(serde_json::to_value(res).unwrap_or_else(|_| json!({}))))
}

async fn sftp_read_text(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<SftpPathQuery>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    let content = runner.sftp_read_text(&q.path, 2 * 1024 * 1024).await?;
    Ok(Json(json!({ "path": q.path, "content": content })))
}

#[derive(Deserialize)]
struct SftpWriteReq {
    path: String,
    content: String,
}

async fn sftp_write_text(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SftpWriteReq>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    runner.sftp_write_text(&body.path, &body.content).await?;
    Ok(Json(json!({ "ok": true, "path": body.path })))
}

#[derive(Deserialize)]
struct SftpUploadReq {
    local_path: String,
    remote_path: String,
    mode: Option<u32>,
}

async fn sftp_upload_file(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SftpUploadReq>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    let local = expand_home(&body.local_path);
    runner
        .upload_file(&local, &body.remote_path, body.mode.unwrap_or(0o644), None, None)
        .await?;
    Ok(Json(json!({ "ok": true, "remote_path": body.remote_path })))
}

#[derive(Deserialize)]
struct SftpDownloadReq {
    remote_path: String,
    local_path: String,
}

async fn sftp_download_file(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SftpDownloadReq>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    let local = expand_home(&body.local_path);
    let bytes = runner.sftp_download_file(&body.remote_path, &local).await?;
    Ok(Json(json!({
        "ok": true,
        "local_path": local.to_string_lossy(),
        "bytes": bytes
    })))
}

#[derive(Deserialize)]
struct SftpMkdirReq {
    path: String,
}

async fn sftp_mkdir(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SftpMkdirReq>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    runner.sftp_mkdir(&body.path).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct SftpRemoveReq {
    path: String,
    #[serde(default)]
    is_dir: bool,
}

async fn sftp_remove(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SftpRemoveReq>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    runner.sftp_remove(&body.path, body.is_dir).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct SftpRenameReq {
    old_path: String,
    new_path: String,
}

async fn sftp_rename(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SftpRenameReq>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    runner.sftp_rename(&body.old_path, &body.new_path).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
#[serde(untagged)]
enum ChmodModeInput {
    Num(u32),
    Str(String),
}

impl ChmodModeInput {
    fn parse(self) -> Result<u32, CoreError> {
        let val = match self {
            ChmodModeInput::Num(n) => n,
            ChmodModeInput::Str(s) => {
                let cleaned = s
                    .trim()
                    .trim_start_matches("0o")
                    .trim_start_matches("0O");
                if cleaned.is_empty() {
                    return Err(CoreError::BadRequest("权限模式不能为空".into()));
                }
                u32::from_str_radix(cleaned, 8).map_err(|_| {
                    CoreError::BadRequest(format!(
                        "非法八进制权限格式: {s:?}（示例：755 或 0644）"
                    ))
                })?
            }
        };
        if val > 0o7777 {
            return Err(CoreError::BadRequest(format!("权限值超出范围: {val:o}")));
        }
        Ok(val)
    }
}

#[derive(Deserialize)]
struct SftpChmodReq {
    path: String,
    mode: ChmodModeInput,
}

async fn sftp_chmod(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SftpChmodReq>,
) -> ApiResult<Json<Value>> {
    let mode = body.mode.parse()?;
    let runner = state.engine.ssh_runner(&id)?;
    runner.sftp_chmod(&body.path, mode).await?;
    Ok(Json(json!({
        "ok": true,
        "path": body.path,
        "mode": format!("{mode:04o}")
    })))
}

#[derive(Deserialize)]
struct SftpTouchReq {
    path: String,
}

async fn sftp_touch(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SftpTouchReq>,
) -> ApiResult<Json<Value>> {
    let runner = state.engine.ssh_runner(&id)?;
    runner.sftp_create_file(&body.path).await?;
    Ok(Json(json!({ "ok": true, "path": body.path })))
}

#[derive(Deserialize)]
struct SftpUploadRawQuery {
    path: String,
    mode: Option<String>,
}

async fn sftp_upload_raw(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<SftpUploadRawQuery>,
    body: Bytes,
) -> ApiResult<Json<Value>> {
    if q.path.trim().is_empty() {
        return Err(CoreError::BadRequest("缺少目标远端路径 query 参数 path".into()).into());
    }
    let parsed_mode = match q.mode.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(m) => Some(ChmodModeInput::Str(m.to_string()).parse()?),
        None => None,
    };
    let runner = state.engine.ssh_runner(&id)?;
    let bytes = runner.sftp_write_bytes(&q.path, &body).await?;
    if let Some(m) = parsed_mode {
        let _ = runner.sftp_chmod(&q.path, m).await;
    }
    Ok(Json(json!({
        "ok": true,
        "path": q.path,
        "bytes": bytes
    })))
}

async fn sftp_copy_from(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SftpCopyFromReq>,
) -> ApiResult<Json<Value>> {
    let plan = body.into_plan(&id)?;
    let dst_runner = state.engine.ssh_runner(&id)?;
    let res = if plan.source_server_id == id {
        sftp_ops::execute_copy_from(&dst_runner, &dst_runner, &id, &plan).await?
    } else {
        let src_runner = state.engine.ssh_runner(&plan.source_server_id)?;
        sftp_ops::execute_copy_from(&src_runner, &dst_runner, &id, &plan).await?
    };

    let mut payload = json!({
        "ok": true,
        "copied": res.copied,
        "bytes": res.bytes,
        "cut": res.cut,
        "source_server_id": plan.source_server_id,
    });
    if let Some((src, dst)) = plan.legacy_single {
        payload["source_path"] = json!(src);
        payload["target_path"] = json!(dst);
    }
    if let Some(target_dir) = plan.batch_target_dir {
        payload["target_dir"] = json!(target_dir);
    }
    Ok(Json(payload))
}

#[derive(Deserialize)]
struct SftpUploadDirReq {
    local_dir: String,
    remote_dir: String,
}

async fn sftp_upload_dir(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SftpUploadDirReq>,
) -> ApiResult<Json<Value>> {
    if body.local_dir.trim().is_empty() || body.remote_dir.trim().is_empty() {
        return Err(CoreError::BadRequest("local_dir 与 remote_dir 均不能为空".into()).into());
    }
    let local_dir = expand_home(&body.local_dir);
    if !local_dir.exists() {
        return Err(
            CoreError::NotFound(format!("本地目录不存在: {}", local_dir.display())).into(),
        );
    }
    if !local_dir.is_dir() {
        return Err(
            CoreError::BadRequest(format!("目标路径不是目录: {}", local_dir.display())).into(),
        );
    }
    let runner = state.engine.ssh_runner(&id)?;
    let res = sftp_ops::execute_upload_dir(&runner, &local_dir, &body.remote_dir).await?;
    Ok(Json(json!({
        "ok": true,
        "remote_dir": res.remote_dir,
        "folder_name": res.folder_name,
        "bytes": res.bytes
    })))
}

#[derive(Deserialize)]
struct SftpDownloadDirReq {
    remote_path: String,
    local_archive_path: String,
}

async fn sftp_download_dir(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SftpDownloadDirReq>,
) -> ApiResult<Json<Value>> {
    if body.remote_path.trim().is_empty() || body.local_archive_path.trim().is_empty() {
        return Err(
            CoreError::BadRequest("remote_path 与 local_archive_path 均不能为空".into()).into(),
        );
    }
    let _ = sftp_ops::split_remote_parent_and_name(&body.remote_path)?;
    let local_archive = expand_home(&body.local_archive_path);
    let runner = state.engine.ssh_runner(&id)?;
    let res = sftp_ops::execute_download_dir(&runner, &body.remote_path, &local_archive).await?;
    Ok(Json(json!({
        "ok": true,
        "local_path": res.local_path,
        "bytes": res.bytes
    })))
}

#[derive(Deserialize)]
struct SftpCompressReq {
    base_dir: String,
    names: Vec<String>,
    archive_name: String,
    #[serde(default)]
    format: Option<String>,
}

async fn sftp_compress(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SftpCompressReq>,
) -> ApiResult<Json<Value>> {
    let _ = sftp_ops::build_compress_command(
        &body.base_dir,
        &body.names,
        &body.archive_name,
        body.format.as_deref(),
    )?;
    let runner = state.engine.ssh_runner(&id)?;
    let archive_path = sftp_ops::execute_compress(
        &runner,
        &body.base_dir,
        &body.names,
        &body.archive_name,
        body.format.as_deref(),
    )
    .await?;
    Ok(Json(json!({
        "ok": true,
        "archive_path": archive_path
    })))
}

#[derive(Deserialize)]
struct SftpExtractReq {
    archive_path: String,
    #[serde(default)]
    target_dir: Option<String>,
}

async fn sftp_extract(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SftpExtractReq>,
) -> ApiResult<Json<Value>> {
    let _ = sftp_ops::build_extract_command(&body.archive_path, body.target_dir.as_deref())?;
    let runner = state.engine.ssh_runner(&id)?;
    let target_dir =
        sftp_ops::execute_extract(&runner, &body.archive_path, body.target_dir.as_deref()).await?;
    Ok(Json(json!({
        "ok": true,
        "target_dir": target_dir
    })))
}

// ---------- Local Filesystem Browser (Dual-Pane SFTP) ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalFileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub modified_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalFsListResult {
    pub cwd: String,
    pub parent: Option<String>,
    pub entries: Vec<LocalFileEntry>,
}

pub fn list_local_dir(raw_path: &str) -> Result<LocalFsListResult, CoreError> {
    let trimmed = raw_path.trim();
    let target = if trimmed.is_empty() || trimmed == "~" {
        dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"))
    } else {
        expand_home(trimmed)
    };

    if !target.exists() {
        return Err(CoreError::NotFound(format!(
            "本地目录不存在: {}",
            target.display()
        )));
    }
    if !target.is_dir() {
        return Err(CoreError::BadRequest(format!(
            "目标路径不是目录: {}",
            target.display()
        )));
    }

    let cwd_path = std::fs::canonicalize(&target).unwrap_or(target);
    let parent = cwd_path.parent().map(|p| p.to_string_lossy().to_string());

    let rd = std::fs::read_dir(&cwd_path)
        .map_err(|e| CoreError::BadRequest(format!("读取本地目录失败 ({}): {e}", cwd_path.display())))?;

    let mut entries = Vec::new();
    for item in rd.flatten() {
        let entry_path = item.path();
        let name = item.file_name().to_string_lossy().to_string();
        let sym_meta = std::fs::symlink_metadata(&entry_path).ok();
        let meta = std::fs::metadata(&entry_path).ok();
        let is_symlink = sym_meta
            .as_ref()
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false);
        let eff_meta = meta.as_ref().or(sym_meta.as_ref());
        let is_dir = eff_meta.map(|m| m.is_dir()).unwrap_or(false);
        let size = if is_dir {
            0
        } else {
            eff_meta.map(|m| m.len()).unwrap_or(0)
        };
        let modified_at = eff_meta
            .and_then(|m| m.modified().ok())
            .map(|st| {
                let dt: chrono::DateTime<chrono::Local> = st.into();
                dt.format("%Y-%m-%d %H:%M").to_string()
            })
            .unwrap_or_default();

        entries.push(LocalFileEntry {
            name,
            path: entry_path.to_string_lossy().to_string(),
            is_dir,
            is_symlink,
            size,
            modified_at,
        });
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(LocalFsListResult {
        cwd: cwd_path.to_string_lossy().to_string(),
        parent,
        entries,
    })
}

#[derive(Deserialize)]
struct LocalFsQuery {
    #[serde(default)]
    path: String,
}

async fn local_fs_list(Query(q): Query<LocalFsQuery>) -> ApiResult<Json<LocalFsListResult>> {
    let path = q.path;
    let res = tokio::task::spawn_blocking(move || list_local_dir(&path))
        .await
        .map_err(|e| CoreError::Internal(format!("读取本地目录线程异常: {e}")))??;
    Ok(Json(res))
}

// ---------- Persistent Command Snippets ----------

async fn list_snippets(State(state): State<AppState>) -> Json<Value> {
    Json(json!({ "snippets": state.engine.store.list_snippets() }))
}

async fn create_snippet(
    State(state): State<AppState>,
    Json(snippet): Json<CommandSnippet>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let saved = state.engine.store.save_snippet(snippet)?;
    Ok((StatusCode::CREATED, Json(json!({ "snippet": saved }))))
}

async fn update_snippet(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(mut snippet): Json<CommandSnippet>,
) -> ApiResult<Json<Value>> {
    snippet.id = id;
    let saved = state.engine.store.save_snippet(snippet)?;
    Ok(Json(json!({ "snippet": saved })))
}

async fn delete_snippet(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    state.engine.store.delete_snippet(&id)?;
    Ok(Json(json!({ "ok": true })))
}

// ---------- SSH Local Port-Forwarding Tunnels ----------

#[derive(Deserialize)]
struct TunnelQuery {
    server_id: Option<String>,
}

async fn list_tunnels(
    State(state): State<AppState>,
    Query(q): Query<TunnelQuery>,
) -> Json<Value> {
    Json(json!({
        "tunnels": state.tunnels.list(q.server_id.as_deref())
    }))
}

async fn start_tunnel(
    State(state): State<AppState>,
    Json(cfg): Json<TunnelConfig>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let info = state.tunnels.start(state.engine.clone(), cfg).await?;
    Ok((StatusCode::CREATED, Json(json!({ "tunnel": info }))))
}

async fn stop_tunnel(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    state.tunnels.stop(&id).await?;
    Ok(Json(json!({ "ok": true, "id": id })))
}

// ---------- Toolkit: Local LAN File Transfer ----------

async fn transfer_status(State(state): State<AppState>) -> Json<Value> {
    Json(serde_json::to_value(state.transfer.status()).unwrap_or_else(|_| json!({})))
}

#[derive(Deserialize)]
struct TransferStartReq {
    port: Option<u16>,
    receive_dir: Option<String>,
    require_pin: Option<bool>,
}

async fn transfer_start(
    State(state): State<AppState>,
    Json(body): Json<TransferStartReq>,
) -> ApiResult<Json<Value>> {
    let st = state
        .transfer
        .start(body.port, body.receive_dir, body.require_pin)
        .await
        .map_err(CoreError::BadRequest)?;
    Ok(Json(serde_json::to_value(st).unwrap_or_else(|_| json!({}))))
}

async fn transfer_stop(State(state): State<AppState>) -> Json<Value> {
    let st = state.transfer.stop();
    Json(serde_json::to_value(st).unwrap_or_else(|_| json!({})))
}

#[derive(Deserialize)]
struct TransferShareReq {
    paths: Vec<String>,
}

async fn transfer_share(
    State(state): State<AppState>,
    Json(body): Json<TransferShareReq>,
) -> ApiResult<Json<Value>> {
    let st = state
        .transfer
        .add_shared_paths(body.paths)
        .map_err(CoreError::BadRequest)?;
    Ok(Json(serde_json::to_value(st).unwrap_or_else(|_| json!({}))))
}

async fn transfer_unshare(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Json<Value> {
    let st = state.transfer.remove_shared(&id);
    Json(serde_json::to_value(st).unwrap_or_else(|_| json!({})))
}

async fn transfer_remove_received(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Json<Value> {
    let st = state.transfer.remove_received(&id);
    Json(serde_json::to_value(st).unwrap_or_else(|_| json!({})))
}

#[derive(Deserialize)]
struct TransferClipReq {
    text: String,
    sender: Option<String>,
}

async fn transfer_add_clip(
    State(state): State<AppState>,
    Json(body): Json<TransferClipReq>,
) -> ApiResult<Json<Value>> {
    let st = state
        .transfer
        .add_clip(body.sender.as_deref().unwrap_or("本机桌面端"), &body.text)
        .map_err(CoreError::BadRequest)?;
    Ok(Json(serde_json::to_value(st).unwrap_or_else(|_| json!({}))))
}

async fn transfer_remove_clip(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Json<Value> {
    let st = state.transfer.remove_clip(&id);
    Json(serde_json::to_value(st).unwrap_or_else(|_| json!({})))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn local_fs_list_sorts_dirs_first_and_handles_errors() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("beta_dir")).unwrap();
        fs::create_dir(dir.path().join("Alpha_dir")).unwrap();
        fs::write(dir.path().join("z_file.txt"), b"hello").unwrap();
        fs::write(dir.path().join("a_file.txt"), b"world!").unwrap();

        let res = list_local_dir(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(res.entries.len(), 4);
        assert!(res.entries[0].is_dir);
        assert_eq!(res.entries[0].name, "Alpha_dir");
        assert!(res.entries[1].is_dir);
        assert_eq!(res.entries[1].name, "beta_dir");
        assert!(!res.entries[2].is_dir);
        assert_eq!(res.entries[2].name, "a_file.txt");
        assert_eq!(res.entries[2].size, 6);
        assert_eq!(res.entries[3].name, "z_file.txt");
        assert_eq!(res.entries[3].size, 5);
        assert!(res.parent.is_some());

        // 文件路径作为目录列出应返回 BadRequest
        let file_err = list_local_dir(dir.path().join("a_file.txt").to_str().unwrap());
        assert!(matches!(file_err, Err(CoreError::BadRequest(_))));

        // 不存在目录应返回 NotFound
        let missing_err = list_local_dir(dir.path().join("no-such-dir").to_str().unwrap());
        assert!(matches!(missing_err, Err(CoreError::NotFound(_))));

        // 空路径默认回退到用户主目录
        let home_res = list_local_dir("").unwrap();
        assert!(!home_res.cwd.is_empty());
    }

    #[test]
    fn chmod_mode_parsing_accepts_octal_strings_and_numbers() {
        assert_eq!(ChmodModeInput::Str("755".into()).parse().unwrap(), 0o755);
        assert_eq!(ChmodModeInput::Str("0644".into()).parse().unwrap(), 0o644);
        assert_eq!(ChmodModeInput::Str("0o600".into()).parse().unwrap(), 0o600);
        assert_eq!(ChmodModeInput::Num(0o755).parse().unwrap(), 0o755);
        assert!(ChmodModeInput::Str("999".into()).parse().is_err());
        assert!(ChmodModeInput::Num(0o10000).parse().is_err());
    }

    #[tokio::test]
    async fn tunnel_manager_validates_inputs_and_stops_cleanly() {
        let dir = tempdir().unwrap();
        let engine = DeployEngine::open(Some(dir.path().to_path_buf())).unwrap();
        let mgr = TunnelManager::new();
        assert!(mgr.list(None).is_empty());

        let stop_err = mgr.stop("tun-missing").await;
        assert!(matches!(stop_err, Err(CoreError::NotFound(_))));

        let zero_port_err = mgr
            .start(
                engine.clone(),
                TunnelConfig {
                    id: String::new(),
                    server_id: "srv-x".into(),
                    name: "bad".into(),
                    local_host: "127.0.0.1".into(),
                    local_port: 0,
                    remote_host: "127.0.0.1".into(),
                    remote_port: 0,
                },
            )
            .await;
        assert!(matches!(zero_port_err, Err(CoreError::BadRequest(_))));

        let missing_srv_err = mgr
            .start(
                engine,
                TunnelConfig {
                    id: String::new(),
                    server_id: "srv-missing".into(),
                    name: "db".into(),
                    local_host: "127.0.0.1".into(),
                    local_port: 0,
                    remote_host: "127.0.0.1".into(),
                    remote_port: 5432,
                },
            )
            .await;
        assert!(matches!(missing_srv_err, Err(CoreError::NotFound(_))));
    }

    #[tokio::test]
    async fn sftp_routes_validate_requests_and_status_codes() {
        let dir = tempdir().unwrap();
        let engine = DeployEngine::open(Some(dir.path().to_path_buf())).unwrap();
        let state = AppState {
            engine,
            transfer: TransferHub::new(),
            tunnels: TunnelManager::new(),
            desktop_token: "test-token".into(),
            mode: "desktop-embedded".into(),
            app_version: "0.3.1-test".into(),
        };

        // 1. copy-from: invalid empty items -> 400 Bad Request
        let bad_copy: SftpCopyFromReq = serde_json::from_value(json!({
            "source_server_id": "srv-a",
            "target_dir": "/opt/app",
            "items": []
        }))
        .unwrap();
        let err = sftp_copy_from(State(state.clone()), Path("srv-b".into()), Json(bad_copy))
            .await
            .unwrap_err();
        assert_eq!(err.into_response().status(), StatusCode::BAD_REQUEST);

        // 2. copy-from: valid legacy payload but missing server -> 404 Not Found
        let legacy_copy: SftpCopyFromReq = serde_json::from_value(json!({
            "source_server_id": "srv-a",
            "source_path": "/tmp/a.txt",
            "target_path": "/tmp/b.txt"
        }))
        .unwrap();
        let err = sftp_copy_from(
            State(state.clone()),
            Path("srv-missing".into()),
            Json(legacy_copy),
        )
        .await
        .unwrap_err();
        assert_eq!(err.into_response().status(), StatusCode::NOT_FOUND);

        // 3. upload-dir: missing local dir -> 404 Not Found; file instead of dir -> 400 Bad Request
        let err = sftp_upload_dir(
            State(state.clone()),
            Path("srv-a".into()),
            Json(SftpUploadDirReq {
                local_dir: dir.path().join("nope").to_string_lossy().to_string(),
                remote_dir: "/opt/app".into(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.into_response().status(), StatusCode::NOT_FOUND);

        let dummy_file = dir.path().join("single.txt");
        fs::write(&dummy_file, b"x").unwrap();
        let err = sftp_upload_dir(
            State(state.clone()),
            Path("srv-a".into()),
            Json(SftpUploadDirReq {
                local_dir: dummy_file.to_string_lossy().to_string(),
                remote_dir: "/opt/app".into(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.into_response().status(), StatusCode::BAD_REQUEST);

        // 4. download-dir: root "/" rejected -> 400 Bad Request
        let err = sftp_download_dir(
            State(state.clone()),
            Path("srv-a".into()),
            Json(SftpDownloadDirReq {
                remote_path: "/".into(),
                local_archive_path: dir.path().join("out.tar.gz").to_string_lossy().to_string(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.into_response().status(), StatusCode::BAD_REQUEST);

        // 5. compress: path traversal rejected -> 400 Bad Request
        let err = sftp_compress(
            State(state.clone()),
            Path("srv-a".into()),
            Json(SftpCompressReq {
                base_dir: "/opt/app".into(),
                names: vec!["../etc".into()],
                archive_name: "bad.tar.gz".into(),
                format: Some("tar.gz".into()),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.into_response().status(), StatusCode::BAD_REQUEST);

        // 6. extract: unsupported format rejected -> 400 Bad Request
        let err = sftp_extract(
            State(state.clone()),
            Path("srv-a".into()),
            Json(SftpExtractReq {
                archive_path: "/opt/app/file.rar".into(),
                target_dir: None,
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.into_response().status(), StatusCode::BAD_REQUEST);

        // 7. Router builds cleanly with all new SFTP endpoints registered
        let _router = build_router(state);
    }
}
