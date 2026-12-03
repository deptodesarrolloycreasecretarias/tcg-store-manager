use axum::{Json, extract::State};
use serde::Serialize;
use sqlx::FromRow;

use crate::{auth::AuthUser, error::ApiResult, state::AppState};

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    id: i64,
    name: String,
    slug: String,
    tiebreaker_preset: String,
    win_points: i64,
    draw_points: i64,
    allow_draws: bool,
    mw_floor: Option<f64>,
    mw_cap: Option<f64>,
    color: String,
    active: bool,
}

pub async fn list(State(state): State<AppState>, _user: AuthUser) -> ApiResult<Json<Vec<Game>>> {
    let games = sqlx::query_as::<_, Game>(
        "SELECT id, nombre AS name, slug, preset_desempate AS tiebreaker_preset,
                puntos_victoria AS win_points, puntos_empate AS draw_points,
                permite_empate AS allow_draws, piso_mw AS mw_floor, tope_mw AS mw_cap,
                color, activo AS active
         FROM juegos ORDER BY id",
    )
    .fetch_all(&state.db.pool().await)
    .await?;
    Ok(Json(games))
}
