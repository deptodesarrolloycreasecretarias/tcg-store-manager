import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { ADMIN, STAFF, API, loginUI, apiToken, auth } from "./helpers";

// Depende de 01 y 02 (tienda configurada, usuarios, José "Pepe" con 30 cr).

const PLAYERS = ["Agumon", "Gabumon", "Patamon", "Tentomon", "Palmon", "Gomamon", "Biyomon", "Renamon"];

async function ensurePlayers(request: APIRequestContext, token: string) {
  const ids: number[] = [];
  for (const nick of PLAYERS) {
    const found = (await (await request.get(`${API}/customers?q=${nick}`, { headers: auth(token) })).json()).items[0];
    let id = found?.id;
    if (!id) {
      const c = await request.post(`${API}/customers`, { headers: auth(token), data: { name: `Jugador ${nick}`, nickname: nick } });
      expect(c.status()).toBe(201);
      id = (await c.json()).id;
      const r = await request.post(`${API}/operations`, {
        headers: auth(token),
        data: { clientRequestId: crypto.randomUUID(), customerId: id, type: "RECARGA", lines: [{ description: "Recarga", unitPrice: 100 }] },
      });
      expect(r.status()).toBe(201);
    }
    ids.push(id);
  }
  return ids;
}

async function gameId(request: APIRequestContext, token: string, slug: string) {
  const games = await (await request.get(`${API}/games`, { headers: auth(token) })).json();
  return games.find((g: { slug: string }) => g.slug === slug).id as number;
}

async function detail(request: APIRequestContext, token: string, id: number) {
  return (await request.get(`${API}/tournaments/${id}`, { headers: auth(token) })).json();
}

async function reportAllP1(page: Page) {
  const buttons = page.getByRole("button", { name: "Gana J1" });
  const n = await buttons.count();
  for (let i = 0; i < n; i++) {
    await buttons.nth(i).click();
  }
}

test.describe.serial("Fase 4: torneos", () => {
  let swissId = 0;

  test("crear torneo suizo de Digimon desde la interfaz", async ({ page, request }) => {
    const token = await apiToken(request, STAFF);
    await ensurePlayers(request, token);
    await loginUI(page, STAFF);
    await page.goto("/#/torneos");
    // Esperar a cada pantalla: en máquinas lentas (CI) el clic podía llegar antes del cambio de ruta.
    await expect(page.getByRole("heading", { level: 1, name: "Torneos", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Nuevo torneo" }).first().click();
    await expect(page).toHaveURL(/#\/torneos\/nuevo/);
    const nameField = page.getByLabel("Nombre", { exact: true });
    await expect(nameField).toBeVisible();
    await page.getByText("Digimon", { exact: true }).first().click();
    await nameField.fill("Digimon semanal E2E");
    await page.getByLabel("Costo de inscripción").fill("10");
    await page.getByRole("button", { name: "Crear torneo" }).click();
    await expect(page).toHaveURL(/#\/torneos\/\d+/);
    swissId = Number(page.url().match(/torneos\/(\d+)/)![1]);
    const d = await detail(request, token, swissId);
    expect(d.tournament.format).toBe("SWISS");
    expect(d.tournament.config.timeoutResult).toBe("DOUBLE_LOSS"); // preset Bandai
    expect(d.tournament.config.entryFee).toBe(10);
  });

  test("inscribir: efectivo por defecto, crédito opcional y sin saldo ofrece efectivo", async ({ page, request }) => {
    const token = await apiToken(request, STAFF);
    const ids = await ensurePlayers(request, token);
    await loginUI(page, STAFF);
    await page.goto(`/#/torneos/${swissId}/inscripciones`);
    // Uno por la interfaz
    const picker = page.getByLabel("Cliente").first();
    await picker.click();
    await picker.fill("Agumon");
    await page.getByRole("option", { name: /Agumon/ }).first().click();
    // El efectivo viene elegido; el crédito es opcional.
    await expect(page.getByRole("button", { name: /Efectivo/ })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: /Crédito/ }).click();
    await page.getByRole("button", { name: "Inscribir", exact: true }).click();
    await expect(page.getByText("Agumon").first()).toBeVisible();
    const agu = (await (await request.get(`${API}/customers/${ids[0]}`, { headers: auth(token) })).json()).balance;
    expect(agu).toBe(90);

    // El resto por API
    for (const id of ids.slice(1)) {
      const r = await request.post(`${API}/tournaments/${swissId}/registrations`, { headers: auth(token), data: { customerId: id, payment: "CREDIT" } });
      expect(r.status()).toBe(201);
    }
    // Cliente sin saldo suficiente: crear uno nuevo con 0 cr
    const broke = await request.post(`${API}/customers`, { headers: auth(token), data: { name: "Sin Saldo", nickname: "Pobre" } });
    const brokeId = (await broke.json()).id;
    await page.reload();
    await picker.click();
    await picker.fill("Pobre");
    await page.getByRole("option", { name: /Pobre/ }).first().click();
    await page.getByRole("button", { name: /Crédito/ }).click();
    await expect(page.getByText("No le alcanza el saldo")).toBeVisible();
    await page.getByRole("button", { name: "Inscribir", exact: true }).click();
    await page.getByRole("button", { name: "Cobrar en efectivo" }).click();
    await expect(page.getByText("Pobre").first()).toBeVisible();
    const d = await detail(request, token, swissId);
    expect(d.registrations).toHaveLength(9);
    const poor = d.registrations.find((r: { customerId: number }) => r.customerId === brokeId);
    expect(poor.paymentMethod).toBe("CASH");
    expect(poor.amountPaid).toBe(10);
    expect((await (await request.get(`${API}/customers/${brokeId}`, { headers: auth(token) })).json()).balance).toBe(0);
    await expect(page.getByText("Efectivo", { exact: true }).first()).toBeVisible();
  });

  test("quitar inscripción antes de iniciar devuelve el cobro", async ({ request }) => {
    const token = await apiToken(request, STAFF);
    const d = await detail(request, token, swissId);
    const reg = d.registrations.find((r: { displayName: string }) => r.displayName === "Renamon");
    const before = (await (await request.get(`${API}/customers/${reg.customerId}`, { headers: auth(token) })).json()).balance;
    expect((await request.delete(`${API}/tournaments/${swissId}/registrations/${reg.id}`, { headers: auth(token) })).status()).toBe(204);
    const after = (await (await request.get(`${API}/customers/${reg.customerId}`, { headers: auth(token) })).json()).balance;
    expect(after).toBe(before + 10);
  });

  test("iniciar, jugar 3 rondas sin revanchas y finalizar con premios", async ({ page, request }) => {
    const token = await apiToken(request, STAFF);
    // Premio al 1.º lugar
    expect((await request.patch(`${API}/tournaments/${swissId}`, { headers: auth(token), data: { config: { prizes: [{ from: 1, to: 1, credits: 50 }] } } })).ok()).toBeTruthy();

    await loginUI(page, STAFF);
    await page.goto(`/#/torneos/${swissId}/inscripciones`);
    await page.getByRole("button", { name: "Iniciar torneo" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Iniciar" }).click();
    await expect(page).toHaveURL(/ronda/);

    let d = await detail(request, token, swissId);
    expect(d.tournament.totalRounds).toBe(3); // 8 jugadores → 3 rondas
    for (let r = 1; r <= 3; r++) {
      await expect(page.getByRole("button", { name: "Gana J1" }).first()).toBeVisible();
      await reportAllP1(page);
      await expect.poll(async () => (await detail(request, token, swissId)).actions.reason ?? "").not.toMatch(/Faltan \d+ resultados/);
      if (r < 3) {
        await page.getByRole("button", { name: "Siguiente ronda" }).first().click();
        await expect.poll(async () => (await detail(request, token, swissId)).tournament.currentRound).toBe(r + 1);
      }
    }
    d = await detail(request, token, swissId);
    const pairs = new Set<string>();
    for (const round of d.phases[0].rounds) {
      for (const m of round.matches) {
        if (m.p2 === null) continue;
        const k = [m.p1, m.p2].sort().join("-");
        expect(pairs.has(k), `revancha ${k}`).toBe(false);
        pairs.add(k);
      }
    }
    // Clasificación visible
    await page.goto(`/#/torneos/${swissId}/clasificacion`);
    await expect(page.getByText("OMW").first()).toBeVisible();

    await page.goto(`/#/torneos/${swissId}/ronda`);
    await page.getByRole("button", { name: "Finalizar torneo" }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Finalizar y pagar premios" }).click();
    await expect(page).toHaveURL(/resultados/);
    d = await detail(request, token, swissId);
    expect(d.tournament.status).toBe("FINISHED");
    const winner = d.registrations.find((r: { finalPosition: number }) => r.finalPosition === 1);
    expect(winner.prize).toBe(50);
  });

  test("pantalla de TV y historial del cliente", async ({ page, request }) => {
    const token = await apiToken(request, STAFF);
    const d = await detail(request, token, swissId);
    await loginUI(page, STAFF);
    await page.goto(`/#/pantalla/torneo/${swissId}/clasificacion`);
    await expect(page.getByText(d.registrations[0].displayName).first()).toBeVisible();
    const agumon = d.registrations.find((r: { displayName: string }) => r.displayName === "Agumon");
    const hist = await (await request.get(`${API}/customers/${agumon.customerId}/tournaments`, { headers: auth(token) })).json();
    expect(hist[0].tournamentId).toBe(swissId);
    expect(hist[0].finalPosition).toBeGreaterThan(0);
  });

  test("admin reabre (revierte premio) y staff no puede", async ({ request }) => {
    const staff = await apiToken(request, STAFF);
    expect((await request.post(`${API}/tournaments/${swissId}/reopen`, { headers: auth(staff) })).status()).toBe(403);
    const admin = await apiToken(request, ADMIN);
    const before = await detail(request, admin, swissId);
    const w = before.registrations.find((r: { finalPosition: number }) => r.finalPosition === 1);
    const bal = async () => (await (await request.get(`${API}/customers/${w.customerId}`, { headers: auth(admin) })).json()).balance;
    const b0 = await bal();
    expect((await request.post(`${API}/tournaments/${swissId}/reopen`, { headers: auth(admin) })).ok()).toBeTruthy();
    expect(await bal()).toBe(b0 - 50);
    expect((await request.post(`${API}/tournaments/${swissId}/finish`, { headers: auth(admin), data: {} })).ok()).toBeTruthy();
    expect(await bal()).toBe(b0);
  });

  test("eliminación directa: reportar en el bracket hasta el campeón", async ({ page, request }) => {
    const token = await apiToken(request, STAFF);
    const ids = await ensurePlayers(request, token);
    const g = await gameId(request, token, "pokemon");
    const t = await request.post(`${API}/tournaments`, {
      headers: auth(token),
      data: { name: "Pokémon KO E2E", gameId: g, scheduledAt: new Date().toISOString(), config: { format: "SINGLE_ELIM", thirdPlaceMatch: true } },
    });
    expect(t.status()).toBe(201);
    const id = (await t.json()).tournament.id;
    for (const c of ids.slice(0, 5)) {
      expect((await request.post(`${API}/tournaments/${id}/registrations`, { headers: auth(token), data: { customerId: c } })).status()).toBe(201);
    }
    expect((await request.post(`${API}/tournaments/${id}/start`, { headers: auth(token), data: {} })).ok()).toBeTruthy();

    await loginUI(page, STAFF);
    await page.goto(`/#/torneos/${id}/bracket`);
    // Reportar por la interfaz la primera partida jugable
    const d0 = await detail(request, token, id);
    const bracket = d0.phases[0].bracket;
    const first = bracket.matches.find((m: { p1: number | null; p2: number | null; result: string }) => m.p1 && m.p2 && m.result === "PENDING");
    const name = d0.registrations.find((r: { id: number }) => r.id === first.p1).displayName;
    await page.getByText(name, { exact: true }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: `Gana ${name}` }).click();
    await expect.poll(async () => {
      const d = await detail(request, token, id);
      return d.phases[0].bracket.matches.find((m: { id: number }) => m.id === first.id).result;
    }).toBe("P1_WIN");

    // El resto por API
    for (let guard = 0; guard < 20; guard++) {
      const d = await detail(request, token, id);
      const m = d.phases[0].bracket.matches.find((x: { p1: number | null; p2: number | null; result: string }) => x.p1 && x.p2 && x.result === "PENDING");
      if (!m) break;
      const r = await request.put(`${API}/tournaments/${id}/bracket/matches/${m.id}`, { headers: auth(token), data: { result: "P1_WIN" } });
      expect(r.ok()).toBeTruthy();
    }
    expect((await request.post(`${API}/tournaments/${id}/finish`, { headers: auth(token), data: {} })).ok()).toBeTruthy();
    const fin = await detail(request, token, id);
    const positions = fin.registrations.map((r: { finalPosition: number }) => r.finalPosition).sort();
    expect(positions).toEqual([1, 2, 3, 4, 5]);
    await page.goto(`/#/torneos/${id}/resultados`);
    const champ = fin.registrations.find((r: { finalPosition: number }) => r.finalPosition === 1).displayName;
    await expect(page.getByText(champ).first()).toBeVisible();
  });

  test("inicio muestra torneos y la lista los separa por estado", async ({ page }) => {
    await loginUI(page, ADMIN);
    await page.goto("/#/torneos");
    await page.getByRole("tab", { name: /Finalizados/ }).click();
    await expect(page.getByText("Digimon semanal E2E")).toBeVisible();
    await expect(page.getByText("Pokémon KO E2E")).toBeVisible();
  });
});
