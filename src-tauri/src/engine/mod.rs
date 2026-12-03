//! Motor de torneos de TCG Store Manager (fase 3).
//!
//! Módulo puro (sin BD ni HTTP). Contrato completo en `docs/MOTOR_TORNEOS.md`.
//!
//! - `swiss`, `matching`, `standings`, `round_robin`: suizo, emparejamiento
//!   de costo mínimo, desempates/clasificación y todos contra todos.
//! - `elimination`, `top_cut`: eliminación directa y doble, corte final.

pub mod elimination;
pub mod matching;
pub mod rng;
pub mod round_robin;
pub mod standings;
pub mod swiss;
pub mod top_cut;
pub mod types;

pub use types::*;
