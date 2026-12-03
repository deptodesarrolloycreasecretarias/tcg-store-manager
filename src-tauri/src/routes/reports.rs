//! Reportes de créditos (ADMIN) y resumen del día (dashboard).

use std::collections::BTreeMap;

use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderValue, header},
    response::{IntoResponse, Response},
};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;

use crate::{
    auth::{AuthUser, RequireAdmin},
    error::ApiResult,
    ledger::{self, CUSTOMER_SUMMARY_SELECT, CustomerSummary, CustomerSummaryRow, Operation},
    money::{Credits, format_credits},
    state::AppState,
    util::{DateRange, local_date_of, local_display},
};

#[derive(Deserialize)]
pub struct RangeQuery {
    from: Option<String>,
    to: Option<String>,
    limit: Option<i64>,
}

// ---------------------------------------------------------------------------
// Reporte de créditos
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeTotal {
    #[serde(rename = "type")]
    kind: &'static str,
    count: i64,
    total: Credits,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DayTotal {
    date: String,
    issued: Credits,
    consumed: Credits,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreditReport {
    from: String,
    to: String,
    issued: Credits,
    consumed: Credits,
    reversed: Credits,
    net: Credits,
    outstanding: Credits,
    operations: i64,
    active_customers: i64,
    by_type: Vec<TypeTotal>,
    by_day: Vec<DayTotal>,
}

#[derive(FromRow)]
struct OpRow {
    cliente_id: i64,
    tipo: String,
    total_c: i64,
    creado_en: String,
}

/// Clasifica el total de una operación en emitido (+) o consumido (+, valor
/// absoluto). Los REVERSO no cuentan en ninguno.
fn classify(kind: &str, total_c: i64) -> (i64, i64) {
    match kind {
        "RECARGA" | "PREMIO" => (total_c, 0),
        "COMPRA" | "INSCRIPCION" => (0, -total_c),
        "AJUSTE" if total_c >= 0 => (total_c, 0),
        "AJUSTE" => (0, -total_c),
        _ => (0, 0),
    }
}

pub async fn credits(
    State(state): State<AppState>,
    _admin: RequireAdmin,
    Query(query): Query<RangeQuery>,
) -> ApiResult<Json<CreditReport>> {
    let range = DateRange::for_report(query.from.as_deref(), query.to.as_deref())?;
    let pool = state.db.pool().await;
    let rows: Vec<OpRow> = sqlx::query_as(
        "SELECT cliente_id, tipo, total_c, creado_en FROM operaciones
         WHERE creado_en >= ? AND creado_en < ?",
    )
    .bind(&range.start_iso)
    .bind(&range.end_iso)
    .fetch_all(&pool)
    .await?;
    let outstanding: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(total_c), 0) FROM operaciones")
        .fetch_one(&pool)
        .await?;

    let mut by_day: BTreeMap<NaiveDate, (i64, i64)> = range
        .from
        .iter_days()
        .take(range.days() as usize)
        .map(|d| (d, (0, 0)))
        .collect();
    let mut by_type: BTreeMap<&str, (i64, i64)> = BTreeMap::new();
    let mut customers = std::collections::HashSet::new();
    let (mut issued, mut consumed, mut reversed, mut operations) = (0i64, 0i64, 0i64, 0i64);
    for r in &rows {
        let entry = by_type.entry(r.tipo.as_str()).or_default();
        entry.0 += 1;
        entry.1 += r.total_c;
        if r.tipo == "REVERSO" {
            reversed += r.total_c;
            continue;
        }
        operations += 1;
        customers.insert(r.cliente_id);
        let (i, c) = classify(&r.tipo, r.total_c);
        issued += i;
        consumed += c;
        if let Some(d) = local_date_of(&r.creado_en)
            && let Some(slot) = by_day.get_mut(&d)
        {
            slot.0 += i;
            slot.1 += c;
        }
    }

    Ok(Json(CreditReport {
        from: range.from.format("%Y-%m-%d").to_string(),
        to: range.to.format("%Y-%m-%d").to_string(),
        issued: Credits(issued),
        consumed: Credits(consumed),
        reversed: Credits(reversed),
        net: Credits(issued - consumed + reversed),
        outstanding: Credits(outstanding),
        operations,
        active_customers: customers.len() as i64,
        by_type: ledger::OPERATION_TYPES
            .iter()
            .map(|k| {
                let (count, total) = by_type.get(k).copied().unwrap_or_default();
                TypeTotal {
                    kind: k,
                    count,
                    total: Credits(total),
                }
            })
            .collect(),
        by_day: by_day
            .into_iter()
            .map(|(d, (i, c))| DayTotal {
                date: d.format("%Y-%m-%d").to_string(),
                issued: Credits(i),
                consumed: Credits(c),
            })
            .collect(),
    }))
}

// ---------------------------------------------------------------------------
// Top de productos y de saldos
// ---------------------------------------------------------------------------

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct TopProduct {
    product_id: i64,
    name: String,
    category: Option<String>,
    units: i64,
    #[sqlx(skip)]
    total: Credits,
    #[serde(skip)]
    total_c: i64,
}

pub async fn top_products(
    State(state): State<AppState>,
    _admin: RequireAdmin,
    Query(query): Query<RangeQuery>,
) -> ApiResult<Json<Vec<TopProduct>>> {
    let range = DateRange::for_report(query.from.as_deref(), query.to.as_deref())?;
    let limit = query.limit.unwrap_or(10).clamp(1, 100);
    // Fase 8: líneas de ventas COMPLETED con producto más las compras con
    // créditos (fase 2) no revertidas con producto.
    let mut rows: Vec<TopProduct> = sqlx::query_as(
        "SELECT p.id AS product_id, p.nombre AS name, p.categoria AS category,
                SUM(x.units) AS units, SUM(x.total_c) AS total_c
         FROM (
             SELECT m.producto_id AS pid, m.unidades AS units, -m.cantidad_c AS total_c
             FROM movimientos_credito m
             JOIN operaciones o ON o.id = m.operacion_id
             WHERE o.tipo = 'COMPRA' AND o.revertida_por IS NULL AND m.producto_id IS NOT NULL
               AND o.creado_en >= ? AND o.creado_en < ?
             UNION ALL
             SELECT l.producto_id, l.unidades, l.total_c
             FROM ventas_lineas l
             JOIN ventas v ON v.id = l.venta_id
             WHERE v.estado = 'COMPLETED' AND l.producto_id IS NOT NULL
               AND v.creado_en >= ? AND v.creado_en < ?
         ) x
         JOIN productos p ON p.id = x.pid
         GROUP BY p.id
         ORDER BY units DESC, total_c DESC, p.nombre COLLATE NOCASE
         LIMIT ?",
    )
    .bind(&range.start_iso)
    .bind(&range.end_iso)
    .bind(&range.start_iso)
    .bind(&range.end_iso)
    .bind(limit)
    .fetch_all(&state.db.pool().await)
    .await?;
    for r in &mut rows {
        r.total = Credits(r.total_c);
    }
    Ok(Json(rows))
}

pub async fn top_balances(
    State(state): State<AppState>,
    _admin: RequireAdmin,
    Query(query): Query<RangeQuery>,
) -> ApiResult<Json<Vec<CustomerSummary>>> {
    let limit = query.limit.unwrap_or(10).clamp(1, 100);
    let sql = format!(
        "{CUSTOMER_SUMMARY_SELECT} WHERE COALESCE(b.saldo, 0) > 0
         ORDER BY balance_c DESC, COALESCE(c.apodo, c.nombre) COLLATE NOCASE, c.id LIMIT ?"
    );
    let rows: Vec<CustomerSummaryRow> = sqlx::query_as(&sql)
        .bind(limit)
        .fetch_all(&state.db.pool().await)
        .await?;
    Ok(Json(rows.into_iter().map(Into::into).collect()))
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

#[derive(FromRow)]
struct CsvRow {
    creado_en: String,
    operacion_id: i64,
    tipo: String,
    cliente: String,
    apodo: Option<String>,
    descripcion: String,
    unidades: i64,
    precio_unitario_c: i64,
    cantidad_c: i64,
    nota: Option<String>,
    usuario: Option<String>,
    revertida: bool,
}

/// Escapa un campo CSV (RFC 4180): entre comillas si tiene comas, comillas o
/// saltos de línea; las comillas internas se duplican.
pub fn csv_field(value: &str) -> String {
    if value.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

/// Neutraliza la inyección de fórmulas en campos de texto libre: si empiezan
/// con `=`, `+`, `-`, `@`, tabulador o retorno, Excel los interpretaría como
/// fórmula; se antepone un apóstrofo para que se muestren como texto.
pub fn csv_text(value: &str) -> String {
    if value.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{value}")
    } else {
        value.to_string()
    }
}

const CSV_HEADER: [&str; 12] = [
    "fecha_local",
    "operacion_id",
    "tipo",
    "cliente",
    "apodo",
    "descripcion",
    "unidades",
    "precio_unitario",
    "cantidad",
    "nota",
    "usuario",
    "revertida",
];

pub async fn operations_csv(
    State(state): State<AppState>,
    _admin: RequireAdmin,
    Query(query): Query<RangeQuery>,
) -> ApiResult<Response> {
    let range = DateRange::for_report(query.from.as_deref(), query.to.as_deref())?;
    let rows: Vec<CsvRow> = sqlx::query_as(
        "SELECT o.creado_en, o.id AS operacion_id, o.tipo, c.nombre AS cliente, c.apodo,
                m.descripcion, m.unidades, m.precio_unitario_c, m.cantidad_c, o.nota,
                u.nombre AS usuario, (o.revertida_por IS NOT NULL) AS revertida
         FROM movimientos_credito m
         JOIN operaciones o ON o.id = m.operacion_id
         JOIN clientes c ON c.id = o.cliente_id
         LEFT JOIN usuarios u ON u.id = o.usuario_id
         WHERE o.creado_en >= ? AND o.creado_en < ?
         ORDER BY o.id, m.id",
    )
    .bind(&range.start_iso)
    .bind(&range.end_iso)
    .fetch_all(&state.db.pool().await)
    .await?;

    let mut out = String::from("\u{FEFF}");
    out.push_str(&CSV_HEADER.join(","));
    out.push_str("\r\n");
    for r in rows {
        let fields = [
            local_display(&r.creado_en),
            r.operacion_id.to_string(),
            r.tipo,
            csv_text(&r.cliente),
            csv_text(&r.apodo.unwrap_or_default()),
            csv_text(&r.descripcion),
            r.unidades.to_string(),
            format_credits(r.precio_unitario_c),
            format_credits(r.cantidad_c),
            csv_text(&r.nota.unwrap_or_default()),
            csv_text(&r.usuario.unwrap_or_default()),
            if r.revertida { "sí" } else { "no" }.to_string(),
        ];
        let line: Vec<String> = fields.iter().map(|f| csv_field(f)).collect();
        out.push_str(&line.join(","));
        out.push_str("\r\n");
    }

    let file_name = format!(
        "movimientos_{}_{}.csv",
        range.from.format("%Y%m%d"),
        range.to.format("%Y%m%d")
    );
    let disposition = HeaderValue::from_str(&format!("attachment; filename=\"{file_name}\""))
        .unwrap_or(HeaderValue::from_static("attachment"));
    Ok((
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/csv; charset=utf-8"),
            ),
            (header::CONTENT_DISPOSITION, disposition),
        ],
        out,
    )
        .into_response())
}

// ---------------------------------------------------------------------------
// Fase 8: reporte de ventas y CSV
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CountTotal {
    count: i64,
    total: Credits,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesDay {
    date: String,
    count: i64,
    total: Credits,
    cash: Credits,
    credits: Credits,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesCategory {
    category: String,
    units: i64,
    total: Credits,
    cost: Credits,
    profit: Credits,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesProduct {
    product_id: i64,
    name: String,
    category: Option<String>,
    units: i64,
    total: Credits,
    cost: Credits,
    profit: Credits,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesUser {
    user_name: Option<String>,
    count: i64,
    total: Credits,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesReport {
    from: String,
    to: String,
    count: i64,
    total: Credits,
    cash: Credits,
    credits: Credits,
    discount: Credits,
    cancelled: CountTotal,
    lines_without_cost: i64,
    by_day: Vec<SalesDay>,
    by_category: Vec<SalesCategory>,
    by_product: Vec<SalesProduct>,
    by_user: Vec<SalesUser>,
}

#[derive(FromRow)]
struct SaleSumRow {
    estado: String,
    total_c: i64,
    cash_c: i64,
    credits_c: i64,
    discount_c: i64,
    creado_en: String,
    usuario_id: Option<i64>,
    usuario: Option<String>,
}

#[derive(FromRow)]
struct SaleLineSumRow {
    producto_id: Option<i64>,
    nombre: Option<String>,
    categoria_producto: Option<String>,
    categoria: Option<String>,
    unidades: i64,
    total_c: i64,
    costo_unitario_c: Option<i64>,
}

/// Unidades, total, costo y total de las líneas con costo.
#[derive(Default, Clone, Copy)]
struct LineAgg {
    units: i64,
    total: i64,
    cost: i64,
    total_with_cost: i64,
}

impl LineAgg {
    fn add(&mut self, l: &SaleLineSumRow) {
        self.units += l.unidades;
        self.total += l.total_c;
        if let Some(c) = l.costo_unitario_c {
            self.cost += c * l.unidades;
            self.total_with_cost += l.total_c;
        }
    }
    fn profit(&self) -> Credits {
        Credits(self.total_with_cost - self.cost)
    }
}

pub const NO_CATEGORY: &str = "Sin categoría";

pub async fn sales(
    State(state): State<AppState>,
    _admin: RequireAdmin,
    Query(query): Query<RangeQuery>,
) -> ApiResult<Json<SalesReport>> {
    let range = DateRange::for_report(query.from.as_deref(), query.to.as_deref())?;
    let pool = state.db.pool().await;
    let sales: Vec<SaleSumRow> = sqlx::query_as(
        "SELECT v.estado, v.total_c, v.pago_efectivo_c AS cash_c, v.pago_credito_c AS credits_c,
                v.descuento_c AS discount_c, v.creado_en, v.usuario_id, u.nombre AS usuario
         FROM ventas v LEFT JOIN usuarios u ON u.id = v.usuario_id
         WHERE v.creado_en >= ? AND v.creado_en < ?",
    )
    .bind(&range.start_iso)
    .bind(&range.end_iso)
    .fetch_all(&pool)
    .await?;
    let lines: Vec<SaleLineSumRow> = sqlx::query_as(
        "SELECT l.producto_id, p.nombre, p.categoria AS categoria_producto, l.categoria,
                l.unidades, l.total_c, l.costo_unitario_c
         FROM ventas_lineas l
         JOIN ventas v ON v.id = l.venta_id
         LEFT JOIN productos p ON p.id = l.producto_id
         WHERE v.estado = 'COMPLETED' AND v.creado_en >= ? AND v.creado_en < ?",
    )
    .bind(&range.start_iso)
    .bind(&range.end_iso)
    .fetch_all(&pool)
    .await?;

    let mut by_day: BTreeMap<NaiveDate, (i64, i64, i64, i64)> = range
        .from
        .iter_days()
        .take(range.days() as usize)
        .map(|d| (d, (0, 0, 0, 0)))
        .collect();
    let mut by_user: BTreeMap<Option<i64>, (Option<String>, i64, i64)> = BTreeMap::new();
    let (mut count, mut total, mut cash, mut credits, mut discount) =
        (0i64, 0i64, 0i64, 0i64, 0i64);
    let (mut cancelled_count, mut cancelled_total) = (0i64, 0i64);
    for s in &sales {
        if s.estado != "COMPLETED" {
            cancelled_count += 1;
            cancelled_total += s.total_c;
            continue;
        }
        count += 1;
        total += s.total_c;
        cash += s.cash_c;
        credits += s.credits_c;
        discount += s.discount_c;
        if let Some(d) = local_date_of(&s.creado_en)
            && let Some(slot) = by_day.get_mut(&d)
        {
            slot.0 += 1;
            slot.1 += s.total_c;
            slot.2 += s.cash_c;
            slot.3 += s.credits_c;
        }
        let u = by_user
            .entry(s.usuario_id)
            .or_insert((s.usuario.clone(), 0, 0));
        u.1 += 1;
        u.2 += s.total_c;
    }

    let mut by_category: BTreeMap<String, LineAgg> = BTreeMap::new();
    let mut by_product: BTreeMap<i64, (String, Option<String>, LineAgg)> = BTreeMap::new();
    let mut lines_without_cost = 0i64;
    for l in &lines {
        if l.costo_unitario_c.is_none() {
            lines_without_cost += 1;
        }
        let category = l
            .categoria
            .clone()
            .unwrap_or_else(|| NO_CATEGORY.to_string());
        by_category.entry(category).or_default().add(l);
        if let Some(pid) = l.producto_id {
            by_product
                .entry(pid)
                .or_insert((
                    l.nombre.clone().unwrap_or_default(),
                    l.categoria_producto.clone(),
                    LineAgg::default(),
                ))
                .2
                .add(l);
        }
    }
    let mut categories: Vec<SalesCategory> = by_category
        .into_iter()
        .map(|(category, a)| SalesCategory {
            category,
            units: a.units,
            total: Credits(a.total),
            cost: Credits(a.cost),
            profit: a.profit(),
        })
        .collect();
    categories.sort_by(|a, b| b.total.cmp(&a.total).then(a.category.cmp(&b.category)));
    let mut products: Vec<SalesProduct> = by_product
        .into_iter()
        .map(|(product_id, (name, category, a))| SalesProduct {
            product_id,
            name,
            category,
            units: a.units,
            total: Credits(a.total),
            cost: Credits(a.cost),
            profit: a.profit(),
        })
        .collect();
    products.sort_by(|a, b| {
        b.total
            .cmp(&a.total)
            .then(b.units.cmp(&a.units))
            .then(a.name.cmp(&b.name))
    });
    products.truncate(50);
    let mut users: Vec<SalesUser> = by_user
        .into_values()
        .map(|(user_name, count, total)| SalesUser {
            user_name,
            count,
            total: Credits(total),
        })
        .collect();
    users.sort_by_key(|u| std::cmp::Reverse(u.total));

    Ok(Json(SalesReport {
        from: range.from.format("%Y-%m-%d").to_string(),
        to: range.to.format("%Y-%m-%d").to_string(),
        count,
        total: Credits(total),
        cash: Credits(cash),
        credits: Credits(credits),
        discount: Credits(discount),
        cancelled: CountTotal {
            count: cancelled_count,
            total: Credits(cancelled_total),
        },
        lines_without_cost,
        by_day: by_day
            .into_iter()
            .map(|(d, (count, total, cash, credits))| SalesDay {
                date: d.format("%Y-%m-%d").to_string(),
                count,
                total: Credits(total),
                cash: Credits(cash),
                credits: Credits(credits),
            })
            .collect(),
        by_category: categories,
        by_product: products,
        by_user: users,
    }))
}

#[derive(FromRow)]
struct SalesCsvRow {
    creado_en: String,
    venta_id: i64,
    estado: String,
    cliente: Option<String>,
    descripcion: String,
    categoria: Option<String>,
    unidades: i64,
    precio_unitario_c: i64,
    total_linea_c: i64,
    descuento_c: i64,
    efectivo_c: i64,
    creditos_c: i64,
    usuario: Option<String>,
}

const SALES_CSV_HEADER: [&str; 13] = [
    "fecha_local",
    "folio",
    "estado",
    "cliente",
    "descripcion",
    "categoria",
    "unidades",
    "precio_unitario",
    "total_linea",
    "descuento_venta",
    "pago_efectivo",
    "pago_creditos",
    "usuario",
];

pub async fn sales_csv(
    State(state): State<AppState>,
    _admin: RequireAdmin,
    Query(query): Query<RangeQuery>,
) -> ApiResult<Response> {
    let range = DateRange::for_report(query.from.as_deref(), query.to.as_deref())?;
    let rows: Vec<SalesCsvRow> = sqlx::query_as(
        "SELECT v.creado_en, v.id AS venta_id, v.estado, c.nombre AS cliente, l.descripcion,
                l.categoria, l.unidades, l.precio_unitario_c, l.total_c AS total_linea_c,
                v.descuento_c, v.pago_efectivo_c AS efectivo_c, v.pago_credito_c AS creditos_c,
                u.nombre AS usuario
         FROM ventas_lineas l
         JOIN ventas v ON v.id = l.venta_id
         LEFT JOIN clientes c ON c.id = v.cliente_id
         LEFT JOIN usuarios u ON u.id = v.usuario_id
         WHERE v.creado_en >= ? AND v.creado_en < ?
         ORDER BY v.id, l.id",
    )
    .bind(&range.start_iso)
    .bind(&range.end_iso)
    .fetch_all(&state.db.pool().await)
    .await?;

    let mut out = String::from("\u{FEFF}");
    out.push_str(&SALES_CSV_HEADER.join(","));
    out.push_str("\r\n");
    for r in rows {
        let fields = [
            local_display(&r.creado_en),
            crate::routes::sales::folio(r.venta_id),
            r.estado,
            csv_text(r.cliente.as_deref().unwrap_or("Público general")),
            csv_text(&r.descripcion),
            csv_text(&r.categoria.unwrap_or_default()),
            r.unidades.to_string(),
            format_credits(r.precio_unitario_c),
            format_credits(r.total_linea_c),
            format_credits(r.descuento_c),
            format_credits(r.efectivo_c),
            format_credits(r.creditos_c),
            csv_text(&r.usuario.unwrap_or_default()),
        ];
        let line: Vec<String> = fields.iter().map(|f| csv_field(f)).collect();
        out.push_str(&line.join(","));
        out.push_str("\r\n");
    }
    let file_name = format!(
        "ventas_{}_{}.csv",
        range.from.format("%Y%m%d"),
        range.to.format("%Y%m%d")
    );
    let disposition = HeaderValue::from_str(&format!("attachment; filename=\"{file_name}\""))
        .unwrap_or(HeaderValue::from_static("attachment"));
    Ok((
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/csv; charset=utf-8"),
            ),
            (header::CONTENT_DISPOSITION, disposition),
        ],
        out,
    )
        .into_response())
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardToday {
    recharged: Credits,
    spent: Credits,
    operations: i64,
    new_customers: i64,
    sales: DashboardSales,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardSales {
    count: i64,
    total: Credits,
    cash: Credits,
    credits: Credits,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardCash {
    open: bool,
    expected: Option<Credits>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardCustomers {
    active: i64,
    with_balance: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dashboard {
    today: DashboardToday,
    customers: DashboardCustomers,
    recent_operations: Vec<Operation>,
    tournaments: crate::routes::tournaments::DashboardTournaments,
    ranking: crate::routes::ranking::DashboardRanking,
    cash: DashboardCash,
}

pub async fn dashboard(
    State(state): State<AppState>,
    _user: AuthUser,
) -> ApiResult<Json<Dashboard>> {
    let today = DateRange::today();
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    // Las operaciones revertidas no cuentan en el resumen del día.
    let (recharged, spent, operations): (i64, i64, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(CASE WHEN tipo = 'RECARGA' AND revertida_por IS NULL
                             THEN total_c ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN tipo IN ('COMPRA', 'INSCRIPCION')
                             AND revertida_por IS NULL THEN -total_c ELSE 0 END), 0),
                COALESCE(SUM(tipo <> 'REVERSO' AND revertida_por IS NULL), 0)
         FROM operaciones WHERE creado_en >= ? AND creado_en < ?",
    )
    .bind(&today.start_iso)
    .bind(&today.end_iso)
    .fetch_one(&mut *conn)
    .await?;
    let new_customers: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM clientes WHERE creado_en >= ? AND creado_en < ?")
            .bind(&today.start_iso)
            .bind(&today.end_iso)
            .fetch_one(&mut *conn)
            .await?;
    let (active, with_balance): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(COALESCE(b.saldo, 0) > 0), 0)
         FROM clientes c
         LEFT JOIN (SELECT cliente_id, SUM(total_c) AS saldo FROM operaciones
                    GROUP BY cliente_id) b ON b.cliente_id = c.id
         WHERE c.activo = 1",
    )
    .fetch_one(&mut *conn)
    .await?;
    let (recent_operations, _) =
        ledger::list_operations(&mut conn, &ledger::OperationFilter::default(), 8, 0).await?;
    let tournaments = crate::routes::tournaments::dashboard_tournaments(&mut conn).await?;
    let ranking = crate::routes::ranking::dashboard_ranking(&mut conn).await?;
    let (sales_count, sales_total, sales_cash, sales_credits): (i64, i64, i64, i64) =
        sqlx::query_as(
            "SELECT COUNT(*), COALESCE(SUM(total_c), 0), COALESCE(SUM(pago_efectivo_c), 0),
                    COALESCE(SUM(pago_credito_c), 0)
             FROM ventas WHERE estado = 'COMPLETED' AND creado_en >= ? AND creado_en < ?",
        )
        .bind(&today.start_iso)
        .bind(&today.end_iso)
        .fetch_one(&mut *conn)
        .await?;
    let (cash_open, cash_expected) = crate::routes::cash::dashboard_cash(&mut conn).await?;
    Ok(Json(Dashboard {
        today: DashboardToday {
            recharged: Credits(recharged),
            spent: Credits(spent),
            operations,
            new_customers,
            sales: DashboardSales {
                count: sales_count,
                total: Credits(sales_total),
                cash: Credits(sales_cash),
                credits: Credits(sales_credits),
            },
        },
        customers: DashboardCustomers {
            active,
            with_balance,
        },
        recent_operations,
        tournaments,
        ranking,
        cash: DashboardCash {
            open: cash_open,
            expected: cash_expected.map(Credits),
        },
    }))
}

#[cfg(test)]
mod csv_tests {
    use super::{csv_field, csv_text};

    #[test]
    fn neutraliza_formulas_en_texto() {
        assert_eq!(csv_text("=HYPERLINK(\"x\")"), "'=HYPERLINK(\"x\")");
        assert_eq!(csv_text("+52 311"), "'+52 311");
        assert_eq!(csv_text("@juan"), "'@juan");
        assert_eq!(csv_text("-1"), "'-1");
        assert_eq!(csv_text("Booster BT-20"), "Booster BT-20");
        assert_eq!(csv_field(&csv_text("=1,2")), "\"'=1,2\"");
    }
}
