//! Configuración clave-valor (`configuracion(clave, valor)`), con el valor en JSON.
//! Las claves son los nombres camelCase de [`Settings`]; las que faltan toman el
//! valor por defecto.

use std::path::Path;

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use sqlx::SqlitePool;

use crate::error::{ApiError, ApiResult};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub store_name: String,
    /// Ciudad de la tienda (opcional): aparece en las imágenes exportadas.
    pub store_city: String,
    /// Moneda de la tienda (ISO 4217). 1 crédito = 1 unidad de esta moneda.
    pub currency: String,
    pub primary_color: String,
    pub secondary_color: String,
    pub backup_dir: Option<String>,
    pub backup_retention: i64,
    pub auto_backup: bool,
    pub server_port: u16,
    /// Permite que una operación deje el saldo de un cliente en negativo.
    pub allow_negative_balance: bool,
    /// Fase 6: servidor en la red local (solo se cambian con `PUT /api/network`).
    pub lan_enabled: bool,
    pub lan_port: u16,
    pub lan_allow_admin: bool,
}

/// Monedas que la app sabe mostrar (símbolo, billetes y monedas para el corte).
/// Debe coincidir con `src/utils/currency.ts`.
pub const SUPPORTED_CURRENCIES: [&str; 8] =
    ["MXN", "USD", "EUR", "COP", "CLP", "PEN", "ARS", "GTQ"];

/// Puerto por defecto del servidor en la red local.
pub const DEFAULT_LAN_PORT: u16 = 7780;

impl Default for Settings {
    fn default() -> Self {
        Self {
            store_name: "Mi tienda".into(),
            store_city: String::new(),
            currency: "MXN".into(),
            primary_color: "#D23C46".into(),
            secondary_color: "#2FA3E6".into(),
            backup_dir: None,
            backup_retention: 14,
            auto_backup: true,
            server_port: 7777,
            allow_negative_balance: false,
            lan_enabled: false,
            lan_port: DEFAULT_LAN_PORT,
            lan_allow_admin: false,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicSettings {
    pub store_name: String,
    pub store_city: String,
    pub currency: String,
    pub primary_color: String,
    pub secondary_color: String,
    pub allow_negative_balance: bool,
    /// Versión del logo subido (fecha de actualización); `null` = logo genérico.
    pub logo_version: Option<String>,
}

impl From<Settings> for PublicSettings {
    fn from(s: Settings) -> Self {
        Self {
            store_name: s.store_name,
            store_city: s.store_city,
            currency: s.currency,
            primary_color: s.primary_color,
            secondary_color: s.secondary_color,
            allow_negative_balance: s.allow_negative_balance,
            logo_version: None,
        }
    }
}

/// `Settings` parcial para `PUT /api/settings`. En `backupDir` se distingue
/// "no enviado" (`None`) de `null` (`Some(None)`, volver a la carpeta por defecto).
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub store_name: Option<String>,
    pub store_city: Option<String>,
    pub currency: Option<String>,
    pub primary_color: Option<String>,
    pub secondary_color: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub backup_dir: Option<Option<String>>,
    pub backup_retention: Option<i64>,
    pub auto_backup: Option<bool>,
    pub server_port: Option<u16>,
    pub allow_negative_balance: Option<bool>,
}

pub fn double_option<'de, D, T>(de: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(de).map(Some)
}

pub async fn load(pool: &SqlitePool) -> ApiResult<Settings> {
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT clave, valor FROM configuracion")
        .fetch_all(pool)
        .await?;
    let defaults = Settings::default();
    let Value::Object(mut map) = serde_json::to_value(&defaults).map_err(ApiError::internal)?
    else {
        return Ok(defaults);
    };
    for (key, raw) in rows {
        if !map.contains_key(&key) {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&raw) else {
            tracing::warn!("valor de configuración inválido para {key}: {raw}");
            continue;
        };
        // Se aplica clave por clave para que un valor dañado no tumbe el resto.
        let mut candidate = map.clone();
        candidate.insert(key.clone(), value);
        if serde_json::from_value::<Settings>(Value::Object(candidate.clone())).is_ok() {
            map = candidate;
        } else {
            tracing::warn!("valor de configuración con tipo incorrecto para {key}: {raw}");
        }
    }
    serde_json::from_value(Value::Object(map)).map_err(ApiError::internal)
}

fn is_hex_color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit())
}

/// Valida el parche y devuelve las parejas clave → valor JSON a guardar.
async fn validate(patch: SettingsPatch, current: &Settings) -> ApiResult<Map<String, Value>> {
    let mut out = Map::new();
    if let Some(name) = patch.store_name {
        let name = name.trim().to_string();
        if name.is_empty() || name.chars().count() > 60 {
            return Err(ApiError::validation(
                "El nombre de la tienda debe tener entre 1 y 60 caracteres",
            ));
        }
        out.insert("storeName".into(), Value::String(name));
    }
    if let Some(city) = patch.store_city {
        let city = city.trim().to_string();
        if city.chars().count() > 60 {
            return Err(ApiError::validation(
                "La ciudad puede tener hasta 60 caracteres",
            ));
        }
        out.insert("storeCity".into(), Value::String(city));
    }
    if let Some(code) = patch.currency {
        let code = code.trim().to_uppercase();
        if !SUPPORTED_CURRENCIES.contains(&code.as_str()) {
            return Err(ApiError::validation(format!(
                "Moneda no admitida. Opciones: {}",
                SUPPORTED_CURRENCIES.join(", ")
            )));
        }
        out.insert("currency".into(), Value::String(code));
    }
    for (key, value, label) in [
        ("primaryColor", patch.primary_color, "principal"),
        ("secondaryColor", patch.secondary_color, "secundario"),
    ] {
        if let Some(color) = value {
            let color = color.trim().to_uppercase();
            if !is_hex_color(&color) {
                return Err(ApiError::validation(format!(
                    "El color {label} debe tener el formato #RRGGBB"
                )));
            }
            out.insert(key.into(), Value::String(color));
        }
    }
    if let Some(dir) = patch.backup_dir {
        let dir = dir.map(|d| d.trim().to_string()).filter(|d| !d.is_empty());
        if let Some(d) = &dir {
            let path = Path::new(d);
            if !path.is_absolute() {
                return Err(ApiError::validation(
                    "La carpeta de respaldos debe ser una ruta completa",
                ));
            }
            if tokio::fs::create_dir_all(path).await.is_err() {
                return Err(ApiError::validation(
                    "No se pudo crear o acceder a la carpeta de respaldos",
                ));
            }
        }
        out.insert(
            "backupDir".into(),
            dir.map(Value::String).unwrap_or(Value::Null),
        );
    }
    if let Some(n) = patch.backup_retention {
        if !(1..=365).contains(&n) {
            return Err(ApiError::validation(
                "La cantidad de respaldos a conservar debe estar entre 1 y 365",
            ));
        }
        out.insert("backupRetention".into(), Value::from(n));
    }
    if let Some(b) = patch.auto_backup {
        out.insert("autoBackup".into(), Value::Bool(b));
    }
    if let Some(port) = patch.server_port {
        if port < 1024 {
            return Err(ApiError::validation(
                "El puerto debe estar entre 1024 y 65535",
            ));
        }
        if port == current.lan_port {
            return Err(ApiError::validation(
                "El puerto no puede ser el mismo que el de la red local",
            ));
        }
        out.insert("serverPort".into(), Value::from(port));
    }
    if let Some(b) = patch.allow_negative_balance {
        out.insert("allowNegativeBalance".into(), Value::Bool(b));
    }
    Ok(out)
}

/// Guarda los valores del parche. Devuelve las claves modificadas.
pub async fn save_patch(pool: &SqlitePool, patch: SettingsPatch) -> ApiResult<Vec<String>> {
    let current = load(pool).await?;
    let values = validate(patch, &current).await?;
    let mut tx = pool.begin().await?;
    for (key, value) in &values {
        set_raw(&mut *tx, key, value).await?;
    }
    tx.commit().await?;
    Ok(values.keys().cloned().collect())
}

pub async fn set_raw<'e, E>(executor: E, key: &str, value: &Value) -> ApiResult<()>
where
    E: sqlx::Executor<'e, Database = sqlx::Sqlite>,
{
    sqlx::query(
        "INSERT INTO configuracion (clave, valor) VALUES (?, ?)
         ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor",
    )
    .bind(key)
    .bind(value.to_string())
    .execute(executor)
    .await?;
    Ok(())
}
