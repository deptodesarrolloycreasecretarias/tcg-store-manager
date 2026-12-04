//! Torneos (fase 4): persistencia y reglas de estado sobre el motor puro de
//! `crate::engine`. Contrato en `docs/API_FASE4.md`.
//!
//! - `config`: `TournamentConfig`, valores por defecto y validación.
//! - `fixups`: recálculos de torneos terminados pedidos por una migración.
//! - `repo`: carga del estado completo y traducción BD ↔ motor.
//! - `service`: cada mutación (se ejecuta dentro de una transacción
//!   `BEGIN IMMEDIATE` abierta por la ruta: leer → motor → escribir).
//! - `reports`: reportes de resultados de los jugadores (fase 6).
//! - `view`: respuestas de la API (`TournamentDetail`, `actions`, temporizador).

pub mod config;
pub mod fixups;
pub mod repo;
pub mod reports;
pub mod service;
pub mod view;

use axum::http::StatusCode;
use serde_json::Value;

use crate::{auth::AuthUser, engine::EngineError, error::ApiError};

/// Quien ejecuta una acción.
#[derive(Debug, Clone)]
pub struct Actor {
    pub id: i64,
    pub device: Option<String>,
    pub is_admin: bool,
}

impl From<&AuthUser> for Actor {
    fn from(u: &AuthUser) -> Self {
        Self {
            id: u.id,
            device: u.device.0.clone(),
            is_admin: u.is_admin(),
        }
    }
}

/// Encabezado con un aviso que el frontend muestra al usuario.
pub const WARNING_HEADER: &str = "x-gg-warning";

/// Aviso al corregir un resultado con rondas posteriores ya emparejadas.
pub const LATER_ROUNDS_WARNING: &str =
    "Las rondas siguientes ya se emparejaron con el resultado anterior";

/// Resultado de una mutación: actividad por registrar (después del commit) y
/// un aviso opcional para el encabezado `X-GG-Warning`.
#[derive(Debug, Default)]
pub struct Outcome {
    pub activity: Vec<(&'static str, Value)>,
    pub warning: Option<&'static str>,
}

impl Outcome {
    pub fn with(action: &'static str, detail: Value) -> Self {
        Self {
            activity: vec![(action, detail)],
            warning: None,
        }
    }

    pub fn push(&mut self, action: &'static str, detail: Value) {
        self.activity.push((action, detail));
    }
}

/// Primera letra en mayúscula (los mensajes internos del motor van en minúscula).
fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

/// Traduce un error del motor a un error de la API.
pub fn engine_err(e: EngineError) -> ApiError {
    match e {
        EngineError::InvalidResult(msg) => ApiError::validation(capitalize(&msg)),
        EngineError::InvalidState(msg) => ApiError::conflict(capitalize(&msg)),
        EngineError::PendingMatches => {
            ApiError::conflict("La ronda anterior tiene partidas sin resultado")
        }
        EngineError::NotEnoughPlayers(n) => {
            ApiError::conflict(format!("Se necesitan al menos {n} jugadores activos"))
        }
        other @ (EngineError::UnknownPlayer(_) | EngineError::DuplicatePlayer(_)) => {
            ApiError::new(StatusCode::CONFLICT, "CONFLICT", other.to_string())
        }
    }
}

/// 409 con el motivo dado por las reglas de avance.
pub fn blocked(reason: String) -> ApiError {
    ApiError::conflict(reason)
}
