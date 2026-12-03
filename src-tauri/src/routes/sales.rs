//! Fase 8: ventas del punto de venta (docs/FASE8.md, sección C).
//!
//! Una venta se escribe en una sola transacción `BEGIN IMMEDIATE`: líneas,
//! descuento de stock (kárdex), cobro en créditos (operación COMPRA) y
//! entrada de efectivo a la caja.

use std::collections::{BTreeMap, HashMap};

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
    auth::{AuthUser, RequireAdmin},
    cash::{self, CashRefs},
    error::{ApiError, ApiJson, ApiResult},
    inventory::{self, StockChange},
    ledger::{self, NewLine, NewOperation},
    money::{Credits, MAX_CREDITS_C, format_credits, parse_credits},
    routes::customers::Page,
    settings,
    state::AppState,
    text,
    util::{self, DateRange, now_iso},
};

const MAX_LINES: usize = 200;
const MAX_UNITS: i64 = 10_000;
pub const DEFAULT_FREE_CATEGORY: &str = "Cartas sueltas";

/// Folio visible de una venta: `V-000123`.
pub fn folio(id: i64) -> String {
    format!("V-{id:06}")
}

// ---------------------------------------------------------------------------
// Modelo
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaleLine {
    id: i64,
    product_id: Option<i64>,
    description: String,
    category: Option<String>,
    units: i64,
    unit_price: Credits,
    total: Credits,
    /// Solo ADMIN.
    unit_cost: Option<Credits>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sale {
    id: i64,
    folio: String,
    customer_id: Option<i64>,
    customer_name: Option<String>,
    lines: Vec<SaleLine>,
    subtotal: Credits,
    discount: Credits,
    total: Credits,
    paid_cash: Credits,
    paid_credits: Credits,
    cash_received: Option<Credits>,
    change: Credits,
    credit_operation_id: Option<i64>,
    balance_after: Option<Credits>,
    status: String,
    cancelled_at: Option<String>,
    cancelled_by: Option<String>,
    cancel_reason: Option<String>,
    shift_id: Option<i64>,
    user_name: Option<String>,
    device: Option<String>,
    note: Option<String>,
    created_at: String,
}

#[derive(FromRow)]
struct SaleRow {
    id: i64,
    customer_id: Option<i64>,
    customer_name: Option<String>,
    subtotal_c: i64,
    discount_c: i64,
    total_c: i64,
    cash_c: i64,
    credits_c: i64,
    received_c: Option<i64>,
    change_c: i64,
    credit_operation_id: Option<i64>,
    balance_after_c: Option<i64>,
    status: String,
    cancelled_at: Option<String>,
    cancelled_by: Option<String>,
    cancel_reason: Option<String>,
    shift_id: Option<i64>,
    user_name: Option<String>,
    device: Option<String>,
    note: Option<String>,
    created_at: String,
}

#[derive(FromRow)]
struct LineRow {
    id: i64,
    sale_id: i64,
    product_id: Option<i64>,
    description: String,
    category: Option<String>,
    units: i64,
    unit_price_c: i64,
    total_c: i64,
    unit_cost_c: Option<i64>,
}

/// `balance_after_c`: saldo del cliente hasta la operación de la venta o, si
/// se pagó todo en efectivo, hasta el momento de la venta.
const SALE_SELECT: &str = "SELECT v.id, v.cliente_id AS customer_id, c.nombre AS customer_name,
        v.subtotal_c, v.descuento_c AS discount_c, v.total_c, v.pago_efectivo_c AS cash_c,
        v.pago_credito_c AS credits_c, v.recibido_c AS received_c, v.cambio_c AS change_c,
        v.operacion_credito_id AS credit_operation_id,
        CASE
            WHEN v.cliente_id IS NULL THEN NULL
            WHEN v.operacion_credito_id IS NOT NULL THEN
                (SELECT COALESCE(SUM(o.total_c), 0) FROM operaciones o
                  WHERE o.cliente_id = v.cliente_id AND o.id <= v.operacion_credito_id)
            ELSE
                (SELECT COALESCE(SUM(o.total_c), 0) FROM operaciones o
                  WHERE o.cliente_id = v.cliente_id AND o.creado_en <= v.creado_en)
        END AS balance_after_c,
        v.estado AS status, v.cancelada_en AS cancelled_at, uc.nombre AS cancelled_by,
        v.motivo_cancelacion AS cancel_reason, v.turno_id AS shift_id, u.nombre AS user_name,
        v.dispositivo AS device, v.nota AS note, v.creado_en AS created_at
    FROM ventas v
    LEFT JOIN clientes c ON c.id = v.cliente_id
    LEFT JOIN usuarios u ON u.id = v.usuario_id
    LEFT JOIN usuarios uc ON uc.id = v.cancelada_por";

async fn hydrate(
    conn: &mut SqliteConnection,
    rows: Vec<SaleRow>,
    is_admin: bool,
) -> ApiResult<Vec<Sale>> {
    let mut lines: HashMap<i64, Vec<SaleLine>> = HashMap::new();
    if !rows.is_empty() {
        let mut qb = QueryBuilder::<Sqlite>::new(
            "SELECT id, venta_id AS sale_id, producto_id AS product_id, descripcion AS description,
                    categoria AS category, unidades AS units, precio_unitario_c AS unit_price_c,
                    total_c, costo_unitario_c AS unit_cost_c
             FROM ventas_lineas WHERE venta_id IN (",
        );
        let mut sep = qb.separated(", ");
        for r in &rows {
            sep.push_bind(r.id);
        }
        qb.push(") ORDER BY venta_id, id");
        let all: Vec<LineRow> = qb.build_query_as().fetch_all(&mut *conn).await?;
        for l in all {
            lines.entry(l.sale_id).or_default().push(SaleLine {
                id: l.id,
                product_id: l.product_id,
                description: l.description,
                category: l.category,
                units: l.units,
                unit_price: Credits(l.unit_price_c),
                total: Credits(l.total_c),
                unit_cost: if is_admin {
                    l.unit_cost_c.map(Credits)
                } else {
                    None
                },
            });
        }
    }
    Ok(rows
        .into_iter()
        .map(|r| Sale {
            lines: lines.remove(&r.id).unwrap_or_default(),
            folio: folio(r.id),
            id: r.id,
            customer_id: r.customer_id,
            customer_name: r.customer_name,
            subtotal: Credits(r.subtotal_c),
            discount: Credits(r.discount_c),
            total: Credits(r.total_c),
            paid_cash: Credits(r.cash_c),
            paid_credits: Credits(r.credits_c),
            cash_received: r.received_c.map(Credits),
            change: Credits(r.change_c),
            credit_operation_id: r.credit_operation_id,
            balance_after: r.balance_after_c.map(Credits),
            status: r.status,
            cancelled_at: r.cancelled_at,
            cancelled_by: r.cancelled_by,
            cancel_reason: r.cancel_reason,
            shift_id: r.shift_id,
            user_name: r.user_name,
            device: r.device,
            note: r.note,
            created_at: r.created_at,
        })
        .collect())
}

async fn load_sale(conn: &mut SqliteConnection, id: i64, is_admin: bool) -> ApiResult<Sale> {
    let sql = format!("{SALE_SELECT} WHERE v.id = ?");
    let row: Option<SaleRow> = sqlx::query_as(&sql)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    let row = row.ok_or_else(|| ApiError::not_found("No se encontró la venta"))?;
    Ok(hydrate(conn, vec![row], is_admin)
        .await?
        .pop()
        .expect("una venta"))
}

// ---------------------------------------------------------------------------
// Crear
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineInput {
    product_id: Option<i64>,
    description: Option<String>,
    units: Option<i64>,
    unit_price: Option<f64>,
    category: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PaymentInput {
    credits: Option<f64>,
    cash: Option<f64>,
    cash_received: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBody {
    client_request_id: String,
    customer_id: Option<i64>,
    lines: Vec<LineInput>,
    discount: Option<f64>,
    #[serde(default)]
    payment: PaymentInput,
    allow_negative_stock: Option<bool>,
    note: Option<String>,
}

/// Línea validada sin BD.
enum Prepared {
    Product {
        id: i64,
        units: i64,
        price_c: Option<i64>,
    },
    Free {
        description: String,
        units: i64,
        price_c: i64,
        category: String,
    },
}

/// Línea lista para insertar.
struct ResolvedLine {
    product_id: Option<i64>,
    description: String,
    category: Option<String>,
    units: i64,
    unit_price_c: i64,
    total_c: i64,
    unit_cost_c: Option<i64>,
}

fn non_negative(value: Option<f64>, label: &str) -> ApiResult<i64> {
    let c = value
        .map(|v| parse_credits(v, label))
        .transpose()?
        .unwrap_or(0);
    if c < 0 {
        return Err(ApiError::validation(format!(
            "{label} no puede ser negativo"
        )));
    }
    Ok(c)
}

fn prepare_lines(lines: &[LineInput]) -> ApiResult<Vec<Prepared>> {
    if lines.is_empty() || lines.len() > MAX_LINES {
        return Err(ApiError::validation(format!(
            "La venta debe tener entre 1 y {MAX_LINES} líneas"
        )));
    }
    let mut out = Vec::with_capacity(lines.len());
    for (i, l) in lines.iter().enumerate() {
        let n = i + 1;
        let units = l.units.unwrap_or(1);
        if !(1..=MAX_UNITS).contains(&units) {
            return Err(ApiError::validation(format!(
                "Línea {n}: las unidades deben ser un entero entre 1 y {MAX_UNITS}"
            )));
        }
        let price = l
            .unit_price
            .map(|p| parse_credits(p, &format!("Línea {n}: el precio unitario")))
            .transpose()?;
        match l.product_id {
            Some(id) => {
                if price.is_some_and(|p| p < 0) {
                    return Err(ApiError::validation(format!(
                        "Línea {n}: el precio unitario no puede ser negativo"
                    )));
                }
                out.push(Prepared::Product {
                    id,
                    units,
                    price_c: price,
                });
            }
            None => {
                let description = text::required(
                    l.description.as_deref().unwrap_or(""),
                    &format!("Línea {n}: la descripción"),
                    1,
                    120,
                )?;
                let price_c = price.ok_or_else(|| {
                    ApiError::validation(format!("Línea {n}: falta el precio unitario"))
                })?;
                if price_c <= 0 {
                    return Err(ApiError::validation(format!(
                        "Línea {n}: el precio unitario debe ser mayor a 0"
                    )));
                }
                let category = text::optional(
                    l.category.as_deref(),
                    &format!("Línea {n}: la categoría"),
                    40,
                )?
                .unwrap_or_else(|| DEFAULT_FREE_CATEGORY.to_string());
                out.push(Prepared::Free {
                    description,
                    units,
                    price_c,
                    category,
                });
            }
        }
    }
    Ok(out)
}

#[derive(FromRow)]
struct ProductInfo {
    nombre: String,
    categoria: Option<String>,
    precio_c: i64,
    activo: bool,
    controlar_stock: bool,
    stock: Option<i64>,
    costo_c: Option<i64>,
}

fn add_checked(a: i64, b: i64) -> ApiResult<i64> {
    a.checked_add(b)
        .filter(|t| t.abs() <= MAX_CREDITS_C)
        .ok_or_else(|| ApiError::validation("El total de la venta es demasiado grande"))
}

pub async fn create(
    State(state): State<AppState>,
    user: AuthUser,
    ApiJson(body): ApiJson<CreateBody>,
) -> ApiResult<(StatusCode, Json<Sale>)> {
    let request_id = text::required(&body.client_request_id, "clientRequestId", 1, 100)?;
    let note = text::optional(body.note.as_deref(), "La nota", 200)?;
    let prepared = prepare_lines(&body.lines)?;
    let discount_c = non_negative(body.discount, "El descuento")?;
    let credits_c = non_negative(body.payment.credits, "El pago en créditos")?;
    let cash_c = non_negative(body.payment.cash, "El pago en efectivo")?;
    let received_c = body
        .payment
        .cash_received
        .map(|v| non_negative(Some(v), "El efectivo recibido"))
        .transpose()?;
    let is_admin = user.is_admin();

    let pool = state.db.pool().await;
    let allow_negative_balance = settings::load(&pool).await?.allow_negative_balance;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;

    // Idempotencia: el mismo clientRequestId devuelve la venta existente.
    let existing: Option<(i64, Option<i64>)> =
        sqlx::query_as("SELECT id, cliente_id FROM ventas WHERE client_request_id = ?")
            .bind(&request_id)
            .fetch_optional(&mut *tx)
            .await?;
    if let Some((id, customer_id)) = existing {
        if customer_id != body.customer_id {
            return Err(ApiError::conflict(
                "Ese clientRequestId ya se usó para otra venta",
            ));
        }
        let sale = load_sale(&mut tx, id, is_admin).await?;
        tx.commit().await?;
        return Ok((StatusCode::OK, Json(sale)));
    }

    let customer_name = match body.customer_id {
        Some(c) => Some(ledger::active_customer_name(&mut tx, c).await?),
        None => None,
    };

    // Resolución de líneas e importes.
    let mut lines = Vec::with_capacity(prepared.len());
    let mut subtotal_c = 0i64;
    let mut stock_needed: BTreeMap<i64, (i64, i64, String)> = BTreeMap::new(); // id → (unidades, stock, nombre)
    for (i, p) in prepared.into_iter().enumerate() {
        let n = i + 1;
        let line = match p {
            Prepared::Product { id, units, price_c } => {
                let info: Option<ProductInfo> = sqlx::query_as(
                    "SELECT nombre, categoria, precio_c, activo, controlar_stock, stock, costo_c
                     FROM productos WHERE id = ?",
                )
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
                let info = info.filter(|p| p.activo).ok_or_else(|| {
                    ApiError::validation(format!(
                        "Línea {n}: el producto no existe o está desactivado"
                    ))
                })?;
                if info.controlar_stock {
                    let entry = stock_needed.entry(id).or_insert((
                        0,
                        info.stock.unwrap_or(0),
                        info.nombre.clone(),
                    ));
                    entry.0 += units;
                }
                let unit_price_c = price_c.unwrap_or(info.precio_c);
                ResolvedLine {
                    product_id: Some(id),
                    description: info.nombre,
                    category: info.categoria,
                    units,
                    unit_price_c,
                    total_c: 0,
                    unit_cost_c: info.costo_c,
                }
            }
            Prepared::Free {
                description,
                units,
                price_c,
                category,
            } => ResolvedLine {
                product_id: None,
                description,
                category: Some(category),
                units,
                unit_price_c: price_c,
                total_c: 0,
                unit_cost_c: None,
            },
        };
        let total_c = line
            .unit_price_c
            .checked_mul(line.units)
            .filter(|t| *t <= MAX_CREDITS_C)
            .ok_or_else(|| {
                ApiError::validation(format!("Línea {n}: el importe es demasiado grande"))
            })?;
        subtotal_c = add_checked(subtotal_c, total_c)?;
        lines.push(ResolvedLine { total_c, ..line });
    }

    if discount_c > subtotal_c {
        return Err(ApiError::validation(format!(
            "El descuento no puede ser mayor al subtotal ({} cr)",
            format_credits(subtotal_c)
        )));
    }
    let total_c = subtotal_c - discount_c;
    if add_checked(credits_c, cash_c)? != total_c {
        return Err(ApiError::validation(format!(
            "El pago (créditos {} + efectivo {}) debe sumar exactamente el total de {}",
            format_credits(credits_c),
            format_credits(cash_c),
            format_credits(total_c)
        )));
    }
    if credits_c > 0 && body.customer_id.is_none() {
        return Err(ApiError::validation(
            "La venta a público general solo se puede pagar en efectivo",
        ));
    }
    let change_c = match received_c {
        Some(r) if r < cash_c => {
            return Err(ApiError::validation(
                "El efectivo recibido no puede ser menor al pago en efectivo",
            ));
        }
        Some(r) => r - cash_c,
        None => 0,
    };

    // Existencias.
    if body.allow_negative_stock != Some(true) {
        for (pid, (units, stock, name)) in &stock_needed {
            if stock - units < 0 {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "INSUFFICIENT_STOCK",
                    format!("Solo hay {} de «{name}»", stock.max(&0)),
                )
                .with_field("productId", pid)
                .with_field("available", stock));
            }
        }
    }

    let shift_id = cash::open_shift_id(&mut tx).await?;
    let now = now_iso();
    let sale_id = sqlx::query(
        "INSERT INTO ventas (cliente_id, subtotal_c, descuento_c, total_c, pago_efectivo_c,
                             pago_credito_c, recibido_c, cambio_c, turno_id, nota,
                             client_request_id, usuario_id, dispositivo, creado_en)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(body.customer_id)
    .bind(subtotal_c)
    .bind(discount_c)
    .bind(total_c)
    .bind(cash_c)
    .bind(credits_c)
    .bind(received_c)
    .bind(change_c)
    .bind(shift_id)
    .bind(&note)
    .bind(&request_id)
    .bind(user.id)
    .bind(user.device.as_deref())
    .bind(&now)
    .execute(&mut *tx)
    .await?
    .last_insert_rowid();
    let sale_folio = folio(sale_id);

    for line in &lines {
        sqlx::query(
            "INSERT INTO ventas_lineas (venta_id, producto_id, descripcion, categoria, unidades,
                                        precio_unitario_c, total_c, costo_unitario_c)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(sale_id)
        .bind(line.product_id)
        .bind(&line.description)
        .bind(&line.category)
        .bind(line.units)
        .bind(line.unit_price_c)
        .bind(line.total_c)
        .bind(line.unit_cost_c)
        .execute(&mut *tx)
        .await?;
        if let Some(pid) = line.product_id {
            inventory::change_stock(
                &mut tx,
                &StockChange {
                    product_id: pid,
                    kind: "VENTA",
                    units: -line.units,
                    unit_cost_c: line.unit_cost_c,
                    reason: Some(&sale_folio),
                    sale_id: Some(sale_id),
                    user_id: Some(user.id),
                },
            )
            .await?;
        }
    }

    // Parte en créditos: una operación COMPRA con una sola línea.
    let mut credit_op = None;
    if credits_c > 0
        && let Some(customer_id) = body.customer_id
    {
        let created = ledger::create_operation(
            &mut tx,
            &NewOperation {
                customer_id,
                kind: "COMPRA",
                note: note.as_deref(),
                client_request_id: None,
                tournament_id: None,
                user_id: Some(user.id),
                device: user.device.as_deref(),
                lines: vec![NewLine::single(format!("Venta {sale_folio}"), -credits_c)],
                allow_negative: allow_negative_balance,
            },
        )
        .await?;
        sqlx::query("UPDATE ventas SET operacion_credito_id = ? WHERE id = ?")
            .bind(created.id)
            .bind(sale_id)
            .execute(&mut *tx)
            .await?;
        credit_op = Some(created.id);
    }

    // Parte en efectivo: entra a la caja (por lo cobrado, no por lo recibido).
    if cash_c > 0 {
        cash::record(
            &mut tx,
            "VENTA",
            cash_c,
            &format!("Venta {sale_folio}"),
            CashRefs {
                sale_id: Some(sale_id),
                ..Default::default()
            },
            Some(user.id),
        )
        .await?;
    }

    let sale = load_sale(&mut tx, sale_id, is_admin).await?;
    tx.commit().await?;

    activity::log(
        &pool,
        Some(user.id),
        activity::SALE_CREATED,
        Some(json!({
            "id": sale_id, "folio": sale_folio, "customerId": body.customer_id,
            "customerName": customer_name, "total": Credits(total_c),
            "cash": Credits(cash_c), "credits": Credits(credits_c),
            "creditOperationId": credit_op, "lines": lines.len(),
        })),
        user.device.as_deref(),
    )
    .await;
    Ok((StatusCode::CREATED, Json(sale)))
}

// ---------------------------------------------------------------------------
// Consulta
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListQuery {
    from: Option<String>,
    to: Option<String>,
    customer_id: Option<i64>,
    status: Option<String>,
    q: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

/// Id de venta en un término de búsqueda: `V-000123`, `v123` o `123`.
fn parse_folio(term: &str) -> Option<i64> {
    let t = term.trim();
    let digits = t
        .strip_prefix(['V', 'v'])
        .map(|r| r.trim_start_matches('-'))
        .unwrap_or(t);
    (!digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()))
        .then(|| digits.parse().ok())
        .flatten()
}

pub async fn list(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<ListQuery>,
) -> ApiResult<Json<Page<Sale>>> {
    // STAFF: solo las de hoy, salvo el historial de un cliente (su ficha).
    let (start, end) = if user.is_admin() || query.customer_id.is_some() {
        util::optional_bounds(query.from.as_deref(), query.to.as_deref())?
    } else {
        let today = DateRange::today();
        (Some(today.start_iso), Some(today.end_iso))
    };
    let status = match query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        None => None,
        Some(s @ ("COMPLETED" | "CANCELLED")) => Some(s.to_string()),
        Some(_) => {
            return Err(ApiError::validation(
                "status debe ser COMPLETED o CANCELLED",
            ));
        }
    };
    let term = query.q.as_deref().unwrap_or("").trim().to_string();
    let push_where = |qb: &mut QueryBuilder<'_, Sqlite>| {
        qb.push(" WHERE 1 = 1");
        if let Some(s) = &start {
            qb.push(" AND v.creado_en >= ").push_bind(s.clone());
        }
        if let Some(e) = &end {
            qb.push(" AND v.creado_en < ").push_bind(e.clone());
        }
        if let Some(c) = query.customer_id {
            qb.push(" AND v.cliente_id = ").push_bind(c);
        }
        if let Some(s) = &status {
            qb.push(" AND v.estado = ").push_bind(s.clone());
        }
        if !term.is_empty() {
            qb.push(" AND (");
            if let Some(id) = parse_folio(&term) {
                qb.push("v.id = ").push_bind(id).push(" OR ");
            }
            let patterns = text::like_patterns(&term);
            if patterns.is_empty() {
                qb.push("0");
            } else {
                qb.push("(c.id IS NOT NULL");
                for p in &patterns {
                    qb.push(" AND c.busqueda LIKE ")
                        .push_bind(p.clone())
                        .push(" ESCAPE '\\'");
                }
                qb.push(")");
            }
            let mut like = String::from("%");
            for ch in term.chars() {
                if matches!(ch, '%' | '_' | '\\') {
                    like.push('\\');
                }
                like.push(ch);
            }
            like.push('%');
            qb.push(
                " OR EXISTS (SELECT 1 FROM ventas_lineas l WHERE l.venta_id = v.id
                   AND l.descripcion LIKE ",
            )
            .push_bind(like)
            .push(" ESCAPE '\\'))");
        }
    };
    let limit = query.limit.unwrap_or(50).clamp(1, 500);
    let offset = query.offset.unwrap_or(0).max(0);
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let mut count = QueryBuilder::<Sqlite>::new(
        "SELECT COUNT(*) FROM ventas v LEFT JOIN clientes c ON c.id = v.cliente_id",
    );
    push_where(&mut count);
    let total: i64 = count.build_query_scalar().fetch_one(&mut *conn).await?;
    let mut qb = QueryBuilder::<Sqlite>::new(SALE_SELECT);
    push_where(&mut qb);
    qb.push(" ORDER BY v.id DESC LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);
    let rows: Vec<SaleRow> = qb.build_query_as().fetch_all(&mut *conn).await?;
    Ok(Json(Page {
        items: hydrate(&mut conn, rows, user.is_admin()).await?,
        total,
    }))
}

pub async fn get(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<Json<Sale>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    Ok(Json(load_sale(&mut conn, id, user.is_admin()).await?))
}

// ---------------------------------------------------------------------------
// Cancelar (ADMIN)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct CancelBody {
    reason: String,
}

pub async fn cancel(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
    Path(id): Path<i64>,
    ApiJson(body): ApiJson<CancelBody>,
) -> ApiResult<Json<Sale>> {
    let reason = text::required(&body.reason, "El motivo", 3, 200)?;
    let pool = state.db.pool().await;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    /// (estado, operación, efectivo, cliente, total)
    type Row = (String, Option<i64>, i64, Option<i64>, i64);
    let row: Option<Row> = sqlx::query_as(
        "SELECT estado, operacion_credito_id, pago_efectivo_c, cliente_id, total_c
         FROM ventas WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (status, op, cash_c, customer_id, total_c) =
        row.ok_or_else(|| ApiError::not_found("No se encontró la venta"))?;
    if status == "CANCELLED" {
        return Err(ApiError::conflict("La venta ya fue cancelada"));
    }
    let sale_folio = folio(id);

    // Créditos: reverso de la operación COMPRA (si no se revirtió antes).
    let mut reverse_id = None;
    if let Some(op_id) = op {
        let reversed: Option<i64> =
            sqlx::query_scalar("SELECT revertida_por FROM operaciones WHERE id = ?")
                .bind(op_id)
                .fetch_one(&mut *tx)
                .await?;
        if reversed.is_none() {
            let rev = ledger::reverse_operation(
                &mut tx,
                op_id,
                &format!("Cancelación de la venta {sale_folio}: {reason}"),
                Some(admin.id),
                admin.device.as_deref(),
            )
            .await?;
            reverse_id = Some(rev.id);
        }
    }

    // Stock: regresa las unidades de los productos que controlan existencias.
    let product_lines: Vec<(i64, i64, Option<i64>)> = sqlx::query_as(
        "SELECT producto_id, unidades, costo_unitario_c FROM ventas_lineas
         WHERE venta_id = ? AND producto_id IS NOT NULL ORDER BY id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let cancel_reason = format!("Cancelación {sale_folio}");
    for (pid, units, cost) in product_lines {
        inventory::change_stock(
            &mut tx,
            &StockChange {
                product_id: pid,
                kind: "CANCELACION",
                units,
                unit_cost_c: cost,
                reason: Some(&cancel_reason),
                sale_id: Some(id),
                user_id: Some(admin.id),
            },
        )
        .await?;
    }

    // Efectivo: sale de la caja abierta actual (o sin turno).
    if cash_c > 0 {
        cash::record(
            &mut tx,
            "CANCELACION_VENTA",
            -cash_c,
            &format!("Cancelación de la venta {sale_folio}"),
            CashRefs {
                sale_id: Some(id),
                ..Default::default()
            },
            Some(admin.id),
        )
        .await?;
    }

    sqlx::query(
        "UPDATE ventas SET estado = 'CANCELLED', cancelada_en = ?, cancelada_por = ?,
                motivo_cancelacion = ?
         WHERE id = ?",
    )
    .bind(now_iso())
    .bind(admin.id)
    .bind(&reason)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    let sale = load_sale(&mut tx, id, true).await?;
    tx.commit().await?;

    activity::log(
        &pool,
        Some(admin.id),
        activity::SALE_CANCELLED,
        Some(json!({
            "id": id, "folio": sale_folio, "customerId": customer_id,
            "customerName": sale.customer_name, "total": Credits(total_c),
            "reason": reason, "reverseOperationId": reverse_id,
        })),
        admin.device.as_deref(),
    )
    .await;
    Ok(Json(sale))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folios() {
        assert_eq!(folio(123), "V-000123");
        assert_eq!(folio(1_234_567), "V-1234567");
        assert_eq!(parse_folio("V-000123"), Some(123));
        assert_eq!(parse_folio("v12"), Some(12));
        assert_eq!(parse_folio("45"), Some(45));
        assert_eq!(parse_folio("Juan"), None);
        assert_eq!(parse_folio("V-"), None);
    }
}
