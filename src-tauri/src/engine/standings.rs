//! Clasificación y desempates del suizo (y de todos contra todos).
//!
//! Fuentes de cada regla (ver también PROPUESTA.md §4.3):
//! - **MTR** = Magic Tournament Rules, Apéndice C (MW%, OMW%, GW%, OGW%, piso 0.33,
//!   el BYE cuenta como victoria 2-0 y no cuenta como oponente).
//! - **Pokémon** = Play! Pokémon Tournament Rules Handbook 2025, §5.3.3 y §5.5.1.1
//!   (win % con mínimo 25 % y máximo 100 %; 75 % si el oponente se retiró; el BYE
//!   no cuenta como victoria ni como ronda jugada; enfrentamiento directo solo
//!   con exactamente 2 empatados), §5.6.1 (BYE al peor récord, nunca dos).
//! - **Konami** = KDE-US Yu-Gi-Oh! TCG Tournament Policy v2.5, "Tie-Breakers"
//!   (número `AABBBCCCDDD`: puntos, OMW% y OOMW% a una décima de punto
//!   porcentual y suma de cuadrados de las rondas perdidas).
//! - **Bandai** = reglas de torneo Bandai (Digimon CS 25-26): puntos → OMW% →
//!   OOMW%; el piso de 33 % no lo define Bandai y se usa el estándar del MTR.
//!   La app agrega el enfrentamiento directo al final (solo si todos los
//!   empatados jugaron entre sí).
//!
//! Todo lo que no es una regla oficial y decide la app (posiciones compartidas,
//! orden por nombre dentro de un empate total) está marcado como tal.

use std::cmp::Ordering;
use std::collections::HashMap;

use super::types::*;

/// Tolerancia para comparar porcentajes.
pub const EPS: f64 = 1e-9;

/// Clasificación a partir de las rondas jugadas. Ignora las partidas `Pending`.
pub fn compute_standings(
    players: &[Player],
    rounds: &[Round],
    scoring: &ScoringConfig,
    tiebreak: &TiebreakConfig,
) -> EngineResult<Standings> {
    let idx = validate(players, rounds)?;
    let tallies = tally(players, rounds, scoring, &idx);
    let n = players.len();
    let any_games = rounds
        .iter()
        .flat_map(|r| &r.matches)
        .any(|m| m.result.is_final() && m.games.is_some());

    // MW% propio acotado = el que se usa como oponente.
    let mw_raw: Vec<f64> = tallies
        .iter()
        .map(|t| raw_mw(t, scoring, tiebreak.mw_mode))
        .collect();
    let mw_opp: Vec<f64> = (0..n)
        .map(|i| clamp_as_opponent(mw_raw[i], &players[i], tiebreak))
        .collect();

    // OMW%: promedio del MW% acotado de cada partida contra un oponente.
    let omw: Vec<f64> = tallies
        .iter()
        .map(|t| average(t.opponents.iter().map(|&o| mw_opp[o])))
        .collect();
    // OOMW%: promedio del OMW% (sin redondear, sin piso adicional) de cada oponente.
    let oomw: Vec<f64> = tallies
        .iter()
        .map(|t| average(t.opponents.iter().map(|&o| omw[o])))
        .collect();

    // GW% (MTR, Apéndice C): puntos de juego ÷ (3 × juegos jugados), con 3 por
    // juego ganado y 1 por juego empatado, es decir, un empate vale 1/3.
    // Solo partidas con marcador; el BYE es 2-0 si el torneo usa marcadores.
    let gw: Vec<Option<f64>> = tallies
        .iter()
        .map(|t| {
            any_games.then(|| {
                let won = f64::from(t.games_won + 2 * t.byes);
                let total = won + f64::from(t.games_lost) + f64::from(t.games_drawn);
                if total > 0.0 {
                    (won + f64::from(t.games_drawn) / 3.0) / total
                } else {
                    0.0
                }
            })
        })
        .collect();
    // OGW% (MTR): GW% de cada oponente con el mismo piso.
    let ogw: Vec<Option<f64>> = tallies
        .iter()
        .map(|t| {
            any_games.then(|| {
                average(t.opponents.iter().map(|&o| {
                    let g = gw[o].unwrap_or(0.0);
                    tiebreak.mw_floor.map_or(g, |f| g.max(f))
                }))
            })
        })
        .collect();

    let round_k = |x: f64| {
        if tiebreak.round_to_tenth_percent {
            round_tenth_percent(x)
        } else {
            x
        }
    };

    let mut rows = Vec::with_capacity(n);
    for (i, t) in tallies.iter().enumerate() {
        let points = i32::try_from(t.points)
            .map_err(|_| EngineError::InvalidState("puntuación fuera de rango".to_string()))?;
        rows.push(StandingRow {
            player_id: players[i].id,
            rank: 0,
            points,
            wins: t.wins,
            losses: t.losses,
            draws: t.draws,
            byes: t.byes,
            rounds_played: t.rounds_played,
            mw: mw_opp[i],
            omw: round_k(omw[i]),
            oomw: round_k(oomw[i]),
            gw: gw[i],
            ogw: ogw[i],
            loss_round_squares: t.loss_round_squares,
            dropped: players[i].dropped_after_round.is_some(),
        });
    }

    let h2h = HeadToHead::build(rounds, &idx);

    // Refinamiento por grupos: puntos y luego cada desempate en orden.
    let mut all: Vec<usize> = (0..n).collect();
    all.sort_by(|&a, &b| rows[b].points.cmp(&rows[a].points));
    let mut groups = split_by(&all, |a, b| rows[a].points == rows[b].points);
    for crit in &tiebreak.order {
        let mut next = Vec::with_capacity(groups.len());
        for g in groups {
            if g.len() < 2 {
                next.push(g);
                continue;
            }
            match crit {
                Tiebreaker::HeadToHead => next.extend(h2h.split(&g, tiebreak.head_to_head)),
                _ => {
                    let key = |i: usize| criterion_key(&rows[i], *crit);
                    let mut g = g;
                    g.sort_by(|&a, &b| cmp_desc(key(a), key(b)));
                    next.extend(split_by(&g, |a, b| same(key(a), key(b))));
                }
            }
        }
        groups = next;
    }

    // Empate total: posición compartida (decisión de la app; los oficiales
    // sortean, ordenan por ID o juegan otra partida). Orden visual: nombre e id.
    let mut out = Vec::with_capacity(n);
    let mut pos = 0u32;
    for mut g in groups {
        g.sort_by(|&a, &b| {
            players[a]
                .name
                .cmp(&players[b].name)
                .then(players[a].id.cmp(&players[b].id))
        });
        let rank = pos + 1;
        for &i in &g {
            let mut row = rows[i].clone();
            row.rank = rank;
            out.push(row);
        }
        pos += g.len() as u32;
    }
    Ok(Standings { rows: out })
}

/// Detecta empates totales que cruzan el corte (`TieAtCut`).
///
/// Solo considera jugadores **no retirados** (los retirados no entran al corte,
/// ver `top_cut`). Hay empate si el puesto `cut` y el `cut + 1` comparten `rank`;
/// `players` lista a todos los no retirados con ese `rank`.
pub fn tie_at_cut(standings: &Standings, cut: usize) -> Option<EngineWarning> {
    if cut == 0 {
        return None;
    }
    let active: Vec<&StandingRow> = standings.rows.iter().filter(|r| !r.dropped).collect();
    if active.len() <= cut {
        return None;
    }
    let rank = active[cut - 1].rank;
    if active[cut].rank != rank {
        return None;
    }
    let players = active
        .iter()
        .filter(|r| r.rank == rank)
        .map(|r| r.player_id)
        .collect();
    Some(EngineWarning::TieAtCut { rank, players })
}

// ---------------------------------------------------------------------------
// Utilidades compartidas con `swiss` (validación y conteo por jugador).
// ---------------------------------------------------------------------------

/// Valida jugadores y rondas; devuelve id → índice en `players`.
///
/// - Ids repetidos → `DuplicatePlayer`; jugadores desconocidos → `UnknownPlayer`.
/// - Rondas fuera de secuencia (1, 2, 3…), un jugador dos veces en la misma
///   ronda, un jugador contra sí mismo, `Bye` con `p2 = Some` o `p2 = None` sin
///   `Bye` → `InvalidState`.
pub(crate) fn validate(
    players: &[Player],
    rounds: &[Round],
) -> EngineResult<HashMap<PlayerId, usize>> {
    let mut idx = HashMap::with_capacity(players.len());
    for (i, p) in players.iter().enumerate() {
        if idx.insert(p.id, i).is_some() {
            return Err(EngineError::DuplicatePlayer(p.id));
        }
    }
    for (ri, r) in rounds.iter().enumerate() {
        if r.number as usize != ri + 1 {
            return Err(EngineError::InvalidState(format!(
                "la ronda en la posición {} tiene el número {}",
                ri + 1,
                r.number
            )));
        }
        let mut seen = std::collections::HashSet::new();
        for m in &r.matches {
            for id in std::iter::once(m.p1).chain(m.p2) {
                if !idx.contains_key(&id) {
                    return Err(EngineError::UnknownPlayer(id));
                }
                if !seen.insert(id) {
                    return Err(EngineError::InvalidState(format!(
                        "el jugador {id} aparece dos veces en la ronda {}",
                        r.number
                    )));
                }
            }
            match (m.p2, m.result) {
                (Some(_), MatchResult::Bye) => {
                    return Err(EngineError::InvalidState(format!(
                        "partida BYE con oponente en la ronda {}",
                        r.number
                    )));
                }
                (None, res) if res != MatchResult::Bye => {
                    return Err(EngineError::InvalidState(format!(
                        "partida sin oponente que no es BYE en la ronda {}",
                        r.number
                    )));
                }
                _ => {}
            }
        }
    }
    Ok(idx)
}

/// Conteo de un jugador a partir de las rondas.
#[derive(Debug, Clone, Default)]
pub(crate) struct Tally {
    pub points: i64,
    /// Victorias sin contar BYE.
    pub wins: u32,
    /// Incluye `DoubleLoss` y las rondas previas a la inscripción tardía.
    pub losses: u32,
    pub draws: u32,
    pub byes: u32,
    /// Rondas con resultado (incluye BYE y rondas previas a la inscripción).
    pub rounds_played: u32,
    pub games_won: u32,
    pub games_lost: u32,
    pub games_drawn: u32,
    pub loss_round_squares: u32,
    /// Índice del oponente de cada partida jugada (repetido si se vieron dos veces).
    pub opponents: Vec<usize>,
}

/// Cuenta victorias, derrotas, puntos, juegos y oponentes de cada jugador.
/// Asume `validate` ya aplicado. Las partidas `Pending` se ignoran.
pub(crate) fn tally(
    players: &[Player],
    rounds: &[Round],
    scoring: &ScoringConfig,
    idx: &HashMap<PlayerId, usize>,
) -> Vec<Tally> {
    let (win, draw, loss) = (
        i64::from(scoring.win),
        i64::from(scoring.draw),
        i64::from(scoring.loss),
    );
    let mut t = vec![Tally::default(); players.len()];
    let lose = |t: &mut Tally, r: u32| {
        t.losses += 1;
        t.points += loss;
        t.rounds_played += 1;
        // Konami: se suma r² por cada ronda perdida.
        t.loss_round_squares = t.loss_round_squares.saturating_add(r.saturating_mul(r));
    };
    for r in rounds {
        let mut present = vec![false; players.len()];
        for m in &r.matches {
            let a = idx[&m.p1];
            present[a] = true;
            let b = m.p2.map(|id| idx[&id]);
            if let Some(b) = b {
                present[b] = true;
            }
            if !m.result.is_final() {
                continue;
            }
            let Some(b) = b else {
                // BYE: victoria (y 2-0 en juegos, contado aparte en GW%).
                t[a].byes += 1;
                t[a].points += win;
                t[a].rounds_played += 1;
                continue;
            };
            match m.result {
                MatchResult::P1Win | MatchResult::P2Win => {
                    let (w, l) = if m.result == MatchResult::P1Win {
                        (a, b)
                    } else {
                        (b, a)
                    };
                    t[w].wins += 1;
                    t[w].points += win;
                    t[w].rounds_played += 1;
                    lose(&mut t[l], r.number);
                }
                MatchResult::Draw => {
                    for x in [a, b] {
                        t[x].draws += 1;
                        t[x].points += draw;
                        t[x].rounds_played += 1;
                    }
                }
                MatchResult::DoubleLoss => {
                    lose(&mut t[a], r.number);
                    lose(&mut t[b], r.number);
                }
                MatchResult::Pending | MatchResult::Bye => unreachable!("validado"),
            }
            t[a].opponents.push(b);
            t[b].opponents.push(a);
            if let Some(g) = m.games {
                let (g1, g2, gd) = (u32::from(g.p1), u32::from(g.p2), u32::from(g.draws));
                t[a].games_won += g1;
                t[a].games_lost += g2;
                t[b].games_won += g2;
                t[b].games_lost += g1;
                t[a].games_drawn += gd;
                t[b].games_drawn += gd;
            }
        }
        // Inscripción tardía: las rondas anteriores a `joined_round` cuentan
        // como derrota sin oponente (PROPUESTA §4.3).
        for (i, p) in players.iter().enumerate() {
            if !present[i] && r.number < p.joined_round.unwrap_or(1) {
                lose(&mut t[i], r.number);
            }
        }
    }
    t
}

/// MW% sin piso ni tope según el modo.
fn raw_mw(t: &Tally, scoring: &ScoringConfig, mode: MwMode) -> f64 {
    match mode {
        // MTR: puntos ÷ (3 × rondas jugadas); el BYE cuenta como victoria y ronda.
        MwMode::MatchPoints => {
            let den = f64::from(scoring.win) * f64::from(t.rounds_played);
            if t.rounds_played == 0 || den <= 0.0 {
                0.0
            } else {
                t.points as f64 / den
            }
        }
        // Pokémon §5.3.3.1 / §5.6.1: el BYE no es victoria ni ronda jugada.
        MwMode::PokemonWins => {
            let rounds = t.rounds_played - t.byes;
            if rounds == 0 {
                0.0
            } else {
                (f64::from(t.wins) + 0.5 * f64::from(t.draws)) / f64::from(rounds)
            }
        }
    }
}

/// Piso y tope del MW% de un jugador usado como oponente. Si se retiró y hay
/// `dropped_mw_cap` (Pokémon: 75 %), el tope es `min(cap, dropped_mw_cap)`.
fn clamp_as_opponent(x: f64, p: &Player, tb: &TiebreakConfig) -> f64 {
    let mut v = x;
    if let Some(f) = tb.mw_floor {
        v = v.max(f);
    }
    let cap = match (tb.mw_cap, p.dropped_after_round.and(tb.dropped_mw_cap)) {
        (Some(c), Some(d)) => Some(c.min(d)),
        (c, d) => c.or(d),
    };
    if let Some(c) = cap {
        v = v.min(c);
    }
    v
}

fn average(it: impl Iterator<Item = f64>) -> f64 {
    let (sum, count) = it.fold((0.0, 0u32), |(s, c), x| (s + x, c + 1));
    if count == 0 {
        0.0
    } else {
        sum / f64::from(count)
    }
}

/// Konami: porcentaje a una décima de punto porcentual (0.7255 → 0.726).
pub fn round_tenth_percent(x: f64) -> f64 {
    // El 1e-9 absorbe errores de representación (p. ej. 0.7255 = 0.72549999…).
    ((x * 1000.0) + 1e-9).round() / 1000.0
}

/// Valor comparable de un desempate (mayor = mejor).
#[derive(Debug, Clone, Copy)]
enum Key {
    F(f64),
    OptF(Option<f64>),
    U(u32),
}

fn criterion_key(row: &StandingRow, c: Tiebreaker) -> Key {
    match c {
        Tiebreaker::Omw => Key::F(row.omw),
        Tiebreaker::Oomw => Key::F(row.oomw),
        Tiebreaker::Gw => Key::OptF(row.gw),
        Tiebreaker::Ogw => Key::OptF(row.ogw),
        Tiebreaker::LossRoundSquares => Key::U(row.loss_round_squares),
        Tiebreaker::HeadToHead => Key::U(0),
    }
}

fn cmp_desc(a: Key, b: Key) -> Ordering {
    match (a, b) {
        (Key::U(x), Key::U(y)) => y.cmp(&x),
        (Key::F(x), Key::F(y)) => fcmp_desc(x, y),
        (Key::OptF(x), Key::OptF(y)) => match (x, y) {
            (Some(x), Some(y)) => fcmp_desc(x, y),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => Ordering::Equal,
        },
        _ => Ordering::Equal,
    }
}

fn fcmp_desc(x: f64, y: f64) -> Ordering {
    if (x - y).abs() <= EPS {
        Ordering::Equal
    } else {
        y.partial_cmp(&x).unwrap_or(Ordering::Equal)
    }
}

fn same(a: Key, b: Key) -> bool {
    cmp_desc(a, b) == Ordering::Equal
}

/// Parte una lista ya ordenada en grupos de elementos consecutivos iguales.
fn split_by(sorted: &[usize], eq: impl Fn(usize, usize) -> bool) -> Vec<Vec<usize>> {
    let mut out: Vec<Vec<usize>> = Vec::new();
    for &i in sorted {
        match out.last_mut() {
            Some(g) if eq(g[g.len() - 1], i) => g.push(i),
            _ => out.push(vec![i]),
        }
    }
    out
}

/// Resultados directos entre pares de jugadores.
struct HeadToHead {
    /// (menor, mayor) → (partidas, puntos directos ×2 del menor, del mayor).
    /// Puntos directos: victoria 1, empate ½, derrota doble 0 (×2 para usar enteros).
    pairs: HashMap<(usize, usize), (u32, u32, u32)>,
}

impl HeadToHead {
    fn build(rounds: &[Round], idx: &HashMap<PlayerId, usize>) -> Self {
        let mut pairs: HashMap<(usize, usize), (u32, u32, u32)> = HashMap::new();
        for m in rounds.iter().flat_map(|r| &r.matches) {
            let Some(p2) = m.p2 else { continue };
            if !m.result.is_final() {
                continue;
            }
            let (a, b) = (idx[&m.p1], idx[&p2]);
            let (s1, s2) = match m.result {
                MatchResult::P1Win => (2, 0),
                MatchResult::P2Win => (0, 2),
                MatchResult::Draw => (1, 1),
                _ => (0, 0),
            };
            let (key, sa, sb) = if a < b {
                ((a, b), s1, s2)
            } else {
                ((b, a), s2, s1)
            };
            let e = pairs.entry(key).or_default();
            e.0 += 1;
            e.1 += sa;
            e.2 += sb;
        }
        Self { pairs }
    }

    /// (¿jugaron?, puntos directos ×2 de `a` contra `b`).
    fn get(&self, a: usize, b: usize) -> (bool, u32) {
        let (key, flip) = if a < b {
            ((a, b), false)
        } else {
            ((b, a), true)
        };
        match self.pairs.get(&key) {
            None => (false, 0),
            Some(&(n, sa, sb)) => (n > 0, if flip { sb } else { sa }),
        }
    }

    fn split(&self, g: &[usize], mode: HeadToHeadMode) -> Vec<Vec<usize>> {
        match mode {
            // Pokémon §5.5.1.1: exactamente 2 empatados que jugaron entre sí:
            // gana quien ganó; si empataron (o no jugaron) siguen empatados.
            HeadToHeadMode::ExactlyTwo => {
                if g.len() != 2 {
                    return vec![g.to_vec()];
                }
                let (a, b) = (g[0], g[1]);
                let (played, sa) = self.get(a, b);
                let (_, sb) = self.get(b, a);
                match sa.cmp(&sb) {
                    _ if !played => vec![g.to_vec()],
                    Ordering::Greater => vec![vec![a], vec![b]],
                    Ordering::Less => vec![vec![b], vec![a]],
                    Ordering::Equal => vec![g.to_vec()],
                }
            }
            // Solo si todos los pares del grupo jugaron (evita ciclos sin
            // sentido A>B>C>A cuando no todos se enfrentaron); se ordena por
            // puntos directos y quienes quedan iguales siguen empatados.
            HeadToHeadMode::AllPlayedEachOther => {
                for (x, &a) in g.iter().enumerate() {
                    for &b in &g[x + 1..] {
                        if !self.get(a, b).0 {
                            return vec![g.to_vec()];
                        }
                    }
                }
                let score = |a: usize| -> u32 {
                    g.iter()
                        .filter(|&&b| b != a)
                        .map(|&b| self.get(a, b).1)
                        .sum()
                };
                let mut v = g.to_vec();
                v.sort_by_key(|&a| std::cmp::Reverse(score(a)));
                split_by(&v, |a, b| score(a) == score(b))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redondeo_konami() {
        assert_eq!(round_tenth_percent(0.7255), 0.726);
        assert_eq!(round_tenth_percent(0.72549), 0.725);
        assert_eq!(round_tenth_percent(2.0 / 3.0), 0.667);
    }

    #[test]
    fn tie_at_cut_basico() {
        let row = |id, rank, dropped| StandingRow {
            player_id: id,
            rank,
            points: 0,
            wins: 0,
            losses: 0,
            draws: 0,
            byes: 0,
            rounds_played: 0,
            mw: 0.0,
            omw: 0.0,
            oomw: 0.0,
            gw: None,
            ogw: None,
            loss_round_squares: 0,
            dropped,
        };
        let s = Standings {
            rows: vec![
                row(1, 1, false),
                row(2, 2, false),
                row(3, 2, false),
                row(4, 4, false),
            ],
        };
        assert_eq!(
            tie_at_cut(&s, 2),
            Some(EngineWarning::TieAtCut {
                rank: 2,
                players: vec![2, 3]
            })
        );
        assert_eq!(tie_at_cut(&s, 1), None);
        assert_eq!(tie_at_cut(&s, 3), None);
        assert_eq!(tie_at_cut(&s, 4), None);
        assert_eq!(tie_at_cut(&s, 0), None);
        // Un retirado en medio no cuenta.
        let s = Standings {
            rows: vec![
                row(1, 1, false),
                row(2, 2, true),
                row(3, 3, false),
                row(4, 3, false),
            ],
        };
        assert_eq!(
            tie_at_cut(&s, 2),
            Some(EngineWarning::TieAtCut {
                rank: 3,
                players: vec![3, 4]
            })
        );
    }
}
