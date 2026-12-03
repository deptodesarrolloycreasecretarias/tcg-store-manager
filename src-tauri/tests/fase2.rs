//! Pruebas de integración de la fase 2: clientes, créditos, catálogo y reportes.

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{HeaderMap, Method, Request, StatusCode, header},
};
use serde_json::{Value, json};
use tcg_store_manager_lib::{AppState, build_router};
use tempfile::TempDir;
use tower::ServiceExt;

struct TestApp {
    _dir: TempDir,
    state: AppState,
    router: Router,
}

struct Raw {
    status: StatusCode,
    headers: HeaderMap,
    bytes: Vec<u8>,
}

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

    async fn raw(
        &self,
        method: Method,
        uri: &str,
        token: Option<&str>,
        content_type: Option<&str>,
        body: Vec<u8>,
    ) -> Raw {
        let mut req = Request::builder().method(method).uri(uri);
        if let Some(t) = token {
            req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
        }
        if let Some(ct) = content_type {
            req = req.header(header::CONTENT_TYPE, ct);
        }
        let res = self
            .router
            .clone()
            .oneshot(req.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let bytes = to_bytes(res.into_body(), usize::MAX)
            .await
            .unwrap()
            .to_vec();
        Raw {
            status,
            headers,
            bytes,
        }
    }

    async fn call(
        &self,
        method: Method,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let (ct, bytes) = match body {
            Some(b) => (Some("application/json"), b.to_string().into_bytes()),
            None => (None, Vec::new()),
        };
        let raw = self.raw(method, uri, token, ct, bytes).await;
        let value = if raw.bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&raw.bytes)
                .unwrap_or(Value::String(String::from_utf8_lossy(&raw.bytes).into()))
        };
        (raw.status, value)
    }

    async fn get(&self, uri: &str, token: &str) -> (StatusCode, Value) {
        self.call(Method::GET, uri, Some(token), None).await
    }

    async fn post(&self, uri: &str, token: &str, body: Value) -> (StatusCode, Value) {
        self.call(Method::POST, uri, Some(token), Some(body)).await
    }

    async fn patch(&self, uri: &str, token: &str, body: Value) -> (StatusCode, Value) {
        self.call(Method::PATCH, uri, Some(token), Some(body)).await
    }

    /// Setup inicial: devuelve (token admin, token staff).
    async fn setup(&self) -> (String, String) {
        let (status, body) = self
            .call(
                Method::POST,
                "/api/setup",
                None,
                Some(json!({ "storeName": "Tienda Demo", "adminName": "Admin", "pin": "1234" })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let admin = body["token"].as_str().unwrap().to_string();
        let (status, user) = self
            .post(
                "/api/users",
                &admin,
                json!({ "name": "Caja", "role": "STAFF", "pin": "5678" }),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{user}");
        let (status, body) = self
            .call(
                Method::POST,
                "/api/auth/login",
                None,
                Some(json!({ "userId": user["id"], "pin": "5678" })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        (admin, body["token"].as_str().unwrap().to_string())
    }

    async fn customer(&self, token: &str, body: Value) -> i64 {
        let (status, c) = self.post("/api/customers", token, body).await;
        assert_eq!(status, StatusCode::CREATED, "{c}");
        c["id"].as_i64().unwrap()
    }

    async fn product(&self, admin: &str, body: Value) -> i64 {
        let (status, p) = self.post("/api/products", admin, body).await;
        assert_eq!(status, StatusCode::CREATED, "{p}");
        p["id"].as_i64().unwrap()
    }

    async fn operation(&self, token: &str, body: Value) -> (StatusCode, Value) {
        self.post("/api/operations", token, body).await
    }

    async fn recharge(&self, token: &str, customer: i64, amount: Value) -> Value {
        let (status, op) = self
            .operation(
                token,
                json!({
                    "clientRequestId": uuid(),
                    "customerId": customer,
                    "type": "RECARGA",
                    "lines": [{ "description": "Recarga", "unitPrice": amount }]
                }),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{op}");
        op
    }

    async fn balance(&self, token: &str, customer: i64) -> Value {
        let (status, c) = self.get(&format!("/api/customers/{customer}"), token).await;
        assert_eq!(status, StatusCode::OK, "{c}");
        c["balance"].clone()
    }
}

fn uuid() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(1);
    format!("req-{}", N.fetch_add(1, Ordering::Relaxed))
}

fn error_code(body: &Value) -> &str {
    body["error"]["code"].as_str().unwrap_or_default()
}

fn today() -> chrono::NaiveDate {
    chrono::Local::now().date_naive()
}

// ---------------------------------------------------------------------------

#[tokio::test]
async fn customers_crud_and_search() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;

    // Sin sesión: 401.
    let (status, _) = app.call(Method::GET, "/api/customers", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, c) = app
        .post(
            "/api/customers",
            &staff,
            json!({
                "name": "  José Pérez ",
                "nickname": "Pepe",
                "phone": "000-555-1234",
                "email": "jose@example.com",
                "birthday": "1995-03-07",
                "notes": "Juega Digimon",
                "officialIds": [{ "gameId": 1, "officialId": "BNID-ABC123" }]
            }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{c}");
    let jose = c["id"].as_i64().unwrap();
    assert_eq!(c["name"], "José Pérez");
    assert_eq!(c["nickname"], "Pepe");
    assert_eq!(c["phone"], "000-555-1234");
    assert_eq!(c["active"], true);
    assert_eq!(c["balance"], 0);
    assert_eq!(c["hasPhoto"], false);
    assert!(c["photoVersion"].is_null());
    assert!(c["lastActivityAt"].is_null());
    assert_eq!(c["birthday"], "1995-03-07");
    assert_eq!(c["officialIds"][0]["gameId"], 1);
    assert_eq!(c["officialIds"][0]["gameName"], "Digimon");
    assert_eq!(c["officialIds"][0]["officialId"], "BNID-ABC123");
    assert_eq!(c["stats"]["operations"], 0);
    assert_eq!(c["stats"]["totalRecharged"], 0);
    assert!(c["createdAt"].as_str().unwrap().ends_with('Z'));

    app.customer(
        &staff,
        json!({ "name": "Ana Martínez", "phone": "(000) 222 9999" }),
    )
    .await;
    app.customer(&staff, json!({ "name": "Ñoño Zúñiga", "nickname": "Ñoño" }))
        .await;

    // Validaciones.
    for body in [
        json!({ "name": "" }),
        json!({ "name": "x".repeat(81) }),
        json!({ "name": "A", "birthday": "1995-02-30" }),
        json!({ "name": "A", "email": "no-es-correo" }),
        json!({ "name": "A", "officialIds": [{ "gameId": 99, "officialId": "X" }] }),
        json!({ "name": "A", "officialIds": [
            { "gameId": 1, "officialId": "X" }, { "gameId": 1, "officialId": "Y" }] }),
    ] {
        let (status, b) = app.post("/api/customers", &staff, body).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
        assert_eq!(error_code(&b), "VALIDATION");
    }

    // Apodo duplicado (sin distinguir mayúsculas, también acentuadas).
    for nick in ["pepe", "PEPE", "ñoño"] {
        let (status, b) = app
            .post(
                "/api/customers",
                &staff,
                json!({ "name": "Otro", "nickname": nick }),
            )
            .await;
        assert_eq!(status, StatusCode::CONFLICT, "{nick}: {b}");
        assert_eq!(
            b["error"]["message"],
            "El apodo ya está en uso por otro cliente"
        );
    }

    // Búsqueda sin acentos, por teléfono (con y sin guiones), apodo e ID oficial.
    let search = |q: &str| format!("/api/customers?q={}", urlencode(q));
    for (q, expected) in [
        ("jose", vec!["José Pérez"]),
        ("JOSÉ", vec!["José Pérez"]),
        ("perez jose", vec!["José Pérez"]),
        ("0005551234", vec!["José Pérez"]),
        ("000-555-1234", vec!["José Pérez"]),
        ("555", vec!["José Pérez"]),
        ("2229999", vec!["Ana Martínez"]),
        ("000", vec!["Ana Martínez", "José Pérez"]),
        ("pepe", vec!["José Pérez"]),
        ("bnid-abc", vec!["José Pérez"]),
        ("martinez", vec!["Ana Martínez"]),
        ("nono", vec!["Ñoño Zúñiga"]),
        ("example.com", vec!["José Pérez"]),
        ("%", vec![]),
        ("zzz", vec![]),
    ] {
        let (status, page) = app.get(&search(q), &staff).await;
        assert_eq!(status, StatusCode::OK);
        let mut names: Vec<&str> = page["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["name"].as_str().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, expected, "búsqueda {q}");
        assert_eq!(page["total"], expected.len());
    }

    // Orden por nombre (apodo o nombre) y paginación.
    let (_, page) = app.get("/api/customers?limit=2", &staff).await;
    assert_eq!(page["total"], 3);
    let names: Vec<&str> = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, vec!["Ana Martínez", "José Pérez"]); // "Ana" < "Pepe" < "Ñoño"
    let (_, page) = app.get("/api/customers?limit=2&offset=2", &staff).await;
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    let (status, _) = app.get("/api/customers?sort=foo", &staff).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // PATCH: null borra opcionales, officialIds reemplaza la lista.
    let (status, c) = app
        .patch(
            &format!("/api/customers/{jose}"),
            &staff,
            json!({
                "nickname": null,
                "email": null,
                "phone": "0000000000",
                "officialIds": [{ "gameId": 2, "officialId": "POKE-9" }]
            }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{c}");
    assert!(c["nickname"].is_null());
    assert!(c["email"].is_null());
    assert_eq!(c["notes"], "Juega Digimon");
    assert_eq!(c["officialIds"].as_array().unwrap().len(), 1);
    assert_eq!(c["officialIds"][0]["gameName"], "Pokémon");
    // La búsqueda se recalcula.
    let (_, page) = app.get(&search("pepe"), &staff).await;
    assert_eq!(page["total"], 0);
    let (_, page) = app.get(&search("poke-9"), &staff).await;
    assert_eq!(page["total"], 1);
    let (_, page) = app.get(&search("000000"), &staff).await;
    assert_eq!(page["total"], 1);
    // El apodo liberado se puede reutilizar.
    app.customer(&staff, json!({ "name": "Pedro", "nickname": "Pepe" }))
        .await;

    // Desactivar: solo ADMIN.
    let uri = format!("/api/customers/{jose}");
    let (status, b) = app.patch(&uri, &staff, json!({ "active": false })).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{b}");
    let (status, c) = app.patch(&uri, &admin, json!({ "active": false })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(c["active"], false);
    let (_, page) = app.get("/api/customers", &staff).await;
    assert_eq!(page["total"], 3);
    let (_, page) = app.get("/api/customers?status=inactive", &staff).await;
    assert_eq!(page["total"], 1);
    let (_, page) = app.get("/api/customers?status=all", &staff).await;
    assert_eq!(page["total"], 4);
    let (status, _) = app.patch(&uri, &admin, json!({ "active": true })).await;
    assert_eq!(status, StatusCode::OK);

    let (status, _) = app.get("/api/customers/9999", &staff).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Actividad.
    let (_, act) = app.get("/api/activity?limit=100", &admin).await;
    let actions: Vec<&str> = act["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["action"].as_str().unwrap())
        .collect();
    for a in [
        "CUSTOMER_CREATED",
        "CUSTOMER_UPDATED",
        "CUSTOMER_DEACTIVATED",
        "CUSTOMER_REACTIVATED",
    ] {
        assert!(actions.contains(&a), "falta {a}");
    }
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[tokio::test]
async fn staff_permissions() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let c = app.customer(&staff, json!({ "name": "Cliente" })).await;
    let p = app
        .product(&admin, json!({ "name": "Sobre", "price": 10 }))
        .await;

    // Productos: STAFF ve, no crea ni edita.
    let (status, _) = app.get("/api/products", &staff).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = app.get("/api/products/categories", &staff).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = app
        .post("/api/products", &staff, json!({ "name": "X", "price": 1 }))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = app
        .patch(&format!("/api/products/{p}"), &staff, json!({ "price": 1 }))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Operaciones: RECARGA y COMPRA sí; AJUSTE y PREMIO no.
    let op = app.recharge(&staff, c, json!(100)).await;
    for kind in ["AJUSTE", "PREMIO"] {
        let (status, b) = app
            .operation(
                &staff,
                json!({ "clientRequestId": uuid(), "customerId": c, "type": kind,
                        "note": "motivo", "lines": [{ "description": "x", "unitPrice": 5 }] }),
            )
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{kind}: {b}");
    }
    let (status, _) = app
        .post(
            &format!("/api/operations/{}/reverse", op["id"]),
            &staff,
            json!({ "reason": "error" }),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Reportes.
    for uri in [
        "/api/reports/credits",
        "/api/reports/top-products",
        "/api/reports/top-balances",
        "/api/reports/operations.csv",
    ] {
        let (status, _) = app.get(uri, &staff).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{uri}");
        let (status, _) = app.get(uri, &admin).await;
        assert_eq!(status, StatusCode::OK, "{uri}");
    }

    // Dashboard y movimientos: STAFF sí.
    let (status, _) = app.get("/api/dashboard", &staff).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = app
        .get(&format!("/api/customers/{c}/operations"), &staff)
        .await;
    assert_eq!(status, StatusCode::OK);

    // Settings con allowNegativeBalance (ADMIN).
    let (status, s) = app.get("/api/settings", &admin).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(s["allowNegativeBalance"], false);
}

#[tokio::test]
async fn recharge_purchase_balance_and_idempotency() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let c = app
        .customer(&staff, json!({ "name": "Luis", "nickname": "Lucho" }))
        .await;
    let sobre = app
        .product(
            &admin,
            json!({ "name": "Booster BT-20", "category": "Sobres", "gameId": 1,
                    "price": 12.5, "trackStock": true, "stock": 3 }),
        )
        .await;
    let refresco = app
        .product(
            &admin,
            json!({ "name": "Refresco", "category": "Bebidas", "price": 2 }),
        )
        .await;

    let op = app.recharge(&staff, c, json!(100)).await;
    assert_eq!(op["type"], "RECARGA");
    assert_eq!(op["total"], 100);
    assert_eq!(op["balanceAfter"], 100);
    assert_eq!(op["customerName"], "Luis");
    assert_eq!(op["customerNickname"], "Lucho");
    assert_eq!(op["userName"], "Caja");
    assert_eq!(op["warnings"], json!([]));
    assert_eq!(op["lines"][0]["amount"], 100);
    assert_eq!(op["lines"][0]["unitPrice"], 100);
    assert_eq!(op["lines"][0]["units"], 1);

    // Compra con productos y una línea libre.
    let req = uuid();
    let body = json!({
        "clientRequestId": req,
        "customerId": c,
        "type": "COMPRA",
        "note": "torneo viernes",
        "lines": [
            { "productId": sobre, "units": 2 },
            { "productId": refresco },
            { "description": "Mica", "unitPrice": 0.5, "units": 3 }
        ]
    });
    let (status, op) = app.operation(&staff, body.clone()).await;
    assert_eq!(status, StatusCode::CREATED, "{op}");
    assert_eq!(op["total"], -28.5);
    assert_eq!(op["balanceAfter"], 71.5);
    assert_eq!(op["lines"][0]["description"], "Booster BT-20");
    assert_eq!(op["lines"][0]["unitPrice"], 12.5);
    assert_eq!(op["lines"][0]["amount"], -25);
    assert_eq!(op["lines"][0]["productId"], sobre);
    assert_eq!(op["lines"][2]["amount"], -1.5);
    assert_eq!(op["warnings"], json!([]));
    assert_eq!(app.balance(&staff, c).await, 71.5);

    // Idempotencia: mismo clientRequestId → misma operación (200), sin duplicar.
    let (status, again) = app.operation(&staff, body.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again["id"], op["id"]);
    assert_eq!(app.balance(&staff, c).await, 71.5);
    let (_, page) = app
        .get(&format!("/api/customers/{c}/operations"), &staff)
        .await;
    assert_eq!(page["total"], 2);
    assert_eq!(page["balance"], 71.5);
    // ...pero para otro cliente es un conflicto.
    let other = app.customer(&staff, json!({ "name": "Otro" })).await;
    let mut wrong = body.clone();
    wrong["customerId"] = json!(other);
    let (status, _) = app.operation(&staff, wrong).await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Stock: quedaba 1 → otra compra de 2 deja -1 con aviso (no bloquea).
    let (status, op2) = app
        .operation(
            &staff,
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "COMPRA",
                    "lines": [{ "productId": sobre, "units": 2 }] }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{op2}");
    assert_eq!(op2["warnings"], json!(["Quedan -1 de Booster BT-20"]));
    let (_, products) = app.get("/api/products?q=booster", &staff).await;
    assert_eq!(products[0]["stock"], -1);
    assert_eq!(app.balance(&staff, c).await, 46.5);

    // Saldo insuficiente.
    let (status, err) = app
        .operation(
            &staff,
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "COMPRA",
                    "lines": [{ "description": "Caja", "unitPrice": 50 }] }),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{err}");
    assert_eq!(error_code(&err), "INSUFFICIENT_CREDITS");
    assert_eq!(err["error"]["balance"], 46.5);
    assert_eq!(err["error"]["required"], 50);
    assert_eq!(app.balance(&staff, c).await, 46.5);

    // Decimales: 0.1 + 0.2 exacto; más de 2 decimales rechazado.
    let (status, op3) = app
        .operation(
            &staff,
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "RECARGA",
                    "lines": [{ "description": "a", "unitPrice": 0.1 },
                              { "description": "b", "unitPrice": 0.2 }] }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(op3["total"], 0.3);
    assert_eq!(op3["balanceAfter"], 46.8);
    let (status, op4) = app
        .operation(
            &staff,
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "RECARGA",
                    "lines": [{ "description": "js", "unitPrice": 0.1 + 0.2 }] }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(op4["total"], 0.3);
    let (status, err) = app
        .operation(
            &staff,
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "RECARGA",
                    "lines": [{ "description": "x", "unitPrice": 1.234 }] }),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(error_code(&err), "VALIDATION");
    assert_eq!(app.balance(&staff, c).await, 47.1);

    // Otras validaciones.
    for (body, expected) in [
        (
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "RECARGA",
                 "lines": [{ "productId": refresco }] }),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "COMPRA",
                 "lines": [] }),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "COMPRA",
                 "lines": [{ "productId": 999 }] }),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "COMPRA",
                 "lines": [{ "description": "x", "unitPrice": -1 }] }),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "COMPRA",
                 "lines": [{ "description": "x", "unitPrice": 1, "units": 0 }] }),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "COMPRA",
                 "lines": [{ "unitPrice": 1 }] }),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "INSCRIPCION",
                 "lines": [{ "description": "x", "unitPrice": 1 }] }),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "AJUSTE",
                 "lines": [{ "description": "x", "unitPrice": 1 }] }),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (
            json!({ "clientRequestId": uuid(), "customerId": 999, "type": "RECARGA",
                 "lines": [{ "description": "x", "unitPrice": 1 }] }),
            StatusCode::NOT_FOUND,
        ),
    ] {
        let (status, b) = app.operation(&admin, body.clone()).await;
        assert_eq!(status, expected, "{body} → {b}");
    }

    // Producto desactivado.
    let (status, _) = app
        .patch(
            &format!("/api/products/{refresco}"),
            &admin,
            json!({ "active": false }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = app
        .operation(
            &staff,
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "COMPRA",
                    "lines": [{ "productId": refresco }] }),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // AJUSTE negativo y PREMIO (ADMIN).
    let (status, adj) = app
        .operation(
            &admin,
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "AJUSTE",
                    "note": "corrección", "lines": [{ "description": "Ajuste", "unitPrice": -7.1 }] }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{adj}");
    assert_eq!(adj["total"], -7.1);
    assert_eq!(adj["lines"][0]["unitPrice"], 7.1);
    assert_eq!(adj["lines"][0]["amount"], -7.1);
    let (status, prize) = app
        .operation(
            &admin,
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "PREMIO",
                    "lines": [{ "description": "1er lugar", "unitPrice": 60 }] }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(prize["balanceAfter"], 100);

    // Cliente desactivado.
    let (status, _) = app
        .patch(
            &format!("/api/customers/{c}"),
            &admin,
            json!({ "active": false }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, err) = app
        .operation(
            &staff,
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "RECARGA",
                    "lines": [{ "description": "x", "unitPrice": 1 }] }),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(err["error"]["message"], "El cliente está desactivado");

    // balanceAfter histórico en el listado (de la más reciente a la más antigua).
    let (_, page) = app
        .get(&format!("/api/customers/{c}/operations"), &staff)
        .await;
    let after: Vec<f64> = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["balanceAfter"].as_f64().unwrap())
        .collect();
    assert_eq!(after, vec![100.0, 40.0, 47.1, 46.8, 46.5, 71.5, 100.0]);
    let (_, page) = app
        .get(
            &format!("/api/customers/{c}/operations?type=RECARGA&limit=2"),
            &staff,
        )
        .await;
    assert_eq!(page["total"], 3);
    assert_eq!(page["items"].as_array().unwrap().len(), 2);

    let (_, cust) = app.get(&format!("/api/customers/{c}"), &staff).await;
    assert_eq!(cust["stats"]["operations"], 7);
    assert_eq!(cust["stats"]["totalRecharged"], 100.6);
    assert_eq!(cust["stats"]["totalSpent"], 53.5);
    assert!(cust["lastActivityAt"].is_string());

    let (status, one) = app
        .get(&format!("/api/operations/{}", op["id"]), &staff)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(one["balanceAfter"], 71.5);
    assert_eq!(one["lines"].as_array().unwrap().len(), 3);
    let (status, _) = app.get("/api/operations/9999", &staff).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn allow_negative_balance_setting() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let c = app.customer(&staff, json!({ "name": "Fiado" })).await;
    let buy = |amount: f64| {
        json!({ "clientRequestId": uuid(), "customerId": c, "type": "COMPRA",
                "lines": [{ "description": "Sobre", "unitPrice": amount }] })
    };
    let (status, err) = app.operation(&staff, buy(10.0)).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(err["error"]["balance"], 0);
    assert_eq!(err["error"]["required"], 10);

    let (status, s) = app
        .call(
            Method::PUT,
            "/api/settings",
            Some(&admin),
            Some(json!({ "allowNegativeBalance": true })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(s["allowNegativeBalance"], true);

    let (status, op) = app.operation(&staff, buy(10.0)).await;
    assert_eq!(status, StatusCode::CREATED, "{op}");
    assert_eq!(op["balanceAfter"], -10);
    assert_eq!(app.balance(&staff, c).await, -10);
}

#[tokio::test]
async fn reverse_rules_and_stock() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let c = app.customer(&staff, json!({ "name": "Rev" })).await;
    let p = app
        .product(
            &admin,
            json!({ "name": "Caja BT", "price": 40, "trackStock": true, "stock": 1 }),
        )
        .await;
    app.recharge(&staff, c, json!(100)).await;
    let (status, buy) = app
        .operation(
            &staff,
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "COMPRA",
                    "lines": [{ "productId": p, "units": 2 }] }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(buy["warnings"], json!(["Quedan -1 de Caja BT"]));
    assert_eq!(app.balance(&staff, c).await, 20);

    let uri = format!("/api/operations/{}/reverse", buy["id"]);
    let (status, _) = app.post(&uri, &admin, json!({ "reason": "x" })).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, rev) = app
        .post(&uri, &admin, json!({ "reason": "Cobro duplicado" }))
        .await;
    assert_eq!(status, StatusCode::CREATED, "{rev}");
    assert_eq!(rev["type"], "REVERSO");
    assert_eq!(rev["total"], 80);
    assert_eq!(rev["reversesId"], buy["id"]);
    assert_eq!(rev["note"], "Cobro duplicado");
    assert_eq!(rev["balanceAfter"], 100);
    assert_eq!(rev["lines"][0]["amount"], 80);
    assert_eq!(rev["lines"][0]["units"], 2);
    assert_eq!(rev["lines"][0]["productId"], p);
    assert_eq!(app.balance(&staff, c).await, 100);

    // La original queda marcada; su balanceAfter histórico no cambia.
    let (_, orig) = app
        .get(&format!("/api/operations/{}", buy["id"]), &staff)
        .await;
    assert_eq!(orig["reversedById"], rev["id"]);
    assert_eq!(orig["balanceAfter"], 20);

    // Stock devuelto.
    let (_, products) = app.get("/api/products", &staff).await;
    assert_eq!(products[0]["stock"], 1);

    // Doble reverso y reverso de reverso: 409.
    let (status, _) = app
        .post(&uri, &admin, json!({ "reason": "otra vez" }))
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _) = app
        .post(
            &format!("/api/operations/{}/reverse", rev["id"]),
            &admin,
            json!({ "reason": "deshacer" }),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _) = app
        .post(
            "/api/operations/999/reverse",
            &admin,
            json!({ "reason": "nada" }),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (_, act) = app.get("/api/activity?limit=100", &admin).await;
    let actions: Vec<&str> = act["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["action"].as_str().unwrap())
        .collect();
    for a in ["OPERATION_CREATED", "OPERATION_REVERSED", "PRODUCT_CREATED"] {
        assert!(actions.contains(&a), "falta {a}");
    }
    let created = act["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["action"] == "OPERATION_CREATED")
        .unwrap();
    assert_eq!(created["detail"]["type"], "COMPRA");
    assert_eq!(created["detail"]["total"], -80);
    assert_eq!(created["detail"]["customerName"], "Rev");
}

#[tokio::test]
async fn products_catalog() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let a = app
        .product(
            &admin,
            json!({ "name": "Sobre Pokémon", "category": "Sobres", "gameId": 2, "price": 15 }),
        )
        .await;
    app.product(
        &admin,
        json!({ "name": "Agua", "category": "Bebidas", "price": 1.5 }),
    )
    .await;
    app.product(&admin, json!({ "name": "Dados", "price": 3 }))
        .await;
    app.product(
        &admin,
        json!({ "name": "Sobre Digimon", "category": "sobres", "price": 14 }),
    )
    .await;

    for body in [
        json!({ "name": "X", "price": 0 }),
        json!({ "name": "X", "price": -1 }),
        json!({ "name": "X", "price": 1.234 }),
        json!({ "name": "", "price": 1 }),
        json!({ "name": "X", "price": 1, "gameId": 99 }),
    ] {
        let (status, b) = app.post("/api/products", &admin, body).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    }

    let (_, list) = app.get("/api/products", &staff).await;
    let names: Vec<&str> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        vec!["Agua", "Sobre Digimon", "Sobre Pokémon", "Dados"]
    );
    assert_eq!(list[0]["price"], 1.5);
    assert_eq!(list[0]["trackStock"], false);
    assert!(list[0]["stock"].is_null());

    let (_, cats) = app.get("/api/products/categories", &staff).await;
    assert_eq!(cats, json!(["Bebidas", "Sobres"]));
    let (_, list) = app.get("/api/products?q=pokemon", &staff).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    let (_, list) = app.get("/api/products?category=SOBRES", &staff).await;
    assert_eq!(list.as_array().unwrap().len(), 2);
    let (_, list) = app.get("/api/products?gameId=2", &staff).await;
    assert_eq!(list.as_array().unwrap().len(), 1);

    let uri = format!("/api/products/{a}");
    let (status, b) = app.patch(&uri, &admin, json!({ "stockDelta": 5 })).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    let (status, prod) = app
        .patch(&uri, &admin, json!({ "trackStock": true, "stock": 10 }))
        .await;
    assert_eq!(status, StatusCode::OK, "{prod}");
    assert_eq!(prod["stock"], 10);
    let (_, prod) = app.patch(&uri, &admin, json!({ "stockDelta": 24 })).await;
    assert_eq!(prod["stock"], 34);
    let (_, prod) = app
        .patch(
            &uri,
            &admin,
            json!({ "price": 16.5, "category": null, "active": false }),
        )
        .await;
    assert_eq!(prod["price"], 16.5);
    assert!(prod["category"].is_null());
    assert_eq!(prod["active"], false);
    let (_, list) = app.get("/api/products?status=inactive", &staff).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    let (_, list) = app.get("/api/products?status=all", &staff).await;
    assert_eq!(list.as_array().unwrap().len(), 4);
    let (_, prod) = app
        .patch(&uri, &admin, json!({ "trackStock": false }))
        .await;
    assert!(prod["stock"].is_null());
    let (status, _) = app.patch("/api/products/999", &admin, json!({})).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn reports_csv_and_dashboard() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let a = app
        .customer(
            &staff,
            json!({ "name": "Ana \"La Reina\", Pérez", "nickname": "Reina" }),
        )
        .await;
    let b = app.customer(&staff, json!({ "name": "Beto" })).await;
    let p = app
        .product(
            &admin,
            json!({ "name": "Sobre, edición 1", "category": "Sobres", "price": 10 }),
        )
        .await;

    app.recharge(&staff, a, json!(200)).await;
    app.recharge(&staff, b, json!(50.5)).await;
    let (_, buy) = app
        .operation(
            &staff,
            json!({ "clientRequestId": uuid(), "customerId": a, "type": "COMPRA",
                    "note": "línea 1\nlínea 2",
                    "lines": [{ "productId": p, "units": 3 }, { "description": "Agua", "unitPrice": 1.5 }] }),
        )
        .await;
    app.operation(
        &admin,
        json!({ "clientRequestId": uuid(), "customerId": b, "type": "AJUSTE", "note": "ajuste",
                "lines": [{ "description": "Corrección", "unitPrice": -0.5 }] }),
    )
    .await;
    app.operation(
        &admin,
        json!({ "clientRequestId": uuid(), "customerId": b, "type": "PREMIO",
                "lines": [{ "description": "Top 4", "unitPrice": 20 }] }),
    )
    .await;
    let (_, small) = app
        .operation(
            &staff,
            json!({ "clientRequestId": uuid(), "customerId": b, "type": "COMPRA",
                    "lines": [{ "productId": p }] }),
        )
        .await;
    let (status, _) = app
        .post(
            &format!("/api/operations/{}/reverse", small["id"]),
            &admin,
            json!({ "reason": "devolución" }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);

    let t = today();
    let from = t - chrono::Duration::days(2);
    let uri = format!("/api/reports/credits?from={from}&to={t}");
    let (status, r) = app.get(&uri, &admin).await;
    assert_eq!(status, StatusCode::OK, "{r}");
    assert_eq!(r["from"], from.to_string());
    assert_eq!(r["to"], t.to_string());
    assert_eq!(r["issued"], 270.5); // 200 + 50.5 + 20
    assert_eq!(r["consumed"], 42); // 31.5 + 0.5 + 10
    assert_eq!(r["reversed"], 10);
    assert_eq!(r["net"], 238.5);
    assert_eq!(r["outstanding"], 238.5);
    assert_eq!(r["operations"], 6);
    assert_eq!(r["activeCustomers"], 2);
    let by_type = r["byType"].as_array().unwrap();
    assert_eq!(by_type.len(), 6);
    let compra = by_type.iter().find(|x| x["type"] == "COMPRA").unwrap();
    assert_eq!(compra["count"], 2);
    assert_eq!(compra["total"], -41.5);
    let insc = by_type.iter().find(|x| x["type"] == "INSCRIPCION").unwrap();
    assert_eq!(insc["count"], 0);
    let by_day = r["byDay"].as_array().unwrap();
    assert_eq!(by_day.len(), 3);
    assert_eq!(by_day[0]["date"], from.to_string());
    assert_eq!(by_day[0]["issued"], 0);
    assert_eq!(by_day[0]["consumed"], 0);
    assert_eq!(by_day[1]["issued"], 0);
    assert_eq!(by_day[2]["date"], t.to_string());
    assert_eq!(by_day[2]["issued"], 270.5);
    assert_eq!(by_day[2]["consumed"], 42);

    // Rango vacío (ayer), inválido o demasiado grande.
    let y = t - chrono::Duration::days(1);
    let (_, r) = app
        .get(&format!("/api/reports/credits?from={y}&to={y}"), &admin)
        .await;
    assert_eq!(r["issued"], 0);
    assert_eq!(r["outstanding"], 238.5);
    assert_eq!(r["byDay"].as_array().unwrap().len(), 1);
    let (status, _) = app
        .get(&format!("/api/reports/credits?from={t}&to={y}"), &admin)
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = app
        .get("/api/reports/credits?from=2024-01-01&to=2025-12-31", &admin)
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = app.get("/api/reports/credits?from=ayer", &admin).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // Top de productos (sin compras revertidas) y de saldos.
    let (_, top) = app
        .get(
            &format!("/api/reports/top-products?from={t}&to={t}"),
            &admin,
        )
        .await;
    assert_eq!(
        top,
        json!([{ "productId": p, "name": "Sobre, edición 1", "category": "Sobres",
                 "units": 3, "total": 30 }])
    );
    let (_, top) = app.get("/api/reports/top-balances?limit=5", &admin).await;
    assert_eq!(top[0]["id"], a);
    assert_eq!(top[0]["balance"], 168.5);
    assert_eq!(top[1]["balance"], 70);

    // CSV.
    let raw = app
        .raw(
            Method::GET,
            &format!("/api/reports/operations.csv?from={from}&to={t}"),
            Some(&admin),
            None,
            Vec::new(),
        )
        .await;
    assert_eq!(raw.status, StatusCode::OK);
    assert!(
        raw.headers[header::CONTENT_TYPE]
            .to_str()
            .unwrap()
            .starts_with("text/csv")
    );
    assert_eq!(
        raw.headers[header::CONTENT_DISPOSITION],
        format!(
            "attachment; filename=\"movimientos_{}_{}.csv\"",
            from.format("%Y%m%d"),
            t.format("%Y%m%d")
        )
        .as_str()
    );
    assert_eq!(&raw.bytes[..3], b"\xEF\xBB\xBF");
    let csv = String::from_utf8(raw.bytes[3..].to_vec()).unwrap();
    let mut lines = csv.split("\r\n");
    assert_eq!(
        lines.next().unwrap(),
        "fecha_local,operacion_id,tipo,cliente,apodo,descripcion,unidades,precio_unitario,cantidad,nota,usuario,revertida"
    );
    // 2 recargas + 2 líneas de compra + ajuste + premio + compra + reverso = 8 filas.
    assert_eq!(csv.matches("\r\n").count(), 9);
    let purchase_row = format!(
        ",{},COMPRA,\"Ana \"\"La Reina\"\", Pérez\",Reina,\"Sobre, edición 1\",3,10,-30,\"línea 1\nlínea 2\",Caja,no",
        buy["id"]
    );
    assert!(csv.contains(&purchase_row), "{csv}");
    assert!(csv.contains(",-1.5,"), "{csv}");
    assert!(csv.contains(",sí\r\n"), "{csv}");
    let first = csv.split("\r\n").nth(1).unwrap();
    let date = &first[..19];
    assert!(chrono::NaiveDateTime::parse_from_str(date, "%Y-%m-%d %H:%M:%S").is_ok());

    // Dashboard.
    let (status, d) = app.get("/api/dashboard", &staff).await;
    assert_eq!(status, StatusCode::OK, "{d}");
    assert_eq!(d["today"]["recharged"], 250.5);
    assert_eq!(d["today"]["spent"], 31.5);
    assert_eq!(d["today"]["operations"], 5);
    assert_eq!(d["today"]["newCustomers"], 2);
    assert_eq!(d["customers"]["active"], 2);
    assert_eq!(d["customers"]["withBalance"], 2);
    let recent = d["recentOperations"].as_array().unwrap();
    assert_eq!(recent.len(), 7);
    assert_eq!(recent[0]["type"], "REVERSO");
}

#[tokio::test]
async fn staff_journal_limited_to_today() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let c = app.customer(&staff, json!({ "name": "Diario" })).await;
    let old = app.recharge(&admin, c, json!(10)).await;
    app.recharge(&staff, c, json!(5)).await;
    // Se mueve la primera operación 3 días atrás.
    let past = chrono::Utc::now() - chrono::Duration::days(3);
    sqlx::query("UPDATE operaciones SET creado_en = ? WHERE id = ?")
        .bind(past.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        .bind(old["id"].as_i64().unwrap())
        .execute(&app.state.db.pool().await)
        .await
        .unwrap();

    let (_, page) = app.get("/api/operations", &admin).await;
    assert_eq!(page["total"], 2);
    let from = today() - chrono::Duration::days(10);
    let uri = format!("/api/operations?from={from}");
    let (_, page) = app.get(&uri, &staff).await;
    assert_eq!(page["total"], 1);
    assert_eq!(page["items"][0]["total"], 5);
    let (_, page) = app.get(&uri, &admin).await;
    assert_eq!(page["total"], 2);
    let (_, page) = app.get(&format!("/api/operations?to={from}"), &admin).await;
    assert_eq!(page["total"], 0);
    let (_, page) = app
        .get("/api/operations?type=RECARGA&userId=1", &admin)
        .await;
    assert_eq!(page["total"], 1);
    let (_, page) = app
        .get(&format!("/api/operations?customerId={c}&limit=1"), &admin)
        .await;
    assert_eq!(page["total"], 2);
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    let (status, _) = app.get("/api/operations?type=FOO", &admin).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn customer_photo() {
    let app = TestApp::new().await;
    let (_admin, staff) = app.setup().await;
    let c = app.customer(&staff, json!({ "name": "Foto" })).await;
    let uri = format!("/api/customers/{c}/photo");

    let raw = app
        .raw(Method::GET, &uri, Some(&staff), None, Vec::new())
        .await;
    assert_eq!(raw.status, StatusCode::NOT_FOUND);

    let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png.extend_from_slice(&[7u8; 100]);

    // Tipo no permitido, contenido que no coincide, vacío.
    let raw = app
        .raw(
            Method::PUT,
            &uri,
            Some(&staff),
            Some("image/gif"),
            png.clone(),
        )
        .await;
    assert_eq!(raw.status, StatusCode::UNPROCESSABLE_ENTITY);
    let raw = app
        .raw(
            Method::PUT,
            &uri,
            Some(&staff),
            Some("image/jpeg"),
            png.clone(),
        )
        .await;
    assert_eq!(raw.status, StatusCode::UNPROCESSABLE_ENTITY);
    let raw = app
        .raw(
            Method::PUT,
            &uri,
            Some(&staff),
            Some("image/png"),
            Vec::new(),
        )
        .await;
    assert_eq!(raw.status, StatusCode::UNPROCESSABLE_ENTITY);

    // Demasiado grande.
    let mut big = png.clone();
    big.resize(1024 * 1024 + 1, 0);
    let raw = app
        .raw(Method::PUT, &uri, Some(&staff), Some("image/png"), big)
        .await;
    assert_eq!(raw.status, StatusCode::PAYLOAD_TOO_LARGE);
    let body: Value = serde_json::from_slice(&raw.bytes).unwrap();
    assert_eq!(error_code(&body), "PAYLOAD_TOO_LARGE");

    // Exactamente 1 MB sí entra.
    let mut max = png.clone();
    max.resize(1024 * 1024, 0);
    let raw = app
        .raw(Method::PUT, &uri, Some(&staff), Some("image/png"), max)
        .await;
    assert_eq!(raw.status, StatusCode::OK);

    let raw = app
        .raw(
            Method::PUT,
            &uri,
            Some(&staff),
            Some("image/png"),
            png.clone(),
        )
        .await;
    assert_eq!(raw.status, StatusCode::OK);
    let cust: Value = serde_json::from_slice(&raw.bytes).unwrap();
    assert_eq!(cust["hasPhoto"], true);
    assert!(cust["photoVersion"].is_string());

    let raw = app
        .raw(Method::GET, &uri, Some(&staff), None, Vec::new())
        .await;
    assert_eq!(raw.status, StatusCode::OK);
    assert_eq!(raw.headers[header::CONTENT_TYPE], "image/png");
    assert_eq!(
        raw.headers[header::CACHE_CONTROL],
        "private, max-age=31536000"
    );
    assert_eq!(raw.bytes, png);

    let (_, page) = app.get("/api/customers", &staff).await;
    assert_eq!(page["items"][0]["hasPhoto"], true);

    // Sin sesión no se puede ver.
    let raw = app.raw(Method::GET, &uri, None, None, Vec::new()).await;
    assert_eq!(raw.status, StatusCode::UNAUTHORIZED);

    let (status, _) = app.call(Method::DELETE, &uri, Some(&staff), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, cust) = app.get(&format!("/api/customers/{c}"), &staff).await;
    assert_eq!(cust["hasPhoto"], false);
    assert!(cust["photoVersion"].is_null());
    let raw = app
        .raw(Method::GET, &uri, Some(&staff), None, Vec::new())
        .await;
    assert_eq!(raw.status, StatusCode::NOT_FOUND);

    let raw = app
        .raw(
            Method::PUT,
            "/api/customers/999/photo",
            Some(&staff),
            Some("image/png"),
            png,
        )
        .await;
    assert_eq!(raw.status, StatusCode::NOT_FOUND);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_purchases_never_overdraw() {
    let app = std::sync::Arc::new(TestApp::new().await);
    let (_admin, staff) = app.setup().await;
    let c = app.customer(&staff, json!({ "name": "Concurrente" })).await;
    app.recharge(&staff, c, json!(100)).await;

    let mut handles = Vec::new();
    for _ in 0..10 {
        let app = app.clone();
        let staff = staff.clone();
        handles.push(tokio::spawn(async move {
            app.operation(
                &staff,
                json!({ "clientRequestId": uuid(), "customerId": c, "type": "COMPRA",
                        "lines": [{ "description": "Sobre", "unitPrice": 30 }] }),
            )
            .await
            .0
        }));
    }
    let mut ok = 0;
    for h in handles {
        match h.await.unwrap() {
            StatusCode::CREATED => ok += 1,
            StatusCode::UNPROCESSABLE_ENTITY => {}
            other => panic!("estado inesperado {other}"),
        }
    }
    assert_eq!(ok, 3);
    assert_eq!(app.balance(&staff, c).await, 10);
}

#[tokio::test]
async fn store_logo() {
    let app = TestApp::new().await;
    let (admin, staff) = app.setup().await;
    let uri = "/api/settings/logo";

    // Sin logo propio: 404 y logoVersion null.
    let raw = app.raw(Method::GET, uri, None, None, Vec::new()).await;
    assert_eq!(raw.status, StatusCode::NOT_FOUND);
    let (_, public) = app.get("/api/settings/public", &staff).await;
    assert!(public["logoVersion"].is_null());

    let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png.extend_from_slice(&[3u8; 64]);

    // Solo ADMIN; tipos y tamaño validados.
    let raw = app
        .raw(
            Method::PUT,
            uri,
            Some(&staff),
            Some("image/png"),
            png.clone(),
        )
        .await;
    assert_eq!(raw.status, StatusCode::FORBIDDEN);
    let raw = app
        .raw(
            Method::PUT,
            uri,
            Some(&admin),
            Some("image/svg+xml"),
            png.clone(),
        )
        .await;
    assert_eq!(raw.status, StatusCode::UNPROCESSABLE_ENTITY);
    let mut big = png.clone();
    big.resize(1024 * 1024 + 1, 0);
    let raw = app
        .raw(Method::PUT, uri, Some(&admin), Some("image/png"), big)
        .await;
    assert_eq!(raw.status, StatusCode::PAYLOAD_TOO_LARGE);

    let raw = app
        .raw(
            Method::PUT,
            uri,
            Some(&admin),
            Some("image/png"),
            png.clone(),
        )
        .await;
    assert_eq!(raw.status, StatusCode::OK);
    let body: Value = serde_json::from_slice(&raw.bytes).unwrap();
    assert!(body["logoVersion"].is_string());

    // Público (login, TV y portal lo muestran sin sesión).
    let raw = app.raw(Method::GET, uri, None, None, Vec::new()).await;
    assert_eq!(raw.status, StatusCode::OK);
    assert_eq!(raw.headers[header::CONTENT_TYPE], "image/png");
    assert_eq!(raw.bytes, png);

    let (status, body) = app.call(Method::DELETE, uri, Some(&admin), None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["logoVersion"].is_null());
    let raw = app.raw(Method::GET, uri, None, None, Vec::new()).await;
    assert_eq!(raw.status, StatusCode::NOT_FOUND);
}
