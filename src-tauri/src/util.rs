//! Utilidades de fechas: todo se guarda y se expone como ISO 8601 en UTC
//! (`2026-11-24T18:00:00Z`). Con este formato fijo las cadenas se pueden comparar
//! directamente en SQL.

use chrono::{DateTime, SecondsFormat, Utc};

pub fn to_iso(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub fn now_iso() -> String {
    to_iso(Utc::now())
}

pub fn parse_iso(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|dt| dt.with_timezone(&Utc))
}

// ---------------------------------------------------------------------------
// Fechas locales (filtros `from`/`to`)
// ---------------------------------------------------------------------------

use chrono::{Duration, Local, NaiveDate, TimeZone};

use crate::error::{ApiError, ApiResult};

/// Rango de fechas máximo para reportes y exportaciones.
pub const MAX_RANGE_DAYS: i64 = 366;

/// Fecha local de hoy (zona horaria de la PC principal).
pub fn today_local() -> NaiveDate {
    Local::now().date_naive()
}

pub fn parse_date(s: &str, field: &str) -> ApiResult<NaiveDate> {
    NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d")
        .map_err(|_| ApiError::validation(format!("{field} debe ser una fecha válida AAAA-MM-DD")))
}

/// Instante UTC en que empieza el día local `date`. Si la medianoche no existe
/// por un cambio de horario, se usa la primera hora válida de ese día.
pub fn local_day_start_utc(date: NaiveDate) -> DateTime<Utc> {
    let mut t = date.and_hms_opt(0, 0, 0).expect("medianoche válida");
    for _ in 0..4 {
        if let Some(dt) = Local.from_local_datetime(&t).earliest() {
            return dt.with_timezone(&Utc);
        }
        t += Duration::hours(1);
    }
    Utc.from_utc_datetime(&date.and_hms_opt(0, 0, 0).expect("medianoche válida"))
}

/// Rango de fechas locales inclusivo convertido a `[inicio, fin)` en ISO UTC.
#[derive(Debug, Clone)]
pub struct DateRange {
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub start_iso: String,
    pub end_iso: String,
}

impl DateRange {
    pub fn new(from: NaiveDate, to: NaiveDate) -> ApiResult<Self> {
        if from > to {
            return Err(ApiError::validation(
                "La fecha inicial no puede ser posterior a la final",
            ));
        }
        let end = to
            .succ_opt()
            .ok_or_else(|| ApiError::validation("Fecha fuera de rango"))?;
        Ok(Self {
            from,
            to,
            start_iso: to_iso(local_day_start_utc(from)),
            end_iso: to_iso(local_day_start_utc(end)),
        })
    }

    pub fn today() -> Self {
        let today = today_local();
        Self::new(today, today).expect("rango de hoy válido")
    }

    /// Para reportes: ambos opcionales (`to` = hoy, `from` = `to`), con un
    /// máximo de [`MAX_RANGE_DAYS`] días.
    pub fn for_report(from: Option<&str>, to: Option<&str>) -> ApiResult<Self> {
        let to = match to.filter(|s| !s.trim().is_empty()) {
            Some(s) => parse_date(s, "to")?,
            None => today_local(),
        };
        let from = match from.filter(|s| !s.trim().is_empty()) {
            Some(s) => parse_date(s, "from")?,
            None => to,
        };
        let range = Self::new(from, to)?;
        if range.days() > MAX_RANGE_DAYS {
            return Err(ApiError::validation(format!(
                "El rango de fechas no puede ser mayor a {MAX_RANGE_DAYS} días"
            )));
        }
        Ok(range)
    }

    /// Número de días del rango (inclusivo).
    pub fn days(&self) -> i64 {
        (self.to - self.from).num_days() + 1
    }
}

/// Límites UTC opcionales para listados: `from` y/o `to` pueden faltar.
pub fn optional_bounds(
    from: Option<&str>,
    to: Option<&str>,
) -> ApiResult<(Option<String>, Option<String>)> {
    let from = from
        .filter(|s| !s.trim().is_empty())
        .map(|s| parse_date(s, "from"))
        .transpose()?;
    let to = to
        .filter(|s| !s.trim().is_empty())
        .map(|s| parse_date(s, "to"))
        .transpose()?;
    if let (Some(f), Some(t)) = (from, to)
        && f > t
    {
        return Err(ApiError::validation(
            "La fecha inicial no puede ser posterior a la final",
        ));
    }
    let start = from.map(|d| to_iso(local_day_start_utc(d)));
    let end = to
        .map(|d| {
            d.succ_opt()
                .map(|n| to_iso(local_day_start_utc(n)))
                .ok_or_else(|| ApiError::validation("Fecha fuera de rango"))
        })
        .transpose()?;
    Ok((start, end))
}

/// Fecha y hora local legible (`2026-11-24 12:00:00`) de un ISO UTC.
pub fn local_display(iso: &str) -> String {
    parse_iso(iso)
        .map(|dt| {
            dt.with_timezone(&Local)
                .format("%Y-%m-%d %H:%M:%S")
                .to_string()
        })
        .unwrap_or_else(|| iso.to_string())
}

/// Fecha local de un ISO UTC.
pub fn local_date_of(iso: &str) -> Option<NaiveDate> {
    parse_iso(iso).map(|dt| dt.with_timezone(&Local).date_naive())
}

// ---------------------------------------------------------------------------
// Meses locales ('YYYY-MM', ranking mensual)
// ---------------------------------------------------------------------------

/// Mes (`YYYY-MM`) de un instante en la zona horaria `tz`.
pub fn month_of_in<Tz: TimeZone>(dt: DateTime<Utc>, tz: &Tz) -> String {
    use chrono::Datelike;
    let local = dt.with_timezone(tz);
    format!("{:04}-{:02}", local.year(), local.month())
}

/// Mes local (`YYYY-MM`) de un ISO UTC: un torneo que empezó el 31 a las 20:00
/// hora local cuenta para ese mes aunque en UTC ya sea el día 1.
pub fn local_month_of(iso: &str) -> Option<String> {
    parse_iso(iso).map(|dt| month_of_in(dt, &Local))
}

/// Mes local actual (`YYYY-MM`).
pub fn current_month() -> String {
    today_local().format("%Y-%m").to_string()
}

/// Valida un mes `YYYY-MM` y devuelve el primer día del mes.
pub fn parse_month(s: &str, field: &str) -> ApiResult<NaiveDate> {
    let s = s.trim();
    let valid_shape = s.len() == 7
        && s.as_bytes()[4] == b'-'
        && s.chars()
            .enumerate()
            .all(|(i, c)| i == 4 || c.is_ascii_digit());
    valid_shape
        .then(|| NaiveDate::parse_from_str(&format!("{s}-01"), "%Y-%m-%d").ok())
        .flatten()
        .ok_or_else(|| ApiError::validation(format!("{field} debe ser un mes válido AAAA-MM")))
}

/// Número de meses entre dos meses (`from` ≤ `to`), inclusivo.
pub fn months_between(from: NaiveDate, to: NaiveDate) -> i32 {
    use chrono::Datelike;
    (to.year() - from.year()) * 12 + to.month() as i32 - from.month() as i32 + 1
}

#[cfg(test)]
mod month_tests {
    use chrono::FixedOffset;

    use super::*;

    #[test]
    fn month_in_timezone() {
        // Tepic: UTC−7. El 31 de octubre a las 20:00 locales es 1 de noviembre en UTC.
        let tz = FixedOffset::west_opt(7 * 3600).unwrap();
        let dt = parse_iso("2026-11-01T03:00:00Z").unwrap();
        assert_eq!(month_of_in(dt, &tz), "2026-10");
        assert_eq!(month_of_in(dt, &Utc), "2026-11");
        let dt = parse_iso("2026-11-01T08:00:00Z").unwrap();
        assert_eq!(month_of_in(dt, &tz), "2026-11");
    }

    #[test]
    fn local_month_matches_local_date() {
        let iso = "2026-03-15T12:00:00Z";
        let date = local_date_of(iso).unwrap();
        assert_eq!(
            local_month_of(iso).unwrap(),
            date.format("%Y-%m").to_string()
        );
        assert!(local_month_of("no-es-fecha").is_none());
        assert_eq!(current_month().len(), 7);
    }

    #[test]
    fn parse_and_count_months() {
        let a = parse_month("2026-01", "m").unwrap();
        assert_eq!(a, NaiveDate::from_ymd_opt(2026, 1, 1).unwrap());
        let b = parse_month(" 2026-12 ", "m").unwrap();
        assert_eq!(months_between(a, b), 12);
        assert_eq!(months_between(parse_month("2025-11", "m").unwrap(), a), 3);
        for bad in [
            "2026-13",
            "2026-1",
            "202601",
            "2026/01",
            "abcd-ef",
            "2026-01-01",
            "+202-01",
        ] {
            assert!(parse_month(bad, "m").is_err(), "{bad}");
        }
    }
}
