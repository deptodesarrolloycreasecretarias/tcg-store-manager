import { test, expect } from "@playwright/test";
import { resolve } from "node:path";
import { ADMIN, STAFF, API, loginUI, apiToken, auth, expectLoggedIn } from "./helpers";

test.describe.serial("Fase 1: configuración, acceso y administración", () => {
  test("asistente de primera configuración", async ({ page }) => {
    await page.goto("/#/");
    await expect(page.getByText("¿Cómo se llama la tienda?")).toBeVisible();
    await page.getByLabel("Nombre de la tienda").fill("Tienda Demo");
    await page.getByRole("button", { name: "Siguiente" }).click();
    await page.locator("input").first().fill(ADMIN.name);
    await page.getByRole("button", { name: "Siguiente" }).click();
    await page.locator("input[type=password]").nth(0).fill(ADMIN.pin);
    await page.locator("input[type=password]").nth(1).fill(ADMIN.pin);
    await page.getByRole("button", { name: "Comenzar" }).click();
    await expectLoggedIn(page);
    await expect(page.getByText(`${ADMIN.name}`).first()).toBeVisible();
  });

  test("el setup ya no se puede repetir", async ({ request }) => {
    const status = await (await request.get(`${API}/setup/status`)).json();
    expect(status.needsSetup).toBe(false);
    const res = await request.post(`${API}/setup`, { data: { storeName: "X", adminName: "Otro", pin: "9999" } });
    expect(res.status()).toBe(409);
  });

  test("crear usuario staff desde Configuración", async ({ page }) => {
    await loginUI(page, ADMIN);
    await page.goto("/#/configuracion/usuarios");
    await page.getByRole("button", { name: /nuevo usuario|agregar usuario|crear usuario/i }).click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("input").first().fill(STAFF.name);
    const pins = dlg.locator("input[type=password]");
    await pins.nth(0).fill(STAFF.pin);
    if ((await pins.count()) > 1) await pins.nth(1).fill(STAFF.pin);
    await dlg.getByRole("button").last().click();
    await expect(page.locator("td", { hasText: STAFF.name })).toBeVisible();
  });

  test("no se puede desactivar al último administrador (API)", async ({ request }) => {
    const token = await apiToken(request, ADMIN);
    const me = await (await request.get(`${API}/auth/me`, { headers: auth(token) })).json();
    const res = await request.patch(`${API}/users/${me.id}`, { headers: auth(token), data: { active: false } });
    expect(res.status()).toBe(409);
  });

  test("PIN incorrecto se muestra sin salir del teclado", async ({ page }) => {
    await page.goto("/#/login");
    await page.getByText(STAFF.name, { exact: true }).first().click();
    await page.keyboard.type("9999");
    await page.keyboard.press("Enter");
    await expect(page.getByText("PIN incorrecto")).toBeVisible();
    await page.keyboard.type(STAFF.pin);
    await page.keyboard.press("Enter");
    await expectLoggedIn(page);
  });

  test("staff no ve Configuración y no accede a endpoints de admin", async ({ page, request }) => {
    await loginUI(page, STAFF);
    await expect(page.getByText("Configuración", { exact: true })).toHaveCount(0);
    const token = await apiToken(request, STAFF);
    expect((await request.get(`${API}/users`, { headers: auth(token) })).status()).toBe(403);
    expect((await request.get(`${API}/backups`, { headers: auth(token) })).status()).toBe(403);
  });

  test("respaldo manual y restauración", async ({ page }) => {
    await loginUI(page, ADMIN);
    await page.goto("/#/configuracion/respaldos");
    await page.getByRole("button", { name: "Respaldar ahora" }).click();
    await expect(page.getByText("MANUAL", { exact: false }).first()).toBeVisible();
    await page.getByRole("button", { name: /restaurar/i }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: /restaurar/i }).click();
    // Tras restaurar la app recarga; debe seguir funcionando (o pedir login).
    await expect(page.getByText(/Salir|¿Quién va a atender hoy\?/).first()).toBeVisible({ timeout: 15_000 });
  });

  test("bloqueo tras 5 PIN incorrectos", async ({ page, request }) => {
    // Usuario aparte para no dejar bloqueado al STAFF que usan las demás pruebas.
    const token = await apiToken(request, ADMIN);
    const r = await request.post(`${API}/users`, { headers: auth(token), data: { name: "Bloqueo", role: "STAFF", pin: "4321" } });
    expect(r.status()).toBe(201);
    await page.goto("/#/login");
    await page.getByText("Bloqueo", { exact: true }).first().click();
    for (let i = 0; i < 5; i++) {
      await page.keyboard.type("0000");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(400);
    }
    await expect(page.getByText(/bloquead|espera|intenta de nuevo/i).first()).toBeVisible();
  });

  test("cambiar nombre, ciudad y logo de la tienda", async ({ page, request }) => {
    await loginUI(page, ADMIN);
    await page.goto("/#/configuracion/tienda");
    const name = page.getByLabel(/nombre de la tienda/i);
    await name.fill("Tienda Demo E2E");
    await page.getByLabel("Ciudad (opcional)").fill("Tepic, Nayarit");
    await page.getByRole("button", { name: /guardar/i }).first().click();
    const pub = async () => (await request.get(`${API}/settings/public`)).json();
    await expect.poll(async () => (await pub()).storeName).toBe("Tienda Demo E2E");
    expect((await pub()).storeCity).toBe("Tepic, Nayarit");
    await name.fill("Tienda Demo");
    await page.getByRole("button", { name: /guardar/i }).first().click();
    await expect.poll(async () => (await pub()).storeName).toBe("Tienda Demo");

    // Moneda: cambia el símbolo en toda la app; se regresa a pesos para el resto de las pruebas.
    expect((await pub()).currency).toBe("MXN");
    await page.getByLabel("Moneda").click();
    await page.getByRole("option", { name: "Euro (EUR)" }).click();
    await page.getByRole("button", { name: /guardar/i }).first().click();
    await expect.poll(async () => (await pub()).currency).toBe("EUR");
    await page.goto("/#/vender/caja");
    await expect(page.getByLabel("Fondo inicial").locator("xpath=..")).toContainText("€");
    await page.goto("/#/configuracion/tienda");
    await page.getByLabel("Moneda").click();
    await page.getByRole("option", { name: "Peso mexicano (MXN)" }).click();
    await page.getByRole("button", { name: /guardar/i }).first().click();
    await expect.poll(async () => (await pub()).currency).toBe("MXN");

    // Logo propio: se sube, se sirve sin sesión y se puede quitar.
    expect((await pub()).logoVersion).toBeNull();
    await page.getByLabel("Archivo del logo").setInputFiles(resolve(import.meta.dirname, "../../assets/logo.png"));
    await expect.poll(async () => (await pub()).logoVersion).not.toBeNull();
    const logo = await request.get(`${API}/settings/logo`);
    expect(logo.status()).toBe(200);
    expect(logo.headers()["content-type"]).toBe("image/png");
    await page.getByRole("button", { name: "Quitar logo" }).click();
    await expect.poll(async () => (await pub()).logoVersion).toBeNull();
  });
});
