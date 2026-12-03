//! Cantidades de créditos.
//!
//! En la API son `number` con máximo 2 decimales; en la BD, `INTEGER` en
//! centésimos. Toda la aritmética se hace con enteros: el `f64` solo aparece al
//! leer el JSON y al escribirlo.

use serde::{Serialize, Serializer};

use crate::error::{ApiError, ApiResult};

/// Mayor cantidad aceptada en un solo valor (1 000 000 cr). Evita
/// desbordamientos y valores absurdos por un error de captura.
pub const MAX_CREDITS_C: i64 = 100_000_000;

/// Créditos en centésimos. Se serializa como número JSON: entero si no tiene
/// decimales (`150`) y con hasta 2 decimales si los tiene (`12.5`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub struct Credits(pub i64);

impl Credits {
    pub fn cents(self) -> i64 {
        self.0
    }
}

impl From<i64> for Credits {
    fn from(c: i64) -> Self {
        Self(c)
    }
}

impl Serialize for Credits {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        if self.0 % 100 == 0 {
            s.serialize_i64(self.0 / 100)
        } else {
            // centésimos / 100 da el f64 más cercano al decimal exacto, que
            // serde_json escribe con la representación más corta (p. ej. 0.3).
            s.serialize_f64(self.0 as f64 / 100.0)
        }
    }
}

/// Convierte un número de la API a centésimos. Rechaza más de 2 decimales,
/// valores no finitos y magnitudes mayores a [`MAX_CREDITS_C`].
///
/// Tolera el ruido de coma flotante de un cliente JavaScript: `0.1 + 0.2`
/// (= 0.30000000000000004) se acepta como 0.30, pero `1.234` se rechaza.
pub fn parse_credits(value: f64, field: &str) -> ApiResult<i64> {
    if !value.is_finite() {
        return Err(ApiError::validation(format!(
            "{field} debe ser un número válido"
        )));
    }
    let scaled = value * 100.0;
    let rounded = scaled.round();
    if rounded.abs() > MAX_CREDITS_C as f64 {
        return Err(ApiError::validation(format!(
            "{field} no puede ser mayor a {} cr",
            format_credits(MAX_CREDITS_C)
        )));
    }
    if (scaled - rounded).abs() > 1e-6 {
        return Err(ApiError::validation(format!(
            "{field} admite como máximo 2 decimales"
        )));
    }
    Ok(rounded as i64)
}

/// Texto legible de una cantidad en centésimos: `150`, `12.5`, `-0.05`.
pub fn format_credits(c: i64) -> String {
    let sign = if c < 0 { "-" } else { "" };
    let abs = c.unsigned_abs();
    let whole = abs / 100;
    let frac = abs % 100;
    if frac == 0 {
        format!("{sign}{whole}")
    } else if frac.is_multiple_of(10) {
        format!("{sign}{whole}.{}", frac / 10)
    } else {
        format!("{sign}{whole}.{frac:02}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_ok() {
        assert_eq!(parse_credits(150.0, "x").unwrap(), 15000);
        assert_eq!(parse_credits(12.5, "x").unwrap(), 1250);
        assert_eq!(parse_credits(0.01, "x").unwrap(), 1);
        assert_eq!(parse_credits(-3.35, "x").unwrap(), -335);
        assert_eq!(parse_credits(0.1 + 0.2, "x").unwrap(), 30);
        assert_eq!(parse_credits(1.15, "x").unwrap(), 115);
        assert_eq!(parse_credits(4.35, "x").unwrap(), 435);
        assert_eq!(parse_credits(999_999.99, "x").unwrap(), 99_999_999);
    }

    #[test]
    fn parse_rejects() {
        assert!(parse_credits(1.234, "x").is_err());
        assert!(parse_credits(0.001, "x").is_err());
        assert!(parse_credits(f64::NAN, "x").is_err());
        assert!(parse_credits(f64::INFINITY, "x").is_err());
        assert!(parse_credits(2_000_000.0, "x").is_err());
    }

    #[test]
    fn format_and_serialize() {
        assert_eq!(format_credits(15000), "150");
        assert_eq!(format_credits(1250), "12.5");
        assert_eq!(format_credits(1205), "12.05");
        assert_eq!(format_credits(-5), "-0.05");
        assert_eq!(serde_json::to_string(&Credits(15000)).unwrap(), "150");
        assert_eq!(serde_json::to_string(&Credits(1250)).unwrap(), "12.5");
        assert_eq!(serde_json::to_string(&Credits(30)).unwrap(), "0.3");
        assert_eq!(serde_json::to_string(&Credits(-1)).unwrap(), "-0.01");
    }
}
