//! `TournamentConfig`: el JSON de configuración de un torneo (y de una
//! plantilla), sus valores por defecto según el juego y su validación.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, SqliteConnection};

use crate::{
    engine::{ScoringConfig, TiebreakConfig, TiebreakPreset},
    error::{ApiError, ApiResult},
    money::parse_credits,
};

/// Formato del torneo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Format {
    Swiss,
    SwissTop,
    SingleElim,
    DoubleElim,
    RoundRobin,
}

impl Format {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Swiss => "SWISS",
            Self::SwissTop => "SWISS_TOP",
            Self::SingleElim => "SINGLE_ELIM",
            Self::DoubleElim => "DOUBLE_ELIM",
            Self::RoundRobin => "ROUND_ROBIN",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        serde_json::from_value(Value::String(s.trim().to_string())).ok()
    }

    /// SWISS o SWISS_TOP.
    pub fn is_swiss(self) -> bool {
        matches!(self, Self::Swiss | Self::SwissTop)
    }

    /// SINGLE_ELIM o DOUBLE_ELIM (sin suizo).
    pub fn is_elimination(self) -> bool {
        matches!(self, Self::SingleElim | Self::DoubleElim)
    }

    /// Mínimo de jugadores activos para iniciar.
    pub fn min_players(self) -> usize {
        if self == Self::DoubleElim { 3 } else { 2 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TimeoutResult {
    Draw,
    DoubleLoss,
    Organizer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Decklist {
    #[serde(rename = "NONE")]
    NoDecklist,
    Archetype,
    List,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Seeding {
    Random,
    Manual,
}

/// Rango de posiciones premiadas (`from..=to`) con los créditos de cada una.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrizeRange {
    pub from: u32,
    pub to: u32,
    pub credits: f64,
}

/// Configuración completa del torneo (mismo JSON que en `docs/API_FASE4.md`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TournamentConfig {
    pub format: Format,
    pub rounds: Option<u32>,
    pub top_cut: Option<u32>,
    pub best_of: u8,
    pub top_best_of: u8,
    pub round_minutes: Option<u32>,
    pub top_round_minutes: Option<u32>,
    pub timeout_result: TimeoutResult,
    pub scoring: ScoringConfig,
    pub allow_draws: bool,
    pub tiebreak_preset: TiebreakPreset,
    pub tiebreak: TiebreakConfig,
    pub entry_fee: f64,
    pub max_players: Option<u32>,
    pub late_registration: bool,
    pub late_registration_until_round: Option<u32>,
    pub prizes: Vec<PrizeRange>,
    pub decklist: Decklist,
    pub third_place_match: bool,
    pub grand_final_reset: bool,
    pub seeding: Seeding,
    pub points_multiplier: f64,
    /// Fase 5: si el torneo da puntos de ranking. Las configs guardadas antes
    /// de la fase 5 no lo traen y valen `true`.
    #[serde(default = "default_true")]
    pub counts_for_ranking: bool,
    /// Fase 6: los jugadores pueden reportar sus resultados desde la red.
    #[serde(default)]
    pub self_report: bool,
    /// Si los dos jugadores reportan lo mismo, se aplica sin el staff. Por
    /// defecto no: nada acredita quién envía cada reporte, así que el staff
    /// confirma con un clic.
    #[serde(default)]
    pub self_report_auto_apply: bool,
}

fn default_true() -> bool {
    true
}

impl TournamentConfig {
    /// Costo de inscripción en centésimos (la config ya validada tiene como
    /// máximo 2 decimales).
    pub fn entry_fee_c(&self) -> i64 {
        (self.entry_fee * 100.0).round() as i64
    }

    /// Créditos del premio de la posición `pos`, en centésimos.
    pub fn prize_for(&self, pos: u32) -> Option<i64> {
        self.prizes
            .iter()
            .find(|p| (p.from..=p.to).contains(&pos))
            .map(|p| (p.credits * 100.0).round() as i64)
    }

    /// Duración del temporizador de una ronda del suizo/RR, en segundos.
    pub fn round_seconds(&self) -> Option<i64> {
        self.round_minutes.map(|m| i64::from(m) * 60)
    }

    /// Duración del temporizador de una fase de eliminación: `topRoundMinutes`
    /// en el top cut (fase 2) y `roundMinutes` en la eliminación pura.
    pub fn phase_seconds(&self, order: i64) -> Option<i64> {
        if order >= 2 {
            self.top_round_minutes.map(|m| i64::from(m) * 60)
        } else {
            self.round_seconds()
        }
    }

    pub fn from_json(s: &str) -> ApiResult<Self> {
        serde_json::from_str(s).map_err(|e| ApiError::internal(format!("config de torneo: {e}")))
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| "{}".into())
    }
}

// ---------------------------------------------------------------------------
// Juego y valores por defecto
// ---------------------------------------------------------------------------

/// Datos del juego que definen los valores por defecto.
#[derive(Debug, Clone, FromRow)]
pub struct GameInfo {
    pub id: i64,
    pub name: String,
    pub preset: String,
    pub win: i64,
    pub draw: i64,
    pub allow_draws: bool,
    pub mw_floor: Option<f64>,
    pub mw_cap: Option<f64>,
}

pub async fn load_game(conn: &mut SqliteConnection, id: i64) -> ApiResult<GameInfo> {
    sqlx::query_as(
        "SELECT id, nombre AS name, preset_desempate AS preset, puntos_victoria AS win,
                puntos_empate AS draw, permite_empate AS allow_draws, piso_mw AS mw_floor,
                tope_mw AS mw_cap
         FROM juegos WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| ApiError::not_found("No se encontró el juego"))
}

/// Configuración por defecto para un juego y formato (tabla "Valores por
/// defecto" del contrato).
pub fn defaults(game: &GameInfo, format: Format) -> TournamentConfig {
    let preset: TiebreakPreset = serde_json::from_value(Value::String(game.preset.clone()))
        .unwrap_or(TiebreakPreset::Custom);
    // Todos contra todos: el enfrentamiento directo es concluyente porque todos
    // juegan contra todos (engine::round_robin::round_robin_tiebreak).
    let (tiebreak_preset, mut tiebreak) = if format == Format::RoundRobin {
        (
            TiebreakPreset::Custom,
            crate::engine::round_robin::round_robin_tiebreak(),
        )
    } else {
        (preset, TiebreakConfig::preset(preset))
    };
    tiebreak.mw_floor = game.mw_floor;
    tiebreak.mw_cap = game.mw_cap;
    TournamentConfig {
        format,
        rounds: None,
        top_cut: None,
        best_of: 1,
        top_best_of: 1,
        round_minutes: Some(30),
        top_round_minutes: Some(30),
        timeout_result: if preset == TiebreakPreset::Bandai {
            TimeoutResult::DoubleLoss
        } else {
            TimeoutResult::Draw
        },
        scoring: ScoringConfig {
            win: game.win as i32,
            draw: game.draw as i32,
            loss: 0,
        },
        allow_draws: game.allow_draws,
        tiebreak_preset,
        tiebreak,
        entry_fee: 0.0,
        max_players: None,
        late_registration: true,
        late_registration_until_round: Some(2),
        prizes: Vec::new(),
        decklist: Decklist::Archetype,
        third_place_match: false,
        grand_final_reset: true,
        seeding: Seeding::Random,
        points_multiplier: 1.0,
        counts_for_ranking: true,
        self_report: false,
        self_report_auto_apply: false,
    }
}

// ---------------------------------------------------------------------------
// Mezcla parcial y validación
// ---------------------------------------------------------------------------

/// Mezcla recursiva: los objetos se combinan campo por campo; cualquier otro
/// valor (incluidos arreglos y `null`) reemplaza al anterior.
fn deep_merge(base: &mut Value, patch: &Value) {
    match (base, patch) {
        (Value::Object(b), Value::Object(p)) => {
            for (k, v) in p {
                match b.get_mut(k) {
                    Some(slot) if slot.is_object() && v.is_object() => deep_merge(slot, v),
                    _ => {
                        b.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (b, p) => *b = p.clone(),
    }
}

/// Aplica una config parcial (JSON) sobre `base`. No valida reglas de negocio:
/// para eso está [`validate`].
pub fn merge(base: &TournamentConfig, patch: &Value) -> ApiResult<TournamentConfig> {
    if !patch.is_object() {
        return Err(ApiError::validation(
            "La configuración del torneo debe ser un objeto",
        ));
    }
    let mut value = serde_json::to_value(base).map_err(ApiError::internal)?;
    deep_merge(&mut value, patch);
    serde_json::from_value(value).map_err(|e| {
        ApiError::validation("La configuración del torneo tiene campos con un formato incorrecto")
            .with_field("detail", e.to_string())
    })
}

fn check_minutes(v: Option<u32>, label: &str) -> ApiResult<()> {
    if let Some(m) = v
        && !(5..=180).contains(&m)
    {
        return Err(ApiError::validation(format!(
            "{label} debe estar entre 5 y 180 minutos"
        )));
    }
    Ok(())
}

fn check_best_of(v: u8, label: &str) -> ApiResult<()> {
    if ![1, 3, 5].contains(&v) {
        return Err(ApiError::validation(format!("{label} debe ser 1, 3 o 5")));
    }
    Ok(())
}

fn check_ratio(v: Option<f64>, label: &str) -> ApiResult<()> {
    if let Some(x) = v
        && !(x.is_finite() && (0.0..=1.0).contains(&x))
    {
        return Err(ApiError::validation(format!(
            "{label} debe estar entre 0 y 1"
        )));
    }
    Ok(())
}

/// Valida la config y normaliza las cantidades de créditos.
pub fn validate(cfg: &mut TournamentConfig) -> ApiResult<()> {
    // En todos contra todos las rondas las fija el calendario (n−1 o n).
    if let Some(r) = cfg.rounds
        && cfg.format != Format::RoundRobin
        && !(1..=20).contains(&r)
    {
        return Err(ApiError::validation("Las rondas deben estar entre 1 y 20"));
    }
    if let Some(c) = cfg.top_cut
        && ![2, 4, 8, 16, 32].contains(&c)
    {
        return Err(ApiError::validation("El top cut debe ser 2, 4, 8, 16 o 32"));
    }
    check_best_of(cfg.best_of, "El número de juegos por partida (bestOf)")?;
    check_best_of(
        cfg.top_best_of,
        "El número de juegos del top cut (topBestOf)",
    )?;
    check_minutes(cfg.round_minutes, "El tiempo por ronda")?;
    check_minutes(cfg.top_round_minutes, "El tiempo por ronda del top cut")?;
    let s = cfg.scoring;
    if !(s.win > s.draw && s.draw >= s.loss && s.loss >= 0) {
        return Err(ApiError::validation(
            "Los puntos deben cumplir victoria > empate ≥ derrota ≥ 0",
        ));
    }

    let order = &cfg.tiebreak.order;
    if order
        .iter()
        .enumerate()
        .any(|(i, t)| order[..i].contains(t))
    {
        return Err(ApiError::validation(
            "El orden de desempates no puede repetir criterios",
        ));
    }
    check_ratio(cfg.tiebreak.mw_floor, "El piso de MW%")?;
    check_ratio(cfg.tiebreak.mw_cap, "El tope de MW%")?;
    check_ratio(
        cfg.tiebreak.dropped_mw_cap,
        "El tope de MW% de los retirados",
    )?;
    if let (Some(f), Some(c)) = (cfg.tiebreak.mw_floor, cfg.tiebreak.mw_cap)
        && f > c
    {
        return Err(ApiError::validation(
            "El piso de MW% no puede ser mayor que el tope",
        ));
    }

    let fee = parse_credits(cfg.entry_fee, "El costo de inscripción")?;
    if fee < 0 {
        return Err(ApiError::validation(
            "El costo de inscripción no puede ser negativo",
        ));
    }
    cfg.entry_fee = fee as f64 / 100.0;

    if let Some(m) = cfg.max_players
        && m < 2
    {
        return Err(ApiError::validation(
            "El cupo debe ser de al menos 2 jugadores",
        ));
    }
    if let Some(r) = cfg.late_registration_until_round
        && r < 1
    {
        return Err(ApiError::validation(
            "La última ronda de inscripción tardía debe ser al menos 1",
        ));
    }

    if cfg.prizes.len() > 64 {
        return Err(ApiError::validation("Hay demasiados rangos de premios"));
    }
    let mut ranges: Vec<(u32, u32)> = Vec::with_capacity(cfg.prizes.len());
    for (i, p) in cfg.prizes.iter_mut().enumerate() {
        let n = i + 1;
        if p.from < 1 || p.to < p.from {
            return Err(ApiError::validation(format!(
                "Premio {n}: el rango de posiciones no es válido"
            )));
        }
        let c = parse_credits(p.credits, &format!("Premio {n}: los créditos"))?;
        if c <= 0 {
            return Err(ApiError::validation(format!(
                "Premio {n}: los créditos deben ser mayores a 0"
            )));
        }
        p.credits = c as f64 / 100.0;
        if ranges.iter().any(|&(a, b)| p.from <= b && a <= p.to) {
            return Err(ApiError::validation(format!(
                "Premio {n}: el rango se traslapa con otro"
            )));
        }
        ranges.push((p.from, p.to));
    }
    cfg.prizes.sort_by_key(|p| p.from);

    if !(cfg.points_multiplier.is_finite() && (0.5..=5.0).contains(&cfg.points_multiplier)) {
        return Err(ApiError::validation(
            "El multiplicador de puntos debe estar entre 0.5 y 5",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn digimon() -> GameInfo {
        GameInfo {
            id: 1,
            name: "Digimon".into(),
            preset: "BANDAI".into(),
            win: 3,
            draw: 1,
            allow_draws: true,
            mw_floor: Some(0.33),
            mw_cap: Some(1.0),
        }
    }

    #[test]
    fn defaults_y_merge() {
        let d = defaults(&digimon(), Format::Swiss);
        assert_eq!(d.timeout_result, TimeoutResult::DoubleLoss);
        let m = merge(&d, &json!({"rounds": 4, "scoring": {"win": 2}})).unwrap();
        assert_eq!(m.rounds, Some(4));
        assert_eq!(m.scoring.win, 2);
        assert_eq!(m.scoring.draw, 1);
        assert!(merge(&d, &json!({"format": "X"})).is_err());
        let m = merge(&d, &json!({"countsForRanking": false})).unwrap();
        assert!(!m.counts_for_ranking);
    }

    #[test]
    fn config_antigua_sin_counts_for_ranking() {
        let mut v = serde_json::to_value(defaults(&digimon(), Format::Swiss)).unwrap();
        v.as_object_mut().unwrap().remove("countsForRanking");
        let c = TournamentConfig::from_json(&v.to_string()).unwrap();
        assert!(c.counts_for_ranking);
    }

    #[test]
    fn validacion() {
        let mut c = defaults(&digimon(), Format::Swiss);
        c.prizes = vec![
            PrizeRange {
                from: 2,
                to: 3,
                credits: 50.0,
            },
            PrizeRange {
                from: 1,
                to: 1,
                credits: 100.0,
            },
        ];
        validate(&mut c).unwrap();
        assert_eq!(c.prizes[0].from, 1);
        assert_eq!(c.prize_for(3), Some(5000));
        c.prizes.push(PrizeRange {
            from: 3,
            to: 4,
            credits: 1.0,
        });
        assert!(validate(&mut c).is_err());
        let mut c = defaults(&digimon(), Format::Swiss);
        c.entry_fee = 1.234;
        assert!(validate(&mut c).is_err());
    }
}
