//! Vistas de la API: `TournamentSummary`, `TournamentDetail` (con `actions`),
//! `Registration`, `RoundView` y el estado del temporizador.

use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde::Serialize;
use sqlx::{FromRow, QueryBuilder, Sqlite, SqliteConnection};

use crate::{
    engine::{
        EngineWarning, GameScore, MatchResult, elimination::Bracket, swiss::suggested_top_cut,
    },
    error::{ApiError, ApiResult},
    money::Credits,
    tournaments::{
        config::{Format, TournamentConfig},
        repo::{
            self, PhaseKind, PhaseState, Registration, RoundState, Status, TournamentState,
            result_to_str,
        },
    },
    util::parse_iso,
};

/// Fecha ISO UTC con milisegundos (para sincronizar el temporizador).
pub fn iso_millis(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

// ---------------------------------------------------------------------------
// Resumen
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Winner {
    pub registration_id: i64,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TournamentSummary {
    pub id: i64,
    pub name: String,
    pub game_id: i64,
    pub game_name: String,
    pub game_color: String,
    pub format: String,
    pub status: String,
    pub scheduled_at: String,
    pub players_count: i64,
    pub active_players_count: i64,
    pub entry_fee: Credits,
    pub max_players: Option<u32>,
    pub current_phase: Option<String>,
    pub current_round: Option<i64>,
    pub total_rounds: Option<u32>,
    pub winner: Option<Winner>,
    pub created_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    /// Fase 6: los jugadores pueden reportar sus resultados.
    pub self_report: bool,
}

#[derive(FromRow)]
struct SummaryRow {
    id: i64,
    name: String,
    game_id: i64,
    game_name: String,
    game_color: String,
    format: String,
    status: String,
    scheduled_at: String,
    config: String,
    players_count: i64,
    active_players_count: i64,
    current_phase: Option<String>,
    current_round: Option<i64>,
    winner_id: Option<i64>,
    winner_name: Option<String>,
    created_at: String,
    started_at: Option<String>,
    finished_at: Option<String>,
}

const SUMMARY_SELECT: &str = "SELECT t.id, t.nombre AS name, t.juego_id AS game_id,
        j.nombre AS game_name, j.color AS game_color, t.formato AS format, t.estado AS status,
        t.programado_para AS scheduled_at, t.config,
        (SELECT COUNT(*) FROM inscripciones i WHERE i.torneo_id = t.id) AS players_count,
        (SELECT COUNT(*) FROM inscripciones i
          WHERE i.torneo_id = t.id AND i.retirado_tras_ronda IS NULL) AS active_players_count,
        (SELECT f.tipo FROM fases f WHERE f.torneo_id = t.id
          ORDER BY (f.estado = 'RUNNING') DESC, f.orden DESC LIMIT 1) AS current_phase,
        COALESCE(
          (SELECT MIN(r.numero) FROM rondas r JOIN fases f ON f.id = r.fase_id
            WHERE f.torneo_id = t.id AND EXISTS (
              SELECT 1 FROM partidas p WHERE p.ronda_id = r.id AND p.resultado = 'PENDING')),
          (SELECT MAX(r.numero) FROM rondas r JOIN fases f ON f.id = r.fase_id
            WHERE f.torneo_id = t.id)) AS current_round,
        (SELECT i.id FROM inscripciones i WHERE i.torneo_id = t.id AND i.posicion_final = 1
          ORDER BY i.id LIMIT 1) AS winner_id,
        (SELECT COALESCE(c.apodo, c.nombre) FROM inscripciones i
          JOIN clientes c ON c.id = i.cliente_id
          WHERE i.torneo_id = t.id AND i.posicion_final = 1 ORDER BY i.id LIMIT 1) AS winner_name,
        t.creado_en AS created_at, t.iniciado_en AS started_at, t.finalizado_en AS finished_at
    FROM torneos t JOIN juegos j ON j.id = t.juego_id";

/// Orden de los listados: RUNNING primero, luego REGISTRATION por fecha ↑ y
/// luego FINISHED/CANCELLED por fecha ↓.
const SUMMARY_ORDER: &str = " ORDER BY CASE t.estado WHEN 'RUNNING' THEN 0
        WHEN 'REGISTRATION' THEN 1 ELSE 2 END,
        CASE WHEN t.estado IN ('RUNNING', 'REGISTRATION') THEN t.programado_para END ASC,
        t.programado_para DESC, t.id DESC";

impl From<SummaryRow> for TournamentSummary {
    fn from(r: SummaryRow) -> Self {
        let cfg = TournamentConfig::from_json(&r.config).ok();
        let has_rounds = cfg
            .as_ref()
            .is_some_and(|c| c.format.is_swiss() || c.format == Format::RoundRobin);
        Self {
            id: r.id,
            name: r.name,
            game_id: r.game_id,
            game_name: r.game_name,
            game_color: r.game_color,
            format: r.format,
            status: r.status,
            scheduled_at: r.scheduled_at,
            players_count: r.players_count,
            active_players_count: r.active_players_count,
            entry_fee: Credits(cfg.as_ref().map(|c| c.entry_fee_c()).unwrap_or(0)),
            max_players: cfg.as_ref().and_then(|c| c.max_players),
            current_phase: r.current_phase,
            current_round: if has_rounds { r.current_round } else { None },
            total_rounds: if has_rounds {
                cfg.as_ref().and_then(|c| c.rounds)
            } else {
                None
            },
            winner: r.winner_id.map(|id| Winner {
                registration_id: id,
                name: r.winner_name.unwrap_or_default(),
            }),
            created_at: r.created_at,
            started_at: r.started_at,
            finished_at: r.finished_at,
            self_report: cfg.as_ref().is_some_and(|c| c.self_report),
        }
    }
}

/// Filtros de [`list_summaries`].
#[derive(Debug, Default, Clone)]
pub struct SummaryFilter {
    pub id: Option<i64>,
    pub statuses: Vec<Status>,
    pub game_id: Option<i64>,
    /// `programado_para >= scheduled_from`.
    pub scheduled_from: Option<String>,
    /// Fase 7: `programado_para < scheduled_to`.
    pub scheduled_to: Option<String>,
    pub limit: Option<i64>,
}

pub async fn list_summaries(
    conn: &mut SqliteConnection,
    f: &SummaryFilter,
) -> ApiResult<Vec<TournamentSummary>> {
    let mut qb = QueryBuilder::<Sqlite>::new(SUMMARY_SELECT);
    qb.push(" WHERE 1 = 1");
    if let Some(id) = f.id {
        qb.push(" AND t.id = ").push_bind(id);
    }
    if !f.statuses.is_empty() {
        qb.push(" AND t.estado IN (");
        let mut sep = qb.separated(", ");
        for s in &f.statuses {
            sep.push_bind(s.as_str());
        }
        qb.push(")");
    }
    if let Some(g) = f.game_id {
        qb.push(" AND t.juego_id = ").push_bind(g);
    }
    if let Some(s) = &f.scheduled_from {
        qb.push(" AND t.programado_para >= ").push_bind(s.clone());
    }
    if let Some(s) = &f.scheduled_to {
        qb.push(" AND t.programado_para < ").push_bind(s.clone());
    }
    qb.push(SUMMARY_ORDER);
    if let Some(l) = f.limit {
        qb.push(" LIMIT ").push_bind(l);
    }
    let rows: Vec<SummaryRow> = qb.build_query_as().fetch_all(&mut *conn).await?;
    Ok(rows.into_iter().map(Into::into).collect())
}

pub async fn summary(conn: &mut SqliteConnection, id: i64) -> ApiResult<TournamentSummary> {
    list_summaries(
        conn,
        &SummaryFilter {
            id: Some(id),
            ..Default::default()
        },
    )
    .await?
    .pop()
    .ok_or_else(|| ApiError::not_found("No se encontró el torneo"))
}

// ---------------------------------------------------------------------------
// Inscripciones, rondas y fases
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationView {
    pub id: i64,
    pub customer_id: i64,
    pub name: String,
    pub nickname: Option<String>,
    pub display_name: String,
    pub has_photo: bool,
    pub photo_version: Option<String>,
    pub deck: Option<String>,
    pub joined_round: i64,
    pub dropped_after_round: Option<i64>,
    pub fixed_table: Option<i64>,
    pub exempt: bool,
    /// `CASH` (efectivo, por defecto), `CREDIT` (crédito de la tienda), `FREE`
    /// (cortesía) o null si el torneo no tenía costo.
    pub payment_method: Option<String>,
    /// Importe cobrado por la inscripción (efectivo o crédito).
    pub amount_paid: Credits,
    pub fee_operation_id: Option<i64>,
    pub fee_refunded: bool,
    pub final_position: Option<i64>,
    pub prize: Option<Credits>,
    /// Fase 5: puntos de ranking de la inscripción (null si el torneo no está
    /// FINISHED o no cuenta para el ranking).
    pub ranking_points: Option<Credits>,
    pub created_at: String,
}

impl From<&Registration> for RegistrationView {
    fn from(r: &Registration) -> Self {
        Self {
            id: r.id,
            customer_id: r.customer_id,
            name: r.name.clone(),
            nickname: r.nickname.clone(),
            display_name: r.display_name(),
            has_photo: r.photo_version.is_some(),
            photo_version: r.photo_version.clone(),
            deck: r.deck.clone(),
            joined_round: r.joined_round,
            dropped_after_round: r.dropped_after_round,
            fixed_table: r.fixed_table,
            exempt: r.exempt,
            payment_method: r.payment_method.clone(),
            amount_paid: Credits(r.paid_c),
            fee_operation_id: r.fee_operation_id,
            fee_refunded: r.fee_refunded,
            final_position: r.final_position,
            prize: r.prize_c.map(Credits),
            ranking_points: None,
            created_at: r.created_at.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimerState {
    pub duration_sec: i64,
    pub running: bool,
    pub ends_at: Option<String>,
    /// Negativo = tiempo extra transcurrido.
    pub remaining_sec: i64,
}

/// Estado de un temporizador (duración, inicio del tramo actual y segundos
/// acumulados) en el instante `now`.
pub fn timer_from(
    duration: Option<i64>,
    start: Option<&str>,
    accumulated: i64,
    now: DateTime<Utc>,
) -> Option<TimerState> {
    let duration = duration?;
    let since = start.and_then(parse_iso);
    let running_ms = since
        .map(|s| (now - s).num_milliseconds().max(0))
        .unwrap_or(0);
    let elapsed_ms = accumulated * 1000 + running_ms;
    let remaining_ms = duration * 1000 - elapsed_ms;
    Some(TimerState {
        duration_sec: duration,
        running: since.is_some(),
        ends_at: since.map(|s| iso_millis(s + Duration::seconds(duration - accumulated))),
        // Redondeo hacia abajo: 0.4 s restantes se muestran como 0.
        remaining_sec: remaining_ms.div_euclid(1000),
    })
}

/// Estado del temporizador de una ronda en el instante `now`.
pub fn timer_state(r: &RoundState, now: DateTime<Utc>) -> Option<TimerState> {
    timer_from(
        r.timer_duration,
        r.timer_start.as_deref(),
        r.timer_accumulated,
        now,
    )
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchView {
    pub id: i64,
    pub table: i64,
    pub p1: i64,
    pub p2: Option<i64>,
    pub result: &'static str,
    pub games: Option<GameScore>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundView {
    pub id: i64,
    pub number: u32,
    pub complete: bool,
    pub timer: Option<TimerState>,
    pub warnings: Vec<EngineWarning>,
    pub matches: Vec<MatchView>,
}

pub fn round_view(r: &RoundState, now: DateTime<Utc>) -> RoundView {
    RoundView {
        id: r.id,
        number: r.number,
        complete: r.pending() == 0,
        timer: timer_state(r, now),
        warnings: r.warnings.clone(),
        matches: r
            .matches
            .iter()
            .map(|m| MatchView {
                id: m.id,
                table: m.table,
                p1: m.p1,
                p2: m.p2,
                result: result_to_str(m.result),
                games: m.games,
                updated_at: m.updated_at.clone(),
            })
            .collect(),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhaseView {
    pub id: i64,
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub order: i64,
    pub status: &'static str,
    pub rounds: Option<Vec<RoundView>>,
    pub bracket: Option<Bracket>,
    /// Fase 6: temporizador de las fases de eliminación (null en SWISS/RR).
    pub timer: Option<TimerState>,
}

pub fn phase_view(p: &PhaseState, now: DateTime<Utc>) -> PhaseView {
    PhaseView {
        id: p.id,
        kind: p.kind.as_str(),
        order: p.order,
        status: if p.done { "DONE" } else { "RUNNING" },
        rounds: p
            .kind
            .has_rounds()
            .then(|| p.rounds.iter().map(|r| round_view(r, now)).collect()),
        bracket: p.bracket.clone(),
        timer: if p.kind.has_rounds() {
            None
        } else {
            timer_from(
                p.timer_duration,
                p.timer_start.as_deref(),
                p.timer_accumulated,
                now,
            )
        },
    }
}

// ---------------------------------------------------------------------------
// Reglas de avance (compartidas por `actions` y por el servicio)
// ---------------------------------------------------------------------------

fn plural(n: usize, one: &str, many: &str) -> String {
    if n == 1 {
        format!("{n} {one}")
    } else {
        format!("{n} {many}")
    }
}

/// "Faltan 3 resultados de la ronda 2" (o `None` si no falta ninguno).
pub fn pending_reason(phase: &PhaseState) -> Option<String> {
    let rounds: Vec<&RoundState> = phase.rounds.iter().filter(|r| r.pending() > 0).collect();
    let total: usize = rounds.iter().map(|r| r.pending()).sum();
    if total == 0 {
        return None;
    }
    let verb = if total == 1 { "Falta" } else { "Faltan" };
    let what = plural(total, "resultado", "resultados");
    Some(if rounds.len() == 1 {
        format!("{verb} {what} de la ronda {}", rounds[0].number)
    } else {
        let list: Vec<String> = rounds.iter().map(|r| r.number.to_string()).collect();
        format!("{verb} {what} en las rondas {}", list.join(", "))
    })
}

fn bracket_pending(b: &Bracket) -> usize {
    b.matches.iter().filter(|m| !m.result.is_final()).count()
}

fn bracket_reason(b: &Bracket, top_cut: bool) -> Option<String> {
    let n = bracket_pending(b);
    if n == 0 {
        return None;
    }
    let verb = if n == 1 { "Falta" } else { "Faltan" };
    let what = plural(n, "partida", "partidas");
    Some(if top_cut {
        format!("{verb} {what} del top cut")
    } else {
        format!("{verb} {what} del bracket")
    })
}

fn require_running(st: &TournamentState) -> Result<(), String> {
    match st.t.status {
        Status::Running => Ok(()),
        Status::Registration => Err("El torneo aún no ha iniciado".into()),
        Status::Finished => Err("El torneo ya terminó".into()),
        Status::Cancelled => Err("El torneo fue cancelado".into()),
    }
}

pub fn check_start(st: &TournamentState) -> Result<(), String> {
    if st.t.status != Status::Registration {
        return Err("El torneo ya se inició".into());
    }
    let min = st.t.format.min_players();
    let n = st.active_count();
    if n < min {
        return Err(format!(
            "Se necesitan al menos {min} jugadores para iniciar (hay {n})"
        ));
    }
    Ok(())
}

/// Fase suizo en curso (para `rounds/next`, deshacer y top cut).
fn running_swiss(st: &TournamentState) -> Result<&PhaseState, String> {
    require_running(st)?;
    let phase = st
        .round_phase()
        .filter(|p| p.kind == PhaseKind::Swiss)
        .ok_or_else(|| "Este torneo no tiene rondas suizas".to_string())?;
    if phase.done {
        return Err("La fase suizo ya terminó".into());
    }
    Ok(phase)
}

/// Rondas totales del suizo (fijadas al iniciar).
fn total_rounds(st: &TournamentState) -> u32 {
    st.t.config.rounds.unwrap_or(0)
}

pub fn check_next_round(st: &TournamentState) -> Result<(), String> {
    let phase = running_swiss(st)?;
    if let Some(r) = pending_reason(phase) {
        return Err(r);
    }
    let total = total_rounds(st);
    if phase.rounds.len() as u32 >= total {
        return Err(format!("Ya se jugaron las {total} rondas del suizo"));
    }
    Ok(())
}

pub fn check_undo_round(st: &TournamentState) -> Result<(), String> {
    let phase = running_swiss(st)?;
    if phase.rounds.len() < 2 {
        return Err("Solo se puede deshacer a partir de la ronda 2".into());
    }
    Ok(())
}

/// Corte efectivo del top cut: `config.topCut` o el sugerido para los jugadores
/// activos (con un mínimo útil de Top 4 con 8+ jugadores o Top 2 con menos).
pub fn effective_cut(st: &TournamentState) -> usize {
    if let Some(c) = st.t.config.top_cut {
        return c as usize;
    }
    let active = st.active_count();
    match suggested_top_cut(active) as usize {
        0 if active >= 8 => 4,
        0 => 2,
        c => c,
    }
}

pub fn check_top_cut(st: &TournamentState) -> Result<(), String> {
    require_running(st)?;
    if st.t.format != Format::SwissTop {
        return Err("Este formato no tiene top cut".into());
    }
    if st.elim_phase().is_some() {
        return Err("El top cut ya se inició".into());
    }
    let phase = running_swiss(st)?;
    if let Some(r) = pending_reason(phase) {
        return Err(r);
    }
    let total = total_rounds(st);
    let played = phase.rounds.len() as u32;
    if played < total {
        return Err(format!(
            "El suizo aún no termina (ronda {played} de {total})"
        ));
    }
    let cut = effective_cut(st);
    if st.active_count() < cut {
        return Err(format!(
            "No hay suficientes jugadores activos para un Top {cut}"
        ));
    }
    Ok(())
}

pub fn check_finish(st: &TournamentState) -> Result<(), String> {
    require_running(st)?;
    let elim = st.elim_phase();
    if let Some(p) = elim
        && let Some(b) = &p.bracket
    {
        return match bracket_reason(b, st.t.format == Format::SwissTop) {
            Some(r) => Err(r),
            None => Ok(()),
        };
    }
    let phase = st
        .round_phase()
        .ok_or_else(|| "El torneo no tiene fases".to_string())?;
    if let Some(r) = pending_reason(phase) {
        return Err(r);
    }
    if phase.kind == PhaseKind::Swiss {
        let total = total_rounds(st);
        let played = phase.rounds.len() as u32;
        if played < total {
            let left = total - played;
            return Err(format!(
                "{} por jugar (ronda {played} de {total})",
                if left == 1 {
                    "Falta 1 ronda".to_string()
                } else {
                    format!("Faltan {left} rondas")
                }
            ));
        }
    }
    if st.t.format == Format::SwissTop {
        return Err("Falta jugar el top cut".into());
    }
    Ok(())
}

/// ¿Se puede inscribir a alguien más ahora?
pub fn check_register(st: &TournamentState) -> Result<(), String> {
    if let Some(max) = st.t.config.max_players
        && st.regs.len() >= max as usize
    {
        return Err(format!("El torneo está lleno ({max} jugadores)"));
    }
    match st.t.status {
        Status::Registration => Ok(()),
        Status::Running => check_late_registration(st),
        Status::Finished => Err("El torneo ya terminó".into()),
        Status::Cancelled => Err("El torneo fue cancelado".into()),
    }
}

fn check_late_registration(st: &TournamentState) -> Result<(), String> {
    let cfg = &st.t.config;
    if !cfg.late_registration {
        return Err("Este torneo no permite inscripción tardía".into());
    }
    if !st.t.format.is_swiss() {
        return Err("La inscripción tardía solo está disponible en torneos suizos".into());
    }
    let phase = running_swiss(st)?;
    let current = phase.rounds.len() as u32;
    if let Some(until) = cfg.late_registration_until_round
        && current > until
    {
        return Err(format!("La inscripción tardía cerró en la ronda {until}"));
    }
    if current >= total_rounds(st) {
        return Err("Ya no quedan rondas por jugar".into());
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Detalle
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Actions {
    pub can_edit_config: bool,
    pub can_register: bool,
    pub can_start: bool,
    pub can_next_round: bool,
    pub can_undo_round: bool,
    pub can_start_top_cut: bool,
    pub can_finish: bool,
    pub can_reopen: bool,
    pub can_cancel: bool,
    pub reason: Option<String>,
}

pub fn actions(st: &TournamentState, is_admin: bool) -> Actions {
    let can_start = check_start(st).is_ok();
    let can_next_round = check_next_round(st).is_ok();
    let can_start_top_cut = check_top_cut(st).is_ok();
    let can_finish = check_finish(st).is_ok();
    let reason = match st.t.status {
        Status::Registration => check_start(st).err(),
        Status::Running if can_next_round || can_start_top_cut || can_finish => None,
        Status::Running => st
            .running_phase()
            .filter(|p| p.kind.has_rounds())
            .and_then(pending_reason)
            .or_else(|| check_finish(st).err()),
        Status::Finished => Some("El torneo ya terminó".into()),
        Status::Cancelled => Some("El torneo fue cancelado".into()),
    };
    Actions {
        can_edit_config: matches!(st.t.status, Status::Registration | Status::Running),
        can_register: check_register(st).is_ok(),
        can_start,
        can_next_round,
        can_undo_round: check_undo_round(st).is_ok(),
        can_start_top_cut,
        can_finish,
        can_reopen: is_admin && st.t.status == Status::Finished,
        can_cancel: is_admin && st.t.status != Status::Cancelled,
        reason,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailTournament {
    #[serde(flatten)]
    pub summary: TournamentSummary,
    pub config: TournamentConfig,
    pub notes: Option<String>,
    pub ended_early: bool,
    pub cancel_reason: Option<String>,
    /// Fase 5: tabla de puntos usada (si ya se calcularon puntos).
    pub points_table_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TournamentDetail {
    pub tournament: DetailTournament,
    pub registrations: Vec<RegistrationView>,
    pub phases: Vec<PhaseView>,
    pub actions: Actions,
    /// Fase 6: reportes de los jugadores pendientes de revisar.
    pub pending_reports: Vec<crate::tournaments::reports::PlayerReport>,
    pub server_now: String,
}

/// Carga y arma el `TournamentDetail` completo.
pub async fn detail(
    conn: &mut SqliteConnection,
    id: i64,
    is_admin: bool,
) -> ApiResult<TournamentDetail> {
    let st = repo::load_state(conn, id).await?;
    let summary = summary(conn, id).await?;
    let now = Utc::now();
    let points_table_id: Option<i64> = sqlx::query_scalar(
        "SELECT tabla_id FROM puntos_ranking WHERE torneo_id = ? AND tabla_id IS NOT NULL
         ORDER BY id LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .flatten();
    let counts = st.t.status == Status::Finished && st.t.config.counts_for_ranking;
    let points: std::collections::HashMap<i64, i64> = if counts {
        sqlx::query_as(
            "SELECT cliente_id, SUM(puntos_c) FROM puntos_ranking WHERE torneo_id = ?
             GROUP BY cliente_id",
        )
        .bind(id)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .collect()
    } else {
        Default::default()
    };
    let pending_reports = crate::tournaments::reports::pending_for_staff(conn, &st).await?;
    Ok(TournamentDetail {
        actions: actions(&st, is_admin),
        pending_reports,
        registrations: st
            .regs
            .iter()
            .map(|r| RegistrationView {
                ranking_points: counts
                    .then(|| Credits(points.get(&r.customer_id).copied().unwrap_or(0))),
                ..RegistrationView::from(r)
            })
            .collect(),
        phases: st.phases.iter().map(|p| phase_view(p, now)).collect(),
        tournament: DetailTournament {
            summary,
            config: st.t.config.clone(),
            notes: st.t.notes.clone(),
            ended_early: st.t.ended_early,
            cancel_reason: st.t.cancel_reason.clone(),
            points_table_id,
        },
        server_now: iso_millis(now),
    })
}

/// ¿Esta partida del bracket es una victoria (no BYE) del jugador?
pub fn bracket_outcome(
    result: MatchResult,
    p1: Option<i64>,
    p2: Option<i64>,
    me: i64,
) -> Option<bool> {
    match (result, p1, p2) {
        (MatchResult::P1Win, Some(a), Some(b)) if a == me || b == me => Some(a == me),
        (MatchResult::P2Win, Some(a), Some(b)) if a == me || b == me => Some(b == me),
        (MatchResult::Bye, Some(a), None) | (MatchResult::Bye, None, Some(a)) if a == me => {
            Some(true)
        }
        _ => None,
    }
}

/// Récord de partidas de una inscripción (suizo/RR + bracket; el BYE cuenta
/// como victoria).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Record {
    pub wins: u32,
    pub losses: u32,
    pub draws: u32,
}

/// Suma una partida del suizo/RR al récord de sus jugadores.
pub fn tally_match(
    records: &mut std::collections::HashMap<i64, Record>,
    p1: i64,
    p2: Option<i64>,
    result: MatchResult,
) {
    for me in std::iter::once(p1).chain(p2) {
        let is_p1 = me == p1;
        let entry = records.entry(me).or_default();
        match result {
            MatchResult::Bye => entry.wins += 1,
            MatchResult::P1Win if is_p1 => entry.wins += 1,
            MatchResult::P2Win if !is_p1 => entry.wins += 1,
            MatchResult::P1Win | MatchResult::P2Win | MatchResult::DoubleLoss => entry.losses += 1,
            MatchResult::Draw => entry.draws += 1,
            MatchResult::Pending => {}
        }
    }
}

/// Suma las partidas de un bracket al récord de sus jugadores.
pub fn tally_bracket(records: &mut std::collections::HashMap<i64, Record>, b: &Bracket) {
    for m in &b.matches {
        for me in m.p1.into_iter().chain(m.p2) {
            if let Some(won) = bracket_outcome(m.result, m.p1, m.p2, me) {
                let entry = records.entry(me).or_default();
                if won {
                    entry.wins += 1;
                } else {
                    entry.losses += 1;
                }
            }
        }
    }
}

/// Récord de cada inscripción de un torneo (por id de inscripción).
pub fn records_of(st: &TournamentState) -> std::collections::HashMap<i64, Record> {
    let mut records = std::collections::HashMap::new();
    for phase in &st.phases {
        for round in &phase.rounds {
            for m in &round.matches {
                tally_match(&mut records, m.p1, m.p2, m.result);
            }
        }
        if let Some(b) = &phase.bracket {
            tally_bracket(&mut records, b);
        }
    }
    records
}
