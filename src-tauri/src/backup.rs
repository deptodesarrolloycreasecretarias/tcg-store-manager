//! Respaldos con `VACUUM INTO`.
//!
//! Nombre: `tcg-store-manager_YYYYMMDD-HHMMSS_<KIND>.db` (hora UTC). Todo nombre que llega
//! de la API se valida contra ese patrón exacto antes de tocar el disco, de modo
//! que no se puede escapar de la carpeta de respaldos.

use std::{
    path::{Path, PathBuf},
    time::Duration as StdDuration,
};

use chrono::{DateTime, Duration, NaiveDateTime, Timelike, Utc};
use serde::Serialize;

use crate::{
    error::{ApiError, ApiResult},
    settings,
    state::AppState,
    util::to_iso,
};

const PREFIX: &str = "tcg-store-manager_";
const SUFFIX: &str = ".db";
const STAMP_FORMAT: &str = "%Y%m%d-%H%M%S";
const AUTO_MAX_AGE_HOURS: i64 = 24;
const SCHEDULER_INTERVAL: StdDuration = StdDuration::from_secs(60 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BackupKind {
    Auto,
    Manual,
    PreRestore,
}

impl BackupKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "AUTO",
            Self::Manual => "MANUAL",
            Self::PreRestore => "PRE_RESTORE",
        }
    }

    fn parse(s: &str) -> Option<Self> {
        match s {
            "AUTO" => Some(Self::Auto),
            "MANUAL" => Some(Self::Manual),
            "PRE_RESTORE" => Some(Self::PreRestore),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    pub file_name: String,
    pub size_bytes: u64,
    pub created_at: String,
    pub kind: BackupKind,
    #[serde(skip)]
    created: DateTime<Utc>,
}

/// Valida `name` contra `^tcg-store-manager_\d{8}-\d{6}_(AUTO|MANUAL|PRE_RESTORE)\.db$` y
/// devuelve su fecha y tipo.
pub fn parse_file_name(name: &str) -> Option<(DateTime<Utc>, BackupKind)> {
    let rest = name.strip_prefix(PREFIX)?.strip_suffix(SUFFIX)?;
    if !rest.is_ascii() || rest.len() < 17 {
        return None;
    }
    let (stamp, kind) = rest.split_at(15);
    let bytes = stamp.as_bytes();
    let digits_ok = bytes.iter().enumerate().all(|(i, b)| {
        if i == 8 {
            *b == b'-'
        } else {
            b.is_ascii_digit()
        }
    });
    if !digits_ok {
        return None;
    }
    let kind = BackupKind::parse(kind.strip_prefix('_')?)?;
    let created = NaiveDateTime::parse_from_str(stamp, STAMP_FORMAT)
        .ok()?
        .and_utc();
    Some((created, kind))
}

fn file_name_for(at: DateTime<Utc>, kind: BackupKind) -> String {
    format!(
        "{PREFIX}{}_{}{SUFFIX}",
        at.format(STAMP_FORMAT),
        kind.as_str()
    )
}

/// Carpeta de respaldos según la configuración (se crea si no existe).
pub async fn backup_dir(state: &AppState) -> ApiResult<PathBuf> {
    let settings = settings::load(&state.db.pool().await).await?;
    let dir = settings
        .backup_dir
        .map(PathBuf::from)
        .unwrap_or_else(|| state.default_backup_dir());
    tokio::fs::create_dir_all(&dir).await.map_err(|e| {
        tracing::error!("no se pudo crear {}: {e}", dir.display());
        ApiError::new(
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            "INTERNAL",
            format!(
                "No se pudo acceder a la carpeta de respaldos: {}",
                dir.display()
            ),
        )
    })?;
    Ok(dir)
}

/// Lista los respaldos válidos de `dir`, del más reciente al más antiguo.
pub async fn list(dir: &Path) -> ApiResult<Vec<Backup>> {
    let mut items = Vec::new();
    let mut entries = match tokio::fs::read_dir(dir).await {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(items),
        Err(e) => return Err(e.into()),
    };
    while let Some(entry) = entries.next_entry().await? {
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let Some((created, kind)) = parse_file_name(&name) else {
            continue;
        };
        let meta = entry.metadata().await?;
        if !meta.is_file() {
            continue;
        }
        items.push(Backup {
            file_name: name,
            size_bytes: meta.len(),
            created_at: to_iso(created),
            kind,
            created,
        });
    }
    items.sort_by(|a, b| {
        b.created
            .cmp(&a.created)
            .then_with(|| b.file_name.cmp(&a.file_name))
    });
    Ok(items)
}

/// Crea un respaldo. Quien llama debe tener `state.backup_lock`.
pub async fn create_locked(state: &AppState, kind: BackupKind) -> ApiResult<Backup> {
    let dir = backup_dir(state).await?;
    let now = Utc::now();
    let mut at = now.with_nanosecond(0).unwrap_or(now);
    let mut path = dir.join(file_name_for(at, kind));
    // Dos respaldos del mismo tipo en el mismo segundo: se avanza un segundo.
    while tokio::fs::try_exists(&path).await? {
        at += Duration::seconds(1);
        path = dir.join(file_name_for(at, kind));
    }
    let path_str = path
        .to_str()
        .ok_or_else(|| ApiError::internal("ruta de respaldo no es UTF-8"))?
        .to_string();

    let pool = state.db.pool().await;
    sqlx::query("VACUUM INTO ?")
        .bind(&path_str)
        .execute(&pool)
        .await?;

    let meta = tokio::fs::metadata(&path).await?;
    let file_name = file_name_for(at, kind);
    tracing::info!("respaldo creado: {file_name}");
    Ok(Backup {
        file_name,
        size_bytes: meta.len(),
        created_at: to_iso(at),
        kind,
        created: at,
    })
}

pub async fn create(state: &AppState, kind: BackupKind) -> ApiResult<Backup> {
    let _guard = state.backup_lock.lock().await;
    create_locked(state, kind).await
}

/// Conserva solo los `keep` respaldos AUTO más recientes. Devuelve los borrados.
pub async fn apply_retention(dir: &Path, keep: usize) -> ApiResult<Vec<String>> {
    let autos: Vec<Backup> = list(dir)
        .await?
        .into_iter()
        .filter(|b| b.kind == BackupKind::Auto)
        .collect();
    let mut removed = Vec::new();
    for old in autos.into_iter().skip(keep) {
        let path = dir.join(&old.file_name);
        match crate::db::retry_io(|| tokio::fs::remove_file(&path)).await {
            Ok(()) => removed.push(old.file_name),
            Err(e) => tracing::warn!("no se pudo borrar {}: {e}", old.file_name),
        }
    }
    Ok(removed)
}

/// Crea un respaldo AUTO si `autoBackup` está activo y el último AUTO tiene más
/// de 24 h (o no hay ninguno), y luego aplica la retención. Devuelve el respaldo
/// creado, si hubo.
pub async fn auto_backup_if_due(state: &AppState) -> ApiResult<Option<Backup>> {
    let _guard = state.backup_lock.lock().await;
    let settings = settings::load(&state.db.pool().await).await?;
    if !settings.auto_backup {
        return Ok(None);
    }
    let dir = backup_dir(state).await?;
    let last_auto = list(&dir)
        .await?
        .into_iter()
        .find(|b| b.kind == BackupKind::Auto);
    let due =
        last_auto.is_none_or(|b| Utc::now() - b.created > Duration::hours(AUTO_MAX_AGE_HOURS));
    let created = if due {
        let backup = create_locked(state, BackupKind::Auto).await?;
        crate::activity::log(
            &state.db.pool().await,
            None,
            crate::activity::BACKUP_CREATED,
            Some(serde_json::json!({ "fileName": backup.file_name, "kind": "AUTO" })),
            None,
        )
        .await;
        Some(backup)
    } else {
        None
    };
    let keep = usize::try_from(settings.backup_retention.max(1)).unwrap_or(1);
    let removed = apply_retention(&dir, keep).await?;
    if !removed.is_empty() {
        tracing::info!("retención: se borraron {} respaldos AUTO", removed.len());
    }
    Ok(created)
}

/// Tarea programada: revisa al iniciar y luego cada hora.
pub async fn run_scheduler(state: AppState) {
    let mut interval = tokio::time::interval(SCHEDULER_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        interval.tick().await;
        if let Err(err) = auto_backup_if_due(&state).await {
            tracing::error!("respaldo automático falló: {err}");
        }
    }
}

fn validated_name(file_name: &str) -> ApiResult<()> {
    parse_file_name(file_name)
        .map(|_| ())
        .ok_or_else(|| ApiError::validation("Nombre de respaldo inválido"))
}

async fn existing_path(state: &AppState, file_name: &str) -> ApiResult<PathBuf> {
    validated_name(file_name)?;
    let path = backup_dir(state).await?.join(file_name);
    match tokio::fs::metadata(&path).await {
        Ok(meta) if meta.is_file() => Ok(path),
        _ => Err(ApiError::not_found("No se encontró el respaldo")),
    }
}

pub async fn delete(state: &AppState, file_name: &str) -> ApiResult<()> {
    let _guard = state.backup_lock.lock().await;
    let path = existing_path(state, file_name).await?;
    crate::db::retry_io(|| tokio::fs::remove_file(&path)).await?;
    Ok(())
}

/// Restaura `file_name`. Antes crea un respaldo PRE_RESTORE de la BD actual.
/// Devuelve el nombre del respaldo PRE_RESTORE.
pub async fn restore(state: &AppState, file_name: &str) -> ApiResult<String> {
    let _guard = state.backup_lock.lock().await;
    let source = existing_path(state, file_name).await?;

    let prepared = state.db.prepare_restore(&source).await?.ok_or_else(|| {
        ApiError::validation("El archivo de respaldo está dañado o no es de TCG Store Manager")
    })?;

    let pre = match create_locked(state, BackupKind::PreRestore).await {
        Ok(pre) => pre,
        Err(err) => {
            let _ = tokio::fs::remove_file(&prepared).await;
            return Err(err);
        }
    };

    state.db.replace_with(&prepared).await?;
    tracing::info!("base de datos restaurada desde {file_name}");
    Ok(pre.file_name)
}
