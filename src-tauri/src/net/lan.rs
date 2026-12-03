//! Servidor en la red local (`0.0.0.0:<lanPort>`), encendido y apagado en
//! caliente. Sirve la misma API, el WebSocket y el frontend compilado.

use std::{
    net::{Ipv4Addr, SocketAddr},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU16, Ordering},
    },
    time::Duration,
};

use tokio::{net::TcpListener, sync::oneshot, task::JoinHandle};

use crate::{net::RequestOrigin, routes::build_router_for, state::AppState};

/// Cuántos puertos adicionales se prueban si el configurado está ocupado.
pub const EXTRA_PORTS: u16 = 10;

struct Running {
    /// Puerto pedido (configurado) y puerto real.
    requested: u16,
    port: u16,
    shutdown: oneshot::Sender<()>,
    handle: JoinHandle<()>,
}

#[derive(Default)]
pub struct LanController {
    /// Serializa encender/apagar.
    server: tokio::sync::Mutex<Option<Running>>,
    running: AtomicBool,
    port: AtomicU16,
    error: Mutex<Option<String>>,
}

/// Enlaza `ip:<port>`; si está ocupado prueba los siguientes `EXTRA_PORTS`.
pub async fn bind_with_fallback(ip: Ipv4Addr, port: u16) -> std::io::Result<TcpListener> {
    let last = port.saturating_add(EXTRA_PORTS);
    let mut last_err = None;
    for p in port..=last {
        match TcpListener::bind(SocketAddr::from((ip, p))).await {
            Ok(listener) => return Ok(listener),
            Err(err) => {
                tracing::warn!("puerto {ip}:{p} no disponible: {err}");
                last_err = Some(err);
            }
        }
        if port == 0 {
            break;
        }
    }
    Err(last_err.unwrap_or_else(|| std::io::Error::other("sin puertos")))
}

impl LanController {
    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    /// Puerto real en el que escucha (si está encendido).
    pub fn port(&self) -> Option<u16> {
        self.is_running()
            .then(|| self.port.load(Ordering::SeqCst))
            .filter(|p| *p != 0)
    }

    /// Último error al enlazar.
    pub fn error(&self) -> Option<String> {
        self.error.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn set_error(&self, e: Option<String>) {
        *self.error.lock().unwrap_or_else(|e| e.into_inner()) = e;
    }

    /// Enciende el servidor en `port` (o en uno de los 10 siguientes). Si ya
    /// está encendido en otro puerto configurado, lo reinicia. Devuelve el
    /// puerto real o el motivo del fallo (en español).
    pub async fn start(&self, state: &AppState, port: u16) -> Result<u16, String> {
        let mut guard = self.server.lock().await;
        if let Some(r) = guard.as_ref()
            && !r.handle.is_finished()
            && r.requested == port
        {
            return Ok(r.port);
        }
        if let Some(r) = guard.take() {
            self.shutdown(state, r).await;
        }
        let listener = match bind_with_fallback(Ipv4Addr::UNSPECIFIED, port).await {
            Ok(l) => l,
            Err(err) => {
                let msg = format!(
                    "No se pudo abrir el puerto {port} (ni los {EXTRA_PORTS} siguientes) en la red local: {err}"
                );
                tracing::error!("{msg}");
                self.set_error(Some(msg.clone()));
                return Err(msg);
            }
        };
        let real = listener.local_addr().map(|a| a.port()).unwrap_or(port);
        let (tx, rx) = oneshot::channel::<()>();
        let app = build_router_for(state.clone(), RequestOrigin::Lan);
        let handle = tokio::spawn(async move {
            let serve = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = rx.await;
            });
            if let Err(err) = serve.await {
                tracing::error!("el servidor de la red local se detuvo: {err}");
            }
        });
        tracing::info!("servidor de la red local escuchando en 0.0.0.0:{real}");
        *guard = Some(Running {
            requested: port,
            port: real,
            shutdown: tx,
            handle,
        });
        self.port.store(real, Ordering::SeqCst);
        self.running.store(true, Ordering::SeqCst);
        self.set_error(None);
        Ok(real)
    }

    /// Apaga el servidor: deja de aceptar conexiones, cierra los WebSocket de la
    /// red y borra las sesiones con origen LAN.
    pub async fn stop(&self, state: &AppState) {
        let mut guard = self.server.lock().await;
        if let Some(r) = guard.take() {
            self.shutdown(state, r).await;
        }
    }

    async fn shutdown(&self, state: &AppState, r: Running) {
        self.running.store(false, Ordering::SeqCst);
        self.port.store(0, Ordering::SeqCst);
        let _ = r.shutdown.send(());
        state.hub.close_origin(RequestOrigin::Lan);
        let mut handle = r.handle;
        if tokio::time::timeout(Duration::from_secs(3), &mut handle)
            .await
            .is_err()
        {
            tracing::warn!("el servidor de la red local tardó en cerrar; se fuerza");
            handle.abort();
            let _ = handle.await;
        }
        let pool = state.db.pool().await;
        if let Err(err) = sqlx::query("DELETE FROM sesiones WHERE origen = 'LAN'")
            .execute(&pool)
            .await
        {
            tracing::warn!("no se pudieron borrar las sesiones de la red: {err}");
        }
        tracing::info!("servidor de la red local apagado");
    }
}
