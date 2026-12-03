import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ADMIN, STAFF, API, loginUI, apiToken, auth } from "./helpers";

// Depende de 01-fase1 (tienda configurada, ADMIN y STAFF creados).

const LOGO = resolve(import.meta.dirname, "../../assets/logo.png");

async function balanceOf(request: import("@playwright/test").APIRequestContext, token: string, nickname: string) {
  const res = await request.get(`${API}/customers?q=${encodeURIComponent(nickname)}`, { headers: auth(token) });
  const page = await res.json();
  return page.items[0]?.balance as number;
}

async function pickCustomer(page: Page, text: string) {
  const input = page.getByLabel("Cliente").first();
  await input.click();
  await input.fill(text);
  await page.getByRole("option").first().click();
}

test.describe.serial("Fase 2: clientes, créditos, catálogo y reportes", () => {
  test("crear productos (uno por la interfaz y otros por API)", async ({ page, request }) => {
    const token = await apiToken(request, ADMIN);
    for (const p of [
      { name: "Booster Digimon BT-20", category: "Sobres", price: 35, trackStock: true, stock: 2 },
      { name: "Fundas Dragon Shield", category: "Accesorios", price: 120 },
    ]) {
      const r = await request.post(`${API}/products`, { headers: auth(token), data: p });
      expect(r.status()).toBe(201);
    }

    await loginUI(page, ADMIN);
    await page.goto("/#/creditos/catalogo");
    await page.getByRole("button", { name: "Nuevo producto" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Nombre").fill("Refresco");
    await dlg.getByLabel("Precio").fill("20");
    await dlg.getByRole("button", { name: "Crear producto" }).click();
    await expect(page.getByText("Refresco").first()).toBeVisible();
    await expect(page.getByText("Booster Digimon BT-20").first()).toBeVisible();
  });

  test("registrar cliente con acentos y encontrarlo sin acentos ni guiones", async ({ page }) => {
    await loginUI(page, STAFF);
    await page.goto("/#/clientes");
    await page.getByRole("button", { name: "Nuevo cliente" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Nombre").fill("José Pérez");
    await dlg.getByLabel("Apodo").fill("Pepe");
    await dlg.getByLabel("Teléfono").fill("000-123-4567");
    await dlg.getByRole("button", { name: "Crear cliente" }).click();
    await expect(page).toHaveURL(/#\/clientes(\/\d+)?/);

    await page.goto("/#/clientes");
    const search = page.getByPlaceholder(/Buscar por nombre/);
    await search.fill("jose perez");
    await expect(page.getByText("José Pérez").first()).toBeVisible();
    await search.fill("0001234567");
    await expect(page.getByText("José Pérez").first()).toBeVisible();
    await search.fill("zzz-no-existe");
    await expect(page.getByText("José Pérez")).toHaveCount(0);
  });

  test("apodo duplicado se rechaza", async ({ request }) => {
    const token = await apiToken(request, STAFF);
    const r = await request.post(`${API}/customers`, { headers: auth(token), data: { name: "Otro", nickname: "pepe" } });
    expect(r.status()).toBe(409);
  });

  test("subir foto del cliente con recorte", async ({ page, request }) => {
    await loginUI(page, STAFF);
    await page.goto("/#/clientes");
    await page.getByPlaceholder(/Buscar por nombre/).fill("pepe");
    await page.getByText("José Pérez").first().click();
    await expect(page).toHaveURL(/#\/clientes\/\d+/);
    await page.locator('input[type="file"]').setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: readFileSync(LOGO) });
    await page.getByRole("button", { name: "Guardar foto" }).click();
    const token = await apiToken(request, STAFF);
    await expect.poll(async () => (await (await request.get(`${API}/customers?q=pepe`, { headers: auth(token) })).json()).items[0].hasPhoto).toBe(true);
  });

  test("recargar desde la ficha del cliente", async ({ page, request }) => {
    await loginUI(page, STAFF);
    await page.goto("/#/clientes");
    await page.getByPlaceholder(/Buscar por nombre/).fill("pepe");
    await page.getByText("José Pérez").first().click();
    await page.getByRole("button", { name: "Recargar", exact: true }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Otra cantidad").fill("100");
    await dlg.getByRole("button", { name: "Recargar" }).click();
    const token = await apiToken(request, STAFF);
    await expect.poll(() => balanceOf(request, token, "pepe")).toBe(100);
  });

  test("venta con créditos desde el punto de venta descuenta saldo y stock", async ({ page, request }) => {
    await loginUI(page, STAFF);
    await page.goto("/#/creditos/cobro"); // la ruta antigua lleva al punto de venta
    await expect(page).toHaveURL(/#\/vender/);
    await pickCustomer(page, "pepe");
    await page.getByRole("button", { name: "Agregar Booster Digimon BT-20" }).click();
    await page.getByRole("button", { name: "Agregar Booster Digimon BT-20" }).click();
    await page.getByRole("button", { name: "Todo en créditos" }).click();
    await page.getByRole("button", { name: /^Cobrar \$70/ }).click();
    await expect(page.getByRole("button", { name: "Nueva venta" })).toBeVisible();
    const token = await apiToken(request, STAFF);
    await expect.poll(() => balanceOf(request, token, "pepe")).toBe(30);
    // El stock era 2: queda en 0.
    const products = await (await request.get(`${API}/products?q=BT-20`, { headers: auth(token) })).json();
    expect(products[0].stock).toBe(0);
  });

  test("saldo insuficiente bloquea el cobro en créditos y el servidor lo rechaza", async ({ page, request }) => {
    await loginUI(page, STAFF);
    await page.goto("/#/vender");
    await pickCustomer(page, "pepe");
    await page.getByRole("button", { name: "Agregar Fundas Dragon Shield" }).click();
    await page.getByRole("button", { name: "Todo en créditos" }).click();
    await expect(page.getByText(/Saldo insuficiente: faltan 90/)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Cobrar/ })).toBeDisabled();

    // Validación también en el servidor.
    const token = await apiToken(request, STAFF);
    const c = (await (await request.get(`${API}/customers?q=pepe`, { headers: auth(token) })).json()).items[0];
    const r = await request.post(`${API}/operations`, {
      headers: auth(token),
      data: { clientRequestId: crypto.randomUUID(), customerId: c.id, type: "COMPRA", lines: [{ description: "Algo", unitPrice: 500 }] },
    });
    expect(r.status()).toBe(422);
    expect((await r.json()).error.code).toBe("INSUFFICIENT_CREDITS");
  });

  test("el mismo clientRequestId no cobra dos veces", async ({ request }) => {
    const token = await apiToken(request, STAFF);
    const c = (await (await request.get(`${API}/customers?q=pepe`, { headers: auth(token) })).json()).items[0];
    const data = { clientRequestId: crypto.randomUUID(), customerId: c.id, type: "COMPRA", lines: [{ description: "Carta suelta", unitPrice: 5 }] };
    const a = await request.post(`${API}/operations`, { headers: auth(token), data });
    const b = await request.post(`${API}/operations`, { headers: auth(token), data });
    expect(a.status()).toBe(201);
    expect(b.status()).toBe(200);
    expect((await a.json()).id).toBe((await b.json()).id);
    expect(await balanceOf(request, token, "pepe")).toBe(25);
  });

  test("staff no puede revertir, ajustar ni ver reportes", async ({ page, request }) => {
    await loginUI(page, STAFF);
    await page.goto("/#/creditos/diario");
    await expect(page.getByRole("tab", { name: "Reportes" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Revertir" })).toHaveCount(0);
    const token = await apiToken(request, STAFF);
    expect((await request.get(`${API}/reports/credits`, { headers: auth(token) })).status()).toBe(403);
  });

  test("admin revierte la compra desde el diario y el saldo se restaura", async ({ page, request }) => {
    await loginUI(page, ADMIN);
    await page.goto("/#/creditos/diario");
    // La operación más reciente es la "Carta suelta" de 5 cr.
    await page.getByRole("button", { name: "Revertir" }).first().click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Motivo").fill("Prueba automatizada");
    await dlg.getByRole("button", { name: "Revertir" }).click();
    const token = await apiToken(request, ADMIN);
    await expect.poll(() => balanceOf(request, token, "pepe")).toBe(30);
  });

  test("Ctrl+K encuentra al cliente y abre su ficha", async ({ page }) => {
    await loginUI(page, ADMIN);
    await page.keyboard.press("Control+k");
    await page.keyboard.type("pepe");
    await page.getByRole("dialog").getByText("José Pérez").first().click();
    await expect(page).toHaveURL(/#\/clientes\/\d+/);
    await expect(page.getByText("30 cr").first()).toBeVisible();
  });

  test("reportes muestran totales y exportan CSV con BOM", async ({ page, request }) => {
    await loginUI(page, ADMIN);
    await page.goto("/#/creditos/reportes");
    await expect(page.getByText(/emitidos/i).first()).toBeVisible();

    const token = await apiToken(request, ADMIN);
    const rep = await (await request.get(`${API}/reports/credits`, { headers: auth(token) })).json();
    expect(rep.issued).toBe(100);
    expect(rep.outstanding).toBe(30);

    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Exportar CSV" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^movimientos_\d{8}_\d{8}\.csv$/);
    const text = readFileSync(await file.path());
    expect(text.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(text.toString("utf8")).toContain("José Pérez");
  });

  test("inicio muestra el resumen del día", async ({ page }) => {
    await loginUI(page, ADMIN);
    await expect(page.getByText("Resumen del día")).toBeVisible();
    await expect(page.getByText("Pepe").first()).toBeVisible();
    await expect(page.getByText("100 cr").first()).toBeVisible();
    await expect(page.getByText("1 cliente activo")).toBeVisible();
  });
});
