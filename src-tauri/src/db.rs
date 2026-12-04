//! Pool de SQLite compartido e intercambiable.
//!
//! El pool vive detrás de `Arc<RwLock<SqlitePool>>`: los handlers toman un clon
//! barato (el pool es internamente un `Arc`) con un lock de lectura breve, y la
//! restauración de respaldos toma el lock de escritura durante todo el reemplazo
//! para que ninguna petición nueva use el archivo mientras se cambia.

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::Context;
use sqlx::{
    Connection,
    sqlite::{
        SqliteConnectOptions, SqliteConnection, SqliteJournalMode, SqlitePool, SqlitePoolOptions,
        SqliteSynchronous,
    },
};
use tokio::sync::RwLock;

pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

#[derive(Clone)]
pub struct Db {
    pool: Arc<RwLock<SqlitePool>>,
    path: Arc<PathBuf>,
}

impl Db {
    /// Abre (o crea) la base de datos y aplica las migraciones pendientes.
    pub async fn open(path: &Path) -> anyhow::Result<Self> {
        let pool = open_pool(path).await?;
        Ok(Self {
            pool: Arc::new(RwLock::new(pool)),
            path: Arc::new(path.to_path_buf()),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Clon del pool actual. No guardes el clon más allá de la petición: tras una
    /// restauración el pool anterior queda cerrado.
    pub async fn pool(&self) -> SqlitePool {
        self.pool.read().await.clone()
    }

    /// Ruta temporal donde se prepara un respaldo antes de restaurarlo.
    pub fn restore_tmp_path(&self) -> PathBuf {
        sidecar(&self.path, "-restore-tmp")
    }

    /// Copia `source` a la ruta temporal de restauración y verifica que sea una
    /// base de datos íntegra de TCG Store Manager. Devuelve la ruta temporal.
    pub async fn prepare_restore(&self, source: &Path) -> anyhow::Result<Option<PathBuf>> {
        let tmp = self.restore_tmp_path();
        remove_db_files(&tmp).await?;
        retry_io(|| tokio::fs::copy(source, &tmp))
            .await
            .with_context(|| format!("copiando {}", source.display()))?;
        let ok = verify_db_file(&tmp).await;
        // La verificación pudo dejar archivos -wal/-shm junto al temporal.
        for suffix in ["-wal", "-shm", "-journal"] {
            remove_if_exists(&sidecar(&tmp, suffix)).await?;
        }
        if ok {
            Ok(Some(tmp))
        } else {
            remove_if_exists(&tmp).await?;
            Ok(None)
        }
    }

    /// Reemplaza el archivo de la base de datos por `prepared` (resultado de
    /// [`Db::prepare_restore`]): cierra el pool, borra `-wal`/`-shm`, mueve el
    /// archivo, reabre el pool y vuelve a migrar.
    pub async fn replace_with(&self, prepared: &Path) -> anyhow::Result<()> {
        let mut guard = self.pool.write().await;
        guard.close().await;

        let db_path = self.path.as_path();
        let result: anyhow::Result<()> = async {
            for suffix in ["-wal", "-shm", "-journal"] {
                remove_if_exists(&sidecar(db_path, suffix)).await?;
            }
            retry_io(|| tokio::fs::rename(prepared, db_path))
                .await
                .context("reemplazando el archivo de la base de datos")?;
            Ok(())
        }
        .await;

        if result.is_err() {
            let _ = remove_if_exists(prepared).await;
        }

        // Pase lo que pase, se reabre el pool para que la app siga funcionando
        // (con la BD restaurada o, si falló el reemplazo, con la original).
        let reopened = open_pool(db_path).await;
        match (result, reopened) {
            (Ok(()), Ok(pool)) => {
                *guard = pool;
                Ok(())
            }
            (Err(err), Ok(pool)) => {
                *guard = pool;
                Err(err)
            }
            (_, Err(err)) => Err(err.context("reabriendo la base de datos")),
        }
    }
}

fn connect_options(path: &Path) -> SqliteConnectOptions {
    SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5))
}

async fn open_pool(path: &Path) -> anyhow::Result<SqlitePool> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .with_context(|| format!("creando {}", parent.display()))?;
    }
    let pool = SqlitePoolOptions::new()
        .max_connections(8)
        .connect_with(connect_options(path))
        .await
        .with_context(|| format!("abriendo {}", path.display()))?;
    MIGRATOR.run(&pool).await.context("aplicando migraciones")?;
    crate::tournaments::fixups::run_pending(&pool).await;
    Ok(pool)
}

/// Comprueba que `path` sea una base de datos SQLite íntegra de TCG Store Manager.
async fn verify_db_file(path: &Path) -> bool {
    let opts = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(false);
    let Ok(mut conn) = SqliteConnection::connect_with(&opts).await else {
        return false;
    };
    let check: Result<String, _> = sqlx::query_scalar("PRAGMA quick_check")
        .fetch_one(&mut conn)
        .await;
    let has_users: Result<i64, _> = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'usuarios'",
    )
    .fetch_one(&mut conn)
    .await;
    let _ = conn.close().await;
    matches!(check.as_deref(), Ok("ok")) && matches!(has_users, Ok(1))
}

async fn remove_db_files(path: &Path) -> anyhow::Result<()> {
    remove_if_exists(path).await?;
    for suffix in ["-wal", "-shm", "-journal"] {
        remove_if_exists(&sidecar(path, suffix)).await?;
    }
    Ok(())
}

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut s = path.as_os_str().to_os_string();
    s.push(suffix);
    PathBuf::from(s)
}

/// En Windows, el antivirus o el indexador pueden tener abierto un archivo recién
/// escrito durante unos milisegundos; borrarlo o renombrarlo en ese momento falla
/// con "acceso denegado" o "archivo en uso". Se reintenta con pausas crecientes
/// (hasta ~3 s en total). En Linux/macOS esos errores no son transitorios y el
/// primer intento suele bastar.
pub(crate) async fn retry_io<T, F, Fut>(mut op: F) -> std::io::Result<T>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = std::io::Result<T>>,
{
    const ATTEMPTS: u64 = 10;
    let mut attempt = 0;
    loop {
        match op().await {
            Err(e) if attempt + 1 < ATTEMPTS && is_transient_lock(&e) => {
                attempt += 1;
                tracing::debug!("archivo ocupado, reintento {attempt}: {e}");
                tokio::time::sleep(Duration::from_millis(50 * attempt)).await;
            }
            other => return other,
        }
    }
}

/// Errores de archivo bloqueado: `PermissionDenied` (ERROR_ACCESS_DENIED = 5) o
/// violación de uso compartido (ERROR_SHARING_VIOLATION = 32, ERROR_LOCK_VIOLATION = 33).
fn is_transient_lock(e: &std::io::Error) -> bool {
    cfg!(windows)
        && (e.kind() == std::io::ErrorKind::PermissionDenied
            || matches!(e.raw_os_error(), Some(5 | 32 | 33)))
}

async fn remove_if_exists(path: &Path) -> anyhow::Result<()> {
    match retry_io(|| tokio::fs::remove_file(path)).await {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(anyhow::Error::new(e).context(format!("borrando {}", path.display()))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    #[tokio::test]
    async fn retry_io_retries_only_transient_locks() {
        // Un error que no es de bloqueo no se reintenta.
        let calls = AtomicU32::new(0);
        let r: std::io::Result<()> = retry_io(|| {
            calls.fetch_add(1, Ordering::SeqCst);
            async { Err(std::io::Error::from(std::io::ErrorKind::NotFound)) }
        })
        .await;
        assert!(r.is_err());
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // "Archivo en uso" (32): en Windows se reintenta hasta que se libera.
        let calls = AtomicU32::new(0);
        let r = retry_io(|| {
            let n = calls.fetch_add(1, Ordering::SeqCst);
            async move {
                if n < 2 {
                    Err(std::io::Error::from_raw_os_error(32))
                } else {
                    Ok(n)
                }
            }
        })
        .await;
        if cfg!(windows) {
            assert_eq!(r.unwrap(), 2);
        } else {
            assert!(r.is_err());
            assert_eq!(calls.load(Ordering::SeqCst), 1);
        }
    }
}
