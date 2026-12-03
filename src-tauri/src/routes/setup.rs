use axum::{Json, extract::State};
use serde::Deserialize;
use serde_json::{Value, json};

use super::auth::{LoginResponse, start_session};
use crate::{
    activity,
    auth::{self, Device},
    error::{ApiError, ApiJson, ApiResult},
    settings,
    state::AppState,
    util::now_iso,
};

pub async fn needs_setup(pool: &sqlx::SqlitePool) -> ApiResult<bool> {
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM usuarios")
        .fetch_one(pool)
        .await?;
    Ok(count == 0)
}

pub async fn status(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    let needs = needs_setup(&state.db.pool().await).await?;
    Ok(Json(json!({ "needsSetup": needs })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupBody {
    store_name: String,
    admin_name: String,
    pin: String,
}

pub async fn setup(
    State(state): State<AppState>,
    device: Device,
    client: crate::net::ClientInfo,
    ApiJson(body): ApiJson<SetupBody>,
) -> ApiResult<Json<LoginResponse>> {
    let pool = state.db.pool().await;
    if !needs_setup(&pool).await? {
        return Err(ApiError::conflict("La configuración inicial ya se realizó"));
    }
    let store_name = body.store_name.trim().to_string();
    if store_name.is_empty() || store_name.chars().count() > 60 {
        return Err(ApiError::validation(
            "El nombre de la tienda debe tener entre 1 y 60 caracteres",
        ));
    }
    let admin_name = auth::validate_name(&body.admin_name)?;
    auth::validate_pin(&body.pin)?;
    let patch = settings::SettingsPatch {
        store_name: Some(store_name),
        ..Default::default()
    };

    let pin_hash = auth::hash_pin(body.pin).await?;
    // Inserción atómica: solo ocurre si la tabla sigue vacía.
    let result = sqlx::query(
        "INSERT INTO usuarios (nombre, rol, pin_hash, creado_en)
         SELECT ?, 'ADMIN', ?, ? WHERE NOT EXISTS (SELECT 1 FROM usuarios)",
    )
    .bind(&admin_name)
    .bind(&pin_hash)
    .bind(now_iso())
    .execute(&pool)
    .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::conflict("La configuración inicial ya se realizó"));
    }
    let user_id = result.last_insert_rowid();
    if let Err(err) = settings::save_patch(&pool, patch).await {
        // Si no se pudo guardar la configuración, se deshace para poder repetir el asistente.
        sqlx::query("DELETE FROM usuarios WHERE id = ?")
            .bind(user_id)
            .execute(&pool)
            .await?;
        return Err(err);
    }

    activity::log(
        &pool,
        Some(user_id),
        activity::SETUP,
        Some(json!({ "adminName": admin_name })),
        device.as_deref(),
    )
    .await;

    let response = start_session(&pool, user_id, &device, &client).await?;
    Ok(Json(response))
}
