use axum::{Json, extract::State, http::StatusCode};
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, SqlitePool};

use crate::{
    activity,
    auth::{
        self, ADMIN_LAN_FORBIDDEN, AuthUser, Device, LOCK_SECONDS, MAX_FAILED_ATTEMPTS, ROLE_ADMIN,
        User,
    },
    error::{ApiError, ApiJson, ApiResult},
    net::{ClientInfo, RequestOrigin},
    state::AppState,
    util::{now_iso, parse_iso, to_iso},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginResponse {
    pub token: String,
    pub user: User,
    pub expires_at: String,
}

/// Crea la sesión, actualiza `ultimo_login` y arma la respuesta de login.
pub async fn start_session(
    pool: &SqlitePool,
    user_id: i64,
    device: &Device,
    client: &ClientInfo,
) -> ApiResult<LoginResponse> {
    sqlx::query(
        "UPDATE usuarios SET ultimo_login = ?, intentos_fallidos = 0, bloqueado_hasta = NULL
         WHERE id = ?",
    )
    .bind(now_iso())
    .bind(user_id)
    .execute(pool)
    .await?;
    let session = auth::create_session(pool, user_id, device.as_deref(), client).await?;
    let user = auth::find_user(pool, user_id)
        .await?
        .ok_or_else(|| ApiError::internal("usuario recién creado no encontrado"))?;
    Ok(LoginResponse {
        token: session.token,
        user,
        expires_at: session.expires_at,
    })
}

#[derive(Serialize, FromRow)]
pub struct LoginUser {
    id: i64,
    name: String,
    role: String,
}

pub async fn login_users(
    State(state): State<AppState>,
    client: ClientInfo,
) -> ApiResult<Json<Vec<LoginUser>>> {
    let pool = state.db.pool().await;
    let mut users = sqlx::query_as::<_, LoginUser>(
        "SELECT id, nombre AS name, rol AS role FROM usuarios WHERE activo = 1
         ORDER BY nombre COLLATE NOCASE",
    )
    .fetch_all(&pool)
    .await?;
    // Fase 6: desde la red no se ofrecen los ADMIN si no se permiten.
    if client.origin == RequestOrigin::Lan && !auth::lan_admin_allowed(&pool).await? {
        users.retain(|u| u.role != ROLE_ADMIN);
    }
    Ok(Json(users))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginBody {
    user_id: i64,
    pin: String,
}

#[derive(FromRow)]
struct Credentials {
    id: i64,
    role: String,
    pin_hash: String,
    active: bool,
    locked_until: Option<String>,
}

pub async fn login(
    State(state): State<AppState>,
    device: Device,
    client: ClientInfo,
    ApiJson(body): ApiJson<LoginBody>,
) -> ApiResult<Json<LoginResponse>> {
    let pool = state.db.pool().await;
    if super::setup::needs_setup(&pool).await? {
        return Err(ApiError::setup_required());
    }
    let creds: Option<Credentials> = sqlx::query_as(
        "SELECT id, rol AS role, pin_hash, activo AS active,
                bloqueado_hasta AS locked_until
         FROM usuarios WHERE id = ?",
    )
    .bind(body.user_id)
    .fetch_optional(&pool)
    .await?;
    let creds = match creds {
        Some(c) if c.active => c,
        _ => {
            return Err(ApiError::unauthorized(
                "El usuario no existe o está inactivo",
            ));
        }
    };

    if creds.role == ROLE_ADMIN
        && client.origin == RequestOrigin::Lan
        && !auth::lan_admin_allowed(&pool).await?
    {
        return Err(ApiError::forbidden(ADMIN_LAN_FORBIDDEN));
    }

    let now = Utc::now();
    if let Some(until) = creds.locked_until.as_deref().and_then(parse_iso)
        && until > now
    {
        return Err(ApiError::locked((until - now).num_seconds() + 1));
    }

    // El intento se cuenta ANTES de verificar el PIN (incremento atómico): así
    // una ráfaga de intentos en paralelo no puede saltarse el bloqueo.
    let attempts: Option<i64> = sqlx::query_scalar(
        "UPDATE usuarios SET intentos_fallidos = intentos_fallidos + 1
         WHERE id = ? AND (bloqueado_hasta IS NULL OR bloqueado_hasta <= ?)
         RETURNING intentos_fallidos",
    )
    .bind(creds.id)
    .bind(to_iso(now))
    .fetch_optional(&pool)
    .await?;
    let Some(attempts) = attempts.filter(|a| *a <= MAX_FAILED_ATTEMPTS) else {
        return Err(ApiError::locked(LOCK_SECONDS));
    };

    let ok =
        auth::validate_pin(&body.pin).is_ok() && auth::verify_pin(body.pin, creds.pin_hash).await?;

    if !ok {
        let locked = attempts >= MAX_FAILED_ATTEMPTS;
        if locked {
            sqlx::query(
                "UPDATE usuarios SET intentos_fallidos = 0, bloqueado_hasta = ? WHERE id = ?",
            )
            .bind(to_iso(now + Duration::seconds(LOCK_SECONDS)))
            .bind(creds.id)
            .execute(&pool)
            .await?;
        }
        activity::log(
            &pool,
            Some(creds.id),
            activity::LOGIN_FAILED,
            Some(json!({ "attempt": attempts, "locked": locked })),
            device.as_deref(),
        )
        .await;
        return Err(if locked {
            ApiError::locked(LOCK_SECONDS)
        } else {
            ApiError::invalid_pin()
        });
    }

    let response = start_session(&pool, creds.id, &device, &client).await?;
    activity::log(
        &pool,
        Some(creds.id),
        activity::LOGIN,
        None,
        device.as_deref(),
    )
    .await;
    Ok(Json(response))
}

pub async fn logout(State(state): State<AppState>, user: AuthUser) -> ApiResult<StatusCode> {
    let pool = state.db.pool().await;
    sqlx::query("DELETE FROM sesiones WHERE token_hash = ?")
        .bind(&user.token_hash)
        .execute(&pool)
        .await?;
    state.hub.close_token(&user.token_hash);
    activity::log(
        &pool,
        Some(user.id),
        activity::LOGOUT,
        None,
        user.device.as_deref(),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn me(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<User>> {
    auth::find_user(&state.db.pool().await, user.id)
        .await?
        .map(Json)
        .ok_or_else(|| ApiError::unauthorized("La sesión ya no es válida"))
}
