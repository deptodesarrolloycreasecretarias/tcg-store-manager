//! Top cut: pasa de la clasificación del suizo a las siembras de la
//! eliminación directa. Contrato en `docs/MOTOR_TORNEOS.md`, sección B.3.

use std::collections::HashMap;

use super::types::{
    EngineError, EngineResult, EngineWarning, Player, PlayerId, StandingRow, Standings,
};

/// Tamaños de corte admitidos.
pub const VALID_CUTS: [usize; 5] = [2, 4, 8, 16, 32];

/// Toma los primeros `cut` de la clasificación (sin retirados) como siembras
/// `1..=cut`, con `Player.seed` asignado.
///
/// Si un empate total cruza el corte (el `rank` del puesto `cut` es igual al
/// del `cut + 1`, ambos entre no retirados) devuelve
/// `Ok((sembrados, Some(EngineWarning::TieAtCut)))` con **todos** los
/// jugadores no retirados que comparten esa posición, y el organizador decide.
///
/// Errores: `cut` fuera de 2, 4, 8, 16, 32 → `InvalidState`; menos de `cut`
/// jugadores no retirados → `NotEnoughPlayers`; fila de clasificación con un
/// jugador que no está en `players` → `UnknownPlayer`.
pub fn seeds_from_standings(
    standings: &Standings,
    players: &[Player],
    cut: usize,
) -> EngineResult<(Vec<Player>, Option<EngineWarning>)> {
    if !VALID_CUTS.contains(&cut) {
        return Err(EngineError::InvalidState(format!(
            "el corte debe ser 2, 4, 8, 16 o 32 (se pidió {cut})"
        )));
    }
    let by_id: HashMap<PlayerId, &Player> = players.iter().map(|p| (p.id, p)).collect();

    // Orden estable por posición (las filas ya deberían venir ordenadas).
    let mut rows: Vec<&StandingRow> = standings.rows.iter().collect();
    rows.sort_by_key(|r| r.rank);

    let mut eligible: Vec<(&StandingRow, &Player)> = Vec::with_capacity(rows.len());
    for row in rows {
        let player = by_id
            .get(&row.player_id)
            .ok_or(EngineError::UnknownPlayer(row.player_id))?;
        if row.dropped || player.dropped_after_round.is_some() {
            continue;
        }
        eligible.push((row, player));
    }
    if eligible.len() < cut {
        return Err(EngineError::NotEnoughPlayers(cut));
    }

    let seeded: Vec<Player> = eligible[..cut]
        .iter()
        .enumerate()
        .map(|(i, (_, p))| Player {
            seed: Some(i as u32 + 1),
            ..(*p).clone()
        })
        .collect();

    let warning = eligible.get(cut).and_then(|(next, _)| {
        let last_rank = eligible[cut - 1].0.rank;
        (next.rank == last_rank).then(|| EngineWarning::TieAtCut {
            rank: last_rank,
            players: eligible
                .iter()
                .filter(|(r, _)| r.rank == last_rank)
                .map(|(r, _)| r.player_id)
                .collect(),
        })
    });

    Ok((seeded, warning))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: PlayerId, rank: u32) -> StandingRow {
        StandingRow {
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
            dropped: false,
        }
    }

    #[test]
    fn corte_invalido() {
        let ps: Vec<Player> = (1..=8).map(|i| Player::new(i, "x")).collect();
        let st = Standings {
            rows: (1..=8).map(|i| row(i, i as u32)).collect(),
        };
        for cut in [0, 1, 3, 6, 64] {
            assert!(matches!(
                seeds_from_standings(&st, &ps, cut),
                Err(EngineError::InvalidState(_))
            ));
        }
        assert_eq!(
            seeds_from_standings(&st, &ps, 16),
            Err(EngineError::NotEnoughPlayers(16))
        );
    }

    #[test]
    fn jugador_desconocido() {
        let ps: Vec<Player> = (1..=3).map(|i| Player::new(i, "x")).collect();
        let st = Standings {
            rows: (1..=4).map(|i| row(i, i as u32)).collect(),
        };
        assert_eq!(
            seeds_from_standings(&st, &ps, 2),
            Err(EngineError::UnknownPlayer(4))
        );
    }
}
