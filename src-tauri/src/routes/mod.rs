mod activity;
mod auth;
mod backups;
pub mod cash;
pub mod customers;
pub mod events;
mod games;
pub mod inventory;
pub mod network;
pub mod operations;
pub mod products;
pub mod public;
pub mod ranking;
pub mod reports;
pub mod sales;
mod settings;
mod setup;
pub mod stats;
mod system;
pub mod tournaments;
mod users;

use axum::{
    Extension, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderName, HeaderValue, Method, header},
    middleware::{self, Next},
    response::Response,
    routing::{delete, get, patch, post, put},
};
use tower_http::{cors::CorsLayer, trace::TraceLayer};

use crate::{
    error::ApiError,
    net::{RequestOrigin, hub::topics_for, static_files},
    state::AppState,
};

/// Orígenes permitidos por CORS (ver docs/ARQUITECTURA.md).
pub const ALLOWED_ORIGINS: [&str; 4] = [
    "http://localhost:1420",
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
];

/// Construye el router completo de la API para el servidor local. No depende
/// de Tauri.
pub fn build_router(state: AppState) -> Router {
    build_router_for(state, RequestOrigin::Local)
}

/// Fase 6: tras cada mutación exitosa publica los temas que invalida.
async fn emit_events(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let res = next.run(req).await;
    if res.status().is_success() {
        state.hub.publish(topics_for(&method, &path));
    }
    res
}

/// Router de un listener: `Local` (127.0.0.1, con CORS) o `Lan` (0.0.0.0,
/// mismo origen, sirve también el frontend compilado).
pub fn build_router_for(state: AppState, origin: RequestOrigin) -> Router {
    let api = api_routes().layer(middleware::from_fn_with_state(state.clone(), emit_events));
    match origin {
        RequestOrigin::Local => api
            .fallback(|| async { ApiError::not_found("Ruta no encontrada") })
            .layer(TraceLayer::new_for_http())
            .layer(cors_layer())
            .layer(Extension(origin))
            .with_state(state),
        RequestOrigin::Lan => api
            .fallback(static_files::fallback)
            .layer(TraceLayer::new_for_http())
            .layer(middleware::from_fn(static_files::security_headers))
            .layer(Extension(origin))
            .with_state(state),
    }
}

fn cors_layer() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(
            ALLOWED_ORIGINS
                .iter()
                .map(|o| HeaderValue::from_static(o))
                .collect::<Vec<_>>(),
        )
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, header::ACCEPT])
        // El frontend necesita leer el nombre del archivo del CSV y los avisos
        // de las correcciones de resultados.
        .expose_headers([
            header::CONTENT_DISPOSITION,
            HeaderName::from_static(crate::tournaments::WARNING_HEADER),
        ])
}

/// Todas las rutas de la API (ambos listeners).
fn api_routes() -> Router<AppState> {
    Router::new()
        // Sistema y configuración inicial
        .route("/api/health", get(system::health))
        .route("/api/setup/status", get(setup::status))
        .route("/api/setup", post(setup::setup))
        // Autenticación
        .route("/api/auth/users", get(auth::login_users))
        .route("/api/auth/login", post(auth::login))
        .route("/api/auth/logout", post(auth::logout))
        .route("/api/auth/me", get(auth::me))
        // Usuarios
        .route("/api/users", get(users::list).post(users::create))
        .route("/api/users/{id}", patch(users::update))
        // Configuración
        .route("/api/settings/public", get(settings::public))
        .route(
            "/api/settings/logo",
            get(settings::get_logo)
                .put(settings::put_logo)
                .delete(settings::delete_logo)
                .layer(DefaultBodyLimit::max(settings::MAX_LOGO_BYTES)),
        )
        .route("/api/settings", get(settings::get).put(settings::update))
        // Respaldos
        .route("/api/backups", get(backups::list).post(backups::create))
        .route("/api/backups/{file_name}/restore", post(backups::restore))
        .route("/api/backups/{file_name}", delete(backups::remove))
        // Juegos y actividad
        .route("/api/games", get(games::list))
        .route("/api/activity", get(activity::list))
        // Clientes
        .route(
            "/api/customers",
            get(customers::list).post(customers::create),
        )
        .route(
            "/api/customers/{id}",
            get(customers::get).patch(customers::update),
        )
        .route(
            "/api/customers/{id}/photo",
            get(customers::get_photo)
                .put(customers::put_photo)
                .delete(customers::delete_photo)
                .layer(DefaultBodyLimit::max(customers::MAX_PHOTO_BYTES)),
        )
        .route("/api/customers/{id}/operations", get(customers::operations))
        // Operaciones de crédito
        .route(
            "/api/operations",
            get(operations::list).post(operations::create),
        )
        .route("/api/operations/{id}", get(operations::get))
        .route("/api/operations/{id}/reverse", post(operations::reverse))
        // Catálogo
        .route("/api/products", get(products::list).post(products::create))
        .route("/api/products/categories", get(products::categories))
        .route("/api/products/{id}", patch(products::update))
        .route("/api/products/by-code/{code}", get(products::by_code))
        // Reportes y resumen
        .route("/api/reports/credits", get(reports::credits))
        .route("/api/reports/top-products", get(reports::top_products))
        .route("/api/reports/top-balances", get(reports::top_balances))
        .route("/api/reports/operations.csv", get(reports::operations_csv))
        .route("/api/dashboard", get(reports::dashboard))
        // Torneos
        .route(
            "/api/tournaments",
            get(tournaments::list).post(tournaments::create),
        )
        .route("/api/tournaments/defaults", get(tournaments::defaults))
        .route("/api/tournaments/series", post(tournaments::create_series))
        .route(
            "/api/tournaments/{id}",
            get(tournaments::get).patch(tournaments::update),
        )
        .route("/api/tournaments/{id}/start", post(tournaments::start))
        .route("/api/tournaments/{id}/finish", post(tournaments::finish))
        .route("/api/tournaments/{id}/reopen", post(tournaments::reopen))
        .route("/api/tournaments/{id}/cancel", post(tournaments::cancel))
        .route(
            "/api/tournaments/{id}/registrations",
            post(tournaments::register),
        )
        .route(
            "/api/tournaments/{id}/registrations/{reg_id}",
            patch(tournaments::update_registration).delete(tournaments::unregister),
        )
        .route(
            "/api/tournaments/{id}/registrations/{reg_id}/drop",
            post(tournaments::drop_player),
        )
        .route(
            "/api/tournaments/{id}/registrations/{reg_id}/undrop",
            post(tournaments::undrop_player),
        )
        .route(
            "/api/tournaments/{id}/matches/{match_id}",
            put(tournaments::report_match),
        )
        .route(
            "/api/tournaments/{id}/rounds/next",
            post(tournaments::next_round),
        )
        .route(
            "/api/tournaments/{id}/rounds/last",
            delete(tournaments::undo_round),
        )
        .route(
            "/api/tournaments/{id}/rounds/{round_id}/timer",
            patch(tournaments::timer),
        )
        .route(
            "/api/tournaments/{id}/standings",
            get(tournaments::standings),
        )
        .route(
            "/api/tournaments/{id}/bracket/matches/{bracket_match_id}",
            put(tournaments::report_bracket),
        )
        .route(
            "/api/tournaments/{id}/top-cut/preview",
            get(tournaments::top_cut_preview),
        )
        .route(
            "/api/tournaments/{id}/top-cut",
            post(tournaments::start_top_cut),
        )
        .route(
            "/api/tournaments/{id}/penalties",
            get(tournaments::penalties).post(tournaments::add_penalty),
        )
        .route(
            "/api/tournament-templates",
            get(tournaments::templates).post(tournaments::create_template),
        )
        .route(
            "/api/tournament-templates/{id}",
            patch(tournaments::update_template).delete(tournaments::delete_template),
        )
        .route(
            "/api/customers/{id}/tournaments",
            get(tournaments::customer_history),
        )
        // Ranking mensual (fase 5)
        .route("/api/ranking", get(ranking::get))
        .route("/api/ranking/months", get(ranking::months))
        .route("/api/ranking/adjustments", post(ranking::create_adjustment))
        .route(
            "/api/ranking/adjustments/{id}",
            delete(ranking::delete_adjustment),
        )
        .route("/api/ranking/recalculate", post(ranking::recalculate))
        .route(
            "/api/customers/{id}/ranking",
            get(ranking::customer_ranking),
        )
        .route(
            "/api/points-tables",
            get(ranking::list_tables).post(ranking::create_table),
        )
        .route(
            "/api/points-tables/applicable",
            get(ranking::applicable_table),
        )
        .route(
            "/api/points-tables/{id}",
            patch(ranking::update_table).delete(ranking::delete_table),
        )
        // Fase 6: red local, tiempo real, API pública y reportes
        .route("/api/network", get(network::get).put(network::update))
        .route("/api/network/sessions", get(network::sessions))
        .route("/api/network/sessions/{id}", delete(network::close_session))
        .route("/api/events", get(events::events))
        .route("/api/public/info", get(public::info))
        .route("/api/public/tournaments", get(public::tournaments))
        .route("/api/public/tournaments/{id}", get(public::tournament))
        .route(
            "/api/public/tournaments/{id}/registrations/{reg_id}/photo",
            get(public::registration_photo),
        )
        .route("/api/public/tournaments/{id}/reports", post(public::report))
        .route("/api/public/ranking", get(public::ranking))
        .route(
            "/api/public/ranking/photos/{customer_id}",
            get(public::ranking_photo),
        )
        // Fase 7: estadísticas, arquetipos y calendario público
        .route("/api/stats/metagame", get(stats::metagame))
        .route("/api/stats/attendance", get(stats::attendance))
        .route("/api/games/{id}/archetypes", get(stats::archetypes))
        .route("/api/public/calendar", get(public::calendar))
        .route(
            "/api/tournaments/{id}/phases/{phase_id}/timer",
            patch(tournaments::phase_timer),
        )
        .route(
            "/api/tournaments/{id}/reports/{report_id}/accept",
            post(tournaments::accept_report),
        )
        .route(
            "/api/tournaments/{id}/reports/{report_id}/reject",
            post(tournaments::reject_report),
        )
        // Fase 8: punto de venta, inventario y caja
        .route("/api/inventory/entries", post(inventory::entries))
        .route("/api/inventory/adjustments", post(inventory::adjustments))
        .route("/api/inventory/movements", get(inventory::movements))
        .route("/api/inventory/summary", get(inventory::summary))
        .route("/api/sales", get(sales::list).post(sales::create))
        .route("/api/sales/{id}", get(sales::get))
        .route("/api/sales/{id}/cancel", post(sales::cancel))
        .route("/api/cash/current", get(cash::current))
        .route("/api/cash/open", post(cash::open))
        .route("/api/cash/movements", post(cash::add_movement))
        .route("/api/cash/close", post(cash::close))
        .route("/api/cash/shifts", get(cash::shifts))
        .route("/api/cash/shifts/{id}", get(cash::shift))
        .route("/api/reports/sales", get(reports::sales))
        .route("/api/reports/sales.csv", get(reports::sales_csv))
}
