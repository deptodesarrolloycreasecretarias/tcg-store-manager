//! Ranking mensual (fase 5): tablas de puntos versionadas, asignación de puntos
//! al cerrar un torneo y cálculo del top. Contrato en `docs/API_FASE5.md`.
//!
//! Los puntos se guardan en centésimos (igual que los créditos) y se exponen
//! con [`Points`] (= [`Credits`]), que se serializa como número con hasta 2
//! decimales.

use std::collections::{HashMap, HashSet};

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqliteConnection};

use crate::{
    engine::elimination::Bracket,
    error::{ApiError, ApiResult},
    money::{Credits, parse_credits},
    text,
    tournaments::{
        repo::{self, Status, parse_result},
        view::{self, Record},
    },
    util::{local_date_of, local_month_of, now_iso},
};

/// Puntos de ranking en centésimos (mismo formato JSON que los créditos).
pub type Points = Credits;

/// Máximo de cada valor de una tabla y de un ajuste: 1000 puntos.
pub const MAX_POINTS_C: i64 = 100_000;
/// Posición más alta que puede tener un rango de `placements`.
pub const MAX_PLACEMENT: u32 = 256;

pub const PARTICIPACION: &str = "PARTICIPACION";
pub const VICTORIAS: &str = "VICTORIAS";
pub const EMPATES: &str = "EMPATES";
pub const POSICION: &str = "POSICION";
pub const AJUSTE: &str = "AJUSTE";

// ---------------------------------------------------------------------------
// Reglas de una tabla
// ---------------------------------------------------------------------------

/// Escribe un valor de puntos como los créditos: `1` en vez de `1.0`.
fn ser_points<S: serde::Serializer>(v: &f64, s: S) -> Result<S::Ok, S::Error> {
    Credits((v * 100.0).round() as i64).serialize(s)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacementPoints {
    pub from: u32,
    pub to: u32,
    #[serde(serialize_with = "ser_points")]
    pub points: f64,
}

/// `PointsRules` del contrato (JSON guardado en `tablas_puntos.reglas`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PointsRules {
    #[serde(serialize_with = "ser_points")]
    pub participation: f64,
    #[serde(serialize_with = "ser_points")]
    pub per_win: f64,
    #[serde(serialize_with = "ser_points")]
    pub per_draw: f64,
    pub placements: Vec<PlacementPoints>,
    pub min_players_for_placements: u32,
}

/// Reglas ya convertidas a centésimos.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RulesC {
    pub participation: i64,
    pub per_win: i64,
    pub per_draw: i64,
    /// `(from, to, centésimos)`.
    pub placements: Vec<(u32, u32, i64)>,
    pub min_players: u32,
}

fn check_points(v: f64, label: &str) -> ApiResult<i64> {
    let c = parse_credits(v, label)?;
    if !(0..=MAX_POINTS_C).contains(&c) {
        return Err(ApiError::validation(format!(
            "{label} debe estar entre 0 y 1000"
        )));
    }
    Ok(c)
}

impl PointsRules {
    /// Valida y normaliza las reglas (2 decimales, rangos ordenados).
    pub fn validate(&mut self) -> ApiResult<RulesC> {
        let participation = check_points(self.participation, "Los puntos por participar")?;
        let per_win = check_points(self.per_win, "Los puntos por victoria")?;
        let per_draw = check_points(self.per_draw, "Los puntos por empate")?;
        if self.min_players_for_placements > MAX_PLACEMENT {
            return Err(ApiError::validation(
                "El mínimo de jugadores para dar puntos por posición debe estar entre 0 y 256",
            ));
        }
        if self.placements.len() > 64 {
            return Err(ApiError::validation(
                "Hay demasiados rangos de puntos por posición",
            ));
        }
        let mut placements = Vec::with_capacity(self.placements.len());
        for (i, p) in self.placements.iter_mut().enumerate() {
            let n = i + 1;
            if p.from < 1 || p.to < p.from || p.to > MAX_PLACEMENT {
                return Err(ApiError::validation(format!(
                    "Posición {n}: el rango debe cumplir 1 ≤ desde ≤ hasta ≤ 256"
                )));
            }
            if placements
                .iter()
                .any(|&(a, b, _): &(u32, u32, i64)| p.from <= b && a <= p.to)
            {
                return Err(ApiError::validation(format!(
                    "Posición {n}: el rango se traslapa con otro"
                )));
            }
            let c = check_points(p.points, &format!("Posición {n}: los puntos"))?;
            p.points = c as f64 / 100.0;
            placements.push((p.from, p.to, c));
        }
        self.placements.sort_by_key(|p| p.from);
        placements.sort_by_key(|p| p.0);
        self.participation = participation as f64 / 100.0;
        self.per_win = per_win as f64 / 100.0;
        self.per_draw = per_draw as f64 / 100.0;
        Ok(RulesC {
            participation,
            per_win,
            per_draw,
            placements,
            min_players: self.min_players_for_placements,
        })
    }

    pub fn from_json(s: &str) -> ApiResult<Self> {
        serde_json::from_str(s).map_err(|e| ApiError::internal(format!("tabla de puntos: {e}")))
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| "{}".into())
    }
}

/// Multiplica centésimos por el multiplicador del torneo y redondea a
/// centésimos (mitades lejos de cero). El multiplicador se lleva a 4 decimales
/// para que la cuenta sea entera.
pub fn apply_multiplier(base_c: i64, multiplier: f64) -> i64 {
    let bp = (multiplier * 10_000.0).round() as i64;
    let n = base_c * bp;
    if n >= 0 {
        (n + 5_000) / 10_000
    } else {
        -((-n + 5_000) / 10_000)
    }
}

/// Un concepto de puntos calculado: `(concepto, unidades, centésimos)`.
pub type Concept = (&'static str, Option<i64>, i64);

/// Puntos de una inscripción. Los conceptos con 0 puntos no se devuelven.
pub fn points_for(
    rules: &RulesC,
    record: Record,
    position: Option<u32>,
    players: usize,
    multiplier: f64,
) -> Vec<Concept> {
    let mut out: Vec<Concept> = Vec::with_capacity(4);
    out.push((
        PARTICIPACION,
        None,
        apply_multiplier(rules.participation, multiplier),
    ));
    out.push((
        VICTORIAS,
        Some(i64::from(record.wins)),
        apply_multiplier(rules.per_win * i64::from(record.wins), multiplier),
    ));
    out.push((
        EMPATES,
        Some(i64::from(record.draws)),
        apply_multiplier(rules.per_draw * i64::from(record.draws), multiplier),
    ));
    if let Some(pos) = position
        && players >= rules.min_players as usize
        && let Some(&(_, _, c)) = rules
            .placements
            .iter()
            .find(|(from, to, _)| (*from..=*to).contains(&pos))
    {
        out.push((
            POSICION,
            Some(i64::from(pos)),
            apply_multiplier(c, multiplier),
        ));
    }
    out.retain(|c| c.2 != 0);
    out
}

// ---------------------------------------------------------------------------
// Tablas
// ---------------------------------------------------------------------------

/// Tabla de puntos guardada.
#[derive(Debug, Clone, FromRow)]
pub struct TableRow {
    pub id: i64,
    pub game_id: Option<i64>,
    pub game_name: Option<String>,
    pub effective_from: String,
    pub rules: String,
    pub in_use: bool,
    pub created_by: Option<String>,
    pub created_at: String,
}

/// `PointsTable` del contrato.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PointsTable {
    pub id: i64,
    pub game_id: Option<i64>,
    pub game_name: Option<String>,
    pub effective_from: String,
    pub rules: PointsRules,
    pub in_use: bool,
    pub created_by: Option<String>,
    pub created_at: String,
}

impl TryFrom<TableRow> for PointsTable {
    type Error = ApiError;

    fn try_from(r: TableRow) -> ApiResult<Self> {
        Ok(Self {
            id: r.id,
            game_id: r.game_id,
            game_name: r.game_name,
            effective_from: r.effective_from,
            rules: PointsRules::from_json(&r.rules)?,
            in_use: r.in_use,
            created_by: r.created_by,
            created_at: r.created_at,
        })
    }
}

pub const TABLE_SELECT: &str = "SELECT tp.id, tp.juego_id AS game_id, j.nombre AS game_name,
        tp.vigente_desde AS effective_from, tp.reglas AS rules,
        EXISTS (SELECT 1 FROM puntos_ranking pr WHERE pr.tabla_id = tp.id) AS in_use,
        u.nombre AS created_by, tp.creado_en AS created_at
    FROM tablas_puntos tp
    LEFT JOIN juegos j ON j.id = tp.juego_id
    LEFT JOIN usuarios u ON u.id = tp.creado_por";

pub async fn load_table(conn: &mut SqliteConnection, id: i64) -> ApiResult<TableRow> {
    let sql = format!("{TABLE_SELECT} WHERE tp.id = ?");
    sqlx::query_as(&sql)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| ApiError::not_found("No se encontró la tabla de puntos"))
}

/// Tabla que se aplica a un torneo del juego `game_id` en la fecha local
/// `date`: la del juego con la mayor `vigente_desde` ≤ fecha o, si no hay, la
/// general con el mismo criterio.
pub async fn applicable_table(
    conn: &mut SqliteConnection,
    game_id: Option<i64>,
    date: NaiveDate,
) -> ApiResult<Option<TableRow>> {
    let sql = format!(
        "{TABLE_SELECT}
         WHERE (tp.juego_id = ?1 OR tp.juego_id IS NULL) AND tp.vigente_desde <= ?2
         ORDER BY (tp.juego_id IS NULL), tp.vigente_desde DESC LIMIT 1"
    );
    Ok(sqlx::query_as(&sql)
        .bind(game_id)
        .bind(date.format("%Y-%m-%d").to_string())
        .fetch_optional(&mut *conn)
        .await?)
}

// ---------------------------------------------------------------------------
// Puntos de un torneo
// ---------------------------------------------------------------------------

/// Borra los puntos (no ajustes) de un torneo. Devuelve cuántos borró.
pub async fn delete_tournament_points(conn: &mut SqliteConnection, id: i64) -> ApiResult<u64> {
    Ok(
        sqlx::query("DELETE FROM puntos_ranking WHERE torneo_id = ?")
            .bind(id)
            .execute(&mut *conn)
            .await?
            .rows_affected(),
    )
}

/// Resultado de asignar los puntos de un torneo.
#[derive(Debug, Clone, Copy, Default)]
pub struct Assigned {
    /// El torneo está FINISHED y cuenta para el ranking.
    pub counted: bool,
    pub table_id: Option<i64>,
    pub entries: usize,
}

/// Borra y vuelve a calcular los puntos de un torneo con la tabla vigente en
/// su fecha. Solo da puntos si está FINISHED y `countsForRanking`. Se usa en
/// `finish` (misma transacción) y en "Recalcular mes".
pub async fn assign_tournament(
    conn: &mut SqliteConnection,
    id: i64,
    user_id: Option<i64>,
) -> ApiResult<Assigned> {
    delete_tournament_points(conn, id).await?;
    let st = repo::load_state(conn, id).await?;
    if st.t.status != Status::Finished || !st.t.config.counts_for_ranking {
        return Ok(Assigned::default());
    }
    let when = st.t.started_at.as_deref().unwrap_or(&st.t.scheduled_at);
    let (Some(month), Some(date)) = (local_month_of(when), local_date_of(when)) else {
        return Err(ApiError::internal(format!(
            "fecha inválida del torneo {id}: {when}"
        )));
    };
    let Some(table) = applicable_table(conn, Some(st.t.game_id), date).await? else {
        return Ok(Assigned {
            counted: true,
            ..Default::default()
        });
    };
    let rules = PointsRules::from_json(&table.rules)?.validate()?;
    let records = view::records_of(&st);
    let players = st.regs.len();
    let now = now_iso();
    let mut entries = 0;
    for reg in &st.regs {
        let position = reg.final_position.and_then(|p| u32::try_from(p).ok());
        let record = records.get(&reg.id).copied().unwrap_or_default();
        for (concept, units, points_c) in points_for(
            &rules,
            record,
            position,
            players,
            st.t.config.points_multiplier,
        ) {
            sqlx::query(
                "INSERT INTO puntos_ranking (cliente_id, juego_id, torneo_id, tabla_id, concepto,
                     unidades, puntos_c, mes, nota, usuario_id, creado_en)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL,
                         (SELECT id FROM usuarios WHERE id = ?), ?)",
            )
            .bind(reg.customer_id)
            .bind(st.t.game_id)
            .bind(id)
            .bind(table.id)
            .bind(concept)
            .bind(units)
            .bind(points_c)
            .bind(&month)
            .bind(user_id)
            .bind(&now)
            .execute(&mut *conn)
            .await?;
            entries += 1;
        }
    }
    Ok(Assigned {
        counted: true,
        table_id: Some(table.id),
        entries,
    })
}

/// Torneos FINISHED cuyo mes (local, de `iniciado_en` o `programado_para`) es
/// `month`.
pub async fn finished_tournaments_of_month(
    conn: &mut SqliteConnection,
    month: &str,
) -> ApiResult<Vec<i64>> {
    let rows: Vec<(i64, String)> = sqlx::query_as(
        "SELECT id, COALESCE(iniciado_en, programado_para) FROM torneos
         WHERE estado = 'FINISHED' ORDER BY id",
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .into_iter()
        .filter(|(_, when)| local_month_of(when).as_deref() == Some(month))
        .map(|(id, _)| id)
        .collect())
}

/// "Recalcular mes": borra los puntos de torneos de `month` (no los ajustes) y
/// recalcula los de todos sus torneos FINISHED. Devuelve
/// `(torneos que cuentan, entradas creadas)`.
pub async fn recalculate_month(
    conn: &mut SqliteConnection,
    month: &str,
    user_id: Option<i64>,
) -> ApiResult<(usize, usize)> {
    sqlx::query("DELETE FROM puntos_ranking WHERE mes = ? AND torneo_id IS NOT NULL")
        .bind(month)
        .execute(&mut *conn)
        .await?;
    let mut tournaments = 0;
    let mut entries = 0;
    for id in finished_tournaments_of_month(conn, month).await? {
        let a = assign_tournament(conn, id, user_id).await?;
        if a.counted {
            tournaments += 1;
        }
        entries += a.entries;
    }
    Ok((tournaments, entries))
}

// ---------------------------------------------------------------------------
// Top mensual
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RankingRow {
    pub rank: u32,
    pub customer_id: i64,
    pub display_name: String,
    pub name: String,
    pub nickname: Option<String>,
    pub has_photo: bool,
    pub photo_version: Option<String>,
    pub points: Points,
    pub tournaments: u32,
    pub wins: u32,
    pub draws: u32,
    pub losses: u32,
    pub best_position: Option<i64>,
    pub podiums: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ranking {
    pub from: String,
    pub to: String,
    pub game_id: Option<i64>,
    pub rows: Vec<RankingRow>,
    pub total_players: usize,
    pub tournaments_count: usize,
}

#[derive(FromRow)]
struct TotalRow {
    customer_id: i64,
    points_c: i64,
    name: String,
    nickname: Option<String>,
    photo_version: Option<String>,
}

/// Posiciones compartidas (1, 2, 2, 4) de una lista ya ordenada por puntos ↓.
pub fn shared_ranks(points: &[i64]) -> Vec<u32> {
    let mut out = Vec::with_capacity(points.len());
    for (i, p) in points.iter().enumerate() {
        if i > 0 && points[i - 1] == *p {
            out.push(out[i - 1]);
        } else {
            out.push(i as u32 + 1);
        }
    }
    out
}

/// Filtro común de `puntos_ranking`: `?1` = mes inicial, `?2` = mes final,
/// `?3` = juego (NULL = general, todos los juegos).
const POINTS_FILTER: &str = "pr.mes >= ?1 AND pr.mes <= ?2 AND (?3 IS NULL OR pr.juego_id = ?3)";

/// Calcula el ranking de `from..=to` (meses `YYYY-MM`), general o de un juego.
/// `limit` recorta las filas (no `totalPlayers`).
pub async fn compute(
    conn: &mut SqliteConnection,
    from: &str,
    to: &str,
    game_id: Option<i64>,
    limit: usize,
) -> ApiResult<Ranking> {
    let sql = format!(
        "SELECT pr.cliente_id AS customer_id, SUM(pr.puntos_c) AS points_c, c.nombre AS name,
                c.apodo AS nickname, f.actualizado_en AS photo_version
         FROM puntos_ranking pr
         JOIN clientes c ON c.id = pr.cliente_id
         LEFT JOIN clientes_fotos f ON f.cliente_id = c.id
         WHERE {POINTS_FILTER}
         GROUP BY pr.cliente_id"
    );
    let mut totals: Vec<TotalRow> = sqlx::query_as(&sql)
        .bind(from)
        .bind(to)
        .bind(game_id)
        .fetch_all(&mut *conn)
        .await?;
    let display = |t: &TotalRow| t.nickname.clone().unwrap_or_else(|| t.name.clone());
    totals.sort_by(|a, b| {
        b.points_c
            .cmp(&a.points_c)
            .then_with(|| text::fold(&display(a)).cmp(&text::fold(&display(b))))
            .then(a.customer_id.cmp(&b.customer_id))
    });
    let total_players = totals.len();
    let ranks = shared_ranks(&totals.iter().map(|t| t.points_c).collect::<Vec<_>>());

    // Torneos que dieron puntos en el rango (y juego).
    let tournaments_sql = format!(
        "SELECT DISTINCT pr.torneo_id FROM puntos_ranking pr
         WHERE {POINTS_FILTER} AND pr.torneo_id IS NOT NULL"
    );
    let tournament_ids: Vec<i64> = sqlx::query_scalar(&tournaments_sql)
        .bind(from)
        .bind(to)
        .bind(game_id)
        .fetch_all(&mut *conn)
        .await?;
    let stats = stats_for(conn, from, to, game_id).await?;

    let rows = totals
        .into_iter()
        .zip(ranks)
        .take(limit)
        .map(|(t, rank)| {
            let s = stats.get(&t.customer_id).cloned().unwrap_or_default();
            RankingRow {
                rank,
                customer_id: t.customer_id,
                display_name: display(&t),
                name: t.name,
                nickname: t.nickname,
                has_photo: t.photo_version.is_some(),
                photo_version: t.photo_version,
                points: Credits(t.points_c),
                tournaments: s.tournaments,
                wins: s.record.wins,
                draws: s.record.draws,
                losses: s.record.losses,
                best_position: s.best_position,
                podiums: s.podiums,
            }
        })
        .collect();
    Ok(Ranking {
        from: from.to_string(),
        to: to.to_string(),
        game_id,
        rows,
        total_players,
        tournaments_count: tournament_ids.len(),
    })
}

#[derive(Debug, Clone, Default)]
struct CustomerStats {
    tournaments: u32,
    record: Record,
    best_position: Option<i64>,
    podiums: u32,
}

/// Estadísticas por cliente de los torneos que dieron puntos en el rango.
async fn stats_for(
    conn: &mut SqliteConnection,
    from: &str,
    to: &str,
    game_id: Option<i64>,
) -> ApiResult<HashMap<i64, CustomerStats>> {
    let in_range = format!(
        "SELECT DISTINCT pr.torneo_id FROM puntos_ranking pr
         WHERE {POINTS_FILTER} AND pr.torneo_id IS NOT NULL"
    );
    let regs: Vec<(i64, i64, Option<i64>)> = sqlx::query_as(&format!(
        "SELECT i.id, i.cliente_id, i.posicion_final FROM inscripciones i
         JOIN torneos t ON t.id = i.torneo_id
         WHERE t.estado = 'FINISHED' AND i.torneo_id IN ({in_range})"
    ))
    .bind(from)
    .bind(to)
    .bind(game_id)
    .fetch_all(&mut *conn)
    .await?;
    let matches: Vec<(i64, Option<i64>, String)> = sqlx::query_as(&format!(
        "SELECT p.jugador1_id, p.jugador2_id, p.resultado FROM partidas p
         JOIN rondas r ON r.id = p.ronda_id JOIN fases f ON f.id = r.fase_id
         WHERE f.torneo_id IN ({in_range})"
    ))
    .bind(from)
    .bind(to)
    .bind(game_id)
    .fetch_all(&mut *conn)
    .await?;
    let brackets: Vec<String> = sqlx::query_scalar(&format!(
        "SELECT f.bracket FROM fases f
         WHERE f.bracket IS NOT NULL AND f.torneo_id IN ({in_range})"
    ))
    .bind(from)
    .bind(to)
    .bind(game_id)
    .fetch_all(&mut *conn)
    .await?;

    let mut records: HashMap<i64, Record> = HashMap::new();
    for (p1, p2, result) in matches {
        if let Some(result) = parse_result(&result) {
            view::tally_match(&mut records, p1, p2, result);
        }
    }
    for json in brackets {
        if let Ok(b) = serde_json::from_str::<Bracket>(&json) {
            view::tally_bracket(&mut records, &b);
        }
    }

    let mut out: HashMap<i64, CustomerStats> = HashMap::new();
    let mut seen: HashSet<i64> = HashSet::new();
    for (reg_id, customer_id, position) in regs {
        if !seen.insert(reg_id) {
            continue;
        }
        let s = out.entry(customer_id).or_default();
        s.tournaments += 1;
        if let Some(r) = records.get(&reg_id) {
            s.record.wins += r.wins;
            s.record.draws += r.draws;
            s.record.losses += r.losses;
        }
        if let Some(p) = position {
            s.best_position = Some(s.best_position.map_or(p, |b| b.min(p)));
            if (1..=3).contains(&p) {
                s.podiums += 1;
            }
        }
    }
    Ok(out)
}

/// Posición de cada cliente según sus puntos (1, 2, 2, 4).
pub fn ranks_by_points(totals: &HashMap<i64, i64>) -> HashMap<i64, u32> {
    totals
        .iter()
        .map(|(&customer, &points)| {
            let better = totals.values().filter(|&&p| p > points).count();
            (customer, better as u32 + 1)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules() -> RulesC {
        let mut r: PointsRules = serde_json::from_str(
            r#"{ "participation": 1, "perWin": 1, "perDraw": 0.5,
                 "placements": [{"from":3,"to":4,"points":5},{"from":1,"to":1,"points":10},
                                {"from":2,"to":2,"points":7},{"from":5,"to":8,"points":3}],
                 "minPlayersForPlacements": 4 }"#,
        )
        .unwrap();
        let c = r.validate().unwrap();
        assert_eq!(r.placements[0].from, 1);
        c
    }

    fn rec(wins: u32, draws: u32) -> Record {
        Record {
            wins,
            losses: 0,
            draws,
        }
    }

    #[test]
    fn multiplier_rounding() {
        assert_eq!(apply_multiplier(100, 2.0), 200);
        assert_eq!(apply_multiplier(25, 1.5), 38); // 0.375 → 0.38
        assert_eq!(apply_multiplier(50, 0.5), 25);
        assert_eq!(apply_multiplier(33, 1.25), 41); // 0.4125 → 0.41
        assert_eq!(apply_multiplier(-25, 1.5), -38);
        assert_eq!(apply_multiplier(0, 3.0), 0);
    }

    #[test]
    fn points_for_concepts() {
        let r = rules();
        let p = points_for(&r, rec(3, 1), Some(1), 8, 1.0);
        assert_eq!(
            p,
            vec![
                (PARTICIPACION, None, 100),
                (VICTORIAS, Some(3), 300),
                (EMPATES, Some(1), 50),
                (POSICION, Some(1), 1000),
            ]
        );
        // Sin victorias ni empates: esos conceptos no se guardan.
        let p = points_for(&r, rec(0, 0), Some(9), 8, 1.0);
        assert_eq!(p, vec![(PARTICIPACION, None, 100)]);
        // Menos jugadores que el mínimo: sin puntos por posición.
        let p = points_for(&r, rec(1, 0), Some(1), 3, 2.0);
        assert_eq!(
            p,
            vec![(PARTICIPACION, None, 200), (VICTORIAS, Some(1), 200)]
        );
        // Rango 3-4 y multiplicador.
        let p = points_for(&r, rec(0, 1), Some(4), 4, 1.5);
        assert_eq!(
            p,
            vec![
                (PARTICIPACION, None, 150),
                (EMPATES, Some(1), 75),
                (POSICION, Some(4), 750)
            ]
        );
    }

    #[test]
    fn rules_validation() {
        let base = r#"{ "participation": 1, "perWin": 1, "perDraw": 0.5, "placements": [],
                        "minPlayersForPlacements": 0 }"#;
        let ok: PointsRules = serde_json::from_str(base).unwrap();
        let bad = |f: &dyn Fn(&mut PointsRules)| {
            let mut r = ok.clone();
            f(&mut r);
            r.validate().is_err()
        };
        assert!(!bad(&|_| {}));
        assert!(bad(&|r| r.participation = -1.0));
        assert!(bad(&|r| r.per_win = 1000.01));
        assert!(bad(&|r| r.per_draw = 0.125));
        assert!(bad(&|r| r.min_players_for_placements = 257));
        assert!(bad(&|r| r.placements = vec![PlacementPoints {
            from: 0,
            to: 1,
            points: 1.0
        }]));
        assert!(bad(&|r| r.placements = vec![PlacementPoints {
            from: 3,
            to: 2,
            points: 1.0
        }]));
        assert!(bad(&|r| r.placements = vec![PlacementPoints {
            from: 200,
            to: 257,
            points: 1.0
        }]));
        assert!(bad(&|r| r.placements = vec![
            PlacementPoints {
                from: 1,
                to: 4,
                points: 1.0
            },
            PlacementPoints {
                from: 4,
                to: 8,
                points: 1.0
            }
        ]));
    }

    #[test]
    fn shared_and_point_ranks() {
        assert_eq!(shared_ranks(&[10, 7, 7, 3, 3, 1]), vec![1, 2, 2, 4, 4, 6]);
        assert!(shared_ranks(&[]).is_empty());
        let totals: HashMap<i64, i64> = [(1, 10), (2, 7), (3, 7), (4, 3)].into();
        let r = ranks_by_points(&totals);
        assert_eq!((r[&1], r[&2], r[&3], r[&4]), (1, 2, 2, 4));
    }
}
