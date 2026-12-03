//! Clientes: alta, edición, búsqueda, foto y movimientos.

use std::collections::HashSet;

use axum::{
    Json,
    body::Bytes,
    extract::{Path, Query, State, rejection::BytesRejection},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, QueryBuilder, Sqlite, SqliteConnection};

use crate::{
    activity,
    auth::AuthUser,
    error::{ApiError, ApiJson, ApiResult},
    ledger::{self, CUSTOMER_SUMMARY_SELECT, CustomerSummary, CustomerSummaryRow, Operation},
    money::Credits,
    settings::double_option,
    state::AppState,
    text,
    util::{self, now_iso},
};

/// Tamaño máximo de la foto de un cliente.
pub const MAX_PHOTO_BYTES: usize = 1024 * 1024;

#[derive(Serialize)]
pub struct Page<T> {
    pub items: Vec<T>,
    pub total: i64,
}

// ---------------------------------------------------------------------------
// Modelo
// ---------------------------------------------------------------------------

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct OfficialId {
    game_id: i64,
    game_name: String,
    official_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerStats {
    operations: i64,
    total_recharged: Credits,
    total_spent: Credits,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Customer {
    #[serde(flatten)]
    summary: CustomerSummary,
    email: Option<String>,
    birthday: Option<String>,
    notes: Option<String>,
    official_ids: Vec<OfficialId>,
    created_at: String,
    updated_at: String,
    stats: CustomerStats,
}

#[derive(FromRow)]
struct CustomerRow {
    nombre: String,
    apodo: Option<String>,
    telefono: Option<String>,
    email: Option<String>,
    cumpleanos: Option<String>,
    notas: Option<String>,
    activo: bool,
    creado_en: String,
    actualizado_en: String,
}

async fn customer_row(conn: &mut SqliteConnection, id: i64) -> ApiResult<CustomerRow> {
    sqlx::query_as(
        "SELECT nombre, apodo, telefono, email, cumpleanos, notas, activo, creado_en,
                actualizado_en
         FROM clientes WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| ApiError::not_found("No se encontró el cliente"))
}

async fn official_ids(conn: &mut SqliteConnection, id: i64) -> ApiResult<Vec<OfficialId>> {
    Ok(sqlx::query_as(
        "SELECT o.juego_id AS game_id, j.nombre AS game_name, o.id_oficial AS official_id
         FROM clientes_ids_oficiales o JOIN juegos j ON j.id = o.juego_id
         WHERE o.cliente_id = ? ORDER BY j.id",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?)
}

pub async fn load_customer(conn: &mut SqliteConnection, id: i64) -> ApiResult<Customer> {
    let row = customer_row(conn, id).await?;
    let summary = ledger::customer_summary(conn, id)
        .await?
        .ok_or_else(|| ApiError::not_found("No se encontró el cliente"))?;
    let official_ids = official_ids(conn, id).await?;
    // Los totales no cuentan operaciones revertidas; `operations` no cuenta los
    // REVERSO.
    let (operations, recharged, spent): (i64, i64, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(tipo <> 'REVERSO'), 0),
                COALESCE(SUM(CASE WHEN tipo = 'RECARGA' AND revertida_por IS NULL
                             THEN total_c ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN tipo IN ('COMPRA', 'INSCRIPCION')
                             AND revertida_por IS NULL THEN -total_c ELSE 0 END), 0)
         FROM operaciones WHERE cliente_id = ?",
    )
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    Ok(Customer {
        summary,
        email: row.email,
        birthday: row.cumpleanos,
        notes: row.notas,
        official_ids,
        created_at: row.creado_en,
        updated_at: row.actualizado_en,
        stats: CustomerStats {
            operations,
            total_recharged: Credits(recharged),
            total_spent: Credits(spent),
        },
    })
}

// ---------------------------------------------------------------------------
// Validación
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialIdInput {
    game_id: i64,
    official_id: String,
}

fn validate_name(name: &str) -> ApiResult<String> {
    text::required(name, "El nombre", 1, 80)
}

fn validate_nickname(v: Option<&str>) -> ApiResult<Option<String>> {
    text::optional(v, "El apodo", 40)
}

fn validate_phone(v: Option<&str>) -> ApiResult<Option<String>> {
    text::optional(v, "El teléfono", 30)
}

fn validate_email(v: Option<&str>) -> ApiResult<Option<String>> {
    let email = text::optional(v, "El correo", 120)?;
    if let Some(e) = &email {
        let valid = !e.chars().any(char::is_whitespace)
            && e.split_once('@')
                .is_some_and(|(user, domain)| !user.is_empty() && domain.contains('.'));
        if !valid {
            return Err(ApiError::validation("El correo no es válido"));
        }
    }
    Ok(email)
}

fn validate_birthday(v: Option<&str>) -> ApiResult<Option<String>> {
    let Some(b) = v.map(str::trim).filter(|b| !b.is_empty()) else {
        return Ok(None);
    };
    let date = NaiveDate::parse_from_str(b, "%Y-%m-%d")
        .map_err(|_| ApiError::validation("El cumpleaños debe ser una fecha válida AAAA-MM-DD"))?;
    Ok(Some(date.format("%Y-%m-%d").to_string()))
}

fn validate_notes(v: Option<&str>) -> ApiResult<Option<String>> {
    text::optional(v, "Las notas", 2000)
}

/// Valida la lista de IDs oficiales: uno por juego y juegos existentes.
async fn validate_official_ids(
    conn: &mut SqliteConnection,
    input: Vec<OfficialIdInput>,
) -> ApiResult<Vec<(i64, String)>> {
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(input.len());
    for item in input {
        if !seen.insert(item.game_id) {
            return Err(ApiError::validation(
                "Solo se permite un ID oficial por juego",
            ));
        }
        let official = text::required(&item.official_id, "El ID oficial", 1, 60)?;
        let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM juegos WHERE id = ?")
            .bind(item.game_id)
            .fetch_optional(&mut *conn)
            .await?;
        if exists.is_none() {
            return Err(ApiError::validation(format!(
                "El juego {} no existe",
                item.game_id
            )));
        }
        out.push((item.game_id, official));
    }
    Ok(out)
}

/// Apodo único sin distinguir mayúsculas (también en letras acentuadas, que
/// `COLLATE NOCASE` no cubre).
async fn ensure_unique_nickname(
    conn: &mut SqliteConnection,
    nickname: &str,
    except_id: Option<i64>,
) -> ApiResult<()> {
    let rows: Vec<(i64, String)> =
        sqlx::query_as("SELECT id, apodo FROM clientes WHERE apodo IS NOT NULL")
            .fetch_all(&mut *conn)
            .await?;
    let wanted = nickname.to_lowercase();
    if rows
        .iter()
        .any(|(id, n)| Some(*id) != except_id && n.to_lowercase() == wanted)
    {
        return Err(nickname_conflict());
    }
    Ok(())
}

fn nickname_conflict() -> ApiError {
    ApiError::conflict("El apodo ya está en uso por otro cliente")
}

fn map_unique(err: sqlx::Error) -> ApiError {
    match &err {
        sqlx::Error::Database(db) if db.is_unique_violation() => nickname_conflict(),
        _ => err.into(),
    }
}

struct SearchFields<'a> {
    name: &'a str,
    nickname: Option<&'a str>,
    phone: Option<&'a str>,
    email: Option<&'a str>,
    official_ids: &'a [String],
}

fn customer_search(f: &SearchFields<'_>) -> String {
    let phone_digits = f.phone.map(text::digits).unwrap_or_default();
    let mut parts: Vec<&str> = vec![f.name];
    parts.extend(f.nickname);
    parts.push(&phone_digits);
    parts.extend(f.email);
    parts.extend(f.official_ids.iter().map(String::as_str));
    text::search_blob(parts)
}

async fn replace_official_ids(
    conn: &mut SqliteConnection,
    id: i64,
    ids: &[(i64, String)],
) -> ApiResult<()> {
    sqlx::query("DELETE FROM clientes_ids_oficiales WHERE cliente_id = ?")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    for (game_id, official) in ids {
        sqlx::query(
            "INSERT INTO clientes_ids_oficiales (cliente_id, juego_id, id_oficial)
             VALUES (?, ?, ?)",
        )
        .bind(id)
        .bind(game_id)
        .bind(official)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Listado
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ListQuery {
    q: Option<String>,
    status: Option<String>,
    sort: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

fn push_status(qb: &mut QueryBuilder<'_, Sqlite>, status: &str) {
    match status {
        "active" => {
            qb.push(" AND c.activo = 1");
        }
        "inactive" => {
            qb.push(" AND c.activo = 0");
        }
        _ => {}
    }
}

fn push_search(qb: &mut QueryBuilder<'_, Sqlite>, patterns: &[String]) {
    for p in patterns {
        qb.push(" AND c.busqueda LIKE ")
            .push_bind(p.clone())
            .push(" ESCAPE '\\'");
    }
}

pub async fn list(
    State(state): State<AppState>,
    _user: AuthUser,
    Query(query): Query<ListQuery>,
) -> ApiResult<Json<Page<CustomerSummary>>> {
    let status = query.status.as_deref().unwrap_or("active");
    if !matches!(status, "active" | "inactive" | "all") {
        return Err(ApiError::validation(
            "status debe ser active, inactive o all",
        ));
    }
    let order = match query.sort.as_deref().unwrap_or("name") {
        "name" => "COALESCE(c.apodo, c.nombre) COLLATE NOCASE, c.id",
        "balance" => "balance_c DESC, COALESCE(c.apodo, c.nombre) COLLATE NOCASE, c.id",
        "recent" => "b.ultima IS NULL, b.ultima DESC, c.id DESC",
        _ => {
            return Err(ApiError::validation("sort debe ser name, balance o recent"));
        }
    };
    let limit = query.limit.unwrap_or(50).clamp(1, 500);
    let offset = query.offset.unwrap_or(0).max(0);
    let patterns = text::like_patterns(query.q.as_deref().unwrap_or(""));

    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;

    let mut count = QueryBuilder::<Sqlite>::new("SELECT COUNT(*) FROM clientes c WHERE 1 = 1");
    push_status(&mut count, status);
    push_search(&mut count, &patterns);
    let total: i64 = count.build_query_scalar().fetch_one(&mut *conn).await?;

    let mut qb = QueryBuilder::<Sqlite>::new(CUSTOMER_SUMMARY_SELECT);
    qb.push(" WHERE 1 = 1");
    push_status(&mut qb, status);
    push_search(&mut qb, &patterns);
    qb.push(" ORDER BY ")
        .push(order)
        .push(" LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);
    let rows: Vec<CustomerSummaryRow> = qb.build_query_as().fetch_all(&mut *conn).await?;
    Ok(Json(Page {
        items: rows.into_iter().map(Into::into).collect(),
        total,
    }))
}

// ---------------------------------------------------------------------------
// Alta y edición
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBody {
    name: String,
    nickname: Option<String>,
    phone: Option<String>,
    email: Option<String>,
    birthday: Option<String>,
    notes: Option<String>,
    official_ids: Option<Vec<OfficialIdInput>>,
}

pub async fn create(
    State(state): State<AppState>,
    user: AuthUser,
    ApiJson(body): ApiJson<CreateBody>,
) -> ApiResult<(StatusCode, Json<Customer>)> {
    let name = validate_name(&body.name)?;
    let nickname = validate_nickname(body.nickname.as_deref())?;
    let phone = validate_phone(body.phone.as_deref())?;
    let email = validate_email(body.email.as_deref())?;
    let birthday = validate_birthday(body.birthday.as_deref())?;
    let notes = validate_notes(body.notes.as_deref())?;

    let pool = state.db.pool().await;
    let mut tx = pool.begin().await?;
    let ids = validate_official_ids(&mut tx, body.official_ids.unwrap_or_default()).await?;
    if let Some(n) = &nickname {
        ensure_unique_nickname(&mut tx, n, None).await?;
    }
    let official: Vec<String> = ids.iter().map(|(_, o)| o.clone()).collect();
    let busqueda = customer_search(&SearchFields {
        name: &name,
        nickname: nickname.as_deref(),
        phone: phone.as_deref(),
        email: email.as_deref(),
        official_ids: &official,
    });
    let now = now_iso();
    let id = sqlx::query(
        "INSERT INTO clientes (nombre, apodo, telefono, email, cumpleanos, notas, busqueda,
                               creado_en, actualizado_en)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&name)
    .bind(&nickname)
    .bind(&phone)
    .bind(&email)
    .bind(&birthday)
    .bind(&notes)
    .bind(&busqueda)
    .bind(&now)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_unique)?
    .last_insert_rowid();
    replace_official_ids(&mut tx, id, &ids).await?;
    tx.commit().await?;

    activity::log(
        &pool,
        Some(user.id),
        activity::CUSTOMER_CREATED,
        Some(json!({ "customerId": id, "name": name, "nickname": nickname })),
        user.device.as_deref(),
    )
    .await;

    let mut conn = pool.acquire().await?;
    let customer = load_customer(&mut conn, id).await?;
    Ok((StatusCode::CREATED, Json(customer)))
}

pub async fn get(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<Json<Customer>> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    Ok(Json(load_customer(&mut conn, id).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBody {
    name: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    nickname: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    phone: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    email: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    birthday: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    notes: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    official_ids: Option<Option<Vec<OfficialIdInput>>>,
    active: Option<bool>,
}

pub async fn update(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    ApiJson(body): ApiJson<UpdateBody>,
) -> ApiResult<Json<Customer>> {
    let pool = state.db.pool().await;
    let mut tx = pool.begin().await?;
    let current = customer_row(&mut tx, id).await?;

    if let Some(active) = body.active
        && active != current.activo
        && !user.is_admin()
    {
        return Err(ApiError::forbidden(
            "Solo un administrador puede desactivar o reactivar clientes",
        ));
    }

    let name = match &body.name {
        Some(n) => validate_name(n)?,
        None => current.nombre.clone(),
    };
    let nickname = match &body.nickname {
        Some(v) => validate_nickname(v.as_deref())?,
        None => current.apodo.clone(),
    };
    let phone = match &body.phone {
        Some(v) => validate_phone(v.as_deref())?,
        None => current.telefono.clone(),
    };
    let email = match &body.email {
        Some(v) => validate_email(v.as_deref())?,
        None => current.email.clone(),
    };
    let birthday = match &body.birthday {
        Some(v) => validate_birthday(v.as_deref())?,
        None => current.cumpleanos.clone(),
    };
    let notes = match &body.notes {
        Some(v) => validate_notes(v.as_deref())?,
        None => current.notas.clone(),
    };
    let new_ids = match body.official_ids {
        Some(list) => Some(validate_official_ids(&mut tx, list.unwrap_or_default()).await?),
        None => None,
    };
    if let Some(n) = &nickname {
        ensure_unique_nickname(&mut tx, n, Some(id)).await?;
    }

    // Campos que cambian, para la actividad.
    let mut changed: Vec<&str> = Vec::new();
    for (field, before, after) in [
        ("name", Some(&current.nombre), Some(&name)),
        ("nickname", current.apodo.as_ref(), nickname.as_ref()),
        ("phone", current.telefono.as_ref(), phone.as_ref()),
        ("email", current.email.as_ref(), email.as_ref()),
        ("birthday", current.cumpleanos.as_ref(), birthday.as_ref()),
        ("notes", current.notas.as_ref(), notes.as_ref()),
    ] {
        if before != after {
            changed.push(field);
        }
    }

    let official: Vec<String> = match &new_ids {
        Some(ids) => ids.iter().map(|(_, o)| o.clone()).collect(),
        None => official_ids(&mut tx, id)
            .await?
            .into_iter()
            .map(|o| o.official_id)
            .collect(),
    };
    if let Some(ids) = &new_ids {
        replace_official_ids(&mut tx, id, ids).await?;
        changed.push("officialIds");
    }
    let active = body.active.unwrap_or(current.activo);
    let busqueda = customer_search(&SearchFields {
        name: &name,
        nickname: nickname.as_deref(),
        phone: phone.as_deref(),
        email: email.as_deref(),
        official_ids: &official,
    });
    if changed.is_empty() && active == current.activo {
        tx.commit().await?;
        let mut conn = pool.acquire().await?;
        return Ok(Json(load_customer(&mut conn, id).await?));
    }
    sqlx::query(
        "UPDATE clientes SET nombre = ?, apodo = ?, telefono = ?, email = ?, cumpleanos = ?,
                notas = ?, activo = ?, busqueda = ?, actualizado_en = ?
         WHERE id = ?",
    )
    .bind(&name)
    .bind(&nickname)
    .bind(&phone)
    .bind(&email)
    .bind(&birthday)
    .bind(&notes)
    .bind(active)
    .bind(&busqueda)
    .bind(now_iso())
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(map_unique)?;
    tx.commit().await?;

    if !changed.is_empty() {
        activity::log(
            &pool,
            Some(user.id),
            activity::CUSTOMER_UPDATED,
            Some(json!({ "customerId": id, "name": name, "fields": changed })),
            user.device.as_deref(),
        )
        .await;
    }
    if active != current.activo {
        let action = if active {
            activity::CUSTOMER_REACTIVATED
        } else {
            activity::CUSTOMER_DEACTIVATED
        };
        activity::log(
            &pool,
            Some(user.id),
            action,
            Some(json!({ "customerId": id, "name": name })),
            user.device.as_deref(),
        )
        .await;
    }

    let mut conn = pool.acquire().await?;
    Ok(Json(load_customer(&mut conn, id).await?))
}

// ---------------------------------------------------------------------------
// Foto
// ---------------------------------------------------------------------------

/// Tipo de imagen declarado y comprobado con los primeros bytes del archivo.
pub(crate) fn photo_mime(headers: &HeaderMap, data: &[u8]) -> ApiResult<&'static str> {
    let declared = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .map(|v| v.trim().to_ascii_lowercase())
        .unwrap_or_default();
    let mime = match declared.as_str() {
        "image/jpeg" | "image/jpg" => "image/jpeg",
        "image/png" => "image/png",
        "image/webp" => "image/webp",
        _ => {
            return Err(ApiError::validation(
                "La foto debe ser una imagen JPEG, PNG o WebP",
            ));
        }
    };
    let matches = match mime {
        "image/jpeg" => data.starts_with(&[0xFF, 0xD8, 0xFF]),
        "image/png" => data.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
        _ => data.len() >= 12 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP",
    };
    if !matches {
        return Err(ApiError::validation(
            "El archivo no es una imagen válida del tipo indicado",
        ));
    }
    Ok(mime)
}

async fn ensure_customer(conn: &mut SqliteConnection, id: i64) -> ApiResult<String> {
    sqlx::query_scalar("SELECT nombre FROM clientes WHERE id = ?")
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| ApiError::not_found("No se encontró el cliente"))
}

pub async fn put_photo(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    headers: HeaderMap,
    body: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Customer>> {
    let data = body.map_err(|rejection| {
        if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE {
            ApiError::payload_too_large("La foto no puede pesar más de 1 MB")
        } else {
            ApiError::validation("No se pudo leer la foto")
        }
    })?;
    if data.len() > MAX_PHOTO_BYTES {
        return Err(ApiError::payload_too_large(
            "La foto no puede pesar más de 1 MB",
        ));
    }
    if data.is_empty() {
        return Err(ApiError::validation("Falta la imagen"));
    }
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let name = ensure_customer(&mut conn, id).await?;
    let mime = photo_mime(&headers, &data)?;
    let now = now_iso();
    sqlx::query(
        "INSERT INTO clientes_fotos (cliente_id, mime, actualizado_en, datos) VALUES (?, ?, ?, ?)
         ON CONFLICT (cliente_id) DO UPDATE
         SET mime = excluded.mime, actualizado_en = excluded.actualizado_en,
             datos = excluded.datos",
    )
    .bind(id)
    .bind(mime)
    .bind(&now)
    .bind(data.as_ref())
    .execute(&mut *conn)
    .await?;
    activity::log(
        &pool,
        Some(user.id),
        activity::CUSTOMER_UPDATED,
        Some(json!({ "customerId": id, "name": name, "fields": ["photo"] })),
        user.device.as_deref(),
    )
    .await;
    Ok(Json(load_customer(&mut conn, id).await?))
}

pub async fn get_photo(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<Response> {
    let pool = state.db.pool().await;
    let row: Option<(String, Vec<u8>)> =
        sqlx::query_as("SELECT mime, datos FROM clientes_fotos WHERE cliente_id = ?")
            .bind(id)
            .fetch_optional(&pool)
            .await?;
    let (mime, data) = row.ok_or_else(|| ApiError::not_found("El cliente no tiene foto"))?;
    let content_type =
        HeaderValue::from_str(&mime).unwrap_or(HeaderValue::from_static("image/jpeg"));
    Ok((
        [
            (header::CONTENT_TYPE, content_type),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, max-age=31536000"),
            ),
        ],
        data,
    )
        .into_response())
}

pub async fn delete_photo(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<StatusCode> {
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    let name = ensure_customer(&mut conn, id).await?;
    let deleted = sqlx::query("DELETE FROM clientes_fotos WHERE cliente_id = ?")
        .bind(id)
        .execute(&mut *conn)
        .await?
        .rows_affected();
    if deleted > 0 {
        activity::log(
            &pool,
            Some(user.id),
            activity::CUSTOMER_UPDATED,
            Some(json!({ "customerId": id, "name": name, "fields": ["photo"] })),
            user.device.as_deref(),
        )
        .await;
    }
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// Movimientos del cliente
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct OperationsQuery {
    from: Option<String>,
    to: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

#[derive(Serialize)]
pub struct CustomerOperationsPage {
    items: Vec<Operation>,
    total: i64,
    balance: Credits,
}

pub fn validate_type_filter(kind: Option<&str>) -> ApiResult<Option<String>> {
    match kind.map(str::trim).filter(|k| !k.is_empty()) {
        None => Ok(None),
        Some(k) if ledger::OPERATION_TYPES.contains(&k) => Ok(Some(k.to_string())),
        Some(_) => Err(ApiError::validation("Tipo de operación desconocido")),
    }
}

pub async fn operations(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(id): Path<i64>,
    Query(query): Query<OperationsQuery>,
) -> ApiResult<Json<CustomerOperationsPage>> {
    let (start, end) = util::optional_bounds(query.from.as_deref(), query.to.as_deref())?;
    let filter = ledger::OperationFilter {
        start,
        end,
        kind: validate_type_filter(query.kind.as_deref())?,
        customer_id: Some(id),
        user_id: None,
    };
    let limit = query.limit.unwrap_or(50).clamp(1, 500);
    let offset = query.offset.unwrap_or(0).max(0);
    let pool = state.db.pool().await;
    let mut conn = pool.acquire().await?;
    ensure_customer(&mut conn, id).await?;
    let (items, total) = ledger::list_operations(&mut conn, &filter, limit, offset).await?;
    let balance = ledger::balance(&mut conn, id).await?;
    Ok(Json(CustomerOperationsPage {
        items,
        total,
        balance: Credits(balance),
    }))
}
