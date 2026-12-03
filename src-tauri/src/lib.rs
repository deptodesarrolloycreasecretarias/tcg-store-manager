//! TCG Store Manager: app Tauri que levanta una API HTTP (axum + SQLite) local y,
//! opcionalmente, un servidor en la red local (fase 6). Toda la lógica vive en
//! la API; Tauri solo expone `api_base_url`, abre ventanas y (si el build lo
//! configura) ofrece el actualizador automático.

pub mod activity;
pub mod auth;
pub mod backup;
pub mod cash;
pub mod db;
pub mod engine;
pub mod error;
pub mod inventory;
pub mod ledger;
pub mod money;
pub mod net;
pub mod ranking;
pub mod routes;
pub mod settings;
pub mod state;
pub mod text;
pub mod tournaments;
pub mod util;

use std::net::{Ipv4Addr, SocketAddr};

use anyhow::Context;
use tauri::Manager;
use tokio::net::TcpListener;

pub use net::{RequestOrigin, StaticAsset, StaticAssets};
pub use routes::{build_router, build_router_for};
pub use state::AppState;

/// Cuántos puertos adicionales se prueban si el configurado está ocupado.
pub const EXTRA_PORTS: u16 = 10;

/// Enlaza `127.0.0.1:<port>`; si está ocupado prueba los 10 siguientes.
pub async fn bind_listener(port: u16) -> anyhow::Result<TcpListener> {
    let last = port.saturating_add(EXTRA_PORTS);
    let mut last_err = None;
    for p in port..=last {
        match TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, p))).await {
            Ok(listener) => return Ok(listener),
            Err(err) => {
                tracing::warn!("puerto {p} no disponible: {err}");
                last_err = Some(err);
            }
        }
    }
    Err(anyhow::anyhow!(
        "no hay puertos libres entre {port} y {last}: {}",
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

/// Abre la BD en `data_dir`, enlaza el puerto configurado y devuelve el estado y
/// el listener listos para [`serve`].
pub async fn prepare_server(data_dir: &std::path::Path) -> anyhow::Result<(AppState, TcpListener)> {
    let state = AppState::open(data_dir)
        .await
        .context("abriendo la base de datos")?;
    let port = settings::load(&state.db.pool().await)
        .await
        .map(|s| s.server_port)
        .unwrap_or(7777);
    let listener = bind_listener(port).await?;
    Ok((state, listener))
}

/// Sirve la API local hasta que el proceso termine.
pub async fn serve(listener: TcpListener, state: AppState) -> std::io::Result<()> {
    axum::serve(
        listener,
        build_router(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
}

/// App en marcha: estado compartido y dirección del servidor local.
pub struct RunningApp {
    pub state: AppState,
    pub local_addr: SocketAddr,
}

/// Prepara todo lo que necesita la app (la usan Tauri y `api_server`, para que
/// las pruebas E2E cubran lo mismo):
///
/// 1. abre la BD y enlaza el servidor local (`127.0.0.1:<serverPort>`);
/// 2. arranca el servidor local y el programador de respaldos;
/// 3. si `lanEnabled` está guardado, enciende el servidor de la red local (un
///    fallo queda en el `error` del estado de red y no impide arrancar).
///
/// Debe llamarse dentro de un runtime de tokio.
pub async fn start_app(
    data_dir: &std::path::Path,
    static_assets: Option<StaticAssets>,
) -> anyhow::Result<RunningApp> {
    let (state, listener) = prepare_server(data_dir).await?;
    let state = state.with_static_assets(static_assets);
    let local_addr = listener.local_addr()?;
    tokio::spawn(backup::run_scheduler(state.clone()));
    let local_state = state.clone();
    tokio::spawn(async move {
        if let Err(err) = serve(listener, local_state).await {
            tracing::error!("el servidor de la API se detuvo: {err}");
        }
    });
    let cfg = settings::load(&state.db.pool().await).await?;
    if cfg.lan_enabled
        && let Err(err) = state.lan.start(&state, cfg.lan_port).await
    {
        tracing::error!("no se pudo encender la red local al arrancar: {err}");
    }
    Ok(RunningApp { state, local_addr })
}

/// URL base de la API, p. ej. `http://127.0.0.1:7777`.
struct ApiBaseUrl(String);

#[tauri::command]
fn api_base_url(base: tauri::State<'_, ApiBaseUrl>) -> String {
    base.0.clone()
}

/// ¿Este build trae configurado el actualizador (`plugins.updater`)?
struct UpdaterAvailable(bool);

/// Indica al frontend si puede buscar actualizaciones. Solo los builds de
/// release con claves (workflow de Windows) inyectan `plugins.updater`.
#[tauri::command]
fn updater_available(flag: tauri::State<'_, UpdaterAvailable>) -> bool {
    flag.0
}

/// ¿La configuración trae una sección `plugins.updater` utilizable?
///
/// `tauri-plugin-updater` exige esa sección (con `pubkey`): si se registra sin
/// ella, la app no arranca. Por eso solo se registra cuando existe.
fn has_updater_config(config: &tauri::Config) -> bool {
    config
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .is_some_and(|k| !k.trim().is_empty())
}

/// Vistas permitidas de la pantalla para TV (ver `TvScreen.tsx`).
const TV_VIEWS: [&str; 4] = ["cruces", "reloj", "clasificacion", "bracket"];

/// Abre (o enfoca) una ventana aparte con la pantalla para TV de un torneo.
///
/// Cada ventana de Tauri tiene su propio `sessionStorage`, así que el token de
/// sesión viaja en la URL (`?s=`); el frontend lo guarda y lo borra de la
/// dirección al arrancar (`api/client.ts`). Todo ocurre dentro de la app local.
#[tauri::command]
async fn open_tv_window(
    app: tauri::AppHandle,
    tournament_id: i64,
    view: String,
    token: String,
) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    if !TV_VIEWS.contains(&view.as_str()) {
        return Err(format!("vista desconocida: {view}"));
    }
    if !valid_token(&token) {
        return Err("token inválido".into());
    }
    let label = format!("tv-{tournament_id}");
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.unminimize();
        return win.set_focus().map_err(|e| e.to_string());
    }
    let url = format!("index.html#/pantalla/torneo/{tournament_id}/{view}?s={token}");
    WebviewWindowBuilder::new(&app, label, WebviewUrl::App(url.into()))
        .title("TCG Store Manager · Pantalla del torneo")
        .inner_size(1280.0, 720.0)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// ¿El token de sesión es seguro para ir en la URL?
fn valid_token(token: &str) -> bool {
    token
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// URL de la pantalla para TV del ranking. Valida el mes (`YYYY-MM`), el
/// juego y el token.
fn ranking_window_url(month: &str, game_id: Option<i64>, token: &str) -> Result<String, String> {
    if util::parse_month(month, "mes").is_err() || month.len() != 7 {
        return Err(format!("mes inválido: {month}"));
    }
    if game_id.is_some_and(|g| g <= 0) {
        return Err("juego inválido".into());
    }
    if token.is_empty() || !valid_token(token) {
        return Err("token inválido".into());
    }
    let game = game_id.map(|g| format!("&juego={g}")).unwrap_or_default();
    Ok(format!(
        "index.html#/pantalla/ranking?mes={month}{game}&s={token}"
    ))
}

/// Abre (o enfoca) la ventana con la pantalla para TV del ranking (etiqueta
/// `tv-ranking`). Igual que [`open_tv_window`], el token viaja en la URL.
#[tauri::command]
async fn open_ranking_window(
    app: tauri::AppHandle,
    month: String,
    game_id: Option<i64>,
    token: String,
) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    let url = ranking_window_url(&month, game_id, &token)?;
    let label = "tv-ranking";
    if let Some(win) = app.get_webview_window(label) {
        let _ = win.unminimize();
        return win.set_focus().map_err(|e| e.to_string());
    }
    WebviewWindowBuilder::new(&app, label, WebviewUrl::App(url.into()))
        .title("TCG Store Manager · Ranking del mes")
        .inner_size(1280.0, 720.0)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Modo portable: si junto al ejecutable (o al .AppImage) hay una carpeta `datos` (o un archivo
/// `portable.txt`), la base de datos, los respaldos y el perfil del navegador se
/// guardan ahí en lugar de la carpeta de datos del usuario. Así la app completa
/// cabe en una memoria USB.
pub fn portable_data_dir() -> Option<std::path::PathBuf> {
    // En una AppImage el ejecutable vive en un montaje de solo lectura: la
    // carpeta `datos` se busca junto al archivo .AppImage ($APPIMAGE).
    let exe = match std::env::var_os("APPIMAGE") {
        Some(appimage) => std::path::PathBuf::from(appimage),
        None => std::env::current_exe().ok()?,
    };
    let dir = exe.parent()?;
    portable_data_dir_in(dir)
}

fn portable_data_dir_in(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let datos = dir.join("datos");
    (datos.is_dir() || dir.join("portable.txt").is_file()).then_some(datos)
}

fn init_tracing() {
    use tracing_subscriber::{EnvFilter, fmt};
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,sqlx=warn,tower_http=info"));
    let _ = fmt().with_env_filter(filter).try_init();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_tracing();
    let portable = portable_data_dir();
    if let Some(dir) = &portable {
        // WebView2 guarda su perfil (sesión, preferencias) junto a los datos.
        // SAFETY: todavía no hay otros hilos que lean el entorno.
        unsafe { std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", dir.join("webview")) };
    }
    let context = tauri::generate_context!();
    let updater = has_updater_config(context.config());
    let mut builder = tauri::Builder::default().plugin(tauri_plugin_process::init());
    if updater {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    } else {
        tracing::info!("actualizador no configurado en este build");
    }
    builder
        .manage(UpdaterAvailable(updater))
        .setup(move |app| {
            let data_dir = match portable {
                Some(dir) => {
                    std::fs::create_dir_all(&dir)
                        .with_context(|| format!("no se pudo crear {}", dir.display()))?;
                    tracing::info!("modo portable");
                    dir
                }
                None => app
                    .path()
                    .app_data_dir()
                    .context("no se pudo resolver app_data_dir")?,
            };
            tracing::info!("carpeta de datos: {}", data_dir.display());

            // Los clientes de la red reciben el frontend empaquetado en la app.
            let resolver = app.asset_resolver();
            let assets: StaticAssets = std::sync::Arc::new(move |path: &str| {
                resolver.get(path.to_string()).map(|a| StaticAsset {
                    mime: a.mime_type,
                    bytes: a.bytes,
                })
            });

            // Se enlaza el puerto antes de crear la ventana para que
            // `api_base_url` ya tenga el puerto real.
            let running = tauri::async_runtime::block_on(start_app(&data_dir, Some(assets)))?;
            let base = format!("http://127.0.0.1:{}", running.local_addr.port());
            tracing::info!("API escuchando en {base}");
            app.manage(ApiBaseUrl(base));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            api_base_url,
            updater_available,
            open_tv_window,
            open_ranking_window
        ])
        .run(context)
        .expect("error al iniciar la aplicación");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portable_mode_detection() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(portable_data_dir_in(tmp.path()), None);
        std::fs::write(tmp.path().join("portable.txt"), "").unwrap();
        assert_eq!(
            portable_data_dir_in(tmp.path()),
            Some(tmp.path().join("datos"))
        );
        std::fs::remove_file(tmp.path().join("portable.txt")).unwrap();
        std::fs::create_dir(tmp.path().join("datos")).unwrap();
        assert_eq!(
            portable_data_dir_in(tmp.path()),
            Some(tmp.path().join("datos"))
        );
    }

    #[test]
    fn updater_config_detection() {
        let mut config = tauri::Config::default();
        assert!(!has_updater_config(&config));
        config
            .plugins
            .0
            .insert("updater".into(), serde_json::json!({ "pubkey": "  " }));
        assert!(!has_updater_config(&config));
        config.plugins.0.insert(
            "updater".into(),
            serde_json::json!({ "pubkey": "dW50cnVzdGVk", "endpoints": [] }),
        );
        assert!(has_updater_config(&config));
    }

    /// La sección que inyecta `.github/workflows/build-windows.yml` debe ser
    /// válida para `tauri-plugin-updater`.
    #[test]
    fn workflow_updater_config_is_valid() {
        let json = serde_json::json!({
            "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk=",
            "endpoints": ["https://github.com/owner/repo/releases/latest/download/latest.json"],
            "windows": { "installMode": "passive" }
        });
        let cfg: tauri_plugin_updater::Config = serde_json::from_value(json).unwrap();
        assert_eq!(cfg.endpoints.len(), 1);
        // Sin `pubkey` el plugin no se puede configurar: por eso se registra solo si existe.
        assert!(
            serde_json::from_value::<tauri_plugin_updater::Config>(serde_json::json!({})).is_err()
        );
    }

    #[test]
    fn ranking_url() {
        assert_eq!(
            ranking_window_url("2026-11", None, "abc-_1").unwrap(),
            "index.html#/pantalla/ranking?mes=2026-11&s=abc-_1"
        );
        assert_eq!(
            ranking_window_url("2026-11", Some(2), "tok").unwrap(),
            "index.html#/pantalla/ranking?mes=2026-11&juego=2&s=tok"
        );
        assert!(ranking_window_url("2026-13", None, "tok").is_err());
        assert!(ranking_window_url(" 2026-11", None, "tok").is_err());
        assert!(ranking_window_url("2026-11", None, "a&b").is_err());
        assert!(ranking_window_url("2026-11", None, "").is_err());
        assert!(ranking_window_url("2026-11", Some(0), "tok").is_err());
    }
}
