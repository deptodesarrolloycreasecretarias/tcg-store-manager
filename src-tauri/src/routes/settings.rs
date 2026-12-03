use axum::{
    Json,
    body::Bytes,
    extract::{State, rejection::BytesRejection},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::json;
use sqlx::SqlitePool;

use crate::{
    activity,
    auth::RequireAdmin,
    error::{ApiError, ApiJson, ApiResult},
    settings::{self, PublicSettings, Settings, SettingsPatch},
    state::AppState,
    util::now_iso,
};

/// Tamaño máximo del logo de la tienda.
pub const MAX_LOGO_BYTES: usize = 1024 * 1024;

pub async fn public(State(state): State<AppState>) -> ApiResult<Json<PublicSettings>> {
    let pool = state.db.pool().await;
    let mut public: PublicSettings = settings::load(&pool).await?.into();
    public.logo_version = logo_version(&pool).await?;
    Ok(Json(public))
}

/// Fecha de actualización del logo subido, o `None` si se usa el genérico.
pub async fn logo_version(pool: &SqlitePool) -> ApiResult<Option<String>> {
    Ok(
        sqlx::query_scalar("SELECT actualizado_en FROM tienda_logo WHERE id = 1")
            .fetch_optional(pool)
            .await?,
    )
}

/// Logo de la tienda (público: lo usan el login, la TV y el portal del jugador).
pub async fn get_logo(State(state): State<AppState>) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let row: Option<(String, Vec<u8>)> =
        sqlx::query_as("SELECT mime, datos FROM tienda_logo WHERE id = 1")
            .fetch_optional(&pool)
            .await?;
    let (mime, data) = row.ok_or_else(|| ApiError::not_found("La tienda no tiene logo propio"))?;
    let content_type =
        HeaderValue::from_str(&mime).unwrap_or(HeaderValue::from_static("image/png"));
    Ok((
        [
            (header::CONTENT_TYPE, content_type),
            // El frontend agrega `?v=<logoVersion>`, así que se puede guardar en caché.
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=31536000"),
            ),
        ],
        data,
    )
        .into_response())
}

pub async fn put_logo(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
    headers: HeaderMap,
    body: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<PublicSettings>> {
    let data = body.map_err(|rejection| {
        if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE {
            ApiError::payload_too_large("El logo no puede pesar más de 1 MB")
        } else {
            ApiError::validation("No se pudo leer el logo")
        }
    })?;
    if data.len() > MAX_LOGO_BYTES {
        return Err(ApiError::payload_too_large(
            "El logo no puede pesar más de 1 MB",
        ));
    }
    if data.is_empty() {
        return Err(ApiError::validation("Falta la imagen"));
    }
    let mime = crate::routes::customers::photo_mime(&headers, &data)
        .map_err(|_| ApiError::validation("El logo debe ser una imagen PNG, JPEG o WebP"))?;
    let pool = state.db.pool().await;
    sqlx::query(
        "INSERT INTO tienda_logo (id, mime, actualizado_en, datos) VALUES (1, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE
         SET mime = excluded.mime, actualizado_en = excluded.actualizado_en,
             datos = excluded.datos",
    )
    .bind(mime)
    .bind(now_iso())
    .bind(data.as_ref())
    .execute(&pool)
    .await?;
    log_logo(&pool, admin.id, admin.device.as_deref()).await;
    public(State(state)).await
}

pub async fn delete_logo(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
) -> ApiResult<Json<PublicSettings>> {
    let pool = state.db.pool().await;
    let deleted = sqlx::query("DELETE FROM tienda_logo WHERE id = 1")
        .execute(&pool)
        .await?
        .rows_affected();
    if deleted > 0 {
        log_logo(&pool, admin.id, admin.device.as_deref()).await;
    }
    public(State(state)).await
}

async fn log_logo(pool: &SqlitePool, user_id: i64, device: Option<&str>) {
    activity::log(
        pool,
        Some(user_id),
        activity::SETTINGS_UPDATED,
        Some(json!({ "keys": ["logo"] })),
        device,
    )
    .await;
}

pub async fn get(State(state): State<AppState>, _admin: RequireAdmin) -> ApiResult<Json<Settings>> {
    Ok(Json(settings::load(&state.db.pool().await).await?))
}

pub async fn update(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
    ApiJson(patch): ApiJson<SettingsPatch>,
) -> ApiResult<Json<Settings>> {
    let pool = state.db.pool().await;
    let changed = settings::save_patch(&pool, patch).await?;
    if !changed.is_empty() {
        activity::log(
            &pool,
            Some(admin.id),
            activity::SETTINGS_UPDATED,
            Some(json!({ "keys": changed })),
            admin.device.as_deref(),
        )
        .await;
    }
    Ok(Json(settings::load(&pool).await?))
}
