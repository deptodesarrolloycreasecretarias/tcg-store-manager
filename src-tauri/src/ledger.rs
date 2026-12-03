//! Consultas compartidas de clientes y operaciones de crédito.
//!
//! El saldo nunca se guarda: es la suma de `cantidad_c` de las líneas, que por
//! construcción coincide con la suma de `total_c` de las operaciones del
//! cliente (se usa esta última porque tiene un índice que la cubre).

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;
use sqlx::{FromRow, QueryBuilder, Sqlite, SqliteConnection};

use crate::{
    error::{ApiError, ApiResult},
    money::{Credits, MAX_CREDITS_C},
    util::now_iso,
};

pub const OPERATION_TYPES: [&str; 6] = [
    "RECARGA",
    "COMPRA",
    "INSCRIPCION",
    "PREMIO",
    "AJUSTE",
    "REVERSO",
];

// ---------------------------------------------------------------------------
// Operaciones
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MovementLine {
    pub id: i64,
    pub description: String,
    pub product_id: Option<i64>,
    pub units: i64,
    pub unit_price: Credits,
    pub amount: Credits,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Operation {
    pub id: i64,
    pub customer_id: i64,
    pub customer_name: String,
    pub customer_nickname: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    pub total: Credits,
    pub note: Option<String>,
    pub reverses_id: Option<i64>,
    pub reversed_by_id: Option<i64>,
    pub user_id: Option<i64>,
    pub user_name: Option<String>,
    pub created_at: String,
    pub lines: Vec<MovementLine>,
    pub balance_after: Credits,
    /// Fase 8: RECARGA cobrada en efectivo (entró a la caja).
    pub paid_cash: bool,
}

#[derive(FromRow)]
struct OperationRow {
    id: i64,
    customer_id: i64,
    customer_name: String,
    customer_nickname: Option<String>,
    kind: String,
    total_c: i64,
    note: Option<String>,
    reverses_id: Option<i64>,
    reversed_by_id: Option<i64>,
    user_id: Option<i64>,
    user_name: Option<String>,
    created_at: String,
    balance_after_c: i64,
    paid_cash: bool,
}

#[derive(FromRow)]
struct LineRow {
    id: i64,
    operation_id: i64,
    description: String,
    product_id: Option<i64>,
    units: i64,
    unit_price_c: i64,
    amount_c: i64,
}

/// SELECT base de una operación. `balance_after_c` es el saldo acumulado del
/// cliente hasta esa operación inclusive (los ids crecen con el tiempo).
const OPERATION_SELECT: &str =
    "SELECT o.id, o.cliente_id AS customer_id, c.nombre AS customer_name,
        c.apodo AS customer_nickname, o.tipo AS kind, o.total_c, o.nota AS note,
        o.revierte_a AS reverses_id, o.revertida_por AS reversed_by_id,
        o.usuario_id AS user_id, u.nombre AS user_name, o.creado_en AS created_at,
        (SELECT COALESCE(SUM(o2.total_c), 0) FROM operaciones o2
          WHERE o2.cliente_id = o.cliente_id AND o2.id <= o.id) AS balance_after_c,
        o.pago_efectivo AS paid_cash
    FROM operaciones o
    JOIN clientes c ON c.id = o.cliente_id
    LEFT JOIN usuarios u ON u.id = o.usuario_id";

/// Filtros de los listados de operaciones. `start`/`end` son ISO UTC
/// (`creado_en >= start AND creado_en < end`).
#[derive(Debug, Default, Clone)]
pub struct OperationFilter {
    pub start: Option<String>,
    pub end: Option<String>,
    pub kind: Option<String>,
    pub customer_id: Option<i64>,
    pub user_id: Option<i64>,
}

impl OperationFilter {
    fn push_where(&self, qb: &mut QueryBuilder<'_, Sqlite>) {
        qb.push(" WHERE 1 = 1");
        if let Some(s) = &self.start {
            qb.push(" AND o.creado_en >= ").push_bind(s.clone());
        }
        if let Some(e) = &self.end {
            qb.push(" AND o.creado_en < ").push_bind(e.clone());
        }
        if let Some(k) = &self.kind {
            qb.push(" AND o.tipo = ").push_bind(k.clone());
        }
        if let Some(c) = self.customer_id {
            qb.push(" AND o.cliente_id = ").push_bind(c);
        }
        if let Some(u) = self.user_id {
            qb.push(" AND o.usuario_id = ").push_bind(u);
        }
    }
}

/// Carga las líneas de varias operaciones con una sola consulta.
async fn load_lines(
    conn: &mut SqliteConnection,
    ids: &[i64],
) -> ApiResult<HashMap<i64, Vec<MovementLine>>> {
    let mut map: HashMap<i64, Vec<MovementLine>> = HashMap::new();
    if ids.is_empty() {
        return Ok(map);
    }
    let mut qb = QueryBuilder::<Sqlite>::new(
        "SELECT id, operacion_id AS operation_id, descripcion AS description,
                producto_id AS product_id, unidades AS units,
                precio_unitario_c AS unit_price_c, cantidad_c AS amount_c
         FROM movimientos_credito WHERE operacion_id IN (",
    );
    let mut sep = qb.separated(", ");
    for id in ids {
        sep.push_bind(*id);
    }
    qb.push(") ORDER BY operacion_id, id");
    let rows: Vec<LineRow> = qb.build_query_as().fetch_all(&mut *conn).await?;
    for r in rows {
        map.entry(r.operation_id).or_default().push(MovementLine {
            id: r.id,
            description: r.description,
            product_id: r.product_id,
            units: r.units,
            unit_price: Credits(r.unit_price_c),
            amount: Credits(r.amount_c),
        });
    }
    Ok(map)
}

async fn hydrate(
    conn: &mut SqliteConnection,
    rows: Vec<OperationRow>,
) -> ApiResult<Vec<Operation>> {
    let ids: Vec<i64> = rows.iter().map(|r| r.id).collect();
    let mut lines = load_lines(conn, &ids).await?;
    Ok(rows
        .into_iter()
        .map(|r| Operation {
            lines: lines.remove(&r.id).unwrap_or_default(),
            id: r.id,
            customer_id: r.customer_id,
            customer_name: r.customer_name,
            customer_nickname: r.customer_nickname,
            kind: r.kind,
            total: Credits(r.total_c),
            note: r.note,
            reverses_id: r.reverses_id,
            reversed_by_id: r.reversed_by_id,
            user_id: r.user_id,
            user_name: r.user_name,
            created_at: r.created_at,
            balance_after: Credits(r.balance_after_c),
            paid_cash: r.paid_cash,
        })
        .collect())
}

/// Página de operaciones, de la más reciente a la más antigua, y el total.
pub async fn list_operations(
    conn: &mut SqliteConnection,
    filter: &OperationFilter,
    limit: i64,
    offset: i64,
) -> ApiResult<(Vec<Operation>, i64)> {
    let mut count = QueryBuilder::<Sqlite>::new("SELECT COUNT(*) FROM operaciones o");
    filter.push_where(&mut count);
    let total: i64 = count.build_query_scalar().fetch_one(&mut *conn).await?;

    let mut qb = QueryBuilder::<Sqlite>::new(OPERATION_SELECT);
    filter.push_where(&mut qb);
    qb.push(" ORDER BY o.id DESC LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);
    let rows: Vec<OperationRow> = qb.build_query_as().fetch_all(&mut *conn).await?;
    Ok((hydrate(conn, rows).await?, total))
}

pub async fn find_operation(conn: &mut SqliteConnection, id: i64) -> ApiResult<Option<Operation>> {
    let sql = format!("{OPERATION_SELECT} WHERE o.id = ?");
    let row: Option<OperationRow> = sqlx::query_as(&sql)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    match row {
        Some(r) => Ok(hydrate(conn, vec![r]).await?.pop()),
        None => Ok(None),
    }
}

/// Saldo actual de un cliente, en centésimos.
pub async fn balance(conn: &mut SqliteConnection, customer_id: i64) -> ApiResult<i64> {
    Ok(
        sqlx::query_scalar(
            "SELECT COALESCE(SUM(total_c), 0) FROM operaciones WHERE cliente_id = ?",
        )
        .bind(customer_id)
        .fetch_one(&mut *conn)
        .await?,
    )
}

// ---------------------------------------------------------------------------
// Resumen de clientes
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerSummary {
    pub id: i64,
    pub name: String,
    pub nickname: Option<String>,
    pub phone: Option<String>,
    pub active: bool,
    pub balance: Credits,
    pub has_photo: bool,
    pub photo_version: Option<String>,
    pub last_activity_at: Option<String>,
}

#[derive(FromRow)]
pub struct CustomerSummaryRow {
    id: i64,
    name: String,
    nickname: Option<String>,
    phone: Option<String>,
    active: bool,
    balance_c: i64,
    photo_version: Option<String>,
    last_activity_at: Option<String>,
}

impl From<CustomerSummaryRow> for CustomerSummary {
    fn from(r: CustomerSummaryRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            nickname: r.nickname,
            phone: r.phone,
            active: r.active,
            balance: Credits(r.balance_c),
            has_photo: r.photo_version.is_some(),
            photo_version: r.photo_version,
            last_activity_at: r.last_activity_at,
        }
    }
}

/// FROM con el saldo y la última actividad agregados por cliente (alias `b`) y
/// la versión de la foto (alias `f`). Se completa con WHERE/ORDER BY.
pub const CUSTOMER_SUMMARY_SELECT: &str = "SELECT c.id, c.nombre AS name, c.apodo AS nickname,
        c.telefono AS phone, c.activo AS active, COALESCE(b.saldo, 0) AS balance_c,
        f.actualizado_en AS photo_version, b.ultima AS last_activity_at
    FROM clientes c
    LEFT JOIN (SELECT cliente_id, SUM(total_c) AS saldo, MAX(creado_en) AS ultima
               FROM operaciones GROUP BY cliente_id) b ON b.cliente_id = c.id
    LEFT JOIN clientes_fotos f ON f.cliente_id = c.id";

/// Resumen de un solo cliente.
pub async fn customer_summary(
    conn: &mut SqliteConnection,
    id: i64,
) -> ApiResult<Option<CustomerSummary>> {
    let sql = "SELECT c.id, c.nombre AS name, c.apodo AS nickname, c.telefono AS phone,
                c.activo AS active,
                (SELECT COALESCE(SUM(total_c), 0) FROM operaciones WHERE cliente_id = c.id)
                    AS balance_c,
                (SELECT actualizado_en FROM clientes_fotos WHERE cliente_id = c.id)
                    AS photo_version,
                (SELECT MAX(creado_en) FROM operaciones WHERE cliente_id = c.id)
                    AS last_activity_at
         FROM clientes c WHERE c.id = ?";
    let row: Option<CustomerSummaryRow> = sqlx::query_as(sql)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    Ok(row.map(Into::into))
}

// ---------------------------------------------------------------------------
// Escritura: crear y revertir operaciones
// ---------------------------------------------------------------------------
//
// Estas funciones reciben una conexión con una transacción ya abierta (idealmente
// `BEGIN IMMEDIATE`) para que el llamador pueda combinarlas con otras escrituras
// (p. ej. inscribir a un jugador y cobrarle) de forma atómica. No validan
// permisos ni registran actividad: eso le toca al llamador.

/// Línea ya validada, lista para insertar.
#[derive(Debug, Clone)]
pub struct NewLine {
    pub description: String,
    pub product_id: Option<i64>,
    pub units: i64,
    /// Siempre positivo.
    pub unit_price_c: i64,
    /// Con signo.
    pub amount_c: i64,
}

impl NewLine {
    /// Línea simple de una unidad (inscripciones y premios).
    pub fn single(description: impl Into<String>, amount_c: i64) -> Self {
        Self {
            description: description.into(),
            product_id: None,
            units: 1,
            unit_price_c: amount_c.abs(),
            amount_c,
        }
    }
}

/// Operación por crear.
#[derive(Debug, Clone)]
pub struct NewOperation<'a> {
    pub customer_id: i64,
    pub kind: &'a str,
    pub note: Option<&'a str>,
    pub client_request_id: Option<&'a str>,
    pub tournament_id: Option<i64>,
    pub user_id: Option<i64>,
    pub device: Option<&'a str>,
    pub lines: Vec<NewLine>,
    /// Si es `false` y el saldo resultante queda negativo → `INSUFFICIENT_CREDITS`.
    pub allow_negative: bool,
}

/// Resultado de [`create_operation`].
#[derive(Debug, Clone)]
pub struct CreatedOperation {
    pub id: i64,
    pub total_c: i64,
    /// Avisos de stock (solo COMPRA).
    pub warnings: Vec<String>,
}

/// Comprueba que el cliente exista (404) y esté activo (422). Devuelve su nombre.
pub async fn active_customer_name(
    conn: &mut SqliteConnection,
    customer_id: i64,
) -> ApiResult<String> {
    let customer: Option<(String, bool)> =
        sqlx::query_as("SELECT nombre, activo FROM clientes WHERE id = ?")
            .bind(customer_id)
            .fetch_optional(&mut *conn)
            .await?;
    let (name, active) =
        customer.ok_or_else(|| ApiError::not_found("No se encontró el cliente"))?;
    if !active {
        return Err(ApiError::validation("El cliente está desactivado"));
    }
    Ok(name)
}

/// Inserta una operación con sus líneas, aplicando la regla de saldo y
/// descontando stock en las COMPRA. El total es la suma de las líneas.
pub async fn create_operation(
    conn: &mut SqliteConnection,
    op: &NewOperation<'_>,
) -> ApiResult<CreatedOperation> {
    let total_c = op
        .lines
        .iter()
        .try_fold(0i64, |acc, l| {
            acc.checked_add(l.amount_c)
                .filter(|t| t.abs() <= MAX_CREDITS_C)
        })
        .ok_or_else(|| ApiError::validation("El total de la operación es demasiado grande"))?;

    if total_c < 0 && !op.allow_negative {
        let balance = balance(conn, op.customer_id).await?;
        if balance + total_c < 0 {
            return Err(ApiError::insufficient_credits(balance, -total_c));
        }
    }

    let now = now_iso();
    let op_id = sqlx::query(
        "INSERT INTO operaciones (cliente_id, tipo, total_c, nota, client_request_id, torneo_id,
                                  usuario_id, dispositivo, creado_en)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(op.customer_id)
    .bind(op.kind)
    .bind(total_c)
    .bind(op.note)
    .bind(op.client_request_id)
    .bind(op.tournament_id)
    .bind(op.user_id)
    .bind(op.device)
    .bind(&now)
    .execute(&mut *conn)
    .await?
    .last_insert_rowid();

    let mut stock_units: BTreeMap<i64, i64> = BTreeMap::new();
    for line in &op.lines {
        sqlx::query(
            "INSERT INTO movimientos_credito (operacion_id, cliente_id, tipo, descripcion,
                 producto_id, unidades, precio_unitario_c, cantidad_c, creado_en)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(op_id)
        .bind(op.customer_id)
        .bind(op.kind)
        .bind(&line.description)
        .bind(line.product_id)
        .bind(line.units)
        .bind(line.unit_price_c)
        .bind(line.amount_c)
        .bind(&now)
        .execute(&mut *conn)
        .await?;
        if op.kind == "COMPRA"
            && let Some(pid) = line.product_id
        {
            *stock_units.entry(pid).or_default() += line.units;
        }
    }

    // Stock: se descuenta y se avisa si se agotó o quedó negativo (no bloquea).
    let mut warnings = Vec::new();
    // Fase 8: cada descuento queda en el kárdex como COMPRA_CREDITO.
    for (pid, units) in stock_units {
        let changed = crate::inventory::change_stock(
            conn,
            &crate::inventory::StockChange {
                product_id: pid,
                kind: "COMPRA_CREDITO",
                units: -units,
                reason: Some(&format!("Operación {op_id}")),
                user_id: op.user_id,
                ..Default::default()
            },
        )
        .await?;
        if let Some((_, stock)) = changed
            && stock <= 0
        {
            let name: String = sqlx::query_scalar("SELECT nombre FROM productos WHERE id = ?")
                .bind(pid)
                .fetch_one(&mut *conn)
                .await?;
            warnings.push(format!("Quedan {stock} de {name}"));
        }
    }

    Ok(CreatedOperation {
        id: op_id,
        total_c,
        warnings,
    })
}

/// Resultado de [`reverse_operation`].
#[derive(Debug, Clone)]
pub struct ReversedOperation {
    /// Id del REVERSO creado.
    pub id: i64,
    pub original_id: i64,
    pub original_kind: String,
    pub customer_id: i64,
    /// Total del REVERSO (signo contrario al original).
    pub total_c: i64,
}

/// Crea el REVERSO de una operación: líneas en signo contrario, `revertida_por`
/// en la original y, si era una COMPRA, devuelve el stock. Hereda el
/// `torneo_id` de la original. No se bloquea por saldo (es una corrección).
///
/// Errores: 404 si no existe, 409 si es un REVERSO o ya fue revertida.
pub async fn reverse_operation(
    conn: &mut SqliteConnection,
    id: i64,
    reason: &str,
    user_id: Option<i64>,
    device: Option<&str>,
) -> ApiResult<ReversedOperation> {
    /// (cliente, tipo, total, revertida_por, torneo)
    type OriginalRow = (i64, String, i64, Option<i64>, Option<i64>);
    let original: Option<OriginalRow> = sqlx::query_as(
        "SELECT cliente_id, tipo, total_c, revertida_por, torneo_id FROM operaciones WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    let (customer_id, kind, total_c, reversed_by, tournament_id) =
        original.ok_or_else(|| ApiError::not_found("No se encontró la operación"))?;
    if kind == "REVERSO" {
        return Err(ApiError::conflict("No se puede revertir un reverso"));
    }
    if reversed_by.is_some() {
        return Err(ApiError::conflict("Esta operación ya fue revertida"));
    }

    let now = now_iso();
    let reverse_id = sqlx::query(
        "INSERT INTO operaciones (cliente_id, tipo, total_c, nota, revierte_a, torneo_id,
                                  usuario_id, dispositivo, creado_en)
         VALUES (?, 'REVERSO', ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(customer_id)
    .bind(-total_c)
    .bind(reason)
    .bind(id)
    .bind(tournament_id)
    .bind(user_id)
    .bind(device)
    .bind(&now)
    .execute(&mut *conn)
    .await?
    .last_insert_rowid();

    sqlx::query(
        "INSERT INTO movimientos_credito (operacion_id, cliente_id, tipo, descripcion,
             producto_id, unidades, precio_unitario_c, cantidad_c, creado_en)
         SELECT ?, cliente_id, 'REVERSO', descripcion, producto_id, unidades,
                precio_unitario_c, -cantidad_c, ?
         FROM movimientos_credito WHERE operacion_id = ? ORDER BY id",
    )
    .bind(reverse_id)
    .bind(&now)
    .bind(id)
    .execute(&mut *conn)
    .await?;

    sqlx::query("UPDATE operaciones SET revertida_por = ? WHERE id = ?")
        .bind(reverse_id)
        .bind(id)
        .execute(&mut *conn)
        .await?;

    // Una compra revertida devuelve sus unidades al stock.
    // Fase 8: con su movimiento COMPRA_CREDITO (positivo) en el kárdex.
    if kind == "COMPRA" {
        let units: Vec<(i64, i64)> = sqlx::query_as(
            "SELECT producto_id, SUM(unidades) FROM movimientos_credito
             WHERE operacion_id = ? AND producto_id IS NOT NULL
             GROUP BY producto_id ORDER BY producto_id",
        )
        .bind(id)
        .fetch_all(&mut *conn)
        .await?;
        let reason = format!("Reverso de la operación {id}");
        for (pid, n) in units {
            crate::inventory::change_stock(
                conn,
                &crate::inventory::StockChange {
                    product_id: pid,
                    kind: "COMPRA_CREDITO",
                    units: n,
                    reason: Some(&reason),
                    user_id,
                    ..Default::default()
                },
            )
            .await?;
        }
    }

    Ok(ReversedOperation {
        id: reverse_id,
        original_id: id,
        original_kind: kind,
        customer_id,
        total_c: -total_c,
    })
}
