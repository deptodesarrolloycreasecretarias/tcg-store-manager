//! Pruebas de integración de la fase 4: torneos (persistencia y API sobre el motor).

use std::collections::{HashMap, HashSet};

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{HeaderMap, Method, Request, StatusCode, header},
};
use serde_json::{Value, json};
use tcg_store_manager_lib::{AppState, build_router};
use tempfile::TempDir;
use tower::ServiceExt;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

struct TestApp {
    _dir: TempDir,
    router: Router,
}

const DIGIMON: i64 = 1;
const POKEMON: i64 = 2;

impl TestApp {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::open(dir.path()).await.unwrap();
        let router = build_router(state);
        Self { _dir: dir, router }
    }

    async fn call_full(
        &self,
        method: Method,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, HeaderMap, Value) {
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
        let res = self
            .router
            .clone()
            .oneshot(req.body(Body::from(bytes)).unwrap())
            .await
            .unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
        let value = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes)
                .unwrap_or(Value::String(String::from_utf8_lossy(&bytes).into()))
        };
        (status, headers, value)
    }

    async fn call(
        &self,
        method: Method,
        uri: &str,
        token: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let (s, _, v) = self.call_full(method, uri, Some(token), body).await;
        (s, v)
    }

    async fn get(&self, uri: &str, token: &str) -> (StatusCode, Value) {
        self.call(Method::GET, uri, token, None).await
    }
    async fn post(&self, uri: &str, token: &str, body: Value) -> (StatusCode, Value) {
        self.call(Method::POST, uri, token, Some(body)).await
    }
    async fn put(&self, uri: &str, token: &str, body: Value) -> (StatusCode, Value) {
        self.call(Method::PUT, uri, token, Some(body)).await
    }
    async fn patch(&self, uri: &str, token: &str, body: Value) -> (StatusCode, Value) {
        self.call(Method::PATCH, uri, token, Some(body)).await
    }
    async fn delete(&self, uri: &str, token: &str) -> (StatusCode, Value) {
        self.call(Method::DELETE, uri, token, None).await
    }

    /// Setup inicial: (token admin, token staff).
    async fn setup(&self) -> (String, String) {
        let (s, _, body) = self
            .call_full(
                Method::POST,
                "/api/setup",
                None,
                Some(json!({ "storeName": "Tienda Demo", "adminName": "Admin", "pin": "1234" })),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{body}");
        let admin = body["token"].as_str().unwrap().to_string();
        let (s, user) = self
            .post(
                "/api/users",
                &admin,
                json!({ "name": "Caja", "role": "STAFF", "pin": "5678" }),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{user}");
        let (s, _, body) = self
            .call_full(
                Method::POST,
                "/api/auth/login",
                None,
                Some(json!({ "userId": user["id"], "pin": "5678" })),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{body}");
        (admin, body["token"].as_str().unwrap().to_string())
    }

    async fn customer(&self, token: &str, name: &str) -> i64 {
        let (s, c) = self
            .post("/api/customers", token, json!({ "name": name }))
            .await;
        assert_eq!(s, StatusCode::CREATED, "{c}");
        c["id"].as_i64().unwrap()
    }

    async fn recharge(&self, token: &str, customer: i64, amount: f64) {
        static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let (s, op) = self
            .post(
                "/api/operations",
                token,
                json!({
                    "clientRequestId": format!("t4-{n}"),
                    "customerId": customer, "type": "RECARGA",
                    "lines": [{ "description": "Recarga", "unitPrice": amount }]
                }),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{op}");
    }

    async fn balance(&self, token: &str, customer: i64) -> f64 {
        let (s, c) = self.get(&format!("/api/customers/{customer}"), token).await;
        assert_eq!(s, StatusCode::OK, "{c}");
        c["balance"].as_f64().unwrap()
    }

    /// Crea un torneo y devuelve su id.
    async fn tournament(&self, token: &str, game: i64, config: Value) -> i64 {
        let (s, d) = self
            .post(
                "/api/tournaments",
                token,
                json!({
                    "name": "Semanal", "gameId": game,
                    "scheduledAt": "2030-01-01T18:00:00Z", "config": config
                }),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{d}");
        d["tournament"]["id"].as_i64().unwrap()
    }

    /// Inscribe `n` clientes nuevos sin cobro. Devuelve (ids de inscripción,
    /// ids de cliente).
    async fn register_many(&self, token: &str, t: i64, n: usize) -> (Vec<i64>, Vec<i64>) {
        let mut regs = Vec::new();
        let mut customers = Vec::new();
        for i in 0..n {
            let c = self.customer(token, &format!("Jugador {t}-{i:02}")).await;
            let (s, r) = self
                .post(
                    &format!("/api/tournaments/{t}/registrations"),
                    token,
                    json!({ "customerId": c, "chargeFee": false }),
                )
                .await;
            assert_eq!(s, StatusCode::CREATED, "{r}");
            regs.push(r["id"].as_i64().unwrap());
            customers.push(c);
        }
        (regs, customers)
    }

    async fn detail(&self, token: &str, t: i64) -> Value {
        let (s, d) = self.get(&format!("/api/tournaments/{t}"), token).await;
        assert_eq!(s, StatusCode::OK, "{d}");
        d
    }

    async fn start(&self, token: &str, t: i64) -> Value {
        let (s, d) = self
            .post(&format!("/api/tournaments/{t}/start"), token, json!({}))
            .await;
        assert_eq!(s, StatusCode::OK, "{d}");
        d
    }

    /// Registra todos los resultados pendientes de la fase con rondas con
    /// `decide(p1, p2) -> result`.
    async fn play_pending(&self, token: &str, t: i64, decide: impl Fn(i64, i64) -> &'static str) {
        let d = self.detail(token, t).await;
        for m in pending_matches(&d) {
            let (p1, p2) = (m["p1"].as_i64().unwrap(), m["p2"].as_i64().unwrap());
            let (s, r) = self
                .put(
                    &format!("/api/tournaments/{t}/matches/{}", m["id"]),
                    token,
                    json!({ "result": decide(p1, p2) }),
                )
                .await;
            assert_eq!(s, StatusCode::OK, "{r}");
        }
    }

    async fn next_round(&self, token: &str, t: i64) -> Value {
        let (s, d) = self
            .post(
                &format!("/api/tournaments/{t}/rounds/next"),
                token,
                json!({}),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{d}");
        d
    }

    /// Juega el bracket activo hasta el final con `decide(match) -> result`.
    async fn play_bracket(&self, token: &str, t: i64, decide: impl Fn(&Value) -> &'static str) {
        loop {
            let d = self.detail(token, t).await;
            let Some(m) = playable(&d).into_iter().next() else {
                return;
            };
            let (s, r) = self
                .put(
                    &format!("/api/tournaments/{t}/bracket/matches/{}", m["id"]),
                    token,
                    json!({ "result": decide(&m) }),
                )
                .await;
            assert_eq!(s, StatusCode::OK, "{r}");
        }
    }

    async fn finish(&self, token: &str, t: i64, force: bool) -> (StatusCode, Value) {
        self.post(
            &format!("/api/tournaments/{t}/finish"),
            token,
            json!({ "force": force }),
        )
        .await
    }
}

fn code(body: &Value) -> &str {
    body["error"]["code"].as_str().unwrap_or_default()
}

fn round_phase(d: &Value) -> &Value {
    d["phases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| !p["rounds"].is_null())
        .expect("fase con rondas")
}

fn rounds(d: &Value) -> Vec<Value> {
    round_phase(d)["rounds"].as_array().unwrap().clone()
}

fn pending_matches(d: &Value) -> Vec<Value> {
    rounds(d)
        .iter()
        .flat_map(|r| r["matches"].as_array().unwrap().clone())
        .filter(|m| m["result"] == "PENDING")
        .collect()
}

fn bracket(d: &Value) -> Value {
    d["phases"]
        .as_array()
        .unwrap()
        .iter()
        .rev()
        .find(|p| !p["bracket"].is_null())
        .expect("bracket")["bracket"]
        .clone()
}

fn playable(d: &Value) -> Vec<Value> {
    bracket(d)["matches"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["result"] == "PENDING" && !m["p1"].is_null() && !m["p2"].is_null())
        .cloned()
        .collect()
}

fn regs_by_id(d: &Value) -> HashMap<i64, Value> {
    d["registrations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (r["id"].as_i64().unwrap(), r.clone()))
        .collect()
}

/// Gana el id menor (determinista y sin empates).
fn lower_wins(p1: i64, p2: i64) -> &'static str {
    if p1 < p2 { "P1_WIN" } else { "P2_WIN" }
}

// ---------------------------------------------------------------------------
// Creación, valores por defecto y validación
// ---------------------------------------------------------------------------

#[tokio::test]
async fn defaults_creation_and_validation() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;

    let (s, d) = app
        .get(
            &format!("/api/tournaments/defaults?gameId={DIGIMON}"),
            &staff,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["format"], "SWISS");
    assert_eq!(d["timeoutResult"], "DOUBLE_LOSS");
    assert_eq!(d["tiebreakPreset"], "BANDAI");
    assert_eq!(d["tiebreak"]["mwFloor"], 0.33);
    assert_eq!(d["scoring"], json!({ "win": 3, "draw": 1, "loss": 0 }));
    assert_eq!(d["lateRegistrationUntilRound"], 2);
    assert_eq!(d["roundMinutes"], 30);

    let (s, p) = app
        .get(
            &format!("/api/tournaments/defaults?gameId={POKEMON}&format=SWISS_TOP"),
            &staff,
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(p["format"], "SWISS_TOP");
    assert_eq!(p["timeoutResult"], "DRAW");
    assert_eq!(p["tiebreak"]["mwMode"], "POKEMON_WINS");
    assert_eq!(p["tiebreak"]["mwFloor"], 0.25);
    assert_eq!(p["tiebreak"]["droppedMwCap"], 0.75);

    let (s, _) = app.get("/api/tournaments/defaults?gameId=99", &staff).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = app
        .get("/api/tournaments/defaults?gameId=1&format=X", &staff)
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);

    // Validación de la config.
    for bad in [
        json!({ "topCut": 3 }),
        json!({ "bestOf": 2 }),
        json!({ "rounds": 21 }),
        json!({ "roundMinutes": 4 }),
        json!({ "scoring": { "win": 1, "draw": 1, "loss": 0 } }),
        json!({ "prizes": [{ "from": 1, "to": 2, "credits": 10 }, { "from": 2, "to": 3, "credits": 5 }] }),
        json!({ "prizes": [{ "from": 1, "to": 1, "credits": 0 }] }),
        json!({ "tiebreak": { "order": ["OMW", "OMW"] } }),
        json!({ "maxPlayers": 1 }),
        json!({ "pointsMultiplier": 6 }),
        json!({ "entryFee": 1.234 }),
        json!({ "format": "NOPE" }),
    ] {
        let (s, e) = app
            .post(
                "/api/tournaments",
                &staff,
                json!({ "name": "X", "gameId": DIGIMON, "scheduledAt": "2030-01-01T18:00:00Z", "config": bad }),
            )
            .await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{bad} → {e}");
    }
    let (s, _) = app
        .post(
            "/api/tournaments",
            &staff,
            json!({ "name": "X", "gameId": DIGIMON, "scheduledAt": "mañana", "config": {} }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);

    // Creación válida (config parcial sobre los valores por defecto).
    let (s, d) = app
        .post(
            "/api/tournaments",
            &staff,
            json!({
                "name": "Digimon semanal", "gameId": DIGIMON,
                "scheduledAt": "2030-01-01T12:00:00-06:00", "notes": "Traer playmat",
                "config": { "entryFee": 50, "prizes": [{ "from": 1, "to": 1, "credits": 100 }] }
            }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{d}");
    let t = &d["tournament"];
    assert_eq!(t["status"], "REGISTRATION");
    assert_eq!(t["scheduledAt"], "2030-01-01T18:00:00Z");
    assert_eq!(t["entryFee"], 50);
    assert_eq!(t["config"]["timeoutResult"], "DOUBLE_LOSS");
    assert_eq!(t["gameName"], "Digimon");
    assert_eq!(d["actions"]["canStart"], false);
    assert_eq!(d["actions"]["canRegister"], true);
    assert_eq!(
        d["actions"]["reason"],
        "Se necesitan al menos 2 jugadores para iniciar (hay 0)"
    );
    assert!(d["serverNow"].as_str().unwrap().ends_with('Z'));
    let id = t["id"].as_i64().unwrap();

    // PATCH en REGISTRATION: toda la config.
    let (s, d) = app
        .patch(
            &format!("/api/tournaments/{id}"),
            &staff,
            json!({ "name": "Renombrado", "config": { "format": "ROUND_ROBIN", "bestOf": 3 } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["tournament"]["format"], "ROUND_ROBIN");
    assert_eq!(d["tournament"]["name"], "Renombrado");

    // Listado con búsqueda sin acentos y filtro de estado.
    app.tournament(&staff, POKEMON, json!({})).await;
    let (s, page) = app.get("/api/tournaments?q=renombrado", &staff).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(page["total"], 1);
    let (_, page) = app.get("/api/tournaments?q=pokemon", &staff).await;
    assert_eq!(page["total"], 1);
    let (_, page) = app
        .get("/api/tournaments?status=RUNNING,FINISHED", &staff)
        .await;
    assert_eq!(page["total"], 0);
    let (s, _) = app.get("/api/tournaments?status=OTRO", &staff).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
}

// ---------------------------------------------------------------------------
// Inscripciones
// ---------------------------------------------------------------------------

#[tokio::test]
async fn registrations_fees_and_limits() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let t = app
        .tournament(&staff, DIGIMON, json!({ "entryFee": 50, "maxPlayers": 3 }))
        .await;
    let url = format!("/api/tournaments/{t}/registrations");

    // Por defecto se paga en efectivo: no toca el saldo.
    let cash = app.customer(&staff, "Efectivo").await;
    let (s, r) = app.post(&url, &staff, json!({ "customerId": cash })).await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    assert_eq!(r["paymentMethod"], "CASH");
    assert_eq!(r["amountPaid"], 50);
    assert_eq!(r["exempt"], false);
    assert!(r["feeOperationId"].is_null());
    assert_eq!(app.balance(&staff, cash).await, 0.0);
    // Quitarla no genera devolución en créditos.
    let (s, _) = app.delete(&format!("{url}/{}", r["id"]), &staff).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert_eq!(app.balance(&staff, cash).await, 0.0);

    // Con crédito (opcional) se descuenta del saldo.
    let rich = app.customer(&staff, "Rico").await;
    app.recharge(&staff, rich, 100.0).await;
    let (s, r) = app
        .post(
            &url,
            &staff,
            json!({ "customerId": rich, "deck": "Imperialdramon", "payment": "CREDIT" }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    assert_eq!(r["deck"], "Imperialdramon");
    assert_eq!(r["exempt"], false);
    assert_eq!(r["paymentMethod"], "CREDIT");
    assert!(r["feeOperationId"].is_i64());
    assert_eq!(r["joinedRound"], 1);
    assert_eq!(app.balance(&staff, rich).await, 50.0);
    let rich_reg = r["id"].as_i64().unwrap();

    // La operación de inscripción queda ligada al torneo.
    let (_, op) = app
        .get(&format!("/api/operations/{}", r["feeOperationId"]), &admin)
        .await;
    assert_eq!(op["type"], "INSCRIPCION");
    assert_eq!(op["total"], -50);
    assert_eq!(op["lines"][0]["description"], "Inscripción: Semanal");

    // Duplicado → 409.
    let (s, e) = app.post(&url, &staff, json!({ "customerId": rich })).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");

    // Saldo insuficiente → 422 INSUFFICIENT_CREDITS; luego exento.
    let poor = app.customer(&staff, "Pobre").await;
    let (s, e) = app
        .post(
            &url,
            &staff,
            json!({ "customerId": poor, "payment": "CREDIT" }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(code(&e), "INSUFFICIENT_CREDITS");
    assert_eq!(e["error"]["required"], 50);
    let (s, r) = app
        .post(
            &url,
            &staff,
            json!({ "customerId": poor, "payment": "FREE" }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(r["exempt"], true);
    assert_eq!(r["paymentMethod"], "FREE");
    assert_eq!(r["amountPaid"], 0);
    assert!(r["feeOperationId"].is_null());

    // Cliente inactivo → 422; inexistente → 404.
    let inactive = app.customer(&staff, "Inactivo").await;
    app.patch(
        &format!("/api/customers/{inactive}"),
        &admin,
        json!({ "active": false }),
    )
    .await;
    let (s, _) = app
        .post(
            &url,
            &staff,
            json!({ "customerId": inactive, "chargeFee": false }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _) = app.post(&url, &staff, json!({ "customerId": 999 })).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Cupo: 3.
    let third = app.customer(&staff, "Tercero").await;
    let (s, _) = app
        .post(
            &url,
            &staff,
            json!({ "customerId": third, "chargeFee": false, "fixedTable": 5 }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    let fourth = app.customer(&staff, "Cuarto").await;
    let (s, e) = app
        .post(
            &url,
            &staff,
            json!({ "customerId": fourth, "chargeFee": false }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    let d = app.detail(&staff, t).await;
    assert_eq!(d["actions"]["canRegister"], false);
    assert_eq!(d["tournament"]["playersCount"], 3);

    // PATCH de inscripción.
    let (s, r) = app
        .patch(
            &format!("{url}/{rich_reg}"),
            &staff,
            json!({ "deck": null, "fixedTable": 2 }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert!(r["deck"].is_null());
    assert_eq!(r["fixedTable"], 2);

    // Quitar con devolución.
    let (s, _) = app.delete(&format!("{url}/{rich_reg}"), &staff).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert_eq!(app.balance(&staff, rich).await, 100.0);
    let (s, _) = app.delete(&format!("{url}/{rich_reg}"), &staff).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Actividad.
    let (_, act) = app.get("/api/activity?limit=50", &admin).await;
    let actions: Vec<&str> = act["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["action"].as_str().unwrap())
        .collect();
    assert!(actions.contains(&"PLAYER_REGISTERED"));
    assert!(actions.contains(&"PLAYER_UNREGISTERED"));
    assert!(actions.contains(&"TOURNAMENT_CREATED"));
}

// ---------------------------------------------------------------------------
// Suizo completo
// ---------------------------------------------------------------------------

#[tokio::test]
async fn swiss_full_flow_8_to_13() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    for n in 8..=13usize {
        let t = app
            .tournament(
                &staff,
                DIGIMON,
                json!({ "prizes": [
                    { "from": 1, "to": 1, "credits": 100 },
                    { "from": 2, "to": 3, "credits": 25.5 }
                ] }),
            )
            .await;
        let (_regs, customers) = app.register_many(&staff, t, n).await;
        let d = app.start(&staff, t).await;
        let expected_rounds = if n <= 8 { 3 } else { 4 };
        assert_eq!(d["tournament"]["status"], "RUNNING");
        assert_eq!(d["tournament"]["config"]["rounds"], expected_rounds);
        assert_eq!(d["tournament"]["totalRounds"], expected_rounds);
        assert_eq!(d["tournament"]["currentRound"], 1);
        assert_eq!(d["tournament"]["currentPhase"], "SWISS");
        let r1 = &rounds(&d)[0];
        assert_eq!(r1["timer"]["durationSec"], 1800);
        assert_eq!(r1["timer"]["running"], false);
        let pending = pending_matches(&d).len();
        assert_eq!(pending, n / 2);
        assert_eq!(d["actions"]["canNextRound"], false);
        let reason = d["actions"]["reason"].as_str().unwrap();
        assert_eq!(reason, format!("Faltan {pending} resultados de la ronda 1"));

        // Siguiente ronda con pendientes → 409.
        let (s, e) = app
            .post(
                &format!("/api/tournaments/{t}/rounds/next"),
                &staff,
                json!({}),
            )
            .await;
        assert_eq!(s, StatusCode::CONFLICT, "{e}");

        for round in 1..=expected_rounds {
            app.play_pending(&staff, t, lower_wins).await;
            if round < expected_rounds {
                let d = app.next_round(&staff, t).await;
                assert_eq!(rounds(&d).len(), round + 1);
            }
        }
        let d = app.detail(&staff, t).await;
        assert_eq!(d["actions"]["canNextRound"], false);
        assert_eq!(d["actions"]["canFinish"], true);
        assert!(d["actions"]["reason"].is_null());

        // Sin revanchas; cada activo una vez por ronda; BYE si es impar y sin repetir.
        let mut pairs = HashSet::new();
        let mut byes = HashSet::new();
        for r in rounds(&d) {
            let mut seen = HashSet::new();
            for m in r["matches"].as_array().unwrap() {
                let p1 = m["p1"].as_i64().unwrap();
                assert!(seen.insert(p1));
                match m["p2"].as_i64() {
                    Some(p2) => {
                        assert!(seen.insert(p2));
                        assert!(pairs.insert((p1.min(p2), p1.max(p2))), "revancha en n={n}");
                    }
                    None => {
                        assert_eq!(m["result"], "BYE");
                        assert_eq!(m["table"], 0);
                        assert!(byes.insert(p1), "BYE repetido en n={n}");
                    }
                }
            }
            assert_eq!(seen.len(), n);
        }
        assert_eq!(byes.len(), if n % 2 == 1 { expected_rounds } else { 0 });

        // Clasificación en vivo.
        let (s, st) = app
            .get(&format!("/api/tournaments/{t}/standings"), &staff)
            .await;
        assert_eq!(s, StatusCode::OK, "{st}");
        let rows = st["rows"].as_array().unwrap();
        assert_eq!(rows.len(), n);
        assert_eq!(rows[0]["rank"], 1);
        assert!(
            rows[0]["displayName"]
                .as_str()
                .unwrap()
                .starts_with("Jugador")
        );
        assert!(st["tieAtCut"].is_null());
        let rank_of: HashMap<i64, i64> = rows
            .iter()
            .map(|r| (r["playerId"].as_i64().unwrap(), r["rank"].as_i64().unwrap()))
            .collect();

        // Finalizar: posiciones = rank y premios pagados.
        let (s, d) = app.finish(&staff, t, false).await;
        assert_eq!(s, StatusCode::OK, "{d}");
        assert_eq!(d["tournament"]["status"], "FINISHED");
        assert_eq!(d["tournament"]["endedEarly"], false);
        assert!(
            d["phases"]
                .as_array()
                .unwrap()
                .iter()
                .all(|p| p["status"] == "DONE")
        );
        let mut paid = 0.0;
        for r in d["registrations"].as_array().unwrap() {
            let id = r["id"].as_i64().unwrap();
            let pos = r["finalPosition"].as_i64().unwrap();
            assert_eq!(pos, rank_of[&id]);
            let expected = match pos {
                1 => Some(100.0),
                2 | 3 => Some(25.5),
                _ => None,
            };
            assert_eq!(r["prize"].as_f64(), expected, "pos {pos}");
            paid += expected.unwrap_or(0.0);
        }
        let winner = &d["tournament"]["winner"];
        assert!(winner["registrationId"].is_i64());
        let mut total = 0.0;
        for c in &customers {
            total += app.balance(&staff, *c).await;
        }
        assert_eq!(total, paid);
        // No se puede terminar dos veces.
        let (s, _) = app.finish(&staff, t, false).await;
        assert_eq!(s, StatusCode::CONFLICT);
    }
}

#[tokio::test]
async fn correction_warning_and_undo_round() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let t = app
        .tournament(&staff, DIGIMON, json!({ "rounds": 3 }))
        .await;
    app.register_many(&staff, t, 6).await;
    app.start(&staff, t).await;

    // Deshacer la ronda 1 no se permite.
    let (s, e) = app
        .delete(&format!("/api/tournaments/{t}/rounds/last"), &staff)
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");

    // Resultados inválidos.
    let d = app.detail(&staff, t).await;
    let m = pending_matches(&d)[0].clone();
    let murl = format!("/api/tournaments/{t}/matches/{}", m["id"]);
    let (s, _) = app.put(&murl, &staff, json!({ "result": "BYE" })).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _) = app.put(&murl, &staff, json!({ "result": "GANA" })).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, d) = app.put(&murl, &staff, json!({ "result": "DRAW" })).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let (s, _) = app.put(&murl, &staff, json!({ "result": "PENDING" })).await;
    assert_eq!(s, StatusCode::OK);

    app.play_pending(&staff, t, lower_wins).await;
    app.next_round(&staff, t).await;

    // Corrección de la ronda 1 con la 2 ya emparejada → X-GG-Warning.
    let (s, headers, d) = app
        .call_full(
            Method::PUT,
            &murl,
            Some(&staff),
            Some(json!({ "result": "DOUBLE_LOSS" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(
        headers.get("x-gg-warning").unwrap().to_str().unwrap(),
        "Las rondas siguientes ya se emparejaron con el resultado anterior"
    );
    // Una partida de la ronda actual no lleva aviso.
    let cur = pending_matches(&d)[0].clone();
    let (_, headers, _) = app
        .call_full(
            Method::PUT,
            &format!("/api/tournaments/{t}/matches/{}", cur["id"]),
            Some(&staff),
            Some(json!({ "result": "P1_WIN" })),
        )
        .await;
    assert!(headers.get("x-gg-warning").is_none());

    // Deshacer la ronda 2 con resultados → 409; con force → OK.
    let (s, e) = app
        .delete(&format!("/api/tournaments/{t}/rounds/last"), &staff)
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    let (s, d) = app
        .delete(
            &format!("/api/tournaments/{t}/rounds/last?force=true"),
            &staff,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(rounds(&d).len(), 1);
    assert_eq!(d["actions"]["canNextRound"], true);

    // Re-emparejar y deshacer sin resultados (sin force).
    app.next_round(&staff, t).await;
    let (s, d) = app
        .delete(&format!("/api/tournaments/{t}/rounds/last"), &staff)
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(rounds(&d).len(), 1);

    // CORS expone el encabezado.
    let res = app
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/health")
                .header(header::ORIGIN, "http://localhost:1420")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let exposed = res
        .headers()
        .get("access-control-expose-headers")
        .unwrap()
        .to_str()
        .unwrap()
        .to_lowercase();
    assert!(exposed.contains("x-gg-warning"), "{exposed}");

    let (_, act) = app.get("/api/activity?limit=100", &admin).await;
    let actions: Vec<&str> = act["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["action"].as_str().unwrap())
        .collect();
    for a in [
        "RESULT_CORRECTED",
        "ROUND_UNDONE",
        "ROUND_PAIRED",
        "TOURNAMENT_STARTED",
    ] {
        assert!(actions.contains(&a), "{a}");
    }
}

#[tokio::test]
async fn drop_undrop_and_late_registration() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    let t = app
        .tournament(
            &staff,
            DIGIMON,
            json!({ "rounds": 4, "lateRegistrationUntilRound": 2 }),
        )
        .await;
    let (regs, _) = app.register_many(&staff, t, 6).await;

    // drop antes de iniciar → 409.
    let (s, _) = app
        .post(
            &format!("/api/tournaments/{t}/registrations/{}/drop", regs[0]),
            &staff,
            json!({}),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);

    let d = app.start(&staff, t).await;
    // DELETE en RUNNING → 409.
    let (s, _) = app
        .delete(
            &format!("/api/tournaments/{t}/registrations/{}", regs[0]),
            &staff,
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);

    // Retiro con partida pendiente: el rival gana.
    let m = pending_matches(&d)[0].clone();
    let (p1, p2) = (m["p1"].as_i64().unwrap(), m["p2"].as_i64().unwrap());
    let (s, d) = app
        .post(
            &format!("/api/tournaments/{t}/registrations/{p1}/drop"),
            &staff,
            json!({}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let m2 = rounds(&d)[0]["matches"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == m["id"])
        .unwrap()
        .clone();
    assert_eq!(m2["result"], "P2_WIN");
    assert_eq!(regs_by_id(&d)[&p1]["droppedAfterRound"], 1);
    assert_eq!(d["tournament"]["activePlayersCount"], 5);
    let (s, _) = app
        .post(
            &format!("/api/tournaments/{t}/registrations/{p1}/drop"),
            &staff,
            json!({}),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);

    // Deshacer el retiro mientras no haya otra ronda.
    let (s, d) = app
        .post(
            &format!("/api/tournaments/{t}/registrations/{p1}/undrop"),
            &staff,
            json!({}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert!(regs_by_id(&d)[&p1]["droppedAfterRound"].is_null());
    let (s, _) = app
        .post(
            &format!("/api/tournaments/{t}/registrations/{p2}/undrop"),
            &staff,
            json!({}),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    // Retirar de nuevo (la partida ya tiene resultado: nada cambia).
    app.post(
        &format!("/api/tournaments/{t}/registrations/{p1}/drop"),
        &staff,
        json!({}),
    )
    .await;

    // Inscripción tardía durante la ronda 1 → entra en la 2.
    let late = app.customer(&staff, "Tardío").await;
    let (s, r) = app
        .post(
            &format!("/api/tournaments/{t}/registrations"),
            &staff,
            json!({ "customerId": late, "chargeFee": false }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    assert_eq!(r["joinedRound"], 2);
    let late_reg = r["id"].as_i64().unwrap();

    app.play_pending(&staff, t, lower_wins).await;
    let d = app.next_round(&staff, t).await;
    let r2 = &rounds(&d)[1];
    let ids: HashSet<i64> = r2["matches"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|m| [m["p1"].as_i64(), m["p2"].as_i64()])
        .flatten()
        .collect();
    assert!(ids.contains(&late_reg), "el tardío juega la ronda 2");
    assert!(!ids.contains(&p1), "el retirado no se empareja");
    assert_eq!(ids.len(), 6);
    // Undrop ya no se puede.
    let (s, _) = app
        .post(
            &format!("/api/tournaments/{t}/registrations/{p1}/undrop"),
            &staff,
            json!({}),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);

    // La ronda 1 del tardío cuenta como derrota.
    let (_, st) = app
        .get(&format!("/api/tournaments/{t}/standings"), &staff)
        .await;
    let row = st["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["playerId"] == late_reg)
        .unwrap()
        .clone();
    assert_eq!(row["losses"], 1);
    assert_eq!(row["roundsPlayed"], 1);
    let dropped_row = st["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["playerId"] == p1)
        .unwrap()
        .clone();
    assert_eq!(dropped_row["dropped"], true);

    // Tras la ronda 2 la inscripción tardía cierra (hasta la ronda 2).
    app.play_pending(&staff, t, lower_wins).await;
    app.next_round(&staff, t).await;
    let other = app.customer(&staff, "Muy tarde").await;
    let (s, e) = app
        .post(
            &format!("/api/tournaments/{t}/registrations"),
            &staff,
            json!({ "customerId": other, "chargeFee": false }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");

    // PATCH en RUNNING: campos permitidos sí, otros no.
    let (s, d) = app
        .patch(
            &format!("/api/tournaments/{t}"),
            &staff,
            json!({ "config": { "roundMinutes": 45, "rounds": 5 } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["tournament"]["totalRounds"], 5);
    // La ronda 3 (temporizador sin usar) toma el nuevo tiempo.
    assert_eq!(rounds(&d)[2]["timer"]["durationSec"], 2700);
    let (s, _) = app
        .patch(
            &format!("/api/tournaments/{t}"),
            &staff,
            json!({ "config": { "entryFee": 10 } }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, _) = app
        .patch(
            &format!("/api/tournaments/{t}"),
            &staff,
            json!({ "config": { "rounds": 2 } }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
}

// ---------------------------------------------------------------------------
// Suizo + top cut
// ---------------------------------------------------------------------------

#[tokio::test]
async fn swiss_top_cut_flow() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    let t = app
        .tournament(
            &staff,
            POKEMON,
            json!({ "format": "SWISS_TOP", "topCut": 4, "rounds": 3, "thirdPlaceMatch": true,
                    "prizes": [{ "from": 1, "to": 1, "credits": 30 }, { "from": 5, "to": 10, "credits": 1 }] }),
        )
        .await;
    let (regs, _) = app.register_many(&staff, t, 10).await;
    app.start(&staff, t).await;

    // Preview antes de terminar el suizo funciona; iniciar el corte no.
    let (s, _) = app
        .get(&format!("/api/tournaments/{t}/top-cut/preview"), &staff)
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = app
        .post(&format!("/api/tournaments/{t}/top-cut"), &staff, json!({}))
        .await;
    assert_eq!(s, StatusCode::CONFLICT);

    for r in 1..=3 {
        app.play_pending(&staff, t, lower_wins).await;
        if r < 3 {
            app.next_round(&staff, t).await;
        }
    }
    let d = app.detail(&staff, t).await;
    assert_eq!(d["actions"]["canStartTopCut"], true);
    assert_eq!(d["actions"]["canFinish"], false);
    assert_eq!(d["actions"]["canNextRound"], false);
    let (s, e) = app.finish(&staff, t, false).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(e["error"]["message"], "Falta jugar el top cut");

    let (s, pv) = app
        .get(&format!("/api/tournaments/{t}/top-cut/preview"), &staff)
        .await;
    assert_eq!(s, StatusCode::OK, "{pv}");
    assert_eq!(pv["cut"], 4);
    let seeds = pv["seeds"].as_array().unwrap();
    assert_eq!(seeds.len(), 4);
    assert_eq!(seeds[0]["seed"], 1);
    assert_eq!(seeds[0]["rank"], 1);

    // seedOrder inválido (repetido, tamaño, ajeno).
    let s1 = seeds[0]["registrationId"].as_i64().unwrap();
    for bad in [
        json!([s1, s1, regs[2], regs[3]]),
        json!([s1]),
        json!([s1, 9999, regs[2], regs[3]]),
    ] {
        let (s, _) = app
            .post(
                &format!("/api/tournaments/{t}/top-cut"),
                &staff,
                json!({ "seedOrder": bad }),
            )
            .await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    }
    // Orden manual: el preview invertido.
    let mut order: Vec<i64> = seeds
        .iter()
        .map(|s| s["registrationId"].as_i64().unwrap())
        .collect();
    order.reverse();
    let (s, d) = app
        .post(
            &format!("/api/tournaments/{t}/top-cut"),
            &staff,
            json!({ "seedOrder": order }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let phases = d["phases"].as_array().unwrap();
    assert_eq!(phases.len(), 2);
    assert_eq!(phases[0]["status"], "DONE");
    assert_eq!(phases[1]["type"], "SINGLE_ELIM");
    assert_eq!(phases[1]["order"], 2);
    let b = bracket(&d);
    assert_eq!(b["seeds"], json!(order));
    assert_eq!(b["thirdPlaceMatch"], true);
    assert_eq!(d["tournament"]["currentPhase"], "SINGLE_ELIM");
    assert_eq!(d["actions"]["canStartTopCut"], false);
    assert_eq!(d["actions"]["reason"], "Faltan 4 partidas del top cut");

    // Empate no permitido en bracket.
    let m = playable(&d)[0].clone();
    let (s, _) = app
        .put(
            &format!("/api/tournaments/{t}/bracket/matches/{}", m["id"]),
            &staff,
            json!({ "result": "DRAW" }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);

    // Gana siempre el p1 (siembra mejor).
    app.play_bracket(&staff, t, |_| "P1_WIN").await;
    let (s, d) = app.finish(&staff, t, false).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let regs_map = regs_by_id(&d);
    assert_eq!(regs_map[&order[0]]["finalPosition"], 1);
    assert_eq!(regs_map[&order[0]]["prize"], 30);
    let mut top: Vec<i64> = order
        .iter()
        .map(|id| regs_map[id]["finalPosition"].as_i64().unwrap())
        .collect();
    top.sort();
    assert_eq!(top, vec![1, 2, 3, 4]);
    for (id, r) in &regs_map {
        if !order.contains(id) {
            assert!(r["finalPosition"].as_i64().unwrap() >= 5);
            assert_eq!(r["prize"], 1);
        }
    }
}

#[tokio::test]
async fn tie_at_cut_detected() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    let t = app
        .tournament(
            &staff,
            DIGIMON,
            json!({ "format": "SWISS_TOP", "topCut": 2, "rounds": 2 }),
        )
        .await;
    app.register_many(&staff, t, 4).await;
    app.start(&staff, t).await;
    // Todo doble derrota: empate total entre todos.
    app.play_pending(&staff, t, |_, _| "DOUBLE_LOSS").await;
    app.next_round(&staff, t).await;
    app.play_pending(&staff, t, |_, _| "DOUBLE_LOSS").await;
    let (_, st) = app
        .get(&format!("/api/tournaments/{t}/standings"), &staff)
        .await;
    assert_eq!(st["tieAtCut"]["kind"], "TIE_AT_CUT");
    let (_, pv) = app
        .get(&format!("/api/tournaments/{t}/top-cut/preview"), &staff)
        .await;
    assert_eq!(pv["warning"]["kind"], "TIE_AT_CUT");
    assert_eq!(pv["warning"]["players"].as_array().unwrap().len(), 4);
    // Sin seedOrder también se puede iniciar (orden del suizo).
    let (s, d) = app
        .post(
            &format!("/api/tournaments/{t}/top-cut"),
            &staff,
            Value::Null,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(bracket(&d)["seeds"].as_array().unwrap().len(), 2);
}

// ---------------------------------------------------------------------------
// Eliminación y todos contra todos
// ---------------------------------------------------------------------------

#[tokio::test]
async fn single_elimination_with_byes_and_third_place() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    let t = app
        .tournament(
            &staff,
            DIGIMON,
            json!({ "format": "SINGLE_ELIM", "thirdPlaceMatch": true, "seeding": "MANUAL", "bestOf": 3 }),
        )
        .await;
    let (regs, _) = app.register_many(&staff, t, 5).await;

    // MANUAL sin seedOrder → 422.
    let (s, _) = app
        .post(&format!("/api/tournaments/{t}/start"), &staff, json!({}))
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, d) = app
        .post(
            &format!("/api/tournaments/{t}/start"),
            &staff,
            json!({ "seedOrder": regs }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let b = bracket(&d);
    assert_eq!(b["seeds"], json!(regs));
    assert!(d["tournament"]["totalRounds"].is_null());
    // 5 jugadores en bracket de 8: BYE para las siembras 1-3. Jugables: 4 vs 5
    // (ronda 1) y la semifinal 2 vs 3, ya resuelta por los BYE.
    let open = playable(&d);
    assert_eq!(open.len(), 2);
    let m = open.iter().find(|m| m["round"] == 1).unwrap().clone();
    assert_eq!(m["p1"], regs[3]);
    assert_eq!(m["p2"], regs[4]);
    // Marcador inválido para BO3.
    let (s, _) = app
        .put(
            &format!("/api/tournaments/{t}/bracket/matches/{}", m["id"]),
            &staff,
            json!({ "result": "P1_WIN", "games": { "p1": 3, "p2": 0 } }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, d) = app
        .put(
            &format!("/api/tournaments/{t}/bracket/matches/{}", m["id"]),
            &staff,
            json!({ "result": "P1_WIN", "games": { "p1": 2, "p2": 1 } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    // Corrección permitida mientras la siguiente siga pendiente.
    let (s, _) = app
        .put(
            &format!("/api/tournaments/{t}/bracket/matches/{}", m["id"]),
            &staff,
            json!({ "result": "P2_WIN" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    app.play_bracket(&staff, t, |_| "P1_WIN").await;
    // Una vez jugado lo siguiente, corregir → 409.
    let (s, e) = app
        .put(
            &format!("/api/tournaments/{t}/bracket/matches/{}", m["id"]),
            &staff,
            json!({ "result": "P1_WIN" }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");

    let (s, d) = app.finish(&staff, t, false).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let mut pos: Vec<i64> = d["registrations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["finalPosition"].as_i64().unwrap())
        .collect();
    pos.sort();
    assert_eq!(pos, vec![1, 2, 3, 4, 5]);
    assert_eq!(regs_by_id(&d)[&regs[0]]["finalPosition"], 1);
}

#[tokio::test]
async fn double_elimination_with_reset() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    let t = app
        .tournament(
            &staff,
            DIGIMON,
            json!({ "format": "DOUBLE_ELIM", "grandFinalReset": true }),
        )
        .await;
    let (regs, _) = app.register_many(&staff, t, 2).await;
    // DOUBLE requiere 3.
    let (s, e) = app
        .post(&format!("/api/tournaments/{t}/start"), &staff, json!({}))
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    let (more, _) = app.register_many(&staff, t, 2).await;
    let all: Vec<i64> = regs.iter().chain(&more).copied().collect();
    let d = app.start(&staff, t).await;
    let wb_winner_of = |d: &Value| -> Option<i64> {
        bracket(d)["matches"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["side"] == "GRAND_FINAL")
            .and_then(|m| m["p1"].as_i64())
    };
    let _ = d;
    // Ganadores: gana p1; gran final: gana el de perdedores (p2) → reset.
    app.play_bracket(&staff, t, |m| {
        if m["side"] == "GRAND_FINAL" {
            "P2_WIN"
        } else {
            "P1_WIN"
        }
    })
    .await;
    let d = app.detail(&staff, t).await;
    let b = bracket(&d);
    let reset = b["matches"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["side"] == "GRAND_FINAL_RESET")
        .unwrap()
        .clone();
    assert_eq!(reset["result"], "P1_WIN", "el reset se jugó");
    let champion = wb_winner_of(&d).unwrap();
    let (s, d) = app.finish(&staff, t, false).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(regs_by_id(&d)[&champion]["finalPosition"], 1);
    let mut pos: Vec<i64> = all
        .iter()
        .map(|id| regs_by_id(&d)[id]["finalPosition"].as_i64().unwrap())
        .collect();
    pos.sort();
    assert_eq!(pos, vec![1, 2, 3, 4]);
}

#[tokio::test]
async fn round_robin_complete() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    let t = app
        .tournament(&staff, DIGIMON, json!({ "format": "ROUND_ROBIN" }))
        .await;
    app.register_many(&staff, t, 5).await;
    let d = app.start(&staff, t).await;
    assert_eq!(d["tournament"]["config"]["rounds"], 5);
    assert_eq!(rounds(&d).len(), 5);
    assert_eq!(d["actions"]["canNextRound"], false);
    let mut pairs = HashSet::new();
    for r in rounds(&d) {
        for m in r["matches"].as_array().unwrap() {
            if let Some(p2) = m["p2"].as_i64() {
                let p1 = m["p1"].as_i64().unwrap();
                assert!(pairs.insert((p1.min(p2), p1.max(p2))));
            }
        }
    }
    assert_eq!(pairs.len(), 10);
    // rounds/next no aplica.
    let (s, _) = app
        .post(
            &format!("/api/tournaments/{t}/rounds/next"),
            &staff,
            json!({}),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    app.play_pending(&staff, t, lower_wins).await;
    let (s, d) = app.finish(&staff, t, false).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    // El id menor ganó todo: 1.º lugar.
    let min_id = d["registrations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_i64().unwrap())
        .min()
        .unwrap();
    assert_eq!(regs_by_id(&d)[&min_id]["finalPosition"], 1);
}

// ---------------------------------------------------------------------------
// Penalizaciones, cierre forzado, reabrir, cancelar y permisos
// ---------------------------------------------------------------------------

#[tokio::test]
async fn penalties_match_loss_and_dq() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    let t = app
        .tournament(&staff, DIGIMON, json!({ "rounds": 3 }))
        .await;
    app.register_many(&staff, t, 4).await;
    let d = app.start(&staff, t).await;
    let pm = pending_matches(&d);
    let (a, b) = (pm[0]["p1"].as_i64().unwrap(), pm[1]["p2"].as_i64().unwrap());
    let url = format!("/api/tournaments/{t}/penalties");

    let (s, _) = app
        .post(
            &url,
            &staff,
            json!({ "registrationId": a, "type": "NOPE", "note": "xxx" }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _) = app
        .post(
            &url,
            &staff,
            json!({ "registrationId": a, "type": "WARNING", "note": "x" }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, d) = app
        .post(
            &url,
            &staff,
            json!({ "registrationId": a, "type": "WARNING", "note": "Mazo desordenado" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(pending_matches(&d).len(), 2);

    // MATCH_LOSS: su partida pendiente la gana el rival.
    let (s, d) = app
        .post(
            &url,
            &staff,
            json!({ "registrationId": a, "type": "MATCH_LOSS", "note": "Llegó tarde" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let m = rounds(&d)[0]["matches"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == pm[0]["id"])
        .unwrap()
        .clone();
    assert_eq!(m["result"], "P2_WIN");
    assert!(regs_by_id(&d)[&a]["droppedAfterRound"].is_null());

    // DQ: además lo retira.
    let (s, d) = app
        .post(
            &url,
            &staff,
            json!({ "registrationId": b, "type": "DISQUALIFICATION", "note": "Conducta" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let m = rounds(&d)[0]["matches"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == pm[1]["id"])
        .unwrap()
        .clone();
    assert_eq!(m["result"], "P1_WIN");
    assert_eq!(regs_by_id(&d)[&b]["droppedAfterRound"], 1);

    let (s, list) = app.get(&url, &staff).await;
    assert_eq!(s, StatusCode::OK);
    let list = list.as_array().unwrap();
    assert_eq!(list.len(), 3);
    assert_eq!(list[0]["type"], "DISQUALIFICATION");
    assert_eq!(list[0]["round"], 1);
    assert_eq!(list[0]["userName"], "Caja");
    assert!(list[0]["displayName"].is_string());
}

#[tokio::test]
async fn force_finish_reopen_cancel_and_permissions() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let t = app
        .tournament(
            &staff,
            DIGIMON,
            json!({ "rounds": 3, "entryFee": 10, "prizes": [{ "from": 1, "to": 2, "credits": 20 }] }),
        )
        .await;
    let mut customers = Vec::new();
    for i in 0..4 {
        let c = app.customer(&staff, &format!("Pago {i}")).await;
        app.recharge(&staff, c, 10.0).await;
        let (s, r) = app
            .post(
                &format!("/api/tournaments/{t}/registrations"),
                &staff,
                json!({ "customerId": c, "payment": "CREDIT" }),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{r}");
        customers.push(c);
    }
    app.start(&staff, t).await;
    app.play_pending(&staff, t, lower_wins).await;

    // Finalizar sin force con rondas pendientes → 409 con motivo.
    let (s, e) = app.finish(&staff, t, false).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(
        e["error"]["message"],
        "Faltan 2 rondas por jugar (ronda 1 de 3)"
    );
    let (s, d) = app.finish(&staff, t, true).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["tournament"]["endedEarly"], true);
    let prized: Vec<i64> = d["registrations"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["prize"] == 20)
        .map(|r| r["customerId"].as_i64().unwrap())
        .collect();
    assert_eq!(
        prized.len(),
        2,
        "1.º y 2.º (los dos ganadores comparten el 1.º)"
    );
    let mut total = 0.0;
    for c in &customers {
        total += app.balance(&staff, *c).await;
    }
    assert_eq!(total, 40.0);

    // STAFF no puede reabrir ni cancelar; las acciones lo reflejan.
    let d = app.detail(&staff, t).await;
    assert_eq!(d["actions"]["canReopen"], false);
    let d = app.detail(&admin, t).await;
    assert_eq!(d["actions"]["canReopen"], true);
    let (s, _) = app
        .post(&format!("/api/tournaments/{t}/reopen"), &staff, json!({}))
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = app
        .post(
            &format!("/api/tournaments/{t}/cancel"),
            &staff,
            json!({ "reason": "Lluvia" }),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // Reabrir revierte premios y posiciones.
    let (s, d) = app
        .post(&format!("/api/tournaments/{t}/reopen"), &admin, json!({}))
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["tournament"]["status"], "RUNNING");
    assert!(
        d["registrations"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["finalPosition"].is_null() && r["prize"].is_null())
    );
    assert_eq!(round_phase(&d)["status"], "RUNNING");
    let mut total = 0.0;
    for c in &customers {
        total += app.balance(&staff, *c).await;
    }
    assert_eq!(total, 0.0);
    // Se puede seguir jugando.
    app.next_round(&staff, t).await;

    // Cancelar devuelve inscripciones.
    let (s, _) = app
        .post(
            &format!("/api/tournaments/{t}/cancel"),
            &admin,
            json!({ "reason": "x" }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, d) = app
        .post(
            &format!("/api/tournaments/{t}/cancel"),
            &admin,
            json!({ "reason": "Se fue la luz" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["tournament"]["status"], "CANCELLED");
    assert_eq!(d["tournament"]["cancelReason"], "Se fue la luz");
    assert!(
        d["registrations"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["feeRefunded"] == true)
    );
    for c in &customers {
        assert_eq!(app.balance(&staff, *c).await, 10.0);
    }
    let (s, _) = app
        .post(
            &format!("/api/tournaments/{t}/cancel"),
            &admin,
            json!({ "reason": "Otra vez" }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (_, act) = app.get("/api/activity?limit=200", &admin).await;
    let actions: Vec<&str> = act["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["action"].as_str().unwrap())
        .collect();
    for a in [
        "TOURNAMENT_FINISHED",
        "TOURNAMENT_REOPENED",
        "TOURNAMENT_CANCELLED",
        "OPERATION_REVERSED",
    ] {
        assert!(actions.contains(&a), "{a}");
    }
}

#[tokio::test]
async fn cancel_after_finish_reverses_prizes_too() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let t = app
        .tournament(
            &staff,
            DIGIMON,
            json!({ "rounds": 1, "prizes": [{ "from": 1, "to": 1, "credits": 15 }] }),
        )
        .await;
    let (_, customers) = app.register_many(&staff, t, 2).await;
    app.start(&staff, t).await;
    app.play_pending(&staff, t, lower_wins).await;
    let (s, _) = app.finish(&staff, t, false).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = app
        .post(
            &format!("/api/tournaments/{t}/cancel"),
            &admin,
            json!({ "reason": "Trampa detectada" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    for c in customers {
        assert_eq!(app.balance(&staff, c).await, 0.0);
    }
}

// ---------------------------------------------------------------------------
// Temporizador
// ---------------------------------------------------------------------------

#[tokio::test]
async fn round_timer_actions() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    let t = app
        .tournament(&staff, DIGIMON, json!({ "roundMinutes": 10 }))
        .await;
    app.register_many(&staff, t, 4).await;
    let d = app.start(&staff, t).await;
    let rid = rounds(&d)[0]["id"].as_i64().unwrap();
    let url = format!("/api/tournaments/{t}/rounds/{rid}/timer");

    let (s, _) = app.patch(&url, &staff, json!({ "action": "PAUSE" })).await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, r) = app.patch(&url, &staff, json!({ "action": "START" })).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["timer"]["running"], true);
    assert_eq!(r["timer"]["durationSec"], 600);
    let rem = r["timer"]["remainingSec"].as_i64().unwrap();
    assert!((598..=600).contains(&rem), "{rem}");
    assert!(r["timer"]["endsAt"].is_string());
    let (s, _) = app.patch(&url, &staff, json!({ "action": "RESUME" })).await;
    assert_eq!(s, StatusCode::CONFLICT);

    let (s, r) = app.patch(&url, &staff, json!({ "action": "PAUSE" })).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(r["timer"]["running"], false);
    assert!(r["timer"]["endsAt"].is_null());

    let (s, r) = app
        .patch(&url, &staff, json!({ "action": "ADD", "seconds": 300 }))
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(r["timer"]["durationSec"], 900);
    let (s, r) = app
        .patch(&url, &staff, json!({ "action": "ADD", "seconds": -5000 }))
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(r["timer"]["durationSec"], 60);
    let (s, _) = app.patch(&url, &staff, json!({ "action": "ADD" })).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);

    let (s, r) = app.patch(&url, &staff, json!({ "action": "RESUME" })).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(r["timer"]["running"], true);

    let (s, r) = app.patch(&url, &staff, json!({ "action": "RESET" })).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        r["timer"],
        json!({ "durationSec": 600, "running": false, "endsAt": null, "remainingSec": 600 })
    );

    let (s, _) = app.patch(&url, &staff, json!({ "action": "JUMP" })).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _) = app
        .patch(
            &format!("/api/tournaments/{t}/rounds/99999/timer"),
            &staff,
            json!({ "action": "START" }),
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

// ---------------------------------------------------------------------------
// Plantillas, historial del cliente y dashboard
// ---------------------------------------------------------------------------

#[tokio::test]
async fn templates_crud() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    let (s, tpl) = app
        .post(
            "/api/tournament-templates",
            &staff,
            json!({ "name": "Semanal Digimon", "gameId": DIGIMON, "config": { "entryFee": 30, "rounds": 4 } }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{tpl}");
    assert_eq!(tpl["gameName"], "Digimon");
    assert_eq!(tpl["config"]["entryFee"], 30.0);
    assert_eq!(tpl["config"]["timeoutResult"], "DOUBLE_LOSS");
    let id = tpl["id"].as_i64().unwrap();
    let (s, _) = app
        .post(
            "/api/tournament-templates",
            &staff,
            json!({ "name": "Mala", "gameId": DIGIMON, "config": { "topCut": 5 } }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, tpl) = app
        .patch(
            &format!("/api/tournament-templates/{id}"),
            &staff,
            json!({ "name": "Renombrada", "config": { "rounds": 5 } }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{tpl}");
    assert_eq!(tpl["name"], "Renombrada");
    assert_eq!(tpl["config"]["rounds"], 5);
    assert_eq!(tpl["config"]["entryFee"], 30.0);
    let (_, list) = app.get("/api/tournament-templates", &staff).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    let (s, _) = app
        .delete(&format!("/api/tournament-templates/{id}"), &staff)
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _) = app
        .delete(&format!("/api/tournament-templates/{id}"), &staff)
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn customer_history_and_dashboard() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;

    // Torneo suizo terminado con 3 jugadores (hay BYE).
    let t = app
        .tournament(
            &staff,
            DIGIMON,
            json!({ "rounds": 2, "prizes": [{ "from": 1, "to": 1, "credits": 10 }] }),
        )
        .await;
    let (regs, customers) = app.register_many(&staff, t, 3).await;
    app.start(&staff, t).await;
    app.play_pending(&staff, t, lower_wins).await;
    app.next_round(&staff, t).await;
    app.play_pending(&staff, t, lower_wins).await;
    let (s, d) = app.finish(&staff, t, false).await;
    assert_eq!(s, StatusCode::OK, "{d}");

    let (s, hist) = app
        .get(
            &format!("/api/customers/{}/tournaments", customers[0]),
            &staff,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{hist}");
    let h = &hist.as_array().unwrap()[0];
    assert_eq!(h["tournamentId"], t);
    assert_eq!(h["players"], 3);
    assert_eq!(h["gameName"], "Digimon");
    assert_eq!(h["status"], "FINISHED");
    assert_eq!(h["dropped"], false);
    let reg = &regs_by_id(&d)[&regs[0]];
    assert_eq!(h["finalPosition"], reg["finalPosition"]);
    assert_eq!(h["prize"], reg["prize"]);
    let games =
        h["wins"].as_i64().unwrap() + h["losses"].as_i64().unwrap() + h["draws"].as_i64().unwrap();
    assert_eq!(games, 2, "2 rondas (el BYE cuenta como victoria)");
    // El jugador 0 (id menor) gana todo.
    assert_eq!(h["wins"], 2);
    let (s, _) = app.get("/api/customers/9999/tournaments", &staff).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Bracket en el historial.
    let e = app
        .tournament(
            &staff,
            DIGIMON,
            json!({ "format": "SINGLE_ELIM", "seeding": "MANUAL" }),
        )
        .await;
    let (eregs, ecust) = app.register_many(&staff, e, 2).await;
    app.post(
        &format!("/api/tournaments/{e}/start"),
        &staff,
        json!({ "seedOrder": eregs }),
    )
    .await;
    app.play_bracket(&staff, e, |_| "P1_WIN").await;
    let (_, hist) = app
        .get(&format!("/api/customers/{}/tournaments", ecust[1]), &staff)
        .await;
    assert_eq!(hist[0]["losses"], 1);
    assert_eq!(hist[0]["wins"], 0);

    // Dashboard: en curso y próximos.
    app.tournament(&staff, POKEMON, json!({})).await;
    let (s, dash) = app.get("/api/dashboard", &staff).await;
    assert_eq!(s, StatusCode::OK, "{dash}");
    let running = dash["tournaments"]["running"].as_array().unwrap();
    assert_eq!(running.len(), 1);
    assert_eq!(running[0]["id"], e);
    assert_eq!(running[0]["currentPhase"], "SINGLE_ELIM");
    let upcoming = dash["tournaments"]["upcoming"].as_array().unwrap();
    assert_eq!(upcoming.len(), 1);
    assert_eq!(upcoming[0]["gameName"], "Pokémon");
    assert!(dash["today"].is_object());

    // Listado: RUNNING primero.
    let (_, page) = app.get("/api/tournaments", &staff).await;
    let items = page["items"].as_array().unwrap();
    assert_eq!(items[0]["status"], "RUNNING");
    assert_eq!(items[1]["status"], "REGISTRATION");
    assert_eq!(items[2]["status"], "FINISHED");
    assert_eq!(items[2]["winner"]["registrationId"], regs[0]);
}

#[tokio::test]
async fn drops_and_dq_inside_bracket() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    let t = app
        .tournament(
            &staff,
            DIGIMON,
            json!({ "format": "SINGLE_ELIM", "seeding": "MANUAL" }),
        )
        .await;
    let (r, _) = app.register_many(&staff, t, 4).await;
    let (s, d) = app
        .post(
            &format!("/api/tournaments/{t}/start"),
            &staff,
            json!({ "seedOrder": r }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(playable(&d).len(), 2); // 1v4 y 2v3

    // Retirar a la siembra 4: gana la 1.
    let (s, d) = app
        .post(
            &format!("/api/tournaments/{t}/registrations/{}/drop", r[3]),
            &staff,
            json!({}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let m = bracket(&d)["matches"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["p2"] == r[3])
        .unwrap()
        .clone();
    assert_eq!(m["result"], "P1_WIN");
    assert_eq!(regs_by_id(&d)[&r[3]]["droppedAfterRound"], 1);

    // Descalificar a la siembra 2 con su partida jugable: gana la 3.
    let (s, d) = app
        .post(
            &format!("/api/tournaments/{t}/penalties"),
            &staff,
            json!({ "registrationId": r[1], "type": "DISQUALIFICATION", "note": "Conducta antideportiva" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let fin = playable(&d);
    assert_eq!(fin.len(), 1, "solo queda la final");
    assert_eq!(fin[0]["p1"], r[0]);
    assert_eq!(fin[0]["p2"], r[2]);

    // Retirar a la siembra 3 en la final: campeón la 1.
    app.post(
        &format!("/api/tournaments/{t}/registrations/{}/drop", r[2]),
        &staff,
        json!({}),
    )
    .await;
    let d = app.detail(&staff, t).await;
    assert_eq!(d["actions"]["canFinish"], true);
    let (s, d) = app.finish(&staff, t, false).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let regs = regs_by_id(&d);
    assert_eq!(regs[&r[0]]["finalPosition"], 1);
    assert_eq!(regs[&r[2]]["finalPosition"], 2);
    assert_eq!(regs[&r[1]]["finalPosition"], 3);
    assert_eq!(regs[&r[3]]["finalPosition"], 3);
}
