use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde_json::{Value, json};

use crate::{
    activity,
    auth::RequireAdmin,
    backup::{self, Backup, BackupKind},
    error::ApiResult,
    state::AppState,
};

pub async fn list(State(state): State<AppState>, _admin: RequireAdmin) -> ApiResult<Json<Value>> {
    let dir = backup::backup_dir(&state).await?;
    let items = backup::list(&dir).await?;
    let last = items.first().map(|b| b.created_at.clone());
    Ok(Json(json!({
        "dir": dir.display().to_string(),
        "lastBackupAt": last,
        "items": items,
    })))
}

pub async fn create(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
) -> ApiResult<(StatusCode, Json<Backup>)> {
    let created = backup::create(&state, BackupKind::Manual).await?;
    activity::log(
        &state.db.pool().await,
        Some(admin.id),
        activity::BACKUP_CREATED,
        Some(json!({ "fileName": created.file_name, "kind": "MANUAL" })),
        admin.device.as_deref(),
    )
    .await;
    Ok((StatusCode::CREATED, Json(created)))
}

pub async fn restore(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
    Path(file_name): Path<String>,
) -> ApiResult<Json<Value>> {
    let pre_restore = backup::restore(&state, &file_name).await?;
    // Se registra en la BD ya restaurada.
    activity::log(
        &state.db.pool().await,
        Some(admin.id),
        activity::BACKUP_RESTORED,
        Some(json!({ "fileName": file_name, "preRestoreFileName": pre_restore })),
        admin.device.as_deref(),
    )
    .await;
    Ok(Json(json!({ "restored": true })))
}

pub async fn remove(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
    Path(file_name): Path<String>,
) -> ApiResult<StatusCode> {
    backup::delete(&state, &file_name).await?;
    activity::log(
        &state.db.pool().await,
        Some(admin.id),
        activity::BACKUP_DELETED,
        Some(json!({ "fileName": file_name })),
        admin.device.as_deref(),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}
