//! Catálogo de productos (fase 2) con códigos de barras, costo y existencia
//! mínima (fase 8).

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
    auth::{AuthUser, RequireAdmin},
    error::{ApiError, ApiJson, ApiResult},
    inventory::{self, StockChange},
    money::{Credits, parse_credits},
    settings::double_option,
    state::AppState,
    text,
    util::now_iso,
};

/// Límite del stock y de `stockDelta`, para evitar desbordes.
pub const MAX_STOCK: i64 = 1_000_000;
/// Códigos de barras por producto.
const MAX_BARCODES: usize = 20;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Product {
    id: i64,
    name: String,
    category: Option<String>,
    game_id: Option<i64>,
    price: Credits,
    track_stock: bool,
    stock: Option<i64>,
    active: bool,
    created_at: String,
    updated_at: String,
    barcodes: Vec<String>,
    /// Solo ADMIN; para STAFF siempre `null`.
    cost: Option<Credits>,
    min_stock: Option<i64>,
    low_stock: bool,
}

#[derive(FromRow, Clone)]
pub struct ProductRow {
    pub id: i64,
    pub name: String,
    pub category: Option<String>,
    pub game_id: Option<i64>,
    pub price_c: i64,
    pub track_stock: bool,
    pub stock: Option<i64>,
    pub active: bool,
    pub created_at: String,
    pub updated_at: String,
    pub cost_c: Option<i64>,
    pub min_stock: Option<i64>,
}

impl ProductRow {
    fn into_product(self, barcodes: Vec<String>, is_admin: bool) -> Product {
        let low_stock =
            self.track_stock && self.min_stock.is_some_and(|m| self.stock.unwrap_or(0) <= m);
        Product {
            id: self.id,
            name: self.name,
            category: self.category,
            game_id: self.game_id,
            price: Credits(self.price_c),
            track_stock: self.track_stock,
            stock: self.stock,
            active: self.active,
            created_at: self.created_at,
            updated_at: self.updated_at,
            barcodes,
            cost: if is_admin {
                self.cost_c.map(Credits)
            } else {
                None
            },
            min_stock: self.min_stock,
            low_stock,
        }
    }
}

pub const PRODUCT_SELECT: &str = "SELECT p.id, p.nombre AS name, p.categoria AS category,
        p.juego_id AS game_id, p.precio_c AS price_c, p.controlar_stock AS track_stock,
        p.stock, p.activo AS active, p.creado_en AS created_at, p.actualizado_en AS updated_at,
        p.costo_c AS cost_c, p.stock_minimo AS min_stock
    FROM productos p";

/// Condición SQL de "existencias bajas" sobre el alias `p`.
pub const LOW_STOCK_SQL: &str = "p.controlar_stock = 1 AND p.stock_minimo IS NOT NULL
     AND COALESCE(p.stock, 0) <= p.stock_minimo";

/// Convierte filas en `Product` cargando sus códigos con una sola consulta.
pub async fn hydrate(
    conn: &mut SqliteConnection,
    rows: Vec<ProductRow>,
    is_admin: bool,
) -> ApiResult<Vec<Product>> {
    let mut codes: HashMap<i64, Vec<String>> = HashMap::new();
    if !rows.is_empty() {
        let mut qb = QueryBuilder::<Sqlite>::new(
            "SELECT producto_id, codigo FROM productos_codigos WHERE producto_id IN (",
        );
        let mut sep = qb.separated(", ");
        for r in &rows {
            sep.push_bind(r.id);
        }
        qb.push(") ORDER BY producto_id, rowid");
        let pairs: Vec<(i64, String)> = qb.build_query_as().fetch_all(&mut *conn).await?;
        for (pid, code) in pairs {
            codes.entry(pid).or_default().push(code);
        }
    }
    Ok(rows
        .into_iter()
        .map(|r| {
            let c = codes.remove(&r.id).unwrap_or_default();
            r.into_product(c, is_admin)
        })
        .collect())
}

pub async fn find_row(conn: &mut SqliteConnection, id: i64) -> ApiResult<ProductRow> {
    let sql = format!("{PRODUCT_SELECT} WHERE p.id = ?");
    sqlx::query_as(&sql)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| ApiError::not_found("No se encontró el producto"))
}

pub async fn find(conn: &mut SqliteConnection, id: i64, is_admin: bool) -> ApiResult<Product> {
    let row = find_row(conn, id).await?;
    Ok(hydrate(conn, vec![row], is_admin)
        .await?
        .pop()
        .expect("un producto"))
}

fn search_of(name: &str, category: Option<&str>) -> String {
    text::search_blob([Some(name), category].into_iter().flatten())
}

fn validate_price(price: f64) -> ApiResult<i64> {
    let c = parse_credits(price, "El precio")?;
    if c <= 0 {
        return Err(ApiError::validation("El precio debe ser mayor a 0"));
    }
    Ok(c)
}

pub fn validate_cost(cost: f64, label: &str) -> ApiResult<i64> {
    let c = parse_credits(cost, label)?;
    if c < 0 {
        return Err(ApiError::validation(format!(
            "{label} no puede ser negativo"
        )));
    }
    Ok(c)
}

fn validate_stock(stock: i64, label: &str) -> ApiResult<i64> {
    if stock.abs() > MAX_STOCK {
        return Err(ApiError::validation(format!("{label} está fuera de rango")));
    }
    Ok(stock)
}

fn validate_min_stock(min: Option<i64>) -> ApiResult<Option<i64>> {
    if let Some(m) = min
        && !(0..=MAX_STOCK).contains(&m)
    {
        return Err(ApiError::validation(format!(
            "La existencia mínima debe estar entre 0 y {MAX_STOCK}"
        )));
    }
    Ok(min)
}

/// Recorta, valida (1..64) y quita duplicados de una lista de códigos.
fn normalize_barcodes(codes: &[String]) -> ApiResult<Vec<String>> {
    if codes.len() > MAX_BARCODES {
        return Err(ApiError::validation(format!(
            "Un producto admite como máximo {MAX_BARCODES} códigos"
        )));
    }
    let mut out: Vec<String> = Vec::with_capacity(codes.len());
    for c in codes {
        let code = text::required(c, "El código de barras", 1, 64)?;
        if !out.contains(&code) {
            out.push(code);
        }
    }
    Ok(out)
}

/// 409 si algún código ya pertenece a otro producto.
async fn ensure_codes_free(
    conn: &mut SqliteConnection,
    codes: &[String],
    product_id: Option<i64>,
) -> ApiResult<()> {
    for code in codes {
        let owner: Option<(i64, String)> = sqlx::query_as(
            "SELECT p.id, p.nombre FROM productos_codigos c JOIN productos p ON p.id = c.producto_id
             WHERE c.codigo = ?",
        )
        .bind(code)
        .fetch_optional(&mut *conn)
        .await?;
        if let Some((id, name)) = owner
            && Some(id) != product_id
        {
            return Err(ApiError::conflict(format!(
                "El código {code} ya está asignado a «{name}»"
            ))
            .with_field("productId", id)
            .with_field("productName", name));
        }
    }
    Ok(())
}

async fn replace_codes(
    conn: &mut SqliteConnection,
    product_id: i64,
    codes: &[String],
) -> ApiResult<()> {
    sqlx::query("DELETE FROM productos_codigos WHERE producto_id = ?")
        .bind(product_id)
        .execute(&mut *conn)
        .await?;
    for code in codes {
        sqlx::query("INSERT INTO productos_codigos (codigo, producto_id) VALUES (?, ?)")
            .bind(code)
            .bind(product_id)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

async fn validate_game(conn: &mut SqliteConnection, game_id: Option<i64>) -> ApiResult<()> {
    if let Some(g) = game_id {
        let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM juegos WHERE id = ?")
            .bind(g)
            .fetch_optional(&mut *conn)
            .await?;
        if exists.is_none() {
            return Err(ApiError::validation(format!("El juego {g} no existe")));
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Lectura
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListQuery {
    q: Option<String>,
    status: Option<String>,
    category: Option<String>,
    game_id: Option<i64>,
    low_stock: Option<bool>,
}

pub async fn list(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<ListQuery>,
) -> ApiResult<Json<Vec<Product>>> {
    let mut qb = QueryBuilder::<Sqlite>::new(PRODUCT_SELECT);
    qb.push(" WHERE 1 = 1");
    match query.status.as_deref().unwrap_or("active") {
        "active" => {
            qb.push(" AND p.activo = 1");
        }
        "inactive" => {
            qb.push(" AND p.activo = 0");
        }
        "all" => {}
        _ => {
            return Err(ApiError::validation(
                "status debe ser active, inactive o all",
            ));
        }
    }
    if let Some(c) = query
        .category
        .as_deref()
        .map(str::trim)
        .filter(|c| !c.is_empty())
    {
        qb.push(" AND p.categoria = ")
            .push_bind(c.to_string())
            .push(" COLLATE NOCASE");
    }
    if let Some(g) = query.game_id {
        qb.push(" AND p.juego_id = ").push_bind(g);
    }
    if query.low_stock == Some(true) {
        qb.push(" AND ").push(LOW_STOCK_SQL);
    }
    let term = query.q.as_deref().unwrap_or("").trim().to_string();
    let patterns = text::like_patterns(&term);
    if !patterns.is_empty() {
        // Por nombre/categoría (todas las palabras) o por código exacto.
        qb.push(" AND ((1 = 1");
        for p in patterns {
            qb.push(" AND p.busqueda LIKE ")
                .push_bind(p)
                .push(" ESCAPE '\\'");
        }
        qb.push(") OR p.id IN (SELECT producto_id FROM productos_codigos WHERE codigo = ")
            .push_bind(term)
            .push("))");
    }
    qb.push(
        " ORDER BY p.categoria IS NULL, p.categoria COLLATE NOCASE, p.nombre COLLATE NOCASE, p.id",
    );
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let rows: Vec<ProductRow> = qb.build_query_as().fetch_all(&mut *conn).await?;
    Ok(Json(hydrate(&mut conn, rows, user.is_admin()).await?))
}

/// `GET /api/products/by-code/{code}`: producto activo con ese código.
pub async fn by_code(
    State(state): State<AppState>,
    user: AuthUser,
    Path(code): Path<String>,
) -> ApiResult<Json<Product>> {
    let code = code.trim().to_string();
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let sql = format!(
        "{PRODUCT_SELECT} JOIN productos_codigos c ON c.producto_id = p.id
         WHERE c.codigo = ? AND p.activo = 1"
    );
    let row: Option<ProductRow> = sqlx::query_as(&sql)
        .bind(&code)
        .fetch_optional(&mut *conn)
        .await?;
    let row = row.ok_or_else(|| ApiError::not_found(format!("Código {code} no registrado")))?;
    Ok(Json(
        hydrate(&mut conn, vec![row], user.is_admin())
            .await?
            .pop()
            .expect("un producto"),
    ))
}

pub async fn categories(
    State(state): State<AppState>,
    _user: AuthUser,
) -> ApiResult<Json<Vec<String>>> {
    let cats: Vec<String> = sqlx::query_scalar(
        "SELECT MIN(categoria) FROM productos WHERE categoria IS NOT NULL
         GROUP BY categoria COLLATE NOCASE ORDER BY MIN(categoria) COLLATE NOCASE",
    )
    .fetch_all(&state.db.pool().await)
    .await?;
    Ok(Json(cats))
}

// ---------------------------------------------------------------------------
// Alta y edición (ADMIN)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBody {
    name: String,
    category: Option<String>,
    game_id: Option<i64>,
    price: f64,
    track_stock: Option<bool>,
    stock: Option<i64>,
    barcodes: Option<Vec<String>>,
    cost: Option<f64>,
    min_stock: Option<i64>,
}

pub async fn create(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
    ApiJson(body): ApiJson<CreateBody>,
) -> ApiResult<(StatusCode, Json<Product>)> {
    let name = text::required(&body.name, "El nombre", 1, 80)?;
    let category = text::optional(body.category.as_deref(), "La categoría", 40)?;
    let price = validate_price(body.price)?;
    let track = body.track_stock.unwrap_or(false);
    let stock = if track {
        Some(validate_stock(body.stock.unwrap_or(0), "El stock")?)
    } else {
        None
    };
    let codes = normalize_barcodes(body.barcodes.as_deref().unwrap_or(&[]))?;
    let cost = body
        .cost
        .map(|c| validate_cost(c, "El costo"))
        .transpose()?;
    let min_stock = validate_min_stock(body.min_stock)?;

    let pool = state.db.pool().await;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    validate_game(&mut tx, body.game_id).await?;
    ensure_codes_free(&mut tx, &codes, None).await?;
    let now = now_iso();
    let id = sqlx::query(
        "INSERT INTO productos (nombre, categoria, juego_id, precio_c, controlar_stock, stock,
                               busqueda, creado_en, actualizado_en, costo_c, stock_minimo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&name)
    .bind(&category)
    .bind(body.game_id)
    .bind(price)
    .bind(track)
    .bind(stock)
    .bind(search_of(&name, category.as_deref()))
    .bind(&now)
    .bind(&now)
    .bind(cost)
    .bind(min_stock)
    .execute(&mut *tx)
    .await?
    .last_insert_rowid();
    replace_codes(&mut tx, id, &codes).await?;
    if let Some(s) = stock
        && s != 0
    {
        inventory::record(
            &mut tx,
            &StockChange {
                product_id: id,
                kind: "AJUSTE",
                units: s,
                unit_cost_c: cost,
                reason: Some("Existencia inicial"),
                user_id: Some(admin.id),
                ..Default::default()
            },
            s,
        )
        .await?;
    }
    let product = find(&mut tx, id, true).await?;
    tx.commit().await?;

    activity::log(
        &pool,
        Some(admin.id),
        activity::PRODUCT_CREATED,
        Some(json!({ "productId": id, "name": name, "price": Credits(price) })),
        admin.device.as_deref(),
    )
    .await;
    Ok((StatusCode::CREATED, Json(product)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBody {
    name: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    category: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    game_id: Option<Option<i64>>,
    price: Option<f64>,
    track_stock: Option<bool>,
    stock: Option<i64>,
    stock_delta: Option<i64>,
    active: Option<bool>,
    barcodes: Option<Vec<String>>,
    #[serde(default, deserialize_with = "double_option")]
    cost: Option<Option<f64>>,
    #[serde(default, deserialize_with = "double_option")]
    min_stock: Option<Option<i64>>,
}

pub async fn update(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
    Path(id): Path<i64>,
    ApiJson(body): ApiJson<UpdateBody>,
) -> ApiResult<Json<Product>> {
    let pool = state.db.pool().await;
    // BEGIN IMMEDIATE: `stockDelta` lee y escribe el stock, igual que un cobro.
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let current = find_row(&mut tx, id).await?;

    let name = match &body.name {
        Some(n) => text::required(n, "El nombre", 1, 80)?,
        None => current.name.clone(),
    };
    let category = match &body.category {
        Some(c) => text::optional(c.as_deref(), "La categoría", 40)?,
        None => current.category.clone(),
    };
    let game_id = match body.game_id {
        Some(g) => {
            validate_game(&mut tx, g).await?;
            g
        }
        None => current.game_id,
    };
    let price = match body.price {
        Some(p) => validate_price(p)?,
        None => current.price_c,
    };
    let cost = match body.cost {
        Some(c) => c.map(|c| validate_cost(c, "El costo")).transpose()?,
        None => current.cost_c,
    };
    let min_stock = match body.min_stock {
        Some(m) => validate_min_stock(m)?,
        None => current.min_stock,
    };
    let track = body.track_stock.unwrap_or(current.track_stock);
    if body.stock.is_some() && body.stock_delta.is_some() {
        return Err(ApiError::validation("Envía stock o stockDelta, no ambos"));
    }
    let stock = if track {
        let base = match body.stock {
            Some(s) => validate_stock(s, "El stock")?,
            None => current.stock.unwrap_or(0),
        };
        match body.stock_delta {
            Some(d) => validate_stock(
                base.checked_add(validate_stock(d, "La entrada de inventario")?)
                    .unwrap_or(i64::MAX),
                "El stock",
            )
            .map(Some)?,
            None => Some(base),
        }
    } else {
        if body.stock_delta.is_some_and(|d| d != 0) {
            return Err(ApiError::validation("El producto no controla stock"));
        }
        None
    };
    let active = body.active.unwrap_or(current.active);

    let current_codes: Vec<String> = sqlx::query_scalar(
        "SELECT codigo FROM productos_codigos WHERE producto_id = ? ORDER BY rowid",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let codes = match &body.barcodes {
        Some(list) => {
            let codes = normalize_barcodes(list)?;
            ensure_codes_free(&mut tx, &codes, Some(id)).await?;
            codes
        }
        None => current_codes.clone(),
    };

    let mut changes = serde_json::Map::new();
    if name != current.name {
        changes.insert("name".into(), json!(name));
    }
    if category != current.category {
        changes.insert("category".into(), json!(category));
    }
    if game_id != current.game_id {
        changes.insert("gameId".into(), json!(game_id));
    }
    if price != current.price_c {
        changes.insert("price".into(), json!(Credits(price)));
    }
    if track != current.track_stock {
        changes.insert("trackStock".into(), json!(track));
    }
    if stock != current.stock {
        changes.insert("stock".into(), json!(stock));
        if let Some(d) = body.stock_delta {
            changes.insert("stockDelta".into(), json!(d));
        }
    }
    if active != current.active {
        changes.insert("active".into(), json!(active));
    }
    if cost != current.cost_c {
        changes.insert("cost".into(), json!(cost.map(Credits)));
    }
    if min_stock != current.min_stock {
        changes.insert("minStock".into(), json!(min_stock));
    }
    if codes != current_codes {
        changes.insert("barcodes".into(), json!(codes));
    }

    if !changes.is_empty() {
        sqlx::query(
            "UPDATE productos SET nombre = ?, categoria = ?, juego_id = ?, precio_c = ?,
                    controlar_stock = ?, stock = ?, activo = ?, busqueda = ?, actualizado_en = ?,
                    costo_c = ?, stock_minimo = ?
             WHERE id = ?",
        )
        .bind(&name)
        .bind(&category)
        .bind(game_id)
        .bind(price)
        .bind(track)
        .bind(stock)
        .bind(active)
        .bind(search_of(&name, category.as_deref()))
        .bind(now_iso())
        .bind(cost)
        .bind(min_stock)
        .bind(id)
        .execute(&mut *tx)
        .await?;
        if codes != current_codes {
            replace_codes(&mut tx, id, &codes).await?;
        }
        // Fase 8: el cambio de existencia queda en el kárdex como ajuste.
        if let Some(new_stock) = stock {
            let before = if current.track_stock {
                current.stock.unwrap_or(0)
            } else {
                0
            };
            if new_stock != before {
                let reason = if current.track_stock {
                    "Ajuste"
                } else {
                    "Existencia inicial"
                };
                inventory::record(
                    &mut tx,
                    &StockChange {
                        product_id: id,
                        kind: "AJUSTE",
                        units: new_stock - before,
                        reason: Some(reason),
                        user_id: Some(admin.id),
                        ..Default::default()
                    },
                    new_stock,
                )
                .await?;
            }
        }
    }
    let product = find(&mut tx, id, true).await?;
    tx.commit().await?;

    if !changes.is_empty() {
        changes.insert("productId".into(), json!(id));
        activity::log(
            &pool,
            Some(admin.id),
            activity::PRODUCT_UPDATED,
            Some(serde_json::Value::Object(changes)),
            admin.device.as_deref(),
        )
        .await;
    }
    Ok(Json(product))
}
