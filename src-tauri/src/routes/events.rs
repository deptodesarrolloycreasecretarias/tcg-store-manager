//! Fase 6: `GET /api/events` (WebSocket). Contrato en docs/API_FASE6.md,
//! sección 8.
//!
//! - Con `?token=` válido (y rol distinto de PANTALLA): canal autenticado con
//!   todos los temas. Si la sesión se cierra o vence, se manda `revoked`.
//! - Sin token (o inválido, o PANTALLA): canal público.

use std::{collections::BTreeSet, time::Duration};

use axum::{
    extract::{
        Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    response::Response,
};
use serde::Deserialize;
use serde_json::json;
use tokio::sync::broadcast::error::RecvError;

use crate::{
    auth::{self, ROLE_ADMIN, ROLE_PANTALLA},
    net::{
        ClientInfo, RequestOrigin,
        hub::{ALL, Control, is_public_topic},
    },
    state::AppState,
    tournaments::view::iso_millis,
};

/// Intervalo de ping (y de revisión de la sesión).
pub const PING_SECONDS: u64 = 30;

#[derive(Deserialize)]
pub struct EventsQuery {
    token: Option<String>,
}

/// Sesión asociada a la conexión.
#[derive(Clone)]
struct WsSession {
    token_hash: String,
    authenticated: bool,
}

async fn resolve_session(
    state: &AppState,
    token: &str,
    origin: RequestOrigin,
) -> Option<WsSession> {
    let token = token.trim();
    if token.is_empty() {
        return None;
    }
    session_from_hash(state, auth::hash_token(token), origin)
        .await
        .ok()
        .flatten()
}

/// Sesión vigente para `token_hash`, con el canal que le corresponde hoy (el
/// rol o el permiso de ADMIN por LAN pueden cambiar con el socket abierto).
/// `Err` = error pasajero de la BD, que no debe cerrar la conexión.
async fn session_from_hash(
    state: &AppState,
    token_hash: String,
    origin: RequestOrigin,
) -> Result<Option<WsSession>, ()> {
    let pool = state.db.pool().await;
    let Some(row) = auth::find_session(&pool, &token_hash)
        .await
        .map_err(|_| ())?
    else {
        return Ok(None);
    };
    if !auth::session_usable(state, &row) {
        return Ok(None);
    }
    let admin_blocked = row.role == ROLE_ADMIN
        && origin == RequestOrigin::Lan
        && !auth::lan_admin_allowed(&pool).await.map_err(|_| ())?;
    if admin_blocked {
        return Ok(None);
    }
    Ok(Some(WsSession {
        token_hash,
        authenticated: row.role != ROLE_PANTALLA,
    }))
}

pub async fn events(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    client: ClientInfo,
    Query(q): Query<EventsQuery>,
) -> Response {
    let session = match q.token.as_deref() {
        Some(t) => resolve_session(&state, t, client.origin).await,
        None => None,
    };
    ws.on_upgrade(move |socket| run(socket, state, client.origin, session))
}

async fn send_json(socket: &mut WebSocket, value: serde_json::Value) -> bool {
    socket
        .send(Message::Text(value.to_string().into()))
        .await
        .is_ok()
}

async fn run(
    mut socket: WebSocket,
    state: AppState,
    origin: RequestOrigin,
    session: Option<WsSession>,
) {
    let authenticated = session.as_ref().is_some_and(|s| s.authenticated);
    let token_hash = session.as_ref().map(|s| s.token_hash.clone());
    let mut rx = state.hub.subscribe();
    let (conn_id, mut ctl) = state.hub.register(origin, token_hash.clone());
    let allowed = |t: &str| authenticated || is_public_topic(t);

    let hello = json!({
        "type": "hello",
        "serverNow": iso_millis(chrono::Utc::now()),
        "authenticated": authenticated,
    });
    if send_json(&mut socket, hello).await {
        let mut ping = tokio::time::interval(Duration::from_secs(PING_SECONDS));
        ping.tick().await;
        loop {
            tokio::select! {
                msg = socket.recv() => match msg {
                    None | Some(Err(_)) | Some(Ok(Message::Close(_))) => break,
                    Some(Ok(_)) => {}
                },
                c = ctl.recv() => {
                    if c == Some(Control::Revoke) {
                        let _ = send_json(&mut socket, json!({ "type": "revoked" })).await;
                    }
                    let _ = socket.send(Message::Close(None)).await;
                    break;
                }
                ev = rx.recv() => {
                    let mut topics: BTreeSet<String> = BTreeSet::new();
                    match ev {
                        Ok(list) => topics.extend(list.iter().filter(|t| allowed(t)).cloned()),
                        Err(RecvError::Lagged(_)) => {
                            topics.insert(ALL.to_string());
                        }
                        Err(RecvError::Closed) => break,
                    }
                    // Se juntan los temas que ya estén en cola en un solo mensaje.
                    loop {
                        match rx.try_recv() {
                            Ok(list) => topics.extend(list.iter().filter(|t| allowed(t)).cloned()),
                            Err(tokio::sync::broadcast::error::TryRecvError::Lagged(_)) => {
                                topics.insert(ALL.to_string());
                            }
                            Err(_) => break,
                        }
                    }
                    if !topics.is_empty() {
                        let topics: Vec<String> = topics.into_iter().collect();
                        if !send_json(&mut socket, json!({ "type": "invalidate", "topics": topics })).await {
                            break;
                        }
                    }
                }
                _ = ping.tick() => {
                    if let Some(h) = &token_hash {
                        match session_from_hash(&state, h.clone(), origin).await {
                            Ok(None) => {
                                let _ = send_json(&mut socket, json!({ "type": "revoked" })).await;
                                let _ = socket.send(Message::Close(None)).await;
                                break;
                            }
                            // Cambió el rol: se cierra para que el cliente se
                            // reconecte en el canal que le toca.
                            Ok(Some(s)) if s.authenticated != authenticated => {
                                let _ = socket.send(Message::Close(None)).await;
                                break;
                            }
                            _ => {}
                        }
                    }
                    if socket.send(Message::Ping(Vec::new().into())).await.is_err() {
                        break;
                    }
                }
            }
        }
    }
    state.hub.unregister(conn_id);
}
