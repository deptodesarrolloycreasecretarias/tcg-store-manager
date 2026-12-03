//! Fase 8: kárdex de inventario (`inventario_movimientos`).
//!
//! Todo cambio de `productos.stock` de un producto con control de stock pasa
//! por [`change_stock`], que actualiza la existencia y registra el movimiento
//! en la misma transacción del llamador.

use sqlx::SqliteConnection;

use crate::{error::ApiResult, util::now_iso};

pub const MOVEMENT_TYPES: [&str; 5] = [
    "ENTRADA",
    "AJUSTE",
    "VENTA",
    "CANCELACION",
    "COMPRA_CREDITO",
];

/// Movimiento por registrar.
#[derive(Debug, Clone, Default)]
pub struct StockChange<'a> {
    pub product_id: i64,
    pub kind: &'a str,
    /// Con signo.
    pub units: i64,
    pub unit_cost_c: Option<i64>,
    pub reason: Option<&'a str>,
    pub sale_id: Option<i64>,
    pub user_id: Option<i64>,
}

/// Suma `units` al stock (si el producto controla stock) y registra el
/// movimiento. Devuelve `(id del movimiento, stock resultante)` o `None` si
/// el producto no controla stock.
pub async fn change_stock(
    conn: &mut SqliteConnection,
    change: &StockChange<'_>,
) -> ApiResult<Option<(i64, i64)>> {
    let stock: Option<i64> = sqlx::query_scalar(
        "UPDATE productos SET stock = COALESCE(stock, 0) + ?
         WHERE id = ? AND controlar_stock = 1
         RETURNING stock",
    )
    .bind(change.units)
    .bind(change.product_id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(stock) = stock else {
        return Ok(None);
    };
    let id = record(conn, change, stock).await?;
    Ok(Some((id, stock)))
}

/// Solo inserta el movimiento (el stock ya se actualizó).
pub async fn record(
    conn: &mut SqliteConnection,
    change: &StockChange<'_>,
    stock_after: i64,
) -> ApiResult<i64> {
    Ok(sqlx::query(
        "INSERT INTO inventario_movimientos (producto_id, tipo, unidades, stock_resultante,
             costo_unitario_c, motivo, venta_id, usuario_id, creado_en)
         VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT id FROM usuarios WHERE id = ?), ?)",
    )
    .bind(change.product_id)
    .bind(change.kind)
    .bind(change.units)
    .bind(stock_after)
    .bind(change.unit_cost_c)
    .bind(change.reason)
    .bind(change.sale_id)
    .bind(change.user_id)
    .bind(now_iso())
    .execute(&mut *conn)
    .await?
    .last_insert_rowid())
}
