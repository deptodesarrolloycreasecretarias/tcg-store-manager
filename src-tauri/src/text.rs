//! Normalización de texto para la búsqueda (columna `busqueda`) y validación de
//! campos de texto.

use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use crate::error::{ApiError, ApiResult};

/// Minúsculas, sin acentos ni diacríticos y con los espacios normalizados:
/// `"  José   PÉREZ "` → `"jose perez"`.
pub fn fold(s: &str) -> String {
    let stripped: String = s.nfd().filter(|c| !is_combining_mark(*c)).collect();
    let lower = stripped.to_lowercase();
    lower.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Solo los dígitos de `s` (para teléfonos).
pub fn digits(s: &str) -> String {
    s.chars().filter(char::is_ascii_digit).collect()
}

/// ¿Parece un número de teléfono? (dígitos con separadores típicos).
fn looks_like_phone(s: &str) -> bool {
    s.chars().any(|c| c.is_ascii_digit())
        && s.chars()
            .all(|c| c.is_ascii_digit() || matches!(c, '-' | '(' | ')' | '+' | '.' | '/'))
}

/// Une las partes no vacías en un valor para la columna `busqueda`.
pub fn search_blob<'a>(parts: impl IntoIterator<Item = &'a str>) -> String {
    parts
        .into_iter()
        .map(fold)
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Convierte el término buscado en patrones `LIKE` (uno por palabra, todos deben
/// coincidir). Cada palabra se normaliza igual que la columna `busqueda`; las
/// que parecen teléfono se reducen a sus dígitos. Los comodines se escapan con
/// `\` (usar `ESCAPE '\'`).
pub fn like_patterns(term: &str) -> Vec<String> {
    term.split_whitespace()
        .map(|word| {
            let word = if looks_like_phone(word) {
                digits(word)
            } else {
                fold(word)
            };
            let mut pattern = String::with_capacity(word.len() + 2);
            pattern.push('%');
            for c in word.chars() {
                if matches!(c, '%' | '_' | '\\') {
                    pattern.push('\\');
                }
                pattern.push(c);
            }
            pattern.push('%');
            pattern
        })
        .filter(|p| p != "%%")
        .collect()
}

/// Recorta y valida un texto obligatorio de `min..=max` caracteres.
pub fn required(value: &str, label: &str, min: usize, max: usize) -> ApiResult<String> {
    let v = value.trim();
    let len = v.chars().count();
    if len < min || len > max {
        return Err(ApiError::validation(if min <= 1 {
            format!("{label} debe tener entre 1 y {max} caracteres")
        } else {
            format!("{label} debe tener entre {min} y {max} caracteres")
        }));
    }
    Ok(v.to_string())
}

/// Recorta un texto opcional: vacío → `None`; más de `max` caracteres → 422.
pub fn optional(value: Option<&str>, label: &str, max: usize) -> ApiResult<Option<String>> {
    let Some(v) = value.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    if v.chars().count() > max {
        return Err(ApiError::validation(format!(
            "{label} admite como máximo {max} caracteres"
        )));
    }
    Ok(Some(v.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fold_removes_accents_and_case() {
        assert_eq!(fold("  José   PÉREZ "), "jose perez");
        assert_eq!(fold("Ñoño Über"), "nono uber");
        assert_eq!(fold("Pokémon"), "pokemon");
    }

    #[test]
    fn patterns() {
        assert_eq!(like_patterns("José"), vec!["%jose%"]);
        assert_eq!(like_patterns("311-555-1234"), vec!["%3115551234%"]);
        assert_eq!(like_patterns("50%_x"), vec!["%50\\%\\_x%"]);
        assert!(like_patterns("   ").is_empty());
    }
}
