//! Pruebas del motor suizo: desempates (ejemplos calculados a mano de cada
//! preset), emparejamiento (proptest contra fuerza bruta), todos contra todos
//! y rendimiento. Contrato: docs/MOTOR_TORNEOS.md §A.5.

use std::collections::{HashMap, HashSet};

use proptest::prelude::*;
use rand::{Rng, SeedableRng};
use rand_chacha::ChaCha8Rng;
use tcg_store_manager_lib::engine::round_robin::{
    ROUND_ROBIN_TIEBREAK, round_robin_tiebreak, schedule,
};
use tcg_store_manager_lib::engine::standings::{compute_standings, tie_at_cut};
use tcg_store_manager_lib::engine::swiss::{SwissConfig, pair_next_round};
use tcg_store_manager_lib::engine::*;

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

const TOL: f64 = 1e-9;

fn approx(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-6
}

macro_rules! assert_approx {
    ($a:expr, $b:expr) => {{
        let (a, b): (f64, f64) = ($a, $b);
        assert!(approx(a, b), "{} = {a}, se esperaba {b}", stringify!($a));
    }};
}

/// Constructor de torneos a mano: rondas con partidas explícitas y "rellenos"
/// (jugadores que solo aparecen en una partida, para fijar récords exactos).
struct Tb {
    players: Vec<Player>,
    rounds: Vec<Vec<Match>>,
    next_filler: i64,
}

impl Tb {
    fn new(names: &[(i64, &str)]) -> Self {
        Self {
            players: names.iter().map(|&(id, n)| Player::new(id, n)).collect(),
            rounds: Vec::new(),
            next_filler: 1000,
        }
    }
    fn round(&mut self, r: u32) -> &mut Vec<Match> {
        while self.rounds.len() < r as usize {
            self.rounds.push(Vec::new());
        }
        &mut self.rounds[r as usize - 1]
    }
    fn result(&mut self, r: u32, p1: i64, p2: i64, result: MatchResult, games: Option<GameScore>) {
        let t = self.round(r).len() as u32 + 1;
        self.round(r).push(Match {
            table: t,
            p1,
            p2: Some(p2),
            result,
            games,
        });
    }
    fn win(&mut self, r: u32, w: i64, l: i64) {
        self.result(r, w, l, MatchResult::P1Win, None);
    }
    fn bye(&mut self, r: u32, p: i64) {
        self.round(r).push(Match {
            table: 0,
            p1: p,
            p2: None,
            result: MatchResult::Bye,
            games: None,
        });
    }
    fn filler(&mut self) -> i64 {
        self.next_filler += 1;
        let id = self.next_filler;
        self.players.push(Player::new(id, format!("Relleno {id}")));
        id
    }
    /// `p` le gana a un relleno nuevo en la ronda `r`.
    fn beat_filler(&mut self, r: u32, p: i64) {
        let f = self.filler();
        self.win(r, p, f);
    }
    /// `p` pierde contra un relleno nuevo en la ronda `r`.
    fn lose_filler(&mut self, r: u32, p: i64) {
        let f = self.filler();
        self.win(r, f, p);
    }
    fn rounds(&self) -> Vec<Round> {
        self.rounds
            .iter()
            .enumerate()
            .map(|(i, m)| Round {
                number: i as u32 + 1,
                matches: m.clone(),
            })
            .collect()
    }
    fn standings(&self, tb: &TiebreakConfig) -> Standings {
        compute_standings(&self.players, &self.rounds(), &ScoringConfig::default(), tb)
            .expect("clasificación")
    }
}

fn row(s: &Standings, id: i64) -> &StandingRow {
    s.rows.iter().find(|r| r.player_id == id).expect("fila")
}

fn pos(s: &Standings, id: i64) -> usize {
    s.rows.iter().position(|r| r.player_id == id).expect("fila")
}

fn preset(p: TiebreakPreset) -> TiebreakConfig {
    TiebreakConfig::preset(p)
}

// ---------------------------------------------------------------------------
// Pokémon (Play! Pokémon Handbook 2025 §5.3.3.1, §5.6.1)
// ---------------------------------------------------------------------------

/// A = 1/5 (25 % por el piso), B = 3/5 (60 %), C = 5/5 (100 %); H juega
/// contra los tres y tiene un BYE que no cuenta en su cálculo.
fn pokemon_tb(c_dropped: bool) -> Tb {
    let (a, b, c, h) = (1, 2, 3, 4);
    let mut t = Tb::new(&[(a, "A"), (b, "B"), (c, "C"), (h, "H")]);
    // C: 5 victorias de 5 (la primera contra H).
    t.win(1, c, h);
    for r in 2..=5 {
        t.beat_filler(r, c);
    }
    // B: 3 de 5 (una contra H).
    t.lose_filler(1, b);
    t.win(2, b, h);
    t.beat_filler(3, b);
    t.beat_filler(4, b);
    t.lose_filler(5, b);
    // A: 1 de 5 (pierde contra H en la ronda 3).
    t.lose_filler(1, a);
    t.lose_filler(2, a);
    t.win(3, h, a);
    t.lose_filler(4, a);
    t.beat_filler(5, a);
    // H: BYE en la ronda 4; no juega la 5.
    t.bye(4, h);
    if c_dropped {
        t.players[2].dropped_after_round = Some(5);
    }
    t
}

#[test]
fn pokemon_ejemplos_del_handbook() {
    let t = pokemon_tb(false);
    let s = t.standings(&preset(TiebreakPreset::Pokemon));
    assert_approx!(row(&s, 1).mw, 0.25); // 1/5 = 20 % → mínimo 25 %
    assert_approx!(row(&s, 2).mw, 0.60); // 3/5
    assert_approx!(row(&s, 3).mw, 1.00); // 5/5
    // H: 1 victoria en 3 rondas jugadas (el BYE no es ronda ni victoria).
    let h = row(&s, 4);
    assert_eq!(
        (h.wins, h.losses, h.byes, h.rounds_played, h.points),
        (1, 2, 1, 4, 6)
    );
    assert_approx!(h.mw, 1.0 / 3.0);
    // OMW% de H: el BYE no es oponente → (25 + 60 + 100) / 3.
    assert_approx!(h.omw, (0.25 + 0.60 + 1.00) / 3.0);
}

#[test]
fn pokemon_oponente_retirado_tope_75() {
    let t = pokemon_tb(true);
    let s = t.standings(&preset(TiebreakPreset::Pokemon));
    // Handbook: competidor que se retira, 5/5 → 75 %; 3/5 → 60 %; 1/5 → 25 %.
    assert_approx!(row(&s, 3).mw, 0.75);
    assert!(row(&s, 3).dropped);
    assert_approx!(row(&s, 4).omw, (0.25 + 0.60 + 0.75) / 3.0);
    // Y con 3/5 o 1/5 retirado no cambia nada.
    let mut t2 = pokemon_tb(false);
    t2.players[0].dropped_after_round = Some(5);
    t2.players[1].dropped_after_round = Some(5);
    let s2 = t2.standings(&preset(TiebreakPreset::Pokemon));
    assert_approx!(row(&s2, 1).mw, 0.25);
    assert_approx!(row(&s2, 2).mw, 0.60);
}

#[test]
fn pokemon_bye_fuera_del_calculo_y_solo_bye() {
    // J1 solo recibió BYE: MW% = 0 → piso 25 %. Su rival de la ronda 2 lo ve con 25 %.
    let mut t = Tb::new(&[(1, "J1"), (2, "J2"), (3, "J3")]);
    t.bye(1, 1);
    t.win(1, 2, 3);
    t.win(2, 2, 1);
    t.bye(2, 3);
    let s = t.standings(&preset(TiebreakPreset::Pokemon));
    // J1: BYE + derrota → 0 victorias de 1 ronda (sin el BYE) → 25 %.
    assert_approx!(row(&s, 1).mw, 0.25);
    // J2: 2 de 2.
    assert_approx!(row(&s, 2).mw, 1.0);
    // OMW de J2 = (MW J3 = 0/1 → 25 %, MW J1 = 25 %) / 2.
    assert_approx!(row(&s, 2).omw, 0.25);
    // Con MatchPoints (Magic) el BYE sí cuenta: J1 = 3/6 = 50 %.
    let m = t.standings(&preset(TiebreakPreset::Magic));
    assert_approx!(row(&m, 1).mw, 0.5);
}

// ---------------------------------------------------------------------------
// Magic (MTR Apéndice C)
// ---------------------------------------------------------------------------

#[test]
fn magic_piso_033_y_gw() {
    let (p, h, x, y) = (1, 2, 3, 4);
    let mut t = Tb::new(&[(p, "P"), (h, "H"), (x, "X"), (y, "Y")]);
    // P: 1-3 → 3/12 = 0.25 → piso 0.33 (ejemplo del MTR).
    t.beat_filler(1, p);
    t.lose_filler(2, p);
    t.lose_filler(3, p);
    t.lose_filler(4, p);
    // H gana 2-1 a X y 2-0 a Y.
    t.result(
        1,
        h,
        x,
        MatchResult::P1Win,
        Some(GameScore {
            p1: 2,
            p2: 1,
            draws: 0,
        }),
    );
    t.result(
        2,
        h,
        y,
        MatchResult::P1Win,
        Some(GameScore {
            p1: 2,
            p2: 0,
            draws: 0,
        }),
    );
    let s = t.standings(&preset(TiebreakPreset::Magic));
    assert_approx!(row(&s, p).mw, 0.33);
    let rh = row(&s, h);
    // GW% = 4 juegos ganados de 5.
    assert_approx!(rh.gw.unwrap(), 4.0 / 5.0);
    // OGW%: X = 1/3 (≥ 0.33), Y = 0/2 → 0.33.
    assert_approx!(rh.ogw.unwrap(), (1.0 / 3.0 + 0.33) / 2.0);
    // OMW%: X y Y perdieron su única partida → 0.33 cada uno.
    assert_approx!(rh.omw, 0.33);
    // Partidas sin marcador (los rellenos de P) cuentan 0 juegos: P sin juegos → 0.
    assert_approx!(row(&s, p).gw.unwrap(), 0.0);
}

#[test]
fn magic_gw_bye_2_0_y_sin_marcadores_none() {
    let mut t = Tb::new(&[(1, "A"), (2, "B"), (3, "C")]);
    t.result(
        1,
        1,
        2,
        MatchResult::P2Win,
        Some(GameScore {
            p1: 1,
            p2: 2,
            draws: 0,
        }),
    );
    t.bye(1, 3);
    let s = t.standings(&preset(TiebreakPreset::Magic));
    // C: BYE = 2-0 → 100 %. A: 1 de 3.
    assert_approx!(row(&s, 3).gw.unwrap(), 1.0);
    assert_approx!(row(&s, 1).gw.unwrap(), 1.0 / 3.0);
    // Sin ningún marcador en el torneo: gw = None.
    let mut t = Tb::new(&[(1, "A"), (2, "B"), (3, "C")]);
    t.win(1, 1, 2);
    t.bye(1, 3);
    let s = t.standings(&preset(TiebreakPreset::Magic));
    assert!(s.rows.iter().all(|r| r.gw.is_none() && r.ogw.is_none()));
}

#[test]
fn magic_gw_desempata_tras_omw() {
    // A y B: 1 victoria contra rellenos con el mismo OMW; A ganó 2-0, B 2-1.
    let mut t = Tb::new(&[(1, "A"), (2, "B")]);
    let f1 = t.filler();
    let f2 = t.filler();
    t.result(
        1,
        1,
        f1,
        MatchResult::P1Win,
        Some(GameScore {
            p1: 2,
            p2: 1,
            draws: 0,
        }),
    );
    t.result(
        1,
        2,
        f2,
        MatchResult::P1Win,
        Some(GameScore {
            p1: 2,
            p2: 0,
            draws: 0,
        }),
    );
    let s = t.standings(&preset(TiebreakPreset::Magic));
    assert!(pos(&s, 2) < pos(&s, 1));
    assert_eq!(row(&s, 2).rank, 1);
    assert_eq!(row(&s, 1).rank, 2);
}

// ---------------------------------------------------------------------------
// Konami (KDE-US Policy v2.5, Tie-Breakers)
// ---------------------------------------------------------------------------

#[test]
fn konami_ejemplo_18726677053() {
    // 8 rondas, pierde la 2 y la 7: 18 puntos y DDD = 2² + 7² = 53.
    let mut t = Tb::new(&[(1, "Duelista")]);
    for r in 1..=8 {
        if r == 2 || r == 7 {
            t.lose_filler(r, 1);
        } else {
            t.beat_filler(r, 1);
        }
    }
    let s = t.standings(&preset(TiebreakPreset::Konami));
    let d = row(&s, 1);
    assert_eq!(d.points, 18);
    assert_eq!(d.loss_round_squares, 53);
    assert_eq!(s.rows[0].player_id, 1);
}

#[test]
fn konami_redondeo_a_decimas_y_cuadrados() {
    let (x, y, o1, o2, o3, o4, o5) = (1, 2, 3, 4, 5, 6, 7);
    let mut t = Tb::new(&[
        (x, "X"),
        (y, "Y"),
        (o1, "O1"),
        (o2, "O2"),
        (o3, "O3"),
        (o4, "O4"),
        (o5, "O5"),
    ]);
    // X: BYE, gana a O1 (1/4), pierde con O2 (1/3) en la ronda 3 → 6 pts, 3² = 9.
    t.bye(1, x);
    t.win(2, x, o1);
    t.win(3, o2, x);
    t.beat_filler(1, o1);
    t.lose_filler(3, o1);
    t.lose_filler(4, o1);
    t.lose_filler(1, o2);
    t.lose_filler(2, o2);
    // Y: pierde con O3 (1/7) en la ronda 1, gana a O4 (1/3) y a O5 (2/5) → 6 pts, 1² = 1.
    t.win(1, o3, y);
    t.win(2, y, o4);
    t.win(3, y, o5);
    for r in 2..=7 {
        t.lose_filler(r, o3);
    }
    t.beat_filler(1, o4);
    t.lose_filler(3, o4);
    t.beat_filler(1, o5);
    t.beat_filler(2, o5);
    t.lose_filler(4, o5);
    t.lose_filler(5, o5);

    // OMW X = (1/4 + 1/3)/2 = 0.29167; OMW Y = (1/7 + 1/3 + 2/5)/3 = 0.29206.
    // Ambos son 29.2 % a una décima → empate → decide la suma de cuadrados (9 > 1).
    let mut cfg = preset(TiebreakPreset::Konami);
    cfg.order = vec![Tiebreaker::Omw, Tiebreaker::LossRoundSquares];
    let s = t.standings(&cfg);
    assert_approx!(row(&s, x).omw, 0.292);
    assert_approx!(row(&s, y).omw, 0.292);
    assert_eq!(row(&s, x).loss_round_squares, 9);
    assert_eq!(row(&s, y).loss_round_squares, 1);
    assert!(pos(&s, x) < pos(&s, y), "con redondeo gana X por cuadrados");

    // Sin redondeo, Y tiene mejor OMW%.
    cfg.round_to_tenth_percent = false;
    let s = t.standings(&cfg);
    assert_approx!(row(&s, x).omw, (1.0 / 4.0 + 1.0 / 3.0) / 2.0);
    assert_approx!(row(&s, y).omw, (1.0 / 7.0 + 1.0 / 3.0 + 2.0 / 5.0) / 3.0);
    assert!(pos(&s, y) < pos(&s, x));

    // Con el preset completo (OOMW% de por medio) los valores siguen redondeados.
    let s = t.standings(&preset(TiebreakPreset::Konami));
    for r in &s.rows {
        assert_approx!(r.omw * 1000.0, (r.omw * 1000.0).round());
        assert_approx!(r.oomw * 1000.0, (r.oomw * 1000.0).round());
    }
}

#[test]
fn konami_derrota_doble_suma_cuadrados() {
    let mut t = Tb::new(&[(1, "A"), (2, "B")]);
    t.beat_filler(1, 1);
    t.beat_filler(1, 2);
    t.result(3, 1, 2, MatchResult::DoubleLoss, None);
    let s = t.standings(&preset(TiebreakPreset::Konami));
    assert_eq!(row(&s, 1).loss_round_squares, 9);
    assert_eq!(row(&s, 2).loss_round_squares, 9);
    assert_eq!(row(&s, 1).losses, 1);
}

// ---------------------------------------------------------------------------
// Bandai (OMW% → OOMW%, piso 33 %)
// ---------------------------------------------------------------------------

#[test]
fn bandai_omw_oomw_con_piso() {
    // Todos contra todos de 4: A 3-0, B 2-1, C 1-2, D 0-3.
    let (a, b, c, d) = (1, 2, 3, 4);
    let mut t = Tb::new(&[(a, "A"), (b, "B"), (c, "C"), (d, "D")]);
    t.win(1, a, b);
    t.win(1, c, d);
    t.win(2, a, c);
    t.win(2, b, d);
    t.win(3, a, d);
    t.win(3, b, c);
    let s = t.standings(&preset(TiebreakPreset::Bandai));
    let (ma, mb, mc, md) = (1.0, 2.0 / 3.0, 1.0 / 3.0, 0.33); // D = 0 → 33 %
    assert_approx!(row(&s, d).mw, md);
    let omw_a = (mb + mc + md) / 3.0;
    let omw_b = (ma + mc + md) / 3.0;
    let omw_c = (ma + mb + md) / 3.0;
    let omw_d = (ma + mb + mc) / 3.0;
    assert_approx!(row(&s, a).omw, omw_a);
    assert_approx!(row(&s, b).omw, omw_b);
    assert_approx!(row(&s, c).omw, omw_c);
    assert_approx!(row(&s, d).omw, omw_d);
    // OOMW% sin piso adicional.
    assert_approx!(row(&s, a).oomw, (omw_b + omw_c + omw_d) / 3.0);
    assert_approx!(row(&s, d).oomw, (omw_a + omw_b + omw_c) / 3.0);
    let ids: Vec<i64> = s.rows.iter().map(|r| r.player_id).collect();
    assert_eq!(ids, vec![a, b, c, d]);
    assert_eq!(
        s.rows.iter().map(|r| r.rank).collect::<Vec<_>>(),
        vec![1, 2, 3, 4]
    );
}

#[test]
fn bandai_oomw_desempata() {
    // B y C con 3 pts y el mismo OMW% (ambos perdieron con A y le ganaron a
    // un rival que queda en el piso de 33 %); difieren en OOMW% porque el
    // rival de B (F) jugó contra rivales más fuertes.
    let (a, b, c, d, e, f) = (1, 2, 3, 4, 5, 6);
    let mut t = Tb::new(&[(a, "A"), (b, "B"), (c, "C"), (d, "D"), (e, "E"), (f, "F")]);
    t.win(1, a, b);
    t.win(1, c, d);
    t.win(1, e, f);
    t.win(2, a, c);
    t.win(2, b, f);
    t.win(2, e, d);
    let s = t.standings(&preset(TiebreakPreset::Bandai));
    // MW: A 1, E 1, B ½, C ½, D 0→.33, F 0→.33.
    assert_approx!(row(&s, b).omw, (1.0 + 0.33) / 2.0);
    assert_approx!(row(&s, c).omw, (1.0 + 0.33) / 2.0);
    // OOMW B = (OMW A + OMW F)/2; OOMW C = (OMW D + OMW A)/2, con
    // OMW F = (E 1 + B ½)/2 = .75 y OMW D = (C ½ + E 1)/2 = .75 → empate total.
    assert_approx!(row(&s, b).oomw, row(&s, c).oomw);
    assert_eq!(row(&s, b).rank, row(&s, c).rank);

    // F pierde además con un relleno invicto (MW 1): F sigue en 33 % (B no
    // cambia su OMW%), pero OMW F = (1 + ½ + 1)/3 → OOMW B > OOMW C.
    t.lose_filler(3, f);
    let s = t.standings(&preset(TiebreakPreset::Bandai));
    assert_approx!(row(&s, b).omw, row(&s, c).omw);
    let omw_a = 0.5;
    assert_approx!(row(&s, b).oomw, (omw_a + (1.0 + 0.5 + 1.0) / 3.0) / 2.0);
    assert_approx!(row(&s, c).oomw, (0.75 + omw_a) / 2.0);
    assert!(pos(&s, b) < pos(&s, c));
    assert!(row(&s, b).rank < row(&s, c).rank);
}

#[test]
fn bandai_directo_separa_4_jugadores_3_rondas() {
    // Caso real: 4 jugadores, 3 rondas, récords 2-1, 2-1, 1-2, 1-2. Puntos,
    // OMW% y OOMW% empatan por simetría; el enfrentamiento directo los separa.
    let (a, b, c, d) = (1, 2, 3, 4);
    let mut t = Tb::new(&[(a, "Ana"), (b, "Beto"), (c, "Caro"), (d, "Dan")]);
    t.win(1, b, a); // Beto le gana a Ana
    t.win(1, d, c); // Dan le gana a Caro
    t.win(2, a, c);
    t.win(2, b, d);
    t.win(3, a, d);
    t.win(3, c, b);
    let s = t.standings(&preset(TiebreakPreset::Bandai));
    assert_eq!(row(&s, a).points, 6);
    assert_eq!(row(&s, b).points, 6);
    assert_approx!(row(&s, a).omw, row(&s, b).omw);
    assert_approx!(row(&s, a).oomw, row(&s, b).oomw);
    assert_eq!(
        s.rows
            .iter()
            .map(|r| (r.player_id, r.rank))
            .collect::<Vec<_>>(),
        vec![(b, 1), (a, 2), (d, 3), (c, 4)]
    );
}

// ---------------------------------------------------------------------------
// Posiciones compartidas y enfrentamiento directo
// ---------------------------------------------------------------------------

#[test]
fn posiciones_compartidas_1_2_2_4() {
    let (a, b, c, d) = (1, 2, 3, 4);
    let mut t = Tb::new(&[(a, "Ana"), (b, "Zoe"), (c, "Beto"), (d, "Dan")]);
    t.win(1, a, b);
    t.win(1, c, d);
    t.win(2, a, c);
    t.win(2, b, d);
    for p in [
        TiebreakPreset::Bandai,
        TiebreakPreset::Pokemon,
        TiebreakPreset::Magic,
    ] {
        let s = t.standings(&preset(p));
        let ranks: Vec<u32> = s.rows.iter().map(|r| r.rank).collect();
        assert_eq!(ranks, vec![1, 2, 2, 4], "{p:?}");
        // Dentro del empate, por nombre: Beto (3) antes que Zoe (2).
        let ids: Vec<i64> = s.rows.iter().map(|r| r.player_id).collect();
        assert_eq!(ids, vec![a, c, b, d], "{p:?}");
    }
    // Konami sí los separa: Zoe perdió en la ronda 1 (1² = 1) y Beto en la 2
    // (2² = 4); perder más tarde es mejor.
    let s = t.standings(&preset(TiebreakPreset::Konami));
    assert_eq!(
        s.rows
            .iter()
            .map(|r| (r.player_id, r.rank))
            .collect::<Vec<_>>(),
        vec![(a, 1), (c, 2), (b, 3), (d, 4)]
    );
    let s = t.standings(&preset(TiebreakPreset::Bandai));
    assert_eq!(
        tie_at_cut(&s, 2),
        Some(EngineWarning::TieAtCut {
            rank: 2,
            players: vec![c, b]
        })
    );
    assert_eq!(tie_at_cut(&s, 3), None);
}

fn h2h_only(mode: HeadToHeadMode) -> TiebreakConfig {
    let mut c = preset(TiebreakPreset::Bandai);
    c.order = vec![Tiebreaker::HeadToHead];
    c.head_to_head = mode;
    c
}

#[test]
fn h2h_tres_empatados_todos_jugaron() {
    // A, B y C con 6 pts; entre ellos A 2-0, B 1-1, C 0-2.
    let (a, b, c) = (1, 2, 3);
    let mut t = Tb::new(&[(a, "A"), (b, "B"), (c, "C")]);
    t.win(1, a, b);
    t.beat_filler(1, c);
    t.win(2, a, c);
    t.beat_filler(2, b);
    t.win(3, b, c);
    t.beat_filler(4, c);
    let s = t.standings(&h2h_only(HeadToHeadMode::AllPlayedEachOther));
    let top: Vec<(i64, u32)> = s
        .rows
        .iter()
        .take(3)
        .map(|r| (r.player_id, r.rank))
        .collect();
    assert_eq!(top, vec![(a, 1), (b, 2), (c, 3)]);
    // ExactlyTwo (Pokémon) no aplica con 3 empatados.
    let s = t.standings(&h2h_only(HeadToHeadMode::ExactlyTwo));
    assert!(s.rows.iter().take(3).all(|r| r.rank == 1));
}

#[test]
fn h2h_ciclo_de_tres_queda_empatado() {
    let (a, b, c) = (1, 2, 3);
    let mut t = Tb::new(&[(a, "A"), (b, "B"), (c, "C")]);
    t.win(1, a, b);
    t.win(2, b, c);
    t.win(3, c, a);
    for mode in [
        HeadToHeadMode::AllPlayedEachOther,
        HeadToHeadMode::ExactlyTwo,
    ] {
        let s = t.standings(&h2h_only(mode));
        assert!(s.rows.iter().all(|r| r.rank == 1), "{mode:?}");
        let s = t.standings(&preset(TiebreakPreset::Pokemon));
        assert!(s.rows.iter().all(|r| r.rank == 1));
    }
}

#[test]
fn h2h_exactamente_dos() {
    // A y B empatados a 3 (B con BYE); A le ganó a B: A primero aunque "Ana" < "Zed".
    let (a, b) = (1, 2);
    let mut t2 = Tb::new(&[(a, "Zed"), (b, "Ana")]);
    t2.win(1, a, b);
    t2.bye(2, b);
    for mode in [
        HeadToHeadMode::ExactlyTwo,
        HeadToHeadMode::AllPlayedEachOther,
    ] {
        let s = t2.standings(&h2h_only(mode));
        assert_eq!(
            (s.rows[0].player_id, s.rows[0].rank, s.rows[1].rank),
            (a, 1, 2),
            "{mode:?}"
        );
    }
    // Si empataron entre sí, siguen empatados.
    let mut t3 = Tb::new(&[(a, "Zed"), (b, "Ana")]);
    t3.result(1, a, b, MatchResult::Draw, None);
    let s = t3.standings(&h2h_only(HeadToHeadMode::ExactlyTwo));
    assert_eq!(
        (s.rows[0].player_id, s.rows[0].rank, s.rows[1].rank),
        (b, 1, 1)
    );
}

#[test]
fn h2h_no_todos_jugaron() {
    // A>B, B>C, A y C no jugaron; los tres con 3 pts: AllPlayedEachOther no aplica.
    let (a, b, c) = (1, 2, 3);
    let mut t = Tb::new(&[(a, "A"), (b, "B"), (c, "C")]);
    t.win(1, a, b);
    let f = t.filler();
    t.result(2, a, f, MatchResult::DoubleLoss, None);
    t.win(2, b, c);
    t.bye(1, c);
    let s = t.standings(&h2h_only(HeadToHeadMode::AllPlayedEachOther));
    let tied: Vec<&StandingRow> = s.rows.iter().filter(|r| r.points == 3).collect();
    assert_eq!(tied.len(), 3);
    assert!(tied.iter().all(|r| r.rank == 1));
}

// ---------------------------------------------------------------------------
// Conteo general: derrota doble, inscripción tardía, retiros, pendientes
// ---------------------------------------------------------------------------

#[test]
fn conteo_derrota_doble_tardia_y_pendientes() {
    let mut t = Tb::new(&[(1, "A"), (2, "B"), (3, "C"), (4, "Tarde")]);
    t.players[3].joined_round = Some(3);
    t.result(1, 1, 2, MatchResult::DoubleLoss, None);
    t.result(2, 1, 2, MatchResult::Draw, None);
    t.result(3, 1, 4, MatchResult::P2Win, None);
    t.result(3, 2, 3, MatchResult::Pending, None);
    let s = t.standings(&preset(TiebreakPreset::Magic));
    let a = row(&s, 1);
    assert_eq!(
        (a.wins, a.losses, a.draws, a.points, a.rounds_played),
        (0, 2, 1, 1, 3)
    );
    // Tarde: rondas 1 y 2 como derrotas sin oponente + victoria en la 3.
    let late = row(&s, 4);
    assert_eq!(
        (late.wins, late.losses, late.points, late.rounds_played),
        (1, 2, 3, 3)
    );
    assert_eq!(late.loss_round_squares, 1 + 4);
    // OMW de Tarde: solo A (MW 1/9 → .33).
    assert_approx!(late.omw, 0.33);
    // C: su única partida está pendiente → nada.
    let c = row(&s, 3);
    assert_eq!((c.rounds_played, c.points), (0, 0));
    assert_approx!(c.mw, 0.33);
    assert_approx!(c.omw, 0.0);
    // Pokémon: la derrota doble cuenta como derrota: A = ½ / 3.
    let s = t.standings(&preset(TiebreakPreset::Pokemon));
    assert_approx!(row(&s, 1).mw, 0.25_f64.max(0.5 / 3.0));
}

#[test]
fn oponente_repetido_cuenta_dos_veces() {
    let mut t = Tb::new(&[(1, "A"), (2, "B"), (3, "C")]);
    t.win(1, 1, 2);
    t.win(2, 1, 2);
    t.win(3, 1, 3);
    t.beat_filler(3, 2);
    t.beat_filler(4, 2);
    t.beat_filler(5, 2);
    let s = t.standings(&preset(TiebreakPreset::Bandai));
    // B: 3 victorias de 5 → 0.6; C: 0/1 → .33. OMW A = (.6 + .6 + .33)/3.
    assert_approx!(row(&s, 1).omw, (0.6 + 0.6 + 0.33) / 3.0);
}

#[test]
fn validaciones() {
    let ps = vec![Player::new(1, "A"), Player::new(2, "B")];
    let sc = ScoringConfig::default();
    let tb = preset(TiebreakPreset::Bandai);
    let r = |matches| vec![Round { number: 1, matches }];
    let m = |p1, p2, result| Match {
        table: 1,
        p1,
        p2,
        result,
        games: None,
    };
    let dup = vec![Player::new(1, "A"), Player::new(1, "B")];
    assert_eq!(
        compute_standings(&dup, &[], &sc, &tb),
        Err(EngineError::DuplicatePlayer(1))
    );
    assert_eq!(
        compute_standings(&ps, &r(vec![m(1, Some(9), MatchResult::P1Win)]), &sc, &tb),
        Err(EngineError::UnknownPlayer(9))
    );
    for bad in [
        vec![m(1, Some(2), MatchResult::Bye)],
        vec![m(1, None, MatchResult::P1Win)],
        vec![m(1, None, MatchResult::Pending)],
        vec![m(1, Some(1), MatchResult::P1Win)],
        vec![
            m(1, Some(2), MatchResult::P1Win),
            m(2, None, MatchResult::Bye),
        ],
    ] {
        assert!(matches!(
            compute_standings(&ps, &r(bad), &sc, &tb),
            Err(EngineError::InvalidState(_))
        ));
    }
    let wrong_number = vec![Round {
        number: 2,
        matches: vec![],
    }];
    assert!(matches!(
        compute_standings(&ps, &wrong_number, &sc, &tb),
        Err(EngineError::InvalidState(_))
    ));

    let cfg = SwissConfig {
        scoring: sc,
        tiebreak: tb,
        seed: 1,
    };
    assert_eq!(
        pair_next_round(&ps, &r(vec![m(1, Some(2), MatchResult::Pending)]), &cfg),
        Err(EngineError::PendingMatches)
    );
    assert_eq!(
        pair_next_round(&ps[..1], &[], &cfg),
        Err(EngineError::NotEnoughPlayers(2))
    );
    let mut gone = ps.clone();
    gone[1].dropped_after_round = Some(0);
    assert_eq!(
        pair_next_round(&gone, &[], &cfg),
        Err(EngineError::NotEnoughPlayers(2))
    );
    assert_eq!(
        pair_next_round(&dup, &[], &cfg),
        Err(EngineError::DuplicatePlayer(1))
    );
}

// ---------------------------------------------------------------------------
// Suizo: casos concretos
// ---------------------------------------------------------------------------

fn cfg(seed: u64) -> SwissConfig {
    SwissConfig {
        scoring: ScoringConfig::default(),
        tiebreak: preset(TiebreakPreset::Bandai),
        seed,
    }
}

fn players(n: usize) -> Vec<Player> {
    (0..n)
        .map(|i| Player::new(i as i64 + 1, format!("J{:03}", i + 1)))
        .collect()
}

#[test]
fn ronda_1_aleatoria_bye_y_formato() {
    let ps = players(7);
    let out = pair_next_round(&ps, &[], &cfg(5)).unwrap();
    assert_eq!(out.round.number, 1);
    assert!(out.warnings.is_empty());
    let ms = &out.round.matches;
    assert_eq!(ms.len(), 4);
    assert_eq!(
        ms.iter().map(|m| m.table).collect::<Vec<_>>(),
        vec![1, 2, 3, 0]
    );
    let last = ms.last().unwrap();
    assert!(last.p2.is_none() && last.result == MatchResult::Bye);
    assert!(
        ms[..3]
            .iter()
            .all(|m| m.p2.is_some() && m.result == MatchResult::Pending)
    );
    // Otra semilla da otra ronda; la misma, la misma.
    assert_eq!(pair_next_round(&ps, &[], &cfg(5)).unwrap(), out);
    let other: Vec<_> = (0..20)
        .map(|s| pair_next_round(&ps, &[], &cfg(s)).unwrap().round)
        .collect();
    assert!(other.iter().any(|r| r != &out.round));
}

#[test]
fn excluye_retirados_y_no_inscritos() {
    let mut ps = players(6);
    ps[0].dropped_after_round = Some(0);
    ps[1].joined_round = Some(2);
    let out = pair_next_round(&ps, &[], &cfg(1)).unwrap();
    let ids: HashSet<i64> = out
        .round
        .matches
        .iter()
        .flat_map(|m| std::iter::once(m.p1).chain(m.p2))
        .collect();
    assert_eq!(ids, HashSet::from([3, 4, 5, 6]));
}

#[test]
fn ronda_2_grupos_mesas_y_p1() {
    // 8 jugadores: los ganadores de la ronda 1 juegan entre sí.
    let ps = players(8);
    let c = cfg(11);
    let mut rounds = vec![pair_next_round(&ps, &[], &c).unwrap().round];
    for m in &mut rounds[0].matches {
        m.result = MatchResult::P1Win;
    }
    let winners: HashSet<i64> = rounds[0].matches.iter().map(|m| m.p1).collect();
    let out = pair_next_round(&ps, &rounds, &c).unwrap();
    assert!(out.warnings.is_empty());
    let ms = &out.round.matches;
    assert_eq!(
        ms.iter().map(|m| m.table).collect::<Vec<_>>(),
        vec![1, 2, 3, 4]
    );
    for m in &ms[..2] {
        assert!(winners.contains(&m.p1) && winners.contains(&m.p2.unwrap()));
    }
    for m in &ms[2..] {
        assert!(!winners.contains(&m.p1) && !winners.contains(&m.p2.unwrap()));
    }
}

#[test]
fn pair_down_y_bye_al_menor_puntaje() {
    // 5 jugadores tras la ronda 1: 2 ganadores (3), 2 perdedores (0), 1 BYE (3).
    // Ronda 2: BYE a un perdedor (0) que no lo tuvo; ganadores entre sí.
    let ps = players(5);
    let c = cfg(3);
    let mut r1 = pair_next_round(&ps, &[], &c).unwrap().round;
    for m in &mut r1.matches {
        if m.p2.is_some() {
            m.result = MatchResult::P1Win;
        }
    }
    let losers: HashSet<i64> = r1.matches.iter().filter_map(|m| m.p2).collect();
    let out = pair_next_round(&ps, std::slice::from_ref(&r1), &c).unwrap();
    assert!(out.warnings.is_empty());
    let bye = out.round.matches.iter().find(|m| m.p2.is_none()).unwrap();
    assert!(losers.contains(&bye.p1));
}

#[test]
fn bye_nunca_al_lider_aunque_cueste_pair_downs() {
    // Puntos: L 6, M1 3, M2 3, Z1 0, Z2 0 (5 jugadores). Dar el BYE al líder
    // evitaría pair-downs, pero el BYE va al grupo más bajo.
    let ps = players(5);
    let (l, m1, m2, z1, z2) = (1, 2, 3, 4, 5);
    let r1 = Round {
        number: 1,
        matches: vec![
            Match {
                table: 1,
                p1: l,
                p2: Some(z1),
                result: MatchResult::P1Win,
                games: None,
            },
            Match {
                table: 2,
                p1: m1,
                p2: Some(z2),
                result: MatchResult::P1Win,
                games: None,
            },
            Match {
                table: 0,
                p1: m2,
                p2: None,
                result: MatchResult::Bye,
                games: None,
            },
        ],
    };
    let r2 = Round {
        number: 2,
        matches: vec![
            Match {
                table: 1,
                p1: l,
                p2: Some(m2),
                result: MatchResult::P1Win,
                games: None,
            },
            Match {
                table: 2,
                p1: z1,
                p2: Some(m1),
                result: MatchResult::P2Win,
                games: None,
            },
            Match {
                table: 0,
                p1: z2,
                p2: None,
                result: MatchResult::Bye,
                games: None,
            },
        ],
    };
    // Tras 2 rondas: L 6, M1 6, M2 3, Z1 0, Z2 3 (Z2 ya tuvo BYE).
    let out = pair_next_round(&ps, &[r1, r2], &cfg(9)).unwrap();
    let bye = out.round.matches.iter().find(|m| m.p2.is_none()).unwrap();
    assert_eq!(bye.p1, z1, "BYE al único sin BYE del grupo más bajo");
    assert!(out.warnings.is_empty());
}

#[test]
fn revancha_forzada_y_bye_repetido_con_aviso() {
    // 2 jugadores, ronda 2: revancha inevitable.
    let ps = players(2);
    let c = cfg(1);
    let mut r1 = pair_next_round(&ps, &[], &c).unwrap().round;
    r1.matches[0].result = MatchResult::P1Win;
    let out = pair_next_round(&ps, &[r1], &c).unwrap();
    assert!(matches!(
        out.warnings.as_slice(),
        [EngineWarning::ForcedRematch { .. }]
    ));
    // 3 jugadores, ronda 4: todos tuvieron BYE → BYE repetido.
    let ps = players(3);
    let mut rounds: Vec<Round> = Vec::new();
    for _ in 0..3 {
        let mut r = pair_next_round(&ps, &rounds, &c).unwrap();
        assert!(
            r.warnings.is_empty(),
            "las 3 primeras rondas son un todos contra todos"
        );
        for m in &mut r.round.matches {
            if m.p2.is_some() {
                m.result = MatchResult::Draw;
            }
        }
        rounds.push(r.round);
    }
    let out = pair_next_round(&ps, &rounds, &c).unwrap();
    let kinds: Vec<_> = out.warnings.iter().map(std::mem::discriminant).collect();
    assert_eq!(out.warnings.len(), 2, "{:?}", out.warnings);
    assert!(
        out.warnings
            .iter()
            .any(|w| matches!(w, EngineWarning::RepeatedBye { .. }))
    );
    assert!(
        out.warnings
            .iter()
            .any(|w| matches!(w, EngineWarning::ForcedRematch { .. }))
    );
    assert_ne!(kinds[0], kinds[1]);
}

#[test]
fn mesas_fijas() {
    let mut ps = players(8);
    ps[0].fixed_table = Some(3);
    ps[1].fixed_table = Some(3);
    ps[2].fixed_table = Some(10);
    let out = pair_next_round(&ps, &[], &cfg(2)).unwrap();
    let table_of = |id: i64| {
        out.round
            .matches
            .iter()
            .find(|m| m.involves(id))
            .unwrap()
            .table
    };
    let same_match = out
        .round
        .matches
        .iter()
        .any(|m| m.involves(1) && m.involves(2));
    if same_match {
        // Piden la misma mesa en la misma partida: sin conflicto.
        assert_eq!(table_of(1), 3);
    } else {
        // Solo uno puede tener la 3; el otro recibe aviso.
        let (t1, t2) = (table_of(1), table_of(2));
        assert!(t1 == 3 || t2 == 3);
        assert!(
            out.warnings
                .iter()
                .any(|w| matches!(w, EngineWarning::FixedTableIgnored { table: 3, player } if *player == 1 || *player == 2))
        );
    }
    // Mesa física 10 aunque solo haya 4 partidas.
    if !out
        .round
        .matches
        .iter()
        .any(|m| m.involves(3) && (m.involves(1) || m.involves(2)))
    {
        assert_eq!(table_of(3), 10);
    }
    let mut tables: Vec<u32> = out.round.matches.iter().map(|m| m.table).collect();
    tables.sort_unstable();
    tables.dedup();
    assert_eq!(tables.len(), 4, "mesas únicas");
    // Busca una semilla donde 1 y 2 caigan en partidas distintas para forzar el aviso.
    let seed = (0..50)
        .find(|&s| {
            let o = pair_next_round(&ps, &[], &cfg(s)).unwrap();
            !o.round.matches.iter().any(|m| {
                (m.involves(1) && m.involves(2))
                    || (m.involves(3) && (m.involves(1) || m.involves(2)))
            })
        })
        .unwrap();
    let o = pair_next_round(&ps, &[], &cfg(seed)).unwrap();
    assert_eq!(
        o.warnings
            .iter()
            .filter(|w| matches!(w, EngineWarning::FixedTableIgnored { .. }))
            .count(),
        1
    );
}

#[test]
fn p1_es_el_de_mas_puntos_y_mesas_por_puntaje() {
    let ps = players(16);
    let c = cfg(77);
    let mut rounds: Vec<Round> = Vec::new();
    let mut rng = ChaCha8Rng::seed_from_u64(1);
    for _ in 0..4 {
        let out = pair_next_round(&ps, &rounds, &c).unwrap();
        let st = compute_standings(&ps, &rounds, &c.scoring, &c.tiebreak).unwrap();
        let pts = |id: i64| row(&st, id).points;
        let mut prev = (i32::MAX, i32::MAX);
        for m in out.round.matches.iter().filter(|m| m.p2.is_some()) {
            let (a, b) = (pts(m.p1), pts(m.p2.unwrap()));
            assert!(a >= b, "p1 con más puntos");
            let key = (a + b, a);
            assert!(key <= prev, "mesas ordenadas por puntaje");
            prev = key;
        }
        let mut r = out.round;
        for m in &mut r.matches {
            if m.p2.is_some() {
                m.result = if rng.gen_bool(0.5) {
                    MatchResult::P1Win
                } else {
                    MatchResult::P2Win
                };
            }
        }
        rounds.push(r);
    }
}

// ---------------------------------------------------------------------------
// Suizo: simulación con proptest
// ---------------------------------------------------------------------------

/// Puntos y BYE previos calculados de forma independiente (3/1/0).
fn simple_tally(players: &[Player], rounds: &[Round]) -> (HashMap<i64, i64>, HashMap<i64, u32>) {
    let mut pts: HashMap<i64, i64> = players.iter().map(|p| (p.id, 0)).collect();
    let mut byes: HashMap<i64, u32> = players.iter().map(|p| (p.id, 0)).collect();
    for m in rounds.iter().flat_map(|r| &r.matches) {
        match (m.p2, m.result) {
            (None, _) => {
                *pts.get_mut(&m.p1).unwrap() += 3;
                *byes.get_mut(&m.p1).unwrap() += 1;
            }
            (Some(_), MatchResult::P1Win) => *pts.get_mut(&m.p1).unwrap() += 3,
            (Some(p2), MatchResult::P2Win) => *pts.get_mut(&p2).unwrap() += 3,
            (Some(p2), MatchResult::Draw) => {
                *pts.get_mut(&m.p1).unwrap() += 1;
                *pts.get_mut(&p2).unwrap() += 1;
            }
            _ => {}
        }
    }
    (pts, byes)
}

fn meetings(rounds: &[Round]) -> HashMap<(i64, i64), i64> {
    let mut out = HashMap::new();
    for m in rounds.iter().flat_map(|r| &r.matches) {
        if let Some(p2) = m.p2 {
            *out.entry((m.p1.min(p2), m.p1.max(p2))).or_default() += 1;
        }
    }
    out
}

/// (revanchas, BYE previos del que recibe el BYE, grupo del BYE, Σ Δpuntos²).
type Lex = (i64, i64, i64, i64);

struct PairCtx {
    pts: HashMap<i64, i64>,
    byes: HashMap<i64, u32>,
    met: HashMap<(i64, i64), i64>,
    groups: Vec<i64>,
}

impl PairCtx {
    fn new(players: &[Player], rounds: &[Round], active: &[i64]) -> Self {
        let (pts, byes) = simple_tally(players, rounds);
        let mut groups: Vec<i64> = active.iter().map(|id| pts[id]).collect();
        groups.sort_unstable();
        groups.dedup();
        Self {
            pts,
            byes,
            met: meetings(rounds),
            groups,
        }
    }
    fn edge(&self, a: i64, b: Option<i64>) -> Lex {
        match b {
            Some(b) => {
                let d = self.pts[&a] - self.pts[&b];
                (
                    self.met.get(&(a.min(b), a.max(b))).copied().unwrap_or(0),
                    0,
                    0,
                    d * d,
                )
            }
            None => {
                let g = self.groups.partition_point(|&x| x < self.pts[&a]) as i64;
                (0, i64::from(self.byes[&a]), g, 0)
            }
        }
    }
}

fn add(a: Lex, b: Lex) -> Lex {
    (a.0 + b.0, a.1 + b.1, a.2 + b.2, a.3 + b.3)
}

/// Óptimo lexicográfico por DP sobre subconjuntos (n ≤ 10 activos).
fn brute_optimum(ctx: &PairCtx, active: &[i64]) -> Lex {
    let mut nodes: Vec<Option<i64>> = active.iter().map(|&a| Some(a)).collect();
    if nodes.len() % 2 == 1 {
        nodes.push(None);
    }
    let n = nodes.len();
    let full = (1usize << n) - 1;
    let mut dp: Vec<Option<Lex>> = vec![None; 1 << n];
    dp[0] = Some((0, 0, 0, 0));
    for mask in 1..=full {
        if mask.count_ones() % 2 == 1 {
            continue;
        }
        let i = mask.trailing_zeros() as usize;
        let rest = mask & !(1 << i);
        let mut best: Option<Lex> = None;
        for j in (i + 1)..n {
            if rest & (1 << j) == 0 {
                continue;
            }
            let Some(sub) = dp[rest & !(1 << j)] else {
                continue;
            };
            let e = match (nodes[i], nodes[j]) {
                (Some(a), b) => ctx.edge(a, b),
                (None, Some(b)) => ctx.edge(b, None),
                (None, None) => unreachable!(),
            };
            let v = add(sub, e);
            if best.is_none_or(|b| v < b) {
                best = Some(v);
            }
        }
        dp[mask] = best;
    }
    dp[full].unwrap()
}

#[derive(Debug, Clone, Copy)]
struct SimOpts {
    n: usize,
    rounds: u32,
    seed: u64,
    brute: bool,
}

/// Simula un torneo completo verificando todas las propiedades del suizo.
/// Devuelve las rondas generadas (para comprobar determinismo).
fn simulate(o: SimOpts) -> Result<Vec<Round>, TestCaseError> {
    let mut rng = ChaCha8Rng::seed_from_u64(o.seed ^ 0x5EED_0F51_A1A1);
    let use_games = rng.gen_bool(0.5);
    let mut players: Vec<Player> = (0..o.n)
        .map(|i| {
            let mut p = Player::new(i as i64 * 7 + 3, format!("J{i}"));
            if rng.gen_bool(0.1) {
                p.joined_round = Some(rng.gen_range(2..=3));
            }
            if rng.gen_bool(0.03) {
                p.fixed_table = Some(rng.gen_range(1..=(o.n as u32 / 2 + 2)));
            }
            p
        })
        .collect();
    let presets = [
        TiebreakPreset::Bandai,
        TiebreakPreset::Pokemon,
        TiebreakPreset::Konami,
        TiebreakPreset::Magic,
    ];
    let c = SwissConfig {
        scoring: ScoringConfig::default(),
        tiebreak: preset(presets[rng.gen_range(0..4)]),
        seed: o.seed,
    };
    let mut rounds: Vec<Round> = Vec::new();
    for k in 1..=o.rounds {
        if k > 1 {
            for p in &mut players {
                if p.is_active_in(k) && rng.gen_bool(0.04) {
                    p.dropped_after_round = Some(k - 1);
                }
            }
        }
        let active: Vec<i64> = players
            .iter()
            .filter(|p| p.is_active_in(k))
            .map(|p| p.id)
            .collect();
        if active.len() < 2 {
            prop_assert_eq!(
                pair_next_round(&players, &rounds, &c),
                Err(EngineError::NotEnoughPlayers(2))
            );
            break;
        }
        let out = pair_next_round(&players, &rounds, &c)
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        let r = &out.round;
        prop_assert_eq!(r.number, k);

        // Cada activo exactamente una vez; nadie más.
        let mut seen: Vec<i64> = r
            .matches
            .iter()
            .flat_map(|m| std::iter::once(m.p1).chain(m.p2))
            .collect();
        seen.sort_unstable();
        let mut want = active.clone();
        want.sort_unstable();
        prop_assert_eq!(&seen, &want);
        let byes_here: Vec<&Match> = r.matches.iter().filter(|m| m.p2.is_none()).collect();
        prop_assert_eq!(byes_here.len(), active.len() % 2);
        for m in &r.matches {
            if m.p2.is_none() {
                prop_assert_eq!((m.table, m.result), (0, MatchResult::Bye));
            } else {
                prop_assert!(m.table > 0);
                prop_assert_eq!(m.result, MatchResult::Pending);
            }
        }
        let mut tables: Vec<u32> = r
            .matches
            .iter()
            .filter(|m| m.p2.is_some())
            .map(|m| m.table)
            .collect();
        let len = tables.len();
        tables.sort_unstable();
        tables.dedup();
        prop_assert_eq!(tables.len(), len, "mesas repetidas");

        let ctx = PairCtx::new(&players, &rounds, &active);
        // Avisos coherentes con el emparejamiento.
        let mut ours: Lex = (0, 0, 0, 0);
        let mut rematches = 0;
        for m in &r.matches {
            let e = ctx.edge(m.p1, m.p2);
            ours = add(ours, e);
            if let Some(p2) = m.p2
                && e.0 > 0
            {
                rematches += 1;
                let warned = out
                    .warnings
                    .iter()
                    .any(|w| matches!(w, EngineWarning::ForcedRematch { p1, p2: q } if (*p1, *q) == (m.p1, p2)));
                prop_assert!(warned, "falta ForcedRematch");
            }
            if m.p2.is_none() && ctx.byes[&m.p1] > 0 {
                let warned = out
                    .warnings
                    .contains(&EngineWarning::RepeatedBye { player: m.p1 });
                prop_assert!(warned, "falta RepeatedBye");
            }
        }
        let forced = out
            .warnings
            .iter()
            .filter(|w| matches!(w, EngineWarning::ForcedRematch { .. }))
            .count();
        prop_assert_eq!(forced, rematches);
        let repeated = out
            .warnings
            .iter()
            .filter(|w| matches!(w, EngineWarning::RepeatedBye { .. }))
            .count();
        prop_assert_eq!(repeated as i64, i64::from(ours.1 > 0));

        if k > 1 {
            let n_act = active.len();
            if o.brute && n_act <= 10 {
                // Óptimo exacto: sin revanchas si se puede, sin 2.º BYE si se
                // puede, BYE al grupo más bajo posible y Σ Δ² mínima.
                prop_assert_eq!(ours, brute_optimum(&ctx, &active), "ronda {}", k);
            }
            // Dirac: con k−1 < n/2 rondas previas siempre hay emparejamiento sin revanchas.
            if 2 * (k as usize - 1) < n_act {
                prop_assert_eq!(
                    forced,
                    0,
                    "revancha evitable en ronda {} con {} activos",
                    k,
                    n_act
                );
            }
            // Con k ≤ (n−1)/2 cualquier jugador puede recibir el BYE sin revanchas.
            if n_act % 2 == 1 && 2 * (k as usize) < n_act {
                let bye = byes_here[0].p1;
                let without: Vec<i64> = active
                    .iter()
                    .copied()
                    .filter(|id| ctx.byes[id] == 0)
                    .collect();
                if without.is_empty() {
                    prop_assert!(ctx.byes[&bye] > 0);
                } else {
                    prop_assert_eq!(ctx.byes[&bye], 0, "BYE repetido evitable");
                    let min_pts = without.iter().map(|id| ctx.pts[id]).min().unwrap();
                    prop_assert_eq!(ctx.pts[&bye], min_pts, "BYE fuera del grupo más bajo");
                }
            }
        }

        // Resultados aleatorios.
        let mut round = out.round;
        for m in &mut round.matches {
            if m.p2.is_none() {
                continue;
            }
            let x: f64 = rng.r#gen();
            let (res, g) = if x < 0.42 {
                (
                    MatchResult::P1Win,
                    GameScore {
                        p1: 2,
                        p2: rng.gen_range(0..2),
                        draws: 0,
                    },
                )
            } else if x < 0.84 {
                (
                    MatchResult::P2Win,
                    GameScore {
                        p1: rng.gen_range(0..2),
                        p2: 2,
                        draws: 0,
                    },
                )
            } else if x < 0.94 {
                (
                    MatchResult::Draw,
                    GameScore {
                        p1: 1,
                        p2: 1,
                        draws: rng.gen_range(0..2),
                    },
                )
            } else {
                (
                    MatchResult::DoubleLoss,
                    GameScore {
                        p1: 0,
                        p2: 0,
                        draws: 1,
                    },
                )
            };
            m.result = res;
            m.games = (use_games && rng.gen_bool(0.9)).then_some(g);
        }
        rounds.push(round);

        // La clasificación siempre es coherente.
        let st = compute_standings(&players, &rounds, &c.scoring, &c.tiebreak)
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        check_standings(&st, players.len())?;
    }
    // Todos los presets sobre el torneo final.
    for p in presets {
        let st = compute_standings(&players, &rounds, &c.scoring, &preset(p))
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        check_standings(&st, players.len())?;
    }
    Ok(rounds)
}

fn check_standings(st: &Standings, n: usize) -> Result<(), TestCaseError> {
    prop_assert_eq!(st.rows.len(), n);
    for (i, r) in st.rows.iter().enumerate() {
        prop_assert!(r.mw >= -TOL && r.mw <= 1.0 + TOL);
        prop_assert!(r.omw >= -TOL && r.omw <= 1.0 + TOL);
        prop_assert!(r.oomw >= -TOL && r.oomw <= 1.0 + TOL);
        if i == 0 {
            prop_assert_eq!(r.rank, 1);
        } else {
            let prev = &st.rows[i - 1];
            prop_assert!(prev.points >= r.points);
            prop_assert!(r.rank == prev.rank || r.rank == i as u32 + 1);
            if r.rank == prev.rank {
                prop_assert_eq!(r.points, prev.points);
            }
        }
    }
    Ok(())
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(3000))]
    /// Torneos pequeños (3-10 jugadores) contra fuerza bruta en cada ronda.
    #[test]
    fn suizo_pequeno_contra_fuerza_bruta(n in 3usize..=10, rounds in 2u32..=7, seed in any::<u64>()) {
        simulate(SimOpts { n, rounds, seed, brute: true })?;
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(500))]
    /// Torneos medianos (11-40 jugadores).
    #[test]
    fn suizo_mediano(n in 11usize..=40, rounds in 3u32..=6, seed in any::<u64>()) {
        simulate(SimOpts { n, rounds, seed, brute: false })?;
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(40))]
    /// Torneos grandes (41-128 jugadores).
    #[test]
    fn suizo_grande(n in 41usize..=128, rounds in 5u32..=7, seed in any::<u64>()) {
        simulate(SimOpts { n, rounds, seed, brute: false })?;
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(300))]
    /// Misma semilla y mismo estado → mismas rondas.
    #[test]
    fn suizo_determinista(n in 3usize..=24, rounds in 1u32..=5, seed in any::<u64>()) {
        let a = simulate(SimOpts { n, rounds, seed, brute: false })?;
        let b = simulate(SimOpts { n, rounds, seed, brute: false })?;
        prop_assert_eq!(a, b);
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(5_000))]
    /// Versión exhaustiva (lenta): `cargo test --test engine_swiss -- --ignored`.
    #[test]
    #[ignore]
    fn suizo_exhaustivo(n in 3usize..=128, rounds in 2u32..=8, seed in any::<u64>()) {
        simulate(SimOpts { n, rounds, seed, brute: n <= 10 })?;
    }
}

// ---------------------------------------------------------------------------
// Todos contra todos
// ---------------------------------------------------------------------------

#[test]
fn todos_contra_todos_cada_par_una_vez() {
    for n in 2..=16usize {
        for seed in [0u64, 1, 99] {
            let ps = players(n);
            let rounds = schedule(&ps, seed).unwrap();
            assert_eq!(rounds.len(), if n % 2 == 0 { n - 1 } else { n }, "n = {n}");
            let mut pairs = HashSet::new();
            let mut byes: HashMap<i64, u32> = HashMap::new();
            for (i, r) in rounds.iter().enumerate() {
                assert_eq!(r.number as usize, i + 1);
                let mut seen: Vec<i64> = r
                    .matches
                    .iter()
                    .flat_map(|m| std::iter::once(m.p1).chain(m.p2))
                    .collect();
                seen.sort_unstable();
                assert_eq!(
                    seen,
                    (1..=n as i64).collect::<Vec<_>>(),
                    "cada jugador una vez por ronda"
                );
                let real: Vec<&Match> = r.matches.iter().filter(|m| m.p2.is_some()).collect();
                assert_eq!(
                    real.iter().map(|m| m.table).collect::<Vec<_>>(),
                    (1..=real.len() as u32).collect::<Vec<_>>()
                );
                for m in &r.matches {
                    match m.p2 {
                        Some(b) => {
                            assert_eq!(m.result, MatchResult::Pending);
                            assert!(pairs.insert((m.p1.min(b), m.p1.max(b))), "par repetido");
                        }
                        None => {
                            assert_eq!((m.table, m.result), (0, MatchResult::Bye));
                            *byes.entry(m.p1).or_default() += 1;
                        }
                    }
                }
                assert_eq!(r.matches.iter().filter(|m| m.p2.is_none()).count(), n % 2);
            }
            assert_eq!(pairs.len(), n * (n - 1) / 2, "todos los pares");
            assert!(byes.values().all(|&b| b == 1));
            assert_eq!(byes.len(), if n % 2 == 1 { n } else { 0 });
            // Determinista.
            assert_eq!(schedule(&ps, seed).unwrap(), rounds);
        }
    }
    let ps = players(8);
    assert_ne!(schedule(&ps, 1).unwrap(), schedule(&ps, 2).unwrap());
}

#[test]
fn todos_contra_todos_clasificacion() {
    assert_eq!(
        ROUND_ROBIN_TIEBREAK,
        [Tiebreaker::HeadToHead, Tiebreaker::Gw, Tiebreaker::Omw]
    );
    // 3 jugadores en ciclo + 1 que pierde todo: el ciclo queda empatado por
    // enfrentamiento directo y lo decide GW%.
    let ps = players(4);
    let mut rounds = schedule(&ps, 4).unwrap();
    let wins = |a: i64, b: i64| (a, b) == (1, 2) || (a, b) == (2, 3) || (a, b) == (3, 1) || b == 4;
    for r in &mut rounds {
        for m in &mut r.matches {
            if let Some(b) = m.p2 {
                let p1_wins = wins(m.p1, b);
                m.result = if p1_wins {
                    MatchResult::P1Win
                } else {
                    MatchResult::P2Win
                };
                // El 1 gana todo 2-0; los demás 2-1.
                let winner = if p1_wins { m.p1 } else { b };
                let lg = if winner == 1 { 0 } else { 1 };
                m.games = Some(if p1_wins {
                    GameScore {
                        p1: 2,
                        p2: lg,
                        draws: 0,
                    }
                } else {
                    GameScore {
                        p1: lg,
                        p2: 2,
                        draws: 0,
                    }
                });
            }
        }
    }
    let s = compute_standings(
        &ps,
        &rounds,
        &ScoringConfig::default(),
        &round_robin_tiebreak(),
    )
    .unwrap();
    let ids: Vec<i64> = s.rows.iter().map(|r| r.player_id).collect();
    assert_eq!(ids[0], 1, "mejor GW% dentro del ciclo");
    assert_eq!(ids[3], 4);
    assert_eq!(
        s.rows.iter().map(|r| r.rank).collect::<Vec<_>>(),
        vec![1, 2, 3, 4]
    );
}

// ---------------------------------------------------------------------------
// Rendimiento
// ---------------------------------------------------------------------------

#[test]
fn rendimiento_128_jugadores_7_rondas() {
    let ps = players(128);
    let c = cfg(2026);
    let mut rng = ChaCha8Rng::seed_from_u64(3);
    let mut rounds: Vec<Round> = Vec::new();
    let t = std::time::Instant::now();
    for _ in 0..7 {
        let mut r = pair_next_round(&ps, &rounds, &c).unwrap();
        assert!(r.warnings.is_empty());
        for m in &mut r.round.matches {
            if m.p2.is_some() {
                m.result = if rng.gen_bool(0.5) {
                    MatchResult::P1Win
                } else {
                    MatchResult::P2Win
                };
            }
        }
        rounds.push(r.round);
    }
    let s = compute_standings(&ps, &rounds, &c.scoring, &c.tiebreak).unwrap();
    let el = t.elapsed();
    assert_eq!(s.rows.len(), 128);
    // 128 = 2^7: tras 7 rondas queda exactamente un invicto.
    assert_eq!(s.rows.iter().filter(|r| r.points == 21).count(), 1);
    assert!(el.as_secs_f64() < 1.0, "tardó {el:?}");
}

/// MTR Apéndice C: un juego empatado vale 1 punto de juego de 3 (1/3), no ½.
/// Marcador 1-1-1 → (3 + 1) / 9 = 0.444…
#[test]
fn gw_juego_empatado_vale_un_tercio() {
    use tcg_store_manager_lib::engine::standings::compute_standings;
    use tcg_store_manager_lib::engine::*;
    let players = vec![Player::new(1, "A"), Player::new(2, "B")];
    let rounds = vec![Round {
        number: 1,
        matches: vec![Match {
            table: 1,
            p1: 1,
            p2: Some(2),
            result: MatchResult::Draw,
            games: Some(GameScore {
                p1: 1,
                p2: 1,
                draws: 1,
            }),
        }],
    }];
    let cfg = TiebreakConfig::preset(TiebreakPreset::Magic);
    let st = compute_standings(&players, &rounds, &ScoringConfig::default(), &cfg).unwrap();
    for row in &st.rows {
        let gw = row.gw.expect("con marcador debe haber GW%");
        assert!((gw - 4.0 / 9.0).abs() < 1e-9, "gw = {gw}");
    }
}
