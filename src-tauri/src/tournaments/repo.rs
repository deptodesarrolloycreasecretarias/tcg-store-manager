//! Capa de traducción BD ↔ motor.
//!
//! Se carga el estado completo de un torneo (torneo, inscripciones, fases,
//! rondas y partidas) en [`TournamentState`] y desde ahí se construyen los
//! tipos del motor (`Vec<Player>`, `Vec<Round>`, `Bracket`). Las escrituras son
//! funciones pequeñas que reciben la conexión de la transacción abierta.

use std::collections::HashMap;

use serde_json::Value;
use sqlx::{FromRow, SqliteConnection};

use crate::{
    engine::{
        EngineWarning, GameScore, Match, MatchResult, Player, PlayerId, Round, elimination::Bracket,
    },
    error::{ApiError, ApiResult},
    tournaments::config::{Format, TournamentConfig},
    util::now_iso,
};

// ---------------------------------------------------------------------------
// Enumeraciones de la BD
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Registration,
    Running,
    Finished,
    Cancelled,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Registration => "REGISTRATION",
            Self::Running => "RUNNING",
            Self::Finished => "FINISHED",
            Self::Cancelled => "CANCELLED",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "REGISTRATION" => Some(Self::Registration),
            "RUNNING" => Some(Self::Running),
            "FINISHED" => Some(Self::Finished),
            "CANCELLED" => Some(Self::Cancelled),
            _ => None,
        }
    }
}

/// Tipo de fase.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PhaseKind {
    Swiss,
    RoundRobin,
    SingleElim,
    DoubleElim,
}

impl PhaseKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Swiss => "SWISS",
            Self::RoundRobin => "ROUND_ROBIN",
            Self::SingleElim => "SINGLE_ELIM",
            Self::DoubleElim => "DOUBLE_ELIM",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "SWISS" => Some(Self::Swiss),
            "ROUND_ROBIN" => Some(Self::RoundRobin),
            "SINGLE_ELIM" => Some(Self::SingleElim),
            "DOUBLE_ELIM" => Some(Self::DoubleElim),
            _ => None,
        }
    }

    /// Suizo o todos contra todos (con rondas y partidas).
    pub fn has_rounds(self) -> bool {
        matches!(self, Self::Swiss | Self::RoundRobin)
    }
}

pub fn result_to_str(r: MatchResult) -> &'static str {
    match r {
        MatchResult::Pending => "PENDING",
        MatchResult::P1Win => "P1_WIN",
        MatchResult::P2Win => "P2_WIN",
        MatchResult::Draw => "DRAW",
        MatchResult::DoubleLoss => "DOUBLE_LOSS",
        MatchResult::Bye => "BYE",
    }
}

pub fn parse_result(s: &str) -> Option<MatchResult> {
    serde_json::from_value(Value::String(s.to_string())).ok()
}

// ---------------------------------------------------------------------------
// Estado cargado
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct Tournament {
    pub id: i64,
    pub name: String,
    pub game_id: i64,
    pub game_name: String,
    pub game_color: String,
    pub format: Format,
    pub status: Status,
    pub scheduled_at: String,
    pub config: TournamentConfig,
    pub seed: Option<i64>,
    pub notes: Option<String>,
    pub ended_early: bool,
    pub created_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub cancel_reason: Option<String>,
}

impl Tournament {
    /// Semilla del motor (u64 guardado como i64 con los mismos bits).
    pub fn engine_seed(&self) -> u64 {
        self.seed.unwrap_or(0) as u64
    }
}

#[derive(Debug, Clone, FromRow)]
pub struct Registration {
    pub id: i64,
    pub customer_id: i64,
    pub name: String,
    pub nickname: Option<String>,
    pub photo_version: Option<String>,
    pub deck: Option<String>,
    pub joined_round: i64,
    pub dropped_after_round: Option<i64>,
    pub fixed_table: Option<i64>,
    pub fee_operation_id: Option<i64>,
    pub fee_refunded: bool,
    pub exempt: bool,
    /// `CASH`, `CREDIT`, `FREE` o NULL (sin costo).
    pub payment_method: Option<String>,
    /// Importe cobrado (efectivo o crédito), en centésimos.
    pub paid_c: i64,
    pub final_position: Option<i64>,
    pub prize_operation_id: Option<i64>,
    /// Premio pagado y no revertido, en centésimos.
    pub prize_c: Option<i64>,
    pub created_at: String,
}

impl Registration {
    pub fn display_name(&self) -> String {
        self.nickname.clone().unwrap_or_else(|| self.name.clone())
    }

    pub fn dropped(&self) -> bool {
        self.dropped_after_round.is_some()
    }

    /// Jugador del motor (`PlayerId` = id de la inscripción).
    pub fn to_player(&self) -> Player {
        Player {
            id: self.id,
            name: self.display_name(),
            seed: None,
            dropped_after_round: self.dropped_after_round.map(|r| r.max(0) as u32),
            joined_round: Some(self.joined_round.max(1) as u32),
            fixed_table: self.fixed_table.map(|t| t.max(0) as u32),
        }
    }
}

#[derive(Debug, Clone)]
pub struct MatchState {
    pub id: i64,
    pub table: i64,
    pub p1: i64,
    pub p2: Option<i64>,
    pub result: MatchResult,
    pub games: Option<GameScore>,
    pub updated_at: String,
}

impl MatchState {
    pub fn involves(&self, id: i64) -> bool {
        self.p1 == id || self.p2 == Some(id)
    }
}

#[derive(Debug, Clone)]
pub struct RoundState {
    pub id: i64,
    pub number: u32,
    pub warnings: Vec<EngineWarning>,
    pub timer_duration: Option<i64>,
    pub timer_start: Option<String>,
    pub timer_accumulated: i64,
    pub matches: Vec<MatchState>,
}

impl RoundState {
    pub fn pending(&self) -> usize {
        self.matches
            .iter()
            .filter(|m| m.result == MatchResult::Pending)
            .count()
    }

    pub fn to_engine(&self) -> Round {
        Round {
            number: self.number,
            matches: self
                .matches
                .iter()
                .map(|m| Match {
                    table: m.table.max(0) as u32,
                    p1: m.p1,
                    p2: m.p2,
                    result: m.result,
                    games: m.games,
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct PhaseState {
    pub id: i64,
    pub kind: PhaseKind,
    pub order: i64,
    pub done: bool,
    pub bracket: Option<Bracket>,
    pub rounds: Vec<RoundState>,
    /// Fase 6: temporizador de las fases de eliminación.
    pub timer_duration: Option<i64>,
    pub timer_start: Option<String>,
    pub timer_accumulated: i64,
}

impl PhaseState {
    pub fn engine_rounds(&self) -> Vec<Round> {
        self.rounds.iter().map(RoundState::to_engine).collect()
    }

    pub fn pending_matches(&self) -> usize {
        self.rounds.iter().map(RoundState::pending).sum()
    }

    /// Ronda abierta: la primera con partidas pendientes o, si todas están
    /// completas, la última.
    pub fn open_round(&self) -> Option<&RoundState> {
        self.rounds
            .iter()
            .find(|r| r.pending() > 0)
            .or_else(|| self.rounds.last())
    }

    pub fn last_round_number(&self) -> u32 {
        self.rounds.last().map(|r| r.number).unwrap_or(0)
    }
}

/// Estado completo de un torneo.
#[derive(Debug, Clone)]
pub struct TournamentState {
    pub t: Tournament,
    pub regs: Vec<Registration>,
    pub phases: Vec<PhaseState>,
}

impl TournamentState {
    pub fn players(&self) -> Vec<Player> {
        self.regs.iter().map(Registration::to_player).collect()
    }

    pub fn reg(&self, id: i64) -> Option<&Registration> {
        self.regs.iter().find(|r| r.id == id)
    }

    pub fn names(&self) -> HashMap<PlayerId, String> {
        self.regs.iter().map(|r| (r.id, r.display_name())).collect()
    }

    pub fn active_count(&self) -> usize {
        self.regs.iter().filter(|r| !r.dropped()).count()
    }

    /// Fase principal con rondas (suizo o todos contra todos).
    pub fn round_phase(&self) -> Option<&PhaseState> {
        self.phases.iter().find(|p| p.kind.has_rounds())
    }

    /// Fase de eliminación (bracket), si existe.
    pub fn elim_phase(&self) -> Option<&PhaseState> {
        self.phases.iter().find(|p| p.bracket.is_some())
    }

    /// Fase en curso (la última no terminada) o, si todas terminaron, la última.
    pub fn current_phase(&self) -> Option<&PhaseState> {
        self.phases
            .iter()
            .rev()
            .find(|p| !p.done)
            .or_else(|| self.phases.last())
    }

    /// Fase activa (no terminada).
    pub fn running_phase(&self) -> Option<&PhaseState> {
        self.phases.iter().rev().find(|p| !p.done)
    }
}

// ---------------------------------------------------------------------------
// Carga
// ---------------------------------------------------------------------------

#[derive(FromRow)]
struct TournamentRow {
    id: i64,
    name: String,
    game_id: i64,
    game_name: String,
    game_color: String,
    format: String,
    status: String,
    scheduled_at: String,
    config: String,
    seed: Option<i64>,
    notes: Option<String>,
    ended_early: bool,
    created_at: String,
    started_at: Option<String>,
    finished_at: Option<String>,
    cancel_reason: Option<String>,
}

#[derive(FromRow)]
struct PhaseRow {
    id: i64,
    kind: String,
    order: i64,
    status: String,
    bracket: Option<String>,
    timer_duration: Option<i64>,
    timer_start: Option<String>,
    timer_accumulated: i64,
}

#[derive(FromRow)]
struct RoundRow {
    id: i64,
    phase_id: i64,
    number: i64,
    warnings: Option<String>,
    timer_duration: Option<i64>,
    timer_start: Option<String>,
    timer_accumulated: i64,
}

#[derive(FromRow)]
struct MatchRow {
    id: i64,
    round_id: i64,
    table: i64,
    p1: i64,
    p2: Option<i64>,
    result: String,
    g1: Option<i64>,
    g2: Option<i64>,
    gd: Option<i64>,
    updated_at: String,
}

pub const REGISTRATION_SELECT: &str = "SELECT i.id, i.cliente_id AS customer_id, c.nombre AS name,
        c.apodo AS nickname, f.actualizado_en AS photo_version, i.mazo AS deck,
        i.ronda_ingreso AS joined_round, i.retirado_tras_ronda AS dropped_after_round,
        i.mesa_fija AS fixed_table, i.operacion_inscripcion_id AS fee_operation_id,
        (oi.revertida_por IS NOT NULL) AS fee_refunded, i.exento AS exempt,
        i.metodo_pago AS payment_method, i.importe_c AS paid_c,
        i.posicion_final AS final_position, i.operacion_premio_id AS prize_operation_id,
        CASE WHEN op.revertida_por IS NULL THEN op.total_c END AS prize_c,
        i.creado_en AS created_at
    FROM inscripciones i
    JOIN clientes c ON c.id = i.cliente_id
    LEFT JOIN clientes_fotos f ON f.cliente_id = c.id
    LEFT JOIN operaciones oi ON oi.id = i.operacion_inscripcion_id
    LEFT JOIN operaciones op ON op.id = i.operacion_premio_id";

pub fn bracket_from_json(s: &str) -> ApiResult<Bracket> {
    serde_json::from_str(s).map_err(|e| ApiError::internal(format!("bracket inválido: {e}")))
}

pub fn bracket_to_json(b: &Bracket) -> String {
    serde_json::to_string(b).unwrap_or_else(|_| "null".into())
}

pub async fn load_registration(
    conn: &mut SqliteConnection,
    tournament_id: i64,
    reg_id: i64,
) -> ApiResult<Registration> {
    let sql = format!("{REGISTRATION_SELECT} WHERE i.torneo_id = ? AND i.id = ?");
    sqlx::query_as(&sql)
        .bind(tournament_id)
        .bind(reg_id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| ApiError::not_found("No se encontró la inscripción"))
}

pub async fn load_tournament(conn: &mut SqliteConnection, id: i64) -> ApiResult<Tournament> {
    let row: TournamentRow = sqlx::query_as(
        "SELECT t.id, t.nombre AS name, t.juego_id AS game_id, j.nombre AS game_name,
                j.color AS game_color, t.formato AS format, t.estado AS status,
                t.programado_para AS scheduled_at, t.config, t.semilla AS seed, t.notas AS notes,
                t.terminado_antes AS ended_early, t.creado_en AS created_at,
                t.iniciado_en AS started_at, t.finalizado_en AS finished_at,
                t.motivo_cancelacion AS cancel_reason
         FROM torneos t JOIN juegos j ON j.id = t.juego_id WHERE t.id = ?",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| ApiError::not_found("No se encontró el torneo"))?;
    Ok(Tournament {
        id: row.id,
        name: row.name,
        game_id: row.game_id,
        game_name: row.game_name,
        game_color: row.game_color,
        format: Format::parse(&row.format)
            .ok_or_else(|| ApiError::internal(format!("formato inválido: {}", row.format)))?,
        status: Status::parse(&row.status)
            .ok_or_else(|| ApiError::internal(format!("estado inválido: {}", row.status)))?,
        scheduled_at: row.scheduled_at,
        config: TournamentConfig::from_json(&row.config)?,
        seed: row.seed,
        notes: row.notes,
        ended_early: row.ended_early,
        created_at: row.created_at,
        started_at: row.started_at,
        finished_at: row.finished_at,
        cancel_reason: row.cancel_reason,
    })
}

/// Carga el estado completo del torneo (404 si no existe).
pub async fn load_state(conn: &mut SqliteConnection, id: i64) -> ApiResult<TournamentState> {
    let t = load_tournament(conn, id).await?;
    let sql = format!("{REGISTRATION_SELECT} WHERE i.torneo_id = ? ORDER BY i.id");
    let regs: Vec<Registration> = sqlx::query_as(&sql).bind(id).fetch_all(&mut *conn).await?;

    let phase_rows: Vec<PhaseRow> = sqlx::query_as(
        "SELECT id, tipo AS kind, orden AS \"order\", estado AS status, bracket,
                temporizador_duracion AS timer_duration, temporizador_inicio AS timer_start,
                temporizador_acumulado AS timer_accumulated
         FROM fases WHERE torneo_id = ? ORDER BY orden, id",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let round_rows: Vec<RoundRow> = sqlx::query_as(
        "SELECT r.id, r.fase_id AS phase_id, r.numero AS number, r.avisos AS warnings,
                r.temporizador_duracion AS timer_duration, r.temporizador_inicio AS timer_start,
                r.temporizador_acumulado AS timer_accumulated
         FROM rondas r JOIN fases f ON f.id = r.fase_id
         WHERE f.torneo_id = ? ORDER BY r.fase_id, r.numero",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let match_rows: Vec<MatchRow> = sqlx::query_as(
        "SELECT p.id, p.ronda_id AS round_id, p.mesa AS \"table\", p.jugador1_id AS p1,
                p.jugador2_id AS p2, p.resultado AS result, p.juegos_j1 AS g1,
                p.juegos_j2 AS g2, p.juegos_empate AS gd, p.actualizado_en AS updated_at
         FROM partidas p JOIN rondas r ON r.id = p.ronda_id JOIN fases f ON f.id = r.fase_id
         WHERE f.torneo_id = ?
         ORDER BY p.ronda_id, (p.mesa = 0), p.mesa, p.id",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;

    let mut matches_by_round: HashMap<i64, Vec<MatchState>> = HashMap::new();
    for m in match_rows {
        let result = parse_result(&m.result)
            .ok_or_else(|| ApiError::internal(format!("resultado inválido: {}", m.result)))?;
        let games = match (m.g1, m.g2) {
            (Some(a), Some(b)) => Some(GameScore {
                p1: a.clamp(0, 255) as u8,
                p2: b.clamp(0, 255) as u8,
                draws: m.gd.unwrap_or(0).clamp(0, 255) as u8,
            }),
            _ => None,
        };
        matches_by_round
            .entry(m.round_id)
            .or_default()
            .push(MatchState {
                id: m.id,
                table: m.table,
                p1: m.p1,
                p2: m.p2,
                result,
                games,
                updated_at: m.updated_at,
            });
    }
    let mut rounds_by_phase: HashMap<i64, Vec<RoundState>> = HashMap::new();
    for r in round_rows {
        let warnings = r
            .warnings
            .as_deref()
            .and_then(|w| serde_json::from_str(w).ok())
            .unwrap_or_default();
        rounds_by_phase
            .entry(r.phase_id)
            .or_default()
            .push(RoundState {
                id: r.id,
                number: r.number.max(0) as u32,
                warnings,
                timer_duration: r.timer_duration,
                timer_start: r.timer_start,
                timer_accumulated: r.timer_accumulated,
                matches: matches_by_round.remove(&r.id).unwrap_or_default(),
            });
    }
    let mut phases = Vec::with_capacity(phase_rows.len());
    for p in phase_rows {
        phases.push(PhaseState {
            id: p.id,
            kind: PhaseKind::parse(&p.kind)
                .ok_or_else(|| ApiError::internal(format!("fase inválida: {}", p.kind)))?,
            order: p.order,
            done: p.status == "DONE",
            bracket: p.bracket.as_deref().map(bracket_from_json).transpose()?,
            rounds: rounds_by_phase.remove(&p.id).unwrap_or_default(),
            timer_duration: p.timer_duration,
            timer_start: p.timer_start,
            timer_accumulated: p.timer_accumulated,
        });
    }
    Ok(TournamentState { t, regs, phases })
}

// ---------------------------------------------------------------------------
// Escritura
// ---------------------------------------------------------------------------

pub async fn save_config(
    conn: &mut SqliteConnection,
    id: i64,
    cfg: &TournamentConfig,
) -> ApiResult<()> {
    sqlx::query("UPDATE torneos SET config = ?, formato = ? WHERE id = ?")
        .bind(cfg.to_json())
        .bind(cfg.format.as_str())
        .bind(id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Inserta una fase en curso. `timer_seconds` es la duración del temporizador
/// (detenido) de las fases de eliminación; `None` = sin tiempo.
pub async fn insert_phase(
    conn: &mut SqliteConnection,
    tournament_id: i64,
    kind: PhaseKind,
    order: i64,
    bracket: Option<&Bracket>,
    timer_seconds: Option<i64>,
) -> ApiResult<i64> {
    Ok(sqlx::query(
        "INSERT INTO fases (torneo_id, tipo, orden, estado, bracket, temporizador_duracion,
                            creado_en)
         VALUES (?, ?, ?, 'RUNNING', ?, ?, ?)",
    )
    .bind(tournament_id)
    .bind(kind.as_str())
    .bind(order)
    .bind(bracket.map(bracket_to_json))
    .bind(timer_seconds)
    .bind(now_iso())
    .execute(&mut *conn)
    .await?
    .last_insert_rowid())
}

pub async fn save_bracket(
    conn: &mut SqliteConnection,
    phase_id: i64,
    bracket: &Bracket,
) -> ApiResult<()> {
    sqlx::query("UPDATE fases SET bracket = ? WHERE id = ?")
        .bind(bracket_to_json(bracket))
        .bind(phase_id)
        .execute(&mut *conn)
        .await?;
    crate::tournaments::reports::supersede_stale_bracket(conn, phase_id, bracket).await?;
    Ok(())
}

/// Inserta una ronda con sus partidas. El temporizador queda detenido.
pub async fn insert_round(
    conn: &mut SqliteConnection,
    phase_id: i64,
    round: &Round,
    warnings: &[EngineWarning],
    timer_seconds: Option<i64>,
    user_id: Option<i64>,
) -> ApiResult<i64> {
    let now = now_iso();
    let avisos = serde_json::to_string(warnings).unwrap_or_else(|_| "[]".into());
    let round_id = sqlx::query(
        "INSERT INTO rondas (fase_id, numero, avisos, temporizador_duracion, creado_en)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(phase_id)
    .bind(i64::from(round.number))
    .bind(avisos)
    .bind(timer_seconds)
    .bind(&now)
    .execute(&mut *conn)
    .await?
    .last_insert_rowid();
    for m in &round.matches {
        sqlx::query(
            "INSERT INTO partidas (ronda_id, mesa, jugador1_id, jugador2_id, resultado,
                                   actualizado_por, actualizado_en)
             VALUES (?, ?, ?, ?, ?, (SELECT id FROM usuarios WHERE id = ?), ?)",
        )
        .bind(round_id)
        .bind(i64::from(m.table))
        .bind(m.p1)
        .bind(m.p2)
        .bind(result_to_str(m.result))
        .bind(user_id)
        .bind(&now)
        .execute(&mut *conn)
        .await?;
    }
    Ok(round_id)
}

pub async fn set_match_result(
    conn: &mut SqliteConnection,
    match_id: i64,
    result: MatchResult,
    games: Option<GameScore>,
    user_id: Option<i64>,
) -> ApiResult<()> {
    sqlx::query(
        "UPDATE partidas SET resultado = ?, juegos_j1 = ?, juegos_j2 = ?, juegos_empate = ?,
                actualizado_por = (SELECT id FROM usuarios WHERE id = ?), actualizado_en = ?
         WHERE id = ?",
    )
    .bind(result_to_str(result))
    .bind(games.map(|g| i64::from(g.p1)))
    .bind(games.map(|g| i64::from(g.p2)))
    .bind(games.map(|g| i64::from(g.draws)))
    .bind(user_id)
    .bind(now_iso())
    .bind(match_id)
    .execute(&mut *conn)
    .await?;
    // Fase 6: el resultado capturado reemplaza a los reportes de los jugadores.
    crate::tournaments::reports::supersede_match(conn, match_id).await?;
    Ok(())
}

pub async fn set_dropped(
    conn: &mut SqliteConnection,
    reg_id: i64,
    after_round: Option<i64>,
) -> ApiResult<()> {
    sqlx::query("UPDATE inscripciones SET retirado_tras_ronda = ? WHERE id = ?")
        .bind(after_round)
        .bind(reg_id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}
