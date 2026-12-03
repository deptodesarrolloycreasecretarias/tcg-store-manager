//! Rutas de torneos, inscripciones, rondas, brackets, penalizaciones,
//! plantillas e historial del cliente (docs/API_FASE4.md).
//!
//! Cada mutación abre una transacción `BEGIN IMMEDIATE`, llama al servicio
//! (leer → motor → escribir), arma el `TournamentDetail` dentro de la misma
//! transacción, hace commit y registra la actividad.

use std::collections::HashMap;

use axum::{
    Json,
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sqlx::{FromRow, Sqlite, SqliteConnection, SqlitePool, Transaction};

use crate::{
    activity,
    auth::{AuthUser, RequireAdmin},
    engine::{EngineWarning, StandingRow, elimination::Bracket, standings::tie_at_cut},
    error::{ApiError, ApiJson, ApiResult},
    money::Credits,
    routes::customers::Page,
    settings,
    state::AppState,
    text,
    tournaments::{
        Actor, Outcome, WARNING_HEADER,
        config::{self, Format},
        engine_err,
        repo::{self, Status},
        service::{self, TopCutPreview},
        view::{self, RegistrationView, RoundView, SummaryFilter, TournamentSummary},
    },
    util::{self, now_iso},
};

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

/// Cuerpo JSON opcional: vacío → `T::default()`.
fn optional_body<T: DeserializeOwned + Default>(bytes: &Bytes) -> ApiResult<T> {
    let trimmed = bytes.trim_ascii();
    if trimmed.is_empty() || trimmed == b"null" {
        return Ok(T::default());
    }
    serde_json::from_slice(bytes)
        .map_err(|_| ApiError::validation("Faltan campos o tienen un formato incorrecto"))
}

async fn begin(pool: &SqlitePool) -> ApiResult<Transaction<'static, Sqlite>> {
    Ok(pool.begin_with("BEGIN IMMEDIATE").await?)
}

async fn log_all(pool: &SqlitePool, user: &AuthUser, outcome: &Outcome) {
    for (action, detail) in &outcome.activity {
        activity::log(
            pool,
            Some(user.id),
            action,
            Some(detail.clone()),
            user.device.as_deref(),
        )
        .await;
    }
}

/// Arma el detalle en la transacción, hace commit, registra la actividad y
/// agrega el encabezado `X-GG-Warning` si hay aviso.
async fn respond_detail(
    pool: &SqlitePool,
    mut tx: Transaction<'static, Sqlite>,
    id: i64,
    user: &AuthUser,
    outcome: Outcome,
    status: StatusCode,
) -> ApiResult<Response> {
    let detail = view::detail(&mut tx, id, user.is_admin()).await?;
    tx.commit().await?;
    log_all(pool, user, &outcome).await;
    let mut res = (status, Json(detail)).into_response();
    if let Some(w) = outcome.warning
        && let Ok(v) = HeaderValue::from_str(w)
    {
        res.headers_mut().insert(WARNING_HEADER, v);
    }
    Ok(res)
}

// ---------------------------------------------------------------------------
// Torneos
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListQuery {
    status: Option<String>,
    game_id: Option<i64>,
    q: Option<String>,
    /// Fase 7: fechas locales `YYYY-MM-DD` (de `scheduledAt`), inclusivas.
    from: Option<String>,
    to: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn list(
    State(state): State<AppState>,
    _user: AuthUser,
    Query(query): Query<ListQuery>,
) -> ApiResult<Json<Page<TournamentSummary>>> {
    let mut statuses = Vec::new();
    for s in query
        .status
        .as_deref()
        .unwrap_or("")
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        statuses.push(Status::parse(s).ok_or_else(|| {
            ApiError::validation(
                "status debe ser REGISTRATION, RUNNING, FINISHED o CANCELLED (separados por coma)",
            )
        })?);
    }
    let limit = query.limit.unwrap_or(50).clamp(1, 500) as usize;
    let offset = query.offset.unwrap_or(0).max(0) as usize;
    let (scheduled_from, scheduled_to) =
        util::optional_bounds(query.from.as_deref(), query.to.as_deref())?;
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let mut items = view::list_summaries(
        &mut conn,
        &SummaryFilter {
            statuses,
            game_id: query.game_id,
            scheduled_from,
            scheduled_to,
            ..Default::default()
        },
    )
    .await?;
    // Búsqueda sin acentos ni mayúsculas (pocos torneos: se filtra en Rust).
    let words: Vec<String> = query
        .q
        .as_deref()
        .unwrap_or("")
        .split_whitespace()
        .map(text::fold)
        .collect();
    if !words.is_empty() {
        items.retain(|t| {
            let hay = text::fold(&format!("{} {}", t.name, t.game_name));
            words.iter().all(|w| hay.contains(w.as_str()))
        });
    }
    let total = items.len() as i64;
    let items = items.into_iter().skip(offset).take(limit).collect();
    Ok(Json(Page { items, total }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultsQuery {
    game_id: Option<i64>,
    format: Option<String>,
}

pub async fn defaults(
    State(state): State<AppState>,
    _user: AuthUser,
    Query(query): Query<DefaultsQuery>,
) -> ApiResult<Json<config::TournamentConfig>> {
    let game_id = query
        .game_id
        .ok_or_else(|| ApiError::validation("Falta gameId"))?;
    let format = match query.format.as_deref().filter(|f| !f.trim().is_empty()) {
        Some(f) => Format::parse(f).ok_or_else(|| {
            ApiError::validation(
                "El formato debe ser SWISS, SWISS_TOP, SINGLE_ELIM, DOUBLE_ELIM o ROUND_ROBIN",
            )
        })?,
        None => Format::Swiss,
    };
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let game = config::load_game(&mut conn, game_id).await?;
    Ok(Json(config::defaults(&game, format)))
}

pub async fn create(
    State(state): State<AppState>,
    user: AuthUser,
    ApiJson(body): ApiJson<service::CreateBody>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let (id, outcome) = service::create(&mut tx, &Actor::from(&user), &body).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::CREATED).await
}

/// Respuesta de `POST /api/tournaments/series` (fase 7).
#[derive(Serialize)]
pub struct SeriesCreated {
    created: Vec<TournamentSummary>,
}

/// Fase 7: crea un torneo por semana (máx. 26) en una sola transacción.
pub async fn create_series(
    State(state): State<AppState>,
    user: AuthUser,
    ApiJson(body): ApiJson<service::SeriesBody>,
) -> ApiResult<(StatusCode, Json<SeriesCreated>)> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let (ids, outcome) = service::create_series(&mut tx, &Actor::from(&user), &body).await?;
    let mut created = Vec::with_capacity(ids.len());
    for id in ids {
        created.push(view::summary(&mut tx, id).await?);
    }
    tx.commit().await?;
    log_all(&pool, &user, &outcome).await;
    Ok((StatusCode::CREATED, Json(SeriesCreated { created })))
}

pub async fn get(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<Json<view::TournamentDetail>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    Ok(Json(view::detail(&mut conn, id, user.is_admin()).await?))
}

pub async fn update(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    ApiJson(body): ApiJson<service::UpdateBody>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::update(&mut tx, id, &body).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

pub async fn start(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    body: Bytes,
) -> ApiResult<Response> {
    let body: service::StartBody = optional_body(&body)?;
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::start(&mut tx, id, &Actor::from(&user), &body).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

pub async fn finish(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    body: Bytes,
) -> ApiResult<Response> {
    let body: service::FinishBody = optional_body(&body)?;
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::finish(&mut tx, id, &Actor::from(&user), &body).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

pub async fn reopen(
    State(state): State<AppState>,
    RequireAdmin(user): RequireAdmin,
    Path(id): Path<i64>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::reopen(&mut tx, id, &Actor::from(&user)).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

pub async fn cancel(
    State(state): State<AppState>,
    RequireAdmin(user): RequireAdmin,
    Path(id): Path<i64>,
    ApiJson(body): ApiJson<service::CancelBody>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::cancel(&mut tx, id, &Actor::from(&user), &body).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

// ---------------------------------------------------------------------------
// Inscripciones
// ---------------------------------------------------------------------------

pub async fn register(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    ApiJson(body): ApiJson<service::RegisterBody>,
) -> ApiResult<(StatusCode, Json<RegistrationView>)> {
    let pool = state.db.pool().await;
    let allow_negative = settings::load(&pool).await?.allow_negative_balance;
    let mut tx = begin(&pool).await?;
    let (reg_id, outcome) =
        service::register(&mut tx, id, &Actor::from(&user), &body, allow_negative).await?;
    let reg = repo::load_registration(&mut tx, id, reg_id).await?;
    tx.commit().await?;
    log_all(&pool, &user, &outcome).await;
    Ok((StatusCode::CREATED, Json(RegistrationView::from(&reg))))
}

pub async fn update_registration(
    State(state): State<AppState>,
    _user: AuthUser,
    Path((id, reg_id)): Path<(i64, i64)>,
    ApiJson(body): ApiJson<service::UpdateRegistrationBody>,
) -> ApiResult<Json<RegistrationView>> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    service::update_registration(&mut tx, id, reg_id, &body).await?;
    let reg = repo::load_registration(&mut tx, id, reg_id).await?;
    tx.commit().await?;
    Ok(Json(RegistrationView::from(&reg)))
}

pub async fn unregister(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, reg_id)): Path<(i64, i64)>,
) -> ApiResult<StatusCode> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::unregister(&mut tx, id, reg_id, &Actor::from(&user)).await?;
    tx.commit().await?;
    log_all(&pool, &user, &outcome).await;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn drop_player(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, reg_id)): Path<(i64, i64)>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::drop_player(&mut tx, id, reg_id, &Actor::from(&user)).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

pub async fn undrop_player(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, reg_id)): Path<(i64, i64)>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::undrop_player(&mut tx, id, reg_id).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

// ---------------------------------------------------------------------------
// Rondas, resultados y clasificación
// ---------------------------------------------------------------------------

pub async fn report_match(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, match_id)): Path<(i64, i64)>,
    ApiJson(body): ApiJson<service::ResultBody>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::report_match(&mut tx, id, match_id, &Actor::from(&user), &body).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

pub async fn next_round(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::next_round(&mut tx, id, &Actor::from(&user)).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

#[derive(Deserialize)]
pub struct UndoQuery {
    force: Option<bool>,
}

pub async fn undo_round(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    Query(q): Query<UndoQuery>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::undo_round(&mut tx, id, q.force.unwrap_or(false)).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

pub async fn timer(
    State(state): State<AppState>,
    _user: AuthUser,
    Path((id, round_id)): Path<(i64, i64)>,
    ApiJson(body): ApiJson<service::TimerBody>,
) -> ApiResult<Json<RoundView>> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    service::timer(&mut tx, id, round_id, &body).await?;
    let st = repo::load_state(&mut tx, id).await?;
    tx.commit().await?;
    let round = st
        .phases
        .iter()
        .flat_map(|p| &p.rounds)
        .find(|r| r.id == round_id)
        .ok_or_else(|| ApiError::not_found("No se encontró la ronda"))?;
    Ok(Json(view::round_view(round, chrono::Utc::now())))
}

/// Fase 6: temporizador de una fase de eliminación → `Phase`.
pub async fn phase_timer(
    State(state): State<AppState>,
    _user: AuthUser,
    Path((id, phase_id)): Path<(i64, i64)>,
    ApiJson(body): ApiJson<service::TimerBody>,
) -> ApiResult<Json<view::PhaseView>> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    service::phase_timer(&mut tx, id, phase_id, &body).await?;
    let st = repo::load_state(&mut tx, id).await?;
    tx.commit().await?;
    let phase = st
        .phases
        .iter()
        .find(|p| p.id == phase_id)
        .ok_or_else(|| ApiError::not_found("No se encontró la fase"))?;
    Ok(Json(view::phase_view(phase, chrono::Utc::now())))
}

/// Fase 6: acepta el reporte de un jugador → `TournamentDetail`.
pub async fn accept_report(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, report_id)): Path<(i64, i64)>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome =
        crate::tournaments::reports::accept(&mut tx, id, report_id, &Actor::from(&user)).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

/// Fase 6: rechaza el reporte de un jugador → `TournamentDetail`.
pub async fn reject_report(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, report_id)): Path<(i64, i64)>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = crate::tournaments::reports::reject(&mut tx, id, report_id).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StandingView {
    #[serde(flatten)]
    row: StandingRow,
    display_name: String,
    customer_id: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StandingsResponse {
    phase_id: i64,
    rows: Vec<StandingView>,
    tie_at_cut: Option<EngineWarning>,
}

pub async fn standings(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<Json<StandingsResponse>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let st = repo::load_state(&mut conn, id).await?;
    let phase = st.round_phase().ok_or_else(|| {
        ApiError::conflict("Este torneo no tiene clasificación de suizo o todos contra todos")
    })?;
    let standings = crate::engine::standings::compute_standings(
        &st.players(),
        &phase.engine_rounds(),
        &st.t.config.scoring,
        &st.t.config.tiebreak,
    )
    .map_err(engine_err)?;
    let tie = (st.t.format == Format::SwissTop)
        .then(|| tie_at_cut(&standings, view::effective_cut(&st)))
        .flatten();
    let regs: HashMap<i64, (String, i64)> = st
        .regs
        .iter()
        .map(|r| (r.id, (r.display_name(), r.customer_id)))
        .collect();
    let rows = standings
        .rows
        .into_iter()
        .map(|row| {
            let (display_name, customer_id) = regs.get(&row.player_id).cloned().unwrap_or_default();
            StandingView {
                row,
                display_name,
                customer_id,
            }
        })
        .collect();
    Ok(Json(StandingsResponse {
        phase_id: phase.id,
        rows,
        tie_at_cut: tie,
    }))
}

// ---------------------------------------------------------------------------
// Eliminación y top cut
// ---------------------------------------------------------------------------

pub async fn report_bracket(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, bracket_match_id)): Path<(i64, u32)>,
    ApiJson(body): ApiJson<service::ResultBody>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::report_bracket(&mut tx, id, bracket_match_id, &body).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

pub async fn top_cut_preview(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<Json<TopCutPreview>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let st = repo::load_state(&mut conn, id).await?;
    Ok(Json(service::top_cut_preview(&st)?))
}

pub async fn start_top_cut(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    body: Bytes,
) -> ApiResult<Response> {
    let body: service::TopCutBody = optional_body(&body)?;
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::start_top_cut(&mut tx, id, &body).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

// ---------------------------------------------------------------------------
// Penalizaciones
// ---------------------------------------------------------------------------

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Penalty {
    id: i64,
    registration_id: i64,
    display_name: String,
    round: Option<i64>,
    #[serde(rename = "type")]
    kind: String,
    note: String,
    user_name: Option<String>,
    created_at: String,
}

pub async fn penalties(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<Json<Vec<Penalty>>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    repo::load_tournament(&mut conn, id).await?;
    let rows = sqlx::query_as(
        "SELECT p.id, p.inscripcion_id AS registration_id,
                COALESCE(c.apodo, c.nombre) AS display_name, p.ronda AS round, p.tipo AS kind,
                p.nota AS note, u.nombre AS user_name, p.creado_en AS created_at
         FROM penalizaciones p
         JOIN inscripciones i ON i.id = p.inscripcion_id
         JOIN clientes c ON c.id = i.cliente_id
         LEFT JOIN usuarios u ON u.id = p.usuario_id
         WHERE p.torneo_id = ? ORDER BY p.id DESC",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Json(rows))
}

pub async fn add_penalty(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    ApiJson(body): ApiJson<service::PenaltyBody>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let outcome = service::add_penalty(&mut tx, id, &Actor::from(&user), &body).await?;
    respond_detail(&pool, tx, id, &user, outcome, StatusCode::OK).await
}

// ---------------------------------------------------------------------------
// Plantillas
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    id: i64,
    name: String,
    game_id: i64,
    game_name: String,
    config: Value,
    created_at: String,
    updated_at: String,
}

#[derive(FromRow)]
struct TemplateRow {
    id: i64,
    name: String,
    game_id: i64,
    game_name: String,
    config: String,
    created_at: String,
    updated_at: String,
}

impl From<TemplateRow> for Template {
    fn from(r: TemplateRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            game_id: r.game_id,
            game_name: r.game_name,
            config: serde_json::from_str(&r.config).unwrap_or(Value::Null),
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

const TEMPLATE_SELECT: &str = "SELECT p.id, p.nombre AS name, p.juego_id AS game_id,
        j.nombre AS game_name, p.config, p.creado_en AS created_at,
        p.actualizado_en AS updated_at
    FROM plantillas_torneo p JOIN juegos j ON j.id = p.juego_id";

async fn load_template(conn: &mut SqliteConnection, id: i64) -> ApiResult<Template> {
    let sql = format!("{TEMPLATE_SELECT} WHERE p.id = ?");
    let row: Option<TemplateRow> = sqlx::query_as(&sql)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    row.map(Into::into)
        .ok_or_else(|| ApiError::not_found("No se encontró la plantilla"))
}

pub async fn templates(
    State(state): State<AppState>,
    _user: AuthUser,
) -> ApiResult<Json<Vec<Template>>> {
    let pool = state.db.pool().await;
    let sql = format!("{TEMPLATE_SELECT} ORDER BY p.nombre COLLATE NOCASE, p.id");
    let rows: Vec<TemplateRow> = sqlx::query_as(&sql).fetch_all(&pool).await?;
    Ok(Json(rows.into_iter().map(Into::into).collect()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateBody {
    name: Option<String>,
    game_id: Option<i64>,
    config: Option<Value>,
}

pub async fn create_template(
    State(state): State<AppState>,
    user: AuthUser,
    ApiJson(body): ApiJson<TemplateBody>,
) -> ApiResult<(StatusCode, Json<Template>)> {
    let name = text::required(body.name.as_deref().unwrap_or(""), "El nombre", 1, 80)?;
    let game_id = body
        .game_id
        .ok_or_else(|| ApiError::validation("Falta gameId"))?;
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let cfg = service::build_config(&mut tx, game_id, body.config.as_ref()).await?;
    let now = now_iso();
    let id = sqlx::query(
        "INSERT INTO plantillas_torneo (nombre, juego_id, config, creado_en, actualizado_en)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&name)
    .bind(game_id)
    .bind(cfg.to_json())
    .bind(&now)
    .bind(&now)
    .execute(&mut *tx)
    .await?
    .last_insert_rowid();
    let template = load_template(&mut tx, id).await?;
    tx.commit().await?;
    log_all(
        &pool,
        &user,
        &Outcome::with(activity::TEMPLATE_SAVED, json!({ "id": id, "name": name })),
    )
    .await;
    Ok((StatusCode::CREATED, Json(template)))
}

pub async fn update_template(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    ApiJson(body): ApiJson<TemplateBody>,
) -> ApiResult<Json<Template>> {
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let current = load_template(&mut tx, id).await?;
    let name = match &body.name {
        Some(n) => text::required(n, "El nombre", 1, 80)?,
        None => current.name.clone(),
    };
    let game_id = body.game_id.unwrap_or(current.game_id);
    config::load_game(&mut tx, game_id).await?;
    let cfg_json = match &body.config {
        Some(patch) => {
            let base = config::TournamentConfig::from_json(&current.config.to_string())?;
            let mut cfg = config::merge(&base, patch)?;
            config::validate(&mut cfg)?;
            cfg.to_json()
        }
        None => current.config.to_string(),
    };
    sqlx::query(
        "UPDATE plantillas_torneo SET nombre = ?, juego_id = ?, config = ?, actualizado_en = ?
         WHERE id = ?",
    )
    .bind(&name)
    .bind(game_id)
    .bind(cfg_json)
    .bind(now_iso())
    .bind(id)
    .execute(&mut *tx)
    .await?;
    let template = load_template(&mut tx, id).await?;
    tx.commit().await?;
    log_all(
        &pool,
        &user,
        &Outcome::with(activity::TEMPLATE_SAVED, json!({ "id": id, "name": name })),
    )
    .await;
    Ok(Json(template))
}

pub async fn delete_template(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<StatusCode> {
    let pool = state.db.pool().await;
    let res = sqlx::query("DELETE FROM plantillas_torneo WHERE id = ?")
        .bind(id)
        .execute(&pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::not_found("No se encontró la plantilla"));
    }
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// Historial del cliente
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerTournament {
    tournament_id: i64,
    name: String,
    game_name: String,
    game_color: String,
    format: String,
    status: String,
    scheduled_at: String,
    players: i64,
    final_position: Option<i64>,
    wins: u32,
    losses: u32,
    draws: u32,
    prize: Option<Credits>,
    dropped: bool,
}

#[derive(FromRow)]
struct HistoryRow {
    tournament_id: i64,
    name: String,
    game_name: String,
    game_color: String,
    format: String,
    status: String,
    scheduled_at: String,
    players: i64,
    reg_id: i64,
    final_position: Option<i64>,
    dropped_after_round: Option<i64>,
    prize_c: Option<i64>,
}

pub async fn customer_history(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(customer_id): Path<i64>,
) -> ApiResult<Json<Vec<CustomerTournament>>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM clientes WHERE id = ?")
        .bind(customer_id)
        .fetch_optional(&mut *conn)
        .await?;
    if exists.is_none() {
        return Err(ApiError::not_found("No se encontró el cliente"));
    }
    let rows: Vec<HistoryRow> = sqlx::query_as(
        "SELECT t.id AS tournament_id, t.nombre AS name, j.nombre AS game_name,
                j.color AS game_color, t.formato AS format, t.estado AS status,
                t.programado_para AS scheduled_at,
                (SELECT COUNT(*) FROM inscripciones x WHERE x.torneo_id = t.id) AS players,
                i.id AS reg_id, i.posicion_final AS final_position,
                i.retirado_tras_ronda AS dropped_after_round,
                CASE WHEN op.revertida_por IS NULL THEN op.total_c END AS prize_c
         FROM inscripciones i
         JOIN torneos t ON t.id = i.torneo_id
         JOIN juegos j ON j.id = t.juego_id
         LEFT JOIN operaciones op ON op.id = i.operacion_premio_id
         WHERE i.cliente_id = ?
         ORDER BY t.programado_para DESC, t.id DESC",
    )
    .bind(customer_id)
    .fetch_all(&mut *conn)
    .await?;

    // Récord: partidas del suizo/RR (el BYE cuenta como victoria)...
    let matches: Vec<(i64, Option<i64>, String)> = sqlx::query_as(
        "SELECT p.jugador1_id, p.jugador2_id, p.resultado FROM partidas p
         WHERE p.jugador1_id IN (SELECT id FROM inscripciones WHERE cliente_id = ?1)
            OR p.jugador2_id IN (SELECT id FROM inscripciones WHERE cliente_id = ?1)",
    )
    .bind(customer_id)
    .fetch_all(&mut *conn)
    .await?;
    // ...y del bracket.
    let brackets: Vec<(i64, String)> = sqlx::query_as(
        "SELECT f.torneo_id, f.bracket FROM fases f
         WHERE f.bracket IS NOT NULL
           AND f.torneo_id IN (SELECT torneo_id FROM inscripciones WHERE cliente_id = ?)",
    )
    .bind(customer_id)
    .fetch_all(&mut *conn)
    .await?;

    let mut record: HashMap<i64, view::Record> = HashMap::new();
    for (p1, p2, result) in matches {
        if let Some(result) = repo::parse_result(&result) {
            view::tally_match(&mut record, p1, p2, result);
        }
    }
    for (_, json) in brackets {
        if let Ok(b) = serde_json::from_str::<Bracket>(&json) {
            view::tally_bracket(&mut record, &b);
        }
    }

    Ok(Json(
        rows.into_iter()
            .map(|r| {
                let rec = record.get(&r.reg_id).copied().unwrap_or_default();
                CustomerTournament {
                    tournament_id: r.tournament_id,
                    name: r.name,
                    game_name: r.game_name,
                    game_color: r.game_color,
                    format: r.format,
                    status: r.status,
                    scheduled_at: r.scheduled_at,
                    players: r.players,
                    final_position: r.final_position,
                    wins: rec.wins,
                    losses: rec.losses,
                    draws: rec.draws,
                    prize: r.prize_c.map(Credits),
                    dropped: r.dropped_after_round.is_some(),
                }
            })
            .collect(),
    ))
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct DashboardTournaments {
    pub running: Vec<TournamentSummary>,
    pub upcoming: Vec<TournamentSummary>,
}

/// Torneos en curso y próximos (REGISTRATION desde hoy, máx. 5) para el inicio.
pub async fn dashboard_tournaments(conn: &mut SqliteConnection) -> ApiResult<DashboardTournaments> {
    let running = view::list_summaries(
        conn,
        &SummaryFilter {
            statuses: vec![Status::Running],
            ..Default::default()
        },
    )
    .await?;
    let upcoming = view::list_summaries(
        conn,
        &SummaryFilter {
            statuses: vec![Status::Registration],
            scheduled_from: Some(util::DateRange::today().start_iso),
            limit: Some(5),
            ..Default::default()
        },
    )
    .await?;
    Ok(DashboardTournaments { running, upcoming })
}
