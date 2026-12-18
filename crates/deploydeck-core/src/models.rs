use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// 顶层工作空间：聚合一套关联项目、隔离环境与发布流程
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub repo_root: String,
    #[serde(default)]
    pub preset: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// 空间内强隔离环境泳道（dev / test / staging / prod / site）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Environment {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    #[serde(default)]
    pub code: String,
    #[serde(default = "default_env_type")]
    pub env_type: String,
    #[serde(default = "default_env_color")]
    pub color: String,
    #[serde(default)]
    pub protected: bool,
    #[serde(default)]
    pub require_confirm: bool,
    #[serde(default = "default_deploy_root")]
    pub deploy_root: String,
    #[serde(default = "default_gateway_port")]
    pub gateway_port: u16,
    #[serde(default = "default_run_user")]
    pub run_user: String,
    #[serde(default)]
    pub server_ids: Vec<String>,
    #[serde(default)]
    pub variables: HashMap<String, String>,
    #[serde(default)]
    pub notes: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// 全局主机池服务器定义（敏感凭据落盘加密，响应永远脱敏）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Server {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(default = "default_run_user")]
    pub user: String,
    #[serde(default = "default_auth_type")]
    pub auth_type: String, // key | password
    #[serde(default)]
    pub key_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_passphrase: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub password_enc: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub key_passphrase_enc: String,
    #[serde(default)]
    pub has_password: bool,
    #[serde(default)]
    pub has_passphrase: bool,
    #[serde(default = "default_true")]
    pub use_sudo: bool,
    #[serde(default)]
    pub jump_host_id: Option<String>,
    #[serde(default = "default_deploy_root")]
    pub deploy_root: String,
    #[serde(default = "default_gateway_port")]
    pub gateway_port: u16,
    #[serde(default = "default_run_user")]
    pub run_user: String,
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub notes: String,
    #[serde(default = "Utc::now")]
    pub created_at: DateTime<Utc>,
    #[serde(default = "Utc::now")]
    pub updated_at: DateTime<Utc>,
}

impl Server {
    pub fn sanitized(&self) -> Self {
        let mut cp = self.clone();
        cp.has_password = !self.password_enc.is_empty();
        cp.has_passphrase = !self.key_passphrase_enc.is_empty();
        cp.password = None;
        cp.key_passphrase = None;
        cp.password_enc.clear();
        cp.key_passphrase_enc.clear();
        cp
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiRoute {
    pub prefix: String,
    #[serde(default)]
    pub strip_prefix: Option<String>,
    #[serde(default)]
    pub rewrite_from: Option<String>,
    #[serde(default)]
    pub rewrite_to: Option<String>,
    #[serde(default)]
    pub max_body_size: Option<String>,
    #[serde(default)]
    pub websocket: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MicroAppConfig {
    pub name: String,
    #[serde(rename = "activeRule")]
    pub active_rule: String,
    #[serde(rename = "routePath")]
    pub route_path: String,
}

/// 工作空间内可独立构建与交付的服务单元
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Service {
    pub id: String,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub group: String,
    #[serde(default = "default_category")]
    pub category: String, // backend | frontend | custom
    #[serde(rename = "type", default = "default_service_type")]
    pub service_type: String, // quarkus-fastjar | java-jar | frontend-static | docker | custom-service
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_dot")]
    pub repo_dir: String,
    #[serde(default)]
    pub build_cmd: String,
    #[serde(default)]
    pub build_env: HashMap<String, String>,
    #[serde(default)]
    pub artifact_dir: Option<String>,
    #[serde(default)]
    pub artifact_file: Option<String>,
    #[serde(default)]
    pub jar_name: Option<String>,
    #[serde(default)]
    pub start_cmd: Option<String>,
    #[serde(default)]
    pub service_name: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub dubbo_port: Option<u16>,
    #[serde(default)]
    pub socketio_port: Option<u16>,
    #[serde(default)]
    pub jvm_opts: Option<String>,
    #[serde(default)]
    pub config_template: Option<String>,
    #[serde(default)]
    pub api_routes: Vec<ApiRoute>,
    #[serde(default)]
    pub mount_mode: Option<String>, // root | subpath | standalone_port
    #[serde(default)]
    pub mount_path: Option<String>,
    #[serde(default)]
    pub standalone_port: Option<u16>,
    #[serde(default)]
    pub micro_app: Option<MicroAppConfig>,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub conflicts_with: Vec<String>,
    #[serde(default)]
    pub optional: bool,
    #[serde(default)]
    pub builtin: bool,
}

/// 自定义发布流程步骤
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowStep {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub step_type: String, // local_shell | archive_package | sftp_upload | ssh_exec | native_host_deploy | http_health_check | sleep
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub continue_on_error: bool,
    #[serde(default)]
    pub timeout_sec: u64,
    #[serde(default)]
    pub config: serde_json::Value,
    #[serde(default)]
    pub on_failure_cmd: Option<String>,
}

/// 自定义发布流程（可视化步骤与 YAML 双向同步）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Workflow {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub workspace_id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub steps: Vec<WorkflowStep>,
    #[serde(default)]
    pub variables: HashMap<String, String>,
    #[serde(default = "Utc::now")]
    pub created_at: DateTime<Utc>,
    #[serde(default = "Utc::now")]
    pub updated_at: DateTime<Utc>,
}

/// 预留给未来 Flutter 手机端及外部控制面的接入设置
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteApiSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_bind_host")]
    pub bind_host: String,
    #[serde(default = "default_remote_port")]
    pub port: u16,
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub device_name: String,
}

/// 桌面端与引擎统一软件设置
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    #[serde(default = "default_theme")]
    pub theme: String, // system | dark | light
    #[serde(default = "default_language")]
    pub language: String, // zh-CN | en-US
    #[serde(default)]
    pub data_dir: String,
    #[serde(default)]
    pub packages_dir: String,
    #[serde(default = "default_keep_local")]
    pub default_keep_local_packages: usize,
    #[serde(default = "default_keep_remote")]
    pub default_keep_remote_releases: usize,
    #[serde(default = "default_ssh_timeout")]
    pub ssh_timeout_sec: u64,
    #[serde(default = "default_ssh_keepalive")]
    pub ssh_keepalive_sec: u64,
    #[serde(default = "default_external_terminal")]
    pub external_terminal: String, // auto | iterm | terminal | warp | wt | custom
    #[serde(default)]
    pub external_terminal_cmd: String,
    #[serde(default)]
    pub proxy_enabled: bool,
    #[serde(default)]
    pub proxy_url: String,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default = "default_update_channel")]
    pub update_channel: String, // stable | beta
    #[serde(default = "default_true")]
    pub minimize_to_tray: bool,
    #[serde(default)]
    pub launch_at_login: bool,
    pub remote_api: RemoteApiSettings,
    #[serde(default)]
    pub enabled_extensions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StateSnapshot {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub workspaces: Vec<Workspace>,
    #[serde(default)]
    pub environments: Vec<Environment>,
    #[serde(default)]
    pub services: Vec<Service>,
    #[serde(default)]
    pub servers: Vec<Server>,
    #[serde(default)]
    pub workflows: Vec<Workflow>,
    #[serde(default)]
    pub snippets: Vec<CommandSnippet>,
    #[serde(default)]
    pub snippets_seeded: bool,
}

impl Default for StateSnapshot {
    fn default() -> Self {
        Self {
            schema_version: 1,
            workspaces: vec![],
            environments: vec![],
            services: vec![],
            servers: vec![],
            workflows: vec![],
            snippets: vec![],
            snippets_seeded: false,
        }
    }
}

/// 持久化运维命令片段（HexHub 风格命令库）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandSnippet {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub group: String,
    pub command: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_true")]
    pub auto_enter: bool,
    #[serde(default = "Utc::now")]
    pub created_at: DateTime<Utc>,
    #[serde(default = "Utc::now")]
    pub updated_at: DateTime<Utc>,
}

/// SSH 本地端口转发隧道配置（Local Port Forwarding）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TunnelConfig {
    #[serde(default)]
    pub id: String,
    pub server_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_bind_host")]
    pub local_host: String,
    #[serde(default)]
    pub local_port: u16,
    #[serde(default = "default_bind_host")]
    pub remote_host: String,
    pub remote_port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub id: String,
    #[serde(default)]
    pub task_id: String,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub env_id: String,
    #[serde(default)]
    pub server_id: String,
    #[serde(default)]
    pub server_name: String,
    pub action: String,
    pub title: String,
    #[serde(default)]
    pub service_ids: Vec<String>,
    #[serde(default)]
    pub version: String,
    pub status: String, // success | failed | cancelled
    #[serde(default)]
    pub error: Option<String>,
    pub started_at: DateTime<Utc>,
    pub finished_at: DateTime<Utc>,
    pub duration_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskSummary {
    pub id: String,
    pub title: String,
    pub action: String,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub env_id: String,
    pub server_id: String,
    #[serde(default)]
    pub service_ids: Vec<String>,
    #[serde(default)]
    pub version: String,
    pub status: String, // running | success | failed | cancelled
    pub stage: String,
    #[serde(default)]
    pub current_service: String,
    pub completed: usize,
    pub total: usize,
    pub percent: usize,
    #[serde(default)]
    pub error: Option<String>,
    pub started_at: DateTime<Utc>,
    #[serde(default)]
    pub finished_at: Option<DateTime<Utc>>,
    pub log_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerCheckResult {
    pub ok: bool,
    pub hostname: String,
    pub os: String,
    pub kernel: String,
    pub java: String,
    pub nginx: String,
    pub docker: String,
    pub systemd: String,
    pub pkctl: String,
    pub disk: String,
    pub raw: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerMetrics {
    pub server_id: String,
    pub online: bool,
    #[serde(default)]
    pub error: Option<String>,
    pub hostname: String,
    pub uptime: String,
    pub cpu_cores: u32,
    pub cpu_percent: f64,
    pub load_1: f64,
    pub load_5: f64,
    pub load_15: f64,
    pub mem_total_mb: u64,
    pub mem_used_mb: u64,
    pub mem_percent: f64,
    pub disk_mount: String,
    pub disk_total_gb: f64,
    pub disk_used_gb: f64,
    pub disk_avail_gb: f64,
    pub disk_percent: f64,
    pub listening_ports: u32,
    #[serde(default)]
    pub os_name: String,
    #[serde(default)]
    pub ip_addr: String,
    #[serde(default)]
    pub net_rx_kbps: f64,
    #[serde(default)]
    pub net_tx_kbps: f64,
    pub collected_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeployPreviewItem {
    pub service_id: String,
    pub name: String,
    pub category: String,
    #[serde(rename = "type")]
    pub service_type: String,
    pub repo_dir: String,
    pub build_cmd: String,
    pub artifact: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub route_summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeployPreview {
    pub workspace_name: String,
    pub env_name: String,
    pub env_type: String,
    pub protected: bool,
    pub server_name: String,
    pub server_host: String,
    pub deploy_root: String,
    pub gateway_port: u16,
    pub version: String,
    pub package_only: bool,
    pub warnings: Vec<String>,
    pub items: Vec<DeployPreviewItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupBundle {
    pub exported_at: DateTime<Utc>,
    pub redacted: bool,
    pub state: StateSnapshot,
    pub settings: AppSettings,
}

fn default_true() -> bool {
    true
}
fn default_schema_version() -> u32 {
    1
}
fn default_env_type() -> String {
    "test".to_string()
}
fn default_env_color() -> String {
    "#10b981".to_string()
}
fn default_deploy_root() -> String {
    "/opt/prokeeper".to_string()
}
fn default_gateway_port() -> u16 {
    80
}
fn default_run_user() -> String {
    "root".to_string()
}
fn default_ssh_port() -> u16 {
    22
}
fn default_auth_type() -> String {
    "key".to_string()
}
fn default_category() -> String {
    "backend".to_string()
}
fn default_service_type() -> String {
    "java-jar".to_string()
}
fn default_dot() -> String {
    ".".to_string()
}
fn default_bind_host() -> String {
    "127.0.0.1".to_string()
}
fn default_remote_port() -> u16 {
    19820
}
fn default_theme() -> String {
    "dark".to_string()
}
fn default_language() -> String {
    "zh-CN".to_string()
}
fn default_keep_local() -> usize {
    3
}
fn default_keep_remote() -> usize {
    5
}
fn default_ssh_timeout() -> u64 {
    15
}
fn default_ssh_keepalive() -> u64 {
    30
}
fn default_external_terminal() -> String {
    "auto".to_string()
}
fn default_update_channel() -> String {
    "stable".to_string()
}
