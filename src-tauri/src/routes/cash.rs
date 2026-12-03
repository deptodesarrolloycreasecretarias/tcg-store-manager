//! Fase 8: caja por turno (docs/FASE8.md, sección D).

use std::collections::HashMap;

use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, QueryBuilder, Sqlite, SqliteConnection};

use crate::{
    activity,
    auth::AuthUser,
    cash::{self, CashRefs},
    error::{ApiError, ApiJson, ApiResult},
    money::{Credits, parse_credits},
    routes::customers::Page,
    state::AppState,
    text,
    util::{self, DateRange, now_iso},
};

// ---------------------------------------------------------------------------
// Modelo
// ---------------------------------------------------------------------------

/// Totales del turno por tipo, con signo (las salidas son negativas):
/// `expected = openingFloat + suma de todos`.
#[derive(Serialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct ShiftTotals {
    sales: Credits,
    cancellations: Credits,
    registrations: Credits,
    registration_refunds: Credits,
    recharges: Credits,
    income: Credits,
    withdrawals: Credits,
    expenses: Credits,
}

impl ShiftTotals {
    fn add(&mut self, kind: &str, amount_c: i64) {
        let slot = match kind {
            "VENTA" => &mut self.sales,
            "CANCELACION_VENTA" => &mut self.cancellations,
            "INSCRIPCION" => &mut self.registrations,
            "DEVOLUCION_INSCRIPCION" => &mut self.registration_refunds,
            "RECARGA" => &mut self.recharges,
            "INGRESO" => &mut self.income,
            "RETIRO" => &mut self.withdrawals,
            "GASTO" => &mut self.expenses,
            _ => return,
        };
        slot.0 += amount_c;
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CashMovement {
    id: i64,
    shift_id: Option<i64>,
    #[serde(rename = "type")]
    kind: String,
    amount: Credits,
    description: String,
    sale_id: Option<i64>,
    registration_id: Option<i64>,
    operation_id: Option<i64>,
    user_name: Option<String>,
    created_at: String,
}

#[derive(FromRow)]
struct MovementRow {
    id: i64,
    shift_id: Option<i64>,
    kind: String,
    amount_c: i64,
    description: String,
    sale_id: Option<i64>,
    registration_id: Option<i64>,
    operation_id: Option<i64>,
    user_name: Option<String>,
    created_at: String,
}

impl From<MovementRow> for CashMovement {
    fn from(r: MovementRow) -> Self {
        Self {
            id: r.id,
            shift_id: r.shift_id,
            kind: r.kind,
            amount: Credits(r.amount_c),
            description: r.description,
            sale_id: r.sale_id,
            registration_id: r.registration_id,
            operation_id: r.operation_id,
            user_name: r.user_name,
            created_at: r.created_at,
        }
    }
}

const MOVEMENT_SELECT: &str = "SELECT m.id, m.turno_id AS shift_id, m.tipo AS kind,
        m.monto_c AS amount_c, m.descripcion AS description, m.venta_id AS sale_id,
        m.inscripcion_id AS registration_id, m.operacion_id AS operation_id,
        u.nombre AS user_name, m.creado_en AS created_at
    FROM caja_movimientos m
    LEFT JOIN usuarios u ON u.id = m.usuario_id";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CashShift {
    id: i64,
    opened_at: String,
    opened_by: Option<String>,
    opening_float: Credits,
    closed_at: Option<String>,
    closed_by: Option<String>,
    counted: Option<Credits>,
    note: Option<String>,
    totals: ShiftTotals,
    expected: Credits,
    difference: Option<Credits>,
    sales_count: i64,
    credit_sales: Credits,
    #[serde(skip_serializing_if = "Option::is_none")]
    movements: Option<Vec<CashMovement>>,
}

#[derive(FromRow)]
struct ShiftRow {
    id: i64,
    opened_at: String,
    opened_by: Option<String>,
    float_c: i64,
    closed_at: Option<String>,
    closed_by: Option<String>,
    expected_c: Option<i64>,
    counted_c: Option<i64>,
    note: Option<String>,
}

const SHIFT_SELECT: &str = "SELECT t.id, t.abierta_en AS opened_at, ua.nombre AS opened_by,
        t.fondo_c AS float_c, t.cerrada_en AS closed_at, uc.nombre AS closed_by,
        t.esperado_c AS expected_c, t.contado_c AS counted_c, t.nota_cierre AS note
    FROM caja_turnos t
    LEFT JOIN usuarios ua ON ua.id = t.abierta_por
    LEFT JOIN usuarios uc ON uc.id = t.cerrada_por";

/// Arma los turnos con su resumen (dos consultas para toda la página).
async fn hydrate(
    conn: &mut SqliteConnection,
    rows: Vec<ShiftRow>,
    with_movements: bool,
) -> ApiResult<Vec<CashShift>> {
    let mut totals: HashMap<i64, (ShiftTotals, i64)> = HashMap::new();
    let mut sales: HashMap<i64, (i64, i64)> = HashMap::new();
    if !rows.is_empty() {
        let ids = |qb: &mut QueryBuilder<'_, Sqlite>| {
            let mut sep = qb.separated(", ");
            for r in &rows {
                sep.push_bind(r.id);
            }
        };
        let mut qb = QueryBuilder::<Sqlite>::new(
            "SELECT turno_id, tipo, SUM(monto_c) FROM caja_movimientos WHERE turno_id IN (",
        );
        ids(&mut qb);
        qb.push(") GROUP BY turno_id, tipo");
        let sums: Vec<(i64, String, i64)> = qb.build_query_as().fetch_all(&mut *conn).await?;
        for (shift, kind, sum) in sums {
            let entry = totals.entry(shift).or_default();
            entry.0.add(&kind, sum);
            entry.1 += sum;
        }
        let mut qb = QueryBuilder::<Sqlite>::new(
            "SELECT turno_id, COUNT(*), COALESCE(SUM(pago_credito_c), 0) FROM ventas
             WHERE estado = 'COMPLETED' AND turno_id IN (",
        );
        ids(&mut qb);
        qb.push(") GROUP BY turno_id");
        let rows_sales: Vec<(i64, i64, i64)> = qb.build_query_as().fetch_all(&mut *conn).await?;
        for (shift, count, credits) in rows_sales {
            sales.insert(shift, (count, credits));
        }
    }
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let (t, sum) = totals.get(&r.id).copied().unwrap_or_default();
        let (count, credits) = sales.get(&r.id).copied().unwrap_or_default();
        // Cerrado: el esperado quedó fijo al cerrar.
        let expected = r.expected_c.unwrap_or(r.float_c + sum);
        let movements = if with_movements {
            let sql = format!("{MOVEMENT_SELECT} WHERE m.turno_id = ? ORDER BY m.id");
            let list: Vec<MovementRow> = sqlx::query_as(&sql)
                .bind(r.id)
                .fetch_all(&mut *conn)
                .await?;
            Some(list.into_iter().map(Into::into).collect())
        } else {
            None
        };
        out.push(CashShift {
            id: r.id,
            opened_at: r.opened_at,
            opened_by: r.opened_by,
            opening_float: Credits(r.float_c),
            closed_at: r.closed_at,
            closed_by: r.closed_by,
            counted: r.counted_c.map(Credits),
            note: r.note,
            totals: t,
            expected: Credits(expected),
            difference: r.counted_c.map(|c| Credits(c - expected)),
            sales_count: count,
            credit_sales: Credits(credits),
            movements,
        });
    }
    Ok(out)
}

async fn load_shift(
    conn: &mut SqliteConnection,
    id: i64,
    with_movements: bool,
) -> ApiResult<CashShift> {
    let sql = format!("{SHIFT_SELECT} WHERE t.id = ?");
    let row: Option<ShiftRow> = sqlx::query_as(&sql)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    let row = row.ok_or_else(|| ApiError::not_found("No se encontró el corte de caja"))?;
    Ok(hydrate(conn, vec![row], with_movements)
        .await?
        .pop()
        .expect("un turno"))
}

fn no_open_shift() -> ApiError {
    ApiError::conflict("No hay una caja abierta")
}

fn amount(value: f64, label: &str, positive: bool) -> ApiResult<i64> {
    let c = parse_credits(value, label)?;
    if positive && c <= 0 {
        return Err(ApiError::validation(format!("{label} debe ser mayor a 0")));
    }
    if c < 0 {
        return Err(ApiError::validation(format!(
            "{label} no puede ser negativo"
        )));
    }
    Ok(c)
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct CurrentCash {
    shift: Option<CashShift>,
    unassigned: Credits,
}

/// Efectivo registrado hoy sin turno (con la caja cerrada).
async fn unassigned_today(conn: &mut SqliteConnection) -> ApiResult<i64> {
    let today = DateRange::today();
    Ok(sqlx::query_scalar(
        "SELECT COALESCE(SUM(monto_c), 0) FROM caja_movimientos
         WHERE turno_id IS NULL AND creado_en >= ? AND creado_en < ?",
    )
    .bind(&today.start_iso)
    .bind(&today.end_iso)
    .fetch_one(&mut *conn)
    .await?)
}

pub async fn current(
    State(state): State<AppState>,
    _user: AuthUser,
) -> ApiResult<Json<CurrentCash>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let shift = match cash::open_shift_id(&mut conn).await? {
        Some(id) => Some(load_shift(&mut conn, id, false).await?),
        None => None,
    };
    let unassigned = unassigned_today(&mut conn).await?;
    Ok(Json(CurrentCash {
        shift,
        unassigned: Credits(unassigned),
    }))
}

/// Estado de la caja para el dashboard: `(abierta, esperado)`.
pub async fn dashboard_cash(conn: &mut SqliteConnection) -> ApiResult<(bool, Option<i64>)> {
    match cash::open_shift_id(conn).await? {
        Some(id) => {
            let shift = load_shift(conn, id, false).await?;
            Ok((true, Some(shift.expected.0)))
        }
        None => Ok((false, None)),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenBody {
    opening_float: f64,
}

pub async fn open(
    State(state): State<AppState>,
    user: AuthUser,
    ApiJson(body): ApiJson<OpenBody>,
) -> ApiResult<(StatusCode, Json<CashShift>)> {
    let float_c = amount(body.opening_float, "El fondo de caja", false)?;
    let pool = state.db.pool().await;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    if cash::open_shift_id(&mut tx).await?.is_some() {
        return Err(ApiError::conflict("Ya hay una caja abierta"));
    }
    let id =
        sqlx::query("INSERT INTO caja_turnos (abierta_por, abierta_en, fondo_c) VALUES (?, ?, ?)")
            .bind(user.id)
            .bind(now_iso())
            .bind(float_c)
            .execute(&mut *tx)
            .await?
            .last_insert_rowid();
    let shift = load_shift(&mut tx, id, false).await?;
    tx.commit().await?;
    activity::log(
        &pool,
        Some(user.id),
        activity::CASH_OPENED,
        Some(json!({ "shiftId": id, "openingFloat": Credits(float_c) })),
        user.device.as_deref(),
    )
    .await;
    Ok((StatusCode::CREATED, Json(shift)))
}

#[derive(Deserialize)]
pub struct MovementBody {
    #[serde(rename = "type")]
    kind: String,
    amount: f64,
    description: String,
}

pub async fn add_movement(
    State(state): State<AppState>,
    user: AuthUser,
    ApiJson(body): ApiJson<MovementBody>,
) -> ApiResult<(StatusCode, Json<CashMovement>)> {
    let kind = match body.kind.trim() {
        "INGRESO" => "INGRESO",
        "RETIRO" => "RETIRO",
        "GASTO" => "GASTO",
        _ => {
            return Err(ApiError::validation(
                "El tipo debe ser INGRESO, RETIRO o GASTO",
            ));
        }
    };
    let amount_c = amount(body.amount, "El importe", true)?;
    let description = text::required(&body.description, "La descripción", 3, 120)?;
    let signed = if kind == "INGRESO" {
        amount_c
    } else {
        -amount_c
    };
    let pool = state.db.pool().await;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let shift = cash::open_shift_id(&mut tx)
        .await?
        .ok_or_else(no_open_shift)?;
    let id = cash::record(
        &mut tx,
        kind,
        signed,
        &description,
        CashRefs::default(),
        Some(user.id),
    )
    .await?;
    let sql = format!("{MOVEMENT_SELECT} WHERE m.id = ?");
    let row: MovementRow = sqlx::query_as(&sql).bind(id).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    activity::log(
        &pool,
        Some(user.id),
        activity::CASH_MOVEMENT,
        Some(json!({
            "shiftId": shift, "movementId": id, "type": kind,
            "amount": Credits(signed), "description": description,
        })),
        user.device.as_deref(),
    )
    .await;
    Ok((StatusCode::CREATED, Json(row.into())))
}

#[derive(Deserialize)]
pub struct CloseBody {
    counted: f64,
    note: Option<String>,
}

pub async fn close(
    State(state): State<AppState>,
    user: AuthUser,
    ApiJson(body): ApiJson<CloseBody>,
) -> ApiResult<Json<CashShift>> {
    let counted_c = amount(body.counted, "El efectivo contado", false)?;
    let note = text::optional(body.note.as_deref(), "La nota", 200)?;
    let pool = state.db.pool().await;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let id = cash::open_shift_id(&mut tx)
        .await?
        .ok_or_else(no_open_shift)?;
    let live = load_shift(&mut tx, id, false).await?;
    let expected_c = live.expected.0;
    sqlx::query(
        "UPDATE caja_turnos SET cerrada_por = ?, cerrada_en = ?, esperado_c = ?, contado_c = ?,
                nota_cierre = ?
         WHERE id = ?",
    )
    .bind(user.id)
    .bind(now_iso())
    .bind(expected_c)
    .bind(counted_c)
    .bind(&note)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    let shift = load_shift(&mut tx, id, false).await?;
    tx.commit().await?;
    activity::log(
        &pool,
        Some(user.id),
        activity::CASH_CLOSED,
        Some(json!({
            "shiftId": id, "expected": Credits(expected_c), "counted": Credits(counted_c),
            "difference": Credits(counted_c - expected_c),
        })),
        user.device.as_deref(),
    )
    .await;
    Ok(Json(shift))
}

#[derive(Deserialize)]
pub struct ShiftsQuery {
    from: Option<String>,
    to: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn shifts(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<ShiftsQuery>,
) -> ApiResult<Json<Page<CashShift>>> {
    let (start, end) = if user.is_admin() {
        util::optional_bounds(query.from.as_deref(), query.to.as_deref())?
    } else {
        let today = DateRange::today();
        (Some(today.start_iso), Some(today.end_iso))
    };
    let push_where = |qb: &mut QueryBuilder<'_, Sqlite>| {
        qb.push(" WHERE 1 = 1");
        if let Some(s) = &start {
            qb.push(" AND t.abierta_en >= ").push_bind(s.clone());
        }
        if let Some(e) = &end {
            qb.push(" AND t.abierta_en < ").push_bind(e.clone());
        }
    };
    let limit = query.limit.unwrap_or(50).clamp(1, 500);
    let offset = query.offset.unwrap_or(0).max(0);
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let mut count = QueryBuilder::<Sqlite>::new("SELECT COUNT(*) FROM caja_turnos t");
    push_where(&mut count);
    let total: i64 = count.build_query_scalar().fetch_one(&mut *conn).await?;
    let mut qb = QueryBuilder::<Sqlite>::new(SHIFT_SELECT);
    push_where(&mut qb);
    qb.push(" ORDER BY t.id DESC LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);
    let rows: Vec<ShiftRow> = qb.build_query_as().fetch_all(&mut *conn).await?;
    Ok(Json(Page {
        items: hydrate(&mut conn, rows, false).await?,
        total,
    }))
}

pub async fn shift(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<Json<CashShift>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    Ok(Json(load_shift(&mut conn, id, true).await?))
}
