//! Pruebas de integración del router (sin Tauri) con una BD temporal.

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Method, Request, StatusCode, header},
};
use serde_json::{Value, json};
use tcg_store_manager_lib::{AppState, backup, build_router};
use tempfile::TempDir;
use tower::ServiceExt;

struct TestApp {
    _dir: TempDir,
    state: AppState,
    router: Router,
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
        let req = match body {
            Some(b) => req
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(b.to_string())),
            None => req.body(Body::empty()),
        }
        .unwrap();
        let res = self.router.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
        let value = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes)
                .unwrap_or(Value::String(String::from_utf8_lossy(&bytes).into_owned()))
        };
        (status, value)
    }

    async fn get(&self, uri: &str, token: Option<&str>) -> (StatusCode, Value) {
        self.call(Method::GET, uri, token, None).await
    }

    async fn post(&self, uri: &str, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        self.call(Method::POST, uri, token, Some(body)).await
    }

    /// Hace el setup inicial y devuelve el token del admin.
    async fn setup(&self) -> String {
        let (status, body) = self
            .post(
                "/api/setup",
                None,
                json!({ "storeName": "Tienda Demo", "adminName": "Admin", "pin": "1234" }),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["token"].as_str().unwrap().to_string()
    }

    async fn login(&self, user_id: i64, pin: &str) -> (StatusCode, Value) {
        self.post(
            "/api/auth/login",
            None,
            json!({ "userId": user_id, "pin": pin }),
        )
        .await
    }
}

fn error_code(body: &Value) -> &str {
    body["error"]["code"].as_str().unwrap_or_default()
}

#[tokio::test]
async fn health_and_games() {
    let app = TestApp::new().await;
    let (status, body) = app.get("/api/health", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
    assert_eq!(body["version"], env!("CARGO_PKG_VERSION"));
    assert!(
        body["dbPath"]
            .as_str()
            .unwrap()
            .ends_with("tcg-store-manager.db")
    );

    // Juegos requieren sesión.
    let (status, body) = app.get("/api/games", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(error_code(&body), "UNAUTHORIZED");

    let token = app.setup().await;
    let (status, games) = app.get("/api/games", Some(&token)).await;
    assert_eq!(status, StatusCode::OK);
    let games = games.as_array().unwrap();
    assert_eq!(games.len(), 3);
    assert_eq!(games[0]["name"], "Digimon");
    assert_eq!(games[0]["slug"], "digimon");
    assert_eq!(games[0]["tiebreakerPreset"], "BANDAI");
    assert_eq!(games[0]["winPoints"], 3);
    assert_eq!(games[0]["drawPoints"], 1);
    assert_eq!(games[0]["allowDraws"], true);
    assert_eq!(games[0]["mwFloor"], 0.33);
    assert_eq!(games[0]["mwCap"], 1.0);
    assert_eq!(games[0]["color"], "#F28C28");
    assert_eq!(games[0]["active"], true);
    assert_eq!(games[1]["name"], "Pokémon");
    assert_eq!(games[1]["tiebreakerPreset"], "POKEMON");
    assert_eq!(games[1]["mwFloor"], 0.25);
    assert_eq!(games[1]["color"], "#FFCB05");
    assert_eq!(games[2]["name"], "Yu-Gi-Oh!");
    assert_eq!(games[2]["slug"], "yugioh");
    assert_eq!(games[2]["tiebreakerPreset"], "KONAMI");
    assert!(games[2]["mwFloor"].is_null());
    assert!(games[2]["mwCap"].is_null());
    assert_eq!(games[2]["color"], "#8E44AD");
}

#[tokio::test]
async fn setup_login_me_users_flow() {
    let app = TestApp::new().await;

    let (_, body) = app.get("/api/setup/status", None).await;
    assert_eq!(body["needsSetup"], true);

    // Login antes del setup.
    let (status, body) = app.login(1, "1234").await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error_code(&body), "SETUP_REQUIRED");

    // PIN inválido en el setup.
    let (status, body) = app
        .post(
            "/api/setup",
            None,
            json!({ "storeName": "GG", "adminName": "Admin", "pin": "12a4" }),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(error_code(&body), "VALIDATION");

    let token = app.setup().await;
    let (_, body) = app.get("/api/setup/status", None).await;
    assert_eq!(body["needsSetup"], false);

    // Segundo setup: 409.
    let (status, body) = app
        .post(
            "/api/setup",
            None,
            json!({ "storeName": "X", "adminName": "Otro", "pin": "1234" }),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error_code(&body), "CONFLICT");

    // me
    let (status, me) = app.get("/api/auth/me", Some(&token)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me["name"], "Admin");
    assert_eq!(me["role"], "ADMIN");
    assert_eq!(me["active"], true);
    assert!(me["createdAt"].as_str().unwrap().ends_with('Z'));
    assert!(me["lastLoginAt"].is_string());
    let admin_id = me["id"].as_i64().unwrap();

    // Login normal.
    let (status, body) = app.login(admin_id, "1234").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["token"].as_str().unwrap().len(), 64);
    assert_eq!(body["user"]["id"], admin_id);
    assert!(body["expiresAt"].as_str().unwrap().ends_with('Z'));

    // Crear usuario STAFF.
    let (status, staff) = app
        .post(
            "/api/users",
            Some(&token),
            json!({ "name": "Ana", "role": "STAFF", "pin": "5678" }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{staff}");
    assert_eq!(staff["role"], "STAFF");
    assert!(staff["lastLoginAt"].is_null());
    let staff_id = staff["id"].as_i64().unwrap();

    // Nombre duplicado sin distinguir mayúsculas.
    let (status, body) = app
        .post(
            "/api/users",
            Some(&token),
            json!({ "name": "ANA", "role": "STAFF", "pin": "5678" }),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error_code(&body), "CONFLICT");

    // Rol inválido.
    let (status, _) = app
        .post(
            "/api/users",
            Some(&token),
            json!({ "name": "Luis", "role": "JEFE", "pin": "5678" }),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // Lista de login: solo activos.
    let (_, users) = app.get("/api/auth/users", None).await;
    assert_eq!(users.as_array().unwrap().len(), 2);
    assert!(users[0].get("id").is_some() && users[0].get("role").is_some());

    // STAFF no puede administrar usuarios.
    let (_, body) = app.login(staff_id, "5678").await;
    let staff_token = body["token"].as_str().unwrap().to_string();
    let (status, body) = app.get("/api/users", Some(&staff_token)).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(error_code(&body), "FORBIDDEN");

    // No se puede desactivar ni degradar al último admin.
    let uri = format!("/api/users/{admin_id}");
    let (status, body) = app
        .call(
            Method::PATCH,
            &uri,
            Some(&token),
            Some(json!({ "active": false })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    let (status, _) = app
        .call(
            Method::PATCH,
            &uri,
            Some(&token),
            Some(json!({ "role": "STAFF" })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Con otro admin sí se puede.
    let staff_uri = format!("/api/users/{staff_id}");
    let (status, body) = app
        .call(
            Method::PATCH,
            &staff_uri,
            Some(&token),
            Some(json!({ "role": "ADMIN" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["role"], "ADMIN");
    let (status, body) = app
        .call(
            Method::PATCH,
            &staff_uri,
            Some(&token),
            Some(json!({ "role": "STAFF", "name": "Ana María" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], "Ana María");

    // Desactivar a Ana invalida su sesión y la saca del login.
    let (status, body) = app
        .call(
            Method::PATCH,
            &staff_uri,
            Some(&token),
            Some(json!({ "active": false })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["active"], false);
    let (status, _) = app.get("/api/auth/me", Some(&staff_token)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (_, users) = app.get("/api/auth/users", None).await;
    assert_eq!(users.as_array().unwrap().len(), 1);
    let (_, all) = app.get("/api/users", Some(&token)).await;
    assert_eq!(all.as_array().unwrap().len(), 2);

    // Logout invalida el token.
    let (status, _) = app
        .call(Method::POST, "/api/auth/logout", Some(&token), None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = app.get("/api/auth/me", Some(&token)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn pin_lockout_after_five_failures() {
    let app = TestApp::new().await;
    let token = app.setup().await;
    let (_, me) = app.get("/api/auth/me", Some(&token)).await;
    let id = me["id"].as_i64().unwrap();

    for _ in 0..4 {
        let (status, body) = app.login(id, "9999").await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(error_code(&body), "INVALID_PIN");
        assert_eq!(body["error"]["message"], "PIN incorrecto");
    }
    let (status, body) = app.login(id, "9999").await;
    assert_eq!(status, StatusCode::LOCKED);
    assert_eq!(error_code(&body), "LOCKED");
    assert_eq!(body["error"]["retryAfterSeconds"], 60);

    // Ni el PIN correcto entra mientras está bloqueado.
    let (status, body) = app.login(id, "1234").await;
    assert_eq!(status, StatusCode::LOCKED);
    let retry = body["error"]["retryAfterSeconds"].as_i64().unwrap();
    assert!((1..=61).contains(&retry));

    // Se simula que pasó el minuto.
    let pool = app.state.db.pool().await;
    sqlx::query("UPDATE usuarios SET bloqueado_hasta = '2000-01-01T00:00:00Z'")
        .execute(&pool)
        .await
        .unwrap();
    let (status, _) = app.login(id, "1234").await;
    assert_eq!(status, StatusCode::OK);

    // Se registró la actividad.
    let (_, activity) = app.get("/api/activity?limit=100", Some(&token)).await;
    let actions: Vec<&str> = activity["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["action"].as_str().unwrap())
        .collect();
    assert_eq!(actions.iter().filter(|a| **a == "LOGIN_FAILED").count(), 5);
    assert!(actions.contains(&"SETUP"));
    assert!(actions.contains(&"LOGIN"));
    assert_eq!(activity["total"].as_i64().unwrap() as usize, actions.len());
    assert_eq!(activity["items"][0]["userName"], "Admin");
}

#[tokio::test]
async fn settings_public_and_admin() {
    let app = TestApp::new().await;

    let (status, body) = app.get("/api/settings/public", None).await;
    assert_eq!(status, StatusCode::OK);
    // Antes del asistente: nombre genérico, sin ciudad ni logo propio.
    assert_eq!(body["storeName"], "Mi tienda");
    assert_eq!(body["storeCity"], "");
    assert_eq!(body["currency"], "MXN");
    assert!(body["logoVersion"].is_null());
    assert_eq!(body["primaryColor"], "#D23C46");
    assert_eq!(body["secondaryColor"], "#2FA3E6");
    assert_eq!(body["allowNegativeBalance"], false);

    let token = app
        .post(
            "/api/setup",
            None,
            json!({ "storeName": "Mi Tienda", "adminName": "Admin", "pin": "1234" }),
        )
        .await
        .1["token"]
        .as_str()
        .unwrap()
        .to_string();

    let (_, body) = app.get("/api/settings/public", None).await;
    assert_eq!(body["storeName"], "Mi Tienda");

    let (status, _) = app.get("/api/settings", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, s) = app.get("/api/settings", Some(&token)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        s,
        json!({
            "storeName": "Mi Tienda",
            "storeCity": "",
            "currency": "MXN",
            "primaryColor": "#D23C46",
            "secondaryColor": "#2FA3E6",
            "backupDir": null,
            "backupRetention": 14,
            "autoBackup": true,
            "serverPort": 7777,
            "allowNegativeBalance": false,
            "lanEnabled": false,
            "lanPort": 7780,
            "lanAllowAdmin": false
        })
    );

    let (status, body) = app
        .call(
            Method::PUT,
            "/api/settings",
            Some(&token),
            Some(json!({ "primaryColor": "rojo" })),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(error_code(&body), "VALIDATION");

    let (status, s) = app
        .call(
            Method::PUT,
            "/api/settings",
            Some(&token),
            Some(json!({ "storeName": "Tienda Demo", "secondaryColor": "#00aaff", "backupRetention": 7, "autoBackup": false })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(s["storeName"], "Tienda Demo");
    assert_eq!(s["secondaryColor"], "#00AAFF");
    assert_eq!(s["backupRetention"], 7);
    assert_eq!(s["autoBackup"], false);
    assert_eq!(s["primaryColor"], "#D23C46");

    let (status, _) = app
        .call(
            Method::PUT,
            "/api/settings",
            Some(&token),
            Some(json!({ "backupDir": "relativa/no" })),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // JSON malformado → VALIDATION con el formato de error de la API.
    let req = Request::builder()
        .method(Method::PUT)
        .uri("/api/settings")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from("{nope"))
        .unwrap();
    let res = app.router.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(error_code(&body), "VALIDATION");
}

#[tokio::test]
async fn backups_create_list_restore_delete() {
    let app = TestApp::new().await;
    let token = app.setup().await;

    let (status, body) = app.get("/api/backups", Some(&token)).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["items"].as_array().unwrap().is_empty());
    assert!(body["lastBackupAt"].is_null());
    assert!(body["dir"].as_str().unwrap().ends_with("backups"));

    let (status, manual) = app.post("/api/backups", Some(&token), json!({})).await;
    assert_eq!(status, StatusCode::CREATED, "{manual}");
    assert_eq!(manual["kind"], "MANUAL");
    assert!(manual["sizeBytes"].as_u64().unwrap() > 0);
    let manual_name = manual["fileName"].as_str().unwrap().to_string();
    assert!(backup::parse_file_name(&manual_name).is_some());

    // Un usuario creado después del respaldo debe desaparecer al restaurar.
    let (status, _) = app
        .post(
            "/api/users",
            Some(&token),
            json!({ "name": "Temporal", "role": "STAFF", "pin": "1111" }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, body) = app
        .post(
            &format!("/api/backups/{manual_name}/restore"),
            Some(&token),
            json!({}),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["restored"], true);

    // La sesión existía en el respaldo, así que el token sigue sirviendo.
    let (status, users) = app.get("/api/users", Some(&token)).await;
    assert_eq!(status, StatusCode::OK);
    let names: Vec<&str> = users
        .as_array()
        .unwrap()
        .iter()
        .map(|u| u["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, vec!["Admin"]);

    let (_, list) = app.get("/api/backups", Some(&token)).await;
    let items = list["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert!(items.iter().any(|b| b["kind"] == "PRE_RESTORE"));
    assert!(list["lastBackupAt"].is_string());

    // El respaldo pre-restauración sí contiene al usuario temporal.
    let pre = items.iter().find(|b| b["kind"] == "PRE_RESTORE").unwrap()["fileName"]
        .as_str()
        .unwrap()
        .to_string();
    let (status, _) = app
        .post(
            &format!("/api/backups/{pre}/restore"),
            Some(&token),
            json!({}),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, users) = app.get("/api/users", Some(&token)).await;
    assert_eq!(users.as_array().unwrap().len(), 2);

    // Actividad registrada en la BD restaurada.
    let (_, activity) = app.get("/api/activity", Some(&token)).await;
    assert_eq!(activity["items"][0]["action"], "BACKUP_RESTORED");

    // Borrar.
    let (status, _) = app
        .call(
            Method::DELETE,
            &format!("/api/backups/{manual_name}"),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, list) = app.get("/api/backups", Some(&token)).await;
    assert!(
        !list["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["fileName"] == manual_name.as_str())
    );
    let (status, body) = app
        .call(
            Method::DELETE,
            &format!("/api/backups/{manual_name}"),
            Some(&token),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(error_code(&body), "NOT_FOUND");
}

#[tokio::test]
async fn backup_path_traversal_rejected() {
    let app = TestApp::new().await;
    let token = app.setup().await;

    for bad in [
        "..%2Ftcg-store-manager.db",
        "..%2F..%2Fetc%2Fpasswd",
        "tcg-store-manager.db",
        "tcg-store-manager_20260101-000000_AUTO.db.bak",
        "tcg-store-manager_2026010-0000000_AUTO.db",
        "tcg-store-manager_20260101-000000_OTRO.db",
        "%2Ftmp%2Ftcg-store-manager_20260101-000000_AUTO.db",
        "tcg-store-manager_20261399-000000_AUTO.db",
    ] {
        let (status, body) = app
            .call(
                Method::DELETE,
                &format!("/api/backups/{bad}"),
                Some(&token),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {body}");
        assert_eq!(error_code(&body), "VALIDATION");
        let (status, _) = app
            .post(
                &format!("/api/backups/{bad}/restore"),
                Some(&token),
                json!({}),
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }

    // Nombre válido pero inexistente.
    let (status, _) = app
        .post(
            "/api/backups/tcg-store-manager_20200101-000000_AUTO.db/restore",
            Some(&token),
            json!({}),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Archivo con nombre válido pero contenido basura: se rechaza sin tocar la BD.
    let dir = backup::backup_dir(&app.state).await.unwrap();
    std::fs::write(
        dir.join("tcg-store-manager_20200101-000000_MANUAL.db"),
        b"basura",
    )
    .unwrap();
    let (status, body) = app
        .post(
            "/api/backups/tcg-store-manager_20200101-000000_MANUAL.db/restore",
            Some(&token),
            json!({}),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    let (status, _) = app.get("/api/auth/me", Some(&token)).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn auto_backup_and_retention() {
    let app = TestApp::new().await;
    app.setup().await;

    let first = backup::auto_backup_if_due(&app.state).await.unwrap();
    assert!(first.is_some());
    // Ya hay un AUTO reciente: no se crea otro.
    let second = backup::auto_backup_if_due(&app.state).await.unwrap();
    assert!(second.is_none());

    let dir = backup::backup_dir(&app.state).await.unwrap();
    for day in 1..=5 {
        std::fs::write(
            dir.join(format!("tcg-store-manager_2020010{day}-000000_AUTO.db")),
            b"x",
        )
        .unwrap();
    }
    std::fs::write(
        dir.join("tcg-store-manager_20190101-000000_MANUAL.db"),
        b"x",
    )
    .unwrap();
    std::fs::write(dir.join("otro-archivo.txt"), b"x").unwrap();

    let removed = backup::apply_retention(&dir, 3).await.unwrap();
    assert_eq!(removed.len(), 3);
    let items = backup::list(&dir).await.unwrap();
    let names: Vec<&str> = items.iter().map(|b| b.file_name.as_str()).collect();
    assert_eq!(names.len(), 4); // 3 AUTO + 1 MANUAL
    assert_eq!(names[1], "tcg-store-manager_20200105-000000_AUTO.db");
    assert_eq!(names[2], "tcg-store-manager_20200104-000000_AUTO.db");
    assert_eq!(names[3], "tcg-store-manager_20190101-000000_MANUAL.db");
    assert!(dir.join("otro-archivo.txt").exists());
}

#[tokio::test]
async fn cors_allows_tauri_origin() {
    let app = TestApp::new().await;
    for origin in [
        "tauri://localhost",
        "http://localhost:1420",
        "http://tauri.localhost",
    ] {
        let req = Request::builder()
            .method(Method::OPTIONS)
            .uri("/api/health")
            .header(header::ORIGIN, origin)
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
            .header(header::ACCESS_CONTROL_REQUEST_HEADERS, "authorization")
            .body(Body::empty())
            .unwrap();
        let res = app.router.clone().oneshot(req).await.unwrap();
        assert_eq!(
            res.headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .unwrap(),
            origin
        );
    }
    let req = Request::builder()
        .uri("/api/health")
        .header(header::ORIGIN, "http://malicioso.example")
        .body(Body::empty())
        .unwrap();
    let res = app.router.clone().oneshot(req).await.unwrap();
    assert!(
        res.headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_none()
    );
}

#[tokio::test]
async fn bind_listener_skips_busy_port() {
    let first = tcg_store_manager_lib::bind_listener(0).await.unwrap();
    let port = first.local_addr().unwrap().port();
    let second = tcg_store_manager_lib::bind_listener(port).await.unwrap();
    let second_port = second.local_addr().unwrap().port();
    assert_ne!(second_port, port);
    assert!(second_port > port && second_port <= port.saturating_add(10));
}

/// Una ráfaga de intentos en paralelo no debe poder probar más de 5 PINes.
#[tokio::test]
async fn pin_lockout_holds_under_parallel_attempts() {
    let app = TestApp::new().await;
    let token = app.setup().await;
    let (_, me) = app.get("/api/auth/me", Some(&token)).await;
    let id = me["id"].as_i64().unwrap();

    let attempts = (0..20).map(|i| {
        let app = &app;
        async move { app.login(id, &format!("{:04}", 5000 + i)).await }
    });
    let results = futures_util::future::join_all(attempts).await;
    let tried = results
        .iter()
        .filter(|(s, b)| *s == StatusCode::UNAUTHORIZED && error_code(b) == "INVALID_PIN")
        .count();
    assert!(
        tried <= 4,
        "se verificaron {tried} PINes erróneos sin bloqueo"
    );
    assert!(results.iter().any(|(s, _)| *s == StatusCode::LOCKED));
    // Sigue bloqueado incluso con el PIN correcto.
    let (status, _) = app.login(id, "1234").await;
    assert_eq!(status, StatusCode::LOCKED);
}

#[tokio::test]
async fn store_currency_setting() {
    let app = TestApp::new().await;
    let token = app.setup().await;
    // Moneda no admitida o mal escrita → 422.
    for bad in ["XYZ", "pesos", ""] {
        let (status, body) = app
            .call(
                Method::PUT,
                "/api/settings",
                Some(&token),
                Some(json!({ "currency": bad })),
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {body}");
    }
    // Se normaliza a mayúsculas y llega a la configuración pública.
    let (status, s) = app
        .call(
            Method::PUT,
            "/api/settings",
            Some(&token),
            Some(json!({ "currency": "usd", "storeCity": "  Austin, TX " })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{s}");
    assert_eq!(s["currency"], "USD");
    assert_eq!(s["storeCity"], "Austin, TX");
    let (_, public) = app.get("/api/settings/public", None).await;
    assert_eq!(public["currency"], "USD");
    assert_eq!(public["storeCity"], "Austin, TX");
}
