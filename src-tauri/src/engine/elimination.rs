//! Eliminación directa y doble eliminación.
//!
//! Contrato en `docs/MOTOR_TORNEOS.md`, sección B.
//!
//! Modelo:
//! - El bracket mide la siguiente potencia de 2 (`N`). Los huecos son BYE y
//!   les tocan a los mejores sembrados (siembra estándar recursiva: 1 y 2 solo
//!   pueden verse en la final).
//! - Cada partida guarda de dónde vienen sus jugadores (`Slot`) y los
//!   jugadores ya resueltos (`p1`, `p2`). Los ids están en orden topológico:
//!   una partida solo depende de partidas con id menor.
//! - Los BYE solo nacen en la ronda 1 del bracket de ganadores y se propagan
//!   **al construir el bracket**: el "perdedor" de una partida con BYE es un
//!   `Slot::Bye` en el bracket de perdedores, y las partidas que quedarían con
//!   dos huecos se eliminan (no hay partidas vacías). Una partida con un solo
//!   hueco se resuelve sola (`result = Bye`) en cuanto se conoce al otro
//!   jugador; nunca es jugable.

use std::collections::{HashMap, VecDeque};

use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};

use super::rng::{Purpose, rng_for};
use super::types::{EngineError, EngineResult, GameScore, MatchResult, Player, PlayerId};

/// Formato de eliminación.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum EliminationFormat {
    Single,
    Double,
}

/// Lado del bracket al que pertenece una partida.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BracketSide {
    Winners,
    Losers,
    GrandFinal,
    GrandFinalReset,
    ThirdPlace,
}

/// Origen de un jugador dentro de una partida.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Slot {
    /// Jugador sembrado (1-based).
    #[serde(rename_all = "camelCase")]
    Seed { seed: u32 },
    /// Ganador de otra partida.
    #[serde(rename_all = "camelCase")]
    WinnerOf { match_id: u32 },
    /// Perdedor de otra partida.
    #[serde(rename_all = "camelCase")]
    LoserOf { match_id: u32 },
    /// Hueco vacío (avanza el otro jugador).
    Bye,
}

/// Una partida del bracket.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BracketMatch {
    /// Único, 1-based, orden de juego sugerido.
    pub id: u32,
    pub side: BracketSide,
    /// 1-based dentro de su lado.
    pub round: u32,
    /// 0-based dentro de la ronda (para dibujar).
    pub position: u32,
    pub slot1: Slot,
    pub slot2: Slot,
    /// Resueltos cuando se conocen.
    pub p1: Option<PlayerId>,
    pub p2: Option<PlayerId>,
    /// Solo `Pending`, `P1Win`, `P2Win` o `Bye` (avance automático; en la gran
    /// final de reset, `Bye` sin jugadores significa "no se jugó").
    pub result: MatchResult,
    #[serde(default)]
    pub games: Option<GameScore>,
    pub label: String,
}

/// Bracket completo de eliminación.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bracket {
    pub format: EliminationFormat,
    /// `seeds[0]` = siembra 1.
    pub seeds: Vec<PlayerId>,
    pub matches: Vec<BracketMatch>,
    /// Si existe el partido por el 3.er lugar (solo single con 4+ lugares).
    pub third_place_match: bool,
    /// Si existe la gran final de reset (solo double).
    pub grand_final_reset: bool,
}

/// Cómo se asignan las siembras.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SeedingMode {
    /// `Player.seed` (menor = mejor; sin siembra al final) y luego el orden de la lista.
    #[default]
    Given,
    /// Aleatorio con `rng_for(seed, 0, RandomSeeding)`.
    Random,
}

/// Opciones para generar un bracket.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EliminationOptions {
    pub third_place_match: bool,
    pub grand_final_reset: bool,
    pub seed: u64,
    pub seeding: SeedingMode,
}

/// Orden estándar de siembras en la ronda 1 para un bracket de `size`
/// lugares (potencia de 2). Las partidas son los pares consecutivos:
/// para 8 → `[1, 8, 4, 5, 2, 7, 3, 6]` (1v8, 4v5, 2v7, 3v6).
///
/// Construcción recursiva: cada siembra `s` del bracket de `m` lugares se
/// convierte en la partida `s` contra `2m + 1 − s`.
pub fn standard_seed_order(size: u32) -> Vec<u32> {
    let mut order = vec![1u32];
    let mut m = 1u32;
    while m < size.max(1) {
        m *= 2;
        order = order.iter().flat_map(|&s| [s, m + 1 - s]).collect();
    }
    order
}

/// Genera un bracket de eliminación directa (mínimo 2 jugadores).
pub fn single_elimination(players: &[Player], opts: &EliminationOptions) -> EngineResult<Bracket> {
    build(players, opts, EliminationFormat::Single)
}

/// Genera un bracket de doble eliminación (mínimo 3 jugadores).
pub fn double_elimination(players: &[Player], opts: &EliminationOptions) -> EngineResult<Bracket> {
    build(players, opts, EliminationFormat::Double)
}

/// Registra un resultado (`P1Win`/`P2Win`; empates → `InvalidResult`),
/// propaga ganadores y perdedores y resuelve los BYE automáticos en cadena.
///
/// Corregir un resultado ya registrado se permite solo si ninguna partida
/// que dependa de él (directa o indirectamente) tiene ya un resultado jugado;
/// las que se habían resuelto solas por BYE se recalculan. Si no, `InvalidState`.
///
/// Si se da `games`, el marcador debe coincidir con el ganador.
pub fn report(
    bracket: &mut Bracket,
    match_id: u32,
    result: MatchResult,
    games: Option<GameScore>,
) -> EngineResult<()> {
    if !matches!(result, MatchResult::P1Win | MatchResult::P2Win) {
        return Err(EngineError::InvalidResult(
            "en eliminación solo se admite victoria de un jugador (sin empates ni derrotas dobles)"
                .into(),
        ));
    }
    if let Some(g) = games {
        let ok = match result {
            MatchResult::P1Win => g.p1 > g.p2,
            _ => g.p2 > g.p1,
        };
        if !ok {
            return Err(EngineError::InvalidResult(
                "el marcador no coincide con el ganador".into(),
            ));
        }
    }
    validate_structure(bracket)?;
    let idx = index_of(bracket, match_id)
        .ok_or_else(|| EngineError::InvalidState(format!("no existe la partida {match_id}")))?;
    let m = &bracket.matches[idx];
    match m.result {
        MatchResult::Bye => {
            return Err(EngineError::InvalidState(format!(
                "la partida {match_id} se resolvió automáticamente (BYE)"
            )));
        }
        MatchResult::Draw | MatchResult::DoubleLoss => {
            return Err(EngineError::InvalidState(format!(
                "la partida {match_id} tiene un resultado inválido"
            )));
        }
        _ => {}
    }
    if m.p1.is_none() || m.p2.is_none() {
        return Err(EngineError::InvalidState(format!(
            "la partida {match_id} aún no tiene a sus dos jugadores"
        )));
    }

    if m.result.is_final() {
        // Corrección: nada de lo que depende de esta partida puede estar jugado.
        let desc = descendants(bracket, match_id);
        if let Some(&played) = desc.iter().find(|&&i| {
            matches!(
                bracket.matches[i].result,
                MatchResult::P1Win | MatchResult::P2Win
            )
        }) {
            return Err(EngineError::InvalidState(format!(
                "no se puede corregir la partida {match_id}: ya se jugó la partida {}",
                bracket.matches[played].id
            )));
        }
        for i in desc {
            let d = &mut bracket.matches[i];
            d.result = MatchResult::Pending;
            d.games = None;
            d.p1 = None;
            d.p2 = None;
        }
    }

    let m = &mut bracket.matches[idx];
    m.result = result;
    m.games = games;
    resolve(bracket);
    Ok(())
}

/// Partidas listas para jugarse (ambos jugadores conocidos y `Pending`).
pub fn playable(bracket: &Bracket) -> Vec<&BracketMatch> {
    bracket
        .matches
        .iter()
        .filter(|m| m.result == MatchResult::Pending && m.p1.is_some() && m.p2.is_some())
        .collect()
}

/// ¿Ya no queda ninguna partida pendiente?
pub fn is_complete(bracket: &Bracket) -> bool {
    !bracket.matches.is_empty() && bracket.matches.iter().all(|m| m.result.is_final())
}

/// Posiciones finales, en orden de siembra. Empates por ronda de eliminación:
/// - single: 1, 2, 3 y 4 (con partido por el 3.º) o 3-3, 5-5-5-5, 9…
/// - double: 1, 2, 3, 4, 5-5, 7-7, 9-9-9-9, 13…
///
/// Con BYE, la posición de quien cae en una ronda es 1 + el número de
/// jugadores que terminan por encima (las partidas resueltas por BYE no
/// eliminan a nadie). Los jugadores aún vivos quedan con `None`.
pub fn placements(bracket: &Bracket) -> Vec<(PlayerId, Option<u32>)> {
    // Partidas "reales" (sin hueco estructural) por lado y ronda.
    let mut real: HashMap<(BracketSide, u32), u32> = HashMap::new();
    for m in &bracket.matches {
        if m.slot1 != Slot::Bye && m.slot2 != Slot::Bye {
            *real.entry((m.side, m.round)).or_default() += 1;
        }
    }
    let real_after = |side: BracketSide, round: u32| -> u32 {
        real.iter()
            .filter(|((s, r), _)| *s == side && *r > round)
            .map(|(_, c)| *c)
            .sum()
    };
    let wb_rounds = bracket
        .matches
        .iter()
        .filter(|m| m.side == BracketSide::Winners)
        .map(|m| m.round)
        .max();
    let has_reset = bracket
        .matches
        .iter()
        .any(|m| m.side == BracketSide::GrandFinalReset);

    let mut rank: HashMap<PlayerId, u32> = HashMap::new();
    for m in &bracket.matches {
        let (winner, loser) = match (m.result, m.p1, m.p2) {
            (MatchResult::P1Win, Some(a), Some(b)) => (a, b),
            (MatchResult::P2Win, Some(a), Some(b)) => (b, a),
            (MatchResult::Bye, a, b) => {
                // Solo el 3.er lugar puede otorgar posición por BYE.
                if m.side == BracketSide::ThirdPlace
                    && let Some(w) = a.or(b)
                {
                    rank.insert(w, 3);
                }
                continue;
            }
            _ => continue,
        };
        match (bracket.format, m.side) {
            (EliminationFormat::Single, BracketSide::Winners) => {
                let last = wb_rounds.unwrap_or(m.round);
                if m.round == last {
                    rank.insert(winner, 1);
                    rank.insert(loser, 2);
                } else if !(bracket.third_place_match && m.round + 1 == last) {
                    rank.insert(loser, 2 + real_after(BracketSide::Winners, m.round));
                }
            }
            (EliminationFormat::Double, BracketSide::Winners) => {}
            (_, BracketSide::Losers) => {
                rank.insert(loser, 3 + real_after(BracketSide::Losers, m.round));
            }
            (_, BracketSide::ThirdPlace) => {
                rank.insert(winner, 3);
                rank.insert(loser, 4);
            }
            (_, BracketSide::GrandFinal) => {
                if m.result == MatchResult::P1Win || !has_reset {
                    rank.insert(winner, 1);
                    rank.insert(loser, 2);
                }
            }
            (_, BracketSide::GrandFinalReset) => {
                rank.insert(winner, 1);
                rank.insert(loser, 2);
            }
        }
    }
    bracket
        .seeds
        .iter()
        .map(|&p| (p, rank.get(&p).copied()))
        .collect()
}

// ---------------------------------------------------------------------------
// Construcción
// ---------------------------------------------------------------------------

/// Partida en construcción; las referencias son índices en el vector.
struct Proto {
    side: BracketSide,
    round: u32,
    position: u32,
    slot1: Slot,
    slot2: Slot,
    label: String,
}

fn ordered_seeds(players: &[Player], opts: &EliminationOptions) -> EngineResult<Vec<PlayerId>> {
    let mut seen = std::collections::HashSet::new();
    for p in players {
        if !seen.insert(p.id) {
            return Err(EngineError::DuplicatePlayer(p.id));
        }
    }
    let mut list: Vec<&Player> = players.iter().collect();
    match opts.seeding {
        SeedingMode::Given => list.sort_by_key(|p| p.seed.unwrap_or(u32::MAX)),
        SeedingMode::Random => list.shuffle(&mut rng_for(opts.seed, 0, Purpose::RandomSeeding)),
    }
    Ok(list.into_iter().map(|p| p.id).collect())
}

fn wb_label(format: EliminationFormat, round: u32, rounds: u32) -> String {
    let from_end = rounds - round;
    match format {
        EliminationFormat::Single => match from_end {
            0 => "Final".into(),
            1 => "Semifinal".into(),
            2 => "Cuartos de final".into(),
            3 => "Octavos de final".into(),
            _ => format!("Ronda {round}"),
        },
        EliminationFormat::Double => {
            if from_end == 0 {
                "Final de ganadores".into()
            } else {
                format!("Ronda {round}")
            }
        }
    }
}

fn lb_label(round: u32, rounds: u32) -> String {
    if round == rounds {
        "Final de perdedores".into()
    } else {
        format!("Ronda {round} de perdedores")
    }
}

fn build(
    players: &[Player],
    opts: &EliminationOptions,
    format: EliminationFormat,
) -> EngineResult<Bracket> {
    let min = match format {
        EliminationFormat::Single => 2,
        EliminationFormat::Double => 3,
    };
    if players.len() < min {
        return Err(EngineError::NotEnoughPlayers(min));
    }
    let seeds = ordered_seeds(players, opts)?;
    let n = u32::try_from(seeds.len())
        .map_err(|_| EngineError::InvalidState("demasiados jugadores".into()))?;
    if n > 1 << 16 {
        return Err(EngineError::InvalidState("demasiados jugadores".into()));
    }
    let size = n.next_power_of_two();
    let k = size.trailing_zeros(); // rondas del bracket de ganadores

    let mut protos: Vec<Proto> = Vec::new();
    // Agrega una partida y devuelve su índice.
    fn push(
        protos: &mut Vec<Proto>,
        side: BracketSide,
        round: u32,
        position: u32,
        slot1: Slot,
        slot2: Slot,
        label: String,
    ) -> u32 {
        protos.push(Proto {
            side,
            round,
            position,
            slot1,
            slot2,
            label,
        });
        (protos.len() - 1) as u32
    }
    // Mientras se construye, `match_id` de los slots guarda el índice en `protos`.
    let w = |i: u32| Slot::WinnerOf { match_id: i };
    let l = |i: u32| Slot::LoserOf { match_id: i };

    let third_place = format == EliminationFormat::Single && opts.third_place_match && k >= 2;
    let reset = format == EliminationFormat::Double && opts.grand_final_reset;

    // Ronda 1 del bracket de ganadores.
    let order = standard_seed_order(size);
    let seed_slot = |s: u32| {
        if s <= n {
            Slot::Seed { seed: s }
        } else {
            Slot::Bye
        }
    };
    let mut wb: Vec<Vec<u32>> = vec![Vec::new(); k as usize + 1];
    for (p, pair) in order.chunks(2).enumerate() {
        let id = push(
            &mut protos,
            BracketSide::Winners,
            1,
            p as u32,
            seed_slot(pair[0]),
            seed_slot(pair[1]),
            wb_label(format, 1, k),
        );
        wb[1].push(id);
    }

    let lb_rounds = 2 * k - 2;
    let mut lb: Vec<Vec<u32>> = vec![Vec::new(); lb_rounds as usize + 1];

    for r in 2..=k {
        let count = (size >> r) as usize;
        if third_place && r == k {
            let sf = &wb[(k - 1) as usize];
            push(
                &mut protos,
                BracketSide::ThirdPlace,
                1,
                0,
                l(sf[0]),
                l(sf[1]),
                "Tercer lugar".into(),
            );
        }
        for p in 0..count {
            let prev = &wb[(r - 1) as usize];
            let id = push(
                &mut protos,
                BracketSide::Winners,
                r,
                p as u32,
                w(prev[2 * p]),
                w(prev[2 * p + 1]),
                wb_label(format, r, k),
            );
            wb[r as usize].push(id);
        }
        if format == EliminationFormat::Double {
            // Ronda impar de perdedores: 2r − 3.
            let lr = 2 * r - 3;
            for p in 0..count {
                let (s1, s2) = if lr == 1 {
                    (l(wb[1][2 * p]), l(wb[1][2 * p + 1]))
                } else {
                    let prev = &lb[(lr - 1) as usize];
                    (w(prev[2 * p]), w(prev[2 * p + 1]))
                };
                let id = push(
                    &mut protos,
                    BracketSide::Losers,
                    lr,
                    p as u32,
                    s1,
                    s2,
                    lb_label(lr, lb_rounds),
                );
                lb[lr as usize].push(id);
            }
            // Ronda par de perdedores: 2r − 2. Caen los perdedores de la ronda
            // r de ganadores en orden invertido (evita revanchas tempranas).
            let lr = 2 * r - 2;
            for p in 0..count {
                let s1 = w(lb[(lr - 1) as usize][p]);
                let s2 = l(wb[r as usize][count - 1 - p]);
                let id = push(
                    &mut protos,
                    BracketSide::Losers,
                    lr,
                    p as u32,
                    s1,
                    s2,
                    lb_label(lr, lb_rounds),
                );
                lb[lr as usize].push(id);
            }
        }
    }

    if format == EliminationFormat::Double {
        let gf = push(
            &mut protos,
            BracketSide::GrandFinal,
            1,
            0,
            w(wb[k as usize][0]),
            w(lb[lb_rounds as usize][0]),
            "Gran final".into(),
        );
        if reset {
            // p1 = campeón de ganadores (perdió la gran final), p2 = campeón de perdedores.
            push(
                &mut protos,
                BracketSide::GrandFinalReset,
                1,
                0,
                l(gf),
                w(gf),
                "Gran final (reset)".into(),
            );
        }
    }

    let matches = simplify(protos);
    let mut bracket = Bracket {
        format,
        seeds,
        matches,
        third_place_match: third_place,
        grand_final_reset: reset,
    };
    resolve(&mut bracket);
    Ok(bracket)
}

/// Propaga los BYE estructurales, elimina partidas con dos huecos y numera
/// las partidas restantes (1-based, conservando el orden).
fn simplify(mut protos: Vec<Proto>) -> Vec<BracketMatch> {
    let has_bye = |p: &Proto| p.slot1 == Slot::Bye || p.slot2 == Slot::Bye;
    let mut removed = vec![false; protos.len()];
    loop {
        let mut changed = false;
        for i in 0..protos.len() {
            if removed[i] {
                continue;
            }
            for which in 0..2 {
                let slot = if which == 0 {
                    protos[i].slot1
                } else {
                    protos[i].slot2
                };
                let becomes_bye = match slot {
                    Slot::WinnerOf { match_id } => removed[match_id as usize],
                    Slot::LoserOf { match_id } => {
                        removed[match_id as usize] || has_bye(&protos[match_id as usize])
                    }
                    _ => false,
                };
                if becomes_bye {
                    if which == 0 {
                        protos[i].slot1 = Slot::Bye;
                    } else {
                        protos[i].slot2 = Slot::Bye;
                    }
                    changed = true;
                }
            }
            if protos[i].slot1 == Slot::Bye && protos[i].slot2 == Slot::Bye {
                removed[i] = true;
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }

    let mut new_id = vec![0u32; protos.len()];
    let mut next = 1u32;
    for (i, r) in removed.iter().enumerate() {
        if !r {
            new_id[i] = next;
            next += 1;
        }
    }
    let remap = |s: Slot| match s {
        Slot::WinnerOf { match_id } => Slot::WinnerOf {
            match_id: new_id[match_id as usize],
        },
        Slot::LoserOf { match_id } => Slot::LoserOf {
            match_id: new_id[match_id as usize],
        },
        other => other,
    };
    protos
        .into_iter()
        .enumerate()
        .filter(|(i, _)| !removed[*i])
        .map(|(i, p)| BracketMatch {
            id: new_id[i],
            side: p.side,
            round: p.round,
            position: p.position,
            slot1: remap(p.slot1),
            slot2: remap(p.slot2),
            p1: None,
            p2: None,
            result: MatchResult::Pending,
            games: None,
            label: p.label,
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Resolución y propagación
// ---------------------------------------------------------------------------

/// Valor de un slot en el estado actual.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Val {
    Unknown,
    Empty,
    Player(PlayerId),
}

fn val_of(p: Option<PlayerId>) -> Val {
    p.map_or(Val::Empty, Val::Player)
}

/// (ganador, perdedor) de una partida.
fn outcome(m: &BracketMatch) -> (Val, Val) {
    match m.result {
        MatchResult::P1Win => (val_of(m.p1), val_of(m.p2)),
        MatchResult::P2Win => (val_of(m.p2), val_of(m.p1)),
        MatchResult::Bye => (val_of(m.p1.or(m.p2)), Val::Empty),
        _ => (Val::Unknown, Val::Unknown),
    }
}

fn index_of(bracket: &Bracket, id: u32) -> Option<usize> {
    // Normalmente id = índice + 1; si no, búsqueda lineal.
    let guess = (id as usize).checked_sub(1)?;
    if bracket.matches.get(guess).is_some_and(|m| m.id == id) {
        return Some(guess);
    }
    bracket.matches.iter().position(|m| m.id == id)
}

fn slot_val(bracket: &Bracket, slot: Slot) -> Val {
    match slot {
        Slot::Seed { seed } => (seed as usize)
            .checked_sub(1)
            .and_then(|i| bracket.seeds.get(i))
            .map_or(Val::Unknown, |&p| Val::Player(p)),
        Slot::WinnerOf { match_id } => {
            index_of(bracket, match_id).map_or(Val::Unknown, |i| outcome(&bracket.matches[i]).0)
        }
        Slot::LoserOf { match_id } => {
            index_of(bracket, match_id).map_or(Val::Unknown, |i| outcome(&bracket.matches[i]).1)
        }
        Slot::Bye => Val::Empty,
    }
}

fn as_player(v: Val) -> Option<PlayerId> {
    match v {
        Val::Player(p) => Some(p),
        _ => None,
    }
}

/// Recalcula jugadores de las partidas pendientes y resuelve los BYE en
/// cadena. Recorre en orden de id (topológico).
fn resolve(bracket: &mut Bracket) {
    for i in 0..bracket.matches.len() {
        if bracket.matches[i].result != MatchResult::Pending {
            continue;
        }
        let (s1, s2) = (bracket.matches[i].slot1, bracket.matches[i].slot2);
        // Reset de la gran final: no se juega si ganó el campeón de ganadores.
        if bracket.matches[i].side == BracketSide::GrandFinalReset {
            let gf_won_by_p1 = [s1, s2].iter().any(|s| match *s {
                Slot::WinnerOf { match_id } | Slot::LoserOf { match_id } => {
                    index_of(bracket, match_id)
                        .is_some_and(|j| bracket.matches[j].result == MatchResult::P1Win)
                }
                _ => false,
            });
            if gf_won_by_p1 {
                let m = &mut bracket.matches[i];
                m.p1 = None;
                m.p2 = None;
                m.result = MatchResult::Bye;
                continue;
            }
        }
        let v1 = slot_val(bracket, s1);
        let v2 = slot_val(bracket, s2);
        let m = &mut bracket.matches[i];
        m.p1 = as_player(v1);
        m.p2 = as_player(v2);
        if v1 != Val::Unknown && v2 != Val::Unknown && (v1 == Val::Empty || v2 == Val::Empty) {
            m.result = MatchResult::Bye;
        }
    }
}

/// Índices de todas las partidas que dependen (transitivamente) de `id`.
fn descendants(bracket: &Bracket, id: u32) -> Vec<usize> {
    let mut children: HashMap<u32, Vec<usize>> = HashMap::new();
    for (i, m) in bracket.matches.iter().enumerate() {
        for s in [m.slot1, m.slot2] {
            if let Slot::WinnerOf { match_id } | Slot::LoserOf { match_id } = s {
                children.entry(match_id).or_default().push(i);
            }
        }
    }
    let mut seen = vec![false; bracket.matches.len()];
    let mut out = Vec::new();
    let mut queue = VecDeque::from([id]);
    while let Some(cur) = queue.pop_front() {
        for &c in children.get(&cur).map(Vec::as_slice).unwrap_or(&[]) {
            if !seen[c] {
                seen[c] = true;
                out.push(c);
                queue.push_back(bracket.matches[c].id);
            }
        }
    }
    out
}

/// Comprobación mínima de un bracket que pudo venir de la BD: ids únicos y
/// referencias solo a partidas anteriores (orden topológico).
fn validate_structure(bracket: &Bracket) -> EngineResult<()> {
    let mut seen = std::collections::HashSet::new();
    for m in &bracket.matches {
        if !seen.insert(m.id) {
            return Err(EngineError::InvalidState(format!(
                "id de partida repetido: {}",
                m.id
            )));
        }
        for s in [m.slot1, m.slot2] {
            if let Slot::WinnerOf { match_id } | Slot::LoserOf { match_id } = s
                && !seen.contains(&match_id)
            {
                return Err(EngineError::InvalidState(format!(
                    "la partida {} depende de la partida {match_id}, que no existe o es posterior",
                    m.id
                )));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn players(n: usize) -> Vec<Player> {
        (1..=n)
            .map(|i| Player::new(i as PlayerId, format!("J{i}")))
            .collect()
    }

    #[test]
    fn orden_estandar() {
        assert_eq!(standard_seed_order(1), vec![1]);
        assert_eq!(standard_seed_order(2), vec![1, 2]);
        assert_eq!(standard_seed_order(4), vec![1, 4, 2, 3]);
        assert_eq!(standard_seed_order(8), vec![1, 8, 4, 5, 2, 7, 3, 6]);
    }

    #[test]
    fn ids_topologicos_y_consecutivos() {
        for n in 3..=40 {
            for reset in [false, true] {
                let opts = EliminationOptions {
                    grand_final_reset: reset,
                    third_place_match: true,
                    ..Default::default()
                };
                for b in [
                    single_elimination(&players(n), &opts).unwrap(),
                    double_elimination(&players(n), &opts).unwrap(),
                ] {
                    validate_structure(&b).unwrap();
                    for (i, m) in b.matches.iter().enumerate() {
                        assert_eq!(m.id as usize, i + 1);
                        assert!(
                            !(m.slot1 == Slot::Bye && m.slot2 == Slot::Bye),
                            "partida vacía"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn doble_sin_partidas_vacias_y_rondas_de_perdedores() {
        let b = double_elimination(&players(16), &EliminationOptions::default()).unwrap();
        let lb_max = b
            .matches
            .iter()
            .filter(|m| m.side == BracketSide::Losers)
            .map(|m| m.round)
            .max();
        assert_eq!(lb_max, Some(6)); // 2·log2(16) − 2
        // 5 jugadores en 8: LB R1 tiene una partida vacía que desaparece.
        let b = double_elimination(&players(5), &EliminationOptions::default()).unwrap();
        let lb1 = b
            .matches
            .iter()
            .filter(|m| m.side == BracketSide::Losers && m.round == 1)
            .count();
        assert_eq!(lb1, 1);
    }

    #[test]
    fn etiquetas() {
        assert_eq!(
            wb_label(EliminationFormat::Single, 1, 4),
            "Octavos de final"
        );
        assert_eq!(wb_label(EliminationFormat::Single, 1, 5), "Ronda 1");
        assert_eq!(
            wb_label(EliminationFormat::Double, 3, 3),
            "Final de ganadores"
        );
        assert_eq!(lb_label(4, 4), "Final de perdedores");
        assert_eq!(lb_label(2, 4), "Ronda 2 de perdedores");
    }

    #[test]
    fn rechaza_empates_y_duplicados() {
        let mut b = single_elimination(&players(4), &EliminationOptions::default()).unwrap();
        assert!(matches!(
            report(&mut b, 1, MatchResult::Draw, None),
            Err(EngineError::InvalidResult(_))
        ));
        let mut ps = players(3);
        ps[2].id = 1;
        assert_eq!(
            single_elimination(&ps, &EliminationOptions::default()),
            Err(EngineError::DuplicatePlayer(1))
        );
        assert_eq!(
            double_elimination(&players(2), &EliminationOptions::default()),
            Err(EngineError::NotEnoughPlayers(3))
        );
        assert_eq!(
            single_elimination(&players(1), &EliminationOptions::default()),
            Err(EngineError::NotEnoughPlayers(2))
        );
    }
}
