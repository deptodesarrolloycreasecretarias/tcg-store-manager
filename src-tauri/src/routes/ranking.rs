//! Rutas del ranking mensual, las tablas de puntos y los ajustes
//! (docs/API_FASE5.md). La lógica vive en `crate::ranking`.

use std::collections::{BTreeMap, HashMap};

use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use chrono::Datelike;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, Sqlite, SqliteConnection, SqlitePool, Transaction};

use crate::{
    activity,
    auth::{AuthUser, RequireAdmin},
    error::{ApiError, ApiJson, ApiResult},
    money::{Credits, format_credits, parse_credits},
    ranking::{
        self, AJUSTE, MAX_POINTS_C, Points, PointsRules, PointsTable, Ranking, RankingRow,
        TABLE_SELECT, TableRow,
    },
    state::AppState,
    text,
    util::{self, current_month, months_between, now_iso, parse_date, parse_month},
};

/// Máximo de meses de un rango del ranking.
pub const MAX_RANGE_MONTHS: i32 = 12;

async fn begin(pool: &SqlitePool) -> ApiResult<Transaction<'static, Sqlite>> {
    Ok(pool.begin_with("BEGIN IMMEDIATE").await?)
}

async fn log(pool: &SqlitePool, user: &AuthUser, action: &str, detail: serde_json::Value) {
    activity::log(
        pool,
        Some(user.id),
        action,
        Some(detail),
        user.device.as_deref(),
    )
    .await;
}

async fn check_game(conn: &mut SqliteConnection, game_id: Option<i64>) -> ApiResult<()> {
    if let Some(g) = game_id {
        let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM juegos WHERE id = ?")
            .bind(g)
            .fetch_optional(&mut *conn)
            .await?;
        if exists.is_none() {
            return Err(ApiError::not_found("No se encontró el juego"));
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RankingQuery {
    month: Option<String>,
    to: Option<String>,
    game_id: Option<i64>,
    limit: Option<i64>,
}

/// Valida `month` (por defecto el actual) y `to` (≥ `month`, máx. 12 meses).
pub(crate) fn month_range(month: Option<&str>, to: Option<&str>) -> ApiResult<(String, String)> {
    let from = match month.filter(|m| !m.trim().is_empty()) {
        Some(m) => parse_month(m, "month")?,
        None => parse_month(&current_month(), "month")?,
    };
    let to = match to.filter(|m| !m.trim().is_empty()) {
        Some(m) => parse_month(m, "to")?,
        None => from,
    };
    if to < from {
        return Err(ApiError::validation(
            "El mes final no puede ser anterior al inicial",
        ));
    }
    if months_between(from, to) > MAX_RANGE_MONTHS {
        return Err(ApiError::validation(format!(
            "El rango no puede ser mayor a {MAX_RANGE_MONTHS} meses"
        )));
    }
    Ok((
        from.format("%Y-%m").to_string(),
        to.format("%Y-%m").to_string(),
    ))
}

pub async fn get(
    State(state): State<AppState>,
    _user: AuthUser,
    Query(q): Query<RankingQuery>,
) -> ApiResult<Json<Ranking>> {
    let (from, to) = month_range(q.month.as_deref(), q.to.as_deref())?;
    let limit = q.limit.unwrap_or(100).clamp(1, 1000) as usize;
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    check_game(&mut conn, q.game_id).await?;
    Ok(Json(
        ranking::compute(&mut conn, &from, &to, q.game_id, limit).await?,
    ))
}

pub async fn months(
    State(state): State<AppState>,
    _user: AuthUser,
) -> ApiResult<Json<Vec<String>>> {
    let pool = state.db.pool().await;
    let mut months: Vec<String> =
        sqlx::query_scalar("SELECT DISTINCT mes FROM puntos_ranking ORDER BY mes DESC")
            .fetch_all(&pool)
            .await?;
    let current = current_month();
    if !months.contains(&current) {
        months.push(current);
        months.sort_by(|a, b| b.cmp(a));
    }
    Ok(Json(months))
}

/// Top 5 general del mes actual para el dashboard.
#[derive(Serialize)]
pub struct DashboardRanking {
    pub month: String,
    pub top: Vec<RankingRow>,
}

pub async fn dashboard_ranking(conn: &mut SqliteConnection) -> ApiResult<DashboardRanking> {
    let month = current_month();
    let ranking = ranking::compute(conn, &month, &month, None, 5).await?;
    Ok(DashboardRanking {
        month,
        top: ranking.rows,
    })
}

// ---------------------------------------------------------------------------
// Ranking del cliente
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct YearQuery {
    year: Option<String>,
}

#[derive(Serialize)]
pub struct PointsAndRank {
    points: Points,
    rank: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRank {
    game_id: i64,
    game_name: String,
    game_color: String,
    points: Points,
    rank: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerMonth {
    month: String,
    general: Option<PointsAndRank>,
    by_game: Vec<GameRank>,
}

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct PointsEntry {
    id: i64,
    month: String,
    game_id: Option<i64>,
    game_name: Option<String>,
    tournament_id: Option<i64>,
    tournament_name: Option<String>,
    concept: String,
    units: Option<i64>,
    #[sqlx(rename = "puntos_c", try_from = "i64")]
    points: Credits,
    note: Option<String>,
    user_name: Option<String>,
    created_at: String,
}

#[derive(Serialize)]
pub struct CustomerRanking {
    year: i32,
    months: Vec<CustomerMonth>,
    entries: Vec<PointsEntry>,
}

const ENTRY_SELECT: &str = "SELECT pr.id, pr.mes AS month, pr.juego_id AS game_id,
        j.nombre AS game_name, pr.torneo_id AS tournament_id, t.nombre AS tournament_name,
        pr.concepto AS concept, pr.unidades AS units, pr.puntos_c, pr.nota AS note,
        u.nombre AS user_name, pr.creado_en AS created_at
    FROM puntos_ranking pr
    LEFT JOIN juegos j ON j.id = pr.juego_id
    LEFT JOIN torneos t ON t.id = pr.torneo_id
    LEFT JOIN usuarios u ON u.id = pr.usuario_id";

async fn load_entry(conn: &mut SqliteConnection, id: i64) -> ApiResult<PointsEntry> {
    let sql = format!("{ENTRY_SELECT} WHERE pr.id = ?");
    sqlx::query_as(&sql)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| ApiError::not_found("No se encontró el registro de puntos"))
}

pub async fn customer_ranking(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(customer_id): Path<i64>,
    Query(q): Query<YearQuery>,
) -> ApiResult<Json<CustomerRanking>> {
    let year = match q.year.as_deref().map(str::trim).filter(|y| !y.is_empty()) {
        Some(y) => y
            .parse::<i32>()
            .ok()
            .filter(|y| (2000..=9999).contains(y))
            .ok_or_else(|| ApiError::validation("year debe ser un año válido AAAA"))?,
        None => util::today_local().year(),
    };
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM clientes WHERE id = ?")
        .bind(customer_id)
        .fetch_optional(&mut *conn)
        .await?;
    if exists.is_none() {
        return Err(ApiError::not_found("No se encontró el cliente"));
    }
    let (from, to) = (format!("{year:04}-01"), format!("{year:04}-12"));

    // Puntos del año de todos los clientes por (mes, juego) para calcular las
    // posiciones de cada mes.
    let totals: Vec<(String, Option<i64>, i64, i64)> = sqlx::query_as(
        "SELECT mes, juego_id, cliente_id, SUM(puntos_c) FROM puntos_ranking
         WHERE mes >= ? AND mes <= ? GROUP BY mes, juego_id, cliente_id",
    )
    .bind(&from)
    .bind(&to)
    .fetch_all(&mut *conn)
    .await?;
    // mes → (general por cliente, juego → puntos por cliente)
    type MonthTotals = (HashMap<i64, i64>, BTreeMap<i64, HashMap<i64, i64>>);
    let mut by_month: BTreeMap<String, MonthTotals> = BTreeMap::new();
    for (month, game, customer, points) in totals {
        let (general, games) = by_month.entry(month).or_default();
        *general.entry(customer).or_default() += points;
        if let Some(g) = game {
            *games.entry(g).or_default().entry(customer).or_default() += points;
        }
    }
    let games: HashMap<i64, (String, String)> =
        sqlx::query_as::<_, (i64, String, String)>("SELECT id, nombre, color FROM juegos")
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .map(|(id, name, color)| (id, (name, color)))
            .collect();

    let mut months = Vec::new();
    for (month, (general, per_game)) in by_month.iter().rev() {
        if !general.contains_key(&customer_id) {
            continue;
        }
        let general_ranks = ranking::ranks_by_points(general);
        let mut by_game = Vec::new();
        for (game_id, totals) in per_game {
            if let Some(&points) = totals.get(&customer_id) {
                let ranks = ranking::ranks_by_points(totals);
                let (game_name, game_color) = games.get(game_id).cloned().unwrap_or_default();
                by_game.push(GameRank {
                    game_id: *game_id,
                    game_name,
                    game_color,
                    points: Credits(points),
                    rank: ranks[&customer_id],
                });
            }
        }
        months.push(CustomerMonth {
            month: month.clone(),
            general: Some(PointsAndRank {
                points: Credits(general[&customer_id]),
                rank: general_ranks[&customer_id],
            }),
            by_game,
        });
    }

    let sql = format!(
        "{ENTRY_SELECT} WHERE pr.cliente_id = ? AND pr.mes >= ? AND pr.mes <= ?
         ORDER BY pr.mes DESC, pr.creado_en DESC, pr.id DESC"
    );
    let entries: Vec<PointsEntry> = sqlx::query_as(&sql)
        .bind(customer_id)
        .bind(&from)
        .bind(&to)
        .fetch_all(&mut *conn)
        .await?;
    Ok(Json(CustomerRanking {
        year,
        months,
        entries,
    }))
}

// ---------------------------------------------------------------------------
// Tablas de puntos (ADMIN, salvo /applicable)
// ---------------------------------------------------------------------------

pub async fn list_tables(
    State(state): State<AppState>,
    RequireAdmin(_user): RequireAdmin,
) -> ApiResult<Json<Vec<PointsTable>>> {
    let pool = state.db.pool().await;
    let sql = format!(
        "{TABLE_SELECT} ORDER BY (tp.juego_id IS NOT NULL), j.nombre COLLATE NOCASE,
            tp.juego_id, tp.vigente_desde DESC"
    );
    let rows: Vec<TableRow> = sqlx::query_as(&sql).fetch_all(&pool).await?;
    Ok(Json(
        rows.into_iter()
            .map(PointsTable::try_from)
            .collect::<ApiResult<_>>()?,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTableBody {
    game_id: Option<i64>,
    effective_from: String,
    rules: PointsRules,
}

fn date_text(s: &str) -> ApiResult<String> {
    Ok(parse_date(s, "effectiveFrom")?
        .format("%Y-%m-%d")
        .to_string())
}

/// 409 si ya hay una versión con el mismo juego y fecha (sin contar `except`).
async fn check_duplicate(
    conn: &mut SqliteConnection,
    game_id: Option<i64>,
    date: &str,
    except: Option<i64>,
) -> ApiResult<()> {
    let dup: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM tablas_puntos
         WHERE COALESCE(juego_id, 0) = COALESCE(?1, 0) AND vigente_desde = ?2
           AND id <> COALESCE(?3, 0)",
    )
    .bind(game_id)
    .bind(date)
    .bind(except)
    .fetch_optional(&mut *conn)
    .await?;
    if dup.is_some() {
        return Err(ApiError::conflict(
            "Ya existe una tabla de puntos con ese juego y esa fecha",
        ));
    }
    Ok(())
}

fn table_detail(t: &PointsTable) -> serde_json::Value {
    json!({
        "id": t.id, "gameId": t.game_id, "gameName": t.game_name,
        "effectiveFrom": t.effective_from,
    })
}

pub async fn create_table(
    State(state): State<AppState>,
    RequireAdmin(user): RequireAdmin,
    ApiJson(mut body): ApiJson<CreateTableBody>,
) -> ApiResult<(StatusCode, Json<PointsTable>)> {
    let date = date_text(&body.effective_from)?;
    body.rules.validate()?;
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    check_game(&mut tx, body.game_id).await?;
    check_duplicate(&mut tx, body.game_id, &date, None).await?;
    let id = sqlx::query(
        "INSERT INTO tablas_puntos (juego_id, vigente_desde, reglas, creado_por, creado_en)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(body.game_id)
    .bind(&date)
    .bind(body.rules.to_json())
    .bind(user.id)
    .bind(now_iso())
    .execute(&mut *tx)
    .await?
    .last_insert_rowid();
    let table = PointsTable::try_from(ranking::load_table(&mut tx, id).await?)?;
    tx.commit().await?;
    log(
        &pool,
        &user,
        activity::POINTS_TABLE_SAVED,
        table_detail(&table),
    )
    .await;
    Ok((StatusCode::CREATED, Json(table)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTableBody {
    effective_from: Option<String>,
    rules: Option<PointsRules>,
}

const IN_USE: &str = "Ya se usó para calcular puntos; crea una nueva versión";

pub async fn update_table(
    State(state): State<AppState>,
    RequireAdmin(user): RequireAdmin,
    Path(id): Path<i64>,
    ApiJson(body): ApiJson<UpdateTableBody>,
) -> ApiResult<Json<PointsTable>> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let current = ranking::load_table(&mut tx, id).await?;
    if current.in_use {
        return Err(ApiError::conflict(IN_USE));
    }
    let date = match &body.effective_from {
        Some(d) => date_text(d)?,
        None => current.effective_from.clone(),
    };
    let rules = match body.rules {
        Some(mut r) => {
            r.validate()?;
            r.to_json()
        }
        None => current.rules.clone(),
    };
    check_duplicate(&mut tx, current.game_id, &date, Some(id)).await?;
    sqlx::query("UPDATE tablas_puntos SET vigente_desde = ?, reglas = ? WHERE id = ?")
        .bind(&date)
        .bind(rules)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let table = PointsTable::try_from(ranking::load_table(&mut tx, id).await?)?;
    tx.commit().await?;
    log(
        &pool,
        &user,
        activity::POINTS_TABLE_SAVED,
        table_detail(&table),
    )
    .await;
    Ok(Json(table))
}

pub async fn delete_table(
    State(state): State<AppState>,
    RequireAdmin(user): RequireAdmin,
    Path(id): Path<i64>,
) -> ApiResult<StatusCode> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let current = PointsTable::try_from(ranking::load_table(&mut tx, id).await?)?;
    if current.in_use {
        return Err(ApiError::conflict(IN_USE));
    }
    if current.game_id.is_none() {
        // La general más antigua garantiza que todo torneo tenga una tabla
        // aplicable; por eso nunca se borra (tampoco si es la única).
        let oldest: i64 = sqlx::query_scalar(
            "SELECT id FROM tablas_puntos WHERE juego_id IS NULL ORDER BY vigente_desde, id LIMIT 1",
        )
        .fetch_one(&mut *tx)
        .await?;
        if oldest == id {
            return Err(ApiError::conflict(
                "No se puede borrar la tabla general más antigua: garantiza que todo torneo tenga tabla",
            ));
        }
    }
    sqlx::query("DELETE FROM tablas_puntos WHERE id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    log(
        &pool,
        &user,
        activity::POINTS_TABLE_DELETED,
        table_detail(&current),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplicableQuery {
    game_id: Option<i64>,
    date: Option<String>,
}

pub async fn applicable_table(
    State(state): State<AppState>,
    _user: AuthUser,
    Query(q): Query<ApplicableQuery>,
) -> ApiResult<Json<PointsTable>> {
    let date = match q.date.as_deref().filter(|d| !d.trim().is_empty()) {
        Some(d) => parse_date(d, "date")?,
        None => util::today_local(),
    };
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    check_game(&mut conn, q.game_id).await?;
    let row = ranking::applicable_table(&mut conn, q.game_id, date)
        .await?
        .ok_or_else(|| ApiError::not_found("No hay una tabla de puntos vigente en esa fecha"))?;
    Ok(Json(PointsTable::try_from(row)?))
}

// ---------------------------------------------------------------------------
// Ajustes y recálculo (ADMIN)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdjustmentBody {
    customer_id: i64,
    #[serde(default)]
    game_id: Option<i64>,
    month: String,
    points: f64,
    note: String,
}

pub async fn create_adjustment(
    State(state): State<AppState>,
    RequireAdmin(user): RequireAdmin,
    ApiJson(body): ApiJson<AdjustmentBody>,
) -> ApiResult<(StatusCode, Json<PointsEntry>)> {
    let month = parse_month(&body.month, "month")?
        .format("%Y-%m")
        .to_string();
    let points_c = parse_credits(body.points, "Los puntos")?;
    if points_c == 0 || points_c.abs() > MAX_POINTS_C {
        return Err(ApiError::validation(
            "Los puntos del ajuste deben ser distintos de 0 y estar entre −1000 y 1000",
        ));
    }
    let note = text::required(&body.note, "El motivo", 3, 200)?;
    let game_id = body.game_id;
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let customer: Option<String> = sqlx::query_scalar("SELECT nombre FROM clientes WHERE id = ?")
        .bind(body.customer_id)
        .fetch_optional(&mut *tx)
        .await?;
    let customer = customer.ok_or_else(|| ApiError::not_found("No se encontró el cliente"))?;
    check_game(&mut tx, game_id).await?;
    let id = sqlx::query(
        "INSERT INTO puntos_ranking (cliente_id, juego_id, torneo_id, tabla_id, concepto,
             unidades, puntos_c, mes, nota, usuario_id, creado_en)
         VALUES (?, ?, NULL, NULL, ?, NULL, ?, ?, ?, ?, ?)",
    )
    .bind(body.customer_id)
    .bind(game_id)
    .bind(AJUSTE)
    .bind(points_c)
    .bind(&month)
    .bind(&note)
    .bind(user.id)
    .bind(now_iso())
    .execute(&mut *tx)
    .await?
    .last_insert_rowid();
    let entry = load_entry(&mut tx, id).await?;
    tx.commit().await?;
    log(
        &pool,
        &user,
        activity::RANKING_ADJUSTED,
        json!({
            "id": id, "customerId": body.customer_id, "customerName": customer,
            "gameId": game_id, "month": month, "points": format_credits(points_c), "note": note,
        }),
    )
    .await;
    Ok((StatusCode::CREATED, Json(entry)))
}

pub async fn delete_adjustment(
    State(state): State<AppState>,
    RequireAdmin(user): RequireAdmin,
    Path(id): Path<i64>,
) -> ApiResult<StatusCode> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let entry = load_entry(&mut tx, id).await?;
    if entry.concept != AJUSTE {
        return Err(ApiError::conflict(
            "Solo se pueden borrar ajustes; los puntos de torneos se recalculan",
        ));
    }
    let customer: (i64, String) = sqlx::query_as(
        "SELECT c.id, c.nombre FROM puntos_ranking pr JOIN clientes c ON c.id = pr.cliente_id
         WHERE pr.id = ?",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM puntos_ranking WHERE id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    log(
        &pool,
        &user,
        activity::RANKING_ADJUSTMENT_DELETED,
        json!({
            "id": id, "customerId": customer.0, "customerName": customer.1,
            "gameId": entry.game_id, "month": entry.month,
            "points": entry.points, "note": entry.note,
        }),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct RecalculateBody {
    month: String,
}

#[derive(Serialize)]
pub struct Recalculated {
    tournaments: usize,
    entries: usize,
}

pub async fn recalculate(
    State(state): State<AppState>,
    RequireAdmin(user): RequireAdmin,
    ApiJson(body): ApiJson<RecalculateBody>,
) -> ApiResult<Json<Recalculated>> {
    let month = parse_month(&body.month, "month")?
        .format("%Y-%m")
        .to_string();
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let (tournaments, entries) = ranking::recalculate_month(&mut tx, &month, Some(user.id)).await?;
    tx.commit().await?;
    log(
        &pool,
        &user,
        activity::RANKING_RECALCULATED,
        json!({ "month": month, "tournaments": tournaments, "entries": entries }),
    )
    .await;
    Ok(Json(Recalculated {
        tournaments,
        entries,
    }))
}
