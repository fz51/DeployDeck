use deploydeck_core::{vault::generate_token, DeployEngine};
use deploydeck_server::{
    start_embedded_server, transfer::TransferHub, tunnels::TunnelManager, AppState,
};
use serde::Serialize;
use std::process::Command;
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, State, WindowEvent,
};

struct DesktopRuntime {
    engine: DeployEngine,
    transfer: TransferHub,
    tunnels: TunnelManager,
    desktop_token: String,
    server_info: Mutex<ServerBinding>,
}

struct ServerBinding {
    base_url: String,
    ws_url: String,
    bound_addr: String,
    remote_enabled: bool,
    handle: Option<tokio::task::JoinHandle<()>>,
}

#[derive(Serialize)]
struct EngineConnectionInfo {
    base_url: String,
    ws_url: String,
    token: String,
    app_version: String,
    platform: String,
    bound_addr: String,
    remote_enabled: bool,
    data_dir: String,
}

#[tauri::command]
fn get_engine_info(runtime: State<'_, DesktopRuntime>) -> EngineConnectionInfo {
    let info = runtime.server_info.lock().unwrap();
    EngineConnectionInfo {
        base_url: info.base_url.clone(),
        ws_url: info.ws_url.clone(),
        token: runtime.desktop_token.clone(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        bound_addr: info.bound_addr.clone(),
        remote_enabled: info.remote_enabled,
        data_dir: runtime.engine.store.data_dir().to_string_lossy().to_string(),
    }
}

/// 当用户在设置里开启/关闭“远程与移动端 API 接入”后，无需重启整套软件即可热重载监听地址
#[tauri::command]
async fn reload_embedded_server(
    runtime: State<'_, DesktopRuntime>,
) -> Result<EngineConnectionInfo, String> {
    let settings = runtime.engine.store.get_settings();
    let desired_bind = if settings.remote_api.enabled {
        format!("{}:{}", settings.remote_api.bind_host, settings.remote_api.port)
    } else {
        "127.0.0.1:0".to_string()
    };

    // 先停止旧监听任务
    if let Some(old_handle) = runtime.server_info.lock().unwrap().handle.take() {
        old_handle.abort();
    }

    let app_state = AppState {
        engine: runtime.engine.clone(),
        transfer: runtime.transfer.clone(),
        tunnels: runtime.tunnels.clone(),
        desktop_token: runtime.desktop_token.clone(),
        mode: "desktop-embedded".into(),
        app_version: env!("CARGO_PKG_VERSION").into(),
    };

    let (addr, handle) = match start_embedded_server(app_state.clone(), &desired_bind).await {
        Ok(res) => res,
        Err(_) => start_embedded_server(app_state, "127.0.0.1:0")
            .await
            .map_err(|e| format!("重启内置 API 服务失败: {e}"))?,
    };

    let connect_host = if addr.ip().is_unspecified() {
        "127.0.0.1".to_string()
    } else {
        addr.ip().to_string()
    };
    let base_url = format!("http://{connect_host}:{}", addr.port());
    let ws_url = format!("ws://{connect_host}:{}", addr.port());

    {
        let mut info = runtime.server_info.lock().unwrap();
        info.base_url = base_url.clone();
        info.ws_url = ws_url.clone();
        info.bound_addr = addr.to_string();
        info.remote_enabled = settings.remote_api.enabled;
        info.handle = Some(handle);
    }

    Ok(EngineConnectionInfo {
        base_url,
        ws_url,
        token: runtime.desktop_token.clone(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        bound_addr: addr.to_string(),
        remote_enabled: settings.remote_api.enabled,
        data_dir: runtime.engine.store.data_dir().to_string_lossy().to_string(),
    })
}

/// 一键唤起本机外部专业终端（iTerm2 / Terminal / Warp / Windows Terminal）直连目标主机
#[tauri::command]
fn open_external_terminal(
    host: String,
    port: u16,
    user: String,
    key_path: Option<String>,
    terminal_pref: Option<String>,
    custom_cmd: Option<String>,
) -> Result<(), String> {
    let p = if port == 0 { 22 } else { port };
    let mut ssh_cmd = format!("ssh -p {p}");
    if let Some(kp) = key_path.as_deref().filter(|s| !s.trim().is_empty()) {
        ssh_cmd.push_str(&format!(" -i {}", kp.trim()));
    }
    ssh_cmd.push_str(&format!(" {user}@{host}"));

    if let Some(tpl) = custom_cmd.as_deref().filter(|s| !s.trim().is_empty()) {
        let rendered = tpl
            .replace("{ssh_cmd}", &ssh_cmd)
            .replace("{host}", &host)
            .replace("{port}", &p.to_string())
            .replace("{user}", &user);
        #[cfg(target_os = "windows")]
        let status = Command::new("cmd").args(["/C", &rendered]).spawn();
        #[cfg(not(target_os = "windows"))]
        let status = Command::new("sh").args(["-c", &rendered]).spawn();
        return status.map(|_| ()).map_err(|e| format!("启动自定义终端失败: {e}"));
    }

    #[cfg(target_os = "macos")]
    {
        let pref = terminal_pref.as_deref().unwrap_or("auto");
        let use_iterm = pref == "iterm"
            || (pref == "auto" && std::path::Path::new("/Applications/iTerm.app").exists());
        let use_warp = pref == "warp"
            || (pref == "auto" && !use_iterm && std::path::Path::new("/Applications/Warp.app").exists());

        if use_iterm {
            let script = format!(
                r#"tell application "iTerm"
                    activate
                    create window with default profile
                    tell current session of current window
                        write text "{}"
                    end tell
                end tell"#,
                ssh_cmd.replace('"', "\\\"")
            );
            Command::new("osascript")
                .args(["-e", &script])
                .spawn()
                .map_err(|e| format!("唤起 iTerm2 失败: {e}"))?;
            return Ok(());
        }
        if use_warp {
            let script = format!(
                r#"tell application "Warp" to activate
                delay 0.3
                tell application "System Events" to keystroke "{}" & return"#,
                ssh_cmd.replace('"', "\\\"")
            );
            Command::new("osascript")
                .args(["-e", &script])
                .spawn()
                .map_err(|e| format!("唤起 Warp 失败: {e}"))?;
            return Ok(());
        }
        let script = format!(
            r#"tell application "Terminal"
                activate
                do script "{}"
            end tell"#,
            ssh_cmd.replace('"', "\\\"")
        );
        Command::new("osascript")
            .args(["-e", &script])
            .spawn()
            .map_err(|e| format!("唤起 macOS 终端失败: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        let pref = terminal_pref.as_deref().unwrap_or("auto");
        if pref == "wt" || pref == "auto" {
            if Command::new("wt").args(["cmd", "/k", &ssh_cmd]).spawn().is_ok() {
                return Ok(());
            }
        }
        Command::new("cmd")
            .args(["/C", "start", "cmd", "/K", &ssh_cmd])
            .spawn()
            .map_err(|e| format!("唤起 Windows 终端失败: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "linux")]
    {
        let _ = &terminal_pref;
        for (bin, args) in [
            ("x-terminal-emulator", vec!["-e", &ssh_cmd]),
            ("gnome-terminal", vec!["--", "bash", "-lc", &ssh_cmd]),
            ("konsole", vec!["-e", "bash", "-lc", &ssh_cmd]),
        ] {
            if Command::new(bin).args(&args).spawn().is_ok() {
                return Ok(());
            }
        }
        return Err("未找到可用的 Linux 终端程序，请在软件设置中配置自定义终端命令".into());
    }
}

/// 在系统文件管理器（Finder / Explorer）中打开指定目录
#[tauri::command]
fn reveal_path_in_os(path: String) -> Result<(), String> {
    let expanded = deploydeck_core::store::expand_home(&path);
    let _ = std::fs::create_dir_all(&expanded);
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&expanded)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(&expanded)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&expanded)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 将文本内容保存到用户通过系统保存框选择的路径（替代 WKWebView 不支持的 Blob <a download>）
#[tauri::command]
fn save_text_file(path: String, content: String) -> Result<(), String> {
    let target = deploydeck_core::store::expand_home(&path);
    if let Some(parent) = target.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&target, content.as_bytes()).map_err(|e| format!("写入文件失败: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,deploydeck_core=info,deploydeck_server=info".into()),
        )
        .try_init();

    let engine = DeployEngine::open(None).expect("初始化 DeployDeck 核心存储失败");
    let transfer = TransferHub::new();
    let tunnels = TunnelManager::new();
    let desktop_token = generate_token(24);
    let settings = engine.store.get_settings();
    let desired_bind = if settings.remote_api.enabled {
        format!("{}:{}", settings.remote_api.bind_host, settings.remote_api.port)
    } else {
        "127.0.0.1:0".to_string()
    };

    let rt_app_state = AppState {
        engine: engine.clone(),
        transfer: transfer.clone(),
        tunnels: tunnels.clone(),
        desktop_token: desktop_token.clone(),
        mode: "desktop-embedded".into(),
        app_version: env!("CARGO_PKG_VERSION").into(),
    };

    let initial_engine = engine.clone();
    let initial_transfer = transfer.clone();
    let initial_tunnels = tunnels.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .setup(move |app| {
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;

            // 在 Tauri 异步运行时内拉起内嵌 Axum HTTP/SSE/WS 服务
            let (addr, handle) = tauri::async_runtime::block_on(async {
                match start_embedded_server(rt_app_state.clone(), &desired_bind).await {
                    Ok(ok) => ok,
                    Err(_) => start_embedded_server(rt_app_state, "127.0.0.1:0")
                        .await
                        .expect("启动内嵌 API 失败"),
                }
            });

            let connect_host = if addr.ip().is_unspecified() {
                "127.0.0.1".to_string()
            } else {
                addr.ip().to_string()
            };
            let base_url = format!("http://{connect_host}:{}", addr.port());
            let ws_url = format!("ws://{connect_host}:{}", addr.port());

            app.manage(DesktopRuntime {
                engine: initial_engine,
                transfer: initial_transfer,
                tunnels: initial_tunnels,
                desktop_token,
                server_info: Mutex::new(ServerBinding {
                    base_url,
                    ws_url,
                    bound_addr: addr.to_string(),
                    remote_enabled: settings.remote_api.enabled,
                    handle: Some(handle),
                }),
            });

            // 构建系统托盘
            let show_item = MenuItem::with_id(app, "show", "显示发布台", true, None::<&str>)?;
            let update_item =
                MenuItem::with_id(app, "check_update", "检查软件更新", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出发布台", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &update_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("发布台 · DeployDeck")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "check_update" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                        let _ = app.emit("tray-check-update", ());
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let runtime = window.app_handle().state::<DesktopRuntime>();
                if runtime.engine.store.get_settings().minimize_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_engine_info,
            reload_embedded_server,
            open_external_terminal,
            reveal_path_in_os,
            save_text_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running DeployDeck desktop application");
}
