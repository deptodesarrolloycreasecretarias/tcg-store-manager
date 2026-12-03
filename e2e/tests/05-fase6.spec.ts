import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { ADMIN, STAFF, API, apiToken, auth, expectLoggedIn, loginUI } from "./helpers";

// La API de prueba arranca con la red local abierta en 7780 (ver playwright.config.ts).
const LAN = "http://127.0.0.1:7780";
const LAN_API = `${LAN}/api`;

async function games(request: APIRequestContext, token: string) {
  const g = await (await request.get(`${API}/games`, { headers: auth(token) })).json();
  return Object.fromEntries(g.map((x: { slug: string; id: number }) => [x.slug, x.id])) as Record<string, number>;
}

async function lanLogin(page: Page, user: { name: string; pin: string }) {
  await page.goto(`${LAN}/#/login`);
  await page.getByText(user.name, { exact: true }).first().click();
  await page.keyboard.type(user.pin);
  await page.keyboard.press("Enter");
  await expectLoggedIn(page);
}

type Match = { id: number; table: number; p1: number; p2: number | null; result: string };

async function openMatches(request: APIRequestContext, id: number): Promise<Match[]> {
  const d = await (await request.get(`${LAN_API}/public/tournaments/${id}`)).json();
  const rounds = d.phases[0].rounds;
  return rounds[rounds.length - 1].matches;
}

let swissId = 0;
let regNames: Record<number, string> = {};

test.describe.serial("Fase 6: modo red", () => {
  test("la red local está abierta y sirve la app con encabezados de seguridad", async ({ request }) => {
    const admin = await apiToken(request, ADMIN);
    const st = await (await request.get(`${API}/network`, { headers: auth(admin) })).json();
    expect(st.running).toBe(true);
    expect(st.port).toBe(7780);
    expect(st.callerOrigin).toBe("LOCAL");

    const html = await request.get(`${LAN}/`);
    expect(html.status()).toBe(200);
    expect(html.headers()["x-content-type-options"]).toBe("nosniff");
    expect(html.headers()["x-frame-options"]).toBe("DENY");
    expect(await html.text()).toContain('<div id="root">');
    // Rutas desconocidas → index.html (el router del frontend decide).
    expect((await request.get(`${LAN}/jugador/no-existe`)).status()).toBe(200);
    expect((await request.get(`${LAN_API}/health`)).ok()).toBeTruthy();
  });

  test("pestaña Red: estado, QR y ayuda del firewall", async ({ page }) => {
    await loginUI(page, ADMIN);
    await page.goto("/#/configuracion/red");
    await expect(page.getByText(":7780").first()).toBeVisible();
    await expect(page.getByText("Códigos QR").first()).toBeVisible();
    await expect(page.getByText("Firewall de Windows").first()).toBeVisible();
    await expect(page.getByText("Jugadores").first()).toBeVisible();
  });

  test("el administrador no entra desde la red; el staff sí", async ({ page, request }) => {
    const users = await (await request.get(`${LAN_API}/auth/users`)).json();
    expect(users.find((u: { name: string }) => u.name === ADMIN.name)).toBeUndefined();
    const local = await (await request.get(`${API}/auth/users`)).json();
    const adminId = local.find((u: { name: string }) => u.name === ADMIN.name).id;
    const r = await request.post(`${LAN_API}/auth/login`, { data: { userId: adminId, pin: ADMIN.pin } });
    expect(r.status()).toBe(403);
    // Un PUT a /network desde la red tampoco se permite (aunque sea admin local).
    const admin = await apiToken(request, ADMIN);
    expect((await request.put(`${LAN_API}/network`, { headers: auth(admin), data: { enabled: false } })).status()).toBe(403);

    await lanLogin(page, STAFF);
    await page.goto(`${LAN}/#/clientes`);
    await expect(page.getByText("Pepe").first()).toBeVisible();
  });

  test("rol Pantalla: solo lectura de pantallas", async ({ request }) => {
    const admin = await apiToken(request, ADMIN);
    const created = await request.post(`${API}/users`, { headers: auth(admin), data: { name: "TV Tienda", role: "PANTALLA", pin: "5555" } });
    expect(created.status()).toBe(201);
    const tv = await apiToken(request, { name: "TV Tienda", pin: "5555" });
    expect((await request.get(`${API}/tournaments`, { headers: auth(tv) })).status()).toBe(200);
    expect((await request.get(`${API}/ranking`, { headers: auth(tv) })).status()).toBe(200);
    expect((await request.get(`${API}/customers`, { headers: auth(tv) })).status()).toBe(403);
    expect((await request.post(`${API}/operations`, { headers: auth(tv), data: {} })).status()).toBe(403);
  });

  test("torneo con autorreporte: API pública sin datos privados", async ({ request }) => {
    const token = await apiToken(request, STAFF);
    const g = await games(request, token);
    const t = await request.post(`${API}/tournaments`, {
      headers: auth(token),
      data: { name: "Autorreporte E2E", gameId: g.digimon, scheduledAt: new Date().toISOString(), config: { format: "SWISS", rounds: 3, bestOf: 1, selfReport: true, selfReportAutoApply: true, countsForRanking: false } },
    });
    expect(t.status()).toBe(201);
    swissId = (await t.json()).tournament.id;
    const custs = (await (await request.get(`${API}/customers?limit=4&sort=name`, { headers: auth(token) })).json()).items;
    for (const c of custs.slice(0, 4)) {
      expect((await request.post(`${API}/tournaments/${swissId}/registrations`, { headers: auth(token), data: { customerId: c.id, chargeFee: false } })).status()).toBe(201);
    }
    expect((await request.post(`${API}/tournaments/${swissId}/start`, { headers: auth(token), data: {} })).ok()).toBeTruthy();

    const list = await (await request.get(`${LAN_API}/public/tournaments`)).json();
    expect(list.find((x: { id: number; selfReport: boolean }) => x.id === swissId)?.selfReport).toBe(true);
    const res = await request.get(`${LAN_API}/public/tournaments/${swissId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.text();
    for (const k of ["customerId", "phone", "email", "balance", "deck", '"notes"']) expect(body).not.toContain(k);
    const d = JSON.parse(body);
    regNames = Object.fromEntries(d.registrations.map((r: { id: number; displayName: string }) => [r.id, r.displayName]));
    expect(d.phases[0].rounds[0].matches).toHaveLength(2);
  });

  test("autorreporte: pendiente, aplicación automática y validaciones", async ({ request }) => {
    const [m1] = await openMatches(request, swissId);
    const post = (data: object) => request.post(`${LAN_API}/public/tournaments/${swissId}/reports`, { data });
    // Un jugador ajeno a la partida no puede reportarla.
    const other = Object.keys(regNames).map(Number).find((r) => r !== m1.p1 && r !== m1.p2)!;
    expect((await post({ matchKind: "ROUND", matchId: String(m1.id), registrationId: other, result: "P1_WIN" })).status()).toBe(422);

    const a = await post({ matchKind: "ROUND", matchId: String(m1.id), registrationId: m1.p1, result: "P1_WIN" });
    expect(a.status()).toBe(201);
    expect((await a.json()).status).toBe("PENDING");
    const b = await post({ matchKind: "ROUND", matchId: String(m1.id), registrationId: m1.p2, result: "P1_WIN" });
    expect((await b.json()).status).toBe("APPLIED");
    const after = (await openMatches(request, swissId)).find((m) => m.id === m1.id)!;
    expect(after.result).toBe("P1_WIN");
    // Ya capturado → 409.
    expect((await post({ matchKind: "ROUND", matchId: String(m1.id), registrationId: m1.p1, result: "P2_WIN" })).status()).toBe(409);
  });

  test("conflicto: el staff lo ve en la mesa de control y acepta un reporte", async ({ page, request }) => {
    const m2 = (await openMatches(request, swissId)).find((m) => m.result === "PENDING")!;
    const post = (data: object) => request.post(`${LAN_API}/public/tournaments/${swissId}/reports`, { data });
    await post({ matchKind: "ROUND", matchId: String(m2.id), registrationId: m2.p1, result: "P1_WIN" });
    const c = await post({ matchKind: "ROUND", matchId: String(m2.id), registrationId: m2.p2!, result: "P2_WIN" });
    expect((await c.json()).status).toBe("CONFLICT");

    const token = await apiToken(request, STAFF);
    const d = await (await request.get(`${API}/tournaments/${swissId}`, { headers: auth(token) })).json();
    expect(d.pendingReports).toHaveLength(2);
    expect(d.pendingReports.every((r: { conflict: boolean }) => r.conflict)).toBe(true);

    await loginUI(page, STAFF);
    await page.goto(`/#/torneos/${swissId}`);
    await expect(page.getByText(`${regNames[m2.p1]} reportó`).first()).toBeVisible();
    await page.getByText(`${regNames[m2.p1]} reportó`).first().locator("xpath=ancestor::*[.//button[normalize-space()='Aceptar']][1]").getByRole("button", { name: "Aceptar" }).click();
    await expect.poll(async () => (await openMatches(request, swissId)).find((m) => m.id === m2.id)!.result).toBe("P1_WIN");
    const d2 = await (await request.get(`${API}/tournaments/${swissId}`, { headers: auth(token) })).json();
    expect(d2.pendingReports).toHaveLength(0);
  });

  test("portal del jugador en el celular: mesa y reporte de resultado", async ({ browser, request }) => {
    const token = await apiToken(request, STAFF);
    expect((await request.post(`${API}/tournaments/${swissId}/rounds/next`, { headers: auth(token), data: {} })).ok()).toBeTruthy();
    const [m] = await openMatches(request, swissId);
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "es-MX" });
    const phone = await ctx.newPage();
    await phone.goto(`${LAN}/#/jugador/${swissId}`);
    await expect(phone.getByText("¿Quién eres?").first()).toBeVisible();
    await phone.getByPlaceholder("Escribe tu nombre").fill(regNames[m.p1]);
    await phone.getByText(regNames[m.p1], { exact: true }).first().click();
    await phone.getByRole("button", { name: "Sí, soy yo" }).click();
    await expect(phone.getByText("MESA").first()).toBeVisible();
    await expect(phone.getByText(regNames[m.p2!]).first()).toBeVisible();

    await phone.getByText("Gané", { exact: true }).first().click();
    const enviar = phone.getByRole("button", { name: "Enviar" });
    await enviar.click();
    await expect(phone.getByText("Esperando a que tu rival confirme").first()).toBeVisible();
    // El rival confirma desde su celular (por API) y el resultado se aplica.
    const r = await request.post(`${LAN_API}/public/tournaments/${swissId}/reports`, {
      data: { matchKind: "ROUND", matchId: String(m.id), registrationId: m.p2, result: "P1_WIN" },
    });
    expect((await r.json()).status).toBe("APPLIED");
    await ctx.close();
  });

  test("tiempo real: el WebSocket público avisa los cambios del torneo", async ({ page, request }) => {
    await page.goto(`${LAN}/#/tv`);
    const got = page.evaluate(
      ({ url, topic }) =>
        new Promise<string[]>((resolve, reject) => {
          const ws = new WebSocket(url);
          const timer = setTimeout(() => reject(new Error("sin evento")), 10_000);
          ws.onmessage = (e) => {
            const msg = JSON.parse(e.data);
            if (msg.type === "hello") {
              (window as unknown as { __ggReady: boolean }).__ggReady = true;
              if (msg.authenticated) reject(new Error("debería ser público"));
            }
            if (msg.type === "invalidate" && (msg.topics.includes(topic) || msg.topics.includes("*"))) {
              clearTimeout(timer);
              ws.close();
              resolve(msg.topics);
            }
          };
        }),
      { url: "ws://127.0.0.1:7780/api/events", topic: `tournament:${swissId}` },
    );
    await page.waitForFunction(() => (window as unknown as { __ggReady?: boolean }).__ggReady === true);
    const token = await apiToken(request, STAFF);
    const d = await (await request.get(`${API}/tournaments/${swissId}`, { headers: auth(token) })).json();
    const round = d.phases[0].rounds[d.phases[0].rounds.length - 1];
    expect((await request.patch(`${API}/tournaments/${swissId}/rounds/${round.id}/timer`, { headers: auth(token), data: { action: "START" } })).ok()).toBeTruthy();
    expect(await got).toContain(`tournament:${swissId}`);
    // Los temas privados no llegan al canal público (se comprobó que el evento recibido es del torneo).
  });

  test("pantalla TV pública sin sesión", async ({ page }) => {
    await page.goto(`${LAN}/#/tv`);
    await expect(page.getByText("Autorreporte E2E").first()).toBeVisible();
    await expect(page.getByText("Ranking del mes").first()).toBeVisible();
    await page.goto(`${LAN}/#/pantalla/torneo/${swissId}/cruces`);
    await expect(page.getByText(Object.values(regNames)[0]).first()).toBeVisible();
    await page.goto(`${LAN}/#/pantalla/ranking`);
    await expect(page.getByText("Pepe").first()).toBeVisible();
  });

  test("temporizador del servidor en la fase de eliminación", async ({ request }) => {
    const token = await apiToken(request, STAFF);
    const g = await games(request, token);
    const t = await request.post(`${API}/tournaments`, {
      headers: auth(token),
      data: { name: "KO reloj E2E", gameId: g.pokemon, scheduledAt: new Date().toISOString(), config: { format: "SINGLE_ELIM", roundMinutes: 30, countsForRanking: false } },
    });
    const id = (await t.json()).tournament.id;
    const custs = (await (await request.get(`${API}/customers?limit=4&sort=name`, { headers: auth(token) })).json()).items;
    for (const c of custs.slice(0, 4)) await request.post(`${API}/tournaments/${id}/registrations`, { headers: auth(token), data: { customerId: c.id, chargeFee: false } });
    const d = await (await request.post(`${API}/tournaments/${id}/start`, { headers: auth(token), data: {} })).json();
    const phase = d.phases[0];
    expect(phase.timer.durationSec).toBe(1800);
    expect(phase.timer.running).toBe(false);
    const r = await request.patch(`${API}/tournaments/${id}/phases/${phase.id}/timer`, { headers: auth(token), data: { action: "START" } });
    expect(r.ok()).toBeTruthy();
    expect((await r.json()).timer.running).toBe(true);
    const pub = await (await request.get(`${LAN_API}/public/tournaments/${id}`)).json();
    expect(pub.phases[0].timer.running).toBe(true);
    await request.post(`${API}/tournaments/${id}/cancel`, { headers: auth(await apiToken(request, ADMIN)), data: { reason: "Prueba" } });
  });

  test("desconectar un dispositivo y apagar la red", async ({ page, request }) => {
    await lanLogin(page, STAFF);
    const admin = await apiToken(request, ADMIN);
    const sessions = await (await request.get(`${API}/network/sessions`, { headers: auth(admin) })).json();
    const lan = sessions.find((s: { origin: string; userName: string }) => s.origin === "LAN" && s.userName === STAFF.name);
    expect(lan).toBeTruthy();
    expect((await request.delete(`${API}/network/sessions/${lan.id}`, { headers: auth(admin) })).status()).toBe(204);
    await expect(page.getByText("Se cerró tu sesión desde la PC principal").first()).toBeVisible({ timeout: 15_000 });

    const off = await request.put(`${API}/network`, { headers: auth(admin), data: { enabled: false } });
    expect(off.ok()).toBeTruthy();
    expect((await off.json()).running).toBe(false);
    await expect(request.get(`${LAN_API}/health`, { timeout: 3000 })).rejects.toThrow();
    // Se vuelve a encender para dejar el estado como al inicio.
    const on = await request.put(`${API}/network`, { headers: auth(admin), data: { enabled: true } });
    expect((await on.json()).running).toBe(true);
  });
});
