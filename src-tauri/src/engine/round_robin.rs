//! Todos contra todos (round robin) con el método del círculo.
//!
//! La clasificación se calcula con
//! [`compute_standings`](super::standings::compute_standings); el preset
//! recomendado es [`round_robin_tiebreak`]: enfrentamiento directo (solo si
//! todos los empatados jugaron entre sí, lo que en todos contra todos siempre
//! ocurre al terminar), luego GW% y OMW%.

use rand::seq::SliceRandom;

use super::rng::{Purpose, rng_for};
use super::types::*;

/// Orden de desempate recomendado para todos contra todos.
pub const ROUND_ROBIN_TIEBREAK: [Tiebreaker; 3] =
    [Tiebreaker::HeadToHead, Tiebreaker::Gw, Tiebreaker::Omw];

/// `TiebreakConfig` completo para todos contra todos: [`ROUND_ROBIN_TIEBREAK`],
/// MW% por puntos de partida con piso 33 % (MTR) y enfrentamiento directo
/// `AllPlayedEachOther`. (`TiebreakConfig` contiene un `Vec`, por eso es una
/// función y no una constante.)
pub fn round_robin_tiebreak() -> TiebreakConfig {
    TiebreakConfig {
        order: ROUND_ROBIN_TIEBREAK.to_vec(),
        mw_mode: MwMode::MatchPoints,
        mw_floor: Some(0.33),
        mw_cap: Some(1.0),
        dropped_mw_cap: None,
        round_to_tenth_percent: false,
        head_to_head: HeadToHeadMode::AllPlayedEachOther,
    }
}

/// Calendario completo, método del círculo. n impar → un BYE por ronda.
/// Rondas = n−1 (par) o n (impar). Orden de jugadores barajado con la semilla
/// (`rng_for(seed, 0, RoundRobin)`).
///
/// Se calendariza a **todos** los jugadores recibidos (el llamador decide
/// quién participa). Mesas 1..k en cada ronda; el BYE al final con mesa 0 y
/// resultado `Bye`; el resto `Pending`. El jugador fijo del círculo alterna
/// de lado (p1/p2) en cada ronda.
pub fn schedule(players: &[Player], seed: u64) -> EngineResult<Vec<Round>> {
    let mut seen = std::collections::HashSet::new();
    for p in players {
        if !seen.insert(p.id) {
            return Err(EngineError::DuplicatePlayer(p.id));
        }
    }
    if players.len() < 2 {
        return Err(EngineError::NotEnoughPlayers(2));
    }
    let mut ring: Vec<Option<PlayerId>> = players.iter().map(|p| Some(p.id)).collect();
    ring.shuffle(&mut rng_for(seed, 0, Purpose::RoundRobin));
    if ring.len() % 2 == 1 {
        ring.push(None);
    }
    let m = ring.len();
    let mut rounds = Vec::with_capacity(m - 1);
    for r in 0..m - 1 {
        let mut matches = Vec::with_capacity(m / 2);
        let mut bye = None;
        let mut table = 0u32;
        for i in 0..m / 2 {
            let (mut a, mut b) = (ring[i], ring[m - 1 - i]);
            if i == 0 && r % 2 == 1 {
                std::mem::swap(&mut a, &mut b);
            }
            match (a, b) {
                (Some(a), Some(b)) => {
                    table += 1;
                    matches.push(Match {
                        table,
                        p1: a,
                        p2: Some(b),
                        result: MatchResult::Pending,
                        games: None,
                    });
                }
                (Some(x), None) | (None, Some(x)) => bye = Some(x),
                (None, None) => {}
            }
        }
        if let Some(x) = bye {
            matches.push(Match {
                table: 0,
                p1: x,
                p2: None,
                result: MatchResult::Bye,
                games: None,
            });
        }
        rounds.push(Round {
            number: (r + 1) as u32,
            matches,
        });
        // Rotación: el primero queda fijo, el resto gira una posición.
        ring[1..].rotate_right(1);
    }
    Ok(rounds)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errores() {
        assert_eq!(
            schedule(&[Player::new(1, "a")], 1),
            Err(EngineError::NotEnoughPlayers(2))
        );
        assert_eq!(
            schedule(&[Player::new(1, "a"), Player::new(1, "b")], 1),
            Err(EngineError::DuplicatePlayer(1))
        );
    }
}
