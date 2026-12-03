//! Fase 6: API pública (sin autenticación) para las pantallas y el portal del
//! jugador. Nunca expone teléfono, correo, saldo, notas, mazo ni el
//! `customerId` de las inscripciones. Contrato en docs/API_FASE6.md, sección 5.

use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{Sqlite, SqlitePool, Transaction};

use crate::{
    activity,
    engine::{StandingRow, standings::compute_standings},
    error::{ApiError, ApiJson, ApiResult},
    net::ClientInfo,
    ranking::{self, Ranking},
    settings,
    state::AppState,
    tournaments::{
        engine_err,
        repo::{self, Status},
        reports::{self, PublicPendingReport, ReportBody, SubmitResponse},
        view::{self, PhaseView, SummaryFilter, TournamentSummary, Winner, iso_millis},
    },
    util::DateRange,
};

fn now_millis() -> String {
    iso_millis(chrono::Utc::now())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicInfo {
    store_name: String,
    primary_color: String,
    secondary_color: String,
    server_now: String,
    /// Juegos activos (para que la TV del ranking rote por juego sin sesión).
    games: Vec<PublicGame>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct PublicGame {
    id: i64,
    name: String,
    color: String,
}

pub async fn info(State(state): State<AppState>) -> ApiResult<Json<PublicInfo>> {
    let pool = state.db.pool().await;
    let s = settings::load(&pool).await?;
    let games = sqlx::query_as::<_, PublicGame>(
        "SELECT id, nombre AS name, color FROM juegos WHERE activo = 1 ORDER BY id",
    )
    .fetch_all(&pool)
    .await?;
    Ok(Json(PublicInfo {
        games,
        store_name: s.store_name,
        primary_color: s.primary_color,
        secondary_color: s.secondary_color,
        server_now: now_millis(),
    }))
}

// ---------------------------------------------------------------------------
// Torneos
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicTournamentSummary {
    pub id: i64,
    pub name: String,
    pub game_id: i64,
    pub game_name: String,
    pub game_color: String,
    pub format: String,
    pub status: String,
    pub scheduled_at: String,
    pub players_count: i64,
    pub current_round: Option<i64>,
    pub total_rounds: Option<u32>,
    pub self_report: bool,
}

impl From<&TournamentSummary> for PublicTournamentSummary {
    fn from(t: &TournamentSummary) -> Self {
        Self {
            id: t.id,
            name: t.name.clone(),
            game_id: t.game_id,
            game_name: t.game_name.clone(),
            game_color: t.game_color.clone(),
            format: t.format.clone(),
            status: t.status.clone(),
            scheduled_at: t.scheduled_at.clone(),
            players_count: t.players_count,
            current_round: t.current_round,
            total_rounds: t.total_rounds,
            self_report: t.self_report,
        }
    }
}

/// RUNNING, más los REGISTRATION programados para hoy y los FINISHED que
/// terminaron hoy (fecha local). RUNNING primero.
pub async fn tournaments(
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<PublicTournamentSummary>>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let today = DateRange::today();
    let in_today = |s: &str| s >= today.start_iso.as_str() && s < today.end_iso.as_str();
    let items = view::list_summaries(
        &mut conn,
        &SummaryFilter {
            statuses: vec![Status::Running, Status::Registration, Status::Finished],
            ..Default::default()
        },
    )
    .await?;
    Ok(Json(
        items
            .iter()
            .filter(|t| match t.status.as_str() {
                "RUNNING" => true,
                "REGISTRATION" => in_today(&t.scheduled_at),
                "FINISHED" => t.finished_at.as_deref().is_some_and(in_today),
                _ => false,
            })
            .map(PublicTournamentSummary::from)
            .collect(),
    ))
}

#[derive(Deserialize)]
pub struct CalendarQuery {
    days: Option<i64>,
}

/// Días máximos de `GET /api/public/calendar`.
pub const MAX_CALENDAR_DAYS: i64 = 90;

/// Fase 7: torneos RUNNING más los REGISTRATION programados desde hoy y
/// durante `days` días (30 por defecto, máx. 90; fecha local). RUNNING primero
/// y luego por fecha.
pub async fn calendar(
    State(state): State<AppState>,
    Query(query): Query<CalendarQuery>,
) -> ApiResult<Json<Vec<PublicTournamentSummary>>> {
    let days = query.days.unwrap_or(30).clamp(1, MAX_CALENDAR_DAYS);
    let today = crate::util::today_local();
    let end = today + chrono::Duration::days(days);
    let start_iso = crate::util::to_iso(crate::util::local_day_start_utc(today));
    let end_iso = crate::util::to_iso(crate::util::local_day_start_utc(end));
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let items = view::list_summaries(
        &mut conn,
        &SummaryFilter {
            statuses: vec![Status::Running, Status::Registration],
            ..Default::default()
        },
    )
    .await?;
    Ok(Json(
        items
            .iter()
            .filter(|t| {
                t.status == "RUNNING"
                    || (t.scheduled_at.as_str() >= start_iso.as_str()
                        && t.scheduled_at.as_str() < end_iso.as_str())
            })
            .map(PublicTournamentSummary::from)
            .collect(),
    ))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicTournament {
    #[serde(flatten)]
    pub summary: PublicTournamentSummary,
    pub best_of: u8,
    pub top_best_of: u8,
    pub allow_draws: bool,
    /// Desempates y corte, para que la clasificación pública muestre las
    /// columnas correctas y la línea del top.
    pub tiebreak: crate::engine::TiebreakConfig,
    pub top_cut: Option<u32>,
    pub winner: Option<Winner>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicRegistration {
    pub id: i64,
    pub display_name: String,
    pub has_photo: bool,
    pub photo_version: Option<String>,
    pub dropped_after_round: Option<i64>,
    pub final_position: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicStandingRow {
    #[serde(flatten)]
    pub row: StandingRow,
    pub display_name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicStandings {
    pub phase_id: i64,
    pub rows: Vec<PublicStandingRow>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicTournamentDetail {
    pub tournament: PublicTournament,
    pub registrations: Vec<PublicRegistration>,
    pub phases: Vec<PhaseView>,
    pub standings: Option<PublicStandings>,
    pub pending_reports: Vec<PublicPendingReport>,
    pub server_now: String,
}

pub async fn tournament(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> ApiResult<Json<PublicTournamentDetail>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let st = repo::load_state(&mut conn, id).await?;
    if st.t.status == Status::Cancelled {
        return Err(ApiError::not_found("No se encontró el torneo"));
    }
    let summary = view::summary(&mut conn, id).await?;
    let now = chrono::Utc::now();
    let names = st.names();
    let standings = match st.round_phase() {
        Some(phase) => {
            let s = compute_standings(
                &st.players(),
                &phase.engine_rounds(),
                &st.t.config.scoring,
                &st.t.config.tiebreak,
            )
            .map_err(engine_err)?;
            Some(PublicStandings {
                phase_id: phase.id,
                rows: s
                    .rows
                    .into_iter()
                    .map(|row| PublicStandingRow {
                        display_name: names.get(&row.player_id).cloned().unwrap_or_default(),
                        row,
                    })
                    .collect(),
            })
        }
        None => None,
    };
    let pending_reports = reports::pending_public(&mut conn, id).await?;
    let cfg = &st.t.config;
    Ok(Json(PublicTournamentDetail {
        tournament: PublicTournament {
            summary: PublicTournamentSummary::from(&summary),
            best_of: cfg.best_of,
            top_best_of: cfg.top_best_of,
            allow_draws: cfg.allow_draws,
            tiebreak: cfg.tiebreak.clone(),
            top_cut: cfg.top_cut,
            winner: summary.winner.clone(),
        },
        registrations: st
            .regs
            .iter()
            .map(|r| PublicRegistration {
                id: r.id,
                display_name: r.display_name(),
                has_photo: r.photo_version.is_some(),
                photo_version: r.photo_version.clone(),
                dropped_after_round: r.dropped_after_round,
                final_position: r.final_position,
            })
            .collect(),
        phases: st.phases.iter().map(|p| view::phase_view(p, now)).collect(),
        standings,
        pending_reports,
        server_now: iso_millis(now),
    }))
}

async fn photo_response(pool: &SqlitePool, customer_id: i64) -> ApiResult<Response> {
    let row: Option<(String, Vec<u8>)> =
        sqlx::query_as("SELECT mime, datos FROM clientes_fotos WHERE cliente_id = ?")
            .bind(customer_id)
            .fetch_optional(pool)
            .await?;
    let (mime, data) = row.ok_or_else(|| ApiError::not_found("No hay foto"))?;
    let content_type =
        HeaderValue::from_str(&mime).unwrap_or(HeaderValue::from_static("image/jpeg"));
    Ok((
        [
            (header::CONTENT_TYPE, content_type),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=31536000"),
            ),
        ],
        data,
    )
        .into_response())
}

pub async fn registration_photo(
    State(state): State<AppState>,
    Path((id, reg_id)): Path<(i64, i64)>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let customer: Option<i64> = sqlx::query_scalar(
        "SELECT i.cliente_id FROM inscripciones i JOIN torneos t ON t.id = i.torneo_id
         WHERE i.id = ? AND i.torneo_id = ? AND t.estado <> 'CANCELLED'",
    )
    .bind(reg_id)
    .bind(id)
    .fetch_optional(&pool)
    .await?;
    let customer = customer.ok_or_else(|| ApiError::not_found("No se encontró la inscripción"))?;
    photo_response(&pool, customer).await
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

/// Máximo de filas del ranking público.
pub const PUBLIC_RANKING_ROWS: usize = 50;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicRankingQuery {
    month: Option<String>,
    game_id: Option<i64>,
}

pub async fn ranking(
    State(state): State<AppState>,
    Query(q): Query<PublicRankingQuery>,
) -> ApiResult<Json<Ranking>> {
    let (from, to) = super::ranking::month_range(q.month.as_deref(), None)?;
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    if let Some(g) = q.game_id {
        let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM juegos WHERE id = ?")
            .bind(g)
            .fetch_optional(&mut *conn)
            .await?;
        if exists.is_none() {
            return Err(ApiError::not_found("No se encontró el juego"));
        }
    }
    Ok(Json(
        ranking::compute(&mut conn, &from, &to, q.game_id, PUBLIC_RANKING_ROWS).await?,
    ))
}

pub async fn ranking_photo(
    State(state): State<AppState>,
    Path(customer_id): Path<i64>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let ranked: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM puntos_ranking WHERE cliente_id = ? LIMIT 1")
            .bind(customer_id)
            .fetch_optional(&pool)
            .await?;
    if ranked.is_none() {
        return Err(ApiError::not_found("No hay foto"));
    }
    photo_response(&pool, customer_id).await
}

// ---------------------------------------------------------------------------
// Reporte de resultados
// ---------------------------------------------------------------------------

async fn begin(pool: &SqlitePool) -> ApiResult<Transaction<'static, Sqlite>> {
    Ok(pool.begin_with("BEGIN IMMEDIATE").await?)
}

pub async fn report(
    State(state): State<AppState>,
    client: ClientInfo,
    Path(id): Path<i64>,
    ApiJson(body): ApiJson<ReportBody>,
) -> ApiResult<(StatusCode, Json<SubmitResponse>)> {
    let ip = client.ip_string();
    let key = ip.clone().unwrap_or_else(|| "sin-ip".into());
    if !state.report_limiter.check(&key) {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "TOO_MANY_REQUESTS",
            "Demasiados reportes en poco tiempo. Espera un minuto e intenta de nuevo",
        ));
    }
    let pool = state.db.pool().await;
    let mut tx = begin(&pool).await?;
    let submitted = reports::submit(&mut tx, id, &body, ip.as_deref()).await?;
    tx.commit().await?;
    for (action, detail) in &submitted.outcome.activity {
        let mut detail = detail.clone();
        if let Some(obj) = detail.as_object_mut() {
            obj.insert("ip".into(), json!(ip));
        }
        activity::log(&pool, None, action, Some(detail), None).await;
    }
    Ok((StatusCode::CREATED, Json(submitted.response)))
}
