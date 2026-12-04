//! Recálculos pendientes que dejan las migraciones (tabla `torneos_recalcular`).
//!
//! Una migración que cambia cómo se ordena la clasificación de torneos ya
//! terminados anota sus ids; al abrir la BD se recalculan la posición final y
//! los puntos de ranking de cada uno. Los premios ya pagados no se tocan.

use sqlx::{Connection, SqliteConnection, SqlitePool};

use super::{repo, service};
use crate::error::ApiResult;

/// Procesa los torneos anotados. Un torneo que falla se deja en la tabla (se
/// reintenta en la siguiente apertura) y no impide abrir la app.
pub async fn run_pending(pool: &SqlitePool) {
    let ids: Vec<i64> =
        match sqlx::query_scalar("SELECT torneo_id FROM torneos_recalcular ORDER BY torneo_id")
            .fetch_all(pool)
            .await
        {
            Ok(ids) => ids,
            Err(e) => {
                tracing::warn!("no se pudieron leer los torneos por recalcular: {e}");
                return;
            }
        };
    for id in ids {
        let result = async {
            let mut conn = pool.acquire().await?;
            let mut tx = conn.begin().await?;
            recalculate(&mut tx, id).await?;
            sqlx::query("DELETE FROM torneos_recalcular WHERE torneo_id = ?")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            ApiResult::Ok(())
        }
        .await;
        if let Err(e) = result {
            tracing::warn!("no se pudo recalcular el torneo {id}: {e:?}");
        }
    }
}

/// Vuelve a calcular las posiciones finales y los puntos de ranking de un
/// torneo terminado.
pub async fn recalculate(conn: &mut SqliteConnection, id: i64) -> ApiResult<()> {
    let st = repo::load_state(conn, id).await?;
    if st.t.status != repo::Status::Finished {
        return Ok(());
    }
    let positions = service::final_positions(&st)?;
    for reg in &st.regs {
        sqlx::query("UPDATE inscripciones SET posicion_final = ? WHERE id = ?")
            .bind(positions.get(&reg.id).map(|&p| i64::from(p)))
            .bind(reg.id)
            .execute(&mut *conn)
            .await?;
    }
    crate::ranking::assign_tournament(conn, id, None).await?;
    Ok(())
}
