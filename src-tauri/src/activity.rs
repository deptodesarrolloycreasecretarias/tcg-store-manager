//! Registro de actividad: quién hizo qué y cuándo.

use serde_json::Value;
use sqlx::SqlitePool;

use crate::util::now_iso;

pub const SETUP: &str = "SETUP";
pub const LOGIN: &str = "LOGIN";
pub const LOGIN_FAILED: &str = "LOGIN_FAILED";
pub const LOGOUT: &str = "LOGOUT";
pub const USER_CREATED: &str = "USER_CREATED";
pub const USER_UPDATED: &str = "USER_UPDATED";
pub const SETTINGS_UPDATED: &str = "SETTINGS_UPDATED";
pub const BACKUP_CREATED: &str = "BACKUP_CREATED";
pub const BACKUP_RESTORED: &str = "BACKUP_RESTORED";
pub const BACKUP_DELETED: &str = "BACKUP_DELETED";
pub const CUSTOMER_CREATED: &str = "CUSTOMER_CREATED";
pub const CUSTOMER_UPDATED: &str = "CUSTOMER_UPDATED";
pub const CUSTOMER_DEACTIVATED: &str = "CUSTOMER_DEACTIVATED";
pub const CUSTOMER_REACTIVATED: &str = "CUSTOMER_REACTIVATED";
pub const OPERATION_CREATED: &str = "OPERATION_CREATED";
pub const OPERATION_REVERSED: &str = "OPERATION_REVERSED";
pub const PRODUCT_CREATED: &str = "PRODUCT_CREATED";
pub const PRODUCT_UPDATED: &str = "PRODUCT_UPDATED";
pub const TOURNAMENT_CREATED: &str = "TOURNAMENT_CREATED";
pub const TOURNAMENT_UPDATED: &str = "TOURNAMENT_UPDATED";
pub const TOURNAMENT_STARTED: &str = "TOURNAMENT_STARTED";
pub const ROUND_PAIRED: &str = "ROUND_PAIRED";
pub const ROUND_UNDONE: &str = "ROUND_UNDONE";
pub const RESULT_CORRECTED: &str = "RESULT_CORRECTED";
pub const PLAYER_REGISTERED: &str = "PLAYER_REGISTERED";
pub const PLAYER_UNREGISTERED: &str = "PLAYER_UNREGISTERED";
pub const PLAYER_DROPPED: &str = "PLAYER_DROPPED";
pub const PENALTY_ADDED: &str = "PENALTY_ADDED";
pub const TOP_CUT_STARTED: &str = "TOP_CUT_STARTED";
pub const TOURNAMENT_FINISHED: &str = "TOURNAMENT_FINISHED";
pub const TOURNAMENT_REOPENED: &str = "TOURNAMENT_REOPENED";
pub const TOURNAMENT_CANCELLED: &str = "TOURNAMENT_CANCELLED";
pub const TEMPLATE_SAVED: &str = "TEMPLATE_SAVED";
pub const POINTS_TABLE_SAVED: &str = "POINTS_TABLE_SAVED";
pub const POINTS_TABLE_DELETED: &str = "POINTS_TABLE_DELETED";
pub const RANKING_ADJUSTED: &str = "RANKING_ADJUSTED";
pub const RANKING_ADJUSTMENT_DELETED: &str = "RANKING_ADJUSTMENT_DELETED";
pub const RANKING_RECALCULATED: &str = "RANKING_RECALCULATED";
pub const RED_ENCENDIDA: &str = "RED_ENCENDIDA";
pub const RED_APAGADA: &str = "RED_APAGADA";
pub const SESION_CERRADA: &str = "SESION_CERRADA";
pub const RESULT_SELF_REPORTED: &str = "RESULT_SELF_REPORTED";
pub const PLAYER_REPORT_ACCEPTED: &str = "PLAYER_REPORT_ACCEPTED";
pub const PLAYER_REPORT_REJECTED: &str = "PLAYER_REPORT_REJECTED";
// Fase 8: punto de venta, inventario y caja.
pub const SALE_CREATED: &str = "SALE_CREATED";
pub const SALE_CANCELLED: &str = "SALE_CANCELLED";
pub const INVENTORY_ENTRY: &str = "INVENTORY_ENTRY";
pub const INVENTORY_ADJUSTED: &str = "INVENTORY_ADJUSTED";
pub const CASH_OPENED: &str = "CASH_OPENED";
pub const CASH_MOVEMENT: &str = "CASH_MOVEMENT";
pub const CASH_CLOSED: &str = "CASH_CLOSED";

/// Registra una acción. Un fallo al registrar no debe romper la operación
/// principal, así que solo se anota en el log.
///
/// Si `user_id` no existe (p. ej. tras restaurar un respaldo antiguo) se guarda
/// como NULL para no violar la llave foránea.
pub async fn log(
    pool: &SqlitePool,
    user_id: Option<i64>,
    action: &str,
    detail: Option<Value>,
    device: Option<&str>,
) {
    let detail = detail.map(|d| d.to_string());
    let result = sqlx::query(
        "INSERT INTO actividad (usuario_id, accion, detalle, dispositivo, creado_en)
         VALUES ((SELECT id FROM usuarios WHERE id = ?), ?, ?, ?, ?)",
    )
    .bind(user_id)
    .bind(action)
    .bind(detail)
    .bind(device)
    .bind(now_iso())
    .execute(pool)
    .await;
    if let Err(err) = result {
        tracing::warn!("no se pudo registrar la actividad {action}: {err}");
    }
}
