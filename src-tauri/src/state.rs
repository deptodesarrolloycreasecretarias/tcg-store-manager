use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use crate::{
    db::Db,
    net::{StaticAssets, hub::EventHub, lan::LanController, limiter::RateLimiter},
    tournaments::reports::MAX_REPORTS_PER_MINUTE,
};

pub const DB_FILE_NAME: &str = "tcg-store-manager.db";

/// Estado compartido de la API. Es independiente de Tauri para poder probar el
/// router con una carpeta temporal.
#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    pub data_dir: Arc<PathBuf>,
    /// Serializa las operaciones de respaldo (crear, borrar, restaurar).
    pub backup_lock: Arc<tokio::sync::Mutex<()>>,
    /// Fase 6: archivos del frontend compilado para los clientes de la red.
    pub static_assets: Option<StaticAssets>,
    /// Fase 6: eventos en tiempo real y registro de WebSocket.
    pub hub: Arc<EventHub>,
    /// Fase 6: servidor en la red local.
    pub lan: Arc<LanController>,
    /// Fase 6: límite de reportes de jugadores por IP.
    pub report_limiter: Arc<RateLimiter>,
}

impl AppState {
    /// Abre (o crea) `data_dir/tcg-store-manager.db` y aplica las migraciones.
    pub async fn open(data_dir: &Path) -> anyhow::Result<Self> {
        tokio::fs::create_dir_all(data_dir).await?;
        let db = Db::open(&data_dir.join(DB_FILE_NAME)).await?;
        Ok(Self {
            db,
            data_dir: Arc::new(data_dir.to_path_buf()),
            backup_lock: Arc::new(tokio::sync::Mutex::new(())),
            static_assets: None,
            hub: Arc::new(EventHub::default()),
            lan: Arc::new(LanController::default()),
            report_limiter: Arc::new(RateLimiter::new(
                MAX_REPORTS_PER_MINUTE,
                Duration::from_secs(60),
            )),
        })
    }

    /// Fija el proveedor de archivos del frontend.
    pub fn with_static_assets(mut self, assets: Option<StaticAssets>) -> Self {
        self.static_assets = assets;
        self
    }

    pub fn default_backup_dir(&self) -> PathBuf {
        self.data_dir.join("backups")
    }
}
