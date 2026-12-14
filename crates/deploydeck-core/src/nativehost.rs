use chrono::Local;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

use crate::error::{CoreError, CoreResult};
use crate::models::{
    DeployPreview, DeployPreviewItem, Environment, Server, Service, Workspace,
};
use crate::packages::archive_path;
use crate::ssh::{shell_quote, LogCallback, SshRunner};
use crate::store::{expand_home, validate_identifier, Store};
use crate::templates;

pub type ProgressCallback = Arc<dyn Fn(&str, &str, usize, usize) + Send + Sync>;

static PKCTL_SYNCED: OnceLock<Mutex<HashMap<(String, String), String>>> = OnceLock::new();
static SHELL_ENV_CACHE: OnceLock<Mutex<Option<HashMap<String, String>>>> = OnceLock::new();

fn pkctl_cache() -> &'static Mutex<HashMap<(String, String), String>> {
    PKCTL_SYNCED.get_or_init(|| Mutex::new(HashMap::new()))
}

fn shell_env_cache() -> &'static Mutex<Option<HashMap<String, String>>> {
    SHELL_ENV_CACHE.get_or_init(|| Mutex::new(None))
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalToolStatus {
    pub name: String,
    pub found: bool,
    pub path: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalToolchainReport {
    pub shell: String,
    pub path: String,
    pub java_home: String,
    pub tools: Vec<LocalToolStatus>,
}

fn default_user_shell() -> String {
    #[cfg(windows)]
    {
        "cmd.exe".to_string()
    }
    #[cfg(not(windows))]
    {
        if let Ok(sh) = std::env::var("SHELL") {
            let trimmed = sh.trim();
            if !trimmed.is_empty() && Path::new(trimmed).exists() {
                return trimmed.to_string();
            }
        }
        #[cfg(target_os = "macos")]
        {
            if Path::new("/bin/zsh").exists() {
                return "/bin/zsh".to_string();
            }
        }
        if Path::new("/bin/bash").exists() {
            "/bin/bash".to_string()
        } else {
            "/bin/sh".to_string()
        }
    }
}

#[cfg(not(windows))]
fn probe_unix_shell_env(shell: &str, args: &[&str], timeout_ms: u64) -> Option<HashMap<String, String>> {
    use std::io::Read;
    use std::time::{Duration, Instant};

    let sentinel = "__DEPLOYDECK_ENV_START__";
    let probe_cmd = format!("printf '{sentinel}'; env -0");
    let mut full_args: Vec<&str> = args.to_vec();
    full_args.push(&probe_cmd);

    let mut child = std::process::Command::new(shell)
        .args(&full_args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env("DISABLE_AUTO_UPDATE", "true")
        .env("ZSH_TMUX_AUTOSTART", "false")
        .env("TERM", "dumb")
        .spawn()
        .ok()?;

    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });

    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => {
                let _ = child.kill();
                return None;
            }
        }
    }

    let raw = reader.join().ok()?;
    let marker = sentinel.as_bytes();
    let pos = raw.windows(marker.len()).position(|w| w == marker)?;
    let slice = &raw[pos + marker.len()..];

    let mut env_map = HashMap::new();
    for entry in slice.split(|&b| b == 0) {
        if entry.is_empty() {
            continue;
        }
        if let Some(eq) = entry.iter().position(|&b| b == b'=') {
            let k = String::from_utf8_lossy(&entry[..eq]).to_string();
            let v = String::from_utf8_lossy(&entry[eq + 1..]).to_string();
            if matches!(
                k.as_str(),
                "" | "PWD" | "OLDPWD" | "SHLVL" | "_" | "PS1" | "PS2" | "PROMPT" | "RPROMPT"
            ) {
                continue;
            }
            env_map.insert(k, v);
        }
    }
    if env_map.is_empty() {
        None
    } else {
        Some(env_map)
    }
}

#[cfg(not(windows))]
fn latest_nvm_node_bin(home: &Path) -> Option<PathBuf> {
    let base = home.join(".nvm/versions/node");
    let entries = std::fs::read_dir(&base).ok()?;
    let mut candidates: Vec<(Vec<u32>, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let bin = entry.path().join("bin");
        if bin.is_dir() {
            let nums: Vec<u32> = name
                .trim_start_matches('v')
                .split('.')
                .map(|p| p.parse::<u32>().unwrap_or(0))
                .collect();
            candidates.push((nums, bin));
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    candidates.into_iter().next().map(|(_, p)| p)
}

fn build_enriched_shell_env() -> HashMap<String, String> {
    let mut env_map: HashMap<String, String> = std::env::vars().collect();

    #[cfg(not(windows))]
    {
        let shell = default_user_shell();
        let probed = probe_unix_shell_env(&shell, &["-ilc"], 3500)
            .or_else(|| probe_unix_shell_env(&shell, &["-lc"], 2000));

        let mut path_parts: Vec<String> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let mut push_path = |p: &str| {
            let trimmed = p.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
                path_parts.push(trimmed.to_string());
            }
        };

        if let Some(p_env) = probed {
            if let Some(p) = p_env.get("PATH") {
                for seg in p.split(':') {
                    push_path(seg);
                }
            }
            for (k, v) in p_env {
                if k != "PATH" {
                    env_map.insert(k, v);
                }
            }
        }

        if let Some(cur_path) = env_map.get("PATH").cloned() {
            for seg in cur_path.split(':') {
                push_path(seg);
            }
        }

        // 兜底补齐常见 macOS / Linux 开发工具路径（即使 Finder 启动且 zshrc 探测超时也依然可用）
        let mut fallback_dirs: Vec<PathBuf> = vec![
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/opt/homebrew/sbin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/usr/local/sbin"),
        ];
        if let Some(home) = dirs::home_dir() {
            if let Some(nvm_bin) = latest_nvm_node_bin(&home) {
                fallback_dirs.push(nvm_bin);
            }
            fallback_dirs.extend([
                home.join("Library/pnpm"),
                home.join(".local/share/pnpm"),
                home.join(".sdkman/candidates/maven/current/bin"),
                home.join(".sdkman/candidates/java/current/bin"),
                home.join(".sdkman/candidates/gradle/current/bin"),
                home.join(".volta/bin"),
                home.join(".fnm/current/bin"),
                home.join(".asdf/shims"),
                home.join(".mise/shims"),
                home.join(".local/bin"),
                home.join(".cargo/bin"),
                home.join("go/bin"),
            ]);
            if !env_map.contains_key("JAVA_HOME") {
                let sdk_java = home.join(".sdkman/candidates/java/current");
                if sdk_java.is_dir() {
                    env_map.insert("JAVA_HOME".into(), sdk_java.to_string_lossy().to_string());
                }
            }
            if !env_map.contains_key("PNPM_HOME") {
                for cand in [home.join("Library/pnpm"), home.join(".local/share/pnpm")] {
                    if cand.is_dir() {
                        env_map.insert("PNPM_HOME".into(), cand.to_string_lossy().to_string());
                        break;
                    }
                }
            }
        }
        for dir in fallback_dirs {
            if dir.is_dir() {
                push_path(&dir.to_string_lossy());
            }
        }
        for sys_dir in ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
            push_path(sys_dir);
        }
        env_map.insert("PATH".into(), path_parts.join(":"));
    }

    #[cfg(windows)]
    {
        let mut path_parts: Vec<String> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let mut push_path = |p: &str| {
            let trimmed = p.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_lowercase()) {
                path_parts.push(trimmed.to_string());
            }
        };
        if let Some(cur_path) = env_map.get("PATH").cloned().or_else(|| env_map.get("Path").cloned()) {
            for seg in cur_path.split(';') {
                push_path(seg);
            }
        }
        if let Some(home) = dirs::home_dir() {
            for dir in [
                home.join("AppData/Roaming/npm"),
                home.join("AppData/Local/pnpm"),
                home.join(".cargo/bin"),
                home.join(".volta/bin"),
            ] {
                if dir.is_dir() {
                    push_path(&dir.to_string_lossy());
                }
            }
        }
        env_map.insert("PATH".into(), path_parts.join(";"));
    }

    env_map
}

/// 获取（并缓存）已融合用户登录 Shell 的本地构建环境变量，解决 macOS `.app` 图形启动缺少 `pnpm` / `mvn` / `node` 等 PATH 的问题
pub fn resolved_shell_env(refresh: bool) -> HashMap<String, String> {
    if !refresh {
        if let Ok(guard) = shell_env_cache().lock() {
            if let Some(cached) = guard.as_ref() {
                return cached.clone();
            }
        }
    }
    let built = build_enriched_shell_env();
    if let Ok(mut guard) = shell_env_cache().lock() {
        *guard = Some(built.clone());
    }
    built
}

fn find_executable_in_path(tool: &str, path_var: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    let sep = ';';
    #[cfg(not(windows))]
    let sep = ':';

    #[cfg(windows)]
    let exts = ["", ".exe", ".cmd", ".bat"];
    #[cfg(not(windows))]
    let exts = [""];

    for dir in path_var.split(sep) {
        if dir.trim().is_empty() {
            continue;
        }
        for ext in exts {
            let cand = Path::new(dir).join(format!("{tool}{ext}"));
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

/// 检测本机构建工具链（node / pnpm / corepack / mvn / java / git / docker），供软件设置页一键自检
pub fn detect_local_toolchain(refresh: bool) -> LocalToolchainReport {
    let env_map = resolved_shell_env(refresh);
    let path_var = env_map.get("PATH").cloned().unwrap_or_default();
    let java_home = env_map.get("JAVA_HOME").cloned().unwrap_or_default();
    let shell = default_user_shell();

    let specs: &[(&str, &[&str])] = &[
        ("node", &["-v"]),
        ("pnpm", &["-v"]),
        ("corepack", &["-v"]),
        ("mvn", &["-v"]),
        ("java", &["-version"]),
        ("git", &["--version"]),
        ("docker", &["--version"]),
    ];

    let mut tools = Vec::with_capacity(specs.len());
    for (name, ver_args) in specs {
        let found_path = find_executable_in_path(name, &path_var);
        let (found, path_str, version) = if let Some(bin) = found_path {
            let mut c = std::process::Command::new(&bin);
            c.args(*ver_args)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            for (k, v) in &env_map {
                c.env(k, v);
            }
            let ver = c
                .output()
                .ok()
                .map(|o| {
                    let out = String::from_utf8_lossy(&o.stdout);
                    let err = String::from_utf8_lossy(&o.stderr);
                    let combined = if out.trim().is_empty() { err } else { out };
                    combined
                        .lines()
                        .find(|l| !l.trim().is_empty())
                        .unwrap_or("")
                        .trim()
                        .to_string()
                })
                .unwrap_or_default();
            (true, bin.to_string_lossy().to_string(), ver)
        } else {
            (false, String::new(), String::new())
        };
        tools.push(LocalToolStatus {
            name: (*name).to_string(),
            found,
            path: path_str,
            version,
        });
    }

    LocalToolchainReport {
        shell,
        path: path_var,
        java_home,
        tools,
    }
}

pub fn default_version() -> String {
    Local::now().format("%Y%m%d-%H%M%S").to_string()
}

pub fn validate_release_version(version: &str) -> CoreResult<String> {
    let trimmed = version.trim();
    validate_identifier(trimmed, "版本号")?;
    Ok(trimmed.to_string())
}

pub fn effective_deploy_root(env: Option<&Environment>, srv: &Server) -> String {
    if let Some(e) = env {
        let r = e.deploy_root.trim();
        if !r.is_empty() {
            return r.trim_end_matches('/').to_string();
        }
    }
    let r = srv.deploy_root.trim();
    if !r.is_empty() {
        return r.trim_end_matches('/').to_string();
    }
    "/opt/prokeeper".to_string()
}

pub fn effective_gateway_port(env: Option<&Environment>, srv: &Server) -> u16 {
    if let Some(e) = env {
        if e.gateway_port > 0 {
            return e.gateway_port;
        }
    }
    if srv.gateway_port > 0 {
        return srv.gateway_port;
    }
    80
}

pub fn effective_run_user(env: Option<&Environment>, srv: &Server) -> String {
    if let Some(e) = env {
        if !e.run_user.trim().is_empty() {
            return e.run_user.trim().to_string();
        }
    }
    if !srv.run_user.trim().is_empty() {
        return srv.run_user.trim().to_string();
    }
    "root".to_string()
}

pub fn resolve_service_repo_dir(workspace: Option<&Workspace>, service: &Service) -> PathBuf {
    let raw = service.repo_dir.trim();
    let expanded = if raw.is_empty() {
        PathBuf::from(".")
    } else {
        expand_home(raw)
    };
    if expanded.is_absolute() {
        return expanded;
    }
    if let Some(ws) = workspace {
        if !ws.repo_root.trim().is_empty() {
            return expand_home(&ws.repo_root).join(expanded);
        }
    }
    expanded
}

pub fn render_nginx_gateway(deploy_root: &str, gateway_port: u16) -> String {
    templates::NGINX_GATEWAY_TPL
        .replace("{{DEPLOY_ROOT}}", deploy_root.trim_end_matches('/'))
        .replace("{{GATEWAY_PORT}}", &gateway_port.to_string())
}

pub fn parse_env_vars(text: &str) -> HashMap<String, String> {
    let comment_re = Regex::new(r"\s+#.*$").unwrap();
    let mut result = HashMap::new();
    for raw_line in text.lines() {
        let mut line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("export ") {
            line = rest.trim();
        }
        let Some((lhs, rhs)) = line.split_once('=') else {
            continue;
        };
        let key = lhs.trim();
        if key.is_empty() {
            continue;
        }
        let mut val = comment_re.replace(rhs, "").trim().to_string();
        if val.len() >= 2
            && ((val.starts_with('"') && val.ends_with('"'))
                || (val.starts_with('\'') && val.ends_with('\'')))
        {
            val = val[1..val.len() - 1].to_string();
        }
        if !val.is_empty() {
            result.insert(key.to_string(), val);
        }
    }
    result
}

pub fn parse_properties_vars(text: &str) -> HashMap<String, String> {
    let default_re = Regex::new(r"^\$\{[^}:]+:([^}]*)\}$").unwrap();
    let plain_var_re = Regex::new(r"^\$\{[^}]+\}$").unwrap();
    let mut result = HashMap::new();
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((lhs, rhs)) = line.split_once('=') else {
            continue;
        };
        let key = lhs.trim();
        if key.is_empty() {
            continue;
        }
        let mut val = rhs.trim().to_string();
        if let Some(caps) = default_re.captures(&val) {
            val = caps[1].trim().to_string();
        } else if plain_var_re.is_match(&val) {
            continue;
        }
        if !val.is_empty() {
            result.insert(key.to_string(), val);
        }
    }
    result
}

fn parse_port(raw: Option<&String>, fallback: Option<u16>) -> Option<u16> {
    raw.and_then(|s| s.trim().parse::<u16>().ok())
        .filter(|&p| p > 0)
        .or(fallback)
}

/// 按 service.env > application.properties > 服务默认值 解析实际生效端口
pub fn resolve_effective_backend_ports(
    service: &Service,
    app_props_text: &str,
    service_env_text: &str,
) -> (Option<u16>, Option<u16>, Option<u16>) {
    let env_map = parse_env_vars(service_env_text);
    let prop_map = parse_properties_vars(app_props_text);

    let http_raw = env_map
        .get("QUARKUS_HTTP_PORT")
        .or_else(|| env_map.get("SERVER_PORT"))
        .or_else(|| prop_map.get("quarkus.http.port"))
        .or_else(|| prop_map.get("server.port"));
    let dubbo_raw = env_map
        .get("QIQB_DUBBO_PROTOCOL_PORT")
        .or_else(|| env_map.get("DUBBO_PORT"))
        .or_else(|| prop_map.get("qiqb.dubbo.protocol-port"));
    let socketio_raw = env_map
        .get("QIQB_PLATFORM_SOCKETIO_PORT")
        .or_else(|| env_map.get("SOCKETIO_PORT"))
        .or_else(|| prop_map.get("qiqb.platform.socketio.port"));

    (
        parse_port(http_raw, service.port),
        parse_port(dubbo_raw, service.dubbo_port),
        parse_port(socketio_raw, service.socketio_port),
    )
}

pub fn render_api_route_conf(
    service: &Service,
    deploy_root: &str,
    port_override: Option<u16>,
    socketio_override: Option<u16>,
) -> Option<String> {
    let port = port_override.or(service.port)?;
    let socketio_port = socketio_override.or(service.socketio_port);
    if service.api_routes.is_empty() && socketio_port.is_none() {
        return None;
    }

    let snippet = format!(
        "{}/shared/nginx/snippets/proxy-common.conf",
        deploy_root.trim_end_matches('/')
    );
    let mut lines = vec![
        format!("# 自动生成：{} ({})", service.id, service.name),
        format!("# 上游端口：{}", port),
        String::new(),
    ];

    for r in &service.api_routes {
        let max_body = r.max_body_size.as_deref().unwrap_or("100m");
        lines.push(format!("location ^~ {} {{", r.prefix));
        lines.push(format!("    client_max_body_size {max_body};"));
        if let (Some(from), Some(to)) = (&r.rewrite_from, &r.rewrite_to) {
            lines.push(format!("    rewrite {from} {to} break;"));
        } else if let Some(sp) = &r.strip_prefix {
            let clean = sp.trim_end_matches('/');
            if clean == "/api" {
                lines.push("    rewrite ^/api/(.*)$ /$1 break;".into());
            } else {
                lines.push(format!("    rewrite ^{}/(.*)$ /$1 break;", regex::escape(clean)));
            }
        }
        lines.push(format!("    proxy_pass http://127.0.0.1:{port};"));
        lines.push(format!("    include {snippet};"));
        if r.websocket {
            lines.push("    proxy_buffering off;".into());
        }
        lines.push("}".into());
        lines.push(String::new());
    }

    if let Some(sp) = socketio_port {
        lines.push("# Socket.IO 实时推送（互斥服务仅允许一个启用）".into());
        lines.push("location ^~ /socket.io/ {".into());
        lines.push(format!("    proxy_pass http://127.0.0.1:{sp};"));
        lines.push(format!("    include {snippet};"));
        lines.push("    proxy_buffering off;".into());
        lines.push("}".into());
        lines.push(String::new());
    }

    Some(lines.join("\n"))
}

pub fn render_frontend_route_conf(service: &Service, deploy_root: &str) -> CoreResult<Option<String>> {
    let mode = service.mount_mode.as_deref().unwrap_or("subpath");
    let root = deploy_root.trim_end_matches('/');
    if mode == "root" {
        return Ok(None);
    }
    if mode == "standalone_port" {
        let sp = service.standalone_port.ok_or_else(|| {
            CoreError::BadRequest(format!(
                "前端项目 {} 使用 standalone_port 模式但缺少 standalone_port",
                service.id
            ))
        })?;
        let conf = format!(
            r#"# 自动生成：独立端口前端 {id}
server {{
    listen {sp};
    listen [::]:{sp};
    server_name _;
    root {root}/apps/frontend/{id}/current;
    index index.html;
    charset utf-8;
    location = /health {{
        access_log off;
        return 200 'ok\n';
    }}
    location ~* \.(?:js|css|png|jpg|jpeg|gif|svg|ico|woff2?|glb|gltf|bin)$ {{
        try_files $uri =404;
        expires 7d;
        add_header Cache-Control "public, immutable";
    }}
    location / {{
        try_files $uri $uri/ /index.html;
        add_header Cache-Control "no-cache";
    }}
}}
"#,
            id = service.id
        );
        return Ok(Some(conf));
    }

    let mount_path = service
        .mount_path
        .clone()
        .unwrap_or_else(|| format!("/{}/", service.id));
    let slug = mount_path.trim_matches('/');
    if slug.is_empty() || slug.contains("..") {
        return Err(CoreError::BadRequest(format!(
            "前端项目 {} 的 mount_path 非法: {mount_path:?}",
            service.id
        )));
    }
    let conf = format!(
        r#"# 自动生成：子路径前端 {id} -> /{slug}/
location = /{slug} {{
    return 301 /{slug}/;
}}

location ^~ /{slug}/ {{
    root {root}/shared/nginx/webroot;
    index index.html;
    add_header Access-Control-Allow-Origin "*" always;
    add_header Access-Control-Allow-Methods "GET, OPTIONS" always;
    try_files $uri $uri/ /{slug}/index.html;

    location ~* \.(?:js|css|png|jpg|jpeg|gif|svg|ico|woff2?|glb|gltf|bin)$ {{
        try_files $uri =404;
        expires 7d;
        add_header Access-Control-Allow-Origin "*" always;
        add_header Cache-Control "public, immutable";
    }}
}}
"#,
        id = service.id
    );
    Ok(Some(conf))
}

pub fn generate_microapps_config(
    services: &[Service],
    server: Option<&Server>,
    env: Option<&Environment>,
) -> Value {
    let base_url = if let Some(srv) = server {
        let port = effective_gateway_port(env, srv);
        if port == 80 {
            format!("http://{}", srv.host)
        } else {
            format!("http://{}:{port}", srv.host)
        }
    } else {
        String::new()
    };

    let mut micro_apps = Vec::new();
    let mut micro_routes = Vec::new();
    for s in services {
        if s.category != "frontend" {
            continue;
        }
        let Some(ma) = &s.micro_app else {
            continue;
        };
        let mut mp = s
            .mount_path
            .clone()
            .unwrap_or_else(|| format!("/{}/", s.id));
        if !mp.ends_with('/') {
            mp.push('/');
        }
        let entry = if base_url.is_empty() {
            mp
        } else {
            format!("{base_url}{mp}")
        };
        micro_apps.push(json!({
            "name": ma.name,
            "entry": entry,
            "activeRule": ma.active_rule,
        }));
        micro_routes.push(json!({
            "path": ma.route_path,
            "microApp": ma.name,
        }));
    }
    json!({
        "microApps": micro_apps,
        "microRoutes": micro_routes,
    })
}

pub fn validate_and_select_services(
    all_services: &[Service],
    service_ids: &[String],
    version: Option<&str>,
) -> CoreResult<(String, Vec<Service>)> {
    if service_ids.is_empty() {
        return Err(CoreError::BadRequest("请至少选择一个要发布的服务".into()));
    }
    let ver = validate_release_version(
        version
            .filter(|v| !v.trim().is_empty())
            .unwrap_or(&default_version()),
    )?;

    let by_id: HashMap<&str, &Service> = all_services.iter().map(|s| (s.id.as_str(), s)).collect();
    let mut selected = Vec::new();
    let mut seen = HashSet::new();
    for sid in service_ids {
        let Some(&svc) = by_id.get(sid.as_str()) else {
            return Err(CoreError::BadRequest(format!("未知服务 ID: {sid}")));
        };
        if seen.insert(svc.id.clone()) {
            selected.push(svc.clone());
        }
    }

    for svc in &selected {
        for conflict in &svc.conflicts_with {
            if seen.contains(conflict) {
                return Err(CoreError::BadRequest(format!(
                    "服务冲突：{} 与 {} 存在互斥声明（如共用 Socket.IO 9093 端口），不能同时发布到同一台主机！",
                    svc.id, conflict
                )));
            }
        }
    }

    // 简单依赖优先排序：若 A 依赖 B 且 B 也在本次列表中，则尽量把 B 排在 A 前面
    let mut ordered: Vec<Service> = Vec::with_capacity(selected.len());
    let mut placed = HashSet::new();
    let mut remaining = selected;
    for _ in 0..=remaining.len() {
        let mut progressed = false;
        let mut next_remaining = Vec::new();
        for svc in remaining {
            let deps_ready = svc
                .depends_on
                .iter()
                .all(|dep| !seen.contains(dep) || placed.contains(dep));
            if deps_ready {
                placed.insert(svc.id.clone());
                ordered.push(svc);
                progressed = true;
            } else {
                next_remaining.push(svc);
            }
        }
        remaining = next_remaining;
        if !progressed || remaining.is_empty() {
            break;
        }
    }
    ordered.extend(remaining);

    Ok((ver, ordered))
}

/// 生成发布前演练 Plan 预览（供用户点击发布前确认目标环境、路径与潜在风险）
pub fn preview_deploy(
    workspace: Option<&Workspace>,
    env: Option<&Environment>,
    server: Option<&Server>,
    all_services: &[Service],
    service_ids: &[String],
    version: Option<&str>,
    package_only: bool,
) -> CoreResult<DeployPreview> {
    let (ver, selected) = validate_and_select_services(all_services, service_ids, version)?;
    let mut warnings = Vec::new();

    if let Some(e) = env {
        if e.protected {
            warnings.push(format!(
                "当前目标「{}」为受保护环境，请仔细核对服务列表、配置与版本号后再执行发布。",
                e.name
            ));
        }
    }
    if !package_only && server.is_none() {
        warnings.push("尚未选择目标服务器（请先在环境绑定服务器或手动指定）。".into());
    }

    let mut items = Vec::with_capacity(selected.len());
    for svc in &selected {
        let repo_dir = resolve_service_repo_dir(workspace, svc);
        if !repo_dir.exists() {
            warnings.push(format!(
                "服务 {} 的本地源码目录不存在: {}",
                svc.id,
                repo_dir.display()
            ));
        }
        let artifact = svc
            .artifact_file
            .clone()
            .or_else(|| svc.artifact_dir.clone())
            .unwrap_or_default();
        let route_summary = if svc.category == "frontend" {
            svc.mount_path
                .clone()
                .unwrap_or_else(|| format!("/{}/", svc.id))
        } else {
            svc.api_routes
                .iter()
                .map(|r| r.prefix.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        };
        items.push(DeployPreviewItem {
            service_id: svc.id.clone(),
            name: svc.name.clone(),
            category: svc.category.clone(),
            service_type: svc.service_type.clone(),
            repo_dir: repo_dir.to_string_lossy().to_string(),
            build_cmd: svc.build_cmd.clone(),
            artifact,
            port: svc.port,
            route_summary,
        });
    }

    let deploy_root = server
        .map(|s| effective_deploy_root(env, s))
        .or_else(|| env.map(|e| e.deploy_root.clone()))
        .unwrap_or_else(|| "/opt/prokeeper".into());
    let gateway_port = server
        .map(|s| effective_gateway_port(env, s))
        .or_else(|| env.map(|e| e.gateway_port))
        .unwrap_or(80);

    Ok(DeployPreview {
        workspace_name: workspace.map(|w| w.name.clone()).unwrap_or_default(),
        env_name: env.map(|e| e.name.clone()).unwrap_or_else(|| "未指定环境".into()),
        env_type: env.map(|e| e.env_type.clone()).unwrap_or_else(|| "test".into()),
        protected: env.map(|e| e.protected).unwrap_or(false),
        server_name: server.map(|s| s.name.clone()).unwrap_or_else(|| "仅本地打包".into()),
        server_host: server.map(|s| s.host.clone()).unwrap_or_default(),
        deploy_root,
        gateway_port,
        version: ver,
        package_only,
        warnings,
        items,
    })
}

/// 本地执行构建命令并打包成与 pkctl 兼容的 .tar.gz + .sha256
pub async fn build_and_package_service(
    workspace: Option<&Workspace>,
    env: Option<&Environment>,
    service: &Service,
    packages_dir: &Path,
    version: &str,
    skip_build: bool,
    cancel: Option<&CancellationToken>,
    log_cb: Option<LogCallback>,
    stage_cb: Option<&(dyn Fn(&str) + Send + Sync)>,
) -> CoreResult<(PathBuf, PathBuf)> {
    let emit = |msg: &str| {
        if let Some(cb) = &log_cb {
            cb(msg);
        }
    };
    validate_release_version(version)?;
    let repo_dir = resolve_service_repo_dir(workspace, service);
    if !repo_dir.exists() {
        return Err(CoreError::BadRequest(format!(
            "服务 {} 的本地源码目录不存在: {}",
            service.id,
            repo_dir.display()
        )));
    }

    if !skip_build && !service.build_cmd.trim().is_empty() {
        if let Some(scb) = stage_cb {
            scb("本地构建");
        }
        emit(&format!(
            "[{}] 开始本地构建（目录：{}）：{}",
            service.id,
            repo_dir.display(),
            service.build_cmd
        ));

        let mut env_vars: HashMap<String, String> = HashMap::new();
        if let Some(e) = env {
            for (k, v) in &e.variables {
                env_vars.insert(k.clone(), v.clone());
            }
        }
        for (k, v) in &service.build_env {
            env_vars.insert(k.clone(), v.clone());
        }

        run_local_shell(
            &service.build_cmd,
            &repo_dir,
            &env_vars,
            cancel,
            Some(Arc::new({
                let pid = service.id.clone();
                let lcb = log_cb.clone();
                move |line: &str| {
                    if let Some(cb) = &lcb {
                        cb(&format!("[{pid}] {line}"));
                    }
                }
            })),
        )
        .await
        .map_err(|e| CoreError::BadRequest(format!("服务 {} 本地构建失败: {e}", service.id)))?;
        emit(&format!("[{}] 本地构建完成", service.id));
    } else if skip_build {
        emit(&format!("[{}] 跳过构建，直接复用本地产物", service.id));
    }

    let source_path = if let Some(af) = service.artifact_file.as_deref().filter(|s| !s.is_empty()) {
        let p = PathBuf::from(af);
        let resolved = if p.is_absolute() { p } else { repo_dir.join(p) };
        if !resolved.is_file() {
            return Err(CoreError::BadRequest(format!(
                "未找到服务 {} 构建产物文件: {}",
                service.id,
                resolved.display()
            )));
        }
        resolved
    } else if let Some(ad) = service.artifact_dir.as_deref().filter(|s| !s.is_empty()) {
        let p = PathBuf::from(ad);
        let resolved = if p.is_absolute() { p } else { repo_dir.join(p) };
        if !resolved.is_dir() {
            return Err(CoreError::BadRequest(format!(
                "未找到服务 {} 构建产物目录: {}",
                service.id,
                resolved.display()
            )));
        }
        if service.service_type == "quarkus-fastjar" && !resolved.join("quarkus-run.jar").is_file()
        {
            return Err(CoreError::BadRequest(format!(
                "Quarkus 产物目录缺少 quarkus-run.jar: {}",
                resolved.display()
            )));
        }
        resolved
    } else {
        return Err(CoreError::BadRequest(format!(
            "服务 {} 未配置 artifact_dir 或 artifact_file",
            service.id
        )));
    };

    if let Some(scb) = stage_cb {
        scb("生成离线包");
    }
    let meta = format!(
        "PROJECT_ID={}\nPROJECT_NAME={}\nCATEGORY={}\nTYPE={}\nVERSION={}\nBUILT_AT={}\n",
        service.id,
        service.name,
        service.category,
        service.service_type,
        version,
        Local::now().format("%Y-%m-%d %H:%M:%S")
    );
    let stem = format!("{}-{version}", service.id);
    emit(&format!("[{}] 正在生成离线发布包 -> {stem}.tar.gz", service.id));
    let pkg_dir = packages_dir.to_path_buf();
    let src_clone = source_path.clone();
    let (tarball, sha, digest) = tokio::task::spawn_blocking(move || {
        archive_path(&pkg_dir, &stem, &src_clone, Some(&meta))
    })
    .await
    .map_err(|e| CoreError::Internal(format!("打包线程异常: {e}")))??;

    emit(&format!(
        "[{}] 打包完成（SHA-256: {}...）",
        service.id,
        &digest[..16.min(digest.len())]
    ));
    Ok((tarball, sha))
}

pub async fn run_local_shell(
    command: &str,
    cwd: &Path,
    extra_env: &HashMap<String, String>,
    cancel: Option<&CancellationToken>,
    log_cb: Option<LogCallback>,
) -> CoreResult<()> {
    // 在独立阻塞线程池解析用户登录 Shell 环境变量，避免阻塞 Tokio 运行时
    let base_env = tokio::task::spawn_blocking(|| resolved_shell_env(false))
        .await
        .unwrap_or_else(|_| std::env::vars().collect());

    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.args(["/C", command]);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = Command::new("bash");
        c.args(["-c", command]);
        c
    };

    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in &base_env {
        cmd.env(k, v);
    }
    for (k, v) in extra_env {
        cmd.env(k, v);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| CoreError::Internal(format!("启动本地命令失败: {e}")))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let out_task = tokio::spawn({
        let cb = log_cb.clone();
        async move {
            if let Some(s) = stdout {
                let mut lines = BufReader::new(s).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if let Some(c) = &cb {
                        c(&line);
                    }
                }
            }
        }
    });
    let err_task = tokio::spawn({
        let cb = log_cb.clone();
        async move {
            if let Some(s) = stderr {
                let mut lines = BufReader::new(s).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if let Some(c) = &cb {
                        c(&line);
                    }
                }
            }
        }
    });

    let status = if let Some(tok) = cancel {
        tokio::select! {
            _ = tok.cancelled() => {
                let _ = child.kill().await;
                let _ = out_task.await;
                let _ = err_task.await;
                return Err(CoreError::BadRequest("任务已被取消".into()));
            }
            res = child.wait() => res?
        }
    } else {
        child.wait().await?
    };
    let _ = out_task.await;
    let _ = err_task.await;

    if !status.success() {
        return Err(CoreError::BadRequest(format!(
            "命令退出码非零: {}",
            status.code().unwrap_or(-1)
        )));
    }
    Ok(())
}

/// 初始化目标服务器目录结构、pkctl 脚本与宿主机 Nginx 统一网关
pub async fn init_server(
    runner: &SshRunner,
    env: Option<&Environment>,
    cancel: Option<&CancellationToken>,
    log_cb: Option<LogCallback>,
    progress_cb: Option<ProgressCallback>,
) -> CoreResult<()> {
    let srv = runner.server();
    let deploy_root = effective_deploy_root(env, srv);
    let gateway_port = effective_gateway_port(env, srv);
    let emit = |msg: &str| {
        if let Some(cb) = &log_cb {
            cb(msg);
        }
    };

    if let Some(pcb) = &progress_cb {
        pcb("上传 pkctl 与网关配置", "", 0, 3);
    }
    emit(&format!(
        "正在初始化服务器 {} ({}:{})，部署根目录 {} ...",
        srv.name, srv.host, srv.port, deploy_root
    ));

    runner
        .upload_text(
            templates::PKCTL_SCRIPT,
            &format!("{deploy_root}/bin/pkctl"),
            0o755,
            true,
            cancel,
        )
        .await?;
    mark_pkctl_synced(&srv.id, &deploy_root);

    runner
        .upload_text(
            templates::GLOBAL_ENV_EXAMPLE,
            &format!("{deploy_root}/env/global.env"),
            0o644,
            false,
            cancel,
        )
        .await?;
    runner
        .upload_text(
            templates::NGINX_PROXY_COMMON,
            &format!("{deploy_root}/shared/nginx/snippets/proxy-common.conf"),
            0o644,
            true,
            cancel,
        )
        .await?;

    let gw_conf = render_nginx_gateway(&deploy_root, gateway_port);
    runner
        .upload_text(
            &gw_conf,
            &format!("{deploy_root}/shared/nginx/prokeeper-gateway.conf"),
            0o644,
            true,
            cancel,
        )
        .await?;

    if let Some(pcb) = &progress_cb {
        pcb("执行远端目录初始化", "", 1, 3);
    }
    let init_cmd = format!(
        "{}/bin/pkctl init --gateway-port {gateway_port}",
        shell_quote(&deploy_root)
    );
    let out = runner
        .run_script(&init_cmd, true, cancel, log_cb.clone())
        .await?;
    if out.exit_code != 0 {
        return Err(CoreError::Ssh(format!(
            "远端 pkctl init 执行失败: {}",
            out.stderr.trim()
        )));
    }

    if let Some(pcb) = &progress_cb {
        pcb("校验并重载 Nginx", "", 2, 3);
    }
    emit("验证 Nginx 网关配置并重载...");
    let ng = runner
        .run_script(
            &format!("{}/bin/pkctl nginx-reload", shell_quote(&deploy_root)),
            true,
            cancel,
            log_cb.clone(),
        )
        .await?;
    if ng.exit_code != 0 {
        emit(&format!(
            "提示：Nginx 暂未重载成功（可能尚未安装或端口被占用）：{}",
            ng.stderr.trim()
        ));
    }
    if let Some(pcb) = &progress_cb {
        pcb("初始化完成", "", 3, 3);
    }
    emit("服务器初始化完成");
    Ok(())
}

fn mark_pkctl_synced(server_id: &str, deploy_root: &str) {
    if let Ok(mut map) = pkctl_cache().lock() {
        map.insert(
            (server_id.to_string(), deploy_root.trim_end_matches('/').to_string()),
            templates::pkctl_sha256(),
        );
    }
}

async fn ensure_remote_pkctl(
    runner: &SshRunner,
    env: Option<&Environment>,
    cancel: Option<&CancellationToken>,
    log_cb: Option<LogCallback>,
) -> CoreResult<()> {
    let srv = runner.server();
    let deploy_root = effective_deploy_root(env, srv);
    let check = runner
        .run_script(
            &format!("test -x {}/bin/pkctl", shell_quote(&deploy_root)),
            false,
            cancel,
            None,
        )
        .await?;
    if check.exit_code != 0 {
        return init_server(runner, env, cancel, log_cb, None).await;
    }
    runner
        .upload_text(
            templates::PKCTL_SCRIPT,
            &format!("{deploy_root}/bin/pkctl"),
            0o755,
            true,
            cancel,
        )
        .await?;
    mark_pkctl_synced(&srv.id, &deploy_root);
    runner
        .upload_text(
            templates::NGINX_PROXY_COMMON,
            &format!("{deploy_root}/shared/nginx/snippets/proxy-common.conf"),
            0o644,
            true,
            cancel,
        )
        .await?;
    Ok(())
}

async fn ensure_pkctl_updated(
    runner: &SshRunner,
    deploy_root: &str,
    require_initialized: bool,
) -> CoreResult<bool> {
    let srv_id = runner.server().id.clone();
    let root = deploy_root.trim_end_matches('/');
    let local_sha = templates::pkctl_sha256();
    if let Ok(map) = pkctl_cache().lock() {
        if map.get(&(srv_id.clone(), root.to_string())).map(String::as_str) == Some(local_sha.as_str())
        {
            return Ok(true);
        }
    }
    let pkctl_q = shell_quote(&format!("{root}/bin/pkctl"));
    let script = format!(
        "if [ ! -x {pkctl_q} ]; then echo 'MISSING'; elif grep -q 'cmd_delete_release' {pkctl_q} && grep -q 'cmd_prune_releases' {pkctl_q}; then echo 'OK'; else echo 'OUTDATED'; fi"
    );
    let out = runner.run_script(&script, false, None, None).await?;
    let state = out.stdout.lines().last().unwrap_or("MISSING").trim();
    if state == "MISSING" {
        if !require_initialized {
            return Ok(false);
        }
        return Err(CoreError::BadRequest(
            "目标服务器尚未初始化（缺少 pkctl），请先点击「初始化主机」".into(),
        ));
    }
    if state == "OUTDATED" {
        runner
            .upload_text(templates::PKCTL_SCRIPT, &format!("{root}/bin/pkctl"), 0o755, true, None)
            .await?;
    }
    mark_pkctl_synced(&srv_id, root);
    Ok(true)
}

#[derive(Debug, Clone, Deserialize)]
pub struct DeployOptions {
    pub workspace_id: String,
    pub env_id: Option<String>,
    pub server_id: Option<String>,
    pub service_ids: Vec<String>,
    pub version: Option<String>,
    #[serde(default)]
    pub skip_build: bool,
    #[serde(default = "default_true_val")]
    pub sync_config: bool,
    #[serde(default = "default_true_val")]
    pub update_nginx: bool,
    #[serde(default)]
    pub allow_placeholder: bool,
    #[serde(default)]
    pub package_only: bool,
}

fn default_true_val() -> bool {
    true
}

/// 仅本地批量打离线发布包
pub async fn package_services_only(
    store: Arc<Store>,
    opts: &DeployOptions,
    cancel: Option<&CancellationToken>,
    log_cb: Option<LogCallback>,
    progress_cb: Option<ProgressCallback>,
) -> CoreResult<Value> {
    let ws = store.get_workspace(&opts.workspace_id);
    let env = opts.env_id.as_deref().and_then(|id| store.get_environment(id));
    let all_services = store.list_services(Some(&opts.workspace_id));
    let (ver, selected) =
        validate_and_select_services(&all_services, &opts.service_ids, opts.version.as_deref())?;

    let packages_dir = store.packages_dir();
    let total = selected.len();
    let mut items = Vec::with_capacity(total);
    for (i, svc) in selected.iter().enumerate() {
        let idx = i + 1;
        let pcb = progress_cb.clone();
        let pid = svc.id.clone();
        let stage_cb = move |st: &str| {
            if let Some(p) = &pcb {
                p(&format!("[{idx}/{total}] {st} {pid}"), &pid, i, total);
            }
        };
        let (tarball, _) = build_and_package_service(
            ws.as_ref(),
            env.as_ref(),
            svc,
            &packages_dir,
            &ver,
            opts.skip_build,
            cancel,
            log_cb.clone(),
            Some(&stage_cb),
        )
        .await?;
        if let Some(p) = &progress_cb {
            p(&format!("[{idx}/{total}] 已打包 {}", svc.id), &svc.id, idx, total);
        }
        items.push(json!({
            "id": svc.id,
            "version": ver,
            "archive": tarball.to_string_lossy(),
            "status": "ok"
        }));
    }
    if let Some(cb) = &log_cb {
        cb(&format!("全部离线发布包已保存至: {}", packages_dir.display()));
    }
    Ok(json!({ "version": ver, "packages_dir": packages_dir.to_string_lossy(), "items": items }))
}

/// 一键构建、推送、同步 Nginx 与原子切换发布选中的服务
pub async fn deploy_services(
    store: Arc<Store>,
    runner: &SshRunner,
    opts: &DeployOptions,
    cancel: Option<&CancellationToken>,
    log_cb: Option<LogCallback>,
    progress_cb: Option<ProgressCallback>,
) -> CoreResult<Value> {
    let ws = store.get_workspace(&opts.workspace_id);
    let env = opts.env_id.as_deref().and_then(|id| store.get_environment(id));
    let all_services = store.list_services(Some(&opts.workspace_id));
    let (ver, selected) =
        validate_and_select_services(&all_services, &opts.service_ids, opts.version.as_deref())?;

    let srv = runner.server();
    let deploy_root = effective_deploy_root(env.as_ref(), srv);
    let run_user = effective_run_user(env.as_ref(), srv);
    let packages_dir = store.packages_dir();
    let total = selected.len();

    let emit = |msg: &str| {
        if let Some(cb) = &log_cb {
            cb(msg);
        }
    };

    emit(&format!(
        "=== 开始发布任务 | 环境: {} | 目标: {} ({}) | 版本: {} ===",
        env.as_ref().map(|e| e.name.as_str()).unwrap_or("默认"),
        srv.name,
        srv.host,
        ver
    ));
    if let Some(p) = &progress_cb {
        p("检查并同步远端 pkctl", "", 0, total);
    }
    ensure_remote_pkctl(runner, env.as_ref(), cancel, log_cb.clone()).await?;

    // 清理互斥服务旧 Nginx 路由片段，防止重复 location ^~ /socket.io/
    for svc in &selected {
        for conflict in &svc.conflicts_with {
            let _ = runner
                .run_script(
                    &format!(
                        "rm -f {}/shared/nginx/api.d/{}.conf",
                        shell_quote(&deploy_root),
                        shell_quote(conflict)
                    ),
                    true,
                    cancel,
                    None,
                )
                .await;
        }
    }

    let mut results = Vec::with_capacity(total);
    for (i, svc) in selected.iter().enumerate() {
        let idx = i + 1;
        emit(&format!("\n--- [{}] {} ---", svc.id, svc.name));

        let pcb = progress_cb.clone();
        let pid = svc.id.clone();
        let stage_cb = move |st: &str| {
            if let Some(p) = &pcb {
                p(&format!("[{idx}/{total}] {st} {pid}"), &pid, i, total);
            }
        };

        let (tarball, sha_file) = build_and_package_service(
            ws.as_ref(),
            env.as_ref(),
            svc,
            &packages_dir,
            &ver,
            opts.skip_build,
            cancel,
            log_cb.clone(),
            Some(&stage_cb),
        )
        .await?;

        if let Some(p) = &progress_cb {
            p(&format!("[{idx}/{total}] 上传发布包 {}", svc.id), &svc.id, i, total);
        }
        let remote_pkg_dir = format!("{deploy_root}/packages");
        let tar_name = tarball
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("pkg.tar.gz");
        let sha_name = sha_file
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("pkg.tar.gz.sha256");
        let remote_tarball = format!("{remote_pkg_dir}/{tar_name}");
        let remote_sha = format!("{remote_pkg_dir}/{sha_name}");

        runner
            .upload_file(&tarball, &remote_tarball, 0o644, cancel, log_cb.clone())
            .await?;
        runner
            .upload_file(&sha_file, &remote_sha, 0o644, cancel, None)
            .await?;

        if svc.category == "backend" {
            if opts.sync_config {
                if let Some(tpl_rel) = svc.config_template.as_deref().filter(|s| !s.is_empty()) {
                    let repo_dir = resolve_service_repo_dir(ws.as_ref(), svc);
                    let tpl_path = {
                        let p = PathBuf::from(tpl_rel);
                        if p.is_absolute() {
                            p
                        } else {
                            repo_dir.join(p)
                        }
                    };
                    if tpl_path.is_file() {
                        if let Ok(raw_cfg) = std::fs::read_to_string(&tpl_path) {
                            let cfg_content = raw_cfg.replace("/opt/prokeeper", &deploy_root);
                            let remote_cfg =
                                format!("{deploy_root}/shared/config/{}/application.properties", svc.id);
                            runner
                                .upload_text(&cfg_content, &remote_cfg, 0o600, false, cancel)
                                .await?;
                            emit(&format!(
                                "[{}] 已检查外置配置模板（首次部署请核对真实库与中间件参数）：{}",
                                svc.id, remote_cfg
                            ));
                        }
                    }
                }
            }

            if opts.update_nginx {
                let cur_cfg = read_remote_config(runner, &deploy_root, &svc.id)
                    .await
                    .unwrap_or_default();
                let (eff_port, _, eff_socketio) = resolve_effective_backend_ports(
                    svc,
                    &cur_cfg.application_properties,
                    &cur_cfg.service_env,
                );
                if let Some(api_conf) =
                    render_api_route_conf(svc, &deploy_root, eff_port, eff_socketio)
                {
                    emit(&format!(
                        "[{}] 同步 Nginx 上游路由 -> HTTP {}{}",
                        svc.id,
                        eff_port.map(|p| p.to_string()).unwrap_or_else(|| "N/A".into()),
                        eff_socketio
                            .map(|p| format!(" / Socket.IO {p}"))
                            .unwrap_or_default()
                    ));
                    runner
                        .upload_text(
                            &api_conf,
                            &format!("{deploy_root}/shared/nginx/api.d/{}.conf", svc.id),
                            0o644,
                            true,
                            cancel,
                        )
                        .await?;
                    let _ = runner
                        .run_script(
                            &format!("{}/bin/pkctl nginx-reload", shell_quote(&deploy_root)),
                            true,
                            cancel,
                            log_cb.clone(),
                        )
                        .await;
                }
            }

            if let Some(p) = &progress_cb {
                p(
                    &format!("[{idx}/{total}] 远端发布与健康检查 {}", svc.id),
                    &svc.id,
                    i,
                    total,
                );
            }
            let mut args = vec![
                format!("{deploy_root}/bin/pkctl"),
                "deploy-backend".into(),
                svc.id.clone(),
                remote_tarball,
                ver.clone(),
                "--type".into(),
                svc.service_type.clone(),
                "--service-name".into(),
                if svc.service_name.is_empty() {
                    svc.id.clone()
                } else {
                    svc.service_name.clone()
                },
                "--run-user".into(),
                run_user.clone(),
            ];
            if let Some(p) = svc.port {
                args.push("--port".into());
                args.push(p.to_string());
            }
            if let Some(p) = svc.dubbo_port {
                args.push("--dubbo-port".into());
                args.push(p.to_string());
            }
            if let Some(p) = svc.socketio_port {
                args.push("--socketio-port".into());
                args.push(p.to_string());
            }
            if let Some(jvm) = svc.jvm_opts.as_deref().filter(|s| !s.is_empty()) {
                args.push("--jvm-opts".into());
                args.push(jvm.to_string());
            }
            if let Some(jn) = svc.jar_name.as_deref().filter(|s| !s.is_empty()) {
                args.push("--jar-name".into());
                args.push(jn.to_string());
            }
            if let Some(sc) = svc.start_cmd.as_deref().filter(|s| !s.is_empty()) {
                args.push("--start-cmd".into());
                args.push(sc.to_string());
            }
            if !svc.conflicts_with.is_empty() {
                args.push("--conflicts-with".into());
                args.push(svc.conflicts_with.join(","));
            }
            if opts.allow_placeholder {
                args.push("--allow-placeholder".into());
            }

            let cmd_str = args
                .iter()
                .map(|a| shell_quote(a))
                .collect::<Vec<_>>()
                .join(" ");
            let out = runner
                .run_script(&cmd_str, true, cancel, log_cb.clone())
                .await?;
            if out.exit_code != 0 {
                let detail = if !out.stderr.trim().is_empty() {
                    out.stderr.trim().to_string()
                } else {
                    out.stdout
                        .lines()
                        .rev()
                        .find(|l| !l.trim().is_empty())
                        .unwrap_or("未知错误")
                        .trim()
                        .to_string()
                };
                return Err(CoreError::Ssh(format!(
                    "[{}] 远端发布失败: {}",
                    svc.id, detail
                )));
            }
        } else {
            if opts.update_nginx {
                let conf_target = format!("{deploy_root}/shared/nginx/apps.d/{}.conf", svc.id);
                if let Some(app_conf) = render_frontend_route_conf(svc, &deploy_root)? {
                    runner
                        .upload_text(&app_conf, &conf_target, 0o644, true, cancel)
                        .await?;
                } else {
                    let _ = runner
                        .run_script(&format!("rm -f {}", shell_quote(&conf_target)), true, cancel, None)
                        .await;
                }
            }

            if let Some(p) = &progress_cb {
                p(
                    &format!("[{idx}/{total}] 远端发布前端资源 {}", svc.id),
                    &svc.id,
                    i,
                    total,
                );
            }
            let mount_mode = svc.mount_mode.as_deref().unwrap_or("subpath");
            let mount_path = svc
                .mount_path
                .clone()
                .unwrap_or_else(|| format!("/{}/", svc.id));
            let mut args = vec![
                format!("{deploy_root}/bin/pkctl"),
                "deploy-frontend".into(),
                svc.id.clone(),
                remote_tarball,
                ver.clone(),
                "--mount-mode".into(),
                mount_mode.to_string(),
                "--mount-path".into(),
                mount_path,
            ];
            if let Some(sp) = svc.standalone_port {
                args.push("--standalone-port".into());
                args.push(sp.to_string());
            }
            let cmd_str = args
                .iter()
                .map(|a| shell_quote(a))
                .collect::<Vec<_>>()
                .join(" ");
            let out = runner
                .run_script(&cmd_str, true, cancel, log_cb.clone())
                .await?;
            if out.exit_code != 0 {
                let detail = if !out.stderr.trim().is_empty() {
                    out.stderr.trim().to_string()
                } else {
                    out.stdout
                        .lines()
                        .rev()
                        .find(|l| !l.trim().is_empty())
                        .unwrap_or("未知错误")
                        .trim()
                        .to_string()
                };
                return Err(CoreError::Ssh(format!(
                    "[{}] 远端前端发布失败: {}",
                    svc.id, detail
                )));
            }
        }

        results.push(json!({ "id": svc.id, "version": ver, "status": "ok" }));
        if let Some(p) = &progress_cb {
            p(&format!("[{idx}/{total}] 已完成 {}", svc.id), &svc.id, idx, total);
        }
    }

    emit(&format!("\n=== 全部 {} 个服务发布流程执行完毕 ===", results.len()));
    Ok(json!({ "version": ver, "items": results }))
}

pub async fn fetch_remote_status(runner: &SshRunner, deploy_root: &str) -> CoreResult<Value> {
    let root = deploy_root.trim_end_matches('/');
    let pkctl = shell_quote(&format!("{root}/bin/pkctl"));
    let script = format!("if [ -x {pkctl} ]; then {pkctl} status --json; else echo '{{\"initialized\":false,\"items\":[]}}'; fi");
    let out = runner.run_script(&script, false, None, None).await?;
    if out.exit_code != 0 {
        return Err(CoreError::Ssh(format!(
            "获取远端服务状态失败: {} {}",
            out.stderr.trim(),
            out.stdout.trim()
        )));
    }
    let mut doc: Value = serde_json::from_str(out.stdout.trim()).unwrap_or_else(|_| {
        json!({
            "initialized": false,
            "items": [],
            "raw": out.stdout.trim()
        })
    });
    if let Some(obj) = doc.as_object_mut() {
        obj.entry("initialized").or_insert(json!(true));
    }
    Ok(doc)
}

pub async fn remote_service_action(
    runner: &SshRunner,
    deploy_root: &str,
    action: &str,
    service_id: &str,
    category_hint: Option<&str>,
    target_release: Option<&str>,
    lines: usize,
    cancel: Option<&CancellationToken>,
    log_cb: Option<LogCallback>,
) -> CoreResult<String> {
    let pkctl = shell_quote(&format!("{}/bin/pkctl", deploy_root.trim_end_matches('/')));
    let cmd = match action {
        "start" | "stop" | "restart" => {
            if service_id != "all" {
                validate_identifier(service_id, "服务 ID")?;
            }
            format!("{pkctl} {action} {}", shell_quote(service_id))
        }
        "rollback" => {
            validate_identifier(service_id, "服务 ID")?;
            let cat = category_hint.unwrap_or("backend");
            let mut c = format!("{pkctl} rollback {cat} {}", shell_quote(service_id));
            if let Some(rel) = target_release.filter(|s| !s.trim().is_empty()) {
                let v = validate_release_version(rel)?;
                c.push(' ');
                c.push_str(&shell_quote(&v));
            }
            c
        }
        "logs" => {
            validate_identifier(service_id, "服务 ID")?;
            let n = if lines == 0 { 200 } else { lines.min(5000) };
            format!("{pkctl} logs {} {n}", shell_quote(service_id))
        }
        "health" => format!("{pkctl} health"),
        "nginx-reload" => format!("{pkctl} nginx-reload"),
        _ => return Err(CoreError::BadRequest(format!("不支持的运维动作: {action}"))),
    };

    let out = runner.run_script(&cmd, true, cancel, log_cb).await?;
    if out.exit_code != 0 && action != "health" {
        return Err(CoreError::Ssh(
            format!("{} {}", out.stderr.trim(), out.stdout.trim())
                .trim()
                .to_string(),
        ));
    }
    let combined = if out.stderr.trim().is_empty() {
        out.stdout.trim().to_string()
    } else if out.stdout.trim().is_empty() {
        out.stderr.trim().to_string()
    } else {
        format!("{}\n{}", out.stdout.trim(), out.stderr.trim())
    };
    Ok(combined)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RemoteConfigFiles {
    pub application_properties: String,
    pub service_env: String,
}

pub async fn read_remote_config(
    runner: &SshRunner,
    deploy_root: &str,
    service_id: &str,
) -> CoreResult<RemoteConfigFiles> {
    validate_identifier(service_id, "服务 ID")?;
    let cfg_dir = format!("{}/shared/config/{service_id}", deploy_root.trim_end_matches('/'));
    let q = shell_quote(&cfg_dir);
    let script = format!(
        "echo '___APP_PROPS___'\nif [ -f {q}/application.properties ]; then cat {q}/application.properties; fi\necho '___SERVICE_ENV___'\nif [ -f {q}/service.env ]; then cat {q}/service.env; fi\n"
    );
    let out = runner.run_script(&script, true, None, None).await?;
    if out.exit_code != 0 {
        return Err(CoreError::Ssh(format!(
            "读取远端配置失败: {}",
            out.stderr.trim()
        )));
    }
    let (mut props, mut env_txt) = (String::new(), String::new());
    if let Some((_, rest)) = out.stdout.split_once("___APP_PROPS___\n") {
        if let Some((a, b)) = rest.split_once("___SERVICE_ENV___\n") {
            props = a.trim_end_matches('\n').to_string();
            env_txt = b.trim_end_matches('\n').to_string();
        }
    }
    Ok(RemoteConfigFiles {
        application_properties: props,
        service_env: env_txt,
    })
}

pub async fn save_remote_config(
    runner: &SshRunner,
    deploy_root: &str,
    service: Option<&Service>,
    service_id: &str,
    application_properties: Option<&str>,
    service_env: Option<&str>,
    restart_after: bool,
) -> CoreResult<Value> {
    validate_identifier(service_id, "服务 ID")?;
    let root = deploy_root.trim_end_matches('/');
    let cfg_dir = format!("{root}/shared/config/{service_id}");
    let bak_dir = format!("{root}/backups/config/{service_id}");
    let ts = Local::now().format("%Y%m%d-%H%M%S").to_string();

    let _ = runner
        .upload_text(templates::PKCTL_SCRIPT, &format!("{root}/bin/pkctl"), 0o755, true, None)
        .await;
    mark_pkctl_synced(&runner.server().id, root);

    let bak_script = format!(
        "mkdir -p {bak}\nif [ -f {cfg}/application.properties ]; then cp -f {cfg}/application.properties {bak}/application.properties.{ts}; fi\nif [ -f {cfg}/service.env ]; then cp -f {cfg}/service.env {bak}/service.env.{ts}; fi",
        bak = shell_quote(&bak_dir),
        cfg = shell_quote(&cfg_dir)
    );
    let _ = runner.run_script(&bak_script, true, None, None).await?;

    if let Some(p) = application_properties {
        runner
            .upload_text(
                &format!("{}\n", p.trim_end_matches('\n')),
                &format!("{cfg_dir}/application.properties"),
                0o600,
                true,
                None,
            )
            .await?;
    }
    if let Some(e) = service_env {
        runner
            .upload_text(
                &format!("{}\n", e.trim_end_matches('\n')),
                &format!("{cfg_dir}/service.env"),
                0o644,
                true,
                None,
            )
            .await?;
    }

    let mut eff_port = service.and_then(|s| s.port);
    let mut eff_dubbo = service.and_then(|s| s.dubbo_port);
    let mut eff_socketio = service.and_then(|s| s.socketio_port);
    let mut nginx_updated = false;

    if let Some(svc) = service.filter(|s| s.category == "backend") {
        let cur = if application_properties.is_none() || service_env.is_none() {
            read_remote_config(runner, root, service_id)
                .await
                .unwrap_or_default()
        } else {
            RemoteConfigFiles::default()
        };
        let props_txt = application_properties.unwrap_or(&cur.application_properties);
        let env_txt = service_env.unwrap_or(&cur.service_env);
        let (ep, ed, es) = resolve_effective_backend_ports(svc, props_txt, env_txt);
        eff_port = ep;
        eff_dubbo = ed;
        eff_socketio = es;

        if let Some(api_conf) = render_api_route_conf(svc, root, eff_port, eff_socketio) {
            runner
                .upload_text(
                    templates::NGINX_PROXY_COMMON,
                    &format!("{root}/shared/nginx/snippets/proxy-common.conf"),
                    0o644,
                    true,
                    None,
                )
                .await?;
            runner
                .upload_text(
                    &api_conf,
                    &format!("{root}/shared/nginx/api.d/{service_id}.conf"),
                    0o644,
                    true,
                    None,
                )
                .await?;
            let _ = runner
                .run_script(
                    &format!("{}/bin/pkctl nginx-reload", shell_quote(root)),
                    true,
                    None,
                    None,
                )
                .await;
            nginx_updated = true;
        }
    }

    if restart_after {
        let _ = remote_service_action(
            runner,
            root,
            "restart",
            service_id,
            service.map(|s| s.category.as_str()),
            None,
            0,
            None,
            None,
        )
        .await?;
    }

    Ok(json!({
        "ok": true,
        "effective_port": eff_port,
        "dubbo_port": eff_dubbo,
        "socketio_port": eff_socketio,
        "nginx_updated": nginx_updated,
    }))
}

async fn resolve_remote_category(
    runner: &SshRunner,
    deploy_root: &str,
    service_id: &str,
    hint: Option<&str>,
) -> CoreResult<String> {
    if let Some(cat) = hint {
        if cat == "backend" || cat == "frontend" {
            return Ok(cat.to_string());
        }
    }
    let root = deploy_root.trim_end_matches('/');
    let be = shell_quote(&format!("{root}/apps/backend/{service_id}"));
    let fe = shell_quote(&format!("{root}/apps/frontend/{service_id}"));
    let out = runner
        .run_script(
            &format!("if [ -d {be} ]; then echo backend; elif [ -d {fe} ]; then echo frontend; fi"),
            false,
            None,
            None,
        )
        .await?;
    let cat = out.stdout.lines().last().unwrap_or("").trim();
    if cat == "backend" || cat == "frontend" {
        return Ok(cat.to_string());
    }
    Err(CoreError::NotFound(format!(
        "未在远端找到服务 {service_id} 的部署目录"
    )))
}

pub async fn fetch_remote_releases(
    runner: &SshRunner,
    deploy_root: &str,
    service_id: &str,
    category_hint: Option<&str>,
) -> CoreResult<Value> {
    validate_identifier(service_id, "服务 ID")?;
    let cat = resolve_remote_category(runner, deploy_root, service_id, category_hint).await?;
    if !ensure_pkctl_updated(runner, deploy_root, false).await? {
        return Ok(json!({
            "initialized": false,
            "id": service_id,
            "category": cat,
            "current_version": "",
            "total_release_bytes": 0,
            "total_package_bytes": 0,
            "items": [],
            "orphan_packages": [],
        }));
    }
    let pkctl = shell_quote(&format!("{}/bin/pkctl", deploy_root.trim_end_matches('/')));
    let out = runner
        .run_script(
            &format!("{pkctl} releases {} {} --json", shell_quote(&cat), shell_quote(service_id)),
            false,
            None,
            None,
        )
        .await?;
    if out.exit_code != 0 {
        return Err(CoreError::Ssh(format!(
            "查询远端历史版本失败: {} {}",
            out.stderr.trim(),
            out.stdout.trim()
        )));
    }
    let mut data: Value = serde_json::from_str(out.stdout.trim())?;
    if let Some(obj) = data.as_object_mut() {
        obj.insert("initialized".into(), json!(true));
    }
    Ok(data)
}

pub async fn delete_remote_releases(
    runner: &SshRunner,
    deploy_root: &str,
    service_id: &str,
    category_hint: Option<&str>,
    versions: &[String],
    delete_package: bool,
) -> CoreResult<Value> {
    validate_identifier(service_id, "服务 ID")?;
    if versions.is_empty() {
        return Err(CoreError::BadRequest("请至少指定一个要删除的历史版本".into()));
    }
    let cat = resolve_remote_category(runner, deploy_root, service_id, category_hint).await?;
    ensure_pkctl_updated(runner, deploy_root, true).await?;

    let pkctl = shell_quote(&format!("{}/bin/pkctl", deploy_root.trim_end_matches('/')));
    let mut deleted = Vec::new();
    let mut freed: u64 = 0;
    for raw_ver in versions {
        let ver = validate_release_version(raw_ver)?;
        let mut cmd = format!(
            "{pkctl} delete-release {} {} {} --json",
            shell_quote(&cat),
            shell_quote(service_id),
            shell_quote(&ver)
        );
        if !delete_package {
            cmd.push_str(" --keep-package");
        }
        let out = runner.run_script(&cmd, true, None, None).await?;
        if out.exit_code != 0 {
            return Err(CoreError::Ssh(format!(
                "删除远端版本 {ver} 失败: {} {}",
                out.stderr.trim(),
                out.stdout.trim()
            )));
        }
        if let Ok(doc) = serde_json::from_str::<Value>(out.stdout.trim()) {
            freed += doc["freed_bytes"].as_u64().unwrap_or(0);
        }
        deleted.push(ver);
    }
    Ok(json!({
        "ok": true,
        "id": service_id,
        "category": cat,
        "deleted": deleted,
        "freed_bytes": freed,
    }))
}

pub async fn prune_remote_releases(
    runner: &SshRunner,
    deploy_root: &str,
    service_id: &str,
    category_hint: Option<&str>,
    keep: usize,
    delete_packages: bool,
) -> CoreResult<Value> {
    if keep < 1 {
        return Err(CoreError::BadRequest("保留版本数 keep 必须 >= 1".into()));
    }
    ensure_pkctl_updated(runner, deploy_root, true).await?;
    let pkctl = shell_quote(&format!("{}/bin/pkctl", deploy_root.trim_end_matches('/')));
    let mut cmd = if service_id == "all" || service_id.is_empty() {
        format!("{pkctl} prune-releases all --keep {keep} --json")
    } else {
        validate_identifier(service_id, "服务 ID")?;
        let cat = resolve_remote_category(runner, deploy_root, service_id, category_hint).await?;
        format!(
            "{pkctl} prune-releases {} {} --keep {keep} --json",
            shell_quote(&cat),
            shell_quote(service_id)
        )
    };
    if !delete_packages {
        cmd.push_str(" --keep-packages");
    }
    let out = runner.run_script(&cmd, true, None, None).await?;
    if out.exit_code != 0 {
        return Err(CoreError::Ssh(format!(
            "批量清理远端历史版本失败: {} {}",
            out.stderr.trim(),
            out.stdout.trim()
        )));
    }
    Ok(serde_json::from_str(out.stdout.trim())?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ApiRoute;

    #[test]
    fn port_resolution_and_nginx_rendering() {
        let svc = Service {
            id: "prokeeper-bip-server".into(),
            workspace_id: "ws1".into(),
            name: "BIP".into(),
            group: "prokeeper".into(),
            category: "backend".into(),
            service_type: "quarkus-fastjar".into(),
            description: String::new(),
            repo_dir: ".".into(),
            build_cmd: String::new(),
            build_env: HashMap::new(),
            artifact_dir: None,
            artifact_file: None,
            jar_name: None,
            start_cmd: None,
            service_name: "prokeeper-bip-server".into(),
            port: Some(6516),
            dubbo_port: Some(20901),
            socketio_port: Some(9093),
            jvm_opts: None,
            config_template: None,
            api_routes: vec![ApiRoute {
                prefix: "/api/prokeeper_bip".into(),
                strip_prefix: Some("/api".into()),
                rewrite_from: None,
                rewrite_to: None,
                max_body_size: Some("100m".into()),
                websocket: false,
            }],
            mount_mode: None,
            mount_path: None,
            standalone_port: None,
            micro_app: None,
            depends_on: vec![],
            conflicts_with: vec!["prokeeper-platform-server".into()],
            optional: false,
            builtin: true,
        };

        let (http, dubbo, sio) = resolve_effective_backend_ports(
            &svc,
            "quarkus.http.port=${QUARKUS_HTTP_PORT:7516}\n",
            "export SOCKETIO_PORT=9193 # override\n",
        );
        assert_eq!(http, Some(7516));
        assert_eq!(dubbo, Some(20901));
        assert_eq!(sio, Some(9193));

        let conf = render_api_route_conf(&svc, "/opt/prokeeper", http, sio).unwrap();
        assert!(conf.contains("proxy_pass http://127.0.0.1:7516;"));
        assert!(conf.contains("proxy_pass http://127.0.0.1:9193;"));
    }

    #[test]
    fn conflict_detection_blocks_bip_and_platform() {
        let services = templates::prokeeper_services().unwrap();
        let err = validate_and_select_services(
            &services,
            &[
                "prokeeper-bip-server".into(),
                "prokeeper-platform-server".into(),
            ],
            Some("20261214-120000"),
        )
        .unwrap_err();
        assert!(err.to_string().contains("冲突"));
    }

    #[test]
    fn shell_env_and_toolchain_probe_populate_path() {
        let env_map = resolved_shell_env(true);
        let path_val = env_map.get("PATH").cloned().unwrap_or_default();
        assert!(!path_val.is_empty(), "resolved PATH should not be empty");
        let report = detect_local_toolchain(false);
        assert!(!report.path.is_empty());
        assert_eq!(report.tools.len(), 7);
    }

    #[tokio::test]
    async fn local_shell_runs_nested_command_with_resolved_path() {
        let lines = Arc::new(Mutex::new(Vec::<String>::new()));
        let lines_cb = lines.clone();
        let cb: LogCallback = Arc::new(move |line: &str| {
            lines_cb.lock().unwrap().push(line.to_string());
        });
        let cwd = std::env::temp_dir();
        #[cfg(not(windows))]
        let cmd = "sh -c 'echo DEPLOYDECK_SHELL_OK && echo $PATH'";
        #[cfg(windows)]
        let cmd = "echo DEPLOYDECK_SHELL_OK";
        run_local_shell(cmd, &cwd, &HashMap::new(), None, Some(cb))
            .await
            .unwrap();
        let out = lines.lock().unwrap().join("\n");
        assert!(out.contains("DEPLOYDECK_SHELL_OK"));
    }
}
