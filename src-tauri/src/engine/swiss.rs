//! Emparejamiento suizo.
//!
//! - Ronda 1 aleatoria (Pokémon §5.5.1, MTR, Bandai).
//! - Rondas siguientes: emparejamiento **global** de costo mínimo
//!   ([`min_cost_perfect_matching`]) con prioridades estrictamente
//!   lexicográficas, de mayor a menor:
//!   1. Revanchas (nunca, salvo que sea inevitable → `ForcedRematch`).
//!   2. Segundo BYE (Pokémon §5.6.1: nadie recibe dos; MTR: el BYE va a quien
//!      no lo haya tenido) → `RepeatedBye` si es inevitable.
//!   3. BYE al grupo de puntos más bajo posible (Pokémon §5.6.1 "peor récord",
//!      MTR "lowest standing").
//!   4. Suma de (Δpuntos)² de las parejas: minimiza los *pair-downs* y los
//!      hace entre grupos contiguos (Pokémon §5.5.1, MTR).
//!   5. Ruido aleatorio determinista: aleatoriedad dentro de cada grupo.
//!
//! Las escalas de cada nivel se calculan a partir del estado para que la suma
//! máxima de un nivel nunca alcance una unidad del nivel superior (así el
//! ruido jamás altera los grupos, y la elección del BYE nunca la deciden los
//! *pair-downs*). Ver [`build_costs`].

use std::collections::HashMap;

use rand::Rng;
use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};

use super::matching::min_cost_perfect_matching;
use super::rng::{Purpose, rng_for};
use super::standings::{tally, validate};
use super::types::*;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwissConfig {
    pub scoring: ScoringConfig,
    pub tiebreak: TiebreakConfig,
    pub seed: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingOutcome {
    pub round: Round,
    pub warnings: Vec<EngineWarning>,
}

/// Rondas sugeridas (tabla de Konami, KDE-US Policy v2.5 §H): 4-8 → 3,
/// 9-16 → 4, 17-32 → 5, 33-64 → 6, 65-128 → 7, 129-256 → 8… (ceil(log2 n)),
/// con tope de 12 a partir de 2049 como en la tabla oficial.
/// Con 2-3 → 2 (mínimo útil); con 0-1 → 0.
pub fn suggested_rounds(players: usize) -> u32 {
    match players {
        0 | 1 => 0,
        2 | 3 => 2,
        4..=8 => 3,
        n => (usize::BITS - (n - 1).leading_zeros()).min(12),
    }
}

/// Top cut sugerido: <9 → 0, 9-16 → 4, 17-32 → 8, 33+ → 8.
/// (Konami sugiere Top 4 para 17-32; la tienda puede elegirlo.)
pub fn suggested_top_cut(players: usize) -> u32 {
    match players {
        0..=8 => 0,
        9..=16 => 4,
        _ => 8,
    }
}

/// Genera la siguiente ronda (número = `rounds.len() + 1`).
///
/// Errores: `PendingMatches` si alguna ronda previa tiene partidas `Pending`;
/// `NotEnoughPlayers(2)` con menos de 2 activos; los de validación de
/// [`compute_standings`](super::standings::compute_standings).
pub fn pair_next_round(
    players: &[Player],
    rounds: &[Round],
    cfg: &SwissConfig,
) -> EngineResult<PairingOutcome> {
    let idx = validate(players, rounds)?;
    if rounds
        .iter()
        .flat_map(|r| &r.matches)
        .any(|m| !m.result.is_final())
    {
        return Err(EngineError::PendingMatches);
    }
    let number = u32::try_from(rounds.len() + 1)
        .map_err(|_| EngineError::InvalidState("demasiadas rondas".to_string()))?;
    let active: Vec<usize> = (0..players.len())
        .filter(|&i| players[i].is_active_in(number))
        .collect();
    if active.len() < 2 {
        return Err(EngineError::NotEnoughPlayers(2));
    }
    let tallies = tally(players, rounds, &cfg.scoring, &idx);
    let points: Vec<i64> = tallies.iter().map(|t| t.points).collect();
    let byes: Vec<u32> = tallies.iter().map(|t| t.byes).collect();
    let mut rng = rng_for(cfg.seed, number, Purpose::SwissPairing);

    // Parejas como índices en `players`; `None` = BYE.
    let mut pairs: Vec<(usize, Option<usize>)> = Vec::with_capacity(active.len() / 2 + 1);
    let mut meetings: HashMap<(usize, usize), u32> = HashMap::new();
    if number == 1 {
        // Ronda 1 aleatoria; si son impares, el BYE al último tras barajar.
        let mut order = active.clone();
        order.shuffle(&mut rng);
        for c in order.chunks(2) {
            pairs.push((c[0], c.get(1).copied()));
        }
    } else {
        for m in rounds.iter().flat_map(|r| &r.matches) {
            if let Some(p2) = m.p2 {
                let (a, b) = (idx[&m.p1], idx[&p2]);
                *meetings.entry((a.min(b), a.max(b))).or_default() += 1;
            }
        }
        let costs = build_costs(&active, &points, &byes, &meetings, &mut rng)?;
        let mate =
            min_cost_perfect_matching(costs.len(), |i, j| Some(costs[i][j])).ok_or_else(|| {
                EngineError::InvalidState("no se encontró emparejamiento".to_string())
            })?;
        let m = active.len();
        for (i, &j) in mate.iter().enumerate().take(m) {
            if j >= m {
                pairs.push((active[i], None));
            } else if i < j {
                pairs.push((active[i], Some(active[j])));
            }
        }
    }

    let mut table_warnings = Vec::new();
    let matches = assign_tables(players, &points, &pairs, &mut rng, &mut table_warnings);
    // Avisos en el orden de las mesas, con p1/p2 tal como quedaron.
    let mut warnings = Vec::new();
    for m in &matches {
        let a = idx[&m.p1];
        match m.p2.map(|id| idx[&id]) {
            Some(b) if meetings.contains_key(&(a.min(b), a.max(b))) => {
                warnings.push(EngineWarning::ForcedRematch {
                    p1: m.p1,
                    p2: players[b].id,
                });
            }
            None if byes[a] > 0 => warnings.push(EngineWarning::RepeatedBye { player: m.p1 }),
            _ => {}
        }
    }
    warnings.extend(table_warnings);
    Ok(PairingOutcome {
        round: Round { number, matches },
        warnings,
    })
}

/// Rango exclusivo del ruido por arista.
const NOISE: i64 = 100;
/// Máximo costo de arista admitido (deja margen al emparejamiento).
const MAX_EDGE_COST: i128 = 1 << 56;

/// Matriz de costos (nodos = activos, más un nodo BYE al final si son impares).
///
/// Escalas (P = número de parejas, todas calculadas en `i128`):
/// - ruido ∈ [0, 100) por arista → suma < 100·P;
/// - `s_pts` = max(1000, 100·P): (Δpuntos/g)² × `s_pts`, con g = mcd de las
///   diferencias de puntos (no cambia el óptimo y reduce magnitudes);
/// - `s_bye_group` > suma máxima de los niveles anteriores; costo del BYE =
///   índice del grupo de puntos del jugador (0 = el más bajo) × `s_bye_group`;
/// - `s_repeat_bye` > máximo de todo lo anterior, × BYE previos del jugador;
/// - `s_rematch` > máximo de todo lo anterior, × veces que ya se enfrentaron.
fn build_costs(
    active: &[usize],
    points: &[i64],
    byes: &[u32],
    meetings: &HashMap<(usize, usize), u32>,
    rng: &mut impl Rng,
) -> EngineResult<Vec<Vec<i64>>> {
    let m = active.len();
    let nodes = m + m % 2;
    let p = (nodes / 2) as i128;
    let rounds_bound = i128::from(byes.iter().copied().max().unwrap_or(0))
        .max(i128::from(meetings.values().copied().max().unwrap_or(0)));

    let min_pts = active.iter().map(|&i| points[i]).min().unwrap_or(0);
    let g = active
        .iter()
        .fold(0i64, |g, &i| gcd(g, points[i] - min_pts))
        .max(1);
    let q: Vec<i128> = active
        .iter()
        .map(|&i| i128::from((points[i] - min_pts) / g))
        .collect();
    let qmax = q.iter().copied().max().unwrap_or(0);

    let mut distinct: Vec<i64> = active.iter().map(|&i| points[i]).collect();
    distinct.sort_unstable();
    distinct.dedup();
    let group = |i: usize| distinct.partition_point(|&x| x < points[i]) as i128;
    let groups = distinct.len() as i128;

    let noise_total = (NOISE - 1) as i128 * p;
    let s_pts = (NOISE as i128 * p).max(1000);
    let lvl_pts = p * qmax * qmax * s_pts + noise_total;
    let s_bye_group = lvl_pts + 1;
    let lvl_bye_group = (groups - 1).max(0) * s_bye_group + lvl_pts;
    let s_repeat_bye = lvl_bye_group + 1;
    let lvl_repeat_bye = rounds_bound * s_repeat_bye + lvl_bye_group;
    let s_rematch = lvl_repeat_bye + 1;
    let worst = rounds_bound * s_rematch + lvl_repeat_bye;
    if worst > MAX_EDGE_COST {
        return Err(EngineError::InvalidState(
            "los puntos configurados son demasiado grandes para emparejar".to_string(),
        ));
    }

    let mut c = vec![vec![0i64; nodes]; nodes];
    for i in 0..nodes {
        for j in (i + 1)..nodes {
            let noise = i128::from(rng.gen_range(0..NOISE));
            let v = if j < m {
                let (a, b) = (active[i], active[j]);
                let met = i128::from(meetings.get(&(a.min(b), a.max(b))).copied().unwrap_or(0));
                let d = q[i] - q[j];
                met * s_rematch + d * d * s_pts + noise
            } else {
                // Nodo BYE.
                let a = active[i];
                i128::from(byes[a]) * s_repeat_bye + group(a) * s_bye_group + noise
            };
            // Cabe en i64 porque v ≤ worst ≤ 2^56.
            c[i][j] = v as i64;
            c[j][i] = v as i64;
        }
    }
    Ok(c)
}

fn gcd(a: i64, b: i64) -> i64 {
    let (mut a, mut b) = (a.abs(), b.abs());
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

/// Ordena las partidas y asigna mesas.
///
/// - Mesa 1 = mayor suma de puntos; luego mejor puntaje individual; los
///   empates se deciden con la semilla.
/// - `p1` es el de más puntos (empate → semilla).
/// - Mesa fija (`Player::fixed_table`, accesibilidad): se respeta si no choca
///   con otra; las partidas mejor ubicadas tienen prioridad. Si los dos
///   jugadores de una partida piden mesas distintas, gana la de `p1`. Una mesa
///   fija puede ser mayor que el número de partidas (es una mesa física);
///   las demás ocupan los números libres desde 1. `Some(0)` no es una mesa
///   válida y se ignora con aviso. Para un BYE no aplica.
/// - Los BYE van al final con mesa 0 y resultado `Bye`; el resto `Pending`.
fn assign_tables(
    players: &[Player],
    points: &[i64],
    pairs: &[(usize, Option<usize>)],
    rng: &mut impl Rng,
    warnings: &mut Vec<EngineWarning>,
) -> Vec<Match> {
    let mut real: Vec<(usize, usize, u64)> = Vec::new();
    let mut bye_players = Vec::new();
    for &(a, b) in pairs {
        match b {
            None => bye_players.push(a),
            Some(b) => {
                let (p1, p2) = match points[a].cmp(&points[b]) {
                    std::cmp::Ordering::Greater => (a, b),
                    std::cmp::Ordering::Less => (b, a),
                    std::cmp::Ordering::Equal => {
                        if rng.gen_bool(0.5) {
                            (a, b)
                        } else {
                            (b, a)
                        }
                    }
                };
                real.push((p1, p2, rng.r#gen()));
            }
        }
    }
    real.sort_by(|x, y| {
        let (sx, sy) = (points[x.0] + points[x.1], points[y.0] + points[y.1]);
        sy.cmp(&sx)
            .then(points[y.0].cmp(&points[x.0]))
            .then(x.2.cmp(&y.2))
    });

    // Mesas fijas en orden de prioridad.
    let mut fixed: Vec<Option<u32>> = vec![None; real.len()];
    let mut taken = std::collections::HashSet::new();
    for (k, &(p1, p2, _)) in real.iter().enumerate() {
        for pl in [p1, p2] {
            let Some(t) = players[pl].fixed_table else {
                continue;
            };
            if fixed[k].is_none() && t > 0 && taken.insert(t) {
                fixed[k] = Some(t);
            } else if fixed[k] != Some(t) {
                warnings.push(EngineWarning::FixedTableIgnored {
                    player: players[pl].id,
                    table: t,
                });
            }
        }
    }
    let mut next = 1u32;
    let mut matches = Vec::with_capacity(real.len() + bye_players.len());
    for (k, &(p1, p2, _)) in real.iter().enumerate() {
        let table = match fixed[k] {
            Some(t) => t,
            None => {
                while taken.contains(&next) {
                    next += 1;
                }
                next += 1;
                next - 1
            }
        };
        matches.push(Match {
            table,
            p1: players[p1].id,
            p2: Some(players[p2].id),
            result: MatchResult::Pending,
            games: None,
        });
    }
    matches.sort_by_key(|m| m.table);
    for a in bye_players {
        matches.push(Match {
            table: 0,
            p1: players[a].id,
            p2: None,
            result: MatchResult::Bye,
            games: None,
        });
    }
    matches
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rondas_sugeridas() {
        let cases = [
            (0, 0),
            (1, 0),
            (2, 2),
            (3, 2),
            (4, 3),
            (8, 3),
            (9, 4),
            (16, 4),
            (17, 5),
            (32, 5),
            (33, 6),
            (64, 6),
            (65, 7),
            (128, 7),
            (129, 8),
            (226, 8),
            (256, 8),
            (257, 9),
            (2048, 11),
            (2049, 12),
            (100_000, 12),
        ];
        for (n, r) in cases {
            assert_eq!(suggested_rounds(n), r, "n = {n}");
        }
    }

    #[test]
    fn top_cut_sugerido() {
        for (n, c) in [
            (0, 0),
            (8, 0),
            (9, 4),
            (16, 4),
            (17, 8),
            (32, 8),
            (33, 8),
            (500, 8),
        ] {
            assert_eq!(suggested_top_cut(n), c, "n = {n}");
        }
    }

    #[test]
    fn mcd() {
        assert_eq!(gcd(0, 6), 6);
        assert_eq!(gcd(9, 6), 3);
        assert_eq!(gcd(-4, 6), 2);
    }
}
