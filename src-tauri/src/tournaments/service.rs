//! Mutaciones de torneos. Cada función recibe la conexión de una transacción
//! `BEGIN IMMEDIATE` ya abierta (la abre la ruta), lee el estado, llama al
//! motor y escribe. La actividad se devuelve en [`Outcome`] para registrarla
//! después del commit.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::SqliteConnection;

use crate::{
    activity,
    engine::{
        GameScore, MatchResult, Player, PlayerId, Standings,
        elimination::{self, Bracket, EliminationOptions, SeedingMode},
        round_robin,
        standings::compute_standings,
        swiss::{self, SwissConfig},
        top_cut::seeds_from_standings,
    },
    error::{ApiError, ApiResult},
    ledger::{self, NewLine, NewOperation},
    money::{Credits, format_credits},
    settings::double_option,
    text,
    tournaments::{
        Actor, LATER_ROUNDS_WARNING, Outcome, blocked,
        config::{self, Format, Seeding, TournamentConfig},
        engine_err,
        repo::{self, PhaseKind, PhaseState, Status, TournamentState, parse_result},
        view,
    },
    util::{self, now_iso, parse_iso},
};

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

fn parse_scheduled(s: &str) -> ApiResult<String> {
    parse_iso(s.trim())
        .map(util::to_iso)
        .ok_or_else(|| ApiError::validation("scheduledAt debe ser una fecha ISO válida"))
}

fn standings_of(st: &TournamentState, phase: &PhaseState) -> ApiResult<Standings> {
    compute_standings(
        &st.players(),
        &phase.engine_rounds(),
        &st.t.config.scoring,
        &st.t.config.tiebreak,
    )
    .map_err(engine_err)
}

fn players_by_id(st: &TournamentState) -> HashMap<PlayerId, Player> {
    st.players().into_iter().map(|p| (p.id, p)).collect()
}

/// Valida un orden de siembra: ids de inscripción del torneo, sin repetir.
fn seeded_players(
    st: &TournamentState,
    order: &[i64],
    expected: usize,
    only_active: bool,
) -> ApiResult<Vec<Player>> {
    if order.len() != expected {
        return Err(ApiError::validation(format!(
            "El orden de siembra debe incluir exactamente {expected} inscripciones"
        )));
    }
    let by_id = players_by_id(st);
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(order.len());
    for (i, id) in order.iter().enumerate() {
        if !seen.insert(*id) {
            return Err(ApiError::validation(
                "El orden de siembra tiene inscripciones repetidas",
            ));
        }
        let p = by_id.get(id).ok_or_else(|| {
            ApiError::validation(format!("La inscripción {id} no pertenece a este torneo"))
        })?;
        if only_active && p.dropped_after_round.is_some() {
            return Err(ApiError::validation(format!(
                "{} está retirado y no puede entrar al corte",
                p.name
            )));
        }
        out.push(Player {
            seed: Some(i as u32 + 1),
            ..p.clone()
        });
    }
    Ok(out)
}

/// Marcador enviado por la API.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct GamesInput {
    pub p1: u8,
    pub p2: u8,
    #[serde(default)]
    pub draws: u8,
}

/// Valida el marcador según `bestOf`. En BO1, PENDING y DOUBLE_LOSS se ignora.
pub(crate) fn validate_games(
    result: MatchResult,
    games: Option<GamesInput>,
    best_of: u8,
) -> ApiResult<Option<GameScore>> {
    let Some(g) = games else { return Ok(None) };
    if best_of <= 1 || matches!(result, MatchResult::Pending | MatchResult::DoubleLoss) {
        return Ok(None);
    }
    let need = best_of.div_ceil(2);
    let ok = match result {
        MatchResult::P1Win => g.p1 > g.p2 && g.p1 <= need,
        MatchResult::P2Win => g.p2 > g.p1 && g.p2 <= need,
        MatchResult::Draw => g.p1 == g.p2 && g.p1 < need,
        _ => false,
    };
    if !ok || g.draws > best_of {
        return Err(ApiError::validation(format!(
            "El marcador {}-{} no es válido para ese resultado al mejor de {best_of}",
            g.p1, g.p2
        )));
    }
    Ok(Some(GameScore {
        p1: g.p1,
        p2: g.p2,
        draws: g.draws,
    }))
}

/// Resuelve en cadena las partidas jugables del bracket en las que hay un
/// jugador retirado: gana el rival (si ambos están retirados, gana el p1).
fn auto_resolve_dropped(bracket: &mut Bracket, dropped: &HashSet<i64>) -> ApiResult<()> {
    loop {
        let next = elimination::playable(bracket).into_iter().find_map(|m| {
            let (a, b) = (m.p1?, m.p2?);
            let (da, db) = (dropped.contains(&a), dropped.contains(&b));
            match (da, db) {
                (false, false) => None,
                (true, false) => Some((m.id, MatchResult::P2Win)),
                _ => Some((m.id, MatchResult::P1Win)),
            }
        });
        let Some((id, result)) = next else {
            return Ok(());
        };
        elimination::report(bracket, id, result, None).map_err(engine_err)?;
    }
}

fn dropped_set(st: &TournamentState) -> HashSet<i64> {
    st.regs
        .iter()
        .filter(|r| r.dropped())
        .map(|r| r.id)
        .collect()
}

/// Registra como victoria del rival la partida pendiente del jugador en la
/// ronda abierta (o, con `all_rr`, todas sus partidas pendientes del todos
/// contra todos) y, si hay un bracket activo, su partida jugable.
async fn forfeit(
    conn: &mut SqliteConnection,
    st: &TournamentState,
    reg_id: i64,
    all_rr: bool,
    dropped: &HashSet<i64>,
    actor: &Actor,
) -> ApiResult<()> {
    if let Some(phase) = st.round_phase().filter(|p| !p.done) {
        let rounds: Vec<_> = if all_rr && phase.kind == PhaseKind::RoundRobin {
            phase.rounds.iter().collect()
        } else {
            phase.open_round().into_iter().collect()
        };
        for r in rounds {
            for m in &r.matches {
                if m.result == MatchResult::Pending && m.p2.is_some() && m.involves(reg_id) {
                    let result = if m.p1 == reg_id {
                        MatchResult::P2Win
                    } else {
                        MatchResult::P1Win
                    };
                    repo::set_match_result(conn, m.id, result, None, Some(actor.id)).await?;
                }
            }
        }
    }
    if let Some(phase) = st.elim_phase().filter(|p| !p.done)
        && let Some(bracket) = &phase.bracket
    {
        let mut b = bracket.clone();
        let target = elimination::playable(&b)
            .into_iter()
            .find(|m| m.p1 == Some(reg_id) || m.p2 == Some(reg_id))
            .map(|m| {
                (
                    m.id,
                    if m.p1 == Some(reg_id) {
                        MatchResult::P2Win
                    } else {
                        MatchResult::P1Win
                    },
                )
            });
        if let Some((id, result)) = target {
            elimination::report(&mut b, id, result, None).map_err(engine_err)?;
        }
        auto_resolve_dropped(&mut b, dropped)?;
        if &b != bracket {
            repo::save_bracket(conn, phase.id, &b).await?;
        }
    }
    Ok(())
}

/// Ronda que se guarda en `retirado_tras_ronda` al retirar a un jugador.
fn drop_round(st: &TournamentState, reg_id: i64) -> i64 {
    if let Some(phase) = st.round_phase() {
        if !phase.done {
            return phase.open_round().map(|r| i64::from(r.number)).unwrap_or(0);
        }
        return i64::from(phase.last_round_number());
    }
    // Eliminación sin suizo: la ronda más alta del bracket en la que aparece.
    st.elim_phase()
        .and_then(|p| p.bracket.as_ref())
        .and_then(|b| {
            b.matches
                .iter()
                .filter(|m| m.p1 == Some(reg_id) || m.p2 == Some(reg_id))
                .map(|m| i64::from(m.round))
                .max()
        })
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Torneo: crear, editar, iniciar
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBody {
    pub name: String,
    pub game_id: i64,
    pub scheduled_at: String,
    pub notes: Option<String>,
    #[serde(default)]
    pub config: Option<Value>,
}

/// Construye la config de un torneo o plantilla: `patch` sobre los valores por
/// defecto del juego para el formato indicado (o SWISS), y validada.
pub async fn build_config(
    conn: &mut SqliteConnection,
    game_id: i64,
    patch: Option<&Value>,
) -> ApiResult<TournamentConfig> {
    let game = config::load_game(conn, game_id).await?;
    let format = match patch.and_then(|p| p.get("format")) {
        None | Some(Value::Null) => Format::Swiss,
        Some(Value::String(s)) => Format::parse(s).ok_or_else(|| {
            ApiError::validation(
                "El formato debe ser SWISS, SWISS_TOP, SINGLE_ELIM, DOUBLE_ELIM o ROUND_ROBIN",
            )
        })?,
        Some(_) => return Err(ApiError::validation("El formato no es válido")),
    };
    let base = config::defaults(&game, format);
    let mut cfg = match patch {
        Some(p) => config::merge(&base, p)?,
        None => base,
    };
    config::validate(&mut cfg)?;
    Ok(cfg)
}

pub async fn create(
    conn: &mut SqliteConnection,
    actor: &Actor,
    body: &CreateBody,
) -> ApiResult<(i64, Outcome)> {
    let name = text::required(&body.name, "El nombre", 1, 80)?;
    let scheduled = parse_scheduled(&body.scheduled_at)?;
    let notes = text::optional(body.notes.as_deref(), "Las notas", 2000)?;
    let cfg = build_config(conn, body.game_id, body.config.as_ref()).await?;
    let id = insert_tournament(
        conn,
        actor,
        &name,
        body.game_id,
        &scheduled,
        notes.as_deref(),
        &cfg,
    )
    .await?;
    Ok((
        id,
        Outcome::with(
            activity::TOURNAMENT_CREATED,
            json!({ "id": id, "name": name, "format": cfg.format.as_str() }),
        ),
    ))
}

async fn insert_tournament(
    conn: &mut SqliteConnection,
    actor: &Actor,
    name: &str,
    game_id: i64,
    scheduled: &str,
    notes: Option<&str>,
    cfg: &TournamentConfig,
) -> ApiResult<i64> {
    Ok(sqlx::query(
        "INSERT INTO torneos (nombre, juego_id, formato, estado, programado_para, config, notas,
                              creado_por, creado_en)
         VALUES (?, ?, ?, 'REGISTRATION', ?, ?, ?, (SELECT id FROM usuarios WHERE id = ?), ?)",
    )
    .bind(name)
    .bind(game_id)
    .bind(cfg.format.as_str())
    .bind(scheduled)
    .bind(cfg.to_json())
    .bind(notes)
    .bind(actor.id)
    .bind(now_iso())
    .execute(&mut *conn)
    .await?
    .last_insert_rowid())
}

/// Máximo de torneos de una serie semanal (fase 7).
pub const MAX_SERIES: u32 = 26;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesBody {
    pub name: String,
    pub game_id: i64,
    pub scheduled_at: String,
    pub notes: Option<String>,
    #[serde(default)]
    pub config: Option<Value>,
    /// Número total de torneos (el primero incluido), de 1 a [`MAX_SERIES`].
    pub repeat_weeks: u32,
}

/// Fechas de una serie semanal: misma hora local cada semana (si hay cambio de
/// horario, se conserva la hora de reloj).
pub fn weekly_dates(first: &str, count: u32) -> ApiResult<Vec<String>> {
    use chrono::{Duration, Local, TimeZone, Utc};
    let start = parse_iso(first)
        .ok_or_else(|| ApiError::validation("scheduledAt debe ser una fecha ISO válida"))?;
    let local = start.with_timezone(&Local).naive_local();
    (0..count)
        .map(|i| {
            let naive = local + Duration::weeks(i64::from(i));
            let dt = Local
                .from_local_datetime(&naive)
                .earliest()
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or_else(|| start + Duration::weeks(i64::from(i)));
            Ok(util::to_iso(dt))
        })
        .collect()
}

/// Fase 7: crea `repeat_weeks` torneos iguales, uno por semana. La ruta abre
/// la transacción: si alguno falla no se crea ninguno.
pub async fn create_series(
    conn: &mut SqliteConnection,
    actor: &Actor,
    body: &SeriesBody,
) -> ApiResult<(Vec<i64>, Outcome)> {
    if !(1..=MAX_SERIES).contains(&body.repeat_weeks) {
        return Err(ApiError::validation(format!(
            "repeatWeeks debe ser de 1 a {MAX_SERIES} torneos"
        )));
    }
    let name = text::required(&body.name, "El nombre", 1, 80)?;
    let scheduled = parse_scheduled(&body.scheduled_at)?;
    let notes = text::optional(body.notes.as_deref(), "Las notas", 2000)?;
    let cfg = build_config(conn, body.game_id, body.config.as_ref()).await?;
    let mut ids = Vec::new();
    let mut outcome = Outcome::default();
    for date in weekly_dates(&scheduled, body.repeat_weeks)? {
        let id = insert_tournament(
            conn,
            actor,
            &name,
            body.game_id,
            &date,
            notes.as_deref(),
            &cfg,
        )
        .await?;
        outcome.push(
            activity::TOURNAMENT_CREATED,
            json!({ "id": id, "name": name, "format": cfg.format.as_str(), "series": true }),
        );
        ids.push(id);
    }
    Ok((ids, outcome))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBody {
    pub name: Option<String>,
    pub scheduled_at: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub notes: Option<Option<String>>,
    pub config: Option<Value>,
}

pub async fn update(conn: &mut SqliteConnection, id: i64, body: &UpdateBody) -> ApiResult<Outcome> {
    let st = repo::load_state(conn, id).await?;
    let mut changed: Vec<&str> = Vec::new();
    if let Some(n) = &body.name {
        let n = text::required(n, "El nombre", 1, 80)?;
        sqlx::query("UPDATE torneos SET nombre = ? WHERE id = ?")
            .bind(n)
            .bind(id)
            .execute(&mut *conn)
            .await?;
        changed.push("name");
    }
    if let Some(s) = &body.scheduled_at {
        let s = parse_scheduled(s)?;
        sqlx::query("UPDATE torneos SET programado_para = ? WHERE id = ?")
            .bind(s)
            .bind(id)
            .execute(&mut *conn)
            .await?;
        changed.push("scheduledAt");
    }
    if let Some(notes) = &body.notes {
        let notes = text::optional(notes.as_deref(), "Las notas", 2000)?;
        sqlx::query("UPDATE torneos SET notas = ? WHERE id = ?")
            .bind(notes)
            .bind(id)
            .execute(&mut *conn)
            .await?;
        changed.push("notes");
    }
    if let Some(patch) = &body.config {
        let old = &st.t.config;
        let mut new = config::merge(old, patch)?;
        config::validate(&mut new)?;
        match st.t.status {
            Status::Registration => {
                if let Some(max) = new.max_players
                    && (max as usize) < st.regs.len()
                {
                    return Err(ApiError::conflict(format!(
                        "Ya hay {} inscritos; el cupo no puede ser menor",
                        st.regs.len()
                    )));
                }
            }
            Status::Running => check_running_config(&st, old, &new)?,
            _ => {
                return Err(ApiError::conflict(
                    "No se puede cambiar la configuración de un torneo terminado o cancelado",
                ));
            }
        }
        // Las rondas cuyo temporizador no se ha usado toman el nuevo tiempo.
        if new.round_minutes != old.round_minutes
            && let Some(phase) = st.round_phase()
        {
            sqlx::query(
                "UPDATE rondas SET temporizador_duracion = ?
                 WHERE fase_id = ? AND temporizador_inicio IS NULL AND temporizador_acumulado = 0",
            )
            .bind(new.round_seconds())
            .bind(phase.id)
            .execute(&mut *conn)
            .await?;
        }
        // Fase 6: igual con el temporizador de las fases de eliminación.
        for phase in st.phases.iter().filter(|p| !p.kind.has_rounds()) {
            let secs = new.phase_seconds(phase.order);
            if secs != old.phase_seconds(phase.order) {
                sqlx::query(
                    "UPDATE fases SET temporizador_duracion = ?
                     WHERE id = ? AND temporizador_inicio IS NULL AND temporizador_acumulado = 0",
                )
                .bind(secs)
                .bind(phase.id)
                .execute(&mut *conn)
                .await?;
            }
        }
        repo::save_config(conn, id, &new).await?;
        changed.push("config");
    }
    Ok(Outcome::with(
        activity::TOURNAMENT_UPDATED,
        json!({ "id": id, "name": st.t.name, "fields": changed }),
    ))
}

/// En RUNNING solo se pueden cambiar algunos campos (ver contrato).
fn check_running_config(
    st: &TournamentState,
    old: &TournamentConfig,
    new: &TournamentConfig,
) -> ApiResult<()> {
    let mut allowed = old.clone();
    allowed.round_minutes = new.round_minutes;
    allowed.top_round_minutes = new.top_round_minutes;
    allowed.timeout_result = new.timeout_result;
    allowed.prizes = new.prizes.clone();
    allowed.rounds = new.rounds;
    allowed.top_cut = new.top_cut;
    allowed.late_registration = new.late_registration;
    allowed.late_registration_until_round = new.late_registration_until_round;
    allowed.third_place_match = new.third_place_match;
    // Los puntos de ranking se calculan al cerrar el torneo: cambiarlos en curso es inofensivo.
    allowed.counts_for_ranking = new.counts_for_ranking;
    allowed.points_multiplier = new.points_multiplier;
    // Fase 6: el autorreporte se puede activar o desactivar en cualquier momento.
    allowed.self_report = new.self_report;
    allowed.self_report_auto_apply = new.self_report_auto_apply;
    if &allowed != new {
        return Err(ApiError::conflict(
            "En un torneo en curso solo se pueden cambiar los tiempos, el resultado por tiempo, \
             los premios, las rondas, el top cut, la inscripción tardía, el partido por el 3.er lugar, \
             los ajustes del ranking y el reporte de los jugadores",
        ));
    }
    if new.rounds != old.rounds {
        let phase = st
            .round_phase()
            .filter(|p| p.kind == PhaseKind::Swiss && !p.done)
            .ok_or_else(|| {
                ApiError::conflict("Solo se pueden cambiar las rondas durante el suizo")
            })?;
        let played = phase.rounds.len() as u32;
        match new.rounds {
            Some(r) if r >= played => {}
            _ => {
                return Err(ApiError::conflict(format!(
                    "Las rondas no pueden ser menos que las ya emparejadas ({played})"
                )));
            }
        }
    }
    let before_cut = st.t.format == Format::SwissTop && st.elim_phase().is_none();
    if new.top_cut != old.top_cut && !before_cut {
        return Err(ApiError::conflict(
            "El top cut solo se puede cambiar en SWISS_TOP antes de iniciarlo",
        ));
    }
    if new.third_place_match != old.third_place_match && !before_cut {
        return Err(ApiError::conflict(
            "El partido por el 3.er lugar solo se puede cambiar antes de iniciar el corte",
        ));
    }
    Ok(())
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StartBody {
    pub seed_order: Option<Vec<i64>>,
}

pub async fn start(
    conn: &mut SqliteConnection,
    id: i64,
    actor: &Actor,
    body: &StartBody,
) -> ApiResult<Outcome> {
    let st = repo::load_state(conn, id).await?;
    view::check_start(&st).map_err(blocked)?;
    let mut cfg = st.t.config.clone();
    let seed: u64 = rand::random();
    let players = st.players();
    let n = players.len();
    match cfg.format {
        Format::Swiss | Format::SwissTop => {
            let rounds = cfg
                .rounds
                .unwrap_or_else(|| swiss::suggested_rounds(n))
                .max(1);
            cfg.rounds = Some(rounds);
            let out = swiss::pair_next_round(
                &players,
                &[],
                &SwissConfig {
                    scoring: cfg.scoring,
                    tiebreak: cfg.tiebreak.clone(),
                    seed,
                },
            )
            .map_err(engine_err)?;
            let phase = repo::insert_phase(conn, id, PhaseKind::Swiss, 1, None, None).await?;
            repo::insert_round(
                conn,
                phase,
                &out.round,
                &out.warnings,
                cfg.round_seconds(),
                Some(actor.id),
            )
            .await?;
        }
        Format::RoundRobin => {
            let rounds = round_robin::schedule(&players, seed).map_err(engine_err)?;
            cfg.rounds = Some(rounds.len() as u32);
            let phase = repo::insert_phase(conn, id, PhaseKind::RoundRobin, 1, None, None).await?;
            for r in &rounds {
                repo::insert_round(conn, phase, r, &[], cfg.round_seconds(), Some(actor.id))
                    .await?;
            }
        }
        Format::SingleElim | Format::DoubleElim => {
            let (players, seeding) = match cfg.seeding {
                Seeding::Manual => {
                    let order = body.seed_order.as_deref().ok_or_else(|| {
                        ApiError::validation(
                            "Con siembra manual hay que enviar seedOrder con todas las inscripciones",
                        )
                    })?;
                    (seeded_players(&st, order, n, false)?, SeedingMode::Given)
                }
                Seeding::Random => (players, SeedingMode::Random),
            };
            let opts = EliminationOptions {
                third_place_match: cfg.third_place_match,
                grand_final_reset: cfg.grand_final_reset,
                seed,
                seeding,
            };
            let (bracket, kind) = if cfg.format == Format::SingleElim {
                (
                    elimination::single_elimination(&players, &opts),
                    PhaseKind::SingleElim,
                )
            } else {
                (
                    elimination::double_elimination(&players, &opts),
                    PhaseKind::DoubleElim,
                )
            };
            let bracket = bracket.map_err(engine_err)?;
            repo::insert_phase(conn, id, kind, 1, Some(&bracket), cfg.phase_seconds(1)).await?;
        }
    }
    sqlx::query(
        "UPDATE torneos SET estado = 'RUNNING', iniciado_en = ?, semilla = ?, config = ?
         WHERE id = ?",
    )
    .bind(now_iso())
    .bind(seed as i64)
    .bind(cfg.to_json())
    .bind(id)
    .execute(&mut *conn)
    .await?;
    Ok(Outcome::with(
        activity::TOURNAMENT_STARTED,
        json!({ "id": id, "name": st.t.name, "players": n }),
    ))
}

// ---------------------------------------------------------------------------
// Inscripciones
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterBody {
    pub customer_id: i64,
    pub deck: Option<String>,
    /// Cómo se paga la inscripción. Por defecto, efectivo.
    pub payment: Option<PaymentMethod>,
    /// Compatibilidad: `true` = crédito, `false` = cortesía. `payment` tiene prioridad.
    pub charge_fee: Option<bool>,
    pub fixed_table: Option<i64>,
}

/// Método de pago de una inscripción. El efectivo es el medio principal.
#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PaymentMethod {
    Cash,
    Credit,
    Free,
}

impl PaymentMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Cash => "CASH",
            Self::Credit => "CREDIT",
            Self::Free => "FREE",
        }
    }

    fn resolve(body: &RegisterBody) -> Self {
        match (body.payment, body.charge_fee) {
            (Some(p), _) => p,
            (None, Some(true)) => Self::Credit,
            (None, Some(false)) => Self::Free,
            (None, None) => Self::Cash,
        }
    }
}

fn check_table(t: Option<i64>) -> ApiResult<Option<i64>> {
    if let Some(v) = t
        && !(1..=999).contains(&v)
    {
        return Err(ApiError::validation(
            "La mesa fija debe estar entre 1 y 999",
        ));
    }
    Ok(t)
}

pub async fn register(
    conn: &mut SqliteConnection,
    id: i64,
    actor: &Actor,
    body: &RegisterBody,
    allow_negative: bool,
) -> ApiResult<(i64, Outcome)> {
    let st = repo::load_state(conn, id).await?;
    let deck = text::optional(body.deck.as_deref(), "El mazo", 4000)?;
    let fixed_table = check_table(body.fixed_table)?;
    // Estado del torneo (409) antes que el cliente.
    if matches!(st.t.status, Status::Finished | Status::Cancelled) {
        view::check_register(&st).map_err(blocked)?;
    }
    let customer_name = ledger::active_customer_name(conn, body.customer_id).await?;
    if st.regs.iter().any(|r| r.customer_id == body.customer_id) {
        return Err(ApiError::conflict(
            "El cliente ya está inscrito en este torneo",
        ));
    }
    view::check_register(&st).map_err(blocked)?;

    let joined = match st.t.status {
        Status::Running => st.round_phase().map(|p| p.rounds.len() as i64).unwrap_or(0) + 1,
        _ => 1,
    };
    let fee_c = st.t.config.entry_fee_c();
    let method = (fee_c > 0).then(|| PaymentMethod::resolve(body));
    let mut fee_op = None;
    if method == Some(PaymentMethod::Credit) {
        let created = ledger::create_operation(
            conn,
            &NewOperation {
                customer_id: body.customer_id,
                kind: "INSCRIPCION",
                note: None,
                client_request_id: None,
                tournament_id: Some(id),
                user_id: Some(actor.id),
                device: actor.device.as_deref(),
                lines: vec![NewLine::single(
                    format!("Inscripción: {}", st.t.name),
                    -fee_c,
                )],
                allow_negative,
            },
        )
        .await?;
        fee_op = Some(created.id);
    }
    let exempt = method == Some(PaymentMethod::Free);
    let paid_c = match method {
        Some(PaymentMethod::Cash | PaymentMethod::Credit) => fee_c,
        _ => 0,
    };
    let reg_id = sqlx::query(
        "INSERT INTO inscripciones (torneo_id, cliente_id, mazo, ronda_ingreso, mesa_fija,
                                    operacion_inscripcion_id, exento, metodo_pago, importe_c,
                                    creado_en)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(body.customer_id)
    .bind(&deck)
    .bind(joined)
    .bind(fixed_table)
    .bind(fee_op)
    .bind(exempt)
    .bind(method.map(PaymentMethod::as_str))
    .bind(paid_c)
    .bind(now_iso())
    .execute(&mut *conn)
    .await?
    .last_insert_rowid();
    // Fase 8: la inscripción en efectivo entra a la caja.
    if method == Some(PaymentMethod::Cash) && fee_c > 0 {
        crate::cash::record(
            conn,
            "INSCRIPCION",
            fee_c,
            &format!("Inscripción: {} ({customer_name})", st.t.name),
            crate::cash::CashRefs {
                registration_id: Some(reg_id),
                ..Default::default()
            },
            Some(actor.id),
        )
        .await?;
    }
    let mut outcome = Outcome::with(
        activity::PLAYER_REGISTERED,
        json!({
            "tournamentId": id, "tournamentName": st.t.name, "registrationId": reg_id,
            "customerId": body.customer_id, "customerName": customer_name,
            "fee": Credits(paid_c), "exempt": exempt,
            "payment": method.map(PaymentMethod::as_str),
            "joinedRound": joined,
        }),
    );
    if let Some(op) = fee_op {
        outcome.push(
            activity::OPERATION_CREATED,
            json!({
                "id": op, "type": "INSCRIPCION", "customerId": body.customer_id,
                "customerName": customer_name, "total": Credits(-fee_c), "tournamentId": id,
            }),
        );
    }
    Ok((reg_id, outcome))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRegistrationBody {
    #[serde(default, deserialize_with = "double_option")]
    pub deck: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub fixed_table: Option<Option<i64>>,
}

pub async fn update_registration(
    conn: &mut SqliteConnection,
    id: i64,
    reg_id: i64,
    body: &UpdateRegistrationBody,
) -> ApiResult<()> {
    let t = repo::load_tournament(conn, id).await?;
    repo::load_registration(conn, id, reg_id).await?;
    if t.status == Status::Cancelled {
        return Err(ApiError::conflict("El torneo fue cancelado"));
    }
    if let Some(deck) = &body.deck {
        let deck = text::optional(deck.as_deref(), "El mazo", 4000)?;
        sqlx::query("UPDATE inscripciones SET mazo = ? WHERE id = ?")
            .bind(deck)
            .bind(reg_id)
            .execute(&mut *conn)
            .await?;
    }
    if let Some(table) = body.fixed_table {
        let table = check_table(table)?;
        sqlx::query("UPDATE inscripciones SET mesa_fija = ? WHERE id = ?")
            .bind(table)
            .bind(reg_id)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

pub async fn unregister(
    conn: &mut SqliteConnection,
    id: i64,
    reg_id: i64,
    actor: &Actor,
) -> ApiResult<Outcome> {
    let t = repo::load_tournament(conn, id).await?;
    let reg = repo::load_registration(conn, id, reg_id).await?;
    if t.status != Status::Registration {
        return Err(ApiError::conflict(
            "Solo se puede quitar a un jugador antes de iniciar; usa Retirar",
        ));
    }
    let mut outcome = Outcome::with(
        activity::PLAYER_UNREGISTERED,
        json!({
            "tournamentId": id, "tournamentName": t.name, "registrationId": reg_id,
            "customerId": reg.customer_id, "customerName": reg.name,
            "payment": reg.payment_method, "paid": Credits(reg.paid_c),
        }),
    );
    if let Some(op) = reg.fee_operation_id
        && !reg.fee_refunded
    {
        let rev = ledger::reverse_operation(
            conn,
            op,
            &format!("Devolución de inscripción: {}", t.name),
            Some(actor.id),
            actor.device.as_deref(),
        )
        .await?;
        outcome.push(
            activity::OPERATION_REVERSED,
            json!({
                "id": rev.id, "reversesId": op, "type": "INSCRIPCION",
                "customerId": reg.customer_id, "customerName": reg.name,
                "total": Credits(rev.total_c), "tournamentId": id,
            }),
        );
    }
    // Fase 8: se devuelve el efectivo de una inscripción pagada en efectivo.
    if reg.payment_method.as_deref() == Some("CASH") && reg.paid_c > 0 {
        crate::cash::record(
            conn,
            "DEVOLUCION_INSCRIPCION",
            -reg.paid_c,
            &format!("Devolución de inscripción: {} ({})", t.name, reg.name),
            crate::cash::CashRefs {
                registration_id: Some(reg_id),
                ..Default::default()
            },
            Some(actor.id),
        )
        .await?;
    }
    sqlx::query("DELETE FROM penalizaciones WHERE inscripcion_id = ?")
        .bind(reg_id)
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM inscripciones WHERE id = ?")
        .bind(reg_id)
        .execute(&mut *conn)
        .await?;
    Ok(outcome)
}

pub async fn drop_player(
    conn: &mut SqliteConnection,
    id: i64,
    reg_id: i64,
    actor: &Actor,
) -> ApiResult<Outcome> {
    let st = repo::load_state(conn, id).await?;
    let reg = st
        .reg(reg_id)
        .ok_or_else(|| ApiError::not_found("No se encontró la inscripción"))?
        .clone();
    match st.t.status {
        Status::Running => {}
        Status::Registration => {
            return Err(ApiError::conflict(
                "El torneo no ha iniciado; para sacar al jugador usa Quitar",
            ));
        }
        _ => return Err(ApiError::conflict("El torneo no está en curso")),
    }
    if reg.dropped() {
        return Err(ApiError::conflict("El jugador ya está retirado"));
    }
    let after = drop_round(&st, reg_id);
    repo::set_dropped(conn, reg_id, Some(after)).await?;
    let mut dropped = dropped_set(&st);
    dropped.insert(reg_id);
    forfeit(conn, &st, reg_id, true, &dropped, actor).await?;
    Ok(Outcome::with(
        activity::PLAYER_DROPPED,
        json!({
            "tournamentId": id, "tournamentName": st.t.name, "registrationId": reg_id,
            "customerName": reg.display_name(), "afterRound": after,
        }),
    ))
}

pub async fn undrop_player(
    conn: &mut SqliteConnection,
    id: i64,
    reg_id: i64,
) -> ApiResult<Outcome> {
    let st = repo::load_state(conn, id).await?;
    let reg = st
        .reg(reg_id)
        .ok_or_else(|| ApiError::not_found("No se encontró la inscripción"))?;
    if st.t.status != Status::Running {
        return Err(ApiError::conflict("El torneo no está en curso"));
    }
    let Some(after) = reg.dropped_after_round else {
        return Err(ApiError::conflict("El jugador no está retirado"));
    };
    if let Some(phase) = st.round_phase()
        && phase.rounds.len() as i64 > after
    {
        return Err(ApiError::conflict(
            "Ya se emparejó una ronda después del retiro; no se puede deshacer",
        ));
    }
    repo::set_dropped(conn, reg_id, None).await?;
    Ok(Outcome::with(
        activity::PLAYER_DROPPED,
        json!({
            "tournamentId": id, "tournamentName": st.t.name, "registrationId": reg_id,
            "customerName": reg.display_name(), "undone": true,
        }),
    ))
}

// ---------------------------------------------------------------------------
// Rondas y resultados
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ResultBody {
    pub result: String,
    pub games: Option<GamesInput>,
}

fn parse_result_input(s: &str) -> ApiResult<MatchResult> {
    parse_result(s.trim()).ok_or_else(|| {
        ApiError::validation("El resultado debe ser PENDING, P1_WIN, P2_WIN, DRAW o DOUBLE_LOSS")
    })
}

pub async fn report_match(
    conn: &mut SqliteConnection,
    id: i64,
    match_id: i64,
    actor: &Actor,
    body: &ResultBody,
) -> ApiResult<Outcome> {
    let st = repo::load_state(conn, id).await?;
    let found = st.phases.iter().find_map(|p| {
        p.rounds.iter().find_map(|r| {
            r.matches
                .iter()
                .find(|m| m.id == match_id)
                .map(|m| (p, r, m))
        })
    });
    let (phase, round, m) =
        found.ok_or_else(|| ApiError::not_found("No se encontró la partida"))?;
    if st.t.status != Status::Running {
        return Err(ApiError::conflict("El torneo no está en curso"));
    }
    if phase.done {
        return Err(ApiError::conflict(
            "Esa fase ya terminó; sus resultados no se pueden cambiar",
        ));
    }
    let result = parse_result_input(&body.result)?;
    if result == MatchResult::Bye {
        return Err(ApiError::validation("No se puede asignar un BYE a mano"));
    }
    if m.result == MatchResult::Bye {
        return Err(ApiError::conflict("No se puede cambiar una partida BYE"));
    }
    if result == MatchResult::Draw && !st.t.config.allow_draws {
        return Err(ApiError::validation("Este torneo no permite empates"));
    }
    let games = validate_games(result, body.games, st.t.config.best_of)?;
    let mut outcome = Outcome::default();
    if m.result == result && m.games == games {
        return Ok(outcome);
    }
    repo::set_match_result(conn, match_id, result, games, Some(actor.id)).await?;
    if phase.kind == PhaseKind::Swiss && round.number < phase.last_round_number() {
        outcome.warning = Some(LATER_ROUNDS_WARNING);
    }
    if m.result.is_final() {
        outcome.push(
            activity::RESULT_CORRECTED,
            json!({
                "tournamentId": id, "tournamentName": st.t.name, "matchId": match_id,
                "round": round.number, "table": m.table,
                "from": repo::result_to_str(m.result), "to": repo::result_to_str(result),
            }),
        );
    }
    Ok(outcome)
}

pub async fn next_round(conn: &mut SqliteConnection, id: i64, actor: &Actor) -> ApiResult<Outcome> {
    let st = repo::load_state(conn, id).await?;
    view::check_next_round(&st).map_err(blocked)?;
    let phase = st
        .round_phase()
        .ok_or_else(|| ApiError::conflict("Este torneo no tiene rondas suizas"))?;
    let cfg = &st.t.config;
    let out = swiss::pair_next_round(
        &st.players(),
        &phase.engine_rounds(),
        &SwissConfig {
            scoring: cfg.scoring,
            tiebreak: cfg.tiebreak.clone(),
            seed: st.t.engine_seed(),
        },
    )
    .map_err(engine_err)?;
    repo::insert_round(
        conn,
        phase.id,
        &out.round,
        &out.warnings,
        cfg.round_seconds(),
        Some(actor.id),
    )
    .await?;
    Ok(Outcome::with(
        activity::ROUND_PAIRED,
        json!({
            "tournamentId": id, "tournamentName": st.t.name, "round": out.round.number,
            "warnings": out.warnings.len(),
        }),
    ))
}

pub async fn undo_round(conn: &mut SqliteConnection, id: i64, force: bool) -> ApiResult<Outcome> {
    let st = repo::load_state(conn, id).await?;
    view::check_undo_round(&st).map_err(blocked)?;
    let phase = st
        .round_phase()
        .ok_or_else(|| ApiError::conflict("Este torneo no tiene rondas suizas"))?;
    let last = phase
        .rounds
        .last()
        .ok_or_else(|| ApiError::conflict("No hay rondas"))?;
    let with_results = last
        .matches
        .iter()
        .filter(|m| m.result.is_final() && m.result != MatchResult::Bye)
        .count();
    if with_results > 0 && !force {
        return Err(ApiError::conflict(format!(
            "La ronda {} ya tiene {}; confirma para deshacerla de todos modos",
            last.number,
            if with_results == 1 {
                "1 resultado".to_string()
            } else {
                format!("{with_results} resultados")
            }
        )));
    }
    let n = i64::from(last.number);
    sqlx::query("DELETE FROM partidas WHERE ronda_id = ?")
        .bind(last.id)
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM rondas WHERE id = ?")
        .bind(last.id)
        .execute(&mut *conn)
        .await?;
    // Inscritos tarde para después de esta ronda: ahora entran en ella.
    sqlx::query(
        "UPDATE inscripciones SET ronda_ingreso = ? WHERE torneo_id = ? AND ronda_ingreso > ?",
    )
    .bind(n)
    .bind(id)
    .bind(n)
    .execute(&mut *conn)
    .await?;
    // Retirados durante esta ronda: quedan retirados tras la anterior.
    sqlx::query(
        "UPDATE inscripciones SET retirado_tras_ronda = ?
         WHERE torneo_id = ? AND retirado_tras_ronda >= ?",
    )
    .bind(n - 1)
    .bind(id)
    .bind(n)
    .execute(&mut *conn)
    .await?;
    Ok(Outcome::with(
        activity::ROUND_UNDONE,
        json!({
            "tournamentId": id, "tournamentName": st.t.name, "round": n,
            "resultsDiscarded": with_results,
        }),
    ))
}

#[derive(Deserialize)]
pub struct TimerBody {
    pub action: String,
    pub seconds: Option<i64>,
}

/// Nuevo estado `(duración, inicio, acumulado)` de un temporizador tras una
/// acción. `default_secs` es la duración configurada (para START y RESET).
fn apply_timer(
    body: &TimerBody,
    duration: Option<i64>,
    start: Option<&str>,
    accumulated: i64,
    default_secs: Option<i64>,
) -> ApiResult<(Option<i64>, Option<String>, i64)> {
    let now = chrono::Utc::now();
    let now_s = view::iso_millis(now);
    let running_since = start.and_then(parse_iso);
    let no_timer = || ApiError::conflict("No hay tiempo configurado");
    Ok(match body.action.trim() {
        "START" => {
            let d = duration
                .or(body.seconds.filter(|s| *s >= 60))
                .or(default_secs)
                .ok_or_else(no_timer)?;
            (Some(d), Some(now_s), 0)
        }
        "PAUSE" => {
            let since = running_since
                .ok_or_else(|| ApiError::conflict("El temporizador no está corriendo"))?;
            let elapsed = (now - since).num_seconds().max(0);
            (duration, None, accumulated + elapsed)
        }
        "RESUME" => {
            if running_since.is_some() {
                return Err(ApiError::conflict("El temporizador ya está corriendo"));
            }
            let d = duration.ok_or_else(no_timer)?;
            (Some(d), Some(now_s), accumulated)
        }
        "ADD" => {
            let secs = body
                .seconds
                .ok_or_else(|| ApiError::validation("Indica los segundos a sumar (seconds)"))?;
            if secs.abs() > 24 * 3600 {
                return Err(ApiError::validation("Demasiados segundos"));
            }
            let d = duration.ok_or_else(no_timer)?;
            (
                (Some((d + secs).max(60))),
                start.map(str::to_string),
                accumulated,
            )
        }
        "RESET" => (default_secs.or(duration), None, 0),
        _ => {
            return Err(ApiError::validation(
                "La acción debe ser START, PAUSE, RESUME, ADD o RESET",
            ));
        }
    })
}

/// Aplica una acción al temporizador de una ronda. Devuelve el id de la ronda.
pub async fn timer(
    conn: &mut SqliteConnection,
    id: i64,
    round_id: i64,
    body: &TimerBody,
) -> ApiResult<i64> {
    let st = repo::load_state(conn, id).await?;
    let round = st
        .phases
        .iter()
        .flat_map(|p| &p.rounds)
        .find(|r| r.id == round_id)
        .ok_or_else(|| ApiError::not_found("No se encontró la ronda"))?;
    if st.t.status != Status::Running {
        return Err(ApiError::conflict("El torneo no está en curso"));
    }
    let (duration, start, acc) = apply_timer(
        body,
        round.timer_duration,
        round.timer_start.as_deref(),
        round.timer_accumulated,
        st.t.config.round_seconds(),
    )
    .map_err(|e| no_time_message(e, "La ronda no tiene tiempo configurado"))?;
    sqlx::query(
        "UPDATE rondas SET temporizador_duracion = ?, temporizador_inicio = ?,
                temporizador_acumulado = ? WHERE id = ?",
    )
    .bind(duration)
    .bind(start)
    .bind(acc)
    .bind(round_id)
    .execute(&mut *conn)
    .await?;
    Ok(round_id)
}

/// Cambia el mensaje genérico de "sin tiempo" por uno específico.
fn no_time_message(e: ApiError, message: &str) -> ApiError {
    if e.message == "No hay tiempo configurado" {
        ApiError::conflict(message)
    } else {
        e
    }
}

/// Fase 6: acción sobre el temporizador de una fase de eliminación en curso.
pub async fn phase_timer(
    conn: &mut SqliteConnection,
    id: i64,
    phase_id: i64,
    body: &TimerBody,
) -> ApiResult<()> {
    let st = repo::load_state(conn, id).await?;
    let phase = st
        .phases
        .iter()
        .find(|p| p.id == phase_id)
        .ok_or_else(|| ApiError::not_found("No se encontró la fase"))?;
    if st.t.status != Status::Running {
        return Err(ApiError::conflict("El torneo no está en curso"));
    }
    if phase.kind.has_rounds() {
        return Err(ApiError::conflict(
            "Las fases de suizo y todos contra todos usan el temporizador de cada ronda",
        ));
    }
    if phase.done {
        return Err(ApiError::conflict("Esa fase ya terminó"));
    }
    let (duration, start, acc) = apply_timer(
        body,
        phase.timer_duration,
        phase.timer_start.as_deref(),
        phase.timer_accumulated,
        st.t.config.phase_seconds(phase.order),
    )
    .map_err(|e| no_time_message(e, "La fase no tiene tiempo configurado"))?;
    sqlx::query(
        "UPDATE fases SET temporizador_duracion = ?, temporizador_inicio = ?,
                temporizador_acumulado = ? WHERE id = ?",
    )
    .bind(duration)
    .bind(start)
    .bind(acc)
    .bind(phase_id)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Eliminación y top cut
// ---------------------------------------------------------------------------

pub async fn report_bracket(
    conn: &mut SqliteConnection,
    id: i64,
    bracket_match_id: u32,
    body: &ResultBody,
) -> ApiResult<Outcome> {
    let st = repo::load_state(conn, id).await?;
    if st.t.status != Status::Running {
        return Err(ApiError::conflict("El torneo no está en curso"));
    }
    let phase = st
        .elim_phase()
        .filter(|p| !p.done)
        .ok_or_else(|| ApiError::conflict("No hay un bracket activo"))?;
    let Some(bracket) = &phase.bracket else {
        return Err(ApiError::conflict("No hay un bracket activo"));
    };
    let result = parse_result_input(&body.result)?;
    if !matches!(result, MatchResult::P1Win | MatchResult::P2Win) {
        return Err(ApiError::validation(
            "En eliminación el resultado debe ser P1_WIN o P2_WIN",
        ));
    }
    let best_of = if phase.order >= 2 {
        st.t.config.top_best_of
    } else {
        st.t.config.best_of
    };
    let games = validate_games(result, body.games, best_of)?;
    let previous = bracket
        .matches
        .iter()
        .find(|m| m.id == bracket_match_id)
        .ok_or_else(|| ApiError::not_found("No se encontró la partida del bracket"))?
        .result;
    let mut b = bracket.clone();
    elimination::report(&mut b, bracket_match_id, result, games).map_err(engine_err)?;
    auto_resolve_dropped(&mut b, &dropped_set(&st))?;
    repo::save_bracket(conn, phase.id, &b).await?;
    let mut outcome = Outcome::default();
    if matches!(previous, MatchResult::P1Win | MatchResult::P2Win) && previous != result {
        outcome.push(
            activity::RESULT_CORRECTED,
            json!({
                "tournamentId": id, "tournamentName": st.t.name,
                "bracketMatchId": bracket_match_id,
                "from": repo::result_to_str(previous), "to": repo::result_to_str(result),
            }),
        );
    }
    Ok(outcome)
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewSeed {
    pub seed: u32,
    pub registration_id: i64,
    pub display_name: String,
    pub rank: u32,
}

#[derive(Debug, serde::Serialize)]
pub struct TopCutPreview {
    pub cut: usize,
    pub seeds: Vec<PreviewSeed>,
    pub warning: Option<crate::engine::EngineWarning>,
}

pub fn top_cut_preview(st: &TournamentState) -> ApiResult<TopCutPreview> {
    if st.t.format != Format::SwissTop {
        return Err(ApiError::conflict("Este formato no tiene top cut"));
    }
    let phase = st
        .round_phase()
        .ok_or_else(|| ApiError::conflict("El torneo aún no ha iniciado"))?;
    let standings = standings_of(st, phase)?;
    let cut = view::effective_cut(st);
    let (seeded, warning) =
        seeds_from_standings(&standings, &st.players(), cut).map_err(engine_err)?;
    let rank: HashMap<PlayerId, u32> = standings
        .rows
        .iter()
        .map(|r| (r.player_id, r.rank))
        .collect();
    Ok(TopCutPreview {
        cut,
        seeds: seeded
            .iter()
            .map(|p| PreviewSeed {
                seed: p.seed.unwrap_or(0),
                registration_id: p.id,
                display_name: p.name.clone(),
                rank: rank.get(&p.id).copied().unwrap_or(0),
            })
            .collect(),
        warning,
    })
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TopCutBody {
    pub seed_order: Option<Vec<i64>>,
}

pub async fn start_top_cut(
    conn: &mut SqliteConnection,
    id: i64,
    body: &TopCutBody,
) -> ApiResult<Outcome> {
    let st = repo::load_state(conn, id).await?;
    view::check_top_cut(&st).map_err(blocked)?;
    let phase = st
        .round_phase()
        .ok_or_else(|| ApiError::conflict("El torneo no tiene suizo"))?;
    let cut = view::effective_cut(&st);
    let seeded = match &body.seed_order {
        Some(order) => seeded_players(&st, order, cut, true)?,
        None => {
            let standings = standings_of(&st, phase)?;
            seeds_from_standings(&standings, &st.players(), cut)
                .map_err(engine_err)?
                .0
        }
    };
    let mut cfg = st.t.config.clone();
    let bracket = elimination::single_elimination(
        &seeded,
        &EliminationOptions {
            third_place_match: cfg.third_place_match,
            grand_final_reset: false,
            seed: st.t.engine_seed(),
            seeding: SeedingMode::Given,
        },
    )
    .map_err(engine_err)?;
    sqlx::query("UPDATE fases SET estado = 'DONE' WHERE id = ?")
        .bind(phase.id)
        .execute(&mut *conn)
        .await?;
    repo::insert_phase(
        conn,
        id,
        PhaseKind::SingleElim,
        2,
        Some(&bracket),
        cfg.phase_seconds(2),
    )
    .await?;
    cfg.top_cut = Some(cut as u32);
    repo::save_config(conn, id, &cfg).await?;
    Ok(Outcome::with(
        activity::TOP_CUT_STARTED,
        json!({
            "tournamentId": id, "tournamentName": st.t.name, "cut": cut,
            "manualSeeding": body.seed_order.is_some(),
        }),
    ))
}

// ---------------------------------------------------------------------------
// Cierre: posiciones, premios, reabrir y cancelar
// ---------------------------------------------------------------------------

/// Completa las posiciones de un bracket: quienes siguen vivos (sin posición)
/// toman la primera posición libre (compartida). Con posiciones 1, 2 y 5-5-5-5
/// definidas, los demás quedan en 3.
fn fill_placements(placements: Vec<(PlayerId, Option<u32>)>) -> Vec<(PlayerId, u32)> {
    let mut counts: BTreeMap<u32, u32> = BTreeMap::new();
    for (_, r) in &placements {
        if let Some(r) = r {
            *counts.entry(*r).or_default() += 1;
        }
    }
    let covered = |p: u32| counts.iter().any(|(&r, &c)| p >= r && p < r + c);
    let mut free = 1;
    while covered(free) {
        free += 1;
    }
    placements
        .into_iter()
        .map(|(id, r)| (id, r.unwrap_or(free)))
        .collect()
}

/// Posición final de cada inscripción según el formato.
pub fn final_positions(st: &TournamentState) -> ApiResult<HashMap<PlayerId, u32>> {
    let swiss_ranks: Option<HashMap<PlayerId, u32>> = match st.round_phase() {
        Some(phase) => Some(
            standings_of(st, phase)?
                .rows
                .iter()
                .map(|r| (r.player_id, r.rank))
                .collect(),
        ),
        None => None,
    };
    let bracket = st.elim_phase().and_then(|p| p.bracket.as_ref());
    let mut out: HashMap<PlayerId, u32> = HashMap::new();
    match (swiss_ranks, bracket) {
        (Some(ranks), Some(b)) => {
            // SWISS_TOP con corte jugado.
            let cut = b.seeds.len() as u32;
            for (id, r) in fill_placements(elimination::placements(b)) {
                out.insert(id, r);
            }
            for (id, r) in ranks {
                out.entry(id).or_insert(r.max(cut + 1));
            }
        }
        (Some(ranks), None) => out = ranks,
        (None, Some(b)) => {
            out = fill_placements(elimination::placements(b))
                .into_iter()
                .collect();
        }
        (None, None) => {}
    }
    Ok(out)
}

#[derive(Deserialize, Default)]
pub struct FinishBody {
    pub force: Option<bool>,
}

pub async fn finish(
    conn: &mut SqliteConnection,
    id: i64,
    actor: &Actor,
    body: &FinishBody,
) -> ApiResult<Outcome> {
    let st = repo::load_state(conn, id).await?;
    if st.t.status != Status::Running {
        return Err(ApiError::conflict("El torneo no está en curso"));
    }
    let force = body.force.unwrap_or(false);
    let early = match view::check_finish(&st) {
        Ok(()) => false,
        Err(reason) if !force => return Err(blocked(reason)),
        Err(_) => true,
    };
    let positions = final_positions(&st)?;
    let mut outcome = Outcome::with(
        activity::TOURNAMENT_FINISHED,
        json!({ "id": id, "name": st.t.name, "endedEarly": early }),
    );
    let mut prizes_total = 0i64;
    for reg in &st.regs {
        let pos = positions.get(&reg.id).copied();
        let mut prize_op = None;
        if let Some(p) = pos
            && let Some(amount) = st.t.config.prize_for(p)
        {
            let created = ledger::create_operation(
                conn,
                &NewOperation {
                    customer_id: reg.customer_id,
                    kind: "PREMIO",
                    note: None,
                    client_request_id: None,
                    tournament_id: Some(id),
                    user_id: Some(actor.id),
                    device: actor.device.as_deref(),
                    lines: vec![NewLine::single(
                        format!("Premio {p}.º lugar: {}", st.t.name),
                        amount,
                    )],
                    allow_negative: true,
                },
            )
            .await?;
            prize_op = Some(created.id);
            prizes_total += amount;
            outcome.push(
                activity::OPERATION_CREATED,
                json!({
                    "id": created.id, "type": "PREMIO", "customerId": reg.customer_id,
                    "customerName": reg.name, "total": Credits(amount), "tournamentId": id,
                }),
            );
        }
        sqlx::query(
            "UPDATE inscripciones SET posicion_final = ?, operacion_premio_id = ? WHERE id = ?",
        )
        .bind(pos.map(i64::from))
        .bind(prize_op)
        .bind(reg.id)
        .execute(&mut *conn)
        .await?;
    }
    sqlx::query("UPDATE fases SET estado = 'DONE' WHERE torneo_id = ?")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    crate::tournaments::reports::supersede_tournament(conn, id).await?;
    sqlx::query(
        "UPDATE torneos SET estado = 'FINISHED', finalizado_en = ?, terminado_antes = ?
         WHERE id = ?",
    )
    .bind(now_iso())
    .bind(early)
    .bind(id)
    .execute(&mut *conn)
    .await?;
    // Fase 5: puntos del ranking, en la misma transacción.
    let ranking = crate::ranking::assign_tournament(conn, id, Some(actor.id)).await?;
    if let Some((_, detail)) = outcome.activity.first_mut() {
        detail["prizesTotal"] = json!(format_credits(prizes_total));
        detail["rankingEntries"] = json!(ranking.entries);
    }
    Ok(outcome)
}

/// Revierte los premios no revertidos del torneo.
async fn reverse_prizes(
    conn: &mut SqliteConnection,
    st: &TournamentState,
    reason: &str,
    actor: &Actor,
    outcome: &mut Outcome,
) -> ApiResult<()> {
    for reg in &st.regs {
        if let Some(op) = reg.prize_operation_id
            && reg.prize_c.is_some()
        {
            let rev = ledger::reverse_operation(
                conn,
                op,
                reason,
                Some(actor.id),
                actor.device.as_deref(),
            )
            .await?;
            outcome.push(
                activity::OPERATION_REVERSED,
                json!({
                    "id": rev.id, "reversesId": op, "type": "PREMIO",
                    "customerId": reg.customer_id, "customerName": reg.name,
                    "total": Credits(rev.total_c), "tournamentId": st.t.id,
                }),
            );
        }
    }
    Ok(())
}

pub async fn reopen(conn: &mut SqliteConnection, id: i64, actor: &Actor) -> ApiResult<Outcome> {
    let st = repo::load_state(conn, id).await?;
    if st.t.status != Status::Finished {
        return Err(ApiError::conflict(
            "Solo se puede reabrir un torneo finalizado",
        ));
    }
    let mut outcome = Outcome::with(
        activity::TOURNAMENT_REOPENED,
        json!({ "id": id, "name": st.t.name }),
    );
    reverse_prizes(
        conn,
        &st,
        &format!("Torneo reabierto: {}", st.t.name),
        actor,
        &mut outcome,
    )
    .await?;
    crate::ranking::delete_tournament_points(conn, id).await?;
    sqlx::query(
        "UPDATE inscripciones SET posicion_final = NULL, operacion_premio_id = NULL
         WHERE torneo_id = ?",
    )
    .bind(id)
    .execute(&mut *conn)
    .await?;
    if let Some(last) = st.phases.last() {
        sqlx::query("UPDATE fases SET estado = 'RUNNING' WHERE id = ?")
            .bind(last.id)
            .execute(&mut *conn)
            .await?;
    }
    sqlx::query(
        "UPDATE torneos SET estado = 'RUNNING', finalizado_en = NULL, terminado_antes = 0
         WHERE id = ?",
    )
    .bind(id)
    .execute(&mut *conn)
    .await?;
    Ok(outcome)
}

#[derive(Deserialize)]
pub struct CancelBody {
    pub reason: String,
}

pub async fn cancel(
    conn: &mut SqliteConnection,
    id: i64,
    actor: &Actor,
    body: &CancelBody,
) -> ApiResult<Outcome> {
    let reason = text::required(&body.reason, "El motivo", 3, 200)?;
    let st = repo::load_state(conn, id).await?;
    if st.t.status == Status::Cancelled {
        return Err(ApiError::conflict("El torneo ya fue cancelado"));
    }
    let mut outcome = Outcome::with(
        activity::TOURNAMENT_CANCELLED,
        json!({ "id": id, "name": st.t.name, "reason": reason }),
    );
    let note = format!("Torneo cancelado: {}", st.t.name);
    for reg in &st.regs {
        if let Some(op) = reg.fee_operation_id
            && !reg.fee_refunded
        {
            let rev =
                ledger::reverse_operation(conn, op, &note, Some(actor.id), actor.device.as_deref())
                    .await?;
            outcome.push(
                activity::OPERATION_REVERSED,
                json!({
                    "id": rev.id, "reversesId": op, "type": "INSCRIPCION",
                    "customerId": reg.customer_id, "customerName": reg.name,
                    "total": Credits(rev.total_c), "tournamentId": id,
                }),
            );
        }
        // Fase 8: el efectivo de las inscripciones pagadas en efectivo sale de la caja.
        if reg.payment_method.as_deref() == Some("CASH") && reg.paid_c > 0 {
            crate::cash::record(
                conn,
                "DEVOLUCION_INSCRIPCION",
                -reg.paid_c,
                &format!("Devolución de inscripción: {} ({})", st.t.name, reg.name),
                crate::cash::CashRefs {
                    registration_id: Some(reg.id),
                    ..Default::default()
                },
                Some(actor.id),
            )
            .await?;
        }
    }
    reverse_prizes(conn, &st, &note, actor, &mut outcome).await?;
    crate::ranking::delete_tournament_points(conn, id).await?;
    sqlx::query("UPDATE fases SET estado = 'DONE' WHERE torneo_id = ?")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    crate::tournaments::reports::supersede_tournament(conn, id).await?;
    sqlx::query(
        "UPDATE torneos SET estado = 'CANCELLED', cancelado_en = ?, motivo_cancelacion = ?
         WHERE id = ?",
    )
    .bind(now_iso())
    .bind(&reason)
    .bind(id)
    .execute(&mut *conn)
    .await?;
    Ok(outcome)
}

// ---------------------------------------------------------------------------
// Penalizaciones
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PenaltyBody {
    pub registration_id: i64,
    #[serde(rename = "type")]
    pub kind: String,
    pub note: String,
}

pub async fn add_penalty(
    conn: &mut SqliteConnection,
    id: i64,
    actor: &Actor,
    body: &PenaltyBody,
) -> ApiResult<Outcome> {
    let st = repo::load_state(conn, id).await?;
    let reg = st
        .reg(body.registration_id)
        .ok_or_else(|| ApiError::not_found("No se encontró la inscripción"))?
        .clone();
    let kind = match body.kind.trim() {
        k @ ("WARNING" | "GAME_LOSS" | "MATCH_LOSS" | "DISQUALIFICATION") => k,
        _ => {
            return Err(ApiError::validation(
                "El tipo debe ser WARNING, GAME_LOSS, MATCH_LOSS o DISQUALIFICATION",
            ));
        }
    };
    let note = text::required(&body.note, "La nota", 3, 300)?;
    if st.t.status != Status::Running {
        return Err(ApiError::conflict(
            "Solo se registran penalizaciones en un torneo en curso",
        ));
    }
    let round = st
        .round_phase()
        .filter(|p| !p.done)
        .and_then(|p| p.open_round())
        .map(|r| i64::from(r.number));
    sqlx::query(
        "INSERT INTO penalizaciones (torneo_id, inscripcion_id, ronda, tipo, nota, usuario_id,
                                     creado_en)
         VALUES (?, ?, ?, ?, ?, (SELECT id FROM usuarios WHERE id = ?), ?)",
    )
    .bind(id)
    .bind(reg.id)
    .bind(round)
    .bind(kind)
    .bind(&note)
    .bind(actor.id)
    .bind(now_iso())
    .execute(&mut *conn)
    .await?;
    let mut dropped = dropped_set(&st);
    match kind {
        "MATCH_LOSS" => forfeit(conn, &st, reg.id, false, &dropped, actor).await?,
        "DISQUALIFICATION" => {
            if !reg.dropped() {
                repo::set_dropped(conn, reg.id, Some(drop_round(&st, reg.id))).await?;
            }
            dropped.insert(reg.id);
            forfeit(conn, &st, reg.id, true, &dropped, actor).await?;
        }
        _ => {}
    }
    Ok(Outcome::with(
        activity::PENALTY_ADDED,
        json!({
            "tournamentId": id, "tournamentName": st.t.name, "registrationId": reg.id,
            "customerName": reg.display_name(), "type": kind, "round": round,
        }),
    ))
}
