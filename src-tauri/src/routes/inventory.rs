//! Fase 8: entradas de mercancía, ajustes, kárdex y resumen del inventario.

use axum::{
    Json,
    extract::{Query, State},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, QueryBuilder, Sqlite, SqliteConnection};

use crate::{
    activity,
    auth::{AuthUser, RequireAdmin},
    error::{ApiError, ApiJson, ApiResult},
    inventory::{self, StockChange},
    money::Credits,
    routes::{
        customers::Page,
        products::{self, LOW_STOCK_SQL, MAX_STOCK, PRODUCT_SELECT, Product, ProductRow},
    },
    state::AppState,
    text, util,
};

const MAX_ENTRY_LINES: usize = 200;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryMovement {
    id: i64,
    product_id: i64,
    product_name: String,
    #[serde(rename = "type")]
    kind: String,
    units: i64,
    stock_after: i64,
    /// Solo ADMIN.
    unit_cost: Option<Credits>,
    reason: Option<String>,
    sale_id: Option<i64>,
    user_name: Option<String>,
    created_at: String,
}

#[derive(FromRow)]
struct MovementRow {
    id: i64,
    product_id: i64,
    product_name: String,
    kind: String,
    units: i64,
    stock_after: i64,
    unit_cost_c: Option<i64>,
    reason: Option<String>,
    sale_id: Option<i64>,
    user_name: Option<String>,
    created_at: String,
}

impl MovementRow {
    fn into_api(self, is_admin: bool) -> InventoryMovement {
        InventoryMovement {
            id: self.id,
            product_id: self.product_id,
            product_name: self.product_name,
            kind: self.kind,
            units: self.units,
            stock_after: self.stock_after,
            unit_cost: if is_admin {
                self.unit_cost_c.map(Credits)
            } else {
                None
            },
            reason: self.reason,
            sale_id: self.sale_id,
            user_name: self.user_name,
            created_at: self.created_at,
        }
    }
}

const MOVEMENT_SELECT: &str = "SELECT m.id, m.producto_id AS product_id, p.nombre AS product_name,
        m.tipo AS kind, m.unidades AS units, m.stock_resultante AS stock_after,
        m.costo_unitario_c AS unit_cost_c, m.motivo AS reason, m.venta_id AS sale_id,
        u.nombre AS user_name, m.creado_en AS created_at
    FROM inventario_movimientos m
    JOIN productos p ON p.id = m.producto_id
    LEFT JOIN usuarios u ON u.id = m.usuario_id";

async fn load_movement(
    conn: &mut SqliteConnection,
    id: i64,
    is_admin: bool,
) -> ApiResult<InventoryMovement> {
    let sql = format!("{MOVEMENT_SELECT} WHERE m.id = ?");
    let row: MovementRow = sqlx::query_as(&sql).bind(id).fetch_one(&mut *conn).await?;
    Ok(row.into_api(is_admin))
}

/// Producto con control de stock (404 si no existe, 422 si no controla stock).
async fn tracked_product(
    conn: &mut SqliteConnection,
    id: i64,
    label: &str,
) -> ApiResult<ProductRow> {
    let row = products::find_row(conn, id).await.map_err(|e| {
        if e.code == "NOT_FOUND" {
            ApiError::validation(format!("{label}: el producto {id} no existe"))
        } else {
            e
        }
    })?;
    if !row.track_stock {
        return Err(ApiError::validation(format!(
            "{label}: «{}» no controla existencias",
            row.name
        )));
    }
    Ok(row)
}

// ---------------------------------------------------------------------------
// Entradas
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryLine {
    product_id: i64,
    units: i64,
    unit_cost: Option<f64>,
}

#[derive(Deserialize)]
pub struct EntryBody {
    note: Option<String>,
    lines: Vec<EntryLine>,
}

#[derive(Serialize)]
pub struct EntryResponse {
    movements: Vec<InventoryMovement>,
}

pub async fn entries(
    State(state): State<AppState>,
    user: AuthUser,
    ApiJson(body): ApiJson<EntryBody>,
) -> ApiResult<(StatusCode, Json<EntryResponse>)> {
    let note = text::optional(body.note.as_deref(), "La nota", 200)?;
    if body.lines.is_empty() || body.lines.len() > MAX_ENTRY_LINES {
        return Err(ApiError::validation(format!(
            "La entrada debe tener entre 1 y {MAX_ENTRY_LINES} líneas"
        )));
    }
    let is_admin = user.is_admin();
    let mut prepared = Vec::with_capacity(body.lines.len());
    for (i, l) in body.lines.iter().enumerate() {
        let n = i + 1;
        if !(1..=MAX_STOCK).contains(&l.units) {
            return Err(ApiError::validation(format!(
                "Línea {n}: las unidades deben ser un entero entre 1 y {MAX_STOCK}"
            )));
        }
        // El STAFF no captura costos: se ignoran.
        let cost = if is_admin {
            l.unit_cost
                .map(|c| products::validate_cost(c, &format!("Línea {n}: el costo")))
                .transpose()?
        } else {
            None
        };
        prepared.push((l.product_id, l.units, cost));
    }

    let pool = state.db.pool().await;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let mut ids = Vec::with_capacity(prepared.len());
    let mut detail = Vec::with_capacity(prepared.len());
    for (i, (pid, units, cost)) in prepared.into_iter().enumerate() {
        let product = tracked_product(&mut tx, pid, &format!("Línea {}", i + 1)).await?;
        if product.stock.unwrap_or(0) + units > MAX_STOCK {
            return Err(ApiError::validation(format!(
                "Línea {}: la existencia quedaría fuera de rango",
                i + 1
            )));
        }
        let (mid, _) = inventory::change_stock(
            &mut tx,
            &StockChange {
                product_id: pid,
                kind: "ENTRADA",
                units,
                unit_cost_c: cost,
                reason: note.as_deref(),
                user_id: Some(user.id),
                ..Default::default()
            },
        )
        .await?
        .ok_or_else(|| ApiError::internal("producto sin control de stock"))?;
        if let Some(c) = cost {
            sqlx::query("UPDATE productos SET costo_c = ?, actualizado_en = ? WHERE id = ?")
                .bind(c)
                .bind(util::now_iso())
                .bind(pid)
                .execute(&mut *tx)
                .await?;
        }
        ids.push(mid);
        detail.push(json!({ "productId": pid, "name": product.name, "units": units }));
    }
    let mut movements = Vec::with_capacity(ids.len());
    for id in ids {
        movements.push(load_movement(&mut tx, id, is_admin).await?);
    }
    tx.commit().await?;

    activity::log(
        &pool,
        Some(user.id),
        activity::INVENTORY_ENTRY,
        Some(json!({ "lines": detail, "note": note })),
        user.device.as_deref(),
    )
    .await;
    Ok((StatusCode::CREATED, Json(EntryResponse { movements })))
}

// ---------------------------------------------------------------------------
// Ajustes (ADMIN)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdjustmentBody {
    product_id: i64,
    new_stock: Option<i64>,
    delta: Option<i64>,
    reason: String,
}

pub async fn adjustments(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
    ApiJson(body): ApiJson<AdjustmentBody>,
) -> ApiResult<(StatusCode, Json<InventoryMovement>)> {
    let reason = text::required(&body.reason, "El motivo", 3, 200)?;
    let pool = state.db.pool().await;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let product = products::find_row(&mut tx, body.product_id).await?;
    if !product.track_stock {
        return Err(ApiError::validation(format!(
            "«{}» no controla existencias",
            product.name
        )));
    }
    let before = product.stock.unwrap_or(0);
    let delta = match (body.new_stock, body.delta) {
        (Some(s), None) => {
            if !(-MAX_STOCK..=MAX_STOCK).contains(&s) {
                return Err(ApiError::validation("La existencia está fuera de rango"));
            }
            s - before
        }
        (None, Some(d)) => d,
        _ => {
            return Err(ApiError::validation(
                "Envía newStock o delta (uno de los dos)",
            ));
        }
    };
    if delta == 0 {
        return Err(ApiError::validation(format!(
            "La existencia ya es {before}: el ajuste no cambia nada"
        )));
    }
    if (before + delta).abs() > MAX_STOCK || delta.abs() > MAX_STOCK {
        return Err(ApiError::validation("La existencia está fuera de rango"));
    }
    let (mid, stock) = inventory::change_stock(
        &mut tx,
        &StockChange {
            product_id: product.id,
            kind: "AJUSTE",
            units: delta,
            reason: Some(&reason),
            user_id: Some(admin.id),
            ..Default::default()
        },
    )
    .await?
    .ok_or_else(|| ApiError::internal("producto sin control de stock"))?;
    let movement = load_movement(&mut tx, mid, true).await?;
    tx.commit().await?;

    activity::log(
        &pool,
        Some(admin.id),
        activity::INVENTORY_ADJUSTED,
        Some(json!({
            "productId": product.id, "name": product.name, "delta": delta,
            "stock": stock, "reason": reason,
        })),
        admin.device.as_deref(),
    )
    .await;
    Ok((StatusCode::CREATED, Json(movement)))
}

// ---------------------------------------------------------------------------
// Kárdex y resumen
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MovementsQuery {
    product_id: Option<i64>,
    #[serde(rename = "type")]
    kind: Option<String>,
    from: Option<String>,
    to: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn movements(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<MovementsQuery>,
) -> ApiResult<Json<Page<InventoryMovement>>> {
    let (start, end) = util::optional_bounds(query.from.as_deref(), query.to.as_deref())?;
    let kind = match query
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|k| !k.is_empty())
    {
        None => None,
        Some(k) if inventory::MOVEMENT_TYPES.contains(&k) => Some(k.to_string()),
        Some(_) => return Err(ApiError::validation("Tipo de movimiento desconocido")),
    };
    let push_where = |qb: &mut QueryBuilder<'_, Sqlite>| {
        qb.push(" WHERE 1 = 1");
        if let Some(p) = query.product_id {
            qb.push(" AND m.producto_id = ").push_bind(p);
        }
        if let Some(k) = &kind {
            qb.push(" AND m.tipo = ").push_bind(k.clone());
        }
        if let Some(s) = &start {
            qb.push(" AND m.creado_en >= ").push_bind(s.clone());
        }
        if let Some(e) = &end {
            qb.push(" AND m.creado_en < ").push_bind(e.clone());
        }
    };
    let limit = query.limit.unwrap_or(50).clamp(1, 500);
    let offset = query.offset.unwrap_or(0).max(0);
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let mut count = QueryBuilder::<Sqlite>::new("SELECT COUNT(*) FROM inventario_movimientos m");
    push_where(&mut count);
    let total: i64 = count.build_query_scalar().fetch_one(&mut *conn).await?;
    let mut qb = QueryBuilder::<Sqlite>::new(MOVEMENT_SELECT);
    push_where(&mut qb);
    qb.push(" ORDER BY m.id DESC LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);
    let rows: Vec<MovementRow> = qb.build_query_as().fetch_all(&mut *conn).await?;
    let is_admin = user.is_admin();
    Ok(Json(Page {
        items: rows.into_iter().map(|r| r.into_api(is_admin)).collect(),
        total,
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InventorySummary {
    products: i64,
    units: i64,
    cost_value: Credits,
    sale_value: Credits,
    low_stock: Vec<Product>,
}

pub async fn summary(
    State(state): State<AppState>,
    _admin: RequireAdmin,
) -> ApiResult<Json<InventorySummary>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    // Las existencias negativas no suman valor.
    let (products, units, cost_value, sale_value): (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT COUNT(*),
                COALESCE(SUM(MAX(COALESCE(stock, 0), 0)), 0),
                COALESCE(SUM(CASE WHEN costo_c IS NOT NULL
                             THEN MAX(COALESCE(stock, 0), 0) * costo_c ELSE 0 END), 0),
                COALESCE(SUM(MAX(COALESCE(stock, 0), 0) * precio_c), 0)
         FROM productos WHERE activo = 1 AND controlar_stock = 1",
    )
    .fetch_one(&mut *conn)
    .await?;
    let sql = format!(
        "{PRODUCT_SELECT} WHERE p.activo = 1 AND {LOW_STOCK_SQL}
         ORDER BY COALESCE(p.stock, 0) - p.stock_minimo, p.nombre COLLATE NOCASE, p.id"
    );
    let rows: Vec<ProductRow> = sqlx::query_as(&sql).fetch_all(&mut *conn).await?;
    Ok(Json(InventorySummary {
        products,
        units,
        cost_value: Credits(cost_value),
        sale_value: Credits(sale_value),
        low_stock: products::hydrate(&mut conn, rows, true).await?,
    }))
}
