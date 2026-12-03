//! Levanta la API (sin ventana Tauri), útil para desarrollar el frontend con
//! `pnpm dev` o para pruebas end-to-end. Usa la misma función de arranque que la
//! app (`start_app`), incluido el servidor de la red local.
//!
//!   scripts/gg.sh cargo run --manifest-path src-tauri/Cargo.toml --example api_server -- <data_dir>
//!
//! - Si no se indica `data_dir`, usa `./.dev-data`.
//! - Frontend para los clientes de la red: carpeta `GG_STATIC_DIR` o, si no se
//!   define, `./dist` (relativo al directorio actual) si existe.
//! - `GG_LAN_ENABLE=1` guarda `lanEnabled = true` antes de arrancar (la red se
//!   enciende sola). `GG_LAN_PORT` y `GG_LAN_ALLOW_ADMIN=1` fijan el puerto y
//!   el permiso de administradores desde la red.

use std::path::PathBuf;

use serde_json::json;
use tcg_store_manager_lib::{AppState, net::dir_assets, settings};

fn env_flag(name: &str) -> Option<bool> {
    std::env::var(name)
        .ok()
        .map(|v| matches!(v.trim(), "1" | "true" | "TRUE" | "yes" | "si" | "sí"))
}

/// Aplica las variables `GG_LAN_*` a la configuración guardada.
async fn apply_env(dir: &std::path::Path) -> anyhow::Result<()> {
    let enable = env_flag("GG_LAN_ENABLE");
    let allow_admin = env_flag("GG_LAN_ALLOW_ADMIN");
    let port = std::env::var("GG_LAN_PORT")
        .ok()
        .and_then(|p| p.trim().parse::<u16>().ok());
    if enable.is_none() && allow_admin.is_none() && port.is_none() {
        return Ok(());
    }
    let state = AppState::open(dir).await?;
    let pool = state.db.pool().await;
    if let Some(e) = enable {
        settings::set_raw(&pool, "lanEnabled", &json!(e)).await?;
    }
    if let Some(a) = allow_admin {
        settings::set_raw(&pool, "lanAllowAdmin", &json!(a)).await?;
    }
    if let Some(p) = port {
        settings::set_raw(&pool, "lanPort", &json!(p)).await?;
    }
    pool.close().await;
    Ok(())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt::init();
    let dir = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(".dev-data"));
    std::fs::create_dir_all(&dir)?;
    apply_env(&dir).await?;

    let static_dir = std::env::var_os("GG_STATIC_DIR")
        .map(PathBuf::from)
        .or_else(|| Some(PathBuf::from("dist")).filter(|d| d.is_dir()));
    match &static_dir {
        Some(d) => println!("Frontend para la red: {}", d.display()),
        None => println!("Frontend para la red: no disponible (sin GG_STATIC_DIR ni ./dist)"),
    }
    let assets = static_dir.map(dir_assets);

    let app = tcg_store_manager_lib::start_app(&dir, assets).await?;
    println!("API escuchando en http://{}", app.local_addr);
    match app.state.lan.port() {
        Some(p) => println!("Red local escuchando en http://0.0.0.0:{p}/"),
        None => {
            if let Some(err) = app.state.lan.error() {
                println!("Red local con error: {err}");
            }
        }
    }
    tokio::signal::ctrl_c().await?;
    app.state.lan.stop(&app.state).await;
    Ok(())
}
