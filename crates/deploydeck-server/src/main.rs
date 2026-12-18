use deploydeck_core::DeployEngine;
use deploydeck_server::{
    start_embedded_server, transfer::TransferHub, tunnels::TunnelManager, AppState,
};
use std::path::PathBuf;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,deploydeck_server=info".into()),
        )
        .init();

    let mut bind = String::from("0.0.0.0:19820");
    let mut bind_explicit = false;
    let mut port_override: Option<u16> = None;
    let mut token_override: Option<String> = None;
    let mut data_dir: Option<PathBuf> = None;

    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--bind" => {
                if let Some(v) = args.next() {
                    bind = v;
                    bind_explicit = true;
                }
            }
            "--port" => {
                if let Some(v) = args.next().and_then(|s| s.parse::<u16>().ok()) {
                    port_override = Some(v);
                }
            }
            "--token" => {
                if let Some(v) = args.next().filter(|s| !s.trim().is_empty()) {
                    token_override = Some(v);
                }
            }
            "--data-dir" => {
                if let Some(v) = args.next() {
                    data_dir = Some(PathBuf::from(v));
                }
            }
            _ => {}
        }
    }
    if !bind_explicit {
        if let Some(p) = port_override {
            bind = format!("127.0.0.1:{p}");
        }
    }

    let engine = DeployEngine::open(data_dir)?;
    let token = token_override.unwrap_or_else(|| engine.store.get_settings().remote_api.token);
    let state = AppState {
        engine,
        transfer: TransferHub::new(),
        tunnels: TunnelManager::new(),
        desktop_token: token.clone(),
        mode: "headless-hub".into(),
        app_version: env!("CARGO_PKG_VERSION").into(),
    };

    let (addr, handle) = start_embedded_server(state, &bind).await?;
    tracing::info!("DeployDeck Headless Hub listening on http://{addr}");
    tracing::info!("Remote API Bearer Token: {token}");
    handle.await?;
    Ok(())
}
