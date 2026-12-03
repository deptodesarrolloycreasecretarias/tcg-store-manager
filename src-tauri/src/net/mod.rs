//! Fase 6: modo red (docs/API_FASE6.md).
//!
//! - [`RequestOrigin`]: por qué listener llegó la petición (local o red).
//! - [`ClientInfo`]: origen e IP del cliente (extractor).
//! - [`StaticAsset`]: proveedor de los archivos del frontend compilado.
//! - `hub`: eventos en tiempo real (broadcast) y registro de WebSocket.
//! - `lan`: servidor en la red local (encender/apagar en caliente).
//! - `limiter`: límite de peticiones por IP.

pub mod hub;
pub mod lan;
pub mod limiter;
pub mod static_files;

use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::{Component, Path, PathBuf},
    sync::Arc,
};

use axum::{
    extract::{ConnectInfo, FromRequestParts},
    http::{Extensions, request::Parts},
};
use serde::Serialize;

/// Listener por el que llegó la petición. Cada router agrega esta extensión;
/// sin ella (pruebas con `oneshot`) se asume `Local`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RequestOrigin {
    Local,
    Lan,
}

impl RequestOrigin {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Local => "LOCAL",
            Self::Lan => "LAN",
        }
    }

    pub fn of(ext: &Extensions) -> Self {
        ext.get::<RequestOrigin>().copied().unwrap_or(Self::Local)
    }
}

/// IP del cliente (si el servidor se levantó con `ConnectInfo`).
pub fn client_ip(ext: &Extensions) -> Option<IpAddr> {
    ext.get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip())
}

/// Origen e IP de quien hace la petición.
#[derive(Debug, Clone)]
pub struct ClientInfo {
    pub origin: RequestOrigin,
    pub ip: Option<IpAddr>,
}

impl ClientInfo {
    pub fn from_parts(parts: &Parts) -> Self {
        Self {
            origin: RequestOrigin::of(&parts.extensions),
            ip: client_ip(&parts.extensions),
        }
    }

    pub fn ip_string(&self) -> Option<String> {
        self.ip.map(|ip| ip.to_string())
    }
}

impl<S: Send + Sync> FromRequestParts<S> for ClientInfo {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        Ok(Self::from_parts(parts))
    }
}

// ---------------------------------------------------------------------------
// Archivos del frontend
// ---------------------------------------------------------------------------

/// Un archivo del frontend compilado.
#[derive(Debug, Clone)]
pub struct StaticAsset {
    pub bytes: Vec<u8>,
    pub mime: String,
}

/// Proveedor de archivos: recibe la ruta relativa (`index.html`,
/// `assets/app.js`) y devuelve el archivo si existe.
pub type StaticAssets = Arc<dyn Fn(&str) -> Option<StaticAsset> + Send + Sync>;

/// Tipo MIME por extensión (lo básico de un build de Vite).
pub fn mime_for(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "txt" => "text/plain; charset=utf-8",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// ¿La ruta relativa es segura (sin `..`, sin raíz ni prefijos)?
pub fn safe_relative(path: &str) -> Option<PathBuf> {
    let p = Path::new(path);
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            _ => return None,
        }
    }
    (!out.as_os_str().is_empty()).then_some(out)
}

/// Proveedor que lee los archivos de una carpeta (p. ej. `dist/`).
pub fn dir_assets(dir: PathBuf) -> StaticAssets {
    Arc::new(move |path: &str| {
        let rel = safe_relative(path)?;
        let full = dir.join(rel);
        if !full.is_file() {
            return None;
        }
        let bytes = std::fs::read(&full).ok()?;
        Some(StaticAsset {
            bytes,
            mime: mime_for(path).to_string(),
        })
    })
}

// ---------------------------------------------------------------------------
// Direcciones de la red local
// ---------------------------------------------------------------------------

/// Orden de las IPv4 privadas: 192.168 → 10. → 172.16-31.
fn private_rank(ip: Ipv4Addr) -> Option<u8> {
    let o = ip.octets();
    match o {
        [192, 168, ..] => Some(0),
        [10, ..] => Some(1),
        [172, b, ..] if (16..=31).contains(&b) => Some(2),
        _ => None,
    }
}

/// IPv4 privadas de las interfaces (sin loopback), en el orden del contrato.
pub fn private_ipv4s() -> Vec<Ipv4Addr> {
    let mut ips: Vec<Ipv4Addr> = if_addrs::get_if_addrs()
        .map(|list| {
            list.into_iter()
                .filter(|i| !i.is_loopback())
                .filter_map(|i| match i.ip() {
                    IpAddr::V4(v4) => Some(v4),
                    IpAddr::V6(_) => None,
                })
                .filter(|ip| private_rank(*ip).is_some())
                .collect()
        })
        .unwrap_or_default();
    ips.sort_by_key(|ip| (private_rank(*ip), *ip));
    ips.dedup();
    ips
}

/// `http://ip:puerto/` por cada IPv4 privada.
pub fn lan_addresses(port: u16) -> Vec<String> {
    private_ipv4s()
        .into_iter()
        .map(|ip| format!("http://{ip}:{port}/"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rutas_seguras() {
        assert!(safe_relative("index.html").is_some());
        assert!(safe_relative("assets/app.js").is_some());
        assert!(safe_relative("../secreto").is_none());
        assert!(safe_relative("assets/../../x").is_none());
        assert!(safe_relative("/etc/passwd").is_none());
        assert!(safe_relative("").is_none());
    }

    #[test]
    fn orden_de_ips_privadas() {
        assert_eq!(private_rank(Ipv4Addr::new(192, 168, 1, 20)), Some(0));
        assert_eq!(private_rank(Ipv4Addr::new(10, 0, 0, 2)), Some(1));
        assert_eq!(private_rank(Ipv4Addr::new(172, 20, 0, 1)), Some(2));
        assert_eq!(private_rank(Ipv4Addr::new(172, 40, 0, 1)), None);
        assert_eq!(private_rank(Ipv4Addr::new(8, 8, 8, 8)), None);
    }

    #[test]
    fn tipos_mime() {
        assert_eq!(mime_for("index.html"), "text/html; charset=utf-8");
        assert_eq!(mime_for("assets/a.JS"), "text/javascript; charset=utf-8");
        assert_eq!(mime_for("x.woff2"), "font/woff2");
    }
}
