//! PIN (argon2id), tokens de sesión (solo se guarda su SHA-256) y extractores
//! `AuthUser` / `RequireAdmin`.

use argon2::{
    Argon2, PasswordHash, PasswordHasher, PasswordVerifier,
    password_hash::{SaltString, rand_core::OsRng},
};
use axum::{
    extract::{FromRequestParts, MatchedPath},
    http::{Method, header, request::Parts},
};
use chrono::{Duration, Utc};
use rand::RngCore;
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::{FromRow, SqlitePool};

use crate::{
    error::{ApiError, ApiResult},
    net::{ClientInfo, RequestOrigin},
    state::AppState,
    util::{parse_iso, to_iso},
};

pub const SESSION_HOURS: i64 = 12;
pub const MAX_FAILED_ATTEMPTS: i64 = 5;
pub const LOCK_SECONDS: i64 = 60;

pub const ROLE_ADMIN: &str = "ADMIN";
pub const ROLE_PANTALLA: &str = "PANTALLA";

/// Rutas que puede usar el rol PANTALLA (solo lectura de pantallas).
/// No incluye el detalle de torneos (`/api/tournaments/{id}` trae datos
/// privados): las pantallas usan la API pública.
pub const PANTALLA_ALLOWED: [(&str, &str); 8] = [
    ("GET", "/api/auth/me"),
    ("POST", "/api/auth/logout"),
    ("GET", "/api/settings/public"),
    ("GET", "/api/settings/logo"),
    ("GET", "/api/games"),
    ("GET", "/api/tournaments"),
    ("GET", "/api/ranking"),
    ("GET", "/api/ranking/months"),
];

pub const PANTALLA_FORBIDDEN: &str = "El usuario Pantalla solo puede ver las pantallas";
pub const ADMIN_LAN_FORBIDDEN: &str =
    "Los administradores solo pueden entrar desde la PC principal";
pub const ROLES: [&str; 3] = ["ADMIN", "STAFF", "PANTALLA"];

// ---------------------------------------------------------------------------
// Modelo de usuario expuesto por la API
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: i64,
    pub name: String,
    pub role: String,
    pub active: bool,
    pub created_at: String,
    pub last_login_at: Option<String>,
}

pub const USER_COLUMNS: &str = "id, nombre AS name, rol AS role, activo AS active, \
                                creado_en AS created_at, ultimo_login AS last_login_at";

pub async fn find_user(pool: &SqlitePool, id: i64) -> ApiResult<Option<User>> {
    let sql = format!("SELECT {USER_COLUMNS} FROM usuarios WHERE id = ?");
    Ok(sqlx::query_as::<_, User>(&sql)
        .bind(id)
        .fetch_optional(pool)
        .await?)
}

// ---------------------------------------------------------------------------
// Validaciones
// ---------------------------------------------------------------------------

pub fn validate_pin(pin: &str) -> ApiResult<()> {
    if (4..=8).contains(&pin.len()) && pin.chars().all(|c| c.is_ascii_digit()) {
        Ok(())
    } else {
        Err(ApiError::validation("El PIN debe tener de 4 a 8 dígitos"))
    }
}

pub fn validate_name(name: &str) -> ApiResult<String> {
    let name = name.trim();
    let len = name.chars().count();
    if len == 0 || len > 40 {
        return Err(ApiError::validation(
            "El nombre debe tener entre 1 y 40 caracteres",
        ));
    }
    Ok(name.to_string())
}

pub fn validate_role(role: &str) -> ApiResult<&'static str> {
    ROLES
        .iter()
        .find(|r| **r == role)
        .copied()
        .ok_or_else(|| ApiError::validation("El rol debe ser ADMIN, STAFF o PANTALLA"))
}

/// Comprueba que no exista otro usuario con el mismo nombre sin distinguir
/// mayúsculas (incluidas letras acentuadas, que `COLLATE NOCASE` no cubre).
pub async fn ensure_unique_name(
    pool: &SqlitePool,
    name: &str,
    except_id: Option<i64>,
) -> ApiResult<()> {
    let rows: Vec<(i64, String)> = sqlx::query_as("SELECT id, nombre FROM usuarios")
        .fetch_all(pool)
        .await?;
    let wanted = name.to_lowercase();
    if rows
        .iter()
        .any(|(id, n)| Some(*id) != except_id && n.to_lowercase() == wanted)
    {
        return Err(ApiError::conflict("Ya existe un usuario con ese nombre"));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// PIN
// ---------------------------------------------------------------------------

pub async fn hash_pin(pin: String) -> ApiResult<String> {
    tokio::task::spawn_blocking(move || {
        let salt = SaltString::generate(&mut OsRng);
        Argon2::default()
            .hash_password(pin.as_bytes(), &salt)
            .map(|h| h.to_string())
            .map_err(|e| ApiError::internal(format!("argon2: {e}")))
    })
    .await?
}

pub async fn verify_pin(pin: String, hash: String) -> ApiResult<bool> {
    Ok(tokio::task::spawn_blocking(move || {
        PasswordHash::new(&hash)
            .map(|parsed| {
                Argon2::default()
                    .verify_password(pin.as_bytes(), &parsed)
                    .is_ok()
            })
            .unwrap_or(false)
    })
    .await?)
}

// ---------------------------------------------------------------------------
// Sesiones
// ---------------------------------------------------------------------------

pub fn hash_token(token: &str) -> String {
    hex(&Sha256::digest(token.as_bytes()))
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        })
}

pub struct NewSession {
    pub token: String,
    pub expires_at: String,
}

/// Crea una sesión para `user_id` y devuelve el token en claro (solo se guarda
/// su hash).
pub async fn create_session(
    pool: &SqlitePool,
    user_id: i64,
    device: Option<&str>,
    client: &ClientInfo,
) -> ApiResult<NewSession> {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let token = hex(&bytes);
    let now = Utc::now();
    let expires_at = to_iso(now + Duration::hours(SESSION_HOURS));

    // Limpieza oportunista de sesiones vencidas.
    sqlx::query("DELETE FROM sesiones WHERE expira_en <= ?")
        .bind(to_iso(now))
        .execute(pool)
        .await?;

    sqlx::query(
        "INSERT INTO sesiones (token_hash, usuario_id, creado_en, expira_en, dispositivo,
                               origen, ip, ultimo_uso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(hash_token(&token))
    .bind(user_id)
    .bind(to_iso(now))
    .bind(&expires_at)
    .bind(device)
    .bind(client.origin.as_str())
    .bind(client.ip_string())
    .bind(to_iso(now))
    .execute(pool)
    .await?;
    Ok(NewSession { token, expires_at })
}

// ---------------------------------------------------------------------------
// Extractores
// ---------------------------------------------------------------------------

/// Dispositivo que hace la petición (User-Agent, recortado).
#[derive(Debug, Clone, Default)]
pub struct Device(pub Option<String>);

impl Device {
    pub fn as_deref(&self) -> Option<&str> {
        self.0.as_deref()
    }

    fn from_parts(parts: &Parts) -> Self {
        Self(
            parts
                .headers
                .get(header::USER_AGENT)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.chars().take(200).collect()),
        )
    }
}

impl<S: Send + Sync> FromRequestParts<S> for Device {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        Ok(Self::from_parts(parts))
    }
}

/// Usuario autenticado con `Authorization: Bearer <token>`. Cada uso renueva la
/// expiración de la sesión.
#[derive(Debug, Clone)]
pub struct AuthUser {
    pub id: i64,
    pub name: String,
    pub role: String,
    pub token_hash: String,
    pub device: Device,
    /// Fase 6: listener por el que llegó la petición.
    pub origin: RequestOrigin,
}

impl AuthUser {
    pub fn is_admin(&self) -> bool {
        self.role == ROLE_ADMIN
    }
}

/// Sesión vigente con su usuario.
#[derive(Debug, Clone, FromRow)]
pub struct SessionRow {
    pub id: i64,
    pub name: String,
    pub role: String,
    pub expires_at: String,
    /// `LOCAL` o `LAN`.
    pub session_origin: String,
}

/// Busca una sesión vigente (no vencida, usuario activo) por el hash del token.
pub async fn find_session(pool: &SqlitePool, token_hash: &str) -> ApiResult<Option<SessionRow>> {
    Ok(sqlx::query_as(
        "SELECT u.id AS id, u.nombre AS name, u.rol AS role, s.expira_en AS expires_at,
                s.origen AS session_origin
         FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
         WHERE s.token_hash = ? AND s.expira_en > ? AND u.activo = 1",
    )
    .bind(token_hash)
    .bind(to_iso(Utc::now()))
    .fetch_optional(pool)
    .await?)
}

/// ¿Puede un ADMIN usar la API desde la red? (`lanAllowAdmin`).
pub async fn lan_admin_allowed(pool: &SqlitePool) -> ApiResult<bool> {
    Ok(crate::settings::load(pool).await?.lan_allow_admin)
}

/// ¿La sesión sigue siendo usable? Una sesión LAN con la red apagada no lo es.
pub fn session_usable(state: &AppState, row: &SessionRow) -> bool {
    row.session_origin != "LAN" || state.lan.is_running()
}

fn pantalla_allows(method: &Method, path: Option<&str>) -> bool {
    let Some(path) = path else { return false };
    PANTALLA_ALLOWED
        .iter()
        .any(|(m, p)| *m == method.as_str() && *p == path)
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| {
                v.strip_prefix("Bearer ")
                    .or_else(|| v.strip_prefix("bearer "))
            })
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .ok_or_else(|| ApiError::unauthorized("Inicia sesión para continuar"))?;

        let token_hash = hash_token(token);
        let pool = state.db.pool().await;
        let now = Utc::now();
        let expired =
            || ApiError::unauthorized("La sesión expiró o no es válida. Inicia sesión de nuevo");
        let row = find_session(&pool, &token_hash)
            .await?
            .ok_or_else(expired)?;
        if !session_usable(state, &row) {
            return Err(expired());
        }
        let origin = RequestOrigin::of(&parts.extensions);

        // Fase 6: PANTALLA solo puede usar las rutas de lectura de pantallas.
        if row.role == ROLE_PANTALLA {
            let path = parts.extensions.get::<MatchedPath>().map(|p| p.as_str());
            if !pantalla_allows(&parts.method, path) {
                return Err(ApiError::forbidden(PANTALLA_FORBIDDEN));
            }
        }
        // Fase 6: un ADMIN desde la red solo si se permite.
        if row.role == ROLE_ADMIN
            && origin == RequestOrigin::Lan
            && !lan_admin_allowed(&pool).await?
        {
            return Err(ApiError::forbidden(ADMIN_LAN_FORBIDDEN));
        }

        // Renovación: se extiende a 12 h desde ahora (como mucho una escritura por
        // minuto por sesión) y se anota el último uso.
        let new_expiry = now + Duration::hours(SESSION_HOURS);
        let should_renew =
            parse_iso(&row.expires_at).is_none_or(|exp| new_expiry - exp > Duration::seconds(60));
        if should_renew {
            sqlx::query("UPDATE sesiones SET expira_en = ?, ultimo_uso = ? WHERE token_hash = ?")
                .bind(to_iso(new_expiry))
                .bind(to_iso(now))
                .bind(&token_hash)
                .execute(&pool)
                .await?;
        }

        Ok(Self {
            id: row.id,
            name: row.name,
            role: row.role,
            token_hash,
            device: Device::from_parts(parts),
            origin,
        })
    }
}

/// Como [`AuthUser`], pero exige el rol ADMIN (403 si no lo tiene).
#[derive(Debug, Clone)]
pub struct RequireAdmin(pub AuthUser);

impl FromRequestParts<AppState> for RequireAdmin {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let user = AuthUser::from_request_parts(parts, state).await?;
        if !user.is_admin() {
            return Err(ApiError::forbidden(
                "Solo un administrador puede hacer esto",
            ));
        }
        Ok(Self(user))
    }
}
