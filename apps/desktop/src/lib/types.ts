export interface Workspace {
  id: string;
  name: string;
  description: string;
  repo_root: string;
  preset?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Environment {
  id: string;
  workspace_id: string;
  name: string;
  code: string;
  env_type: "dev" | "test" | "staging" | "prod" | "site" | string;
  color: string;
  protected: boolean;
  require_confirm: boolean;
  deploy_root: string;
  gateway_port: number;
  run_user: string;
  server_ids: string[];
  variables: Record<string, string>;
  notes: string;
  created_at?: string;
  updated_at?: string;
}

export interface Server {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  auth_type: "key" | "password" | string;
  key_path: string;
  password?: string;
  key_passphrase?: string;
  has_password: boolean;
  has_passphrase: boolean;
  use_sudo: boolean;
  jump_host_id?: string | null;
  deploy_root: string;
  gateway_port: number;
  run_user: string;
  tags: string[];
  notes: string;
  group?: string;
  favorite?: boolean;
  color?: string;
  created_at?: string;
  updated_at?: string;
}

export interface ApiRoute {
  prefix: string;
  strip_prefix?: string | null;
  rewrite_from?: string | null;
  rewrite_to?: string | null;
  max_body_size?: string | null;
  websocket?: boolean;
}

export interface MicroAppConfig {
  name: string;
  activeRule: string;
  routePath: string;
}

export interface Service {
  id: string;
  workspace_id: string;
  name: string;
  group: string;
  category: "backend" | "frontend" | "custom" | string;
  type: string;
  description: string;
  repo_dir: string;
  build_cmd: string;
  build_env?: Record<string, string>;
  artifact_dir?: string | null;
  artifact_file?: string | null;
  jar_name?: string | null;
  start_cmd?: string | null;
  service_name: string;
  port?: number | null;
  dubbo_port?: number | null;
  socketio_port?: number | null;
  jvm_opts?: string | null;
  config_template?: string | null;
  api_routes?: ApiRoute[];
  mount_mode?: string | null;
  mount_path?: string | null;
  standalone_port?: number | null;
  micro_app?: MicroAppConfig | null;
  depends_on?: string[];
  conflicts_with?: string[];
  optional?: boolean;
  builtin?: boolean;
}

export interface WorkflowStep {
  id: string;
  name: string;
  type:
    | "local_shell"
    | "archive_package"
    | "sftp_upload"
    | "ssh_exec"
    | "native_host_deploy"
    | "http_health_check"
    | "sleep"
    | string;
  enabled: boolean;
  continue_on_error?: boolean;
  timeout_sec?: number;
  config: Record<string, any>;
  on_failure_cmd?: string | null;
}

export interface Workflow {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  steps: WorkflowStep[];
  variables?: Record<string, string>;
  created_at?: string;
  updated_at?: string;
}

export interface RemoteApiSettings {
  enabled: boolean;
  bind_host: string;
  port: number;
  token: string;
  device_name: string;
}

export interface AppSettings {
  theme: "system" | "dark" | "light" | string;
  language: "zh-CN" | "en-US" | string;
  data_dir: string;
  packages_dir: string;
  default_keep_local_packages: number;
  default_keep_remote_releases: number;
  ssh_timeout_sec: number;
  ssh_keepalive_sec: number;
  external_terminal: string;
  external_terminal_cmd: string;
  proxy_enabled: boolean;
  proxy_url: string;
  auto_check_updates: boolean;
  update_channel: "stable" | "beta" | string;
  minimize_to_tray: boolean;
  launch_at_login: boolean;
  remote_api: RemoteApiSettings;
  enabled_extensions: string[];
}

export interface TaskSummary {
  id: string;
  title: string;
  action: string;
  workspace_id: string;
  env_id: string;
  server_id: string;
  service_ids: string[];
  version: string;
  status: "running" | "success" | "failed" | "cancelled" | string;
  stage: string;
  current_service: string;
  completed: number;
  total: number;
  percent: number;
  error?: string | null;
  started_at: string;
  finished_at?: string | null;
  log_count: number;
}

export interface HistoryEntry {
  id: string;
  task_id: string;
  workspace_id: string;
  env_id: string;
  server_id: string;
  server_name: string;
  action: string;
  title: string;
  service_ids: string[];
  version: string;
  status: string;
  error?: string | null;
  started_at: string;
  finished_at: string;
  duration_ms: number;
}

export interface ServerCheckResult {
  ok: boolean;
  hostname: string;
  os: string;
  kernel: string;
  java: string;
  nginx: string;
  docker: string;
  systemd: string;
  pkctl: string;
  disk: string;
  raw: string;
}

export interface ServerMetrics {
  server_id: string;
  online: boolean;
  error?: string | null;
  hostname: string;
  uptime: string;
  cpu_cores: number;
  cpu_percent: number;
  load_1: number;
  load_5: number;
  load_15: number;
  mem_total_mb: number;
  mem_used_mb: number;
  mem_percent: number;
  disk_mount: string;
  disk_total_gb: number;
  disk_used_gb: number;
  disk_avail_gb: number;
  disk_percent: number;
  listening_ports: number;
  os_name?: string;
  ip_addr?: string;
  net_rx_kbps?: number;
  net_tx_kbps?: number;
  collected_at: string;
}

export interface RemoteServiceStatusItem {
  id: string;
  category: string;
  service_name: string;
  state: string;
  pid: number;
  port: string;
  dubbo_port?: string;
  socketio_port?: string;
  config_status: string;
  current_version: string;
  releases: string[];
}

export interface RemoteStatusResponse {
  initialized?: boolean;
  deploy_root?: string;
  packages_count?: number;
  packages_bytes?: number;
  items: RemoteServiceStatusItem[];
}

export interface RemoteReleaseItem {
  version: string;
  is_current: boolean;
  release_bytes: number;
  package_bytes: number;
  has_package: boolean;
  mtime: string;
}

export interface RemoteReleasesResponse {
  initialized: boolean;
  id: string;
  category: string;
  current_version: string;
  total_release_bytes: number;
  total_package_bytes: number;
  items: RemoteReleaseItem[];
  orphan_packages: Array<{
    filename: string;
    version: string;
    size_bytes: number;
    mtime: string;
  }>;
}

export interface LocalPackageItem {
  filename: string;
  project_id: string;
  version: string;
  size_bytes: number;
  has_sha256: boolean;
  modified_at: string;
}

export interface LocalPackagesList {
  dir: string;
  total_count: number;
  total_bytes: number;
  items: LocalPackageItem[];
}

export interface DeployPreview {
  workspace_name: string;
  env_name: string;
  env_type: string;
  protected: boolean;
  server_name: string;
  server_host: string;
  deploy_root: string;
  gateway_port: number;
  version: string;
  package_only: boolean;
  warnings: string[];
  items: Array<{
    service_id: string;
    name: string;
    category: string;
    type: string;
    repo_dir: string;
    build_cmd: string;
    artifact: string;
    port?: number | null;
    route_summary?: string;
  }>;
}

export interface EngineConnectionInfo {
  base_url: string;
  ws_url: string;
  token: string;
  app_version: string;
  platform: string;
  bound_addr: string;
  remote_enabled: boolean;
  data_dir: string;
}

export interface PairingInfo {
  protocol_version: string;
  enabled: boolean;
  device_name: string;
  bind_host: string;
  port: number;
  endpoints: string[];
  token: string;
  capabilities: string[];
}

export interface LocalToolStatus {
  name: string;
  found: boolean;
  path: string;
  version: string;
}

export interface LocalToolchainReport {
  shell: string;
  path: string;
  java_home: string;
  tools: LocalToolStatus[];
}

export interface RemoteFileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  is_symlink: boolean;
  size: number;
  mode: string;
  modified_at: string;
}

export interface SftpListResult {
  cwd: string;
  entries: RemoteFileEntry[];
}

export interface SftpClipboardItem {
  path: string;
  name: string;
  is_dir: boolean;
}

export interface SftpClipboard {
  mode: "copy" | "cut";
  sourceServerId: string;
  sourceServerName: string;
  items: SftpClipboardItem[];
}

export interface SftpCopyFromPayload {
  source_server_id: string;
  target_dir?: string;
  items?: SftpClipboardItem[];
  cut?: boolean;
  // Backward-compatible single-file fields
  source_path?: string;
  target_path?: string;
}

export interface SftpCopyFromResult {
  ok: boolean;
  copied: number;
  bytes: number;
  cut: boolean;
  source_server_id?: string;
  target_dir?: string;
  source_path?: string;
  target_path?: string;
}

export interface SftpUploadDirResult {
  ok: boolean;
  remote_dir: string;
  folder_name: string;
  bytes: number;
}

export interface SftpDownloadDirResult {
  ok: boolean;
  local_path: string;
  bytes: number;
}

export interface SftpCompressResult {
  ok: boolean;
  archive_path: string;
}

export interface SftpExtractResult {
  ok: boolean;
  target_dir: string;
}

export interface LocalFileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  is_symlink: boolean;
  size: number;
  modified_at: string;
}

export interface LocalFsListResult {
  cwd: string;
  parent: string | null;
  entries: LocalFileEntry[];
}

export interface CommandSnippet {
  id: string;
  name: string;
  group: string;
  command: string;
  description: string;
  auto_enter: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface TunnelInfo {
  id: string;
  server_id: string;
  name: string;
  local_host: string;
  local_port: number;
  remote_host: string;
  remote_port: number;
  active_conns: number;
  status: "running" | "error" | string;
  error?: string;
  created_at: string;
}

export interface SharedFileItem {
  id: string;
  name: string;
  local_path: string;
  size_bytes: number;
  added_at: string;
  download_count: number;
}

export interface ReceivedFileItem {
  id: string;
  name: string;
  saved_path: string;
  size_bytes: number;
  from_ip: string;
  received_at: string;
}

export interface TextClipItem {
  id: string;
  sender: string;
  text: string;
  created_at: string;
}

export interface TransferStatus {
  running: boolean;
  port: number;
  bound_addr: string;
  pin: string;
  require_pin: boolean;
  receive_dir: string;
  urls: string[];
  shared_files: SharedFileItem[];
  received_files: ReceivedFileItem[];
  text_clips: TextClipItem[];
}
