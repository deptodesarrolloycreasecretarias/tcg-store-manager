import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { ADMIN, STAFF, API, apiToken, auth, loginUI } from "./helpers";

// Fase 8: punto de venta, inventario y caja. Depende de 01–06 (usuarios, clientes, pantalla "TV Tienda").

const CODE = "7501234567890";
const UNKNOWN = "7509999999999";

async function product(request: APIRequestContext, token: string, code: string) {
  return (await (await request.get(`${API}/products/by-code/${code}`, { headers: auth(token) })).json()) as { id: number; stock: number; cost: number | null };
}
async function lastSale(request: APIRequestContext, token: string) {
  return (await (await request.get(`${API}/sales?limit=1`, { headers: auth(token) })).json()).items[0];
}
/** Simula un lector de códigos: teclas muy rápidas terminadas en Enter. */
async function scan(page: Page, code: string) {
  await page.keyboard.type(code, { delay: 5 });
  await page.keyboard.press("Enter");
}

test.describe.serial("Fase 8: punto de venta, inventario y caja", () => {
  test("preparar: producto con código de barras y costo", async ({ request }) => {
    const token = await apiToken(request, ADMIN);
    const r = await request.post(`${API}/products`, {
      headers: auth(token),
      data: { name: "Sobre BT-21", category: "Sobres", price: 40, trackStock: true, stock: 10, barcodes: [CODE], cost: 25, minStock: 3 },
    });
    expect(r.status()).toBe(201);
    // Código repetido → 409.
    const dup = await request.post(`${API}/products`, { headers: auth(token), data: { name: "Otro", price: 1, barcodes: [CODE] } });
    expect(dup.status()).toBe(409);
    // STAFF no ve el costo; PANTALLA no entra a ventas.
    const staff = await apiToken(request, STAFF);
    expect((await product(request, staff, CODE)).cost).toBeNull();
    expect((await product(request, token, CODE)).cost).toBe(25);
    const tv = await apiToken(request, { name: "TV Tienda", pin: "5555" });
    expect((await request.get(`${API}/sales`, { headers: auth(tv) })).status()).toBe(403);
  });

  test("abrir caja con fondo", async ({ page, request }) => {
    await loginUI(page, STAFF);
    await page.goto("/#/vender/caja");
    await page.getByLabel("Fondo inicial").fill("500");
    await page.getByRole("button", { name: "Abrir caja" }).click();
    await expect(page.getByTestId("cash-expected")).toContainText("500");
    const token = await apiToken(request, STAFF);
    const cur = await (await request.get(`${API}/cash/current`, { headers: auth(token) })).json();
    expect(cur.shift.openingFloat).toBe(500);
    expect((await request.post(`${API}/cash/open`, { headers: auth(token), data: { openingFloat: 1 } })).status()).toBe(409);
  });

  test("venta a público general: escaneo + carta suelta, efectivo con cambio", async ({ page, request }) => {
    await loginUI(page, STAFF);
    await page.goto("/#/vender");
    await expect(page.getByLabel("Buscar producto")).toBeVisible();
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await scan(page, CODE);
    await expect(page.getByRole("listitem", { name: "Sobre BT-21" })).toBeVisible();

    await page.getByRole("button", { name: "Artículo libre / carta suelta" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Descripción").fill("Charizard ex SIR");
    await dlg.getByLabel("Precio").fill("450");
    await dlg.getByRole("button", { name: "Agregar" }).click();
    await expect(page.getByTestId("pos-total")).toContainText("490");

    await page.getByRole("button", { name: "$500" }).click();
    await expect(page.getByTestId("pos-change")).toContainText("10");
    await page.getByRole("button", { name: /^Cobrar \$490/ }).click();
    await expect(page.getByTestId("pos-done-change")).toContainText("10");
    await expect(page.getByRole("button", { name: "Imprimir ticket" })).toBeVisible();

    const token = await apiToken(request, STAFF);
    const s = await lastSale(request, token);
    expect(s.customerId).toBeNull();
    expect([s.total, s.paidCash, s.paidCredits, s.cashReceived, s.change]).toEqual([490, 490, 0, 500, 10]);
    const loose = s.lines.find((l: { productId: number | null }) => l.productId === null);
    expect(loose.category).toBe("Cartas sueltas");
    expect((await product(request, token, CODE)).stock).toBe(9);
    // Créditos sin cliente → 422.
    const bad = await request.post(`${API}/sales`, {
      headers: auth(token),
      data: { clientRequestId: crypto.randomUUID(), lines: [{ description: "X", unitPrice: 10 }], payment: { credits: 10 } },
    });
    expect(bad.status()).toBe(422);
  });

  test("venta a cliente con pago mixto (créditos + efectivo)", async ({ page, request }) => {
    const token = await apiToken(request, STAFF);
    const c = await request.post(`${API}/customers`, { headers: auth(token), data: { name: "Cliente Mixto", nickname: "Mixto" } });
    const cid = (await c.json()).id;
    // Recarga pagada en efectivo: también entra a la caja.
    const rec = await request.post(`${API}/operations`, {
      headers: auth(token),
      data: { clientRequestId: crypto.randomUUID(), customerId: cid, type: "RECARGA", lines: [{ description: "Recarga", unitPrice: 100 }], paidCash: true },
    });
    expect(rec.status()).toBe(201);

    await loginUI(page, STAFF);
    await page.goto(`/#/vender?cliente=${cid}`);
    await expect(page.getByText("Mixto").first()).toBeVisible();
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    for (let i = 0; i < 3; i++) {
      await scan(page, CODE);
      await expect(page.getByRole("listitem", { name: "Sobre BT-21" }).getByLabel("Unidades")).toHaveText(String(i + 1));
    }
    await expect(page.getByTestId("pos-total")).toContainText("120");
    // Por defecto: créditos hasta el saldo (100) y el resto en efectivo (20).
    await page.getByRole("button", { name: "Exacto" }).click();
    await page.getByRole("button", { name: /^Cobrar/ }).click();
    await expect(page.getByRole("button", { name: "Nueva venta" })).toBeVisible();

    const s = await lastSale(request, token);
    expect(s.customerId).toBe(cid);
    expect([s.total, s.paidCredits, s.paidCash, s.balanceAfter]).toEqual([120, 100, 20, 0]);
    expect(s.creditOperationId).not.toBeNull();
    expect((await product(request, token, CODE)).stock).toBe(6);
  });

  test("código desconocido → dar de alta desde el punto de venta (ADMIN)", async ({ page, request }) => {
    await loginUI(page, ADMIN);
    await page.goto("/#/vender");
    await expect(page.getByLabel("Buscar producto")).toBeVisible();
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await scan(page, UNKNOWN);
    await expect(page.getByText(`Código ${UNKNOWN} no registrado`)).toBeVisible();
    await page.getByRole("button", { name: "Dar de alta" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Nombre").fill("Playmat GG");
    await dlg.getByLabel("Precio").fill("300");
    await dlg.getByRole("button", { name: "Crear producto" }).click();
    await expect(page.getByRole("listitem", { name: "Playmat GG" })).toBeVisible();
    const token = await apiToken(request, ADMIN);
    const p = await request.get(`${API}/products/by-code/${UNKNOWN}`, { headers: auth(token) });
    expect(p.status()).toBe(200);
  });

  test("cancelar venta (ADMIN): repone stock y saca el efectivo de la caja", async ({ page, request }) => {
    const staff = await apiToken(request, STAFF);
    const sales = (await (await request.get(`${API}/sales?limit=10`, { headers: auth(staff) })).json()).items;
    const pub = sales.find((s: { customerId: number | null; total: number }) => s.customerId === null && s.total === 490);
    expect((await request.post(`${API}/sales/${pub.id}/cancel`, { headers: auth(staff), data: { reason: "No" } })).status()).toBe(403);

    await loginUI(page, ADMIN);
    await page.goto("/#/vender/ventas");
    await page.getByRole("cell", { name: pub.folio }).first().click();
    await page.getByRole("button", { name: "Cancelar venta" }).click();
    await page.getByLabel("Motivo").fill("Prueba automatizada");
    await page.getByRole("button", { name: "Cancelar venta" }).click();
    const token = await apiToken(request, ADMIN);
    await expect.poll(async () => (await (await request.get(`${API}/sales/${pub.id}`, { headers: auth(token) })).json()).status).toBe("CANCELLED");
    expect((await product(request, token, CODE)).stock).toBe(7);
    expect((await request.post(`${API}/sales/${pub.id}/cancel`, { headers: auth(token), data: { reason: "Otra vez" } })).status()).toBe(409);
  });

  test("cerrar caja: esperado y diferencia", async ({ page, request }) => {
    // 500 fondo + 490 venta + 100 recarga + 20 venta mixta − 490 cancelación = 620
    await loginUI(page, STAFF);
    await page.goto("/#/vender/caja");
    await expect(page.getByTestId("cash-expected")).toContainText("620");
    await page.getByRole("button", { name: "Cerrar caja" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Efectivo contado").fill("600");
    await dlg.getByRole("button", { name: "Cerrar caja" }).click();
    const token = await apiToken(request, STAFF);
    await expect.poll(async () => (await (await request.get(`${API}/cash/current`, { headers: auth(token) })).json()).shift).toBeNull();
    const shifts = (await (await request.get(`${API}/cash/shifts`, { headers: auth(token) })).json()).items;
    expect([shifts[0].expected, shifts[0].counted, shifts[0].difference]).toEqual([620, 600, -20]);
  });

  test("entrada de inventario escaneando", async ({ page, request }) => {
    await loginUI(page, STAFF);
    await page.goto("/#/inventario/entradas");
    const field = page.getByLabel("Escanear código");
    await field.click();
    await scan(page, CODE);
    await field.click();
    await scan(page, CODE);
    await page.getByRole("button", { name: "Registrar entrada" }).click();
    const token = await apiToken(request, STAFF);
    await expect.poll(async () => (await product(request, token, CODE)).stock).toBe(9);
    const mov = (await (await request.get(`${API}/inventory/movements?type=ENTRADA`, { headers: auth(token) })).json()).items;
    expect(mov[0].units).toBe(2);
  });

  test("reporte de ventas (ADMIN) con ganancia", async ({ request }) => {
    const token = await apiToken(request, ADMIN);
    const rep = await (await request.get(`${API}/reports/sales`, { headers: auth(token) })).json();
    // Ventas completadas: la de fase 2 (70 en créditos) y la mixta (120); la de 490 se canceló.
    expect(rep.cancelled.count).toBeGreaterThanOrEqual(1);
    const bt21 = rep.byProduct.find((p: { name: string }) => p.name === "Sobre BT-21");
    expect(bt21.units).toBe(3);
    expect(bt21.profit).toBe(3 * (40 - 25));
    const staff = await apiToken(request, STAFF);
    expect((await request.get(`${API}/reports/sales`, { headers: auth(staff) })).status()).toBe(403);
  });
});
