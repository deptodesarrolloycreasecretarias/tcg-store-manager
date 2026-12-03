//! Pruebas del motor de eliminación directa, doble eliminación y top cut
//! (docs/MOTOR_TORNEOS.md, sección B.4).

use std::collections::{HashMap, HashSet};

use proptest::prelude::*;
use rand::{Rng, SeedableRng};
use rand_chacha::ChaCha8Rng;
use tcg_store_manager_lib::engine::elimination::*;
use tcg_store_manager_lib::engine::top_cut::seeds_from_standings;
use tcg_store_manager_lib::engine::{
    EngineError, EngineWarning, GameScore, MatchResult, Player, PlayerId, StandingRow, Standings,
};

fn players(n: usize) -> Vec<Player> {
    (1..=n)
        .map(|i| Player::new(100 + i as PlayerId, format!("J{i}")))
        .collect()
}

fn opts() -> EliminationOptions {
    EliminationOptions::default()
}

/// Siembra (1-based) de un slot de ronda 1, o None si es BYE.
fn seed_of(s: Slot) -> Option<u32> {
    match s {
        Slot::Seed { seed } => Some(seed),
        Slot::Bye => None,
        other => panic!("slot inesperado en ronda 1: {other:?}"),
    }
}

fn round1(b: &Bracket) -> Vec<&BracketMatch> {
    let mut v: Vec<_> = b
        .matches
        .iter()
        .filter(|m| m.side == BracketSide::Winners && m.round == 1)
        .collect();
    v.sort_by_key(|m| m.position);
    v
}

fn get(b: &Bracket, id: u32) -> &BracketMatch {
    b.matches.iter().find(|m| m.id == id).expect("partida")
}

/// Nadie aparece en dos partidas jugables a la vez y ninguna jugable tiene huecos.
fn check_playable(b: &Bracket) {
    let mut seen = HashSet::new();
    for m in playable(b) {
        assert!(
            m.slot1 != Slot::Bye && m.slot2 != Slot::Bye,
            "partida jugable con hueco: {m:?}"
        );
        for p in [m.p1.unwrap(), m.p2.unwrap()] {
            assert!(seen.insert(p), "jugador {p} en dos partidas jugables");
        }
    }
}

fn rank_of(b: &Bracket, id: PlayerId) -> Option<u32> {
    placements(b)
        .into_iter()
        .find(|(p, _)| *p == id)
        .and_then(|(_, r)| r)
}

// ---------------------------------------------------------------------------
// Siembra y BYE
// ---------------------------------------------------------------------------

#[test]
fn orden_de_siembra_estandar() {
    let expected: [(usize, Vec<(u32, u32)>); 4] = [
        (2, vec![(1, 2)]),
        (4, vec![(1, 4), (2, 3)]),
        (8, vec![(1, 8), (4, 5), (2, 7), (3, 6)]),
        (
            16,
            vec![
                (1, 16),
                (8, 9),
                (4, 13),
                (5, 12),
                (2, 15),
                (7, 10),
                (3, 14),
                (6, 11),
            ],
        ),
    ];
    for (n, pairs) in expected {
        let b = single_elimination(&players(n), &opts()).unwrap();
        let got: Vec<_> = round1(&b)
            .iter()
            .map(|m| (seed_of(m.slot1).unwrap(), seed_of(m.slot2).unwrap()))
            .collect();
        assert_eq!(got, pairs, "N = {n}");
    }
    // N = 32: cada par suma 33 y, si todos ganan los favoritos, en cada
    // ronda siguen sumando 2^(k−r+1)+1 (1 y 2 solo en la final).
    for n in [2usize, 4, 8, 16, 32] {
        let mut b = single_elimination(&players(n), &opts()).unwrap();
        for m in round1(&b) {
            assert_eq!(
                seed_of(m.slot1).unwrap() + seed_of(m.slot2).unwrap(),
                n as u32 + 1
            );
        }
        let seed_idx: HashMap<PlayerId, u32> = b
            .seeds
            .iter()
            .enumerate()
            .map(|(i, &p)| (p, i as u32 + 1))
            .collect();
        // Gana siempre la mejor siembra.
        while let Some(m) = playable(&b).first().map(|m| (*m).clone()) {
            let (s1, s2) = (seed_idx[&m.p1.unwrap()], seed_idx[&m.p2.unwrap()]);
            let remaining = (n as u32) >> (m.round - 1);
            assert_eq!(s1 + s2, remaining + 1, "N = {n}, ronda {}", m.round);
            let r = if s1 < s2 {
                MatchResult::P1Win
            } else {
                MatchResult::P2Win
            };
            report(&mut b, m.id, r, None).unwrap();
        }
        let final_ = b.matches.iter().find(|m| m.label == "Final").unwrap();
        assert_eq!(
            (seed_idx[&final_.p1.unwrap()], seed_idx[&final_.p2.unwrap()]),
            (1, 2)
        );
    }
}

#[test]
fn byes_a_los_mejores_sembrados() {
    for n in [3usize, 5, 6, 7, 9, 13] {
        for double in [false, true] {
            let ps = players(n);
            let b = if double {
                double_elimination(&ps, &opts())
            } else {
                single_elimination(&ps, &opts())
            }
            .unwrap();
            let size = n.next_power_of_two();
            let byes = size - n;
            // Los BYE son las siembras n+1..size y enfrentan a las siembras 1..byes.
            let mut bye_seeds = Vec::new();
            for m in round1(&b) {
                match (seed_of(m.slot1), seed_of(m.slot2)) {
                    (Some(s), None) => {
                        bye_seeds.push(s);
                        assert_eq!(m.result, MatchResult::Bye);
                        assert_eq!(m.p1, Some(b.seeds[s as usize - 1]));
                        assert_eq!(m.p2, None);
                    }
                    (Some(_), Some(_)) => assert_eq!(m.result, MatchResult::Pending),
                    other => panic!("ronda 1 inválida {other:?}"),
                }
            }
            bye_seeds.sort();
            assert_eq!(bye_seeds, (1..=byes as u32).collect::<Vec<_>>(), "n = {n}");
            check_playable(&b);
            // Jugables iniciales: las de ronda 1 sin BYE y las de ronda 2 entre
            // dos sembrados con BYE.
            let r1 = playable(&b)
                .iter()
                .filter(|m| m.side == BracketSide::Winners && m.round == 1)
                .count();
            assert_eq!(r1, n - size / 2, "n = {n}");
            for m in playable(&b) {
                if m.round == 1 {
                    continue;
                }
                assert_eq!((m.side, m.round), (BracketSide::Winners, 2));
                for s in [m.slot1, m.slot2] {
                    let Slot::WinnerOf { match_id } = s else {
                        panic!()
                    };
                    assert_eq!(get(&b, match_id).result, MatchResult::Bye);
                }
            }
            // Los sembrados con BYE ya aparecen en la ronda 2 cuando su rival es conocido.
            for m in b
                .matches
                .iter()
                .filter(|m| m.side == BracketSide::Winners && m.round == 2)
            {
                for (slot, p) in [(m.slot1, m.p1), (m.slot2, m.p2)] {
                    if let Slot::WinnerOf { match_id } = slot
                        && get(&b, match_id).result == MatchResult::Bye
                    {
                        assert!(p.is_some());
                    }
                }
            }
        }
    }
}

#[test]
fn siembra_dada_y_aleatoria() {
    let mut ps = players(5);
    ps[4].seed = Some(1); // 105
    ps[0].seed = Some(2); // 101
    let b = single_elimination(&ps, &opts()).unwrap();
    assert_eq!(b.seeds, vec![105, 101, 102, 103, 104]);

    let o = EliminationOptions {
        seeding: SeedingMode::Random,
        seed: 7,
        ..opts()
    };
    let a = double_elimination(&players(12), &o).unwrap();
    let a2 = double_elimination(&players(12), &o).unwrap();
    assert_eq!(a, a2);
    let o8 = EliminationOptions { seed: 8, ..o };
    let c = double_elimination(&players(12), &o8).unwrap();
    assert_ne!(a.seeds, c.seeds);
    let mut sorted = a.seeds.clone();
    sorted.sort();
    assert_eq!(sorted, players(12).iter().map(|p| p.id).collect::<Vec<_>>());
}

#[test]
fn etiquetas_en_espanol() {
    let b = single_elimination(
        &players(16),
        &EliminationOptions {
            third_place_match: true,
            ..opts()
        },
    )
    .unwrap();
    let labels: HashSet<_> = b.matches.iter().map(|m| m.label.as_str()).collect();
    for l in [
        "Octavos de final",
        "Cuartos de final",
        "Semifinal",
        "Final",
        "Tercer lugar",
    ] {
        assert!(labels.contains(l), "{l}");
    }
    let b = single_elimination(&players(20), &opts()).unwrap();
    assert!(b.matches.iter().any(|m| m.label == "Ronda 1"));
    let b = double_elimination(
        &players(8),
        &EliminationOptions {
            grand_final_reset: true,
            ..opts()
        },
    )
    .unwrap();
    let labels: HashSet<_> = b.matches.iter().map(|m| m.label.as_str()).collect();
    for l in [
        "Ronda 1",
        "Ronda 2",
        "Final de ganadores",
        "Ronda 1 de perdedores",
        "Ronda 3 de perdedores",
        "Final de perdedores",
        "Gran final",
        "Gran final (reset)",
    ] {
        assert!(labels.contains(l), "{l}");
    }
}

#[test]
fn estructura_doble_8() {
    let b = double_elimination(
        &players(8),
        &EliminationOptions {
            grand_final_reset: true,
            ..opts()
        },
    )
    .unwrap();
    let count = |side, round| {
        b.matches
            .iter()
            .filter(|m| m.side == side && m.round == round)
            .count()
    };
    assert_eq!(
        (
            count(BracketSide::Winners, 1),
            count(BracketSide::Winners, 2),
            count(BracketSide::Winners, 3)
        ),
        (4, 2, 1)
    );
    let lb: Vec<_> = (1..=4).map(|r| count(BracketSide::Losers, r)).collect();
    assert_eq!(lb, vec![2, 2, 1, 1]);
    assert_eq!(count(BracketSide::GrandFinal, 1), 1);
    assert_eq!(count(BracketSide::GrandFinalReset, 1), 1);
    assert_eq!(b.matches.len(), 14 + 1);
    // Cruce: en la ronda 2 de perdedores, la posición 0 recibe al perdedor de
    // la posición 1 de la ronda 2 de ganadores (orden invertido).
    let wb2: Vec<_> = b
        .matches
        .iter()
        .filter(|m| m.side == BracketSide::Winners && m.round == 2)
        .collect();
    let lb2_0 = b
        .matches
        .iter()
        .find(|m| m.side == BracketSide::Losers && m.round == 2 && m.position == 0)
        .unwrap();
    let wb2_1 = wb2.iter().find(|m| m.position == 1).unwrap();
    assert_eq!(lb2_0.slot2, Slot::LoserOf { match_id: wb2_1.id });
}

// ---------------------------------------------------------------------------
// Simulación
// ---------------------------------------------------------------------------

struct SimStats {
    real: usize,
    losses: HashMap<PlayerId, u32>,
    champion: PlayerId,
}

/// Juega el bracket con resultados aleatorios verificando invariantes en
/// cada paso. Devuelve estadísticas.
fn simulate(b: &mut Bracket, rng: &mut ChaCha8Rng) -> SimStats {
    let mut losses: HashMap<PlayerId, u32> = b.seeds.iter().map(|&p| (p, 0)).collect();
    let mut real = 0;
    let mut guard = 0;
    loop {
        check_playable(b);
        let ready: Vec<BracketMatch> = playable(b).into_iter().cloned().collect();
        if ready.is_empty() {
            break;
        }
        // Elige una partida jugable cualquiera (orden de juego arbitrario).
        let m = &ready[rng.gen_range(0..ready.len())];
        let (p1, p2) = (m.p1.unwrap(), m.p2.unwrap());
        if b.format == EliminationFormat::Double {
            assert!(
                losses[&p1] < 2 && losses[&p2] < 2,
                "juega alguien con dos derrotas"
            );
        }
        let (r, loser) = if rng.gen_bool(0.5) {
            (MatchResult::P1Win, p2)
        } else {
            (MatchResult::P2Win, p1)
        };
        let games = if rng.gen_bool(0.3) {
            Some(if r == MatchResult::P1Win {
                GameScore {
                    p1: 2,
                    p2: 1,
                    draws: 0,
                }
            } else {
                GameScore {
                    p1: 0,
                    p2: 2,
                    draws: 0,
                }
            })
        } else {
            None
        };
        report(b, m.id, r, games).unwrap();
        *losses.get_mut(&loser).unwrap() += 1;
        real += 1;
        guard += 1;
        assert!(guard < 1000);
    }
    assert!(
        is_complete(b),
        "bracket sin partidas jugables pero incompleto"
    );
    let ranks = placements(b);
    let champion = ranks
        .iter()
        .find(|(_, r)| *r == Some(1))
        .map(|(p, _)| *p)
        .expect("campeón");
    SimStats {
        real,
        losses,
        champion,
    }
}

/// Las posiciones forman una clasificación de competencia (1, 2, 3, 3, 5…):
/// cada rango es 1 + número de jugadores estrictamente por encima.
fn check_competition_ranking(b: &Bracket) {
    let ranks: Vec<u32> = placements(b)
        .into_iter()
        .map(|(_, r)| r.expect("posición asignada"))
        .collect();
    assert_eq!(ranks.len(), b.seeds.len());
    for &r in &ranks {
        let above = ranks.iter().filter(|&&x| x < r).count() as u32;
        assert_eq!(r, above + 1, "posiciones {ranks:?}");
    }
    assert_eq!(ranks.iter().filter(|&&r| r == 1).count(), 1);
    assert_eq!(ranks.iter().filter(|&&r| r == 2).count(), 1);
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 400, ..ProptestConfig::default() })]

    #[test]
    fn single_aleatorio(n in 2usize..=64, seed in any::<u64>(), third in any::<bool>(), random_seeding in any::<bool>()) {
        let o = EliminationOptions {
            third_place_match: third,
            seed,
            seeding: if random_seeding { SeedingMode::Random } else { SeedingMode::Given },
            ..opts()
        };
        let mut b = single_elimination(&players(n), &o).unwrap();
        let mut rng = ChaCha8Rng::seed_from_u64(seed);
        let s = simulate(&mut b, &mut rng);
        let tp = b.third_place_match;
        prop_assert_eq!(tp, third && n >= 3);
        // n − 1 partidas reales (+1 por el 3.er lugar si hay 4+ jugadores reales en semifinales).
        let tp_real = b.matches.iter().any(|m| m.side == BracketSide::ThirdPlace && m.slot1 != Slot::Bye && m.slot2 != Slot::Bye);
        prop_assert_eq!(s.real, n - 1 + usize::from(tp_real));
        // Un campeón invicto; todos los demás pierden en la llave principal exactamente una vez.
        prop_assert_eq!(s.losses[&s.champion], 0);
        check_competition_ranking(&b);
        let ranks = placements(&b);
        let mut sorted: Vec<u32> = ranks.iter().map(|(_, r)| r.unwrap()).collect();
        sorted.sort();
        if n.is_power_of_two() && n >= 4 {
            let mut expected: Vec<u32> = vec![1, 2];
            if tp { expected.extend([3, 4]); } else { expected.extend([3, 3]); }
            let mut block: u32 = 4;
            while expected.len() < n {
                expected.extend(std::iter::repeat_n(block + 1, block as usize));
                block *= 2;
            }
            prop_assert_eq!(sorted, expected);
        }
    }

    #[test]
    fn double_aleatorio(n in 3usize..=64, seed in any::<u64>(), reset in any::<bool>(), random_seeding in any::<bool>()) {
        let o = EliminationOptions {
            grand_final_reset: reset,
            seed,
            seeding: if random_seeding { SeedingMode::Random } else { SeedingMode::Given },
            ..opts()
        };
        let mut b = double_elimination(&players(n), &o).unwrap();
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xABCD);
        let s = simulate(&mut b, &mut rng);
        let gf = b.matches.iter().find(|m| m.side == BracketSide::GrandFinal).unwrap();
        let reset_played = b.matches.iter().any(|m| m.side == BracketSide::GrandFinalReset && m.p1.is_some());
        prop_assert_eq!(reset_played, reset && gf.result == MatchResult::P2Win);
        prop_assert_eq!(s.real, 2 * n - 2 + usize::from(reset_played));
        let runner_up = placements(&b).into_iter().find(|(_, r)| *r == Some(2)).unwrap().0;
        for (&p, &l) in &s.losses {
            if p == s.champion {
                prop_assert!(l <= 1);
            } else if p == runner_up && !reset && gf.result == MatchResult::P2Win {
                // Sin reset, el campeón de ganadores cae con una sola derrota.
                prop_assert_eq!(l, 1);
            } else {
                prop_assert_eq!(l, 2, "jugador {} con {} derrotas", p, l);
            }
        }
        check_competition_ranking(&b);
        if n.is_power_of_two() && n >= 4 {
            let mut sorted: Vec<u32> = placements(&b).into_iter().map(|(_, r)| r.unwrap()).collect();
            sorted.sort();
            let mut expected = vec![1, 2, 3, 4];
            let mut block = 2;
            while expected.len() < n {
                let start = expected.len() as u32 + 1;
                expected.extend(std::iter::repeat_n(start, block));
                let start = expected.len() as u32 + 1;
                expected.extend(std::iter::repeat_n(start, block));
                block *= 2;
            }
            prop_assert_eq!(sorted, expected);
        }
    }
}

#[test]
fn posiciones_parciales_y_ejemplos() {
    // Single de 8 sin 3.er lugar: 1, 2, 3, 3, 5, 5, 5, 5.
    let mut b = single_elimination(&players(8), &opts()).unwrap();
    assert!(placements(&b).iter().all(|(_, r)| r.is_none()));
    report(&mut b, 1, MatchResult::P1Win, None).unwrap();
    let loser = get(&b, 1).p2.unwrap();
    assert_eq!(rank_of(&b, loser), Some(5));
    assert_eq!(rank_of(&b, get(&b, 1).p1.unwrap()), None);
    assert!(!is_complete(&b));

    // Double de 8: 1, 2, 3, 4, 5, 5, 7, 7.
    let mut b = double_elimination(&players(8), &opts()).unwrap();
    let mut rng = ChaCha8Rng::seed_from_u64(1);
    simulate(&mut b, &mut rng);
    let mut ranks: Vec<u32> = placements(&b)
        .into_iter()
        .map(|(_, r)| r.unwrap())
        .collect();
    ranks.sort();
    assert_eq!(ranks, vec![1, 2, 3, 4, 5, 5, 7, 7]);
}

// ---------------------------------------------------------------------------
// Corrección, 3.er lugar y reset
// ---------------------------------------------------------------------------

#[test]
fn correccion_de_resultado() {
    let mut b = single_elimination(&players(4), &opts()).unwrap();
    // 1: s1 v s4, 2: s2 v s3, 3: final.
    report(&mut b, 1, MatchResult::P1Win, None).unwrap();
    assert_eq!(get(&b, 3).p1, Some(101));
    // Corrección antes de jugarse la final: permitida y repropaga.
    report(
        &mut b,
        1,
        MatchResult::P2Win,
        Some(GameScore {
            p1: 1,
            p2: 2,
            draws: 0,
        }),
    )
    .unwrap();
    assert_eq!(get(&b, 3).p1, Some(104));
    assert_eq!(
        get(&b, 1).games,
        Some(GameScore {
            p1: 1,
            p2: 2,
            draws: 0
        })
    );
    report(&mut b, 2, MatchResult::P1Win, None).unwrap();
    report(&mut b, 3, MatchResult::P1Win, None).unwrap();
    assert!(is_complete(&b));
    // Ya jugada la final: rechazada.
    assert!(matches!(
        report(&mut b, 1, MatchResult::P1Win, None),
        Err(EngineError::InvalidState(_))
    ));
    // Pero la final sí se puede corregir (nada depende de ella).
    report(&mut b, 3, MatchResult::P2Win, None).unwrap();
    assert_eq!(rank_of(&b, 102), Some(1));

    // Errores varios.
    let mut b = single_elimination(&players(3), &opts()).unwrap();
    assert!(matches!(
        report(&mut b, 1, MatchResult::P1Win, None),
        Err(EngineError::InvalidState(_))
    )); // BYE
    assert!(matches!(
        report(&mut b, 3, MatchResult::P1Win, None),
        Err(EngineError::InvalidState(_))
    )); // sin jugadores
    assert!(matches!(
        report(&mut b, 99, MatchResult::P1Win, None),
        Err(EngineError::InvalidState(_))
    ));
    assert!(matches!(
        report(&mut b, 2, MatchResult::Draw, None),
        Err(EngineError::InvalidResult(_))
    ));
    assert!(matches!(
        report(&mut b, 2, MatchResult::DoubleLoss, None),
        Err(EngineError::InvalidResult(_))
    ));
    assert!(matches!(
        report(&mut b, 2, MatchResult::Pending, None),
        Err(EngineError::InvalidResult(_))
    ));
    assert!(matches!(
        report(
            &mut b,
            2,
            MatchResult::P1Win,
            Some(GameScore {
                p1: 0,
                p2: 2,
                draws: 0
            })
        ),
        Err(EngineError::InvalidResult(_))
    ));
}

#[test]
fn correccion_en_doble_con_byes_automaticos() {
    // 3 jugadores: el perdedor de 2v3 avanza solo en perdedores (BYE).
    let mut b = double_elimination(&players(3), &opts()).unwrap();
    let wb1 = round1(&b)
        .iter()
        .find(|m| m.result == MatchResult::Pending)
        .unwrap()
        .id;
    report(&mut b, wb1, MatchResult::P1Win, None).unwrap();
    let lb1 = b
        .matches
        .iter()
        .find(|m| m.side == BracketSide::Losers && m.round == 1)
        .unwrap();
    assert_eq!(lb1.result, MatchResult::Bye);
    assert_eq!(lb1.p1.or(lb1.p2), Some(103));
    // La partida de perdedores resuelta por BYE no bloquea la corrección.
    report(&mut b, wb1, MatchResult::P2Win, None).unwrap();
    let lb1 = b
        .matches
        .iter()
        .find(|m| m.side == BracketSide::Losers && m.round == 1)
        .unwrap();
    assert_eq!(lb1.p1.or(lb1.p2), Some(102));
    check_playable(&b);
}

#[test]
fn partido_por_tercer_lugar() {
    let mut b = single_elimination(
        &players(4),
        &EliminationOptions {
            third_place_match: true,
            ..opts()
        },
    )
    .unwrap();
    let tp = b
        .matches
        .iter()
        .find(|m| m.side == BracketSide::ThirdPlace)
        .unwrap()
        .id;
    let fin = b.matches.iter().find(|m| m.label == "Final").unwrap().id;
    assert!(tp < fin);
    report(&mut b, 1, MatchResult::P1Win, None).unwrap(); // 101 vence a 104
    report(&mut b, 2, MatchResult::P2Win, None).unwrap(); // 103 vence a 102
    assert_eq!((get(&b, tp).p1, get(&b, tp).p2), (Some(104), Some(102)));
    assert_eq!(playable(&b).len(), 2);
    report(&mut b, tp, MatchResult::P2Win, None).unwrap();
    report(&mut b, fin, MatchResult::P1Win, None).unwrap();
    assert!(is_complete(&b));
    let r: HashMap<_, _> = placements(&b).into_iter().collect();
    assert_eq!(
        (r[&101], r[&103], r[&102], r[&104]),
        (Some(1), Some(2), Some(3), Some(4))
    );

    // Con 3 jugadores el 3.er lugar se resuelve solo.
    let mut b = single_elimination(
        &players(3),
        &EliminationOptions {
            third_place_match: true,
            ..opts()
        },
    )
    .unwrap();
    report(&mut b, 2, MatchResult::P1Win, None).unwrap(); // 102 vence a 103
    let tp = b
        .matches
        .iter()
        .find(|m| m.side == BracketSide::ThirdPlace)
        .unwrap();
    assert_eq!(tp.result, MatchResult::Bye);
    assert_eq!(rank_of(&b, 103), Some(3));
    // Con 2 jugadores no hay partido por el 3.er lugar.
    let b = single_elimination(
        &players(2),
        &EliminationOptions {
            third_place_match: true,
            ..opts()
        },
    )
    .unwrap();
    assert!(!b.third_place_match);
    assert_eq!(b.matches.len(), 1);
}

/// Juega un double de 4 hasta la gran final: 101 campeón de ganadores, 102
/// campeón de perdedores.
fn double4_to_grand_final(reset: bool) -> (Bracket, u32) {
    let mut b = double_elimination(
        &players(4),
        &EliminationOptions {
            grand_final_reset: reset,
            ..opts()
        },
    )
    .unwrap();
    let favorite_wins = |b: &mut Bracket| {
        while let Some(m) = playable(b)
            .into_iter()
            .find(|m| m.side != BracketSide::GrandFinal)
            .cloned()
        {
            let r = if m.p1.unwrap() < m.p2.unwrap() {
                MatchResult::P1Win
            } else {
                MatchResult::P2Win
            };
            report(b, m.id, r, None).unwrap();
        }
    };
    favorite_wins(&mut b);
    let gf = b
        .matches
        .iter()
        .find(|m| m.side == BracketSide::GrandFinal)
        .unwrap();
    assert_eq!((gf.p1, gf.p2), (Some(101), Some(102)));
    let id = gf.id;
    (b, id)
}

#[test]
fn gran_final_y_reset() {
    // Gana el campeón de ganadores: el reset no se juega.
    let (mut b, gf) = double4_to_grand_final(true);
    report(&mut b, gf, MatchResult::P1Win, None).unwrap();
    let reset = b
        .matches
        .iter()
        .find(|m| m.side == BracketSide::GrandFinalReset)
        .unwrap();
    assert_eq!(
        (reset.result, reset.p1, reset.p2),
        (MatchResult::Bye, None, None)
    );
    assert!(is_complete(&b));
    assert_eq!((rank_of(&b, 101), rank_of(&b, 102)), (Some(1), Some(2)));

    // Corrección a P2Win: ahora el reset se juega.
    report(&mut b, gf, MatchResult::P2Win, None).unwrap();
    let reset = b
        .matches
        .iter()
        .find(|m| m.side == BracketSide::GrandFinalReset)
        .unwrap()
        .clone();
    assert_eq!(
        (reset.result, reset.p1, reset.p2),
        (MatchResult::Pending, Some(101), Some(102))
    );
    assert!(!is_complete(&b));
    assert_eq!(rank_of(&b, 101), None);
    assert_eq!(rank_of(&b, 102), None);
    report(&mut b, reset.id, MatchResult::P2Win, None).unwrap();
    assert!(is_complete(&b));
    assert_eq!((rank_of(&b, 102), rank_of(&b, 101)), (Some(1), Some(2)));
    // Jugado el reset, la gran final ya no se puede corregir.
    assert!(matches!(
        report(&mut b, gf, MatchResult::P1Win, None),
        Err(EngineError::InvalidState(_))
    ));

    // Sin reset: gana el de perdedores y es campeón directo.
    let (mut b, gf) = double4_to_grand_final(false);
    assert!(
        !b.matches
            .iter()
            .any(|m| m.side == BracketSide::GrandFinalReset)
    );
    report(&mut b, gf, MatchResult::P2Win, None).unwrap();
    assert!(is_complete(&b));
    assert_eq!((rank_of(&b, 102), rank_of(&b, 101)), (Some(1), Some(2)));
    let mut ranks: Vec<u32> = placements(&b)
        .into_iter()
        .map(|(_, r)| r.unwrap())
        .collect();
    ranks.sort();
    assert_eq!(ranks, vec![1, 2, 3, 4]);
}

// ---------------------------------------------------------------------------
// Serialización
// ---------------------------------------------------------------------------

#[test]
fn json_ida_y_vuelta() {
    let mut b = double_elimination(
        &players(6),
        &EliminationOptions {
            grand_final_reset: true,
            ..opts()
        },
    )
    .unwrap();
    let id = playable(&b)[0].id;
    report(
        &mut b,
        id,
        MatchResult::P1Win,
        Some(GameScore {
            p1: 2,
            p2: 0,
            draws: 0,
        }),
    )
    .unwrap();
    let json = serde_json::to_string(&b).unwrap();
    assert!(json.contains("\"format\":\"DOUBLE\""));
    assert!(json.contains("\"side\":\"GRAND_FINAL_RESET\""));
    assert!(json.contains("\"kind\":\"WINNER_OF\",\"matchId\""));
    assert!(json.contains("\"kind\":\"SEED\",\"seed\""));
    assert!(json.contains("\"kind\":\"BYE\""));
    assert!(json.contains("\"thirdPlaceMatch\":false"));
    assert!(json.contains("\"grandFinalReset\":true"));
    let back: Bracket = serde_json::from_str(&json).unwrap();
    assert_eq!(back, b);
    // El bracket deserializado sigue funcionando.
    let mut back = back;
    let id = playable(&back)[0].id;
    report(&mut back, id, MatchResult::P2Win, None).unwrap();

    let o = EliminationOptions {
        third_place_match: true,
        grand_final_reset: false,
        seed: 3,
        seeding: SeedingMode::Random,
    };
    let s = serde_json::to_string(&o).unwrap();
    assert!(s.contains("\"seeding\":\"RANDOM\"") && s.contains("\"thirdPlaceMatch\":true"));
    assert_eq!(serde_json::from_str::<EliminationOptions>(&s).unwrap(), o);
}

// ---------------------------------------------------------------------------
// Top cut
// ---------------------------------------------------------------------------

fn row(id: PlayerId, rank: u32, dropped: bool) -> StandingRow {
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
        dropped,
    }
}

#[test]
fn top_cut_excluye_retirados() {
    let mut ps = players(10);
    ps[2].dropped_after_round = Some(3); // 103 retirado (marcado en Player)
    let st = Standings {
        rows: vec![
            row(101, 1, false),
            row(102, 2, true), // retirado (marcado en la fila)
            row(103, 3, false),
            row(104, 4, false),
            row(105, 5, false),
            row(106, 6, false),
            row(107, 7, false),
            row(108, 8, false),
            row(109, 9, false),
            row(110, 10, false),
        ],
    };
    let (seeded, warn) = seeds_from_standings(&st, &ps, 4).unwrap();
    assert_eq!(
        seeded.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![101, 104, 105, 106]
    );
    assert_eq!(
        seeded.iter().map(|p| p.seed).collect::<Vec<_>>(),
        vec![Some(1), Some(2), Some(3), Some(4)]
    );
    assert_eq!(warn, None);
    // Los sembrados alimentan el bracket en ese orden.
    let b = single_elimination(&seeded, &opts()).unwrap();
    assert_eq!(b.seeds, vec![101, 104, 105, 106]);

    assert_eq!(
        seeds_from_standings(&st, &ps, 16),
        Err(EngineError::NotEnoughPlayers(16))
    );
    // 8 no retirados exactos.
    let (seeded, warn) = seeds_from_standings(&st, &ps, 8).unwrap();
    assert_eq!(seeded.len(), 8);
    assert_eq!(seeded.last().unwrap().id, 110);
    assert_eq!(warn, None);
}

#[test]
fn top_cut_empate_en_el_corte() {
    let ps = players(6);
    // Posiciones 1, 2, 3, 3, 3, 6 con corte 4: empate entre 103, 104 y 105.
    let st = Standings {
        rows: vec![
            row(101, 1, false),
            row(102, 2, false),
            row(103, 3, false),
            row(104, 3, false),
            row(105, 3, false),
            row(106, 6, false),
        ],
    };
    let (seeded, warn) = seeds_from_standings(&st, &ps, 4).unwrap();
    assert_eq!(
        seeded.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![101, 102, 103, 104]
    );
    assert_eq!(
        warn,
        Some(EngineWarning::TieAtCut {
            rank: 3,
            players: vec![103, 104, 105]
        })
    );

    // El empate no cruza el corte de 2.
    let (_, warn) = seeds_from_standings(&st, &ps, 2).unwrap();
    assert_eq!(warn, None);

    // Un retirado entre los empatados no cuenta; el siguiente no retirado sí.
    let st = Standings {
        rows: vec![
            row(101, 1, false),
            row(102, 2, true),
            row(103, 2, false),
            row(104, 4, false),
            row(105, 4, false),
            row(106, 6, false),
        ],
    };
    let (seeded, warn) = seeds_from_standings(&st, &ps, 2).unwrap();
    assert_eq!(
        seeded.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![101, 103]
    );
    assert_eq!(warn, None);
    let (_, warn) = seeds_from_standings(&st, &ps, 4).unwrap();
    assert_eq!(warn, None); // puestos 4 (105) y 5 (106) entre no retirados: ranks 4 y 6
    let st2 = Standings {
        rows: vec![row(101, 1, false), row(102, 1, false), row(103, 1, false)],
    };
    let (_, warn) = seeds_from_standings(&st2, &ps, 2).unwrap();
    assert_eq!(
        warn,
        Some(EngineWarning::TieAtCut {
            rank: 1,
            players: vec![101, 102, 103]
        })
    );
}
