//! Fase 8: movimientos de efectivo de la caja (`caja_movimientos`).
//!
//! Las funciones de escritura reciben una conexión con la transacción del
//! llamador abierta, para que el movimiento quede en la misma transacción que
//! la venta, inscripción o recarga que lo origina.

use sqlx::SqliteConnection;

use crate::{error::ApiResult, util::now_iso};

pub const MOVEMENT_TYPES: [&str; 8] = [
    "VENTA",
    "CANCELACION_VENTA",
    "INSCRIPCION",
    "DEVOLUCION_INSCRIPCION",
    "RECARGA",
    "INGRESO",
    "RETIRO",
    "GASTO",
];

/// Turno de caja abierto (si hay).
pub async fn open_shift_id(conn: &mut SqliteConnection) -> ApiResult<Option<i64>> {
    Ok(
        sqlx::query_scalar("SELECT id FROM caja_turnos WHERE cerrada_en IS NULL LIMIT 1")
            .fetch_optional(&mut *conn)
            .await?,
    )
}

/// Referencias opcionales de un movimiento de caja.
#[derive(Debug, Default, Clone, Copy)]
pub struct CashRefs {
    pub sale_id: Option<i64>,
    pub registration_id: Option<i64>,
    pub operation_id: Option<i64>,
}

/// Inserta un movimiento en el turno abierto (o sin turno si la caja está
/// cerrada). `amount_c` lleva signo: + entra, − sale. Devuelve el id.
pub async fn record(
    conn: &mut SqliteConnection,
    kind: &str,
    amount_c: i64,
    description: &str,
    refs: CashRefs,
    user_id: Option<i64>,
) -> ApiResult<i64> {
    let shift = open_shift_id(conn).await?;
    let id = sqlx::query(
        "INSERT INTO caja_movimientos (turno_id, tipo, monto_c, descripcion, venta_id,
                                       inscripcion_id, operacion_id, usuario_id, creado_en)
         VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT id FROM usuarios WHERE id = ?), ?)",
    )
    .bind(shift)
    .bind(kind)
    .bind(amount_c)
    .bind(description)
    .bind(refs.sale_id)
    .bind(refs.registration_id)
    .bind(refs.operation_id)
    .bind(user_id)
    .bind(now_iso())
    .execute(&mut *conn)
    .await?
    .last_insert_rowid();
    Ok(id)
}
