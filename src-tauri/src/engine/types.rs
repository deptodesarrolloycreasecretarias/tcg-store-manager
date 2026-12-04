//! Tipos compartidos del motor de torneos.
//!
//! El motor es **puro**: sin BD, sin HTTP y sin reloj. Recibe el estado
//! completo del torneo y devuelve resultados nuevos. Todo es serializable para
//! que la fase 4 pueda guardarlo y enviarlo al frontend tal cual.
//!
//! Regla de oro: con el mismo estado y la misma semilla, el resultado es
//! siempre idéntico (reproducible).

use serde::{Deserialize, Serialize};

/// Identificador del jugador (en la fase 4 será el id de la inscripción).
pub type PlayerId = i64;

/// Un jugador inscrito en el torneo.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Player {
    pub id: PlayerId,
    /// Nombre para mostrar (solo informativo; el motor nunca lo usa para decidir).
    pub name: String,
    /// Siembra para eliminación directa (1 = mejor). `None` = sin siembra.
    #[serde(default)]
    pub seed: Option<u32>,
    /// Ronda (1-based) en la que se retiró **después de jugarla**. `Some(3)`
    /// significa que jugó (o recibió resultado de) la ronda 3 y no se empareja
    /// desde la 4. `Some(0)` = se retiró antes de la ronda 1.
    #[serde(default)]
    pub dropped_after_round: Option<u32>,
    /// Primera ronda que juega (inscripción tardía). `None` o `Some(1)` = desde
    /// el inicio. Las rondas anteriores cuentan como derrotas sin oponente.
    #[serde(default)]
    pub joined_round: Option<u32>,
    /// Mesa fija solicitada (accesibilidad). El motor la respeta si puede.
    #[serde(default)]
    pub fixed_table: Option<u32>,
}

impl Player {
    pub fn new(id: PlayerId, name: impl Into<String>) -> Self {
        Self {
            id,
            name: name.into(),
            seed: None,
            dropped_after_round: None,
            joined_round: None,
            fixed_table: None,
        }
    }

    /// ¿Debe emparejarse en la ronda `round` (1-based)?
    pub fn is_active_in(&self, round: u32) -> bool {
        let joined = self.joined_round.unwrap_or(1);
        let not_dropped = self.dropped_after_round.is_none_or(|d| round <= d);
        round >= joined && not_dropped
    }
}

/// Resultado de una partida.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum MatchResult {
    /// Aún sin resultado.
    Pending,
    P1Win,
    P2Win,
    Draw,
    /// Ambos pierden (p. ej. tiempo agotado en reglas Bandai).
    DoubleLoss,
    /// Partida sin oponente (`p2 == None`): victoria para `p1`.
    Bye,
}

impl MatchResult {
    pub fn is_final(self) -> bool {
        !matches!(self, MatchResult::Pending)
    }
}

/// Marcador en juegos (solo cuando la partida es al mejor de 3 o más).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameScore {
    pub p1: u8,
    pub p2: u8,
    #[serde(default)]
    pub draws: u8,
}

/// Una partida de una ronda.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Match {
    /// Número de mesa (1 = mesa principal). Los BYE no tienen mesa: 0.
    pub table: u32,
    pub p1: PlayerId,
    /// `None` = BYE.
    pub p2: Option<PlayerId>,
    pub result: MatchResult,
    #[serde(default)]
    pub games: Option<GameScore>,
}

impl Match {
    pub fn is_bye(&self) -> bool {
        self.p2.is_none()
    }
    pub fn involves(&self, id: PlayerId) -> bool {
        self.p1 == id || self.p2 == Some(id)
    }
    pub fn opponent_of(&self, id: PlayerId) -> Option<PlayerId> {
        if self.p1 == id {
            self.p2
        } else if self.p2 == Some(id) {
            Some(self.p1)
        } else {
            None
        }
    }
}

/// Una ronda (suizo o todos contra todos).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Round {
    /// 1-based.
    pub number: u32,
    pub matches: Vec<Match>,
}

/// Puntos por resultado.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoringConfig {
    pub win: i32,
    pub draw: i32,
    pub loss: i32,
}

impl Default for ScoringConfig {
    fn default() -> Self {
        Self {
            win: 3,
            draw: 1,
            loss: 0,
        }
    }
}

/// Cómo se calcula el % de victorias (MW%) de un jugador **cuando se usa como
/// oponente** en OMW%/OOMW%.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum MwMode {
    /// MTG / Bandai / Konami: puntos ÷ (puntos de victoria × rondas jugadas).
    /// El BYE cuenta como victoria y como ronda jugada.
    MatchPoints,
    /// Pokémon: (victorias + ½ empates) ÷ rondas jugadas, donde el BYE **no**
    /// cuenta ni como victoria ni como ronda jugada.
    PokemonWins,
}

/// Criterios de desempate (se aplican en orden, después de los puntos).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Tiebreaker {
    /// Promedio del MW% de los oponentes (sin BYE).
    Omw,
    /// Promedio del OMW% de los oponentes.
    Oomw,
    /// % de juegos ganados propio (empate = ½). Requiere `GameScore`.
    Gw,
    /// Promedio del GW% de los oponentes.
    Ogw,
    /// Enfrentamiento directo. Ver `HeadToHeadMode`.
    HeadToHead,
    /// Konami: suma de los cuadrados de las rondas perdidas (mayor = mejor).
    LossRoundSquares,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum HeadToHeadMode {
    /// Pokémon: solo si hay exactamente 2 empatados y jugaron entre sí.
    ExactlyTwo,
    /// Solo si todos los empatados jugaron entre sí (evita ciclos A>B>C>A).
    AllPlayedEachOther,
}

/// Configuración de desempates.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TiebreakConfig {
    pub order: Vec<Tiebreaker>,
    pub mw_mode: MwMode,
    /// Piso del MW% (y del GW%) de cada oponente: 0.33 MTG/Bandai, 0.25 Pokémon.
    pub mw_floor: Option<f64>,
    /// Tope del MW% de cada oponente (Pokémon: 1.0).
    pub mw_cap: Option<f64>,
    /// Tope del MW% de un oponente que se retiró (Pokémon: 0.75).
    pub dropped_mw_cap: Option<f64>,
    /// Redondear OMW%/OOMW% a una décima de punto porcentual (Konami).
    pub round_to_tenth_percent: bool,
    pub head_to_head: HeadToHeadMode,
}

/// Presets por juego (ver PROPUESTA.md, sección 4.3).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TiebreakPreset {
    Bandai,
    Pokemon,
    Konami,
    Magic,
    Custom,
}

impl TiebreakConfig {
    pub fn preset(p: TiebreakPreset) -> Self {
        use Tiebreaker::*;
        match p {
            // El enfrentamiento directo al final es decisión de la app: Bandai
            // no define qué hacer tras OOMW% y, con 4 jugadores y 3 rondas,
            // los dos 2-1 (y los dos 1-2) siempre empatan en todo lo demás.
            TiebreakPreset::Bandai => Self {
                order: vec![Omw, Oomw, HeadToHead],
                mw_mode: MwMode::MatchPoints,
                mw_floor: Some(0.33),
                mw_cap: Some(1.0),
                dropped_mw_cap: None,
                round_to_tenth_percent: false,
                head_to_head: HeadToHeadMode::AllPlayedEachOther,
            },
            TiebreakPreset::Pokemon => Self {
                order: vec![Omw, Oomw, HeadToHead],
                mw_mode: MwMode::PokemonWins,
                mw_floor: Some(0.25),
                mw_cap: Some(1.0),
                dropped_mw_cap: Some(0.75),
                round_to_tenth_percent: false,
                head_to_head: HeadToHeadMode::ExactlyTwo,
            },
            TiebreakPreset::Konami => Self {
                order: vec![Omw, Oomw, LossRoundSquares],
                mw_mode: MwMode::MatchPoints,
                mw_floor: None,
                mw_cap: None,
                dropped_mw_cap: None,
                round_to_tenth_percent: true,
                head_to_head: HeadToHeadMode::AllPlayedEachOther,
            },
            TiebreakPreset::Magic => Self {
                order: vec![Omw, Gw, Ogw],
                mw_mode: MwMode::MatchPoints,
                mw_floor: Some(0.33),
                mw_cap: Some(1.0),
                dropped_mw_cap: None,
                round_to_tenth_percent: false,
                head_to_head: HeadToHeadMode::AllPlayedEachOther,
            },
            // Punto de partida editable por la tienda.
            TiebreakPreset::Custom => Self::preset(TiebreakPreset::Bandai),
        }
    }
}

/// Fila de la clasificación.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandingRow {
    pub player_id: PlayerId,
    /// Posición. Empates totales comparten posición: 1, 2, 2, 4.
    pub rank: u32,
    pub points: i32,
    pub wins: u32,
    pub losses: u32,
    pub draws: u32,
    pub byes: u32,
    pub rounds_played: u32,
    /// MW% propio (según `mw_mode`, con piso/tope aplicados), 0..1.
    pub mw: f64,
    pub omw: f64,
    pub oomw: f64,
    pub gw: Option<f64>,
    pub ogw: Option<f64>,
    pub loss_round_squares: u32,
    pub dropped: bool,
}

/// Clasificación completa.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Standings {
    pub rows: Vec<StandingRow>,
}

/// Aviso del motor para el organizador (no es un error).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum EngineWarning {
    /// No se pudo evitar una revancha.
    ForcedRematch { p1: PlayerId, p2: PlayerId },
    /// Un jugador recibe un segundo BYE porque no había alternativa.
    RepeatedBye { player: PlayerId },
    /// Empate total que cruza el corte (p. ej. dos jugadores en el lugar 8 con Top 8).
    TieAtCut { rank: u32, players: Vec<PlayerId> },
    /// No se pudo respetar una mesa fija.
    FixedTableIgnored { player: PlayerId, table: u32 },
}

/// Errores del motor (entradas inválidas). Mensajes en español.
#[derive(Debug, Clone, PartialEq, thiserror::Error, Serialize)]
#[serde(tag = "code", content = "message", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum EngineError {
    #[error("Se necesitan al menos {0} jugadores activos")]
    NotEnoughPlayers(usize),
    #[error("La ronda anterior tiene partidas sin resultado")]
    PendingMatches,
    #[error("Jugador desconocido: {0}")]
    UnknownPlayer(PlayerId),
    #[error("Jugador repetido: {0}")]
    DuplicatePlayer(PlayerId),
    #[error("Resultado inválido: {0}")]
    InvalidResult(String),
    #[error("Estado inválido: {0}")]
    InvalidState(String),
}

pub type EngineResult<T> = Result<T, EngineError>;
