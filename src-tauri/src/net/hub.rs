//! Eventos en tiempo real: un `broadcast` con los temas invalidados y el
//! registro de las conexiones WebSocket abiertas (para `connectedClients`,
//! `live`, `revoked` y para cerrar las de la red al apagarla).

use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

use axum::http::Method;
use tokio::sync::{broadcast, mpsc};

use crate::net::RequestOrigin;

/// Temas invalidados por una mutación.
pub type Topics = Arc<Vec<String>>;

/// Tema que significa "recargar todo".
pub const ALL: &str = "*";

/// Orden para una conexión concreta.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Control {
    /// La sesión se cerró: mandar `revoked` y cerrar.
    Revoke,
    /// Cerrar sin aviso (logout propio o apagado de la red).
    Close,
}

struct Conn {
    origin: RequestOrigin,
    token_hash: Option<String>,
    ctl: mpsc::UnboundedSender<Control>,
}

pub struct EventHub {
    tx: broadcast::Sender<Topics>,
    conns: Mutex<HashMap<u64, Conn>>,
    next_id: AtomicU64,
}

impl Default for EventHub {
    fn default() -> Self {
        let (tx, _) = broadcast::channel(256);
        Self {
            tx,
            conns: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
        }
    }
}

impl EventHub {
    /// Publica temas (sin suscriptores no pasa nada).
    pub fn publish(&self, topics: Vec<String>) {
        if !topics.is_empty() {
            let _ = self.tx.send(Arc::new(topics));
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Topics> {
        self.tx.subscribe()
    }

    fn conns(&self) -> std::sync::MutexGuard<'_, HashMap<u64, Conn>> {
        self.conns.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Registra una conexión. Devuelve su id y el canal de órdenes.
    pub fn register(
        &self,
        origin: RequestOrigin,
        token_hash: Option<String>,
    ) -> (u64, mpsc::UnboundedReceiver<Control>) {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (ctl, rx) = mpsc::unbounded_channel();
        self.conns().insert(
            id,
            Conn {
                origin,
                token_hash,
                ctl,
            },
        );
        (id, rx)
    }

    pub fn unregister(&self, id: u64) {
        self.conns().remove(&id);
    }

    /// WebSocket abiertos (locales y de la red).
    pub fn count(&self) -> usize {
        self.conns().len()
    }

    /// Hashes de las sesiones que tienen un WebSocket abierto.
    pub fn live_tokens(&self) -> HashSet<String> {
        self.conns()
            .values()
            .filter_map(|c| c.token_hash.clone())
            .collect()
    }

    fn send_where(&self, pred: impl Fn(&Conn) -> bool, control: Control) -> usize {
        let conns = self.conns();
        conns
            .values()
            .filter(|c| pred(c))
            .filter(|c| c.ctl.send(control).is_ok())
            .count()
    }

    /// Manda `revoked` a los WebSocket de una sesión.
    pub fn revoke_token(&self, token_hash: &str) -> usize {
        self.send_where(
            |c| c.token_hash.as_deref() == Some(token_hash),
            Control::Revoke,
        )
    }

    /// Cierra sin aviso los WebSocket de una sesión.
    pub fn close_token(&self, token_hash: &str) -> usize {
        self.send_where(
            |c| c.token_hash.as_deref() == Some(token_hash),
            Control::Close,
        )
    }

    /// Cierra los WebSocket que llegaron por un listener.
    pub fn close_origin(&self, origin: RequestOrigin) -> usize {
        self.send_where(|c| c.origin == origin, Control::Close)
    }
}

/// Temas que ve un canal público (sin sesión o PANTALLA).
pub fn is_public_topic(topic: &str) -> bool {
    topic == ALL
        || topic.starts_with("tournament:")
        || matches!(topic, "tournaments" | "ranking" | "settings")
}

fn strs(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

/// Temas que invalida una mutación exitosa según su ruta (tabla de la
/// sección 8 del contrato).
pub fn topics_for(method: &Method, path: &str) -> Vec<String> {
    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return Vec::new();
    }
    let Some(rest) = path.strip_prefix("/api/") else {
        return Vec::new();
    };
    let seg: Vec<&str> = rest.split('/').filter(|s| !s.is_empty()).collect();
    match seg.as_slice() {
        ["tournaments"] | ["tournaments", "series"] => strs(&["tournaments", "dashboard"]),
        ["tournament-templates", ..] => strs(&["tournaments", "dashboard"]),
        ["tournaments", id, tail @ ..] if id.parse::<i64>().is_ok() => {
            let t = format!("tournament:{id}");
            let mut out = vec![t];
            match tail.first().copied() {
                None => out.extend(strs(&["tournaments", "dashboard", "credits"])),
                Some("start" | "top-cut") => {
                    out.extend(strs(&["tournaments", "dashboard", "credits"]))
                }
                // Fase 8: las inscripciones en efectivo mueven la caja.
                Some("registrations") => {
                    out.extend(strs(&["tournaments", "dashboard", "credits", "cash"]))
                }
                Some("finish" | "reopen") => {
                    out.extend(strs(&["tournaments", "dashboard", "credits", "ranking"]))
                }
                // Cancelar devuelve el efectivo de las inscripciones pagadas en efectivo.
                Some("cancel") => out.extend(strs(&[
                    "tournaments",
                    "dashboard",
                    "credits",
                    "ranking",
                    "cash",
                ])),
                _ => {}
            }
            out
        }
        ["public", "tournaments", id, "reports"] if id.parse::<i64>().is_ok() => {
            vec![format!("tournament:{id}")]
        }
        ["customers", ..] => strs(&["customers", "credits", "dashboard"]),
        // Fase 8: las recargas mueven la caja y las compras el stock.
        ["operations", ..] => strs(&["customers", "credits", "dashboard", "cash", "products"]),
        ["products", ..] => strs(&["customers", "credits", "dashboard", "products"]),
        ["sales", ..] => strs(&[
            "sales",
            "products",
            "cash",
            "dashboard",
            "customers",
            "credits",
        ]),
        ["inventory", ..] => strs(&["products", "dashboard"]),
        ["cash", ..] => strs(&["cash", "dashboard"]),
        ["ranking" | "points-tables", ..] => strs(&["ranking", "dashboard"]),
        ["settings", ..] | ["network", ..] => strs(&["settings"]),
        ["users", ..] => strs(&["users"]),
        ["backups", _, "restore"] => strs(&[ALL]),
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temas_por_ruta() {
        let post = Method::POST;
        assert_eq!(
            topics_for(&post, "/api/tournaments"),
            vec!["tournaments", "dashboard"]
        );
        assert_eq!(
            topics_for(&Method::PUT, "/api/tournaments/5/matches/9"),
            vec!["tournament:5"]
        );
        assert_eq!(
            topics_for(&Method::PATCH, "/api/tournaments/5"),
            vec!["tournament:5", "tournaments", "dashboard", "credits"]
        );
        assert!(topics_for(&post, "/api/tournaments/5/finish").contains(&"ranking".to_string()));
        assert_eq!(
            topics_for(&post, "/api/public/tournaments/3/reports"),
            vec!["tournament:3"]
        );
        assert_eq!(topics_for(&post, "/api/backups/x.db/restore"), vec!["*"]);
        assert_eq!(
            topics_for(&post, "/api/tournaments/series"),
            vec!["tournaments", "dashboard"]
        );
        assert!(topics_for(&Method::GET, "/api/tournaments").is_empty());
        assert!(topics_for(&post, "/api/sales").contains(&"cash".to_string()));
        assert!(topics_for(&post, "/api/sales/3/cancel").contains(&"sales".to_string()));
        assert_eq!(
            topics_for(&post, "/api/cash/open"),
            vec!["cash", "dashboard"]
        );
        assert!(topics_for(&post, "/api/inventory/entries").contains(&"products".to_string()));
        assert!(
            topics_for(&post, "/api/tournaments/2/registrations").contains(&"cash".to_string())
        );
        assert!(topics_for(&post, "/api/auth/login").is_empty());
    }

    #[test]
    fn temas_publicos() {
        assert!(is_public_topic("tournament:4"));
        assert!(is_public_topic("ranking"));
        assert!(!is_public_topic("customers"));
        assert!(!is_public_topic("users"));
    }
}
