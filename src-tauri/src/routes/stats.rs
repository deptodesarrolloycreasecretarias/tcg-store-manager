//! Fase 7 (docs/FASE7.md, sección A): estadísticas de metajuego y asistencia,
//! y arquetipos usados para autocompletar el mazo al inscribir.
//!
//! Los mazos (`inscripciones.mazo`) son texto libre: se agrupan con
//! [`text::fold`] (sin mayúsculas, acentos ni espacios repetidos) y se muestra
//! la variante escrita más usada.

use std::collections::{BTreeMap, HashMap, HashSet};

use axum::{
    Json,
    extract::{Path, Query, State},
};
use chrono::{Datelike, Duration, NaiveDate};
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;

use crate::{
    auth::AuthUser,
    engine::{MatchResult, elimination::Bracket},
    error::{ApiError, ApiResult},
    state::AppState,
    text,
    tournaments::repo::parse_result,
    util::{DateRange, local_date_of, local_month_of, parse_date, today_local},
};

/// Rango máximo de las estadísticas (10 años).
pub const MAX_STATS_DAYS: i64 = 3660;
/// Días por defecto del metajuego.
pub const METAGAME_DEFAULT_DAYS: i64 = 90;
/// Sugerencias máximas de `/archetypes`.
pub const MAX_ARCHETYPES: usize = 20;
/// Los textos más largos (o con saltos de línea) son listas completas, no
/// arquetipos: no se sugieren al autocompletar.
const MAX_ARCHETYPE_CHARS: usize = 80;

fn non_empty(s: &Option<String>) -> Option<&str> {
    s.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

/// Rango de fechas locales con `to` = hoy por defecto y `from` calculado con
/// `default_from` a partir de `to`.
fn stats_range(
    from: &Option<String>,
    to: &Option<String>,
    default_from: impl FnOnce(NaiveDate) -> NaiveDate,
) -> ApiResult<DateRange> {
    let to = match non_empty(to) {
        Some(s) => parse_date(s, "to")?,
        None => today_local(),
    };
    let from = match non_empty(from) {
        Some(s) => parse_date(s, "from")?,
        None => default_from(to),
    };
    let range = DateRange::new(from, to)?;
    if range.days() > MAX_STATS_DAYS {
        return Err(ApiError::validation(format!(
            "El rango de fechas no puede ser mayor a {MAX_STATS_DAYS} días"
        )));
    }
    Ok(range)
}

async fn ensure_game(conn: &mut SqliteConnection, game_id: i64) -> ApiResult<()> {
    let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM juegos WHERE id = ?")
        .bind(game_id)
        .fetch_optional(&mut *conn)
        .await?;
    exists
        .map(|_| ())
        .ok_or_else(|| ApiError::not_found("No se encontró el juego"))
}

fn round_to(v: f64, decimals: i32) -> f64 {
    let f = 10f64.powi(decimals);
    (v * f).round() / f
}

/// Texto recortado con los espacios colapsados (la variante que se muestra).
fn collapse(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Agrupa variantes de un mismo mazo y elige la más usada (empate: la menor
/// alfabéticamente, para que sea estable).
#[derive(Default)]
struct Variants(HashMap<String, u32>);

impl Variants {
    fn add(&mut self, display: String) {
        *self.0.entry(display).or_default() += 1;
    }

    fn best(&self) -> String {
        self.0
            .iter()
            .max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.cmp(a.0)))
            .map(|(k, _)| k.clone())
            .unwrap_or_default()
    }
}

// ---------------------------------------------------------------------------
// GET /api/games/{id}/archetypes?q=
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ArchetypesQuery {
    q: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchetypeUse {
    pub name: String,
    pub uses: u32,
}

pub async fn archetypes(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(game_id): Path<i64>,
    Query(query): Query<ArchetypesQuery>,
) -> ApiResult<Json<Vec<ArchetypeUse>>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    ensure_game(&mut conn, game_id).await?;
    let decks: Vec<String> = sqlx::query_scalar(
        "SELECT i.mazo FROM inscripciones i JOIN torneos t ON t.id = i.torneo_id
         WHERE t.juego_id = ? AND t.estado <> 'CANCELLED' AND i.mazo IS NOT NULL",
    )
    .bind(game_id)
    .fetch_all(&mut *conn)
    .await?;
    let words: Vec<String> = query
        .q
        .as_deref()
        .unwrap_or("")
        .split_whitespace()
        .map(text::fold)
        .collect();
    let mut groups: HashMap<String, (u32, Variants)> = HashMap::new();
    for deck in decks {
        let display = collapse(&deck);
        if display.is_empty()
            || deck.contains('\n')
            || display.chars().count() > MAX_ARCHETYPE_CHARS
        {
            continue;
        }
        let key = text::fold(&display);
        if !words.iter().all(|w| key.contains(w.as_str())) {
            continue;
        }
        let g = groups.entry(key).or_default();
        g.0 += 1;
        g.1.add(display);
    }
    let mut out: Vec<ArchetypeUse> = groups
        .into_values()
        .map(|(uses, v)| ArchetypeUse {
            name: v.best(),
            uses,
        })
        .collect();
    out.sort_by(|a, b| b.uses.cmp(&a.uses).then_with(|| a.name.cmp(&b.name)));
    out.truncate(MAX_ARCHETYPES);
    Ok(Json(out))
}

// ---------------------------------------------------------------------------
// GET /api/stats/metagame
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetagameQuery {
    game_id: Option<i64>,
    from: Option<String>,
    to: Option<String>,
    include_running: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchetypeStats {
    pub name: String,
    pub players: u32,
    pub share: f64,
    pub wins: u32,
    pub losses: u32,
    pub draws: u32,
    pub win_rate: f64,
    pub tournament_wins: u32,
    pub top4: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Matchup {
    pub a: String,
    pub b: String,
    pub wins: u32,
    pub losses: u32,
    pub draws: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metagame {
    pub game_id: i64,
    pub from: String,
    pub to: String,
    pub tournaments: u32,
    pub registrations: u32,
    pub with_deck: u32,
    pub archetypes: Vec<ArchetypeStats>,
    pub matchups: Vec<Matchup>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Res {
    Win,
    Loss,
    Draw,
}

impl Res {
    fn flip(self) -> Self {
        match self {
            Res::Win => Res::Loss,
            Res::Loss => Res::Win,
            Res::Draw => Res::Draw,
        }
    }
}

#[derive(Default, Clone, Copy)]
struct Wld {
    wins: u32,
    losses: u32,
    draws: u32,
}

impl Wld {
    fn add(&mut self, r: Res) {
        match r {
            Res::Win => self.wins += 1,
            Res::Loss => self.losses += 1,
            Res::Draw => self.draws += 1,
        }
    }
}

/// Una partida jugada entre dos inscripciones: `(p1, p2, resultado de p1)`.
/// El BYE y las pendientes no cuentan. La doble derrota es `None` en el
/// resultado: suma una derrota a cada uno pero no entra en los
/// enfrentamientos.
type Played = (i64, i64, Option<Res>);

fn played_from_round(p1: i64, p2: Option<i64>, result: MatchResult) -> Option<Played> {
    let p2 = p2?;
    let r = match result {
        MatchResult::P1Win => Some(Res::Win),
        MatchResult::P2Win => Some(Res::Loss),
        MatchResult::Draw => Some(Res::Draw),
        MatchResult::DoubleLoss => None,
        MatchResult::Pending | MatchResult::Bye => return None,
    };
    Some((p1, p2, r))
}

fn played_from_bracket(b: &Bracket) -> Vec<Played> {
    b.matches
        .iter()
        .filter_map(|m| match (m.p1, m.p2, m.result) {
            (Some(a), Some(c), MatchResult::P1Win) => Some((a, c, Some(Res::Win))),
            (Some(a), Some(c), MatchResult::P2Win) => Some((a, c, Some(Res::Loss))),
            _ => None,
        })
        .collect()
}

/// `WHERE` de los torneos que entran en las estadísticas (fecha local del
/// torneo = `iniciado_en`, o `programado_para` si no ha iniciado).
const WHEN: &str = "COALESCE(t.iniciado_en, t.programado_para)";

pub async fn metagame(
    State(state): State<AppState>,
    _user: AuthUser,
    Query(query): Query<MetagameQuery>,
) -> ApiResult<Json<Metagame>> {
    let game_id = query
        .game_id
        .ok_or_else(|| ApiError::validation("Falta gameId"))?;
    let range = stats_range(&query.from, &query.to, |to| {
        to - Duration::days(METAGAME_DEFAULT_DAYS - 1)
    })?;
    let statuses = if query.include_running.unwrap_or(false) {
        "('FINISHED', 'RUNNING')"
    } else {
        "('FINISHED')"
    };
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    ensure_game(&mut conn, game_id).await?;

    let ts = format!(
        "SELECT t.id FROM torneos t WHERE t.juego_id = ? AND t.estado IN {statuses}
           AND {WHEN} >= ? AND {WHEN} < ?"
    );
    let tournaments: Vec<i64> = sqlx::query_scalar(&ts)
        .bind(game_id)
        .bind(&range.start_iso)
        .bind(&range.end_iso)
        .fetch_all(&mut *conn)
        .await?;
    let regs: Vec<(i64, Option<String>, Option<i64>)> = sqlx::query_as(&format!(
        "SELECT i.id, i.mazo, i.posicion_final FROM inscripciones i WHERE i.torneo_id IN ({ts})"
    ))
    .bind(game_id)
    .bind(&range.start_iso)
    .bind(&range.end_iso)
    .fetch_all(&mut *conn)
    .await?;
    let matches: Vec<(i64, Option<i64>, String)> = sqlx::query_as(&format!(
        "SELECT p.jugador1_id, p.jugador2_id, p.resultado FROM partidas p
         JOIN rondas r ON r.id = p.ronda_id JOIN fases f ON f.id = r.fase_id
         WHERE f.torneo_id IN ({ts})"
    ))
    .bind(game_id)
    .bind(&range.start_iso)
    .bind(&range.end_iso)
    .fetch_all(&mut *conn)
    .await?;
    let brackets: Vec<String> = sqlx::query_scalar(&format!(
        "SELECT f.bracket FROM fases f WHERE f.bracket IS NOT NULL AND f.torneo_id IN ({ts})"
    ))
    .bind(game_id)
    .bind(&range.start_iso)
    .bind(&range.end_iso)
    .fetch_all(&mut *conn)
    .await?;

    // Arquetipo (llave normalizada) de cada inscripción.
    let mut deck_of: HashMap<i64, String> = HashMap::new();
    let mut variants: HashMap<String, Variants> = HashMap::new();
    let mut agg: HashMap<String, (u32, Wld, u32, u32)> = HashMap::new();
    for (reg_id, deck, position) in &regs {
        let Some(display) = deck.as_deref().map(collapse).filter(|d| !d.is_empty()) else {
            continue;
        };
        let key = text::fold(&display);
        variants.entry(key.clone()).or_default().add(display);
        let e = agg.entry(key.clone()).or_default();
        e.0 += 1;
        if *position == Some(1) {
            e.2 += 1;
        }
        if position.is_some_and(|p| (1..=4).contains(&p)) {
            e.3 += 1;
        }
        deck_of.insert(*reg_id, key);
    }
    let names: HashMap<String, String> = variants
        .iter()
        .map(|(k, v)| (k.clone(), v.best()))
        .collect();

    let mut played: Vec<Played> = matches
        .into_iter()
        .filter_map(|(p1, p2, r)| played_from_round(p1, p2, parse_result(&r)?))
        .collect();
    for json in brackets {
        if let Ok(b) = serde_json::from_str::<Bracket>(&json) {
            played.extend(played_from_bracket(&b));
        }
    }

    let mut pairs: BTreeMap<(String, String), Wld> = BTreeMap::new();
    for (p1, p2, r) in played {
        let (k1, k2) = (deck_of.get(&p1), deck_of.get(&p2));
        match r {
            None => {
                for k in [k1, k2].into_iter().flatten() {
                    if let Some(e) = agg.get_mut(k) {
                        e.1.losses += 1;
                    }
                }
            }
            Some(r) => {
                if let Some(e) = k1.and_then(|k| agg.get_mut(k)) {
                    e.1.add(r);
                }
                if let Some(e) = k2.and_then(|k| agg.get_mut(k)) {
                    e.1.add(r.flip());
                }
                if let (Some(k1), Some(k2)) = (k1, k2)
                    && k1 != k2
                {
                    let (n1, n2) = (names[k1].clone(), names[k2].clone());
                    if n1 < n2 {
                        pairs.entry((n1, n2)).or_default().add(r);
                    } else {
                        pairs.entry((n2, n1)).or_default().add(r.flip());
                    }
                }
            }
        }
    }

    let with_deck = deck_of.len() as u32;
    let mut archetypes: Vec<ArchetypeStats> = agg
        .into_iter()
        .map(|(key, (players, wld, tournament_wins, top4))| {
            let games = wld.wins + wld.losses + wld.draws;
            ArchetypeStats {
                name: names[&key].clone(),
                players,
                share: if with_deck > 0 {
                    round_to(f64::from(players) / f64::from(with_deck), 4)
                } else {
                    0.0
                },
                wins: wld.wins,
                losses: wld.losses,
                draws: wld.draws,
                win_rate: if games > 0 {
                    round_to(f64::from(wld.wins) / f64::from(games), 4)
                } else {
                    0.0
                },
                tournament_wins,
                top4,
            }
        })
        .collect();
    archetypes.sort_by(|a, b| {
        b.players
            .cmp(&a.players)
            .then_with(|| b.win_rate.total_cmp(&a.win_rate))
            .then_with(|| a.name.cmp(&b.name))
    });

    Ok(Json(Metagame {
        game_id,
        from: range.from.format("%Y-%m-%d").to_string(),
        to: range.to.format("%Y-%m-%d").to_string(),
        tournaments: tournaments.len() as u32,
        registrations: regs.len() as u32,
        with_deck,
        archetypes,
        matchups: pairs
            .into_iter()
            .map(|((a, b), w)| Matchup {
                a,
                b,
                wins: w.wins,
                losses: w.losses,
                draws: w.draws,
            })
            .collect(),
    }))
}

// ---------------------------------------------------------------------------
// GET /api/stats/attendance
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttendanceQuery {
    from: Option<String>,
    to: Option<String>,
    game_id: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthAttendance {
    pub month: String,
    pub tournaments: u32,
    pub registrations: u32,
    pub unique_players: u32,
    pub new_players: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeekdayAttendance {
    pub weekday: u32,
    pub tournaments: u32,
    pub avg_players: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopPlayer {
    pub customer_id: i64,
    pub display_name: String,
    pub tournaments: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attendance {
    pub from: String,
    pub to: String,
    pub game_id: Option<i64>,
    pub by_month: Vec<MonthAttendance>,
    pub by_weekday: Vec<WeekdayAttendance>,
    pub top_players: Vec<TopPlayer>,
}

/// Primer día del mes `n` meses antes del de `d`.
fn months_back(d: NaiveDate, n: i32) -> NaiveDate {
    let total = d.year() * 12 + d.month0() as i32 - n;
    NaiveDate::from_ymd_opt(total.div_euclid(12), total.rem_euclid(12) as u32 + 1, 1).unwrap_or(d)
}

/// Meses `YYYY-MM` de `from` a `to` (inclusivo).
fn month_list(from: NaiveDate, to: NaiveDate) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = NaiveDate::from_ymd_opt(from.year(), from.month(), 1).unwrap_or(from);
    while cur <= to {
        out.push(cur.format("%Y-%m").to_string());
        cur = months_back(cur, -1);
    }
    out
}

pub async fn attendance(
    State(state): State<AppState>,
    _user: AuthUser,
    Query(query): Query<AttendanceQuery>,
) -> ApiResult<Json<Attendance>> {
    // Por defecto: los últimos 12 meses (desde el día 1 de hace 11 meses).
    let range = stats_range(&query.from, &query.to, |to| months_back(to, 11))?;
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    if let Some(g) = query.game_id {
        ensure_game(&mut conn, g).await?;
    }

    let tournaments: Vec<(i64, String)> = sqlx::query_as(&format!(
        "SELECT t.id, {WHEN} FROM torneos t
         WHERE t.estado IN ('FINISHED', 'RUNNING') AND (?1 IS NULL OR t.juego_id = ?1)
           AND {WHEN} >= ?2 AND {WHEN} < ?3"
    ))
    .bind(query.game_id)
    .bind(&range.start_iso)
    .bind(&range.end_iso)
    .fetch_all(&mut *conn)
    .await?;
    let regs: Vec<(i64, i64, String)> = sqlx::query_as(&format!(
        "SELECT i.torneo_id, i.cliente_id, COALESCE(c.apodo, c.nombre)
         FROM inscripciones i JOIN torneos t ON t.id = i.torneo_id
         JOIN clientes c ON c.id = i.cliente_id
         WHERE t.estado IN ('FINISHED', 'RUNNING') AND (?1 IS NULL OR t.juego_id = ?1)
           AND {WHEN} >= ?2 AND {WHEN} < ?3"
    ))
    .bind(query.game_id)
    .bind(&range.start_iso)
    .bind(&range.end_iso)
    .fetch_all(&mut *conn)
    .await?;
    // Primer torneo de cada cliente (de por vida; del juego si se filtra).
    let firsts: Vec<(i64, String)> = sqlx::query_as(&format!(
        "SELECT i.cliente_id, MIN({WHEN}) FROM inscripciones i
         JOIN torneos t ON t.id = i.torneo_id
         WHERE t.estado IN ('FINISHED', 'RUNNING') AND (?1 IS NULL OR t.juego_id = ?1)
         GROUP BY i.cliente_id"
    ))
    .bind(query.game_id)
    .fetch_all(&mut *conn)
    .await?;
    let first_month: HashMap<i64, String> = firsts
        .into_iter()
        .filter_map(|(c, when)| local_month_of(&when).map(|m| (c, m)))
        .collect();

    #[derive(Default)]
    struct MonthAcc {
        tournaments: u32,
        registrations: u32,
        players: HashSet<i64>,
    }
    let mut months: BTreeMap<String, MonthAcc> = month_list(range.from, range.to)
        .into_iter()
        .map(|m| (m, MonthAcc::default()))
        .collect();
    let mut weekdays = [(0u32, 0u32); 7];
    let mut month_of_t: HashMap<i64, (String, usize)> = HashMap::new();
    for (id, when) in &tournaments {
        let (Some(month), Some(date)) = (local_month_of(when), local_date_of(when)) else {
            continue;
        };
        let wd = date.weekday().num_days_from_sunday() as usize;
        weekdays[wd].0 += 1;
        months.entry(month.clone()).or_default().tournaments += 1;
        month_of_t.insert(*id, (month, wd));
    }
    let mut per_customer: HashMap<i64, (String, u32)> = HashMap::new();
    for (tid, customer, name) in regs {
        let Some((month, wd)) = month_of_t.get(&tid) else {
            continue;
        };
        weekdays[*wd].1 += 1;
        let m = months.entry(month.clone()).or_default();
        m.registrations += 1;
        m.players.insert(customer);
        let e = per_customer.entry(customer).or_insert((name, 0));
        e.1 += 1;
    }

    let by_month = months
        .into_iter()
        .map(|(month, acc)| MonthAttendance {
            new_players: acc
                .players
                .iter()
                .filter(|c| first_month.get(c) == Some(&month))
                .count() as u32,
            unique_players: acc.players.len() as u32,
            tournaments: acc.tournaments,
            registrations: acc.registrations,
            month,
        })
        .collect();
    let by_weekday = weekdays
        .iter()
        .enumerate()
        .map(|(i, (t, r))| WeekdayAttendance {
            weekday: i as u32,
            tournaments: *t,
            avg_players: if *t > 0 {
                round_to(f64::from(*r) / f64::from(*t), 2)
            } else {
                0.0
            },
        })
        .collect();
    let mut top_players: Vec<TopPlayer> = per_customer
        .into_iter()
        .map(|(customer_id, (display_name, tournaments))| TopPlayer {
            customer_id,
            display_name,
            tournaments,
        })
        .collect();
    top_players.sort_by(|a, b| {
        b.tournaments
            .cmp(&a.tournaments)
            .then_with(|| a.display_name.cmp(&b.display_name))
            .then_with(|| a.customer_id.cmp(&b.customer_id))
    });
    top_players.truncate(10);

    Ok(Json(Attendance {
        from: range.from.format("%Y-%m-%d").to_string(),
        to: range.to.format("%Y-%m-%d").to_string(),
        game_id: query.game_id,
        by_month,
        by_weekday,
        top_players,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn months_helpers() {
        let d = NaiveDate::from_ymd_opt(2026, 3, 15).unwrap();
        assert_eq!(
            months_back(d, 11),
            NaiveDate::from_ymd_opt(2025, 4, 1).unwrap()
        );
        assert_eq!(
            months_back(d, -10),
            NaiveDate::from_ymd_opt(2027, 1, 1).unwrap()
        );
        let from = NaiveDate::from_ymd_opt(2025, 11, 20).unwrap();
        assert_eq!(
            month_list(from, d),
            vec!["2025-11", "2025-12", "2026-01", "2026-02", "2026-03"]
        );
    }

    #[test]
    fn variants_pick_most_used() {
        let mut v = Variants::default();
        v.add("Blue Flare".into());
        v.add("blue flare".into());
        v.add("blue flare".into());
        assert_eq!(v.best(), "blue flare");
        let mut v = Variants::default();
        v.add("b".into());
        v.add("a".into());
        assert_eq!(v.best(), "a");
    }
}
