//! Fase 6: estado y control del servidor en la red local, y sesiones
//! conectadas (solo ADMIN). Contrato en docs/API_FASE6.md, sección 4.

use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::FromRow;

use crate::{
    activity,
    auth::RequireAdmin,
    error::{ApiError, ApiJson, ApiResult},
    net::{RequestOrigin, lan_addresses},
    settings,
    state::AppState,
    util::to_iso,
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: Option<u16>,
    pub configured_port: u16,
    pub allow_admin: bool,
    pub addresses: Vec<String>,
    pub error: Option<String>,
    pub caller_origin: RequestOrigin,
    pub connected_clients: usize,
}

pub async fn status_of(state: &AppState, origin: RequestOrigin) -> ApiResult<NetworkStatus> {
    let s = settings::load(&state.db.pool().await).await?;
    let port = state.lan.port();
    Ok(NetworkStatus {
        enabled: s.lan_enabled,
        running: state.lan.is_running(),
        port,
        configured_port: s.lan_port,
        allow_admin: s.lan_allow_admin,
        addresses: lan_addresses(port.unwrap_or(s.lan_port)),
        error: state.lan.error(),
        caller_origin: origin,
        connected_clients: state.hub.count(),
    })
}

pub async fn get(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
) -> ApiResult<Json<NetworkStatus>> {
    Ok(Json(status_of(&state, admin.origin).await?))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkPatch {
    pub enabled: Option<bool>,
    pub port: Option<u16>,
    pub allow_admin: Option<bool>,
}

async fn save(state: &AppState, key: &str, value: Value) -> ApiResult<()> {
    settings::set_raw(&state.db.pool().await, key, &value).await
}

pub async fn update(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
    ApiJson(body): ApiJson<NetworkPatch>,
) -> ApiResult<Json<NetworkStatus>> {
    if admin.origin == RequestOrigin::Lan {
        return Err(ApiError::forbidden(
            "Esto solo se cambia desde la PC principal",
        ));
    }
    let pool = state.db.pool().await;
    let current = settings::load(&pool).await?;
    if let Some(port) = body.port {
        if port < 1024 {
            return Err(ApiError::validation(
                "El puerto debe estar entre 1024 y 65535",
            ));
        }
        if port == current.server_port {
            return Err(ApiError::validation(
                "El puerto de la red local debe ser distinto al de la app",
            ));
        }
    }
    if let Some(allow) = body.allow_admin
        && allow != current.lan_allow_admin
    {
        save(&state, "lanAllowAdmin", json!(allow)).await?;
    }
    let port = body.port.unwrap_or(current.lan_port);
    if port != current.lan_port {
        save(&state, "lanPort", json!(port)).await?;
    }
    let want = body.enabled.unwrap_or(current.lan_enabled);
    let was_running = state.lan.is_running();
    let log = |action: &'static str, detail: Value| {
        let pool = pool.clone();
        let admin = admin.clone();
        async move {
            activity::log(
                &pool,
                Some(admin.id),
                action,
                Some(detail),
                admin.device.as_deref(),
            )
            .await;
        }
    };

    if want {
        // Encender (o reiniciar si cambió el puerto).
        match state.lan.start(&state, port).await {
            Ok(real) => {
                if !current.lan_enabled {
                    save(&state, "lanEnabled", json!(true)).await?;
                }
                if !was_running || body.port.is_some_and(|p| p != current.lan_port) {
                    log(
                        activity::RED_ENCENDIDA,
                        json!({ "port": real, "configuredPort": port }),
                    )
                    .await;
                }
            }
            Err(reason) => {
                save(&state, "lanEnabled", json!(false)).await?;
                return Err(ApiError::conflict(reason));
            }
        }
    } else {
        if current.lan_enabled {
            save(&state, "lanEnabled", json!(false)).await?;
        }
        if was_running {
            state.lan.stop(&state).await;
            log(activity::RED_APAGADA, json!({ "port": port })).await;
        }
    }
    if body
        .allow_admin
        .is_some_and(|a| a != current.lan_allow_admin)
    {
        log(
            activity::SETTINGS_UPDATED,
            json!({ "keys": ["lanAllowAdmin"] }),
        )
        .await;
    }
    Ok(Json(status_of(&state, admin.origin).await?))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkSession {
    pub id: i64,
    pub user_name: String,
    pub role: String,
    pub origin: String,
    pub ip: Option<String>,
    pub device: Option<String>,
    pub created_at: String,
    pub last_seen_at: Option<String>,
    pub current: bool,
    pub live: bool,
}

#[derive(FromRow)]
struct SessionListRow {
    id: i64,
    token_hash: String,
    user_name: String,
    role: String,
    origin: String,
    ip: Option<String>,
    device: Option<String>,
    created_at: String,
    last_seen_at: Option<String>,
}

pub async fn sessions(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
) -> ApiResult<Json<Vec<NetworkSession>>> {
    let rows: Vec<SessionListRow> = sqlx::query_as(
        "SELECT s.rowid AS id, s.token_hash, u.nombre AS user_name, u.rol AS role,
                s.origen AS origin, s.ip, s.dispositivo AS device, s.creado_en AS created_at,
                s.ultimo_uso AS last_seen_at
         FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
         WHERE s.expira_en > ? AND u.activo = 1
         ORDER BY s.creado_en DESC, s.rowid DESC",
    )
    .bind(to_iso(chrono::Utc::now()))
    .fetch_all(&state.db.pool().await)
    .await?;
    let live = state.hub.live_tokens();
    Ok(Json(
        rows.into_iter()
            .map(|r| NetworkSession {
                id: r.id,
                current: r.token_hash == admin.token_hash,
                live: live.contains(&r.token_hash),
                user_name: r.user_name,
                role: r.role,
                origin: r.origin,
                ip: r.ip,
                device: r.device,
                created_at: r.created_at,
                last_seen_at: r.last_seen_at,
            })
            .collect(),
    ))
}

pub async fn close_session(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
    Path(id): Path<i64>,
) -> ApiResult<StatusCode> {
    let pool = state.db.pool().await;
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT s.token_hash, u.nombre, s.origen FROM sesiones s
         JOIN usuarios u ON u.id = s.usuario_id WHERE s.rowid = ?",
    )
    .bind(id)
    .fetch_optional(&pool)
    .await?;
    let (token_hash, user_name, origin) =
        row.ok_or_else(|| ApiError::not_found("No se encontró la sesión"))?;
    if token_hash == admin.token_hash {
        return Err(ApiError::conflict(
            "No puedes cerrar tu propia sesión desde aquí; usa Salir",
        ));
    }
    sqlx::query("DELETE FROM sesiones WHERE token_hash = ?")
        .bind(&token_hash)
        .execute(&pool)
        .await?;
    state.hub.revoke_token(&token_hash);
    activity::log(
        &pool,
        Some(admin.id),
        activity::SESION_CERRADA,
        Some(json!({ "sessionId": id, "userName": user_name, "origin": origin })),
        admin.device.as_deref(),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}
