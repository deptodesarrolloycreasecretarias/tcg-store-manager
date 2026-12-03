//! Frontend compilado para los clientes de la red: `/` → `index.html`, archivo
//! inexistente → `index.html` (la app usa rutas con `#`), `index.html` sin
//! caché y `assets/*` con caché larga.

use axum::{
    extract::{Request, State},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{Html, IntoResponse, Response},
};

use crate::{
    error::ApiError,
    net::{StaticAsset, safe_relative},
    state::AppState,
};

const NOT_AVAILABLE: &str = "<!doctype html><html lang=\"es\"><head><meta charset=\"utf-8\">\
<title>TCG Store Manager</title></head><body style=\"font-family:sans-serif;background:#0B0D12;\
color:#F5F7FA;padding:2rem\"><h1>Frontend no disponible</h1>\
<p>El servidor está encendido, pero no encontró los archivos de la app.</p></body></html>";

fn is_api(path: &str) -> bool {
    path == "/api" || path.starts_with("/api/")
}

async fn lookup(state: &AppState, path: String) -> Option<StaticAsset> {
    let provider = state.static_assets.clone()?;
    tokio::task::spawn_blocking(move || provider(&path))
        .await
        .ok()
        .flatten()
}

fn respond(asset: StaticAsset, cache: &'static str, head: bool) -> Response {
    let mime = HeaderValue::from_str(&asset.mime)
        .unwrap_or(HeaderValue::from_static("application/octet-stream"));
    let headers = [
        (header::CONTENT_TYPE, mime),
        (header::CACHE_CONTROL, HeaderValue::from_static(cache)),
    ];
    if head {
        (headers, ()).into_response()
    } else {
        (headers, asset.bytes).into_response()
    }
}

/// Fallback del router de la red: JSON 404 para `/api/*` y el frontend para
/// todo lo demás.
pub async fn fallback(State(state): State<AppState>, method: Method, req: Request) -> Response {
    let path = req.uri().path().to_string();
    if is_api(&path) {
        return ApiError::not_found("Ruta no encontrada").into_response();
    }
    if !matches!(method, Method::GET | Method::HEAD) {
        return ApiError::not_found("Ruta no encontrada").into_response();
    }
    let head = method == Method::HEAD;
    if state.static_assets.is_none() {
        return (StatusCode::NOT_FOUND, Html(NOT_AVAILABLE)).into_response();
    }
    let rel = path.trim_start_matches('/');
    if let Some(rel) = safe_relative(rel)
        && let Some(rel) = rel.to_str().map(|s| s.replace('\\', "/"))
        && rel != "index.html"
        && let Some(asset) = lookup(&state, rel.clone()).await
    {
        let cache = if rel.starts_with("assets/") {
            "public, max-age=31536000, immutable"
        } else {
            "no-cache"
        };
        return respond(asset, cache, head);
    }
    match lookup(&state, "index.html".into()).await {
        Some(asset) => respond(asset, "no-cache", head),
        None => (StatusCode::NOT_FOUND, Html(NOT_AVAILABLE)).into_response(),
    }
}

/// Encabezados de seguridad del servidor de la red.
pub async fn security_headers(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    res
}
