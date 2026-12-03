use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::SqlitePool;

use crate::{
    activity,
    auth::{self, ROLE_ADMIN, RequireAdmin, USER_COLUMNS, User},
    error::{ApiError, ApiJson, ApiResult},
    state::AppState,
    util::now_iso,
};

pub async fn list(
    State(state): State<AppState>,
    _admin: RequireAdmin,
) -> ApiResult<Json<Vec<User>>> {
    let sql = format!("SELECT {USER_COLUMNS} FROM usuarios ORDER BY id");
    let users = sqlx::query_as::<_, User>(&sql)
        .fetch_all(&state.db.pool().await)
        .await?;
    Ok(Json(users))
}

#[derive(Deserialize)]
pub struct CreateBody {
    name: String,
    role: String,
    pin: String,
}

fn map_unique(err: sqlx::Error) -> ApiError {
    match &err {
        sqlx::Error::Database(db) if db.is_unique_violation() => {
            ApiError::conflict("Ya existe un usuario con ese nombre")
        }
        _ => err.into(),
    }
}

pub async fn create(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
    ApiJson(body): ApiJson<CreateBody>,
) -> ApiResult<(StatusCode, Json<User>)> {
    let pool = state.db.pool().await;
    let name = auth::validate_name(&body.name)?;
    let role = auth::validate_role(&body.role)?;
    auth::validate_pin(&body.pin)?;
    auth::ensure_unique_name(&pool, &name, None).await?;
    let pin_hash = auth::hash_pin(body.pin).await?;

    let id =
        sqlx::query("INSERT INTO usuarios (nombre, rol, pin_hash, creado_en) VALUES (?, ?, ?, ?)")
            .bind(&name)
            .bind(role)
            .bind(pin_hash)
            .bind(now_iso())
            .execute(&pool)
            .await
            .map_err(map_unique)?
            .last_insert_rowid();

    activity::log(
        &pool,
        Some(admin.id),
        activity::USER_CREATED,
        Some(json!({ "userId": id, "name": name, "role": role })),
        admin.device.as_deref(),
    )
    .await;

    let user = auth::find_user(&pool, id)
        .await?
        .ok_or_else(|| ApiError::internal("usuario recién creado no encontrado"))?;
    Ok((StatusCode::CREATED, Json(user)))
}

#[derive(Deserialize)]
pub struct UpdateBody {
    name: Option<String>,
    role: Option<String>,
    pin: Option<String>,
    active: Option<bool>,
}

async fn other_active_admins(pool: &SqlitePool, except_id: i64) -> ApiResult<i64> {
    Ok(sqlx::query_scalar(
        "SELECT COUNT(*) FROM usuarios WHERE rol = 'ADMIN' AND activo = 1 AND id <> ?",
    )
    .bind(except_id)
    .fetch_one(pool)
    .await?)
}

pub async fn update(
    State(state): State<AppState>,
    RequireAdmin(admin): RequireAdmin,
    Path(id): Path<i64>,
    ApiJson(body): ApiJson<UpdateBody>,
) -> ApiResult<Json<User>> {
    let pool = state.db.pool().await;
    let current = auth::find_user(&pool, id)
        .await?
        .ok_or_else(|| ApiError::not_found("No se encontró el usuario"))?;

    let name = body.name.as_deref().map(auth::validate_name).transpose()?;
    let role = body.role.as_deref().map(auth::validate_role).transpose()?;
    if let Some(pin) = &body.pin {
        auth::validate_pin(pin)?;
    }

    // Un administrador no puede desactivarse ni quitarse el rol a sí mismo
    // (se quedaría sin acceso a esta misma pantalla).
    if id == admin.id && (body.active == Some(false) || role.is_some_and(|r| r != ROLE_ADMIN)) {
        return Err(ApiError::conflict(
            "No puedes desactivarte ni quitarte el rol de administrador a ti mismo",
        ));
    }

    // Protección del último ADMIN activo.
    let stays_admin = role.unwrap_or(current.role.as_str()) == ROLE_ADMIN;
    let stays_active = body.active.unwrap_or(current.active);
    if current.role == ROLE_ADMIN
        && current.active
        && (!stays_admin || !stays_active)
        && other_active_admins(&pool, id).await? == 0
    {
        return Err(ApiError::conflict(
            "No se puede desactivar ni quitar el rol al último administrador activo",
        ));
    }

    if let Some(n) = &name {
        auth::ensure_unique_name(&pool, n, Some(id)).await?;
    }
    let pin_hash = match body.pin {
        Some(pin) => Some(auth::hash_pin(pin).await?),
        None => None,
    };

    let mut changes = Map::new();
    // BEGIN IMMEDIATE: la protección del último ADMIN se vuelve a comprobar
    // bajo el candado (dos administradores quitándose el rol a la vez).
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    if let Some(n) = &name
        && *n != current.name
    {
        sqlx::query("UPDATE usuarios SET nombre = ? WHERE id = ?")
            .bind(n)
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(map_unique)?;
        changes.insert("name".into(), json!(n));
    }
    if let Some(r) = role
        && r != current.role
    {
        sqlx::query("UPDATE usuarios SET rol = ? WHERE id = ?")
            .bind(r)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        changes.insert("role".into(), json!(r));
    }
    if let Some(hash) = pin_hash {
        // Cambiar el PIN también levanta un bloqueo pendiente.
        sqlx::query(
            "UPDATE usuarios SET pin_hash = ?, intentos_fallidos = 0, bloqueado_hasta = NULL
             WHERE id = ?",
        )
        .bind(hash)
        .bind(id)
        .execute(&mut *tx)
        .await?;
        changes.insert("pinChanged".into(), json!(true));
    }
    if let Some(active) = body.active
        && active != current.active
    {
        sqlx::query("UPDATE usuarios SET activo = ? WHERE id = ?")
            .bind(active)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        if !active {
            // Un usuario desactivado pierde sus sesiones abiertas.
            sqlx::query("DELETE FROM sesiones WHERE usuario_id = ?")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        changes.insert("active".into(), json!(active));
    }
    let admins_left: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM usuarios WHERE rol = 'ADMIN' AND activo = 1")
            .fetch_one(&mut *tx)
            .await?;
    if admins_left == 0 {
        return Err(ApiError::conflict(
            "No se puede desactivar ni quitar el rol al último administrador activo",
        ));
    }
    tx.commit().await?;

    if !changes.is_empty() {
        changes.insert("userId".into(), json!(id));
        activity::log(
            &pool,
            Some(admin.id),
            activity::USER_UPDATED,
            Some(Value::Object(changes)),
            admin.device.as_deref(),
        )
        .await;
    }

    let user = auth::find_user(&pool, id)
        .await?
        .ok_or_else(|| ApiError::not_found("No se encontró el usuario"))?;
    Ok(Json(user))
}
