//! Pruebas de integración de la fase 7 (secciones A y B de docs/FASE7.md):
//! metajuego, asistencia, arquetipos, filtro de fechas de la lista, series
//! semanales y calendario público.

use std::collections::HashMap;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Method, Request, StatusCode, header},
};
use chrono::{Duration, Local, NaiveDate, TimeZone, Utc};
use serde_json::{Value, json};
use tcg_store_manager_lib::{AppState, build_router};
use tempfile::TempDir;
use tower::ServiceExt;

// ---------------------------------------------------------------------------
// Helpers (adaptados de tests/fase5.rs)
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

    async fn ok(&self, uri: &str, token: &str) -> Value {
        let (s, v) = self.get(uri, token).await;
        assert_eq!(s, StatusCode::OK, "{uri}: {v}");
        v
    }

    async fn sql(&self, query: &str, args: &[&str]) {
        let pool = self.state.db.pool().await;
        let mut q = sqlx::query(query);
        for a in args {
            q = q.bind(*a);
        }
        q.execute(&pool).await.unwrap();
    }

    async fn count_tournaments(&self) -> i64 {
        let pool = self.state.db.pool().await;
        sqlx::query_scalar("SELECT COUNT(*) FROM torneos")
            .fetch_one(&pool)
            .await
            .unwrap()
    }

    /// Setup inicial: (token admin, token staff, token pantalla).
    async fn setup(&self) -> (String, String, String) {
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
        let mut tokens = Vec::new();
        for (name, role) in [("Caja", "STAFF"), ("TV", "PANTALLA")] {
            let (s, user) = self
                .post(
                    "/api/users",
                    &admin,
                    json!({ "name": name, "role": role, "pin": "5678" }),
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
            tokens.push(body["token"].as_str().unwrap().to_string());
        }
        let tv = tokens.pop().unwrap();
        let staff = tokens.pop().unwrap();
        (admin, staff, tv)
    }

    async fn customer(&self, token: &str, name: &str) -> i64 {
        let (s, c) = self
            .post("/api/customers", token, json!({ "name": name }))
            .await;
        assert_eq!(s, StatusCode::CREATED, "{c}");
        c["id"].as_i64().unwrap()
    }

    async fn tournament_at(&self, token: &str, game: i64, at: &str, config: Value) -> i64 {
        let (s, d) = self
            .post(
                "/api/tournaments",
                token,
                json!({ "name": "Semanal", "gameId": game, "scheduledAt": at, "config": config }),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{d}");
        d["tournament"]["id"].as_i64().unwrap()
    }

    async fn tournament(&self, token: &str, game: i64, config: Value) -> i64 {
        self.tournament_at(token, game, "2030-01-01T18:00:00Z", config)
            .await
    }

    async fn register(&self, token: &str, t: i64, customer: i64, deck: Option<&str>) -> i64 {
        let (s, r) = self
            .post(
                &format!("/api/tournaments/{t}/registrations"),
                token,
                json!({ "customerId": customer, "chargeFee": false, "deck": deck }),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{r}");
        r["id"].as_i64().unwrap()
    }

    async fn detail(&self, token: &str, t: i64) -> Value {
        self.ok(&format!("/api/tournaments/{t}"), token).await
    }

    async fn start(&self, token: &str, t: i64, body: Value) {
        let (s, d) = self
            .post(&format!("/api/tournaments/{t}/start"), token, body)
            .await;
        assert_eq!(s, StatusCode::OK, "{d}");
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

    async fn play_bracket(&self, token: &str, t: i64, order: &HashMap<i64, usize>) {
        loop {
            let d = self.detail(token, t).await;
            let Some(m) = playable(&d).into_iter().next() else {
                return;
            };
            let (a, b) = (m["p1"].as_i64().unwrap(), m["p2"].as_i64().unwrap());
            let result = if order[&a] < order[&b] {
                "P1_WIN"
            } else {
                "P2_WIN"
            };
            let (s, r) = self
                .put(
                    &format!("/api/tournaments/{t}/bracket/matches/{}", m["id"]),
                    token,
                    json!({ "result": result }),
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

    /// Eliminación directa con siembra manual (gana la siembra mejor).
    async fn elim(&self, token: &str, game: i64, players: &[(i64, Option<&str>)]) -> i64 {
        let t = self
            .tournament(
                token,
                game,
                json!({ "format": "SINGLE_ELIM", "seeding": "MANUAL", "thirdPlaceMatch": false }),
            )
            .await;
        let mut regs = Vec::new();
        for (c, deck) in players {
            regs.push(self.register(token, t, *c, *deck).await);
        }
        self.start(token, t, json!({ "seedOrder": regs })).await;
        let order: HashMap<i64, usize> = regs.iter().enumerate().map(|(i, r)| (*r, i)).collect();
        self.play_bracket(token, t, &order).await;
        self.finish(token, t).await;
        t
    }

    /// Fija `iniciado_en` (y `programado_para`) a las 18:00 locales de `date`.
    async fn set_date_local(&self, t: i64, date: NaiveDate) {
        let iso = local_iso(date, 18);
        self.sql(
            "UPDATE torneos SET iniciado_en = ?, programado_para = ? WHERE id = ?",
            &[&iso, &iso, &t.to_string()],
        )
        .await;
    }
}

fn local_iso(date: NaiveDate, hour: u32) -> String {
    Local
        .from_local_datetime(&date.and_hms_opt(hour, 0, 0).unwrap())
        .earliest()
        .unwrap()
        .with_timezone(&Utc)
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn code(body: &Value) -> &str {
    body["error"]["code"].as_str().unwrap_or_default()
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

fn archetype<'a>(m: &'a Value, name: &str) -> &'a Value {
    m["archetypes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["name"] == name)
        .unwrap_or_else(|| panic!("falta el arquetipo {name}: {m}"))
}

fn approx(v: &Value, expected: f64) {
    let got = v.as_f64().unwrap();
    assert!((got - expected).abs() < 1e-3, "{got} ≠ {expected}");
}

struct Scenario {
    customers: Vec<i64>,
    old_date: NaiveDate,
}

/// Torneos de Digimon para las estadísticas:
/// - A: todos contra todos de 5 (c1 "Blue Flare", c2 "  blue   FLARE ",
///   c3 "Jesmon", c4 "Jésmon", c5 sin mazo). Gana el id menor salvo c2–c3,
///   que empatan. Con 5 jugadores cada uno tiene un BYE (no cuenta).
/// - B: eliminación de 4 (c1 "Blue Flare", c3 "Jesmon", c6 "Imperialdramon",
///   c5 sin mazo); gana la mejor siembra.
/// - C: eliminación de 2 hace 400 días (c1 "Lost Box", c2 "Numemon").
/// - D: todos contra todos de 2 en curso (c7 "Numemon", c8 sin mazo).
async fn scenario(app: &TestApp, staff: &str) -> Scenario {
    let mut customers = Vec::new();
    for i in 1..=8 {
        customers.push(app.customer(staff, &format!("Jugador {i}")).await);
    }
    let c = |i: usize| customers[i - 1];

    // A
    let a = app
        .tournament(
            staff,
            DIGIMON,
            json!({ "format": "ROUND_ROBIN", "allowDraws": true }),
        )
        .await;
    let decks = [
        Some("Blue Flare"),
        Some("  blue   FLARE "),
        Some("Jesmon"),
        Some("Jésmon"),
        None,
    ];
    let mut regs = Vec::new();
    for (i, deck) in decks.iter().enumerate() {
        regs.push(app.register(staff, a, c(i + 1), *deck).await);
    }
    app.start(staff, a, json!({})).await;
    let (r2, r3) = (regs[1], regs[2]);
    app.play_pending(staff, a, |p1, p2| {
        if (p1 == r2 && p2 == r3) || (p1 == r3 && p2 == r2) {
            "DRAW"
        } else if p1 < p2 {
            "P1_WIN"
        } else {
            "P2_WIN"
        }
    })
    .await;
    app.finish(staff, a).await;

    // B
    app.elim(
        staff,
        DIGIMON,
        &[
            (c(1), Some("Blue Flare")),
            (c(3), Some("Jesmon")),
            (c(6), Some("Imperialdramon")),
            (c(5), None),
        ],
    )
    .await;

    // C (fuera del rango por defecto)
    let old_date = Local::now().date_naive() - Duration::days(400);
    let t = app
        .elim(
            staff,
            DIGIMON,
            &[(c(1), Some("Lost Box")), (c(2), Some("Numemon"))],
        )
        .await;
    app.set_date_local(t, old_date).await;

    // D (en curso)
    let d = app
        .tournament(staff, DIGIMON, json!({ "format": "ROUND_ROBIN" }))
        .await;
    app.register(staff, d, c(7), Some("Numemon")).await;
    app.register(staff, d, c(8), None).await;
    app.start(staff, d, json!({})).await;

    Scenario {
        customers,
        old_date,
    }
}

// ---------------------------------------------------------------------------
// A. Metajuego
// ---------------------------------------------------------------------------

#[tokio::test]
async fn metagame_archetypes_winrate_and_matchups() {
    let app = TestApp::new().await;
    let (_admin, staff, tv) = app.setup().await;
    let sc = scenario(&app, &staff).await;

    let m = app
        .ok(&format!("/api/stats/metagame?gameId={DIGIMON}"), &staff)
        .await;
    assert_eq!(m["gameId"], DIGIMON);
    let today = Local::now().date_naive();
    assert_eq!(m["to"], today.format("%Y-%m-%d").to_string());
    assert_eq!(
        m["from"],
        (today - Duration::days(89)).format("%Y-%m-%d").to_string()
    );
    assert_eq!(m["tournaments"], 2, "{m}");
    assert_eq!(m["registrations"], 9);
    assert_eq!(m["withDeck"], 7);

    let names: Vec<&str> = m["archetypes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["name"].as_str().unwrap())
        .collect();
    // Normalizados: la variante más usada; orden players ↓, winRate ↓.
    assert_eq!(names, vec!["Blue Flare", "Jesmon", "Imperialdramon"]);

    let bf = archetype(&m, "Blue Flare");
    assert_eq!(bf["players"], 3);
    approx(&bf["share"], 3.0 / 7.0);
    // A: c1 4V; c2 2V 1D 1E (el BYE no cuenta). B: c1 2V.
    assert_eq!(
        (&bf["wins"], &bf["losses"], &bf["draws"]),
        (&json!(8), &json!(1), &json!(1))
    );
    approx(&bf["winRate"], 0.8);
    assert_eq!(bf["tournamentWins"], 2);
    assert_eq!(bf["top4"], 3);

    let js = archetype(&m, "Jesmon");
    assert_eq!(js["players"], 3);
    // A: c3 2V 1D 1E; c4 1V 3D. B: c3 1V 1D.
    assert_eq!(
        (&js["wins"], &js["losses"], &js["draws"]),
        (&json!(4), &json!(5), &json!(1))
    );
    approx(&js["winRate"], 0.4);
    assert_eq!(js["tournamentWins"], 0);
    assert_eq!(js["top4"], 3);

    let imp = archetype(&m, "Imperialdramon");
    assert_eq!(imp["players"], 1);
    approx(&imp["share"], 1.0 / 7.0);
    assert_eq!((&imp["wins"], &imp["losses"]), (&json!(0), &json!(1)));
    approx(&imp["winRate"], 0.0);

    // Enfrentamientos: a < b alfabético, sin espejos.
    assert_eq!(
        m["matchups"],
        json!([
            { "a": "Blue Flare", "b": "Jesmon", "wins": 4, "losses": 0, "draws": 1 },
            { "a": "Imperialdramon", "b": "Jesmon", "wins": 0, "losses": 1, "draws": 0 },
        ])
    );

    // En curso solo con includeRunning.
    let m2 = app
        .ok(
            &format!("/api/stats/metagame?gameId={DIGIMON}&includeRunning=true"),
            &staff,
        )
        .await;
    assert_eq!(m2["tournaments"], 3);
    assert_eq!(m2["registrations"], 11);
    assert_eq!(archetype(&m2, "Numemon")["players"], 1);

    // Filtro from/to: solo el torneo viejo.
    let day = sc.old_date.format("%Y-%m-%d").to_string();
    let m3 = app
        .ok(
            &format!("/api/stats/metagame?gameId={DIGIMON}&from={day}&to={day}"),
            &staff,
        )
        .await;
    assert_eq!(m3["tournaments"], 1);
    assert_eq!(m3["registrations"], 2);
    assert_eq!(archetype(&m3, "Lost Box")["wins"], 1);
    assert_eq!(archetype(&m3, "Lost Box")["tournamentWins"], 1);
    assert_eq!(
        m3["matchups"],
        json!([{ "a": "Lost Box", "b": "Numemon", "wins": 1, "losses": 0, "draws": 0 }])
    );

    // Otro juego: vacío.
    let p = app
        .ok(&format!("/api/stats/metagame?gameId={POKEMON}"), &staff)
        .await;
    assert_eq!(p["tournaments"], 0);
    assert_eq!(p["archetypes"], json!([]));

    // Validaciones y permisos.
    let (s, b) = app.get("/api/stats/metagame", &staff).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    let (s, b) = app
        .get(
            &format!("/api/stats/metagame?gameId={DIGIMON}&from=2026-02-01&to=2026-01-01"),
            &staff,
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    let (s, _) = app
        .get(
            &format!("/api/stats/metagame?gameId={DIGIMON}&from=31-01-2026"),
            &staff,
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, b) = app.get("/api/stats/metagame?gameId=999", &staff).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "{b}");
    let (s, b) = app
        .get(&format!("/api/stats/metagame?gameId={DIGIMON}"), &tv)
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{b}");
    let (s, _) = app
        .call(Method::GET, "/api/stats/metagame?gameId=1", None, None)
        .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let _ = sc.customers;
}

// ---------------------------------------------------------------------------
// A. Asistencia
// ---------------------------------------------------------------------------

#[tokio::test]
async fn attendance_months_weekdays_new_players() {
    let app = TestApp::new().await;
    let (admin, staff, tv) = app.setup().await;
    let sc = scenario(&app, &staff).await;
    let c = |i: usize| sc.customers[i - 1];
    let month = Local::now().format("%Y-%m").to_string();

    let a = app.ok("/api/stats/attendance", &staff).await;
    let months = a["byMonth"].as_array().unwrap();
    // Últimos 12 meses, con los vacíos.
    assert_eq!(months.len(), 12, "{a}");
    let cur = months.last().unwrap();
    assert_eq!(cur["month"], month);
    // A, B y D (RUNNING cuenta para la asistencia).
    assert_eq!(cur["tournaments"], 3, "{cur}");
    assert_eq!(cur["registrations"], 11);
    assert_eq!(cur["uniquePlayers"], 8);
    // c1 y c2 ya habían jugado hace 400 días.
    assert_eq!(cur["newPlayers"], 6);
    assert!(months[..11].iter().all(|m| m["tournaments"] == 0));

    let weekdays = a["byWeekday"].as_array().unwrap();
    assert_eq!(weekdays.len(), 7);
    let wd = chrono::Datelike::weekday(&Local::now().date_naive()).num_days_from_sunday();
    let today = &weekdays[wd as usize];
    assert_eq!(today["weekday"], wd);
    assert_eq!(today["tournaments"], 3);
    approx(&today["avgPlayers"], 3.67);

    let top = a["topPlayers"].as_array().unwrap();
    assert_eq!(top.len(), 8);
    let top3: Vec<i64> = top[..3]
        .iter()
        .map(|p| p["customerId"].as_i64().unwrap())
        .collect();
    assert_eq!(top3, vec![c(1), c(3), c(5)]);
    assert_eq!(top[0]["tournaments"], 2);
    assert_eq!(top[0]["displayName"], "Jugador 1");

    // Filtro from/to: solo el torneo viejo, sus 2 jugadores son nuevos.
    let day = sc.old_date.format("%Y-%m-%d").to_string();
    let old = app
        .ok(
            &format!("/api/stats/attendance?from={day}&to={day}&gameId={DIGIMON}"),
            &staff,
        )
        .await;
    assert_eq!(
        old["byMonth"],
        json!([{ "month": sc.old_date.format("%Y-%m").to_string(), "tournaments": 1,
                 "registrations": 2, "uniquePlayers": 2, "newPlayers": 2 }])
    );
    assert_eq!(old["topPlayers"].as_array().unwrap().len(), 2);

    // Por juego: Pokémon no tiene nada.
    let p = app
        .ok(&format!("/api/stats/attendance?gameId={POKEMON}"), &admin)
        .await;
    assert!(
        p["byMonth"]
            .as_array()
            .unwrap()
            .iter()
            .all(|m| m["registrations"] == 0)
    );
    assert_eq!(p["topPlayers"], json!([]));

    let (s, _) = app.get("/api/stats/attendance", &tv).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = app
        .get(
            "/api/stats/attendance?from=2000-01-01&to=2026-01-01",
            &staff,
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
}

// ---------------------------------------------------------------------------
// A.1 Arquetipos para autocompletar
// ---------------------------------------------------------------------------

#[tokio::test]
async fn archetypes_by_frequency() {
    let app = TestApp::new().await;
    let (_admin, staff, tv) = app.setup().await;
    scenario(&app, &staff).await;

    let list = app
        .ok(&format!("/api/games/{DIGIMON}/archetypes"), &staff)
        .await;
    assert_eq!(
        list,
        json!([
            { "name": "Blue Flare", "uses": 3 },
            { "name": "Jesmon", "uses": 3 },
            { "name": "Numemon", "uses": 2 },
            { "name": "Imperialdramon", "uses": 1 },
            { "name": "Lost Box", "uses": 1 },
        ])
    );
    let q = app
        .ok(&format!("/api/games/{DIGIMON}/archetypes?q=JÉS"), &staff)
        .await;
    assert_eq!(q, json!([{ "name": "Jesmon", "uses": 3 }]));
    let q = app
        .ok(
            &format!("/api/games/{DIGIMON}/archetypes?q=blue%20fla"),
            &staff,
        )
        .await;
    assert_eq!(q, json!([{ "name": "Blue Flare", "uses": 3 }]));

    // Las listas completas (largas o con saltos de línea) no se sugieren.
    let t = app.tournament(&staff, POKEMON, json!({})).await;
    let c1 = app.customer(&staff, "Lista").await;
    let c2 = app.customer(&staff, "Corto").await;
    app.register(&staff, t, c1, Some("4 Pikachu\n4 Raichu"))
        .await;
    app.register(&staff, t, c2, Some("Charizard ex")).await;
    let p = app
        .ok(&format!("/api/games/{POKEMON}/archetypes"), &staff)
        .await;
    assert_eq!(p, json!([{ "name": "Charizard ex", "uses": 1 }]));

    // Máximo 20.
    for i in 0..22 {
        let t = app.tournament(&staff, 3, json!({})).await;
        let c = app.customer(&staff, &format!("Duelista {i}")).await;
        app.register(&staff, t, c, Some(&format!("Mazo {i:02}")))
            .await;
    }
    let y = app.ok("/api/games/3/archetypes", &staff).await;
    assert_eq!(y.as_array().unwrap().len(), 20);

    let (s, _) = app.get("/api/games/999/archetypes", &staff).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = app
        .get(&format!("/api/games/{DIGIMON}/archetypes"), &tv)
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
}

// ---------------------------------------------------------------------------
// B. Series semanales y filtro de fechas
// ---------------------------------------------------------------------------

#[tokio::test]
async fn weekly_series_and_list_dates() {
    let app = TestApp::new().await;
    let (_admin, staff, tv) = app.setup().await;
    let first = NaiveDate::from_ymd_opt(2030, 3, 4).unwrap();
    let body = |weeks: i64| {
        json!({
            "name": "Liga de los lunes", "gameId": DIGIMON,
            "scheduledAt": local_iso(first, 19), "notes": "Serie",
            "config": { "format": "SWISS", "entryFee": 25 }, "repeatWeeks": weeks
        })
    };

    let (s, r) = app.post("/api/tournaments/series", &staff, body(4)).await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    let created = r["created"].as_array().unwrap();
    assert_eq!(created.len(), 4);
    for (i, t) in created.iter().enumerate() {
        assert_eq!(t["name"], "Liga de los lunes");
        assert_eq!(t["status"], "REGISTRATION");
        assert_eq!(t["format"], "SWISS");
        approx(&t["entryFee"], 25.0);
        // Misma hora local, una semana después cada vez.
        assert_eq!(
            t["scheduledAt"],
            local_iso(first + Duration::weeks(i as i64), 19)
        );
    }
    let d = app.detail(&staff, created[2]["id"].as_i64().unwrap()).await;
    assert_eq!(d["tournament"]["notes"], "Serie");
    assert_eq!(app.count_tournaments().await, 4);

    // Límite de 26 y validación: no se crea ninguno.
    for weeks in [0, 27] {
        let (s, b) = app
            .post("/api/tournaments/series", &staff, body(weeks))
            .await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
        assert_eq!(code(&b), "VALIDATION");
    }
    let mut bad = body(3);
    bad["config"] = json!({ "format": "NO_EXISTE" });
    let (s, _) = app.post("/api/tournaments/series", &staff, bad).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let mut bad = body(3);
    bad["gameId"] = json!(999);
    let (s, _) = app.post("/api/tournaments/series", &staff, bad).await;
    assert!(s.is_client_error());
    assert_eq!(app.count_tournaments().await, 4);

    let (s, r) = app.post("/api/tournaments/series", &staff, body(26)).await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    assert_eq!(r["created"].as_array().unwrap().len(), 26);
    assert_eq!(app.count_tournaments().await, 30);

    let (s, _) = app.post("/api/tournaments/series", &tv, body(2)).await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // Lista con from/to (fecha local de scheduledAt, inclusiva).
    let day2 = (first + Duration::weeks(1)).format("%Y-%m-%d").to_string();
    let l = app
        .ok(
            &format!("/api/tournaments?from={day2}&to={day2}&limit=100"),
            &staff,
        )
        .await;
    assert_eq!(l["total"], 2, "{l}");
    let to = (first + Duration::weeks(2)).format("%Y-%m-%d").to_string();
    let l = app
        .ok(&format!("/api/tournaments?from={day2}&to={to}"), &staff)
        .await;
    assert_eq!(l["total"], 4);
    let l = app
        .ok(
            &format!("/api/tournaments?to={day2}&gameId={DIGIMON}"),
            &staff,
        )
        .await;
    assert_eq!(l["total"], 4);
    let (s, _) = app
        .get(&format!("/api/tournaments?from={to}&to={day2}"), &staff)
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _) = app.get("/api/tournaments?from=ayer", &staff).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
}

// ---------------------------------------------------------------------------
// B. Calendario público
// ---------------------------------------------------------------------------

#[tokio::test]
async fn public_calendar() {
    let app = TestApp::new().await;
    let (admin, staff, _tv) = app.setup().await;
    let today = Local::now().date_naive();
    let at = |days: i64| local_iso(today + Duration::days(days), 18);

    let tomorrow = app.tournament_at(&staff, DIGIMON, &at(1), json!({})).await;
    let later = app.tournament_at(&staff, POKEMON, &at(40), json!({})).await;
    let past = app.tournament_at(&staff, DIGIMON, &at(-3), json!({})).await;
    let cancelled = app.tournament_at(&staff, DIGIMON, &at(2), json!({})).await;
    let (s, b) = app
        .post(
            &format!("/api/tournaments/{cancelled}/cancel"),
            &admin,
            json!({ "reason": "Lluvia" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{b}");
    // En curso (programado hace días): siempre aparece.
    let running = app
        .tournament_at(&staff, DIGIMON, &at(-2), json!({ "format": "ROUND_ROBIN" }))
        .await;
    for i in 0..2 {
        let c = app.customer(&staff, &format!("Jugador {i}")).await;
        app.register(&staff, running, c, Some("Secreto")).await;
    }
    app.start(&staff, running, json!({})).await;

    let (s, cal) = app
        .call(Method::GET, "/api/public/calendar", None, None)
        .await;
    assert_eq!(s, StatusCode::OK, "{cal}");
    let ids: Vec<i64> = cal
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids, vec![running, tomorrow]);
    // Sin datos privados.
    let raw = cal.to_string();
    for k in ["customerId", "deck", "notes", "entryFee", "Secreto"] {
        assert!(!raw.contains(k), "{k} en {raw}");
    }
    assert_eq!(cal[1]["gameName"], "Digimon");
    assert_eq!(cal[1]["status"], "REGISTRATION");

    let (_, cal) = app
        .call(Method::GET, "/api/public/calendar?days=60", None, None)
        .await;
    let ids: Vec<i64> = cal
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids, vec![running, tomorrow, later]);
    assert!(!ids.contains(&past));
}
