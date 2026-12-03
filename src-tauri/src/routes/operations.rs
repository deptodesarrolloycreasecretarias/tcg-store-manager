//! Operaciones de crédito: recargas, cobros, ajustes, premios y reversos.
//!
//! Cada operación se escribe en una transacción `BEGIN IMMEDIATE`: el candado de
//! escritura se toma al empezar, así que la lectura del saldo y la inserción no
//! pueden intercalarse con otro cobro simultáneo.

use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, SqliteConnection};

use crate::{
    activity,
    auth::{AuthUser, RequireAdmin},
    cash,
    error::{ApiError, ApiJson, ApiResult},
    ledger::{self, NewLine, NewOperation, Operation, OperationFilter},
    money::{Credits, MAX_CREDITS_C, parse_credits},
    routes::customers::{Page, validate_type_filter},
    settings,
    state::AppState,
    text,
    util::{self, DateRange},
};

const MAX_LINES: usize = 50;
const MAX_UNITS: i64 = 10_000;

/// Respuesta de `POST /api/operations` y del reverso: la operación más los
/// avisos de stock.
#[derive(Serialize)]
pub struct OperationResponse {
    #[serde(flatten)]
    operation: Operation,
    warnings: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineInput {
    product_id: Option<i64>,
    description: Option<String>,
    units: Option<i64>,
    unit_price: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBody {
    client_request_id: String,
    customer_id: i64,
    #[serde(rename = "type")]
    kind: String,
    note: Option<String>,
    lines: Vec<LineInput>,
    /// Fase 8: solo RECARGA. Por defecto `true` (entra a la caja).
    paid_cash: Option<bool>,
}

#[derive(FromRow)]
struct ProductInfo {
    nombre: String,
    precio_c: i64,
    activo: bool,
}

async fn load_operation(conn: &mut SqliteConnection, id: i64) -> ApiResult<Operation> {
    ledger::find_operation(conn, id)
        .await?
        .ok_or_else(|| ApiError::not_found("No se encontró la operación"))
}

/// Revisa el tipo y el permiso. Devuelve el tipo normalizado.
fn check_kind(kind: &str, user: &AuthUser) -> ApiResult<&'static str> {
    match kind {
        "RECARGA" => Ok("RECARGA"),
        "COMPRA" => Ok("COMPRA"),
        "AJUSTE" | "PREMIO" => {
            if !user.is_admin() {
                return Err(ApiError::forbidden(
                    "Solo un administrador puede registrar ajustes y premios",
                ));
            }
            Ok(if kind == "AJUSTE" { "AJUSTE" } else { "PREMIO" })
        }
        "INSCRIPCION" => Err(ApiError::validation(
            "Las inscripciones se registran desde el módulo de torneos",
        )),
        "REVERSO" => Err(ApiError::validation(
            "Para revertir una operación usa la opción Revertir",
        )),
        _ => Err(ApiError::validation(
            "El tipo debe ser RECARGA, COMPRA, AJUSTE o PREMIO",
        )),
    }
}

pub async fn create(
    State(state): State<AppState>,
    user: AuthUser,
    ApiJson(body): ApiJson<CreateBody>,
) -> ApiResult<(StatusCode, Json<OperationResponse>)> {
    let kind = check_kind(body.kind.trim(), &user)?;
    let request_id = text::required(&body.client_request_id, "clientRequestId", 1, 100)?;
    let note = text::optional(body.note.as_deref(), "La nota", 200)?;
    if kind == "AJUSTE" && note.as_ref().is_none_or(|n| n.chars().count() < 3) {
        return Err(ApiError::validation(
            "Los ajustes requieren una nota de al menos 3 caracteres",
        ));
    }
    if body.lines.is_empty() || body.lines.len() > MAX_LINES {
        return Err(ApiError::validation(format!(
            "La operación debe tener entre 1 y {MAX_LINES} líneas"
        )));
    }
    // Validación de las líneas que no requiere la BD.
    let mut prepared = Vec::with_capacity(body.lines.len());
    for (i, line) in body.lines.iter().enumerate() {
        let n = i + 1;
        let units = line.units.unwrap_or(1);
        if !(1..=MAX_UNITS).contains(&units) {
            return Err(ApiError::validation(format!(
                "Línea {n}: las unidades deben ser un entero entre 1 y {MAX_UNITS}"
            )));
        }
        let price = line
            .unit_price
            .map(|p| parse_credits(p, &format!("Línea {n}: el precio unitario")))
            .transpose()?;
        if let Some(p) = price
            && (p == 0 || (p < 0 && kind != "AJUSTE"))
        {
            return Err(ApiError::validation(format!(
                "Línea {n}: el precio unitario debe ser mayor a 0"
            )));
        }
        if line.product_id.is_some() && kind == "RECARGA" {
            return Err(ApiError::validation(
                "Una recarga no puede incluir productos",
            ));
        }
        let description = text::optional(
            line.description.as_deref(),
            &format!("Línea {n}: la descripción"),
            120,
        )?;
        if line.product_id.is_none() {
            if description.is_none() {
                return Err(ApiError::validation(format!(
                    "Línea {n}: falta la descripción"
                )));
            }
            if price.is_none() {
                return Err(ApiError::validation(format!(
                    "Línea {n}: falta el precio unitario"
                )));
            }
        }
        prepared.push((line.product_id, description, units, price));
    }

    let pool = state.db.pool().await;
    let allow_negative = settings::load(&pool).await?.allow_negative_balance;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;

    // Idempotencia: el mismo clientRequestId devuelve la operación existente.
    let existing: Option<(i64, i64, String)> =
        sqlx::query_as("SELECT id, cliente_id, tipo FROM operaciones WHERE client_request_id = ?")
            .bind(&request_id)
            .fetch_optional(&mut *tx)
            .await?;
    if let Some((id, customer_id, existing_kind)) = existing {
        if customer_id != body.customer_id || existing_kind != kind {
            return Err(ApiError::conflict(
                "Ese clientRequestId ya se usó para otra operación",
            ));
        }
        let operation = load_operation(&mut tx, id).await?;
        tx.commit().await?;
        return Ok((
            StatusCode::OK,
            Json(OperationResponse {
                operation,
                warnings: Vec::new(),
            }),
        ));
    }

    let customer_name = ledger::active_customer_name(&mut tx, body.customer_id).await?;

    // Resolución de productos y cálculo de importes con signo.
    let sign: i64 = match kind {
        "COMPRA" => -1,
        _ => 1, // RECARGA, PREMIO; en AJUSTE el signo viene del precio
    };
    let mut lines = Vec::with_capacity(prepared.len());
    let mut total_c: i64 = 0;
    for (i, (product_id, description, units, price)) in prepared.into_iter().enumerate() {
        let n = i + 1;
        let (description, price_c) = match product_id {
            Some(pid) => {
                let product: Option<ProductInfo> =
                    sqlx::query_as("SELECT nombre, precio_c, activo FROM productos WHERE id = ?")
                        .bind(pid)
                        .fetch_optional(&mut *tx)
                        .await?;
                let product = product.filter(|p| p.activo).ok_or_else(|| {
                    ApiError::validation(format!(
                        "Línea {n}: el producto no existe o está desactivado"
                    ))
                })?;
                (
                    description.unwrap_or(product.nombre),
                    price.unwrap_or(product.precio_c),
                )
            }
            None => (description.unwrap_or_default(), price.unwrap_or_default()),
        };
        let unit_price_c = price_c.abs();
        let line_sign = if kind == "AJUSTE" {
            price_c.signum()
        } else {
            sign
        };
        let amount_c = unit_price_c
            .checked_mul(units)
            .and_then(|a| a.checked_mul(line_sign))
            .filter(|a| a.abs() <= MAX_CREDITS_C)
            .ok_or_else(|| {
                ApiError::validation(format!("Línea {n}: el importe es demasiado grande"))
            })?;
        total_c = total_c
            .checked_add(amount_c)
            .filter(|t| t.abs() <= MAX_CREDITS_C)
            .ok_or_else(|| ApiError::validation("El total de la operación es demasiado grande"))?;
        lines.push(NewLine {
            description,
            product_id,
            units,
            unit_price_c,
            amount_c,
        });
    }

    let created = ledger::create_operation(
        &mut tx,
        &NewOperation {
            customer_id: body.customer_id,
            kind,
            note: note.as_deref(),
            client_request_id: Some(&request_id),
            tournament_id: None,
            user_id: Some(user.id),
            device: user.device.as_deref(),
            lines,
            allow_negative,
        },
    )
    .await?;
    let (op_id, warnings) = (created.id, created.warnings);

    // Fase 8: la recarga cobrada en efectivo entra a la caja.
    if kind == "RECARGA" && body.paid_cash.unwrap_or(true) {
        sqlx::query("UPDATE operaciones SET pago_efectivo = 1 WHERE id = ?")
            .bind(op_id)
            .execute(&mut *tx)
            .await?;
        cash::record(
            &mut tx,
            "RECARGA",
            total_c,
            &format!("Recarga: {customer_name}"),
            cash::CashRefs {
                operation_id: Some(op_id),
                ..Default::default()
            },
            Some(user.id),
        )
        .await?;
    }

    let operation = load_operation(&mut tx, op_id).await?;
    tx.commit().await?;

    activity::log(
        &pool,
        Some(user.id),
        activity::OPERATION_CREATED,
        Some(json!({
            "id": op_id,
            "type": kind,
            "customerId": body.customer_id,
            "customerName": customer_name,
            "total": Credits(total_c),
        })),
        user.device.as_deref(),
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(OperationResponse {
            operation,
            warnings,
        }),
    ))
}

// ---------------------------------------------------------------------------
// Consulta
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListQuery {
    from: Option<String>,
    to: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    customer_id: Option<i64>,
    user_id: Option<i64>,
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn list(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<ListQuery>,
) -> ApiResult<Json<Page<Operation>>> {
    let (start, end) = if user.is_admin() {
        util::optional_bounds(query.from.as_deref(), query.to.as_deref())?
    } else {
        // El STAFF solo ve las operaciones del día actual (hora local).
        let today = DateRange::today();
        (Some(today.start_iso), Some(today.end_iso))
    };
    let filter = OperationFilter {
        start,
        end,
        kind: validate_type_filter(query.kind.as_deref())?,
        customer_id: query.customer_id,
        user_id: query.user_id,
    };
    let limit = query.limit.unwrap_or(50).clamp(1, 500);
    let offset = query.offset.unwrap_or(0).max(0);
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let (items, total) = ledger::list_operations(&mut conn, &filter, limit, offset).await?;
    Ok(Json(Page { items, total }))
}

pub async fn get(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<Json<Operation>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    Ok(Json(load_operation(&mut conn, id).await?))
}

// ---------------------------------------------------------------------------
// Reverso
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ReverseBody {
    reason: String,
}

pub async fn reverse(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
    Path(id): Path<i64>,
    ApiJson(body): ApiJson<ReverseBody>,
) -> ApiResult<(StatusCode, Json<OperationResponse>)> {
    let reason = text::required(&body.reason, "El motivo", 3, 200)?;
    let pool = state.db.pool().await;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;

    // Fase 8: el cobro en créditos de una venta se revierte cancelando la venta.
    let sale: Option<i64> =
        sqlx::query_scalar("SELECT id FROM ventas WHERE operacion_credito_id = ?")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    if let Some(sale_id) = sale {
        return Err(ApiError::conflict(format!(
            "Esta operación es el cobro de la venta {}; cancela la venta",
            crate::routes::sales::folio(sale_id)
        )));
    }

    let reversed = ledger::reverse_operation(
        &mut tx,
        id,
        &reason,
        Some(admin.id),
        admin.device.as_deref(),
    )
    .await?;
    let (reverse_id, kind, customer_id, total_c) = (
        reversed.id,
        reversed.original_kind,
        reversed.customer_id,
        -reversed.total_c,
    );

    let operation = load_operation(&mut tx, reverse_id).await?;
    tx.commit().await?;

    activity::log(
        &pool,
        Some(admin.id),
        activity::OPERATION_REVERSED,
        Some(json!({
            "id": reverse_id,
            "reversesId": id,
            "type": kind,
            "customerId": customer_id,
            "customerName": operation.customer_name,
            "total": Credits(-total_c),
            "reason": reason,
        })),
        admin.device.as_deref(),
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(OperationResponse {
            operation,
            warnings: Vec::new(),
        }),
    ))
}
