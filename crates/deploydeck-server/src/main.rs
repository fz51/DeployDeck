use deploydeck_core::DeployEngine;
use deploydeck_server::{start_embedded_server, transfer::TransferHub, AppState};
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
    let mut data_dir: Option<PathBuf> = None;

    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--bind" => {
                if let Some(v) = args.next() {
                    bind = v;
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

    let engine = DeployEngine::open(data_dir)?;
    let token = engine.store.get_settings().remote_api.token;
    let state = AppState {
        engine,
        transfer: TransferHub::new(),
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
