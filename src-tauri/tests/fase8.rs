//! Pruebas de integración de la fase 8 (docs/FASE8.md): punto de venta,
//! inventario (kárdex), caja por turno, reportes de ventas y migración.

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Method, Request, StatusCode, header},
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
    state: AppState,
    router: Router,
}

struct Raw {
    status: StatusCode,
    headers: axum::http::HeaderMap,
    bytes: Vec<u8>,
}

impl TestApp {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        Self::open(dir).await
    }

    async fn open(dir: TempDir) -> Self {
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
        body: Option<Value>,
    ) -> Raw {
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
        let raw = self.raw(method, uri, token, body).await;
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

    async fn ok(&self, uri: &str, token: &str) -> Value {
        let (s, v) = self.get(uri, token).await;
        assert_eq!(s, StatusCode::OK, "{uri}: {v}");
        v
    }

    async fn scalar(&self, query: &str) -> i64 {
        let pool = self.state.db.pool().await;
        sqlx::query_scalar(query).fetch_one(&pool).await.unwrap()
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

    async fn recharge(
        &self,
        token: &str,
        customer: i64,
        amount: f64,
        paid_cash: Option<bool>,
    ) -> Value {
        let mut body = json!({
            "clientRequestId": uuid(), "customerId": customer, "type": "RECARGA",
            "lines": [{ "description": "Recarga", "unitPrice": amount }],
        });
        if let Some(p) = paid_cash {
            body["paidCash"] = json!(p);
        }
        let (s, op) = self.post("/api/operations", token, body).await;
        assert_eq!(s, StatusCode::CREATED, "{op}");
        op
    }

    async fn product(&self, admin: &str, body: Value) -> Value {
        let (s, p) = self.post("/api/products", admin, body).await;
        assert_eq!(s, StatusCode::CREATED, "{p}");
        p
    }

    async fn sale(&self, token: &str, body: Value) -> (StatusCode, Value) {
        let mut body = body;
        if body.get("clientRequestId").is_none() {
            body["clientRequestId"] = json!(uuid());
        }
        self.post("/api/sales", token, body).await
    }

    async fn sale_ok(&self, token: &str, body: Value) -> Value {
        let (s, v) = self.sale(token, body).await;
        assert_eq!(s, StatusCode::CREATED, "{v}");
        v
    }

    async fn balance(&self, token: &str, customer: i64) -> Value {
        self.ok(&format!("/api/customers/{customer}"), token).await["balance"].clone()
    }

    async fn stock(&self, admin: &str, product: i64) -> i64 {
        let list = self.ok("/api/products?status=all", admin).await;
        list.as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == product)
            .unwrap()["stock"]
            .as_i64()
            .unwrap()
    }

    async fn open_cash(&self, token: &str, float: f64) -> Value {
        let (s, v) = self
            .post("/api/cash/open", token, json!({ "openingFloat": float }))
            .await;
        assert_eq!(s, StatusCode::CREATED, "{v}");
        v
    }

    async fn current_cash(&self, token: &str) -> Value {
        self.ok("/api/cash/current", token).await
    }
}

fn uuid() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(1);
    format!("venta-{}", N.fetch_add(1, Ordering::Relaxed))
}

fn code(body: &Value) -> &str {
    body["error"]["code"].as_str().unwrap_or_default()
}

fn id(v: &Value) -> i64 {
    v["id"].as_i64().unwrap()
}

// ---------------------------------------------------------------------------
// Ventas
// ---------------------------------------------------------------------------

#[tokio::test]
async fn venta_publico_general_en_efectivo_con_cambio() {
    let app = TestApp::new().await;
    let (admin, staff, _) = app.setup().await;
    app.open_cash(&staff, 500.0).await;
    let p = app
        .product(
            &admin,
            json!({ "name": "Sobre BT-20", "category": "Sobres", "price": 45.5,
                    "trackStock": true, "stock": 10, "cost": 30 }),
        )
        .await;
    let pid = id(&p);

    let sale = app
        .sale_ok(
            &staff,
            json!({ "lines": [{ "productId": pid, "units": 2 }],
                    "payment": { "cash": 91, "cashReceived": 100 } }),
        )
        .await;
    assert_eq!(sale["folio"], format!("V-{:06}", id(&sale)));
    assert!(sale["customerId"].is_null());
    assert!(sale["customerName"].is_null());
    assert_eq!(sale["subtotal"], 91);
    assert_eq!(sale["total"], 91);
    assert_eq!(sale["paidCash"], 91);
    assert_eq!(sale["paidCredits"], 0);
    assert_eq!(sale["cashReceived"], 100);
    assert_eq!(sale["change"], 9);
    assert!(sale["creditOperationId"].is_null());
    assert!(sale["balanceAfter"].is_null());
    assert_eq!(sale["status"], "COMPLETED");
    assert_eq!(sale["userName"], "Caja");
    assert!(sale["shiftId"].is_number());
    let line = &sale["lines"][0];
    assert_eq!(line["description"], "Sobre BT-20");
    assert_eq!(line["category"], "Sobres");
    assert_eq!(line["unitPrice"], 45.5);
    assert_eq!(line["total"], 91);
    // El STAFF no ve el costo.
    assert!(line["unitCost"].is_null());
    let detail = app.ok(&format!("/api/sales/{}", id(&sale)), &admin).await;
    assert_eq!(detail["lines"][0]["unitCost"], 30);

    // Stock y kárdex.
    assert_eq!(app.stock(&admin, pid).await, 8);
    let kardex = app
        .ok(&format!("/api/inventory/movements?productId={pid}"), &staff)
        .await;
    assert_eq!(kardex["total"], 2);
    let mv = &kardex["items"][0];
    assert_eq!(mv["type"], "VENTA");
    assert_eq!(mv["units"], -2);
    assert_eq!(mv["stockAfter"], 8);
    assert_eq!(mv["saleId"], id(&sale));
    assert_eq!(mv["productName"], "Sobre BT-20");
    assert_eq!(kardex["items"][1]["type"], "AJUSTE");
    assert_eq!(kardex["items"][1]["reason"], "Existencia inicial");

    // Caja: entra lo cobrado (91), no lo recibido.
    let cash = app.current_cash(&staff).await;
    assert_eq!(cash["shift"]["totals"]["sales"], 91);
    assert_eq!(cash["shift"]["expected"], 591);
    assert_eq!(cash["shift"]["salesCount"], 1);

    // Errores de validación.
    let (s, b) = app
        .sale(
            &staff,
            json!({ "lines": [{ "productId": pid, "units": 1 }],
                               "payment": { "cash": 40 } }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    assert_eq!(code(&b), "VALIDATION");
    let (s, b) = app
        .sale(
            &staff,
            json!({ "lines": [{ "productId": pid, "units": 1 }],
                               "payment": { "credits": 45.5 } }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    assert!(
        b["error"]["message"]
            .as_str()
            .unwrap()
            .contains("público general")
    );
    let (s, _) = app
        .sale(
            &staff,
            json!({ "lines": [{ "productId": pid, "units": 1 }],
                               "payment": { "cash": 45.5, "cashReceived": 40 } }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _) = app
        .sale(&staff, json!({ "lines": [], "payment": { "cash": 0 } }))
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(app.stock(&admin, pid).await, 8);
}

#[tokio::test]
async fn venta_a_cliente_mixta_y_saldo_insuficiente() {
    let app = TestApp::new().await;
    let (admin, staff, _) = app.setup().await;
    let c = app.customer(&staff, "Ana").await;
    app.recharge(&staff, c, 100.0, Some(false)).await;
    let p = app
        .product(&admin, json!({ "name": "Caja BT-20", "price": 150 }))
        .await;

    // Saldo insuficiente: 120 en créditos con 100 de saldo.
    let (s, b) = app
        .sale(
            &staff,
            json!({ "customerId": c, "lines": [{ "productId": id(&p), "units": 1 }],
                    "payment": { "credits": 120, "cash": 30 } }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    assert_eq!(code(&b), "INSUFFICIENT_CREDITS");
    assert_eq!(b["error"]["required"], 120);
    assert_eq!(b["error"]["balance"], 100);
    assert_eq!(app.scalar("SELECT COUNT(*) FROM ventas").await, 0);

    // Mixta: 100 en créditos y 50 en efectivo (sin caja abierta).
    let sale = app
        .sale_ok(
            &staff,
            json!({ "customerId": c, "lines": [{ "productId": id(&p), "units": 1 }],
                    "payment": { "credits": 100, "cash": 50 } }),
        )
        .await;
    assert_eq!(sale["customerName"], "Ana");
    assert_eq!(sale["paidCredits"], 100);
    assert_eq!(sale["paidCash"], 50);
    assert_eq!(sale["balanceAfter"], 0);
    assert!(sale["shiftId"].is_null());
    let op_id = sale["creditOperationId"].as_i64().unwrap();
    let (_, op) = app.get(&format!("/api/operations/{op_id}"), &admin).await;
    assert_eq!(op["type"], "COMPRA");
    assert_eq!(op["total"], -100);
    assert_eq!(op["lines"].as_array().unwrap().len(), 1);
    assert_eq!(
        op["lines"][0]["description"],
        format!("Venta {}", sale["folio"].as_str().unwrap())
    );
    assert!(op["lines"][0]["productId"].is_null());
    assert_eq!(app.balance(&staff, c).await, 0);

    // Sin caja abierta el efectivo queda sin turno.
    let cash = app.current_cash(&staff).await;
    assert!(cash["shift"].is_null());
    assert_eq!(cash["unassigned"], 50);

    // Historial del cliente (su ficha).
    let page = app.ok(&format!("/api/sales?customerId={c}"), &staff).await;
    assert_eq!(page["total"], 1);
    // Búsqueda por folio y por cliente.
    let folio = sale["folio"].as_str().unwrap();
    let page = app.ok(&format!("/api/sales?q={folio}"), &admin).await;
    assert_eq!(page["total"], 1);
    let page = app.ok("/api/sales?q=ana", &admin).await;
    assert_eq!(page["total"], 1);
    let page = app.ok("/api/sales?q=caja%20bt", &admin).await;
    assert_eq!(page["total"], 1);
    let page = app.ok("/api/sales?q=pedro", &admin).await;
    assert_eq!(page["total"], 0);
}

#[tokio::test]
async fn idempotencia_de_ventas() {
    let app = TestApp::new().await;
    let (admin, staff, _) = app.setup().await;
    let p = app
        .product(
            &admin,
            json!({ "name": "Dado", "price": 10, "trackStock": true, "stock": 5 }),
        )
        .await;
    let body = json!({ "clientRequestId": "doble-clic", "lines": [{ "productId": id(&p), "units": 1 }],
                       "payment": { "cash": 10 } });
    let (s1, a) = app.post("/api/sales", &staff, body.clone()).await;
    let (s2, b) = app.post("/api/sales", &staff, body).await;
    assert_eq!(s1, StatusCode::CREATED, "{a}");
    assert_eq!(s2, StatusCode::OK, "{b}");
    assert_eq!(a["id"], b["id"]);
    assert_eq!(app.scalar("SELECT COUNT(*) FROM ventas").await, 1);
    assert_eq!(app.scalar("SELECT COUNT(*) FROM caja_movimientos").await, 1);
    assert_eq!(app.stock(&admin, id(&p)).await, 4);
    // El mismo id con otro cliente es un conflicto.
    let c = app.customer(&staff, "Otro").await;
    let (s, _) = app
        .post(
            "/api/sales",
            &staff,
            json!({ "clientRequestId": "doble-clic", "customerId": c,
                    "lines": [{ "productId": id(&p), "units": 1 }], "payment": { "cash": 10 } }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
}

#[tokio::test]
async fn stock_insuficiente_y_venta_en_negativo() {
    let app = TestApp::new().await;
    let (admin, staff, _) = app.setup().await;
    let p = app
        .product(
            &admin,
            json!({ "name": "Funda", "price": 5, "trackStock": true, "stock": 1 }),
        )
        .await;
    let pid = id(&p);
    // Dos líneas del mismo producto se suman.
    let lines = json!([{ "productId": pid, "units": 1 }, { "productId": pid, "units": 1 }]);
    let (s, b) = app
        .sale(&staff, json!({ "lines": lines, "payment": { "cash": 10 } }))
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{b}");
    assert_eq!(code(&b), "INSUFFICIENT_STOCK");
    assert_eq!(b["error"]["productId"], pid);
    assert_eq!(b["error"]["available"], 1);
    assert_eq!(app.stock(&admin, pid).await, 1);

    let sale = app
        .sale_ok(
            &staff,
            json!({ "lines": lines, "payment": { "cash": 10 }, "allowNegativeStock": true }),
        )
        .await;
    assert_eq!(sale["lines"].as_array().unwrap().len(), 2);
    assert_eq!(app.stock(&admin, pid).await, -1);
    // Productos sin control de stock no se bloquean.
    let free = app
        .product(&admin, json!({ "name": "Refresco", "price": 20 }))
        .await;
    app.sale_ok(
        &staff,
        json!({ "lines": [{ "productId": id(&free), "units": 50 }], "payment": { "cash": 1000 } }),
    )
    .await;
    // Producto desactivado → 422.
    app.patch(
        &format!("/api/products/{}", id(&free)),
        &admin,
        json!({ "active": false }),
    )
    .await;
    let (s, _) = app
        .sale(
            &staff,
            json!({ "lines": [{ "productId": id(&free), "units": 1 }],
                               "payment": { "cash": 20 } }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn linea_libre_cambio_de_precio_y_descuento() {
    let app = TestApp::new().await;
    let (admin, staff, _) = app.setup().await;
    let p = app
        .product(
            &admin,
            json!({ "name": "Sobre", "category": "Sobres", "price": 45 }),
        )
        .await;
    let sale = app
        .sale_ok(
            &staff,
            json!({
                "lines": [
                    { "description": "Charizard ex", "unitPrice": 120 },
                    { "description": "Playmat usado", "unitPrice": 80, "units": 2, "category": "Accesorios" },
                    { "productId": id(&p), "units": 2, "unitPrice": 40 }
                ],
                "discount": 20.5,
                "payment": { "cash": 339.5 },
                "note": "Cliente frecuente"
            }),
        )
        .await;
    let lines = sale["lines"].as_array().unwrap();
    assert_eq!(lines[0]["category"], "Cartas sueltas");
    assert_eq!(lines[0]["units"], 1);
    assert!(lines[0]["productId"].is_null());
    assert_eq!(lines[1]["category"], "Accesorios");
    assert_eq!(lines[1]["total"], 160);
    assert_eq!(lines[2]["unitPrice"], 40);
    assert_eq!(lines[2]["description"], "Sobre");
    assert_eq!(sale["subtotal"], 360);
    assert_eq!(sale["discount"], 20.5);
    assert_eq!(sale["total"], 339.5);
    assert_eq!(sale["note"], "Cliente frecuente");

    // Línea libre sin precio o con precio 0, descuento mayor al subtotal.
    for bad in [
        json!({ "lines": [{ "description": "Carta", "unitPrice": 0 }], "payment": { "cash": 0 } }),
        json!({ "lines": [{ "description": "Carta" }], "payment": { "cash": 0 } }),
        json!({ "lines": [{ "description": " ", "unitPrice": 5 }], "payment": { "cash": 5 } }),
        json!({ "lines": [{ "description": "Carta", "unitPrice": 5 }], "discount": 6,
                "payment": { "cash": 0 } }),
        json!({ "lines": [{ "productId": id(&p), "unitPrice": -1 }], "payment": { "cash": 0 } }),
    ] {
        let (s, b) = app.sale(&staff, bad.clone()).await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{bad} → {b}");
    }
    // Precio 0 en una línea de producto (regalo) sí se permite.
    let gift = app
        .sale_ok(
            &staff,
            json!({ "lines": [{ "productId": id(&p), "unitPrice": 0 }], "payment": {} }),
        )
        .await;
    assert_eq!(gift["total"], 0);
}

#[tokio::test]
async fn cancelar_venta_revierte_todo() {
    let app = TestApp::new().await;
    let (admin, staff, _) = app.setup().await;
    let c = app.customer(&staff, "Beto").await;
    app.recharge(&staff, c, 50.0, Some(false)).await;
    let p = app
        .product(
            &admin,
            json!({ "name": "Booster", "price": 40, "trackStock": true, "stock": 6 }),
        )
        .await;
    let pid = id(&p);
    app.open_cash(&staff, 100.0).await;
    let sale = app
        .sale_ok(
            &staff,
            json!({ "customerId": c, "lines": [{ "productId": pid, "units": 2 }],
                    "payment": { "credits": 50, "cash": 30, "cashReceived": 50 } }),
        )
        .await;
    let sid = id(&sale);
    assert_eq!(app.stock(&admin, pid).await, 4);
    assert_eq!(app.balance(&staff, c).await, 0);
    let op_id = sale["creditOperationId"].as_i64().unwrap();

    // El cobro en créditos de una venta no se revierte por separado.
    let (s, b) = app
        .post(
            &format!("/api/operations/{op_id}/reverse"),
            &admin,
            json!({ "reason": "Prueba" }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{b}");

    // STAFF no cancela.
    let url = format!("/api/sales/{sid}/cancel");
    let (s, _) = app
        .post(&url, &staff, json!({ "reason": "Error de captura" }))
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = app.post(&url, &admin, json!({ "reason": "x" })).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);

    let (s, cancelled) = app
        .post(&url, &admin, json!({ "reason": "Error de captura" }))
        .await;
    assert_eq!(s, StatusCode::OK, "{cancelled}");
    assert_eq!(cancelled["status"], "CANCELLED");
    assert_eq!(cancelled["cancelReason"], "Error de captura");
    assert_eq!(cancelled["cancelledBy"], "Admin");
    assert!(cancelled["cancelledAt"].is_string());
    // Créditos devueltos, stock regresado, efectivo fuera de la caja.
    assert_eq!(app.balance(&staff, c).await, 50);
    let (_, op) = app.get(&format!("/api/operations/{op_id}"), &admin).await;
    assert!(op["reversedById"].is_number());
    assert_eq!(app.stock(&admin, pid).await, 6);
    let kardex = app
        .ok(
            &format!("/api/inventory/movements?productId={pid}&type=CANCELACION"),
            &admin,
        )
        .await;
    assert_eq!(kardex["total"], 1);
    assert_eq!(kardex["items"][0]["units"], 2);
    let cash = app.current_cash(&staff).await;
    assert_eq!(cash["shift"]["totals"]["sales"], 30);
    assert_eq!(cash["shift"]["totals"]["cancellations"], -30);
    assert_eq!(cash["shift"]["expected"], 100);
    assert_eq!(cash["shift"]["salesCount"], 0);

    // Doble cancelación.
    let (s, b) = app
        .post(&url, &admin, json!({ "reason": "Otra vez" }))
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{b}");
    let (s, _) = app
        .post(
            "/api/sales/9999/cancel",
            &admin,
            json!({ "reason": "Nada" }),
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    // Filtro por estado.
    let page = app.ok("/api/sales?status=CANCELLED", &admin).await;
    assert_eq!(page["total"], 1);
    let page = app.ok("/api/sales?status=COMPLETED", &admin).await;
    assert_eq!(page["total"], 0);
    // Actividad.
    let acts = app.ok("/api/activity?limit=50", &admin).await;
    let text = acts.to_string();
    assert!(text.contains("SALE_CREATED") && text.contains("SALE_CANCELLED"));
}

#[tokio::test]
async fn permisos_de_la_fase_8() {
    let app = TestApp::new().await;
    let (admin, staff, tv) = app.setup().await;
    let p = app
        .product(
            &admin,
            json!({ "name": "Mazo", "price": 300, "cost": 210.5, "trackStock": true, "stock": 2,
                    "minStock": 3, "barcodes": ["7501"] }),
        )
        .await;
    assert_eq!(p["cost"], 210.5);
    assert_eq!(p["lowStock"], true);
    // STAFF no ve el costo.
    let list = app.ok("/api/products", &staff).await;
    assert!(list[0]["cost"].is_null());
    assert_eq!(list[0]["minStock"], 3);
    let by_code = app.ok("/api/products/by-code/7501", &staff).await;
    assert!(by_code["cost"].is_null());

    // PANTALLA: nada de la fase 8.
    for uri in [
        "/api/sales",
        "/api/sales/1",
        "/api/cash/current",
        "/api/cash/shifts",
        "/api/products/by-code/7501",
        "/api/inventory/movements",
        "/api/inventory/summary",
        "/api/reports/sales",
    ] {
        let (s, _) = app.get(uri, &tv).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{uri}");
    }
    let (s, _) = app
        .post("/api/cash/open", &tv, json!({ "openingFloat": 0 }))
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = app
        .sale(
            &tv,
            json!({ "lines": [{ "description": "x", "unitPrice": 1 }], "payment": { "cash": 1 } }),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // STAFF: sin ajustes, resumen ni reportes.
    let (s, _) = app
        .post(
            "/api/inventory/adjustments",
            &staff,
            json!({ "productId": id(&p), "delta": 1, "reason": "Conteo" }),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    for uri in [
        "/api/inventory/summary",
        "/api/reports/sales",
        "/api/reports/sales.csv",
    ] {
        let (s, _) = app.get(uri, &staff).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{uri}");
    }
    // STAFF solo ve las ventas y cortes de hoy aunque pida otro rango.
    let pool = app.state.db.pool().await;
    app.sale_ok(
        &staff,
        json!({ "lines": [{ "description": "Carta", "unitPrice": 5 }],
                                "payment": { "cash": 5 } }),
    )
    .await;
    sqlx::query("UPDATE ventas SET creado_en = '2020-01-01T12:00:00Z'")
        .execute(&pool)
        .await
        .unwrap();
    let page = app
        .ok("/api/sales?from=2019-01-01&to=2030-01-01", &staff)
        .await;
    assert_eq!(page["total"], 0);
    let page = app
        .ok("/api/sales?from=2019-01-01&to=2030-01-01", &admin)
        .await;
    assert_eq!(page["total"], 1);
}

// ---------------------------------------------------------------------------
// Caja
// ---------------------------------------------------------------------------

#[tokio::test]
async fn caja_abrir_movimientos_y_cerrar() {
    let app = TestApp::new().await;
    let (admin, staff, _) = app.setup().await;

    // Sin caja abierta.
    let cash = app.current_cash(&staff).await;
    assert!(cash["shift"].is_null());
    assert_eq!(cash["unassigned"], 0);
    let (s, _) = app
        .post(
            "/api/cash/movements",
            &staff,
            json!({ "type": "INGRESO", "amount": 10, "description": "Cambio" }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, _) = app
        .post("/api/cash/close", &staff, json!({ "counted": 0 }))
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, _) = app
        .post("/api/cash/open", &staff, json!({ "openingFloat": -1 }))
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);

    let shift = app.open_cash(&staff, 500.0).await;
    assert_eq!(shift["openingFloat"], 500);
    assert_eq!(shift["openedBy"], "Caja");
    assert_eq!(shift["expected"], 500);
    assert!(shift["closedAt"].is_null());
    assert!(shift["difference"].is_null());
    let (s, b) = app
        .post("/api/cash/open", &admin, json!({ "openingFloat": 100 }))
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{b}");

    for (kind, amount, desc) in [
        ("INGRESO", 200.0, "Cambio del banco"),
        ("RETIRO", 300.0, "Retiro a caja fuerte"),
        ("GASTO", 45.5, "Garrafón de agua"),
    ] {
        let (s, m) = app
            .post(
                "/api/cash/movements",
                &staff,
                json!({ "type": kind, "amount": amount, "description": desc }),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{m}");
        assert_eq!(m["type"], kind);
        assert_eq!(m["shiftId"], shift["id"]);
        assert_eq!(m["userName"], "Caja");
    }
    for bad in [
        json!({ "type": "VENTA", "amount": 1, "description": "Manual" }),
        json!({ "type": "GASTO", "amount": 0, "description": "Nada" }),
        json!({ "type": "GASTO", "amount": 5, "description": "ab" }),
    ] {
        let (s, _) = app.post("/api/cash/movements", &staff, bad).await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    }
    app.sale_ok(
        &staff,
        json!({ "lines": [{ "description": "Carta", "unitPrice": 100 }],
                                "payment": { "cash": 100 } }),
    )
    .await;

    let cur = app.current_cash(&staff).await["shift"].clone();
    assert_eq!(cur["totals"]["income"], 200);
    assert_eq!(cur["totals"]["withdrawals"], -300);
    assert_eq!(cur["totals"]["expenses"], -45.5);
    assert_eq!(cur["totals"]["sales"], 100);
    assert_eq!(cur["expected"], 454.5);

    let (s, closed) = app
        .post(
            "/api/cash/close",
            &staff,
            json!({ "counted": 450, "note": "Faltó cambio" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{closed}");
    assert_eq!(closed["expected"], 454.5);
    assert_eq!(closed["counted"], 450);
    assert_eq!(closed["difference"], -4.5);
    assert_eq!(closed["closedBy"], "Caja");
    assert_eq!(closed["note"], "Faltó cambio");
    assert!(closed["closedAt"].is_string());

    // Ya cerrada: no hay turno; una venta en efectivo queda sin turno.
    let (s, _) = app
        .post(
            "/api/cash/movements",
            &staff,
            json!({ "type": "INGRESO", "amount": 10, "description": "Cambio" }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    app.sale_ok(
        &staff,
        json!({ "lines": [{ "description": "Carta", "unitPrice": 7 }],
                                "payment": { "cash": 7 } }),
    )
    .await;
    let cash = app.current_cash(&staff).await;
    assert!(cash["shift"].is_null());
    assert_eq!(cash["unassigned"], 7);

    // Historial y detalle con movimientos; el esperado queda fijo.
    let page = app.ok("/api/cash/shifts", &staff).await;
    assert_eq!(page["total"], 1);
    assert_eq!(page["items"][0]["expected"], 454.5);
    assert!(page["items"][0].get("movements").is_none());
    let detail = app
        .ok(&format!("/api/cash/shifts/{}", shift["id"]), &staff)
        .await;
    let movements = detail["movements"].as_array().unwrap();
    assert_eq!(movements.len(), 4);
    assert_eq!(movements[1]["amount"], -300);
    assert_eq!(detail["salesCount"], 1);
    let (s, _) = app.get("/api/cash/shifts/999", &staff).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Se puede abrir un turno nuevo.
    app.open_cash(&admin, 0.0).await;
    let dash = app.ok("/api/dashboard", &staff).await;
    assert_eq!(dash["cash"]["open"], true);
    assert_eq!(dash["cash"]["expected"], 0);
    assert_eq!(dash["today"]["sales"]["count"], 2);
    assert_eq!(dash["today"]["sales"]["total"], 107);
    assert_eq!(dash["today"]["sales"]["cash"], 107);
    assert_eq!(dash["today"]["sales"]["credits"], 0);
    let acts = app.ok("/api/activity?limit=50", &admin).await.to_string();
    for a in ["CASH_OPENED", "CASH_MOVEMENT", "CASH_CLOSED"] {
        assert!(acts.contains(a), "{a}");
    }
}

#[tokio::test]
async fn inscripcion_en_efectivo_y_recargas_en_la_caja() {
    let app = TestApp::new().await;
    let (admin, staff, _) = app.setup().await;
    app.open_cash(&staff, 0.0).await;
    let (s, t) = app
        .post(
            "/api/tournaments",
            &staff,
            json!({ "name": "Semanal", "gameId": 1, "scheduledAt": "2030-01-01T18:00:00Z",
                    "config": { "entryFee": 50 } }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{t}");
    let tid = t["tournament"]["id"].as_i64().unwrap();
    let url = format!("/api/tournaments/{tid}/registrations");
    let a = app.customer(&staff, "Efectivo").await;
    let b = app.customer(&staff, "Gratis").await;
    let (s, reg) = app
        .post(&url, &staff, json!({ "customerId": a, "payment": "CASH" }))
        .await;
    assert_eq!(s, StatusCode::CREATED, "{reg}");
    let (s, _) = app
        .post(&url, &staff, json!({ "customerId": b, "payment": "FREE" }))
        .await;
    assert_eq!(s, StatusCode::CREATED);

    let cur = app.current_cash(&staff).await["shift"].clone();
    assert_eq!(cur["totals"]["registrations"], 50);
    assert_eq!(cur["expected"], 50);

    let (s, _) = app
        .call(
            Method::DELETE,
            &format!("{url}/{}", id(&reg)),
            Some(&staff),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let cur = app.current_cash(&staff).await["shift"].clone();
    assert_eq!(cur["totals"]["registrationRefunds"], -50);
    assert_eq!(cur["expected"], 0);
    let detail = app
        .ok(&format!("/api/cash/shifts/{}", cur["id"]), &staff)
        .await;
    let mv = &detail["movements"].as_array().unwrap()[1];
    assert_eq!(mv["type"], "DEVOLUCION_INSCRIPCION");
    assert_eq!(mv["registrationId"], id(&reg));

    // Recargas: por defecto en efectivo; la cortesía no entra a la caja.
    let op = app.recharge(&staff, a, 200.0, None).await;
    assert_eq!(op["paidCash"], true);
    let op2 = app.recharge(&staff, a, 30.0, Some(false)).await;
    assert_eq!(op2["paidCash"], false);
    let cur = app.current_cash(&staff).await["shift"].clone();
    assert_eq!(cur["totals"]["recharges"], 200);
    assert_eq!(cur["expected"], 200);
    // Revertir la recarga no saca efectivo automáticamente.
    let (s, _) = app
        .post(
            &format!("/api/operations/{}/reverse", id(&op)),
            &admin,
            json!({ "reason": "Error" }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    let cur = app.current_cash(&staff).await["shift"].clone();
    assert_eq!(cur["expected"], 200);
}

// ---------------------------------------------------------------------------
// Productos e inventario
// ---------------------------------------------------------------------------

#[tokio::test]
async fn codigos_de_barras_unicos_y_busqueda() {
    let app = TestApp::new().await;
    let (admin, staff, _) = app.setup().await;
    let p = app
        .product(
            &admin,
            json!({ "name": "Sobre EX-08", "price": 45, "barcodes": [" 7501234567890 ", "INT-1", "INT-1"] }),
        )
        .await;
    assert_eq!(p["barcodes"], json!(["7501234567890", "INT-1"]));
    assert!(p["cost"].is_null());
    assert!(p["minStock"].is_null());
    assert_eq!(p["lowStock"], false);

    let (s, b) = app
        .post(
            "/api/products",
            &admin,
            json!({ "name": "Otro", "price": 1, "barcodes": ["INT-1"] }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{b}");
    assert!(
        b["error"]["message"]
            .as_str()
            .unwrap()
            .contains("Sobre EX-08")
    );
    let (s, _) = app
        .post(
            "/api/products",
            &admin,
            json!({ "name": "Otro", "price": 1, "barcodes": [""] }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let long = "9".repeat(65);
    let (s, _) = app
        .post(
            "/api/products",
            &admin,
            json!({ "name": "Otro", "price": 1, "barcodes": [long] }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);

    let found = app.ok("/api/products/by-code/7501234567890", &staff).await;
    assert_eq!(found["id"], p["id"]);
    let (s, b) = app.get("/api/products/by-code/0000", &staff).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(code(&b), "NOT_FOUND");
    // Por código exacto en el listado, pero no por fragmento.
    let list = app.ok("/api/products?q=7501234567890", &staff).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    let list = app.ok("/api/products?q=sobre", &staff).await;
    assert_eq!(list.as_array().unwrap().len(), 1);

    // PATCH reemplaza la lista; el código liberado se puede reutilizar.
    let uri = format!("/api/products/{}", id(&p));
    let (s, upd) = app
        .patch(&uri, &admin, json!({ "barcodes": ["7501234567890"] }))
        .await;
    assert_eq!(s, StatusCode::OK, "{upd}");
    assert_eq!(upd["barcodes"], json!(["7501234567890"]));
    let other = app
        .product(
            &admin,
            json!({ "name": "Otro", "price": 1, "barcodes": ["INT-1"] }),
        )
        .await;
    let (s, _) = app
        .patch(
            &format!("/api/products/{}", id(&other)),
            &admin,
            json!({ "barcodes": ["7501234567890"] }),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT);
    // Un producto desactivado no se encuentra por código.
    app.patch(&uri, &admin, json!({ "active": false })).await;
    let (s, _) = app.get("/api/products/by-code/7501234567890", &staff).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    // Costo y existencia mínima editables (null los quita).
    let (_, upd) = app
        .patch(
            &format!("/api/products/{}", id(&other)),
            &admin,
            json!({ "cost": 0.5, "minStock": 0 }),
        )
        .await;
    assert_eq!(upd["cost"], 0.5);
    assert_eq!(upd["minStock"], 0);
    let (_, upd) = app
        .patch(
            &format!("/api/products/{}", id(&other)),
            &admin,
            json!({ "cost": null }),
        )
        .await;
    assert!(upd["cost"].is_null());
    let (s, _) = app
        .patch(
            &format!("/api/products/{}", id(&other)),
            &admin,
            json!({ "cost": -1 }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn entradas_ajustes_y_resumen_de_inventario() {
    let app = TestApp::new().await;
    let (admin, staff, _) = app.setup().await;
    let a = app
        .product(
            &admin,
            json!({ "name": "Caja", "price": 1000, "trackStock": true, "stock": 1,
                                 "cost": 700, "minStock": 2 }),
        )
        .await;
    let b = app
        .product(
            &admin,
            json!({ "name": "Sobre", "price": 50, "trackStock": true }),
        )
        .await;
    let untracked = app
        .product(&admin, json!({ "name": "Servicio", "price": 10 }))
        .await;
    let (aid, bid) = (id(&a), id(&b));

    let low = app.ok("/api/products?lowStock=true", &staff).await;
    assert_eq!(low.as_array().unwrap().len(), 1);
    assert_eq!(low[0]["id"], aid);

    // STAFF: entrada sin costo (se ignora el que mande).
    let (s, e) = app
        .post(
            "/api/inventory/entries",
            &staff,
            json!({ "note": "Pedido 15", "lines": [
                { "productId": aid, "units": 3, "unitCost": 1 },
                { "productId": bid, "units": 24 }
            ] }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{e}");
    let mvs = e["movements"].as_array().unwrap();
    assert_eq!(mvs.len(), 2);
    assert_eq!(mvs[0]["type"], "ENTRADA");
    assert_eq!(mvs[0]["units"], 3);
    assert_eq!(mvs[0]["stockAfter"], 4);
    assert_eq!(mvs[0]["reason"], "Pedido 15");
    assert!(mvs[0]["unitCost"].is_null());
    assert_eq!(mvs[1]["stockAfter"], 24);
    let prod = app.ok("/api/products?q=caja", &admin).await;
    assert_eq!(prod[0]["cost"], 700);
    assert_eq!(prod[0]["lowStock"], false);

    // ADMIN: el costo se actualiza al último.
    let (s, e) = app
        .post(
            "/api/inventory/entries",
            &admin,
            json!({ "lines": [{ "productId": bid, "units": 12, "unitCost": 32.5 }] }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{e}");
    assert_eq!(e["movements"][0]["unitCost"], 32.5);
    let list = app.ok("/api/products?q=sobre", &admin).await;
    assert_eq!(list[0]["cost"], 32.5);
    assert_eq!(list[0]["stock"], 36);

    for bad in [
        json!({ "lines": [{ "productId": id(&untracked), "units": 1 }] }),
        json!({ "lines": [{ "productId": aid, "units": 0 }] }),
        json!({ "lines": [] }),
        json!({ "lines": [{ "productId": 999, "units": 1 }] }),
    ] {
        let (s, body) = app
            .post("/api/inventory/entries", &staff, bad.clone())
            .await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {body}");
    }

    // Ajustes (ADMIN).
    let (s, m) = app
        .post(
            "/api/inventory/adjustments",
            &admin,
            json!({ "productId": bid, "newStock": 30, "reason": "Conteo físico" }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{m}");
    assert_eq!(m["type"], "AJUSTE");
    assert_eq!(m["units"], -6);
    assert_eq!(m["stockAfter"], 30);
    assert_eq!(m["userName"], "Admin");
    let (s, m) = app
        .post(
            "/api/inventory/adjustments",
            &admin,
            json!({ "productId": bid, "delta": -2, "reason": "Merma" }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{m}");
    assert_eq!(m["stockAfter"], 28);
    for bad in [
        json!({ "productId": bid, "delta": 1, "reason": "ab" }),
        json!({ "productId": bid, "reason": "Conteo" }),
        json!({ "productId": bid, "delta": 1, "newStock": 3, "reason": "Conteo" }),
        json!({ "productId": bid, "newStock": 28, "reason": "Conteo" }),
        json!({ "productId": id(&untracked), "delta": 1, "reason": "Conteo" }),
    ] {
        let (s, _) = app
            .post("/api/inventory/adjustments", &admin, bad.clone())
            .await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }
    // stockDelta del PATCH queda como ajuste "Ajuste".
    let (_, upd) = app
        .patch(
            &format!("/api/products/{bid}"),
            &admin,
            json!({ "stockDelta": 2 }),
        )
        .await;
    assert_eq!(upd["stock"], 30);
    let kardex = app
        .ok(
            &format!("/api/inventory/movements?productId={bid}&limit=1"),
            &staff,
        )
        .await;
    assert_eq!(kardex["total"], 5);
    assert_eq!(kardex["items"][0]["reason"], "Ajuste");
    assert_eq!(kardex["items"][0]["units"], 2);
    let (s, _) = app.get("/api/inventory/movements?type=OTRO", &staff).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let kardex = app
        .ok("/api/inventory/movements?type=ENTRADA", &staff)
        .await;
    assert_eq!(kardex["total"], 3);

    // Resumen: Caja 4 × (700 | 1000), Sobre 30 × (32.5 | 50).
    let sum = app.ok("/api/inventory/summary", &admin).await;
    assert_eq!(sum["products"], 2);
    assert_eq!(sum["units"], 34);
    assert_eq!(sum["costValue"], 4.0 * 700.0 + 30.0 * 32.5);
    assert_eq!(sum["saleValue"], 4 * 1000 + 30 * 50);
    assert_eq!(sum["lowStock"].as_array().unwrap().len(), 0);

    // Compra con créditos de la fase 2: COMPRA_CREDITO en el kárdex.
    let c = app.customer(&staff, "Fase2").await;
    app.recharge(&staff, c, 500.0, Some(false)).await;
    let (s, op) = app
        .post(
            "/api/operations",
            &staff,
            json!({ "clientRequestId": uuid(), "customerId": c, "type": "COMPRA",
                    "lines": [{ "productId": bid, "units": 3 }] }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{op}");
    let kardex = app
        .ok(
            &format!("/api/inventory/movements?productId={bid}&type=COMPRA_CREDITO"),
            &staff,
        )
        .await;
    assert_eq!(kardex["items"][0]["units"], -3);
    assert_eq!(kardex["items"][0]["stockAfter"], 27);
    app.post(
        &format!("/api/operations/{}/reverse", id(&op)),
        &admin,
        json!({ "reason": "Error" }),
    )
    .await;
    let kardex = app
        .ok(
            &format!("/api/inventory/movements?productId={bid}&type=COMPRA_CREDITO"),
            &staff,
        )
        .await;
    assert_eq!(kardex["total"], 2);
    assert_eq!(kardex["items"][0]["units"], 3);
    assert_eq!(kardex["items"][0]["stockAfter"], 30);
    let acts = app.ok("/api/activity?limit=50", &admin).await.to_string();
    assert!(acts.contains("INVENTORY_ENTRY") && acts.contains("INVENTORY_ADJUSTED"));
}

// ---------------------------------------------------------------------------
// Reportes
// ---------------------------------------------------------------------------

#[tokio::test]
async fn reportes_de_ventas_y_csv() {
    let app = TestApp::new().await;
    let (admin, staff, _) = app.setup().await;
    let c = app.customer(&staff, "=Cliente").await;
    app.recharge(&staff, c, 100.0, Some(false)).await;
    let a = app
        .product(
            &admin,
            json!({ "name": "Sobre", "category": "Sobres", "price": 50, "cost": 30 }),
        )
        .await;
    let b = app
        .product(
            &admin,
            json!({ "name": "Dado", "category": "Accesorios", "price": 20 }),
        )
        .await;
    // Venta 1: 2 sobres + carta suelta 100, descuento 10 → 190 (efectivo).
    app.sale_ok(
        &staff,
        json!({ "lines": [{ "productId": id(&a), "units": 2 },
                          { "description": "Pikachu, promo", "unitPrice": 100 }],
                "discount": 10, "payment": { "cash": 190 } }),
    )
    .await;
    // Venta 2: dado con cliente, todo en créditos.
    app.sale_ok(
        &admin,
        json!({ "customerId": c, "lines": [{ "productId": id(&b), "units": 1 }],
                "payment": { "credits": 20 } }),
    )
    .await;
    // Venta 3: cancelada.
    let v3 = app
        .sale_ok(
            &staff,
            json!({ "lines": [{ "productId": id(&a), "units": 1 }], "payment": { "cash": 50 } }),
        )
        .await;
    let (s, _) = app
        .post(
            &format!("/api/sales/{}/cancel", id(&v3)),
            &admin,
            json!({ "reason": "Devolución" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK);

    let r = app.ok("/api/reports/sales", &admin).await;
    assert_eq!(r["count"], 2);
    assert_eq!(r["total"], 210);
    assert_eq!(r["cash"], 190);
    assert_eq!(r["credits"], 20);
    assert_eq!(r["discount"], 10);
    assert_eq!(r["cancelled"], json!({ "count": 1, "total": 50 }));
    assert_eq!(r["linesWithoutCost"], 2);
    assert_eq!(r["byDay"].as_array().unwrap().len(), 1);
    assert_eq!(r["byDay"][0]["count"], 2);
    assert_eq!(r["byDay"][0]["total"], 210);
    let cats = r["byCategory"].as_array().unwrap();
    // Orden: total descendente y, si empatan, por nombre.
    assert_eq!(cats.len(), 3);
    assert_eq!(cats[0]["category"], "Cartas sueltas");
    assert_eq!(cats[0]["total"], 100);
    assert_eq!(cats[0]["cost"], 0);
    assert_eq!(cats[1]["category"], "Sobres");
    assert_eq!(cats[1]["total"], 100);
    assert_eq!(cats[1]["cost"], 60);
    assert_eq!(cats[1]["profit"], 40);
    assert_eq!(cats[2]["category"], "Accesorios");
    let prods = r["byProduct"].as_array().unwrap();
    assert_eq!(prods.len(), 2);
    assert_eq!(prods[0]["name"], "Sobre");
    assert_eq!(prods[0]["units"], 2);
    assert_eq!(prods[0]["profit"], 40);
    assert_eq!(prods[1]["cost"], 0);
    let users = r["byUser"].as_array().unwrap();
    assert_eq!(users[0]["userName"], "Caja");
    assert_eq!(users[0]["total"], 190);

    // Top de productos: cuenta las ventas COMPLETED.
    let top = app.ok("/api/reports/top-products", &admin).await;
    assert_eq!(top[0]["name"], "Sobre");
    assert_eq!(top[0]["units"], 2);
    assert_eq!(top[0]["total"], 100);

    // CSV: BOM, encabezado y una fila por línea (incluidas las canceladas).
    let raw = app
        .raw(Method::GET, "/api/reports/sales.csv", Some(&admin), None)
        .await;
    assert_eq!(raw.status, StatusCode::OK);
    assert!(
        raw.headers[header::CONTENT_DISPOSITION]
            .to_str()
            .unwrap()
            .contains("ventas_")
    );
    let text = String::from_utf8(raw.bytes).unwrap();
    assert!(text.starts_with('\u{FEFF}'));
    let rows: Vec<&str> = text.trim_end().split("\r\n").collect();
    assert_eq!(
        rows[0].trim_start_matches('\u{FEFF}'),
        "fecha_local,folio,estado,cliente,descripcion,categoria,unidades,precio_unitario,total_linea,descuento_venta,pago_efectivo,pago_creditos,usuario"
    );
    assert_eq!(rows.len(), 5);
    assert!(
        rows[1].contains("V-000001,COMPLETED,Público general,Sobre,Sobres,2,50,100,10,190,0,Caja")
    );
    assert!(rows[2].contains("\"Pikachu, promo\""));
    assert!(rows[3].contains("'=Cliente"));
    assert!(rows[4].contains("CANCELLED"));
    let (s, _) = app
        .get("/api/reports/sales?from=2026-02-01&to=2026-01-01", &admin)
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
}

// ---------------------------------------------------------------------------
// Migración
// ---------------------------------------------------------------------------

#[tokio::test]
async fn migracion_con_productos_existentes() {
    use sqlx::{
        migrate::Migrator,
        sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    };
    use std::borrow::Cow;

    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("tcg-store-manager.db");
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(&db)
                .create_if_missing(true),
        )
        .await
        .unwrap();
    // Base de datos de la fase 7 (migraciones 0001..0006).
    let mut old = Migrator::new(std::path::Path::new(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/migrations"
    )))
    .await
    .unwrap();
    old.migrations = Cow::Owned(
        old.migrations
            .iter()
            .filter(|m| m.version <= 6)
            .cloned()
            .collect(),
    );
    old.run(&pool).await.unwrap();
    for (name, track, stock) in [
        ("Caja", 1, Some(7)),
        ("Sobre", 1, None),
        ("Refresco", 0, None),
    ] {
        sqlx::query(
            "INSERT INTO productos (nombre, precio_c, controlar_stock, stock, busqueda, creado_en,
                                    actualizado_en)
             VALUES (?, 1000, ?, ?, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        )
        .bind(name)
        .bind(track)
        .bind(stock)
        .bind(name.to_lowercase())
        .execute(&pool)
        .await
        .unwrap();
    }
    pool.close().await;

    // Al abrir la app se aplica la 0007.
    let app = TestApp::open(dir).await;
    let rows: Vec<(i64, String, i64, i64, String)> = sqlx::query_as(
        "SELECT producto_id, tipo, unidades, stock_resultante, motivo
         FROM inventario_movimientos ORDER BY producto_id",
    )
    .fetch_all(&app.state.db.pool().await)
    .await
    .unwrap();
    assert_eq!(
        rows,
        vec![
            (1, "AJUSTE".into(), 7, 7, "Existencia inicial".into()),
            (2, "AJUSTE".into(), 0, 0, "Existencia inicial".into()),
        ]
    );
    assert_eq!(
        app.scalar("SELECT COUNT(*) FROM operaciones WHERE pago_efectivo = 1")
            .await,
        0
    );
    let (admin, _, _) = app.setup().await;
    let list = app.ok("/api/products", &admin).await;
    assert_eq!(list.as_array().unwrap().len(), 3);
    assert_eq!(list[0]["barcodes"], json!([]));
}

#[tokio::test]
async fn cancelar_torneo_devuelve_efectivo_de_inscripciones() {
    let app = TestApp::new().await;
    let (admin, staff, _) = app.setup().await;
    app.open_cash(&staff, 0.0).await;
    let (s, t) = app
        .post(
            "/api/tournaments",
            &staff,
            json!({ "name": "Cancelable", "gameId": 1, "scheduledAt": "2030-01-01T18:00:00Z",
                    "config": { "entryFee": 40 } }),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{t}");
    let tid = t["tournament"]["id"].as_i64().unwrap();
    let url = format!("/api/tournaments/{tid}/registrations");
    for (name, payment) in [("Uno", "CASH"), ("Dos", "CASH"), ("Tres", "FREE")] {
        let c = app.customer(&staff, name).await;
        let (s, r) = app
            .post(&url, &staff, json!({ "customerId": c, "payment": payment }))
            .await;
        assert_eq!(s, StatusCode::CREATED, "{r}");
    }
    assert_eq!(app.current_cash(&staff).await["shift"]["expected"], 80);
    let (s, r) = app
        .post(
            &format!("/api/tournaments/{tid}/cancel"),
            &admin,
            json!({ "reason": "Lluvia" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let cur = app.current_cash(&staff).await["shift"].clone();
    assert_eq!(cur["totals"]["registrationRefunds"], -80);
    assert_eq!(cur["expected"], 0);
}
