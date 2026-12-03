//! Errores de la API: siempre responden `{ "error": { "code", "message" } }`
//! con mensajes en español que el frontend puede mostrar tal cual.

use axum::{
    Json,
    extract::{FromRequest, Request, rejection::JsonRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};

#[derive(Debug, thiserror::Error)]
#[error("{code}: {message}")]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
    pub retry_after_seconds: Option<i64>,
    /// Campos adicionales dentro del objeto `error` (p. ej. `balance`).
    pub extra: Option<Map<String, Value>>,
}

pub type ApiResult<T> = Result<T, ApiError>;

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
            retry_after_seconds: None,
            extra: None,
        }
    }

    /// Agrega un campo adicional al objeto `error`.
    pub fn with_field(mut self, key: &str, value: impl serde::Serialize) -> Self {
        let value = serde_json::to_value(value).unwrap_or(Value::Null);
        self.extra
            .get_or_insert_with(Map::new)
            .insert(key.to_string(), value);
        self
    }

    pub fn payload_too_large(message: impl Into<String>) -> Self {
        Self::new(StatusCode::PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE", message)
    }

    /// Saldo insuficiente (422 `INSUFFICIENT_CREDITS`). Cantidades en centésimos.
    pub fn insufficient_credits(balance_c: i64, required_c: i64) -> Self {
        use crate::money::{Credits, format_credits};
        Self::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "INSUFFICIENT_CREDITS",
            format!(
                "Saldo insuficiente: tiene {} cr y se requieren {} cr",
                format_credits(balance_c),
                format_credits(required_c)
            ),
        )
        .with_field("balance", Credits(balance_c))
        .with_field("required", Credits(required_c))
    }

    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "UNAUTHORIZED", message)
    }

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, "FORBIDDEN", message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, "NOT_FOUND", message)
    }

    pub fn validation(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, "VALIDATION", message)
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, "CONFLICT", message)
    }

    pub fn setup_required() -> Self {
        Self::new(
            StatusCode::CONFLICT,
            "SETUP_REQUIRED",
            "Primero hay que completar la configuración inicial",
        )
    }

    pub fn invalid_pin() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "INVALID_PIN", "PIN incorrecto")
    }

    pub fn locked(retry_after_seconds: i64) -> Self {
        let secs = retry_after_seconds.max(1);
        Self {
            status: StatusCode::LOCKED,
            code: "LOCKED",
            message: format!("Demasiados intentos fallidos. Intenta de nuevo en {secs} segundos"),
            retry_after_seconds: Some(secs),
            extra: None,
        }
    }

    pub fn internal(err: impl std::fmt::Display) -> Self {
        tracing::error!("error interno: {err}");
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "INTERNAL",
            "Ocurrió un error interno",
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut body = Map::new();
        body.insert("code".into(), json!(self.code));
        body.insert("message".into(), json!(self.message));
        if let Some(secs) = self.retry_after_seconds {
            body.insert("retryAfterSeconds".into(), json!(secs));
        }
        if let Some(extra) = self.extra {
            body.extend(extra);
        }
        (self.status, Json(json!({ "error": Value::Object(body) }))).into_response()
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(err: sqlx::Error) -> Self {
        Self::internal(format!("base de datos: {err}"))
    }
}

impl From<sqlx::migrate::MigrateError> for ApiError {
    fn from(err: sqlx::migrate::MigrateError) -> Self {
        Self::internal(format!("migraciones: {err}"))
    }
}

impl From<std::io::Error> for ApiError {
    fn from(err: std::io::Error) -> Self {
        Self::internal(format!("E/S: {err}"))
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(err: anyhow::Error) -> Self {
        Self::internal(format!("{err:#}"))
    }
}

impl From<tokio::task::JoinError> for ApiError {
    fn from(err: tokio::task::JoinError) -> Self {
        Self::internal(format!("tarea: {err}"))
    }
}

/// Igual que `axum::Json`, pero los errores de lectura del cuerpo se responden
/// con el formato de error de la API (422 `VALIDATION`).
pub struct ApiJson<T>(pub T);

impl<S, T> FromRequest<S> for ApiJson<T>
where
    S: Send + Sync,
    T: DeserializeOwned,
{
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        match Json::<T>::from_request(req, state).await {
            Ok(Json(value)) => Ok(Self(value)),
            Err(rejection) => {
                tracing::debug!("cuerpo JSON inválido: {}", rejection.body_text());
                let message = match rejection {
                    JsonRejection::MissingJsonContentType(_) => {
                        "La solicitud debe enviarse como JSON (Content-Type: application/json)"
                    }
                    JsonRejection::JsonSyntaxError(_) => {
                        "El cuerpo de la solicitud no es JSON válido"
                    }
                    JsonRejection::JsonDataError(_) => {
                        "Faltan campos o tienen un formato incorrecto"
                    }
                    _ => "No se pudo leer el cuerpo de la solicitud",
                };
                Err(ApiError::validation(message))
            }
        }
    }
}
