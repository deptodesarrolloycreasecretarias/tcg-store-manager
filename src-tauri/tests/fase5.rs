//! Pruebas de integración de la fase 5: ranking mensual (tablas de puntos,
//! asignación al cerrar torneos, top, ajustes, recálculo e historial).

use std::collections::HashMap;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Method, Request, StatusCode, header},
};
use chrono::{Local, NaiveDate, TimeZone, Utc};
use serde_json::{Value, json};
use tcg_store_manager_lib::{AppState, build_router};
use tempfile::TempDir;
use tower::ServiceExt;

// ---------------------------------------------------------------------------
// Helpers (adaptados de tests/fase4.rs)
// ---------------------------------------------------------------------------

struct TestApp {
    _dir: TempDir,
    state: AppState,
    router: Router,
}

const DIGIMON: i64 = 1;
const POKEMON: i64 = 2;

impl TestApp {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::open(dir.path()).await.unwrap();
        let router = build_router(state.clone());
        Self {
            _dir: dir,
            state,
            router,
        }
    }

    async fn call(
        &self,
        method: Method,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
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
        let res = self
            .router
            .clone()
            .oneshot(req.body(Body::from(bytes)).unwrap())
            .await
            .unwrap();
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
    async fn delete(&self, uri: &str, token: &str) -> (StatusCode, Value) {
        self.call(Method::DELETE, uri, Some(token), None).await
    }

    /// Ejecuta SQL directo (para fijar fechas de inicio en el pasado).
    async fn sql(&self, query: &str, args: &[&str]) {
        let pool = self.state.db.pool().await;
        let mut q = sqlx::query(query);
        for a in args {
            q = q.bind(*a);
        }
        q.execute(&pool).await.unwrap();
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
        let (s, user) = self
            .post(
                "/api/users",
                &admin,
                json!({ "name": "Caja", "role": "STAFF", "pin": "5678" }),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{user}");
        let (s, body) = self
            .call(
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

    async fn register(&self, token: &str, t: i64, customer: i64) -> i64 {
        let (s, r) = self
            .post(
                &format!("/api/tournaments/{t}/registrations"),
                token,
                json!({ "customerId": customer, "chargeFee": false }),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{r}");
        r["id"].as_i64().unwrap()
    }

    /// Inscribe `n` clientes nuevos. Devuelve (inscripciones, clientes).
    async fn register_many(&self, token: &str, t: i64, n: usize) -> (Vec<i64>, Vec<i64>) {
        let mut regs = Vec::new();
        let mut customers = Vec::new();
        for i in 0..n {
            let c = self.customer(token, &format!("Jugador {t}-{i:02}")).await;
            regs.push(self.register(token, t, c).await);
            customers.push(c);
        }
        (regs, customers)
    }

    async fn detail(&self, token: &str, t: i64) -> Value {
        let (s, d) = self.get(&format!("/api/tournaments/{t}"), token).await;
        assert_eq!(s, StatusCode::OK, "{d}");
        d
    }

    async fn start(&self, token: &str, t: i64, body: Value) {
        let (s, d) = self
            .post(&format!("/api/tournaments/{t}/start"), token, body)
            .await;
        assert_eq!(s, StatusCode::OK, "{d}");
    }

    /// Fija `iniciado_en` al instante UTC de una fecha y hora locales.
    async fn set_started_local(&self, t: i64, y: i32, m: u32, d: u32, h: u32) {
        let iso = Local
            .with_ymd_and_hms(y, m, d, h, 0, 0)
            .earliest()
            .unwrap()
            .with_timezone(&Utc)
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        self.sql(
            "UPDATE torneos SET iniciado_en = ? WHERE id = ?",
            &[&iso, &t.to_string()],
        )
        .await;
    }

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

    async fn next_round(&self, token: &str, t: i64) {
        let (s, d) = self
            .post(
                &format!("/api/tournaments/{t}/rounds/next"),
                token,
                json!({}),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{d}");
    }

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

    async fn finish(&self, token: &str, t: i64) -> Value {
        let (s, d) = self
            .post(
                &format!("/api/tournaments/{t}/finish"),
                token,
                json!({ "force": false }),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{d}");
        d
    }

    /// Torneo de eliminación directa con siembra manual (gana la siembra
    /// mejor), opcionalmente con fecha de inicio local fija. Devuelve
    /// (torneo, clientes en orden de siembra, detalle final).
    async fn elim(
        &self,
        token: &str,
        game: i64,
        customers: &[i64],
        config: Value,
        started: Option<(i32, u32, u32, u32)>,
    ) -> (i64, Value) {
        let mut cfg = json!({ "format": "SINGLE_ELIM", "seeding": "MANUAL" });
        for (k, v) in config.as_object().unwrap() {
            cfg[k] = v.clone();
        }
        let t = self.tournament(token, game, cfg).await;
        let mut regs = Vec::new();
        for &c in customers {
            regs.push(self.register(token, t, c).await);
        }
        self.start(token, t, json!({ "seedOrder": regs })).await;
        if let Some((y, m, d, h)) = started {
            self.set_started_local(t, y, m, d, h).await;
        }
        let order: HashMap<i64, usize> = regs.iter().enumerate().map(|(i, r)| (*r, i)).collect();
        self.play_bracket(token, t, |m| {
            let (a, b) = (m["p1"].as_i64().unwrap(), m["p2"].as_i64().unwrap());
            if order[&a] < order[&b] {
                "P1_WIN"
            } else {
                "P2_WIN"
            }
        })
        .await;
        let d = self.finish(token, t).await;
        (t, d)
    }

    async fn customer_ranking(&self, token: &str, customer: i64, year: i32) -> Value {
        let (s, r) = self
            .get(
                &format!("/api/customers/{customer}/ranking?year={year}"),
                token,
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{r}");
        r
    }

    async fn ranking(&self, token: &str, query: &str) -> Value {
        let (s, r) = self.get(&format!("/api/ranking?{query}"), token).await;
        assert_eq!(s, StatusCode::OK, "{r}");
        r
    }

    async fn adjust(
        &self,
        token: &str,
        customer: i64,
        game: Option<i64>,
        month: &str,
        points: f64,
    ) -> Value {
        let (s, e) = self
            .post(
                "/api/ranking/adjustments",
                token,
                json!({ "customerId": customer, "gameId": game, "month": month,
                        "points": points, "note": "Ajuste de prueba" }),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{e}");
        e
    }
}

fn code(body: &Value) -> &str {
    body["error"]["code"].as_str().unwrap_or_default()
}

fn current_month() -> String {
    Local::now().format("%Y-%m").to_string()
}

fn pending_matches(d: &Value) -> Vec<Value> {
    d["phases"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| !p["rounds"].is_null())
        .flat_map(|p| p["rounds"].as_array().unwrap().clone())
        .flat_map(|r| r["matches"].as_array().unwrap().clone())
        .filter(|m| m["result"] == "PENDING")
        .collect()
}

fn playable(d: &Value) -> Vec<Value> {
    let b = d["phases"]
        .as_array()
        .unwrap()
        .iter()
        .rev()
        .find(|p| !p["bracket"].is_null() && p["status"] == "RUNNING")
        .map(|p| p["bracket"].clone());
    let Some(b) = b else { return Vec::new() };
    b["matches"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["result"] == "PENDING" && !m["p1"].is_null() && !m["p2"].is_null())
        .cloned()
        .collect()
}

fn lower_wins(p1: i64, p2: i64) -> &'static str {
    if p1 < p2 { "P1_WIN" } else { "P2_WIN" }
}

fn cents(v: &Value) -> i64 {
    (v.as_f64().unwrap() * 100.0).round() as i64
}

/// Victorias y empates de cada inscripción a partir del detalle (suizo/RR +
/// bracket; el BYE cuenta como victoria).
fn wins_draws(d: &Value) -> HashMap<i64, (i64, i64)> {
    let mut out: HashMap<i64, (i64, i64)> = HashMap::new();
    for p in d["phases"].as_array().unwrap() {
        let mut matches: Vec<Value> = Vec::new();
        if let Some(rounds) = p["rounds"].as_array() {
            for r in rounds {
                matches.extend(r["matches"].as_array().unwrap().iter().cloned());
            }
        }
        if let Some(b) = p["bracket"].as_object() {
            matches.extend(b["matches"].as_array().unwrap().iter().cloned());
        }
        for m in matches {
            let (p1, p2) = (m["p1"].as_i64(), m["p2"].as_i64());
            match m["result"].as_str().unwrap() {
                "BYE" => {
                    if let Some(x) = p1.or(p2) {
                        out.entry(x).or_default().0 += 1;
                    }
                }
                "P1_WIN" if p2.is_some() => out.entry(p1.unwrap()).or_default().0 += 1,
                "P2_WIN" if p1.is_some() => out.entry(p2.unwrap()).or_default().0 += 1,
                "DRAW" => {
                    out.entry(p1.unwrap()).or_default().1 += 1;
                    out.entry(p2.unwrap()).or_default().1 += 1;
                }
                _ => {}
            }
        }
    }
    out
}

fn mult(c: i64, m: f64) -> i64 {
    let bp = (m * 10_000.0).round() as i64;
    (c * bp + 5_000) / 10_000
}

/// Puntos esperados por inscripción con unas reglas (en centésimos).
fn expected_points(d: &Value, rules: &Value, m: f64) -> HashMap<i64, i64> {
    let wd = wins_draws(d);
    let regs = d["registrations"].as_array().unwrap();
    let n = regs.len() as i64;
    let c = |v: &Value| cents(v);
    regs.iter()
        .map(|r| {
            let id = r["id"].as_i64().unwrap();
            let (w, dr) = wd.get(&id).copied().unwrap_or_default();
            let mut total = mult(c(&rules["participation"]), m)
                + mult(c(&rules["perWin"]) * w, m)
                + mult(c(&rules["perDraw"]) * dr, m);
            if n >= rules["minPlayersForPlacements"].as_i64().unwrap()
                && let Some(pos) = r["finalPosition"].as_i64()
                && let Some(p) = rules["placements"].as_array().unwrap().iter().find(|p| {
                    p["from"].as_i64().unwrap() <= pos && pos <= p["to"].as_i64().unwrap()
                })
            {
                total += mult(c(&p["points"]), m);
            }
            (id, total)
        })
        .collect()
}

fn initial_rules() -> Value {
    json!({ "participation": 1, "perWin": 1, "perDraw": 0.5,
            "placements": [{"from":1,"to":1,"points":10},{"from":2,"to":2,"points":7},
                           {"from":3,"to":4,"points":5},{"from":5,"to":8,"points":3}],
            "minPlayersForPlacements": 4 })
}

fn simple_rules(participation: f64) -> Value {
    json!({ "participation": participation, "perWin": 0, "perDraw": 0, "placements": [],
            "minPlayersForPlacements": 0 })
}

/// Puntos de ranking de cada inscripción en el detalle.
fn ranking_points(d: &Value) -> HashMap<i64, Option<i64>> {
    d["registrations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            (
                r["id"].as_i64().unwrap(),
                r["rankingPoints"]
                    .as_f64()
                    .map(|p| (p * 100.0).round() as i64),
            )
        })
        .collect()
}

fn reg_of_customer(d: &Value, customer: i64) -> Value {
    d["registrations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["customerId"] == customer)
        .unwrap()
        .clone()
}

// ---------------------------------------------------------------------------
// Tabla inicial y administración de tablas
// ---------------------------------------------------------------------------

#[tokio::test]
async fn initial_table_and_permissions() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;

    let (s, tables) = app.get("/api/points-tables", &admin).await;
    assert_eq!(s, StatusCode::OK, "{tables}");
    let tables = tables.as_array().unwrap();
    assert_eq!(tables.len(), 1);
    let t = &tables[0];
    assert!(t["gameId"].is_null());
    assert!(t["gameName"].is_null());
    assert_eq!(t["effectiveFrom"], "2000-01-01");
    assert_eq!(t["inUse"], false);
    assert_eq!(t["rules"], initial_rules());
    let initial = t["id"].as_i64().unwrap();

    // La última tabla general no se borra.
    let (s, e) = app
        .delete(&format!("/api/points-tables/{initial}"), &admin)
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");

    // STAFF: ve el ranking y la tabla aplicable, pero no administra.
    for uri in [
        "/api/ranking".to_string(),
        "/api/ranking/months".to_string(),
        "/api/points-tables/applicable?gameId=1&date=2026-05-01".to_string(),
        "/api/points-tables/applicable".to_string(),
    ] {
        let (s, b) = app.get(&uri, &staff).await;
        assert_eq!(s, StatusCode::OK, "{uri}: {b}");
    }
    let (_, ap) = app
        .get("/api/points-tables/applicable?gameId=2", &staff)
        .await;
    assert_eq!(ap["id"], initial);
    let c = app.customer(&staff, "Ana").await;
    let (s, _) = app
        .get(&format!("/api/customers/{c}/ranking"), &staff)
        .await;
    assert_eq!(s, StatusCode::OK);

    let forbidden = [
        (Method::GET, "/api/points-tables".to_string(), None),
        (
            Method::POST,
            "/api/points-tables".to_string(),
            Some(
                json!({ "gameId": null, "effectiveFrom": "2026-01-01", "rules": initial_rules() }),
            ),
        ),
        (
            Method::PATCH,
            format!("/api/points-tables/{initial}"),
            Some(json!({ "effectiveFrom": "2001-01-01" })),
        ),
        (
            Method::DELETE,
            format!("/api/points-tables/{initial}"),
            None,
        ),
        (
            Method::POST,
            "/api/ranking/adjustments".to_string(),
            Some(
                json!({ "customerId": c, "gameId": null, "month": "2026-01", "points": 1, "note": "abc" }),
            ),
        ),
        (
            Method::DELETE,
            "/api/ranking/adjustments/1".to_string(),
            None,
        ),
        (
            Method::POST,
            "/api/ranking/recalculate".to_string(),
            Some(json!({ "month": "2026-01" })),
        ),
    ];
    for (method, uri, body) in forbidden {
        let (s, b) = app.call(method, &uri, Some(&staff), body).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{uri}: {b}");
    }

    // Sin sesión → 401.
    let (s, _) = app.call(Method::GET, "/api/ranking", None, None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    // countsForRanking en /defaults.
    let (s, d) = app.get("/api/tournaments/defaults?gameId=1", &staff).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(d["countsForRanking"], true);
    assert_eq!(d["pointsMultiplier"], 1.0);
}

#[tokio::test]
async fn points_tables_crud_and_validation() {
    let app = TestApp::new().await;
    let (admin, _staff) = app.setup().await;

    // Validación.
    let mut bad_rules = vec![];
    for (k, v) in [
        ("participation", json!(-1)),
        ("perWin", json!(1000.5)),
        ("perDraw", json!(0.125)),
        ("minPlayersForPlacements", json!(300)),
        (
            "placements",
            json!([{"from":1,"to":4,"points":1},{"from":4,"to":5,"points":1}]),
        ),
        ("placements", json!([{"from":0,"to":1,"points":1}])),
        ("placements", json!([{"from":2,"to":300,"points":1}])),
    ] {
        let mut r = initial_rules();
        r[k] = v;
        bad_rules.push(r);
    }
    for r in bad_rules {
        let (s, e) = app
            .post(
                "/api/points-tables",
                &admin,
                json!({ "gameId": null, "effectiveFrom": "2026-01-01", "rules": r }),
            )
            .await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{r}: {e}");
    }
    let (s, _) = app
        .post(
            "/api/points-tables",
            &admin,
            json!({ "gameId": null, "effectiveFrom": "2026-13-01", "rules": initial_rules() }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _) = app
        .post(
            "/api/points-tables",
            &admin,
            json!({ "gameId": 999, "effectiveFrom": "2026-01-01", "rules": initial_rules() }),
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Crear (rangos desordenados se ordenan).
    let mut rules = initial_rules();
    rules["placements"] = json!([{"from":2,"to":2,"points":4},{"from":1,"to":1,"points":8.25}]);
    let (s, t) = app
        .post(
            "/api/points-tables",
            &admin,
            json!({ "gameId": DIGIMON, "effectiveFrom": "2026-03-01", "rules": rules }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{t}");
    assert_eq!(t["gameName"], "Digimon");
    assert_eq!(t["createdBy"], "Admin");
    assert_eq!(t["inUse"], false);
    assert_eq!(t["rules"]["placements"][0]["from"], 1);
    assert_eq!(t["rules"]["placements"][0]["points"], 8.25);
    let digi = t["id"].as_i64().unwrap();

    // Duplicado (mismo juego y fecha) → 409; la general con la misma fecha sí.
    let (s, _) = app
        .post(
            "/api/points-tables",
            &admin,
            json!({ "gameId": DIGIMON, "effectiveFrom": "2026-03-01", "rules": initial_rules() }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, g2) = app
        .post(
            "/api/points-tables",
            &admin,
            json!({ "gameId": null, "effectiveFrom": "2026-03-01", "rules": simple_rules(2.0) }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{g2}");
    let g2 = g2["id"].as_i64().unwrap();

    // Orden: general primero (fecha ↓), luego por juego.
    let (_, list) = app.get("/api/points-tables", &admin).await;
    let ids: Vec<i64> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids, vec![g2, 1, digi]);

    // PATCH sin usar: se puede; con fecha duplicada → 409.
    let (s, p) = app
        .patch(
            &format!("/api/points-tables/{digi}"),
            &admin,
            json!({ "effectiveFrom": "2026-04-01", "rules": simple_rules(3.0) }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{p}");
    assert_eq!(p["effectiveFrom"], "2026-04-01");
    assert_eq!(p["rules"]["participation"], 3.0);
    let (s, _) = app
        .patch(
            &format!("/api/points-tables/{g2}"),
            &admin,
            json!({ "effectiveFrom": "2000-01-01" }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, _) = app.patch("/api/points-tables/999", &admin, json!({})).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Aplicable: por juego > general, por fecha.
    let applicable = |game: &str, date: &str| {
        let uri = format!("/api/points-tables/applicable?{game}date={date}");
        let app = &app;
        let admin = admin.clone();
        async move { app.get(&uri, &admin).await }
    };
    assert_eq!(applicable("gameId=1&", "2026-04-01").await.1["id"], digi);
    assert_eq!(applicable("gameId=1&", "2026-03-31").await.1["id"], g2);
    assert_eq!(applicable("gameId=2&", "2026-04-01").await.1["id"], g2);
    assert_eq!(applicable("", "2026-02-28").await.1["id"], 1);
    assert_eq!(applicable("", "1999-12-31").await.0, StatusCode::NOT_FOUND);
    assert_eq!(
        applicable("", "2026-02-30").await.0,
        StatusCode::UNPROCESSABLE_ENTITY
    );

    // DELETE sin usar.
    let (s, _) = app
        .delete(&format!("/api/points-tables/{digi}"), &admin)
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _) = app
        .delete(&format!("/api/points-tables/{g2}"), &admin)
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _) = app.delete("/api/points-tables/1", &admin).await;
    assert_eq!(s, StatusCode::CONFLICT, "última general");

    // Actividad.
    let (_, act) = app.get("/api/activity?limit=100", &admin).await;
    let actions: Vec<&str> = act["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["action"].as_str().unwrap())
        .collect();
    assert!(actions.contains(&"POINTS_TABLE_SAVED"));
    assert!(actions.contains(&"POINTS_TABLE_DELETED"));
}

// ---------------------------------------------------------------------------
// Cálculo de puntos
// ---------------------------------------------------------------------------

#[tokio::test]
async fn swiss_points_exact_with_bye_draws_and_multiplier() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;

    // 5 jugadores, 3 rondas: hay BYE en cada ronda. La primera inscripción
    // gana sus partidas; las demás partidas son empates (en cada ronda hay al
    // menos una sin ella).
    let mut results = Vec::new();
    for multiplier in [1.0, 2.0] {
        let t = app
            .tournament(
                &staff,
                DIGIMON,
                json!({ "rounds": 3, "pointsMultiplier": multiplier }),
            )
            .await;
        let (regs, _) = app.register_many(&staff, t, 5).await;
        let first = regs[0];
        let decide = move |p1: i64, p2: i64| {
            if p1.min(p2) == first {
                lower_wins(p1, p2)
            } else {
                "DRAW"
            }
        };
        app.start(&staff, t, json!({})).await;
        for r in 1..=3 {
            app.play_pending(&staff, t, decide).await;
            if r < 3 {
                app.next_round(&staff, t).await;
            }
        }
        // Antes de cerrar: sin puntos.
        let d = app.detail(&staff, t).await;
        assert!(ranking_points(&d).values().all(Option::is_none));
        assert!(d["tournament"]["pointsTableId"].is_null());

        let d = app.finish(&staff, t).await;
        assert_eq!(d["tournament"]["pointsTableId"], 1);
        let expected = expected_points(&d, &initial_rules(), multiplier);
        let got = ranking_points(&d);
        for (reg, exp) in &expected {
            assert_eq!(got[reg], Some(*exp), "inscripción {reg} (×{multiplier})");
        }
        results.push((t, d));
    }

    let (t1, d1) = &results[0];
    let (_, d2) = &results[1];
    let wd1 = wins_draws(d1);
    assert!(
        wd1.values().any(|&(_, d)| d > 0),
        "debe haber empates en la prueba"
    );

    // Detalle de conceptos de un jugador con BYE: la victoria del BYE cuenta.
    let rounds: Vec<Value> = d1["phases"][0]["rounds"].as_array().unwrap().clone();
    let bye_reg = rounds[0]["matches"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["result"] == "BYE")
        .unwrap()["p1"]
        .as_i64()
        .unwrap();
    let reg = d1["registrations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == bye_reg)
        .unwrap()
        .clone();
    let customer = reg["customerId"].as_i64().unwrap();
    let year: i32 = current_month()[..4].parse().unwrap();
    let cr = app.customer_ranking(&admin, customer, year).await;
    let entries: Vec<&Value> = cr["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["tournamentId"] == *t1)
        .collect();
    let wins = entries
        .iter()
        .find(|e| e["concept"] == "VICTORIAS")
        .expect("VICTORIAS");
    assert_eq!(wins["units"].as_i64().unwrap(), wd1[&bye_reg].0);
    assert!(wins["units"].as_i64().unwrap() >= 1);
    assert_eq!(cents(&wins["points"]), wd1[&bye_reg].0 * 100);
    let part = entries
        .iter()
        .find(|e| e["concept"] == "PARTICIPACION")
        .unwrap();
    assert_eq!(part["points"], 1);
    assert!(part["units"].is_null());
    assert_eq!(part["gameName"], "Digimon");
    assert_eq!(part["tournamentName"], "Semanal");
    assert_eq!(part["month"], current_month());
    let pos = reg["finalPosition"].as_i64().unwrap();
    if let Some(p) = entries.iter().find(|e| e["concept"] == "POSICION") {
        assert_eq!(p["units"], pos);
    }
    // El 1.º lugar recibe 10 por posición (5 inscritos ≥ 4).
    let winner = d1["registrations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["finalPosition"] == 1)
        .unwrap()
        .clone();
    let wcr = app
        .customer_ranking(&admin, winner["customerId"].as_i64().unwrap(), year)
        .await;
    let wpos = wcr["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["concept"] == "POSICION")
        .unwrap()
        .clone();
    assert_eq!(wpos["points"], 10);
    assert_eq!(wpos["units"], 1);

    // Con ×2 nadie queda en 0.
    for p in ranking_points(d2).values() {
        assert!(p.unwrap() > 0);
    }

    // Tabla usada → inUse; ya no se edita ni se borra.
    let (_, tables) = app.get("/api/points-tables", &admin).await;
    assert_eq!(tables[0]["inUse"], true);
    let (s, e) = app
        .patch(
            "/api/points-tables/1",
            &admin,
            json!({ "rules": simple_rules(1.0) }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(
        e["error"]["message"],
        "Ya se usó para calcular puntos; crea una nueva versión"
    );
    // Aunque haya otra general, la usada no se borra.
    app.post(
        "/api/points-tables",
        &admin,
        json!({ "gameId": null, "effectiveFrom": "2001-01-01", "rules": initial_rules() }),
    )
    .await;
    let (s, _) = app.delete("/api/points-tables/1", &admin).await;
    assert_eq!(s, StatusCode::CONFLICT);
}

#[tokio::test]
async fn multiplier_rounding_per_concept_with_game_table() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    // Tabla de Digimon con valores que obligan a redondear con ×1.5.
    let rules = json!({ "participation": 0.33, "perWin": 0.25, "perDraw": 0.25,
                        "placements": [{"from":1,"to":1,"points":0.05}],
                        "minPlayersForPlacements": 0 });
    let (s, table) = app
        .post(
            "/api/points-tables",
            &admin,
            json!({ "gameId": DIGIMON, "effectiveFrom": "2020-01-01", "rules": rules }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{table}");
    let customers = vec![
        app.customer(&staff, "A").await,
        app.customer(&staff, "B").await,
        app.customer(&staff, "C").await,
    ];
    let (_, d) = app
        .elim(
            &staff,
            DIGIMON,
            &customers,
            json!({ "pointsMultiplier": 1.5 }),
            None,
        )
        .await;
    assert_eq!(d["tournament"]["pointsTableId"], table["id"]);
    let pts = |c: i64| cents(&reg_of_customer(&d, c)["rankingPoints"]);
    // A (siembra 1): BYE + final ganada = 2 victorias, 1.º lugar.
    // participación 0.33×1.5 = 0.495 → 0.50; victorias 0.50×1.5 = 0.75;
    // posición 0.05×1.5 = 0.075 → 0.08.
    assert_eq!(pts(customers[0]), 50 + 75 + 8);
    // B (siembra 2): gana a C, pierde la final: 0.50 + 0.25×1.5 = 0.375 → 0.38.
    assert_eq!(pts(customers[1]), 50 + 38);
    // C: solo participación.
    assert_eq!(pts(customers[2]), 50);
}

#[tokio::test]
async fn elimination_bracket_wins_shared_positions_and_min_players() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let mut customers = Vec::new();
    for i in 0..8 {
        customers.push(app.customer(&staff, &format!("Elim {i}")).await);
    }
    let (_, d) = app.elim(&staff, POKEMON, &customers, json!({}), None).await;
    let positions: Vec<i64> = customers
        .iter()
        .map(|c| reg_of_customer(&d, *c)["finalPosition"].as_i64().unwrap())
        .collect();
    assert_eq!(positions, vec![1, 2, 3, 3, 5, 5, 5, 5]);
    let pts: Vec<i64> = customers
        .iter()
        .map(|c| cents(&reg_of_customer(&d, *c)["rankingPoints"]))
        .collect();
    // 1.º: 1 + 3 victorias + 10; 2.º: 1 + 2 + 7; 3.º (compartido): 1 + 1 + 5;
    // 5.º (compartido): 1 + 0 + 3.
    assert_eq!(
        pts,
        vec![1400, 1000, 700, 700, 400, 400, 400, 400],
        "{positions:?}"
    );
    let expected = expected_points(&d, &initial_rules(), 1.0);
    for (reg, p) in ranking_points(&d) {
        assert_eq!(p, Some(expected[&reg]));
    }

    // Menos inscritos que minPlayersForPlacements (3 < 4): sin posición.
    let small = vec![customers[0], customers[1], customers[2]];
    let (t, d) = app.elim(&staff, POKEMON, &small, json!({}), None).await;
    let year: i32 = current_month()[..4].parse().unwrap();
    let cr = app.customer_ranking(&admin, customers[0], year).await;
    assert!(
        cr["entries"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["tournamentId"] == t)
            .all(|e| e["concept"] != "POSICION")
    );
    // Siembra 1: BYE + final = 2 victorias.
    assert_eq!(
        cents(&reg_of_customer(&d, customers[0])["rankingPoints"]),
        300
    );
}

#[tokio::test]
async fn swiss_top_cut_counts_bracket_wins() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    let t = app
        .tournament(
            &staff,
            DIGIMON,
            json!({ "format": "SWISS_TOP", "rounds": 3, "topCut": 4 }),
        )
        .await;
    app.register_many(&staff, t, 8).await;
    app.start(&staff, t, json!({})).await;
    for r in 1..=3 {
        app.play_pending(&staff, t, lower_wins).await;
        if r < 3 {
            app.next_round(&staff, t).await;
        }
    }
    let (s, d) = app
        .post(&format!("/api/tournaments/{t}/top-cut"), &staff, json!({}))
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    app.play_bracket(&staff, t, |m| {
        lower_wins(m["p1"].as_i64().unwrap(), m["p2"].as_i64().unwrap())
    })
    .await;
    let d = app.finish(&staff, t).await;
    let wd = wins_draws(&d);
    let champion = d["registrations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["finalPosition"] == 1)
        .unwrap()
        .clone();
    // 3 victorias del suizo + 2 del top 4.
    assert_eq!(wd[&champion["id"].as_i64().unwrap()].0, 5);
    assert_eq!(cents(&champion["rankingPoints"]), 100 + 500 + 1000);
    let expected = expected_points(&d, &initial_rules(), 1.0);
    for (reg, p) in ranking_points(&d) {
        assert_eq!(p, Some(expected[&reg]));
    }
}

#[tokio::test]
async fn counts_for_ranking_reopen_and_cancel() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let customers = vec![
        app.customer(&staff, "A").await,
        app.customer(&staff, "B").await,
        app.customer(&staff, "C").await,
        app.customer(&staff, "D").await,
    ];
    let month = current_month();
    let month_q = format!("month={month}");

    // No cuenta para el ranking.
    let (t, d) = app
        .elim(
            &staff,
            DIGIMON,
            &customers,
            json!({ "countsForRanking": false }),
            None,
        )
        .await;
    assert_eq!(d["tournament"]["config"]["countsForRanking"], false);
    assert!(ranking_points(&d).values().all(Option::is_none));
    assert!(d["tournament"]["pointsTableId"].is_null());
    let r = app.ranking(&staff, &month_q).await;
    assert_eq!(r["rows"].as_array().unwrap().len(), 0);
    assert_eq!(r["tournamentsCount"], 0);
    let _ = t;

    // Cuenta: puntos; reabrir los borra; volver a cerrar los recalcula.
    let (t, d) = app.elim(&staff, DIGIMON, &customers, json!({}), None).await;
    let before = ranking_points(&d);
    assert!(before.values().all(Option::is_some));
    assert_eq!(app.ranking(&staff, &month_q).await["totalPlayers"], 4);

    let (s, d) = app
        .post(&format!("/api/tournaments/{t}/reopen"), &admin, json!({}))
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert!(ranking_points(&d).values().all(Option::is_none));
    assert!(d["tournament"]["pointsTableId"].is_null());
    let r = app.ranking(&staff, &month_q).await;
    assert_eq!(r["rows"].as_array().unwrap().len(), 0);
    // La tabla ya no está en uso.
    let (_, tables) = app.get("/api/points-tables", &admin).await;
    assert_eq!(tables[0]["inUse"], false);

    let d = app.finish(&staff, t).await;
    assert_eq!(ranking_points(&d), before);
    let r = app.ranking(&staff, &month_q).await;
    assert_eq!(r["tournamentsCount"], 1);

    // Cancelar (desde FINISHED) los borra.
    let (s, d) = app
        .post(
            &format!("/api/tournaments/{t}/cancel"),
            &admin,
            json!({ "reason": "Prueba" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert!(ranking_points(&d).values().all(Option::is_none));
    let r = app.ranking(&staff, &month_q).await;
    assert_eq!(r["rows"].as_array().unwrap().len(), 0);
    assert_eq!(r["tournamentsCount"], 0);
}

#[tokio::test]
async fn month_from_start_and_table_versions() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let customers = vec![
        app.customer(&staff, "A").await,
        app.customer(&staff, "B").await,
    ];
    // General nueva desde el 1 de junio y Digimon desde el 5 de junio.
    let (_, g) = app
        .post(
            "/api/points-tables",
            &admin,
            json!({ "gameId": null, "effectiveFrom": "2025-06-01", "rules": simple_rules(2.0) }),
        )
        .await;
    let (_, dg) = app
        .post(
            "/api/points-tables",
            &admin,
            json!({ "gameId": DIGIMON, "effectiveFrom": "2025-06-05", "rules": simple_rules(4.0) }),
        )
        .await;

    // Empezó el 31 de mayo a las 20:00 locales → mayo, tabla inicial.
    let (t1, d1) = app
        .elim(
            &staff,
            DIGIMON,
            &customers,
            json!({}),
            Some((2025, 5, 31, 20)),
        )
        .await;
    assert_eq!(d1["tournament"]["pointsTableId"], 1);
    // Digimon el 3 de junio → general de junio.
    let (_, d2) = app
        .elim(
            &staff,
            DIGIMON,
            &customers,
            json!({}),
            Some((2025, 6, 3, 18)),
        )
        .await;
    assert_eq!(d2["tournament"]["pointsTableId"], g["id"]);
    // Digimon el 10 de junio → la de Digimon; Pokémon el mismo día → general.
    let (_, d3) = app
        .elim(
            &staff,
            DIGIMON,
            &customers,
            json!({}),
            Some((2025, 6, 10, 18)),
        )
        .await;
    assert_eq!(d3["tournament"]["pointsTableId"], dg["id"]);
    let (_, d4) = app
        .elim(
            &staff,
            POKEMON,
            &customers,
            json!({}),
            Some((2025, 6, 10, 18)),
        )
        .await;
    assert_eq!(d4["tournament"]["pointsTableId"], g["id"]);

    let cr = app.customer_ranking(&admin, customers[1], 2025).await;
    let entries = cr["entries"].as_array().unwrap();
    let month_of =
        |t: i64| entries.iter().find(|e| e["tournamentId"] == t).unwrap()["month"].clone();
    assert_eq!(month_of(t1), "2025-05");
    // Puntos: mayo = 1 (participación inicial, 2 jugadores < 4); junio = 2 + 4 + 2.
    let r = app.ranking(&staff, "month=2025-05").await;
    assert_eq!(r["rows"][0]["points"], 2, "A: participación + victoria");
    let r = app.ranking(&staff, "month=2025-06").await;
    let b = r["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["customerId"] == customers[1])
        .unwrap()
        .clone();
    assert_eq!(b["points"], 8);
    assert_eq!(b["tournaments"], 3);
    let r = app.ranking(&staff, "month=2025-06&gameId=2").await;
    assert_eq!(r["rows"][0]["points"], 2);
    assert_eq!(r["tournamentsCount"], 1);

    // Meses con puntos (↓) + el actual.
    let (_, months) = app.get("/api/ranking/months", &staff).await;
    let months: Vec<String> = months
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m.as_str().unwrap().to_string())
        .collect();
    let mut expected = vec![
        current_month(),
        "2025-06".to_string(),
        "2025-05".to_string(),
    ];
    expected.dedup();
    assert_eq!(months, expected);

    // Recalcular junio tras crear una general con fecha pasada: Pokémon usa la
    // nueva; los ajustes no se tocan.
    let adj = app.adjust(&admin, customers[1], None, "2025-06", 1.5).await;
    let (s, g3) = app
        .post(
            "/api/points-tables",
            &admin,
            json!({ "gameId": null, "effectiveFrom": "2025-06-02", "rules": simple_rules(6.0) }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    let (s, rc) = app
        .post(
            "/api/ranking/recalculate",
            &admin,
            json!({ "month": "2025-06" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{rc}");
    assert_eq!(rc["tournaments"], 3);
    assert_eq!(
        rc["entries"], 6,
        "2 jugadores × 3 torneos, solo participación"
    );
    let r = app.ranking(&staff, "month=2025-06").await;
    let b = r["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["customerId"] == customers[1])
        .unwrap()
        .clone();
    // 6 (junio 3, general nueva) + 4 (Digimon) + 6 (Pokémon, general nueva) + 1.5.
    assert_eq!(b["points"], 17.5);
    let (_, d4b) = app
        .get(
            &format!("/api/tournaments/{}", d4["tournament"]["id"]),
            &staff,
        )
        .await;
    assert_eq!(d4b["tournament"]["pointsTableId"], g3["id"]);
    // El ajuste sigue.
    let cr = app.customer_ranking(&admin, customers[1], 2025).await;
    assert!(
        cr["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["id"] == adj["id"])
    );
    // La tabla de junio 1 ya no se usa: se puede editar.
    let (s, _) = app
        .patch(
            &format!("/api/points-tables/{}", g["id"]),
            &admin,
            json!({ "rules": simple_rules(2.5) }),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = app
        .post(
            "/api/ranking/recalculate",
            &admin,
            json!({ "month": "2025-13" }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
}

// ---------------------------------------------------------------------------
// Top, ajustes, historial y dashboard
// ---------------------------------------------------------------------------

#[tokio::test]
async fn ranking_top_ties_ranges_and_adjustments() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let ana = app.customer(&staff, "Ana").await;
    let beto = app.customer(&staff, "Beto").await;
    let carla = app.customer(&staff, "Carla").await;
    let dani = app.customer(&staff, "Dani").await;
    let m = "2026-02";
    app.adjust(&admin, ana, Some(DIGIMON), m, 10.0).await;
    app.adjust(&admin, beto, Some(DIGIMON), m, 5.0).await;
    app.adjust(&admin, beto, Some(POKEMON), m, 2.0).await;
    app.adjust(&admin, carla, None, m, 7.0).await;
    app.adjust(&admin, dani, Some(POKEMON), m, 4.0).await;
    let neg = app.adjust(&admin, dani, Some(POKEMON), m, -1.0).await;
    assert_eq!(neg["points"], -1);
    assert_eq!(neg["concept"], "AJUSTE");
    assert_eq!(neg["note"], "Ajuste de prueba");
    assert_eq!(neg["userName"], "Admin");
    assert_eq!(neg["gameName"], "Pokémon");
    assert!(neg["tournamentId"].is_null());

    // General: Ana 10, Beto 7, Carla 7, Dani 3 → 1, 2, 2, 4.
    let r = app.ranking(&staff, &format!("month={m}")).await;
    let rows = r["rows"].as_array().unwrap();
    let summary: Vec<(i64, i64, i64)> = rows
        .iter()
        .map(|x| {
            (
                x["rank"].as_i64().unwrap(),
                x["customerId"].as_i64().unwrap(),
                cents(&x["points"]),
            )
        })
        .collect();
    assert_eq!(
        summary,
        vec![
            (1, ana, 1000),
            (2, beto, 700),
            (2, carla, 700),
            (4, dani, 300)
        ]
    );
    assert_eq!(r["from"], m);
    assert_eq!(r["to"], m);
    assert!(r["gameId"].is_null());
    assert_eq!(r["totalPlayers"], 4);
    assert_eq!(r["tournamentsCount"], 0);
    assert_eq!(rows[0]["displayName"], "Ana");
    assert_eq!(rows[0]["tournaments"], 0);
    assert!(rows[0]["bestPosition"].is_null());
    assert_eq!(rows[0]["hasPhoto"], false);

    // Por juego: el ajuste general de Carla no cuenta.
    let r = app.ranking(&staff, &format!("month={m}&gameId=2")).await;
    let ids: Vec<i64> = r["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["customerId"].as_i64().unwrap())
        .collect();
    assert_eq!(ids, vec![dani, beto]);
    assert_eq!(r["gameId"], 2);
    let r = app
        .ranking(&staff, &format!("month={m}&gameId=1&limit=1"))
        .await;
    assert_eq!(r["rows"].as_array().unwrap().len(), 1);
    assert_eq!(r["totalPlayers"], 2);
    let (s, _) = app.get("/api/ranking?gameId=99", &staff).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Rango de meses.
    app.adjust(&admin, carla, None, "2026-04", 5.0).await;
    app.adjust(&admin, dani, None, "2025-12", 100.0).await;
    let r = app.ranking(&staff, "month=2026-01&to=2026-04").await;
    assert_eq!(r["rows"][0]["customerId"], carla);
    assert_eq!(r["rows"][0]["points"], 12);
    let r = app.ranking(&staff, "month=2025-05&to=2026-04").await;
    assert_eq!(r["rows"][0]["customerId"], dani, "12 meses incluidos");
    for bad in [
        "month=2026-04&to=2026-01",
        "month=2025-04&to=2026-04",
        "month=2026-1",
        "month=2026-02&to=x",
    ] {
        let (s, e) = app.get(&format!("/api/ranking?{bad}"), &staff).await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {e}");
        assert_eq!(code(&e), "VALIDATION");
    }

    // Validación de ajustes.
    for body in [
        json!({ "customerId": ana, "gameId": null, "month": m, "points": 0, "note": "abc" }),
        json!({ "customerId": ana, "gameId": null, "month": m, "points": 1000.5, "note": "abc" }),
        json!({ "customerId": ana, "gameId": null, "month": m, "points": 1.234, "note": "abc" }),
        json!({ "customerId": ana, "gameId": null, "month": m, "points": 1, "note": "ab" }),
        json!({ "customerId": ana, "gameId": null, "month": "2026-00", "points": 1, "note": "abc" }),
    ] {
        let (s, e) = app.post("/api/ranking/adjustments", &admin, body).await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{e}");
    }
    let (s, _) = app
        .post(
            "/api/ranking/adjustments",
            &admin,
            json!({ "customerId": 999, "gameId": null, "month": m, "points": 1, "note": "abc" }),
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = app
        .post(
            "/api/ranking/adjustments",
            &admin,
            json!({ "customerId": ana, "gameId": 99, "month": m, "points": 1, "note": "abc" }),
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, e) = app
        .post(
            "/api/ranking/adjustments",
            &admin,
            json!({ "customerId": ana, "month": m, "points": -1000, "note": "Sanción" }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{e}");
    assert!(e["gameId"].is_null());

    // Borrar ajustes.
    let (s, _) = app
        .delete(&format!("/api/ranking/adjustments/{}", e["id"]), &admin)
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _) = app
        .delete(&format!("/api/ranking/adjustments/{}", neg["id"]), &admin)
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _) = app
        .delete(&format!("/api/ranking/adjustments/{}", neg["id"]), &admin)
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let r = app.ranking(&staff, &format!("month={m}&gameId=2")).await;
    assert_eq!(r["rows"][0]["points"], 4);

    // Un punto de torneo no se borra como ajuste.
    let customers = vec![ana, beto];
    let (t, _) = app.elim(&staff, DIGIMON, &customers, json!({}), None).await;
    let year: i32 = current_month()[..4].parse().unwrap();
    let cr = app.customer_ranking(&admin, ana, year).await;
    let entry = cr["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["tournamentId"] == t)
        .unwrap()
        .clone();
    let (s, _) = app
        .delete(&format!("/api/ranking/adjustments/{}", entry["id"]), &admin)
        .await;
    assert_eq!(s, StatusCode::CONFLICT);

    let (_, act) = app.get("/api/activity?limit=200", &admin).await;
    let actions: Vec<&str> = act["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["action"].as_str().unwrap())
        .collect();
    assert!(actions.contains(&"RANKING_ADJUSTED"));
    assert!(actions.contains(&"RANKING_ADJUSTMENT_DELETED"));
}

#[tokio::test]
async fn ranking_stats_customer_history_and_dashboard() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let names = ["Uno", "Dos", "Tres", "Cuatro", "Cinco", "Seis"];
    let mut c = Vec::new();
    for n in names {
        c.push(app.customer(&staff, n).await);
    }
    let month = current_month();
    let year: i32 = month[..4].parse().unwrap();

    // Digimon: 4 jugadores (Uno 1.º, Dos 2.º, Tres y Cuatro 3.º).
    let (_, d1) = app.elim(&staff, DIGIMON, &c[..4], json!({}), None).await;
    // Pokémon: Dos gana a Uno.
    let (_, _d2) = app
        .elim(&staff, POKEMON, &[c[1], c[0]], json!({}), None)
        .await;
    // Un empate en un suizo de Digimon con Cinco y Seis.
    let t3 = app
        .tournament(&staff, DIGIMON, json!({ "rounds": 1 }))
        .await;
    app.register(&staff, t3, c[4]).await;
    app.register(&staff, t3, c[5]).await;
    app.start(&staff, t3, json!({})).await;
    app.play_pending(&staff, t3, |_, _| "DRAW").await;
    app.finish(&staff, t3).await;

    // Uno: Digimon 1 + 2 + 10 = 13, Pokémon 1 → 14. Dos: Digimon 1 + 1 + 7 = 9,
    // Pokémon 1 + 1 = 2 → 11. Tres/Cuatro: 1 + 0 + 5 = 6. Cinco/Seis: 1 + 0.5.
    let r = app.ranking(&staff, &format!("month={month}")).await;
    let rows = r["rows"].as_array().unwrap();
    let get = |id: i64| rows.iter().find(|x| x["customerId"] == id).unwrap().clone();
    assert_eq!(r["tournamentsCount"], 3);
    assert_eq!(r["totalPlayers"], 6);
    let uno = get(c[0]);
    assert_eq!(uno["rank"], 1);
    assert_eq!(uno["points"], 14);
    assert_eq!(uno["tournaments"], 2);
    assert_eq!(uno["wins"], 2);
    assert_eq!(uno["losses"], 1);
    assert_eq!(uno["draws"], 0);
    assert_eq!(uno["bestPosition"], 1);
    assert_eq!(uno["podiums"], 2);
    let dos = get(c[1]);
    assert_eq!(dos["rank"], 2);
    assert_eq!(dos["points"], 11);
    assert_eq!(dos["wins"], 2);
    assert_eq!(dos["losses"], 1);
    let tres = get(c[2]);
    let cuatro = get(c[3]);
    assert_eq!(
        (tres["rank"].clone(), cuatro["rank"].clone()),
        (json!(3), json!(3))
    );
    assert_eq!(tres["bestPosition"], 3);
    assert_eq!(tres["podiums"], 1);
    // Empate: ordenados por nombre (Cuatro antes que Tres).
    let pos = |id: i64| rows.iter().position(|x| x["customerId"] == id).unwrap();
    assert!(pos(c[3]) < pos(c[2]));
    let cinco = get(c[4]);
    assert_eq!(cinco["points"], 1.5);
    assert_eq!(cinco["draws"], 1);
    assert_eq!(cinco["rank"], 5);
    assert_eq!(get(c[5])["rank"], 5);

    // Por juego: en Pokémon Dos es 1.º y solo cuenta ese torneo.
    let r = app
        .ranking(&staff, &format!("month={month}&gameId={POKEMON}"))
        .await;
    assert_eq!(r["rows"][0]["customerId"], c[1]);
    assert_eq!(r["rows"][0]["tournaments"], 1);
    assert_eq!(r["rows"][0]["wins"], 1);
    assert_eq!(r["tournamentsCount"], 1);

    // Sin mes = mes actual.
    let r = app.ranking(&staff, "").await;
    assert_eq!(r["from"], month);
    assert_eq!(r["rows"].as_array().unwrap().len(), 6);

    // Historial del cliente con posiciones por mes.
    app.adjust(&admin, c[1], Some(POKEMON), "2026-01", 3.0)
        .await;
    app.adjust(&admin, c[0], Some(POKEMON), "2026-01", 5.0)
        .await;
    let cr = app.customer_ranking(&staff, c[1], year).await;
    assert_eq!(cr["year"], year);
    let months = cr["months"].as_array().unwrap();
    let cur = months.iter().find(|m| m["month"] == month).unwrap();
    assert_eq!(cur["general"]["points"], 11);
    assert_eq!(cur["general"]["rank"], 2);
    let by_game = cur["byGame"].as_array().unwrap();
    assert_eq!(by_game.len(), 2);
    assert_eq!(by_game[0]["gameId"], DIGIMON);
    assert_eq!(by_game[0]["rank"], 2);
    assert_eq!(by_game[0]["points"], 9);
    assert_eq!(by_game[1]["gameName"], "Pokémon");
    assert_eq!(by_game[1]["gameColor"], "#FFCB05");
    assert_eq!(by_game[1]["rank"], 1);
    if year == 2026 && month != "2026-01" {
        assert_eq!(months.len(), 2);
        assert_eq!(months[0]["month"], month, "del más reciente al más antiguo");
        let jan = &months[1];
        assert_eq!(jan["general"]["rank"], 2);
        assert_eq!(jan["byGame"][0]["rank"], 2);
    }
    let entries = cr["entries"].as_array().unwrap();
    assert!(!entries.is_empty());
    let months_seq: Vec<&str> = entries
        .iter()
        .map(|e| e["month"].as_str().unwrap())
        .collect();
    let mut sorted = months_seq.clone();
    sorted.sort_by(|a, b| b.cmp(a));
    assert_eq!(months_seq, sorted);
    // Otro año: vacío.
    let cr = app.customer_ranking(&staff, c[1], 2001).await;
    assert_eq!(cr["months"].as_array().unwrap().len(), 0);
    assert_eq!(cr["entries"].as_array().unwrap().len(), 0);
    let (s, _) = app.get("/api/customers/999/ranking", &staff).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = app
        .get(&format!("/api/customers/{}/ranking?year=20x", c[0]), &staff)
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);

    // Dashboard: top 5 general del mes actual.
    let (s, dash) = app.get("/api/dashboard", &staff).await;
    assert_eq!(s, StatusCode::OK, "{dash}");
    assert_eq!(dash["ranking"]["month"], month);
    let top = dash["ranking"]["top"].as_array().unwrap();
    assert_eq!(top.len(), 5);
    assert_eq!(top[0]["customerId"], c[0]);
    assert_eq!(top[0]["points"], 14);

    // rankingPoints en el detalle del torneo de Digimon.
    assert_eq!(reg_of_customer(&d1, c[0])["rankingPoints"], 13);
    let _ = NaiveDate::from_ymd_opt(2026, 1, 1);
}

// ---------------------------------------------------------------------------
// Desempate directo (Bandai) y recálculo de torneos terminados
// ---------------------------------------------------------------------------

#[tokio::test]
async fn bandai_cuatro_jugadores_directo_y_recalculo() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    let t = app
        .tournament(&staff, DIGIMON, json!({ "rounds": 3, "bestOf": 3 }))
        .await;
    let d = app.detail(&staff, t).await;
    assert_eq!(
        d["tournament"]["config"]["tiebreak"]["order"],
        json!(["OMW", "OOMW", "HEAD_TO_HEAD"])
    );
    let (regs, _) = app.register_many(&staff, t, 4).await;
    let (a, b, c, dd) = (regs[0], regs[1], regs[2], regs[3]);
    // Todos contra todos en 3 rondas: A 2-1, B 2-1 (le ganó a A), C 1-2 (le
    // ganó a D), D 1-2.
    let wins = [(a, c), (a, dd), (b, a), (b, c), (dd, b), (c, dd)];
    let decide = move |p1: i64, p2: i64| {
        if wins.contains(&(p1, p2)) {
            "P1_WIN"
        } else {
            assert!(wins.contains(&(p2, p1)), "pareo inesperado {p1} vs {p2}");
            "P2_WIN"
        }
    };
    app.start(&staff, t, json!({})).await;
    for r in 1..=3 {
        app.play_pending(&staff, t, decide).await;
        if r < 3 {
            app.next_round(&staff, t).await;
        }
    }
    let positions = |d: &Value| -> Vec<(i64, i64)> {
        [b, a, c, dd]
            .iter()
            .map(|&id| {
                let r = d["registrations"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|r| r["id"] == id)
                    .unwrap();
                (id, r["finalPosition"].as_i64().unwrap())
            })
            .collect()
    };
    let d = app.finish(&staff, t).await;
    assert_eq!(positions(&d), vec![(b, 1), (a, 2), (c, 3), (dd, 4)]);
    // Ranking: 1 + victorias + lugar (10, 7, 5, 5).
    let pts = ranking_points(&d);
    assert_eq!(pts[&b], Some(1300));
    assert_eq!(pts[&a], Some(1000));
    assert_eq!(pts[&c], Some(700));
    assert_eq!(pts[&dd], Some(700));

    // Torneo terminado con la versión anterior: desempate sin "Directo",
    // posiciones compartidas 1, 1, 3, 3 y puntos de ranking de esas posiciones.
    let id = t.to_string();
    app.sql(
        "UPDATE torneos SET config = json_set(config, '$.tiebreak.order', json('[\"OMW\",\"OOMW\"]')) WHERE id = ?",
        &[&id],
    )
    .await;
    app.sql(
        "UPDATE inscripciones SET posicion_final = CASE WHEN id IN (?, ?) THEN 1 ELSE 3 END WHERE torneo_id = ?",
        &[&a.to_string(), &b.to_string(), &id],
    )
    .await;
    app.sql(
        "UPDATE puntos_ranking SET puntos_c = puntos_c + 300 WHERE torneo_id = ? AND concepto = 'POSICION' AND puntos_c = 700",
        &[&id],
    )
    .await;
    // Lo que hace la migración 0009 al actualizar.
    let pool = app.state.db.pool().await;
    let migration = include_str!("../migrations/0009_desempate_directo_bandai.sql");
    let dml = &migration[migration.find("INSERT INTO torneos_recalcular").unwrap()..];
    sqlx::raw_sql(dml).execute(&pool).await.unwrap();
    tcg_store_manager_lib::tournaments::fixups::run_pending(&pool).await;

    let d = app.detail(&staff, t).await;
    assert_eq!(
        d["tournament"]["config"]["tiebreak"]["order"],
        json!(["OMW", "OOMW", "HEAD_TO_HEAD"])
    );
    assert_eq!(positions(&d), vec![(b, 1), (a, 2), (c, 3), (dd, 4)]);
    let pts = ranking_points(&d);
    assert_eq!(pts[&b], Some(1300));
    assert_eq!(pts[&a], Some(1000));
    let pending: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM torneos_recalcular")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(pending, 0);
}
