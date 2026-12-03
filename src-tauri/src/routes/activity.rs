use axum::{
    Json,
    extract::{Query, State},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::FromRow;

use crate::{auth::RequireAdmin, error::ApiResult, state::AppState};

#[derive(Deserialize)]
pub struct Paging {
    limit: Option<i64>,
    offset: Option<i64>,
}

#[derive(FromRow)]
struct Row {
    id: i64,
    user_id: Option<i64>,
    user_name: Option<String>,
    action: String,
    detail: Option<String>,
    created_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityItem {
    id: i64,
    user_id: Option<i64>,
    user_name: Option<String>,
    action: String,
    detail: Value,
    created_at: String,
}

#[derive(Serialize)]
pub struct ActivityPage {
    items: Vec<ActivityItem>,
    total: i64,
}

pub async fn list(
    State(state): State<AppState>,
    _admin: RequireAdmin,
    Query(paging): Query<Paging>,
) -> ApiResult<Json<ActivityPage>> {
    let limit = paging.limit.unwrap_or(50).clamp(1, 500);
    let offset = paging.offset.unwrap_or(0).max(0);
    let pool = state.db.pool().await;

    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM actividad")
        .fetch_one(&pool)
        .await?;
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT a.id, a.usuario_id AS user_id, u.nombre AS user_name, a.accion AS action,
                a.detalle AS detail, a.creado_en AS created_at
         FROM actividad a LEFT JOIN usuarios u ON u.id = a.usuario_id
         ORDER BY a.creado_en DESC, a.id DESC
         LIMIT ? OFFSET ?",
    )
    .bind(limit)
    .bind(offset)
    .fetch_all(&pool)
    .await?;

    let items = rows
        .into_iter()
        .map(|r| ActivityItem {
            id: r.id,
            user_id: r.user_id,
            user_name: r.user_name,
            action: r.action,
            detail: r
                .detail
                .and_then(|d| serde_json::from_str(&d).ok())
                .unwrap_or(Value::Null),
            created_at: r.created_at,
        })
        .collect();
    Ok(Json(ActivityPage { items, total }))
}
