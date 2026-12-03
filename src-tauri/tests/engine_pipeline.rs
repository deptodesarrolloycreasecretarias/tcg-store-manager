//! Integración de las dos mitades del motor, como en un torneo real:
//! suizo (con retiros y empates) → clasificación → Top 8 → bracket → campeón.

use rand::Rng;
use std::collections::HashSet;
use tcg_store_manager_lib::engine::elimination::{
    EliminationOptions, SeedingMode, is_complete, placements, playable, report, single_elimination,
};
use tcg_store_manager_lib::engine::rng::{Purpose, rng_for};
use tcg_store_manager_lib::engine::standings::compute_standings;
use tcg_store_manager_lib::engine::swiss::{
    SwissConfig, pair_next_round, suggested_rounds, suggested_top_cut,
};
use tcg_store_manager_lib::engine::top_cut::seeds_from_standings;
use tcg_store_manager_lib::engine::*;

fn torneo_completo(preset: TiebreakPreset, seed: u64) {
    let n = 24;
    let mut players: Vec<Player> = (1..=n)
        .map(|i| Player::new(i, format!("Jugador {i}")))
        .collect();
    let cfg = SwissConfig {
        scoring: ScoringConfig::default(),
        tiebreak: TiebreakConfig::preset(preset),
        seed,
    };
    let total = suggested_rounds(n as usize);
    assert_eq!(total, 5);

    let mut rounds: Vec<Round> = Vec::new();
    for r in 1..=total {
        // Un jugador se retira tras la ronda 2.
        if r == 3 {
            players[23].dropped_after_round = Some(2);
        }
        let mut out = pair_next_round(&players, &rounds, &cfg).expect("emparejar");
        assert!(out.warnings.is_empty(), "ronda {r}: {:?}", out.warnings);
        let mut rng = rng_for(seed, r, Purpose::TieBreak);
        for m in &mut out.round.matches {
            if m.is_bye() {
                continue;
            }
            m.result = match rng.gen_range(0..10) {
                0 => MatchResult::Draw,
                1..=5 => MatchResult::P1Win,
                _ => MatchResult::P2Win,
            };
        }
        rounds.push(out.round);
    }

    // Sin revanchas en todo el suizo.
    let mut pares = HashSet::new();
    for r in &rounds {
        for m in &r.matches {
            if let Some(p2) = m.p2 {
                assert!(
                    pares.insert((m.p1.min(p2), m.p1.max(p2))),
                    "revancha {:?}",
                    (m.p1, p2)
                );
            }
        }
    }

    let standings =
        compute_standings(&players, &rounds, &cfg.scoring, &cfg.tiebreak).expect("clasificación");
    assert_eq!(standings.rows.len(), n as usize);
    // Ranks no decrecientes y con formato de competencia (1,2,2,4…).
    for (i, row) in standings.rows.iter().enumerate() {
        assert!(row.rank as usize <= i + 1);
        if i > 0 {
            assert!(row.rank >= standings.rows[i - 1].rank);
        }
    }

    let cut = suggested_top_cut(n as usize) as usize;
    assert_eq!(cut, 8);
    let (seeds, _tie) = seeds_from_standings(&standings, &players, cut).expect("top cut");
    assert_eq!(seeds.len(), 8);
    assert!(
        seeds.iter().all(|p| p.id != 24),
        "el retirado no entra al corte"
    );
    // La siembra 1 es el primero no retirado de la clasificación.
    let primero = standings
        .rows
        .iter()
        .find(|r| !r.dropped)
        .unwrap()
        .player_id;
    assert_eq!(seeds[0].id, primero);

    let opts = EliminationOptions {
        third_place_match: true,
        grand_final_reset: false,
        seed,
        seeding: SeedingMode::Given,
    };
    let mut bracket = single_elimination(&seeds, &opts).expect("bracket");
    // Cuartos: 1v8, 4v5, 2v7, 3v6.
    let cuartos: Vec<(PlayerId, PlayerId)> = playable(&bracket)
        .iter()
        .map(|m| (m.p1.unwrap(), m.p2.unwrap()))
        .collect();
    let s = |k: usize| seeds[k - 1].id;
    assert_eq!(
        cuartos,
        vec![(s(1), s(8)), (s(4), s(5)), (s(2), s(7)), (s(3), s(6))]
    );

    // Siempre gana el mejor sembrado.
    let pos = |id: PlayerId| seeds.iter().position(|p| p.id == id).unwrap();
    while !is_complete(&bracket) {
        let (id, res) = {
            let m = playable(&bracket)[0];
            let res = if pos(m.p1.unwrap()) < pos(m.p2.unwrap()) {
                MatchResult::P1Win
            } else {
                MatchResult::P2Win
            };
            (m.id, res)
        };
        let games = if res == MatchResult::P1Win {
            GameScore {
                p1: 2,
                p2: 0,
                draws: 0,
            }
        } else {
            GameScore {
                p1: 0,
                p2: 2,
                draws: 0,
            }
        };
        report(&mut bracket, id, res, Some(games)).expect("reportar");
    }
    let final_pos: std::collections::HashMap<_, _> = placements(&bracket).into_iter().collect();
    assert_eq!(final_pos[&s(1)], Some(1));
    assert_eq!(final_pos[&s(2)], Some(2));
    assert_eq!(final_pos[&s(3)], Some(3));
    assert_eq!(final_pos[&s(4)], Some(4));
    for k in 5..=8 {
        assert_eq!(final_pos[&s(k)], Some(5));
    }

    // Todo el estado se serializa y deserializa sin pérdida (para guardarlo en la BD).
    let json = serde_json::to_string(&(&players, &rounds, &bracket)).unwrap();
    let back: (
        Vec<Player>,
        Vec<Round>,
        tcg_store_manager_lib::engine::elimination::Bracket,
    ) = serde_json::from_str(&json).unwrap();
    assert_eq!(back.1, rounds);
    assert_eq!(back.2, bracket);
}

#[test]
fn suizo_a_top8_con_cada_preset() {
    for (i, preset) in [
        TiebreakPreset::Bandai,
        TiebreakPreset::Pokemon,
        TiebreakPreset::Konami,
        TiebreakPreset::Magic,
    ]
    .into_iter()
    .enumerate()
    {
        for seed in 0..5u64 {
            torneo_completo(preset, seed * 31 + i as u64);
        }
    }
}

#[test]
fn misma_semilla_mismo_torneo() {
    let players: Vec<Player> = (1..=13).map(|i| Player::new(i, format!("J{i}"))).collect();
    let cfg = SwissConfig {
        scoring: ScoringConfig::default(),
        tiebreak: TiebreakConfig::preset(TiebreakPreset::Bandai),
        seed: 2026,
    };
    let a = pair_next_round(&players, &[], &cfg).unwrap();
    let b = pair_next_round(&players, &[], &cfg).unwrap();
    assert_eq!(a.round, b.round);
}
