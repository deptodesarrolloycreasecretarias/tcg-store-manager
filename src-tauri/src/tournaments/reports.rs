//! Fase 6: reportes de resultados hechos por los propios jugadores
//! (`reportes_jugador`). Contrato en `docs/API_FASE6.md`, sección 6.
//!
//! - Un reporte por jugador y partida queda PENDING; si llega otro del mismo
//!   jugador, el anterior pasa a SUPERSEDED.
//! - Cuando los dos jugadores reportan lo mismo, se aplica con la misma función
//!   de servicio que usa el staff (`service::report_match` / `report_bracket`).
//! - Cuando el staff captura un resultado (o se rehace el bracket), los
//!   reportes PENDING de esa partida pasan a SUPERSEDED (ganchos en `repo`).

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, SqliteConnection};

use crate::{
    activity,
    engine::{GameScore, MatchResult, elimination},
    error::{ApiError, ApiResult},
    tournaments::{
        Actor, Outcome,
        repo::{self, Status, TournamentState},
        service::{self, GamesInput, ResultBody},
    },
    util::now_iso,
};

pub const KIND_ROUND: &str = "ROUND";
pub const KIND_BRACKET: &str = "BRACKET";

/// Máximo de reportes por minuto desde una misma IP.
pub const MAX_REPORTS_PER_MINUTE: usize = 20;

// ---------------------------------------------------------------------------
// Lectura
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, FromRow)]
struct ReportRow {
    id: i64,
    partida_id: Option<i64>,
    bracket_match_id: Option<i64>,
    inscripcion_id: i64,
    resultado: String,
    juegos: Option<String>,
    estado: String,
    ip: Option<String>,
    creado_en: String,
}

impl ReportRow {
    fn kind(&self) -> &'static str {
        if self.partida_id.is_some() {
            KIND_ROUND
        } else {
            KIND_BRACKET
        }
    }

    /// Clave de la partida: ("ROUND", "123") o ("BRACKET", "7").
    fn match_key(&self) -> (&'static str, String) {
        match self.partida_id {
            Some(p) => (KIND_ROUND, p.to_string()),
            None => (
                KIND_BRACKET,
                self.bracket_match_id.unwrap_or_default().to_string(),
            ),
        }
    }

    fn games(&self) -> Option<GameScore> {
        self.juegos
            .as_deref()
            .and_then(|j| serde_json::from_str(j).ok())
    }

    /// ¿Mismo resultado y marcador que `other`?
    fn same_as(&self, other: &ReportRow) -> bool {
        self.resultado == other.resultado && self.games() == other.games()
    }
}

const REPORT_SELECT: &str = "SELECT id, partida_id, bracket_match_id, inscripcion_id,
        resultado, juegos, estado, ip, creado_en FROM reportes_jugador";

async fn pending_rows(
    conn: &mut SqliteConnection,
    tournament_id: i64,
) -> ApiResult<Vec<ReportRow>> {
    let sql = format!("{REPORT_SELECT} WHERE torneo_id = ? AND estado = 'PENDING' ORDER BY id");
    Ok(sqlx::query_as(&sql)
        .bind(tournament_id)
        .fetch_all(&mut *conn)
        .await?)
}

/// Reporte tal como lo ve el staff en `TournamentDetail.pendingReports`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerReport {
    pub id: i64,
    pub match_kind: &'static str,
    pub match_id: String,
    pub table: Option<i64>,
    pub round: Option<u32>,
    pub registration_id: i64,
    pub display_name: String,
    pub result: String,
    pub games: Option<GameScore>,
    /// El rival reportó algo distinto.
    pub conflict: bool,
    /// El rival reportó exactamente lo mismo (listo para aceptar).
    pub agreed: bool,
    pub created_at: String,
    pub ip: Option<String>,
}

/// ¿Hay otro reporte pendiente de la misma partida, de otro jugador, distinto?
fn has_conflict(r: &ReportRow, all: &[ReportRow]) -> bool {
    rival_reports(r, all).any(|o| !o.same_as(r))
}

/// ¿El rival tiene un reporte pendiente idéntico?
fn has_agreement(r: &ReportRow, all: &[ReportRow]) -> bool {
    rival_reports(r, all).any(|o| o.same_as(r))
}

fn rival_reports<'a>(
    r: &'a ReportRow,
    all: &'a [ReportRow],
) -> impl Iterator<Item = &'a ReportRow> {
    let key = r.match_key();
    all.iter().filter(move |o| {
        o.id != r.id && o.inscripcion_id != r.inscripcion_id && o.match_key() == key
    })
}

pub async fn pending_for_staff(
    conn: &mut SqliteConnection,
    st: &TournamentState,
) -> ApiResult<Vec<PlayerReport>> {
    let rows = pending_rows(conn, st.t.id).await?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    // Mesa y ronda de cada partida del suizo/RR.
    let mut where_is: HashMap<i64, (i64, u32)> = HashMap::new();
    for phase in &st.phases {
        for round in &phase.rounds {
            for m in &round.matches {
                where_is.insert(m.id, (m.table, round.number));
            }
        }
    }
    let names = st.names();
    Ok(rows
        .iter()
        .map(|r| {
            let (_, match_id) = r.match_key();
            let loc = r.partida_id.and_then(|p| where_is.get(&p).copied());
            PlayerReport {
                id: r.id,
                match_kind: r.kind(),
                match_id,
                table: loc.map(|l| l.0),
                round: loc.map(|l| l.1),
                registration_id: r.inscripcion_id,
                display_name: names.get(&r.inscripcion_id).cloned().unwrap_or_default(),
                result: r.resultado.clone(),
                games: r.games(),
                conflict: has_conflict(r, &rows),
                agreed: has_agreement(r, &rows),
                created_at: r.creado_en.clone(),
                ip: r.ip.clone(),
            }
        })
        .collect())
}

/// Reporte pendiente en la API pública (sin IP ni marcador).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicPendingReport {
    pub match_kind: &'static str,
    pub match_id: String,
    pub registration_id: i64,
    pub result: String,
}

pub async fn pending_public(
    conn: &mut SqliteConnection,
    tournament_id: i64,
) -> ApiResult<Vec<PublicPendingReport>> {
    Ok(pending_rows(conn, tournament_id)
        .await?
        .into_iter()
        .map(|r| {
            let (kind, match_id) = r.match_key();
            PublicPendingReport {
                match_kind: kind,
                match_id,
                registration_id: r.inscripcion_id,
                result: r.resultado,
            }
        })
        .collect())
}

// ---------------------------------------------------------------------------
// Reemplazo (SUPERSEDED)
// ---------------------------------------------------------------------------

/// Los reportes pendientes de una partida del suizo/RR pasan a SUPERSEDED.
pub async fn supersede_match(conn: &mut SqliteConnection, match_id: i64) -> ApiResult<()> {
    sqlx::query(
        "UPDATE reportes_jugador SET estado = 'SUPERSEDED', resuelto_en = ?
         WHERE partida_id = ? AND estado = 'PENDING'",
    )
    .bind(now_iso())
    .bind(match_id)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Tras guardar un bracket: los reportes pendientes de partidas que ya no son
/// jugables (o en las que el jugador ya no está) pasan a SUPERSEDED.
pub async fn supersede_stale_bracket(
    conn: &mut SqliteConnection,
    phase_id: i64,
    bracket: &elimination::Bracket,
) -> ApiResult<()> {
    let rows: Vec<(i64, i64, i64)> = sqlx::query_as(
        "SELECT id, bracket_match_id, inscripcion_id FROM reportes_jugador
         WHERE fase_id = ? AND estado = 'PENDING' AND bracket_match_id IS NOT NULL",
    )
    .bind(phase_id)
    .fetch_all(&mut *conn)
    .await?;
    if rows.is_empty() {
        return Ok(());
    }
    let playable = elimination::playable(bracket);
    let now = now_iso();
    for (id, match_id, reg_id) in rows {
        let still_valid = playable
            .iter()
            .any(|m| i64::from(m.id) == match_id && (m.p1 == Some(reg_id) || m.p2 == Some(reg_id)));
        if !still_valid {
            sqlx::query(
                "UPDATE reportes_jugador SET estado = 'SUPERSEDED', resuelto_en = ? WHERE id = ?",
            )
            .bind(&now)
            .bind(id)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

/// Todos los reportes pendientes del torneo pasan a SUPERSEDED (al cerrarlo o
/// cancelarlo).
pub async fn supersede_tournament(conn: &mut SqliteConnection, id: i64) -> ApiResult<()> {
    sqlx::query(
        "UPDATE reportes_jugador SET estado = 'SUPERSEDED', resuelto_en = ?
         WHERE torneo_id = ? AND estado = 'PENDING'",
    )
    .bind(now_iso())
    .bind(id)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn set_state(conn: &mut SqliteConnection, ids: &[i64], state: &str) -> ApiResult<()> {
    let now = now_iso();
    for id in ids {
        sqlx::query("UPDATE reportes_jugador SET estado = ?, resuelto_en = ? WHERE id = ?")
            .bind(state)
            .bind(&now)
            .bind(id)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Reporte de un jugador
// ---------------------------------------------------------------------------

/// `matchId` llega como texto, pero se acepta también un número.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum MatchIdInput {
    Text(String),
    Number(i64),
}

impl MatchIdInput {
    fn as_i64(&self) -> Option<i64> {
        match self {
            Self::Text(s) => s.trim().parse().ok(),
            Self::Number(n) => Some(*n),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportBody {
    pub match_kind: String,
    pub match_id: MatchIdInput,
    pub registration_id: i64,
    pub result: String,
    pub games: Option<GamesInput>,
}

#[derive(Debug, Serialize)]
pub struct SubmitResponse {
    pub status: &'static str,
    pub message: &'static str,
}

/// Partida localizada para un reporte.
enum Target {
    Round { match_id: i64 },
    Bracket { phase_id: i64, match_id: u32 },
}

fn parse_report_result(s: &str) -> ApiResult<&'static str> {
    match s.trim() {
        "P1_WIN" => Ok("P1_WIN"),
        "P2_WIN" => Ok("P2_WIN"),
        "DRAW" => Ok("DRAW"),
        _ => Err(ApiError::validation(
            "El resultado debe ser P1_WIN, P2_WIN o DRAW",
        )),
    }
}

/// Valida el reporte contra el estado del torneo y devuelve la partida y el
/// marcador normalizado.
fn locate(
    st: &TournamentState,
    body: &ReportBody,
    result: MatchResult,
) -> ApiResult<(Target, Option<GameScore>)> {
    let not_player = || ApiError::validation("Esa inscripción no juega en esta partida");
    let captured = || ApiError::conflict("El resultado ya fue capturado por el staff");
    let cfg = &st.t.config;
    match body.match_kind.trim() {
        KIND_ROUND => {
            let match_id = body
                .match_id
                .as_i64()
                .ok_or_else(|| ApiError::validation("matchId no es válido"))?;
            let phase = st
                .round_phase()
                .filter(|p| !p.done)
                .ok_or_else(|| ApiError::conflict("No hay una ronda en curso"))?;
            let exists = st
                .phases
                .iter()
                .flat_map(|p| &p.rounds)
                .flat_map(|r| &r.matches)
                .any(|m| m.id == match_id);
            if !exists {
                return Err(ApiError::not_found("No se encontró la partida"));
            }
            let m = phase
                .open_round()
                .and_then(|r| r.matches.iter().find(|m| m.id == match_id))
                .ok_or_else(|| ApiError::conflict("Esa partida no es de la ronda en curso"))?;
            if m.p2.is_none() || m.result == MatchResult::Bye {
                return Err(ApiError::conflict("Esa partida es un BYE"));
            }
            if m.result != MatchResult::Pending {
                return Err(captured());
            }
            if !m.involves(body.registration_id) {
                return Err(not_player());
            }
            if result == MatchResult::Draw && !cfg.allow_draws {
                return Err(ApiError::validation("Este torneo no permite empates"));
            }
            let games = service::validate_games(result, body.games, cfg.best_of)?;
            Ok((Target::Round { match_id }, games))
        }
        KIND_BRACKET => {
            let match_id = body
                .match_id
                .as_i64()
                .and_then(|n| u32::try_from(n).ok())
                .ok_or_else(|| ApiError::validation("matchId no es válido"))?;
            let phase = st
                .elim_phase()
                .filter(|p| !p.done)
                .ok_or_else(|| ApiError::conflict("No hay un bracket activo"))?;
            let Some(bracket) = &phase.bracket else {
                return Err(ApiError::conflict("No hay un bracket activo"));
            };
            let m = bracket
                .matches
                .iter()
                .find(|m| m.id == match_id)
                .ok_or_else(|| ApiError::not_found("No se encontró la partida del bracket"))?;
            if m.result.is_final() {
                return Err(captured());
            }
            if m.p1.is_none() || m.p2.is_none() {
                return Err(ApiError::conflict(
                    "Esa partida aún no tiene a sus dos jugadores",
                ));
            }
            if m.p1 != Some(body.registration_id) && m.p2 != Some(body.registration_id) {
                return Err(not_player());
            }
            if result == MatchResult::Draw {
                return Err(ApiError::validation("En eliminación no hay empates"));
            }
            let best_of = if phase.order >= 2 {
                cfg.top_best_of
            } else {
                cfg.best_of
            };
            let games = service::validate_games(result, body.games, best_of)?;
            Ok((
                Target::Bracket {
                    phase_id: phase.id,
                    match_id,
                },
                games,
            ))
        }
        _ => Err(ApiError::validation("matchKind debe ser ROUND o BRACKET")),
    }
}

fn games_input(g: Option<GameScore>) -> Option<GamesInput> {
    g.map(|g| GamesInput {
        p1: g.p1,
        p2: g.p2,
        draws: g.draws,
    })
}

/// Aplica un resultado con la función de servicio del staff.
async fn apply(
    conn: &mut SqliteConnection,
    tournament_id: i64,
    report: &ReportRow,
    actor: &Actor,
) -> ApiResult<Outcome> {
    let body = ResultBody {
        result: report.resultado.clone(),
        games: games_input(report.games()),
    };
    match (report.partida_id, report.bracket_match_id) {
        (Some(match_id), _) => {
            service::report_match(conn, tournament_id, match_id, actor, &body).await
        }
        (None, Some(bm)) => {
            let bm = u32::try_from(bm)
                .map_err(|_| ApiError::internal(format!("bracket_match_id inválido: {bm}")))?;
            service::report_bracket(conn, tournament_id, bm, &body).await
        }
        _ => Err(ApiError::internal("reporte sin partida")),
    }
}

/// Resultado de un reporte público: la respuesta y la actividad a registrar.
pub struct Submitted {
    pub response: SubmitResponse,
    pub outcome: Outcome,
}

/// `POST /api/public/tournaments/{id}/reports` (dentro de `BEGIN IMMEDIATE`).
pub async fn submit(
    conn: &mut SqliteConnection,
    id: i64,
    body: &ReportBody,
    ip: Option<&str>,
) -> ApiResult<Submitted> {
    let st = repo::load_state(conn, id).await?;
    match st.t.status {
        Status::Running => {}
        Status::Cancelled => return Err(ApiError::not_found("No se encontró el torneo")),
        _ => return Err(ApiError::conflict("El torneo no está en curso")),
    }
    if !st.t.config.self_report {
        return Err(ApiError::conflict(
            "En este torneo los resultados solo los captura el staff",
        ));
    }
    let result_str = parse_report_result(&body.result)?;
    let result =
        repo::parse_result(result_str).ok_or_else(|| ApiError::internal("resultado inválido"))?;
    if st.reg(body.registration_id).is_none() {
        return Err(ApiError::validation(
            "Esa inscripción no pertenece a este torneo",
        ));
    }
    let (target, games) = locate(&st, body, result)?;
    let games_json = games.map(|g| serde_json::to_string(&g).unwrap_or_default());
    let (partida_id, fase_id, bracket_match_id) = match target {
        Target::Round { match_id } => (Some(match_id), None, None),
        Target::Bracket { phase_id, match_id } => (None, Some(phase_id), Some(i64::from(match_id))),
    };

    // El reporte anterior del mismo jugador en esta partida queda reemplazado.
    let now = now_iso();
    sqlx::query(
        "UPDATE reportes_jugador SET estado = 'SUPERSEDED', resuelto_en = ?
         WHERE torneo_id = ? AND inscripcion_id = ? AND estado = 'PENDING'
           AND partida_id IS ? AND bracket_match_id IS ? AND fase_id IS ?",
    )
    .bind(&now)
    .bind(id)
    .bind(body.registration_id)
    .bind(partida_id)
    .bind(bracket_match_id)
    .bind(fase_id)
    .execute(&mut *conn)
    .await?;
    let report_id = sqlx::query(
        "INSERT INTO reportes_jugador (torneo_id, partida_id, fase_id, bracket_match_id,
                                       inscripcion_id, resultado, juegos, estado, ip, creado_en)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)",
    )
    .bind(id)
    .bind(partida_id)
    .bind(fase_id)
    .bind(bracket_match_id)
    .bind(body.registration_id)
    .bind(result_str)
    .bind(&games_json)
    .bind(ip)
    .bind(&now)
    .execute(&mut *conn)
    .await?
    .last_insert_rowid();

    let rows = pending_rows(conn, id).await?;
    let mine = rows
        .iter()
        .find(|r| r.id == report_id)
        .cloned()
        .ok_or_else(|| ApiError::internal("reporte recién creado no encontrado"))?;
    let key = mine.match_key();
    let rival = rows
        .iter()
        .find(|r| r.match_key() == key && r.inscripcion_id != mine.inscripcion_id)
        .cloned();

    let Some(rival) = rival else {
        return Ok(Submitted {
            response: SubmitResponse {
                status: "PENDING",
                message: "Esperando a que tu rival confirme o a que el staff lo capture",
            },
            outcome: Outcome::default(),
        });
    };
    if !rival.same_as(&mine) {
        return Ok(Submitted {
            response: SubmitResponse {
                status: "CONFLICT",
                message: "Tu rival reportó otro resultado: avisa al staff",
            },
            outcome: Outcome::default(),
        });
    }

    if !st.t.config.self_report_auto_apply {
        return Ok(Submitted {
            response: SubmitResponse {
                status: "AGREED",
                message: "Tu rival reportó lo mismo: el staff lo confirmará en un momento",
            },
            outcome: Outcome::default(),
        });
    }

    // Ambos coinciden: se aplica como si lo capturara el staff, sin usuario
    // (id 0 → `actualizado_por` NULL).
    let system = Actor {
        id: 0,
        device: None,
        is_admin: false,
    };
    let mut outcome = apply(conn, id, &mine, &system).await?;
    set_state(conn, &[mine.id, rival.id], "APPLIED").await?;
    outcome.push(
        activity::RESULT_SELF_REPORTED,
        json!({
            "tournamentId": id, "tournamentName": st.t.name, "matchKind": key.0,
            "matchId": key.1, "result": result_str, "games": games,
            "note": "Resultado reportado por los jugadores",
        }),
    );
    Ok(Submitted {
        response: SubmitResponse {
            status: "APPLIED",
            message: "Resultado aplicado: los dos jugadores reportaron lo mismo",
        },
        outcome,
    })
}

// ---------------------------------------------------------------------------
// Staff: aceptar o rechazar
// ---------------------------------------------------------------------------

async fn load_pending(
    conn: &mut SqliteConnection,
    tournament_id: i64,
    report_id: i64,
) -> ApiResult<ReportRow> {
    let sql = format!("{REPORT_SELECT} WHERE id = ? AND torneo_id = ?");
    let row: ReportRow = sqlx::query_as(&sql)
        .bind(report_id)
        .bind(tournament_id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| ApiError::not_found("No se encontró el reporte"))?;
    if row.estado != "PENDING" {
        return Err(ApiError::conflict("El reporte ya no está pendiente"));
    }
    Ok(row)
}

fn report_detail(st_name: &str, id: i64, r: &ReportRow) -> Value {
    let (kind, match_id) = r.match_key();
    json!({
        "tournamentId": id, "tournamentName": st_name, "reportId": r.id,
        "matchKind": kind, "matchId": match_id, "registrationId": r.inscripcion_id,
        "result": r.resultado,
    })
}

/// Aplica el resultado de un reporte (los demás pendientes de la partida
/// quedan SUPERSEDED por el gancho de `repo`).
pub async fn accept(
    conn: &mut SqliteConnection,
    id: i64,
    report_id: i64,
    actor: &Actor,
) -> ApiResult<Outcome> {
    let t = repo::load_tournament(conn, id).await?;
    let report = load_pending(conn, id, report_id).await?;
    let mut outcome = apply(conn, id, &report, actor).await?;
    set_state(conn, &[report.id], "APPLIED").await?;
    outcome.push(
        activity::PLAYER_REPORT_ACCEPTED,
        report_detail(&t.name, id, &report),
    );
    Ok(outcome)
}

pub async fn reject(conn: &mut SqliteConnection, id: i64, report_id: i64) -> ApiResult<Outcome> {
    let t = repo::load_tournament(conn, id).await?;
    let report = load_pending(conn, id, report_id).await?;
    set_state(conn, &[report.id], "REJECTED").await?;
    Ok(Outcome::with(
        activity::PLAYER_REPORT_REJECTED,
        report_detail(&t.name, id, &report),
    ))
}
