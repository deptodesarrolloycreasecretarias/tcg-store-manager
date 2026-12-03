//! Pruebas de integración de la fase 6: modo red (rol PANTALLA, ADMIN desde la
//! red, servidor LAN, API pública, WebSocket, temas emitidos, reportes de los
//! jugadores y temporizador de las fases de eliminación).

use std::{
    net::{Ipv4Addr, SocketAddr},
    time::Duration,
};

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::ConnectInfo,
    http::{Method, Request, StatusCode, header},
};
use futures_util::StreamExt;
use serde_json::{Value, json};
use tcg_store_manager_lib::{
    AppState, RequestOrigin, build_router, build_router_for, net::dir_assets,
};
use tempfile::TempDir;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};
use tokio_tungstenite::tungstenite::Message;
use tower::ServiceExt;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

struct TestApp {
    _dir: TempDir,
    _static: TempDir,
    state: AppState,
    local: Router,
    lan: Router,
}

const DIGIMON: i64 = 1;

impl TestApp {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let static_dir = tempfile::tempdir().unwrap();
        std::fs::write(
            static_dir.path().join("index.html"),
            "<!doctype html><title>GG</title>",
        )
        .unwrap();
        std::fs::create_dir_all(static_dir.path().join("assets")).unwrap();
        std::fs::write(static_dir.path().join("assets/app.js"), "console.log(1)").unwrap();
        let state = AppState::open(dir.path())
            .await
            .unwrap()
            .with_static_assets(Some(dir_assets(static_dir.path().to_path_buf())));
        Self {
            _dir: dir,
            _static: static_dir,
            local: build_router(state.clone()),
            lan: build_router_for(state.clone(), RequestOrigin::Lan),
            state,
        }
    }

    async fn send(
        &self,
        router: &Router,
        method: Method,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
        ip: Option<[u8; 4]>,
    ) -> (StatusCode, Value) {
        let mut req = Request::builder().method(method).uri(uri);
        if let Some(t) = token {
            req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
        }
        let bytes = match body {
            Some(b) => {
                req = req.header(header::CONTENT_TYPE, "application/json");
                b.to_string().into_bytes()
            }
            None => Vec::new(),
        };
        let mut req = req.body(Body::from(bytes)).unwrap();
        if let Some(ip) = ip {
            req.extensions_mut()
                .insert(ConnectInfo(SocketAddr::from((ip, 40000))));
        }
        let res = router.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
        let value = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes)
                .unwrap_or(Value::String(String::from_utf8_lossy(&bytes).into()))
        };
        (status, value)
    }

    async fn call(
        &self,
        method: Method,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        self.send(&self.local, method, uri, token, body, None).await
    }

    async fn lan_call(
        &self,
        method: Method,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        self.send(&self.lan, method, uri, token, body, Some([192, 168, 1, 50]))
            .await
    }

    async fn get(&self, uri: &str, token: &str) -> (StatusCode, Value) {
        self.call(Method::GET, uri, Some(token), None).await
    }
    async fn post(&self, uri: &str, token: &str, body: Value) -> (StatusCode, Value) {
        self.call(Method::POST, uri, Some(token), Some(body)).await
    }
    async fn put(&self, uri: &str, token: &str, body: Value) -> (StatusCode, Value) {
        self.call(Method::PUT, uri, Some(token), Some(body)).await
    }
    async fn patch(&self, uri: &str, token: &str, body: Value) -> (StatusCode, Value) {
        self.call(Method::PATCH, uri, Some(token), Some(body)).await
    }
    async fn public_get(&self, uri: &str) -> (StatusCode, Value) {
        self.call(Method::GET, uri, None, None).await
    }
    async fn report(&self, t: i64, body: Value) -> (StatusCode, Value) {
        self.call(
            Method::POST,
            &format!("/api/public/tournaments/{t}/reports"),
            None,
            Some(body),
        )
        .await
    }

    async fn scalar(&self, sql: &str, arg: i64) -> i64 {
        let pool = self.state.db.pool().await;
        sqlx::query_scalar(sql)
            .bind(arg)
            .fetch_one(&pool)
            .await
            .unwrap()
    }

    /// Setup inicial: (token admin, token staff).
    async fn setup(&self) -> (String, String) {
        let (s, body) = self
            .call(
                Method::POST,
                "/api/setup",
                None,
                Some(json!({ "storeName": "Tienda Demo", "adminName": "Admin", "pin": "1234" })),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{body}");
        let admin = body["token"].as_str().unwrap().to_string();
        let staff_id = self.user(&admin, "Caja", "STAFF").await;
        let staff = self.login(staff_id, "5678").await;
        (admin, staff)
    }

    async fn user(&self, admin: &str, name: &str, role: &str) -> i64 {
        let (s, user) = self
            .post(
                "/api/users",
                admin,
                json!({ "name": name, "role": role, "pin": "5678" }),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{user}");
        user["id"].as_i64().unwrap()
    }

    async fn login(&self, user_id: i64, pin: &str) -> String {
        let (s, body) = self
            .call(
                Method::POST,
                "/api/auth/login",
                None,
                Some(json!({ "userId": user_id, "pin": pin })),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{body}");
        body["token"].as_str().unwrap().to_string()
    }

    async fn customer(&self, token: &str, name: &str) -> i64 {
        let (s, c) = self
            .post(
                "/api/customers",
                token,
                json!({
                    "name": name, "phone": "0001234567", "email": "secreto@correo.mx",
                    "notes": "nota privada"
                }),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{c}");
        c["id"].as_i64().unwrap()
    }

    async fn tournament(&self, token: &str, config: Value) -> i64 {
        let (s, d) = self
            .post(
                "/api/tournaments",
                token,
                json!({
                    "name": "Semanal", "gameId": DIGIMON,
                    "scheduledAt": "2030-01-01T18:00:00Z", "config": config
                }),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{d}");
        d["tournament"]["id"].as_i64().unwrap()
    }

    /// Torneo iniciado con `n` jugadores (con mazo, para comprobar que la API
    /// pública no lo expone).
    async fn running(&self, token: &str, n: usize, config: Value) -> i64 {
        let t = self.tournament(token, config).await;
        for i in 0..n {
            let c = self.customer(token, &format!("Jugador {t}-{i:02}")).await;
            let (s, r) = self
                .post(
                    &format!("/api/tournaments/{t}/registrations"),
                    token,
                    json!({ "customerId": c, "chargeFee": false, "deck": "Mazo secreto" }),
                )
                .await;
            assert_eq!(s, StatusCode::CREATED, "{r}");
        }
        let (s, d) = self
            .post(&format!("/api/tournaments/{t}/start"), token, json!({}))
            .await;
        assert_eq!(s, StatusCode::OK, "{d}");
        t
    }

    async fn detail(&self, token: &str, t: i64) -> Value {
        let (s, d) = self.get(&format!("/api/tournaments/{t}"), token).await;
        assert_eq!(s, StatusCode::OK, "{d}");
        d
    }

    async fn network(&self, admin: &str, body: Value) -> (StatusCode, Value) {
        self.put("/api/network", admin, body).await
    }

    /// Sirve el router local en un puerto efímero (para WebSocket).
    async fn serve_local(&self) -> u16 {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let app = build_router(self.state.clone());
        tokio::spawn(async move {
            axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await
            .unwrap();
        });
        port
    }
}

fn code(body: &Value) -> &str {
    body["error"]["code"].as_str().unwrap_or("")
}

fn message(body: &Value) -> &str {
    body["error"]["message"].as_str().unwrap_or("")
}

fn pending_matches(d: &Value) -> Vec<Value> {
    d["phases"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| !p["rounds"].is_null())
        .flat_map(|p| p["rounds"].as_array().unwrap().clone())
        .flat_map(|r| r["matches"].as_array().unwrap().clone())
        .filter(|m| m["result"] == "PENDING" && !m["p2"].is_null())
        .collect()
}

fn find_match(d: &Value, id: i64) -> Value {
    d["phases"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| !p["rounds"].is_null())
        .flat_map(|p| p["rounds"].as_array().unwrap().clone())
        .flat_map(|r| r["matches"].as_array().unwrap().clone())
        .find(|m| m["id"] == id)
        .unwrap()
}

/// Puerto libre en 0.0.0.0 (se suelta enseguida).
async fn free_port() -> u16 {
    let l = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).await.unwrap();
    l.local_addr().unwrap().port()
}

/// Petición HTTP/1.1 cruda (para probar el listener real de la red).
async fn raw_http(
    port: u16,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> (u16, String, String) {
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
        .await
        .unwrap();
    let body = body.unwrap_or("");
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).await.unwrap();
    let text = String::from_utf8_lossy(&buf).to_string();
    let (head, rest) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status: u16 = head
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    (status, head.to_ascii_lowercase(), rest.to_string())
}

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>;

async fn ws_connect(port: u16, token: Option<&str>) -> Ws {
    let url = match token {
        Some(t) => format!("ws://127.0.0.1:{port}/api/events?token={t}"),
        None => format!("ws://127.0.0.1:{port}/api/events"),
    };
    let (ws, _) = tokio_tungstenite::connect_async(url).await.unwrap();
    ws
}

/// Siguiente mensaje JSON (ignora ping/pong). `None` si no llega a tiempo o se
/// cerró.
async fn ws_next(ws: &mut Ws, wait: Duration) -> Option<Value> {
    let deadline = tokio::time::Instant::now() + wait;
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        match tokio::time::timeout(left, ws.next()).await {
            Ok(Some(Ok(Message::Text(t)))) => return serde_json::from_str(&t).ok(),
            Ok(Some(Ok(Message::Ping(_) | Message::Pong(_)))) => continue,
            _ => return None,
        }
    }
}

/// Espera un `invalidate` que contenga `topic`.
async fn ws_wait_topic(ws: &mut Ws, topic: &str) -> Value {
    loop {
        let msg = ws_next(ws, Duration::from_secs(5))
            .await
            .unwrap_or_else(|| panic!("no llegó el tema {topic}"));
        if msg["type"] == "invalidate"
            && msg["topics"].as_array().unwrap().iter().any(|t| t == topic)
        {
            return msg;
        }
    }
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

#[tokio::test]
async fn pantalla_solo_lectura() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let t = app.tournament(&staff, json!({})).await;
    let tv_id = app.user(&admin, "TV", "PANTALLA").await;
    let tv = app.login(tv_id, "5678").await;

    for uri in [
        "/api/auth/me".to_string(),
        "/api/games".into(),
        "/api/tournaments".into(),
        "/api/ranking".into(),
        "/api/ranking/months".into(),
    ] {
        let (s, b) = app.get(&uri, &tv).await;
        assert_eq!(s, StatusCode::OK, "{uri}: {b}");
    }
    // El detalle del torneo trae datos privados: las pantallas usan la API pública.
    let (s, _) = app.get(&format!("/api/tournaments/{t}"), &tv).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    for uri in [
        "/api/customers",
        "/api/operations",
        "/api/dashboard",
        "/api/settings",
        "/api/network",
        "/api/tournament-templates",
    ] {
        let (s, b) = app.get(uri, &tv).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{uri}: {b}");
        assert_eq!(
            message(&b),
            "El usuario Pantalla solo puede ver las pantallas"
        );
    }
    let (s, _) = app
        .post("/api/customers", &tv, json!({ "name": "Intruso" }))
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = app
        .patch(
            &format!("/api/tournaments/{t}"),
            &tv,
            json!({ "name": "X" }),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = app
        .call(Method::POST, "/api/auth/logout", Some(&tv), None)
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
}

// ---------------------------------------------------------------------------
// Servidor de la red: encender, apagar, ADMIN desde la red, sesiones
// ---------------------------------------------------------------------------

#[tokio::test]
async fn red_local_admin_y_sesiones() {
    let app = TestApp::new().await;
    let (admin, _staff) = app.setup().await;

    // Estado inicial.
    let (s, st) = app.get("/api/network", &admin).await;
    assert_eq!(s, StatusCode::OK, "{st}");
    assert_eq!(st["enabled"], false);
    assert_eq!(st["running"], false);
    assert_eq!(st["port"], Value::Null);
    assert_eq!(st["configuredPort"], 7780);
    assert_eq!(st["allowAdmin"], false);
    assert_eq!(st["callerOrigin"], "LOCAL");
    assert!(st["addresses"].is_array());

    // Validaciones del puerto.
    let (s, b) = app.network(&admin, json!({ "port": 80 })).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    let (s, b) = app.network(&admin, json!({ "port": 7777 })).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    // PUT /api/settings no cambia los ajustes de red.
    let (s, b) = app
        .put("/api/settings", &admin, json!({ "lanEnabled": true }))
        .await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(b["lanEnabled"], false);

    // Encender en un puerto libre.
    let port = free_port().await;
    let (s, st) = app
        .network(&admin, json!({ "enabled": true, "port": port }))
        .await;
    assert_eq!(s, StatusCode::OK, "{st}");
    assert_eq!(st["enabled"], true);
    assert_eq!(st["running"], true);
    assert_eq!(st["port"], port);
    assert_eq!(st["configuredPort"], port);
    let (_, settings) = app.get("/api/settings", &admin).await;
    assert_eq!(settings["lanEnabled"], true);
    assert_eq!(settings["lanPort"], port);

    // El listener real responde: API, frontend y encabezados de seguridad.
    let (status, head, body) = raw_http(port, "GET", "/api/health", None).await;
    assert_eq!(status, 200, "{head}");
    assert!(body.contains("\"ok\""));
    assert!(head.contains("x-content-type-options: nosniff"));
    assert!(head.contains("x-frame-options: deny"));
    assert!(!head.contains("access-control-allow-origin"));
    let (status, head, body) = raw_http(port, "GET", "/", None).await;
    assert_eq!(status, 200);
    assert!(body.contains("<title>GG</title>"));
    assert!(head.contains("cache-control: no-cache"));
    let (status, head, body) = raw_http(port, "GET", "/assets/app.js", None).await;
    assert_eq!(status, 200);
    assert!(body.contains("console.log"));
    assert!(head.contains("max-age=31536000"));
    assert!(head.contains("text/javascript"));
    let (status, _, body) = raw_http(port, "GET", "/jugador/123", None).await;
    assert_eq!(status, 200);
    assert!(body.contains("<title>GG</title>"));
    let (status, _, body) = raw_http(port, "GET", "/api/no-existe", None).await;
    assert_eq!(status, 404);
    assert!(body.contains("NOT_FOUND"));

    // Desde la red no aparecen los ADMIN y no pueden entrar.
    let (s, users) = app
        .lan_call(Method::GET, "/api/auth/users", None, None)
        .await;
    assert_eq!(s, StatusCode::OK);
    let users = users.as_array().unwrap().clone();
    assert!(users.iter().all(|u| u["role"] != "ADMIN"), "{users:?}");
    assert!(users.iter().any(|u| u["name"] == "Caja"));
    let (s, b) = app
        .lan_call(
            Method::POST,
            "/api/auth/login",
            None,
            Some(json!({ "userId": 1, "pin": "1234" })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{b}");
    assert_eq!(
        message(&b),
        "Los administradores solo pueden entrar desde la PC principal"
    );
    // Un token de ADMIN usado por la red también queda bloqueado.
    let (s, _) = app
        .lan_call(Method::GET, "/api/auth/me", Some(&admin), None)
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // Login de staff por el listener real: guarda origen LAN e IP.
    let staff_id = users.iter().find(|u| u["name"] == "Caja").unwrap()["id"].clone();
    let (status, _, body) = raw_http(
        port,
        "POST",
        "/api/auth/login",
        Some(&json!({ "userId": staff_id, "pin": "5678" }).to_string()),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    let lan_staff: Value = serde_json::from_str(&body).unwrap();
    let lan_staff = lan_staff["token"].as_str().unwrap().to_string();
    let (s, me) = app
        .lan_call(Method::GET, "/api/auth/me", Some(&lan_staff), None)
        .await;
    assert_eq!(s, StatusCode::OK, "{me}");

    let (s, sessions) = app.get("/api/network/sessions", &admin).await;
    assert_eq!(s, StatusCode::OK);
    let sessions = sessions.as_array().unwrap().clone();
    let lan_session = sessions
        .iter()
        .find(|x| x["origin"] == "LAN")
        .expect("sesión LAN");
    assert_eq!(lan_session["ip"], "127.0.0.1");
    assert_eq!(lan_session["userName"], "Caja");
    assert_eq!(lan_session["current"], false);
    assert!(!lan_session["lastSeenAt"].is_null());
    let mine = sessions.iter().find(|x| x["current"] == true).unwrap();
    assert_eq!(mine["userName"], "Admin");
    assert_eq!(mine["origin"], "LOCAL");

    // La sesión propia no se cierra desde aquí.
    let (s, b) = app
        .call(
            Method::DELETE,
            &format!("/api/network/sessions/{}", mine["id"]),
            Some(&admin),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{b}");

    // Permitir administradores desde la red.
    let (s, st) = app.network(&admin, json!({ "allowAdmin": true })).await;
    assert_eq!(s, StatusCode::OK, "{st}");
    assert_eq!(st["allowAdmin"], true);
    assert_eq!(st["running"], true);
    let (_, users) = app
        .lan_call(Method::GET, "/api/auth/users", None, None)
        .await;
    assert!(
        users
            .as_array()
            .unwrap()
            .iter()
            .any(|u| u["role"] == "ADMIN")
    );
    let (s, b) = app
        .lan_call(
            Method::POST,
            "/api/auth/login",
            None,
            Some(json!({ "userId": 1, "pin": "1234" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{b}");
    let lan_admin = b["token"].as_str().unwrap().to_string();
    let (s, st) = app
        .lan_call(Method::GET, "/api/network", Some(&lan_admin), None)
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(st["callerOrigin"], "LAN");
    // Pero la red solo se cambia desde la PC principal.
    let (s, b) = app
        .lan_call(
            Method::PUT,
            "/api/network",
            Some(&lan_admin),
            Some(json!({ "enabled": false })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{b}");
    assert_eq!(message(&b), "Esto solo se cambia desde la PC principal");

    // Cerrar la sesión del staff de la red.
    let (_, sessions) = app.get("/api/network/sessions", &admin).await;
    let staff_session = sessions
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["userName"] == "Caja" && x["origin"] == "LAN")
        .unwrap()
        .clone();
    let (s, _) = app
        .call(
            Method::DELETE,
            &format!("/api/network/sessions/{}", staff_session["id"]),
            Some(&admin),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _) = app
        .lan_call(Method::GET, "/api/auth/me", Some(&lan_staff), None)
        .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    // Apagar: se borran las sesiones LAN y el puerto queda libre.
    let (s, st) = app.network(&admin, json!({ "enabled": false })).await;
    assert_eq!(s, StatusCode::OK, "{st}");
    assert_eq!(st["running"], false);
    assert_eq!(st["enabled"], false);
    assert_eq!(st["port"], Value::Null);
    let lan_sessions = app
        .scalar(
            "SELECT COUNT(*) FROM sesiones WHERE origen = 'LAN' AND ? = 1",
            1,
        )
        .await;
    assert_eq!(lan_sessions, 0);
    let (s, _) = app
        .lan_call(Method::GET, "/api/auth/me", Some(&lan_admin), None)
        .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    TcpListener::bind((Ipv4Addr::UNSPECIFIED, port))
        .await
        .expect("el puerto quedó libre");

    // Actividad.
    let (_, act) = app.get("/api/activity?limit=100", &admin).await;
    let actions: Vec<&str> = act["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["action"].as_str().unwrap())
        .collect();
    for a in ["RED_ENCENDIDA", "RED_APAGADA", "SESION_CERRADA"] {
        assert!(actions.contains(&a), "{a}: {actions:?}");
    }
}

#[tokio::test]
async fn red_local_puerto_ocupado() {
    let app = TestApp::new().await;
    let (admin, _) = app.setup().await;

    // Con el puerto configurado ocupado se usa uno de los siguientes.
    let base = free_port().await;
    let _busy = TcpListener::bind((Ipv4Addr::UNSPECIFIED, base))
        .await
        .unwrap();
    let (s, st) = app
        .network(&admin, json!({ "enabled": true, "port": base }))
        .await;
    assert_eq!(s, StatusCode::OK, "{st}");
    let real = st["port"].as_u64().unwrap() as u16;
    assert!(real > base && real <= base + 10, "{st}");
    assert_eq!(st["configuredPort"], base);

    // Cambiar el puerto con el servidor encendido lo reinicia.
    let other = free_port().await;
    let (s, st) = app.network(&admin, json!({ "port": other })).await;
    assert_eq!(s, StatusCode::OK, "{st}");
    assert_eq!(st["port"], other);
    assert_eq!(st["running"], true);
    let (status, _, _) = raw_http(other, "GET", "/api/health", None).await;
    assert_eq!(status, 200);
    let (s, _) = app.network(&admin, json!({ "enabled": false })).await;
    assert_eq!(s, StatusCode::OK);

    // Con los 11 puertos ocupados → 409 y lanEnabled queda en false.
    // Se buscan fuera del rango de puertos dinámicos (49152+), donde Windows
    // reserva bloques (Hyper-V, WinNAT) y es difícil hallar 11 seguidos.
    let mut held = Vec::new();
    let mut start = 0;
    'outer: for candidate in (20_000u16..45_000).step_by(97) {
        held.clear();
        for p in candidate..=candidate + 10 {
            match TcpListener::bind((Ipv4Addr::UNSPECIFIED, p)).await {
                Ok(l) => held.push(l),
                Err(_) => continue 'outer,
            }
        }
        start = candidate;
        break;
    }
    assert!(start > 0, "no se encontraron 11 puertos seguidos libres");
    let (s, b) = app
        .network(&admin, json!({ "enabled": true, "port": start }))
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{b}");
    assert_eq!(code(&b), "CONFLICT");
    let (_, st) = app.get("/api/network", &admin).await;
    assert_eq!(st["enabled"], false);
    assert_eq!(st["running"], false);
    assert!(st["error"].as_str().unwrap().contains(&start.to_string()));
}

// ---------------------------------------------------------------------------
// API pública
// ---------------------------------------------------------------------------

#[tokio::test]
async fn api_publica_sin_datos_privados() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let t = app.running(&staff, 4, json!({ "bestOf": 3 })).await;

    let (s, info) = app.public_get("/api/public/info").await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(info["storeName"], "Tienda Demo");
    assert!(info["serverNow"].is_string());

    let (s, list) = app.public_get("/api/public/tournaments").await;
    assert_eq!(s, StatusCode::OK, "{list}");
    let item = list
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == t)
        .expect("torneo en curso");
    assert_eq!(item["status"], "RUNNING");
    assert_eq!(item["playersCount"], 4);
    assert_eq!(item["selfReport"], false);
    assert_eq!(item["currentRound"], 1);
    // Un REGISTRATION de otra fecha no aparece.
    let other = app.tournament(&staff, json!({})).await;
    let (_, list) = app.public_get("/api/public/tournaments").await;
    assert!(list.as_array().unwrap().iter().all(|x| x["id"] != other));

    let (s, d) = app
        .public_get(&format!("/api/public/tournaments/{t}"))
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let text = d.to_string();
    for private in [
        "0001234567",
        "secreto@correo.mx",
        "nota privada",
        "Mazo secreto",
        "customerId",
        "balance",
    ] {
        assert!(!text.contains(private), "expone {private}: {text}");
    }
    assert_eq!(d["tournament"]["bestOf"], 3);
    assert_eq!(d["tournament"]["allowDraws"], true);
    assert_eq!(d["registrations"].as_array().unwrap().len(), 4);
    assert!(d["registrations"][0]["displayName"].is_string());
    assert_eq!(d["registrations"][0]["hasPhoto"], false);
    assert_eq!(d["phases"][0]["type"], "SWISS");
    assert_eq!(d["phases"][0]["timer"], Value::Null);
    assert_eq!(d["standings"]["rows"].as_array().unwrap().len(), 4);
    assert!(d["standings"]["rows"][0]["displayName"].is_string());
    assert_eq!(d["pendingReports"], json!([]));
    assert!(d["serverNow"].is_string());

    let reg = d["registrations"][0]["id"].as_i64().unwrap();
    let (s, _) = app
        .public_get(&format!(
            "/api/public/tournaments/{t}/registrations/{reg}/photo"
        ))
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    let (s, r) = app.public_get("/api/public/ranking").await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert!(r["rows"].as_array().unwrap().len() <= 50);
    let (s, _) = app.public_get("/api/public/ranking/photos/1").await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Cancelado → 404.
    let (s, _) = app
        .post(
            &format!("/api/tournaments/{t}/cancel"),
            &admin,
            json!({ "reason": "Prueba de cancelación" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = app
        .public_get(&format!("/api/public/tournaments/{t}"))
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = app.public_get("/api/public/tournaments/9999").await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

// ---------------------------------------------------------------------------
// WebSocket y temas
// ---------------------------------------------------------------------------

#[tokio::test]
async fn websocket_publico_autenticado_y_revocado() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let t = app.tournament(&staff, json!({})).await;
    let tv_id = app.user(&admin, "TV", "PANTALLA").await;
    let tv = app.login(tv_id, "5678").await;
    let port = app.serve_local().await;

    let mut public = ws_connect(port, None).await;
    let hello = ws_next(&mut public, Duration::from_secs(5)).await.unwrap();
    assert_eq!(hello["type"], "hello");
    assert_eq!(hello["authenticated"], false);
    assert!(hello["serverNow"].is_string());

    let mut authed = ws_connect(port, Some(&staff)).await;
    let hello = ws_next(&mut authed, Duration::from_secs(5)).await.unwrap();
    assert_eq!(hello["authenticated"], true);

    let mut pantalla = ws_connect(port, Some(&tv)).await;
    let hello = ws_next(&mut pantalla, Duration::from_secs(5))
        .await
        .unwrap();
    assert_eq!(hello["authenticated"], false);

    let mut bogus = ws_connect(port, Some("token-falso")).await;
    let hello = ws_next(&mut bogus, Duration::from_secs(5)).await.unwrap();
    assert_eq!(hello["authenticated"], false);

    let (_, st) = app.get("/api/network", &admin).await;
    assert_eq!(st["connectedClients"], 4);
    let (_, sessions) = app.get("/api/network/sessions", &admin).await;
    let staff_session = sessions
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["userName"] == "Caja")
        .unwrap()
        .clone();
    assert_eq!(staff_session["live"], true);

    // Un cambio privado solo llega al canal autenticado.
    app.customer(&staff, "Nuevo").await;
    let msg = ws_wait_topic(&mut authed, "customers").await;
    assert!(
        msg["topics"]
            .as_array()
            .unwrap()
            .iter()
            .any(|x| x == "credits")
    );
    // Un cambio de torneo llega a todos; el público no vio el de clientes.
    let (s, _) = app
        .patch(
            &format!("/api/tournaments/{t}"),
            &staff,
            json!({ "name": "Semanal renombrado" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let msg = ws_next(&mut public, Duration::from_secs(5)).await.unwrap();
    assert_eq!(msg["type"], "invalidate");
    let topics = msg["topics"].as_array().unwrap();
    assert!(
        topics
            .iter()
            .any(|x| *x == json!(format!("tournament:{t}")))
    );
    assert!(
        topics
            .iter()
            .all(|x| x != "customers" && x != "dashboard" && x != "credits")
    );
    ws_wait_topic(&mut pantalla, &format!("tournament:{t}")).await;
    ws_wait_topic(&mut authed, "dashboard").await;

    // Cerrar la sesión desde la PC principal → `revoked`.
    let (s, _) = app
        .call(
            Method::DELETE,
            &format!("/api/network/sessions/{}", staff_session["id"]),
            Some(&admin),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    loop {
        let msg = ws_next(&mut authed, Duration::from_secs(5))
            .await
            .expect("revoked");
        if msg["type"] == "revoked" {
            break;
        }
    }
    assert!(ws_next(&mut authed, Duration::from_secs(2)).await.is_none());
    tokio::time::sleep(Duration::from_millis(200)).await;
    let (_, st) = app.get("/api/network", &admin).await;
    assert_eq!(st["connectedClients"], 3);
}

#[tokio::test]
async fn temas_emitidos_por_ruta() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let mut rx = app.state.hub.subscribe();
    let drain = |rx: &mut tokio::sync::broadcast::Receiver<_>| {
        let mut all: Vec<String> = Vec::new();
        while let Ok(topics) = rx.try_recv() {
            let topics: std::sync::Arc<Vec<String>> = topics;
            all.extend(topics.iter().cloned());
        }
        all
    };
    drain(&mut rx);

    let t = app.tournament(&staff, json!({})).await;
    assert_eq!(drain(&mut rx), vec!["tournaments", "dashboard"]);
    app.patch(
        &format!("/api/tournaments/{t}"),
        &staff,
        json!({ "name": "B" }),
    )
    .await;
    assert_eq!(
        drain(&mut rx),
        vec![
            format!("tournament:{t}"),
            "tournaments".into(),
            "dashboard".into(),
            "credits".into()
        ]
    );
    app.put("/api/settings", &admin, json!({ "storeName": "Otra" }))
        .await;
    assert_eq!(drain(&mut rx), vec!["settings"]);
    app.user(&admin, "Nuevo", "STAFF").await;
    assert_eq!(drain(&mut rx), vec!["users"]);
    // Una mutación fallida o un GET no emiten nada.
    let (s, _) = app
        .put("/api/settings", &admin, json!({ "primaryColor": "rojo" }))
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    app.get("/api/tournaments", &staff).await;
    assert!(drain(&mut rx).is_empty());
}

// ---------------------------------------------------------------------------
// Reportes de los jugadores
// ---------------------------------------------------------------------------

#[tokio::test]
async fn autorreporte_suizo() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let t = app
        .running(&staff, 6, json!({ "bestOf": 3, "allowDraws": false }))
        .await;
    let d = app.detail(&staff, t).await;
    let ms = pending_matches(&d);
    assert_eq!(ms.len(), 3);
    let (m1, m2, m3) = (ms[0].clone(), ms[1].clone(), ms[2].clone());
    let rep = |m: &Value, who: &str, result: &str, games: Value| {
        json!({
            "matchKind": "ROUND", "matchId": m["id"].to_string(), "registrationId": m[who],
            "result": result, "games": games,
        })
    };

    // Sin selfReport → 409.
    let (s, b) = app.report(t, rep(&m1, "p1", "P1_WIN", json!(null))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{b}");
    // Se puede activar en RUNNING.
    let (s, b) = app
        .patch(
            &format!("/api/tournaments/{t}"),
            &staff,
            json!({ "config": { "selfReport": true } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(b["tournament"]["selfReport"], true);
    assert_eq!(b["tournament"]["config"]["selfReport"], true);

    // Validaciones.
    let (s, b) = app
        .report(
            t,
            rep(&m1, "p1", "DRAW", json!({ "p1": 1, "p2": 1, "draws": 0 })),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    let (s, b) = app
        .report(t, rep(&m1, "p1", "P1_WIN", json!({ "p1": 3, "p2": 0 })))
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    let mut wrong = rep(&m1, "p1", "P1_WIN", json!(null));
    wrong["registrationId"] = m2["p1"].clone();
    let (s, b) = app.report(t, wrong).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    let mut bad_kind = rep(&m1, "p1", "P1_WIN", json!(null));
    bad_kind["matchKind"] = json!("OTRO");
    let (s, _) = app.report(t, bad_kind).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let mut missing = rep(&m1, "p1", "P1_WIN", json!(null));
    missing["matchId"] = json!("999999");
    let (s, _) = app.report(t, missing).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Partida 1: ambos coinciden → se aplica sola.
    let (s, b) = app
        .report(t, rep(&m1, "p1", "P1_WIN", json!({ "p1": 2, "p2": 1 })))
        .await;
    assert_eq!(s, StatusCode::CREATED, "{b}");
    assert_eq!(b["status"], "PENDING");
    let (_, pd) = app
        .public_get(&format!("/api/public/tournaments/{t}"))
        .await;
    assert_eq!(pd["pendingReports"].as_array().unwrap().len(), 1);
    assert_eq!(pd["pendingReports"][0]["matchKind"], "ROUND");
    assert_eq!(pd["pendingReports"][0]["matchId"], m1["id"].to_string());
    let d = app.detail(&staff, t).await;
    let pr = d["pendingReports"].as_array().unwrap();
    assert_eq!(pr.len(), 1);
    assert_eq!(pr[0]["conflict"], false);
    assert_eq!(pr[0]["round"], 1);
    assert_eq!(pr[0]["table"], m1["table"]);
    assert_eq!(pr[0]["games"], json!({ "p1": 2, "p2": 1, "draws": 0 }));
    assert!(pr[0]["displayName"].is_string());
    // Sin autoaplicar (por defecto): los dos coinciden pero espera al staff.
    let (s, b) = app
        .report(t, rep(&m1, "p2", "P1_WIN", json!({ "p1": 2, "p2": 1 })))
        .await;
    assert_eq!(s, StatusCode::CREATED, "{b}");
    assert_eq!(b["status"], "AGREED");
    let d = app.detail(&staff, t).await;
    let pr = d["pendingReports"].as_array().unwrap();
    assert_eq!(pr.len(), 2);
    assert!(
        pr.iter()
            .all(|r| r["agreed"] == true && r["conflict"] == false)
    );
    assert_eq!(
        find_match(&d, m1["id"].as_i64().unwrap())["result"],
        "PENDING"
    );
    // Con autoaplicar activado (editable en RUNNING), el siguiente reporte
    // coincidente se aplica solo.
    let (s, b) = app
        .patch(
            &format!("/api/tournaments/{t}"),
            &staff,
            json!({ "config": { "selfReport": true, "selfReportAutoApply": true } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(b["tournament"]["config"]["selfReportAutoApply"], true);
    let (s, b) = app
        .report(t, rep(&m1, "p2", "P1_WIN", json!({ "p1": 2, "p2": 1 })))
        .await;
    assert_eq!(s, StatusCode::CREATED, "{b}");
    assert_eq!(b["status"], "APPLIED");
    let d = app.detail(&staff, t).await;
    let applied = find_match(&d, m1["id"].as_i64().unwrap());
    assert_eq!(applied["result"], "P1_WIN");
    assert_eq!(applied["games"], json!({ "p1": 2, "p2": 1, "draws": 0 }));
    assert_eq!(d["pendingReports"], json!([]));
    assert_eq!(
        app.scalar(
            "SELECT COUNT(*) FROM reportes_jugador WHERE partida_id = ? AND estado = 'APPLIED'",
            m1["id"].as_i64().unwrap()
        )
        .await,
        2
    );
    // Ya capturado → 409.
    let (s, b) = app.report(t, rep(&m1, "p1", "P2_WIN", json!(null))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{b}");
    assert_eq!(message(&b), "El resultado ya fue capturado por el staff");

    // Partida 2: no coinciden → conflicto; el staff acepta uno.
    let (_, b) = app.report(t, rep(&m2, "p1", "P1_WIN", json!(null))).await;
    assert_eq!(b["status"], "PENDING");
    let (s, b) = app.report(t, rep(&m2, "p2", "P2_WIN", json!(null))).await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(b["status"], "CONFLICT");
    let d = app.detail(&staff, t).await;
    let pr = d["pendingReports"].as_array().unwrap().clone();
    assert_eq!(pr.len(), 2);
    assert!(pr.iter().all(|r| r["conflict"] == true));
    let chosen = pr.iter().find(|r| r["result"] == "P2_WIN").unwrap();
    let (s, d) = app
        .post(
            &format!("/api/tournaments/{t}/reports/{}/accept", chosen["id"]),
            &staff,
            json!({}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(
        find_match(&d, m2["id"].as_i64().unwrap())["result"],
        "P2_WIN"
    );
    assert_eq!(d["pendingReports"], json!([]));
    let m2_id = m2["id"].as_i64().unwrap();
    assert_eq!(
        app.scalar(
            "SELECT COUNT(*) FROM reportes_jugador WHERE partida_id = ? AND estado = 'SUPERSEDED'",
            m2_id
        )
        .await,
        1
    );
    // Aceptar otra vez → 409.
    let (s, _) = app
        .post(
            &format!("/api/tournaments/{t}/reports/{}/accept", chosen["id"]),
            &staff,
            json!({}),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);

    // Partida 3: reportar de nuevo reemplaza; luego el staff captura.
    let m3_id = m3["id"].as_i64().unwrap();
    app.report(t, rep(&m3, "p1", "P1_WIN", json!(null))).await;
    let (_, b) = app.report(t, rep(&m3, "p1", "P2_WIN", json!(null))).await;
    assert_eq!(b["status"], "PENDING");
    assert_eq!(
        app.scalar(
            "SELECT COUNT(*) FROM reportes_jugador WHERE partida_id = ? AND estado = 'PENDING'",
            m3_id
        )
        .await,
        1
    );
    let (s, _) = app
        .put(
            &format!("/api/tournaments/{t}/matches/{m3_id}"),
            &staff,
            json!({ "result": "P1_WIN" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        app.scalar(
            "SELECT COUNT(*) FROM reportes_jugador WHERE partida_id = ? AND estado = 'SUPERSEDED'",
            m3_id
        )
        .await,
        2
    );

    // Ronda 2: un reporte rechazado y otro de una partida que ya no es de la
    // ronda en curso.
    let (s, _) = app
        .post(
            &format!("/api/tournaments/{t}/rounds/next"),
            &staff,
            json!({}),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let d = app.detail(&staff, t).await;
    let r2 = pending_matches(&d)[0].clone();
    app.report(t, rep(&r2, "p2", "P2_WIN", json!(null))).await;
    let d = app.detail(&staff, t).await;
    let report_id = d["pendingReports"][0]["id"].clone();
    let (s, d) = app
        .post(
            &format!("/api/tournaments/{t}/reports/{report_id}/reject"),
            &staff,
            json!({}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["pendingReports"], json!([]));
    assert_eq!(
        find_match(&d, r2["id"].as_i64().unwrap())["result"],
        "PENDING"
    );
    let (s, _) = app.report(t, rep(&m1, "p1", "P1_WIN", json!(null))).await;
    assert_eq!(s, StatusCode::CONFLICT);

    // Deshacer la ronda borra sus reportes.
    app.report(t, rep(&r2, "p1", "P1_WIN", json!(null))).await;
    let (s, b) = app
        .call(
            Method::DELETE,
            &format!("/api/tournaments/{t}/rounds/last"),
            Some(&staff),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(b["pendingReports"], json!([]));

    // Actividad.
    let (_, act) = app.get("/api/activity?limit=200", &admin).await;
    let actions: Vec<&str> = act["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["action"].as_str().unwrap())
        .collect();
    for a in [
        "RESULT_SELF_REPORTED",
        "PLAYER_REPORT_ACCEPTED",
        "PLAYER_REPORT_REJECTED",
    ] {
        assert!(actions.contains(&a), "{a}: {actions:?}");
    }
}

#[tokio::test]
async fn autorreporte_limite_por_ip() {
    let app = TestApp::new().await;
    let (_, staff) = app.setup().await;
    let t = app.running(&staff, 4, json!({ "selfReport": true })).await;
    let d = app.detail(&staff, t).await;
    let m = pending_matches(&d)[0].clone();
    let body = json!({
        "matchKind": "ROUND", "matchId": m["id"].to_string(), "registrationId": m["p1"],
        "result": "P1_WIN",
    });
    let uri = format!("/api/public/tournaments/{t}/reports");
    for i in 0..20 {
        let (s, b) = app
            .send(
                &app.local,
                Method::POST,
                &uri,
                None,
                Some(body.clone()),
                Some([10, 0, 0, 9]),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{i}: {b}");
    }
    let (s, b) = app
        .send(
            &app.local,
            Method::POST,
            &uri,
            None,
            Some(body.clone()),
            Some([10, 0, 0, 9]),
        )
        .await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS, "{b}");
    assert_eq!(code(&b), "TOO_MANY_REQUESTS");
    // Otra IP sigue pudiendo.
    let (s, _) = app
        .send(
            &app.local,
            Method::POST,
            &uri,
            None,
            Some(body),
            Some([10, 0, 0, 10]),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    // Se guarda la IP del reporte.
    let d = app.detail(&staff, t).await;
    assert_eq!(d["pendingReports"][0]["ip"], "10.0.0.10");
}

#[tokio::test]
async fn autorreporte_bracket_y_temporizador_de_fase() {
    let app = TestApp::new().await;
    let (_, staff) = app.setup().await;
    let t = app
        .running(
            &staff,
            4,
            json!({ "format": "SINGLE_ELIM", "selfReport": true, "selfReportAutoApply": true, "roundMinutes": 20 }),
        )
        .await;
    let d = app.detail(&staff, t).await;
    let phase = d["phases"][0].clone();
    assert_eq!(phase["type"], "SINGLE_ELIM");
    assert_eq!(
        phase["timer"],
        json!({ "durationSec": 1200, "running": false, "endsAt": null, "remainingSec": 1200 })
    );
    let phase_id = phase["id"].as_i64().unwrap();
    let m = phase["bracket"]["matches"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["result"] == "PENDING" && !m["p1"].is_null() && !m["p2"].is_null())
        .unwrap()
        .clone();

    // Bracket: sin empates; ambos coinciden → se aplica.
    let rep = |who: &str, result: &str| {
        json!({ "matchKind": "BRACKET", "matchId": m["id"].to_string(),
                "registrationId": m[who], "result": result })
    };
    let (s, b) = app.report(t, rep("p1", "DRAW")).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    let (_, b) = app.report(t, rep("p1", "P2_WIN")).await;
    assert_eq!(b["status"], "PENDING");
    let (_, b) = app.report(t, rep("p2", "P2_WIN")).await;
    assert_eq!(b["status"], "APPLIED");
    let d = app.detail(&staff, t).await;
    let updated = d["phases"][0]["bracket"]["matches"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == m["id"])
        .unwrap()
        .clone();
    assert_eq!(updated["result"], "P2_WIN");
    let (s, b) = app.report(t, rep("p1", "P1_WIN")).await;
    assert_eq!(s, StatusCode::CONFLICT, "{b}");

    // Temporizador de la fase.
    let timer_uri = format!("/api/tournaments/{t}/phases/{phase_id}/timer");
    let (s, p) = app
        .patch(&timer_uri, &staff, json!({ "action": "START" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{p}");
    assert_eq!(p["id"], phase_id);
    assert_eq!(p["timer"]["running"], true);
    assert!(p["timer"]["endsAt"].is_string());
    let (s, p) = app
        .patch(&timer_uri, &staff, json!({ "action": "PAUSE" }))
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(p["timer"]["running"], false);
    let (_, p) = app
        .patch(
            &timer_uri,
            &staff,
            json!({ "action": "ADD", "seconds": 60 }),
        )
        .await;
    assert_eq!(p["timer"]["durationSec"], 1260);
    let (s, _) = app
        .patch(&timer_uri, &staff, json!({ "action": "PAUSE" }))
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (_, p) = app
        .patch(&timer_uri, &staff, json!({ "action": "RESET" }))
        .await;
    assert_eq!(p["timer"]["durationSec"], 1200);
    assert_eq!(p["timer"]["remainingSec"], 1200);
    // Cambiar roundMinutes actualiza un temporizador sin usar.
    let (s, d) = app
        .patch(
            &format!("/api/tournaments/{t}"),
            &staff,
            json!({ "config": { "roundMinutes": 25 } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["phases"][0]["timer"]["durationSec"], 1500);
    let (s, _) = app
        .patch(&timer_uri, &staff, json!({ "action": "VOLAR" }))
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _) = app
        .patch(
            &format!("/api/tournaments/{t}/phases/99999/timer"),
            &staff,
            json!({ "action": "START" }),
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // En suizo la fase no tiene temporizador propio.
    let sw = app.running(&staff, 4, json!({})).await;
    let d = app.detail(&staff, sw).await;
    let swiss_phase = d["phases"][0]["id"].as_i64().unwrap();
    assert_eq!(d["phases"][0]["timer"], Value::Null);
    let (s, _) = app
        .patch(
            &format!("/api/tournaments/{sw}/phases/{swiss_phase}/timer"),
            &staff,
            json!({ "action": "START" }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
}

#[tokio::test]
async fn top_cut_con_temporizador() {
    let app = TestApp::new().await;
    let (_, staff) = app.setup().await;
    let t = app
        .running(
            &staff,
            4,
            json!({ "format": "SWISS_TOP", "rounds": 1, "topCut": 2, "topRoundMinutes": 15 }),
        )
        .await;
    let d = app.detail(&staff, t).await;
    for m in pending_matches(&d) {
        let (s, _) = app
            .put(
                &format!("/api/tournaments/{t}/matches/{}", m["id"]),
                &staff,
                json!({ "result": "P1_WIN" }),
            )
            .await;
        assert_eq!(s, StatusCode::OK);
    }
    let (s, d) = app
        .post(&format!("/api/tournaments/{t}/top-cut"), &staff, json!({}))
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let top = d["phases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["order"] == 2)
        .unwrap()
        .clone();
    assert_eq!(top["timer"]["durationSec"], 900);
    assert_eq!(top["timer"]["running"], false);
}
