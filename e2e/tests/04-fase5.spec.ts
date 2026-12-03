import { test, expect, type APIRequestContext } from "@playwright/test";
import { ADMIN, STAFF, API, loginUI, apiToken, auth } from "./helpers";

// Depende de 03 (torneo suizo de Digimon con 8 jugadores y KO de Pokémon de 5, ambos FINISHED este mes).

const month = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

async function ranking(request: APIRequestContext, token: string, gameId?: number) {
  const q = gameId ? `&gameId=${gameId}` : "";
  return (await request.get(`${API}/ranking?month=${month()}${q}`, { headers: auth(token) })).json();
}

async function games(request: APIRequestContext, token: string) {
  const g = await (await request.get(`${API}/games`, { headers: auth(token) })).json();
  return Object.fromEntries(g.map((x: { slug: string; id: number }) => [x.slug, x.id])) as Record<string, number>;
}

async function tournamentByName(request: APIRequestContext, token: string, name: string) {
  const page = await (await request.get(`${API}/tournaments?status=FINISHED&limit=100`, { headers: auth(token) })).json();
  const t = page.items.find((x: { name: string }) => x.name === name);
  return (await request.get(`${API}/tournaments/${t.id}`, { headers: auth(token) })).json();
}

test.describe.serial("Fase 5: ranking mensual", () => {
  test("los torneos cerrados asignaron puntos con la tabla inicial", async ({ request }) => {
    const token = await apiToken(request, STAFF);
    const d = await tournamentByName(request, token, "Digimon semanal E2E");
    expect(d.tournament.pointsTableId).not.toBeNull();
    // 1.º lugar de 8 en suizo de 3 rondas, siempre ganó J1 → 3-0:
    // participación 1 + 3 victorias × 1 + 1.º lugar 10 = 14.
    const first = d.registrations.find((r: { finalPosition: number }) => r.finalPosition === 1);
    expect(first.rankingPoints).toBe(14);
    for (const r of d.registrations) expect(r.rankingPoints).toBeGreaterThanOrEqual(1);
  });

  test("top general y por juego, con posiciones compartidas", async ({ request }) => {
    const token = await apiToken(request, STAFF);
    const g = await games(request, token);
    const general = await ranking(request, token);
    const digimon = await ranking(request, token, g.digimon);
    const pokemon = await ranking(request, token, g.pokemon);
    expect(general.rows.length).toBeGreaterThan(0);
    expect(digimon.rows.length).toBe(8);
    expect(pokemon.rows.length).toBe(5);
    // General = suma de los juegos para cada cliente.
    for (const row of general.rows) {
      const sum =
        (digimon.rows.find((r: { customerId: number }) => r.customerId === row.customerId)?.points ?? 0) +
        (pokemon.rows.find((r: { customerId: number }) => r.customerId === row.customerId)?.points ?? 0);
      expect(row.points).toBeCloseTo(sum, 2);
    }
    // Formato de competencia: mismos puntos ⇒ mismo rank; rank = 1 + nº con más puntos.
    for (const row of general.rows) {
      const better = general.rows.filter((r: { points: number }) => r.points > row.points).length;
      expect(row.rank).toBe(better + 1);
    }
  });

  test("página de ranking: podio, pestañas por juego y clic a la ficha", async ({ page, request }) => {
    const token = await apiToken(request, STAFF);
    const top = (await ranking(request, token)).rows[0];
    await loginUI(page, STAFF);
    await page.goto("/#/ranking");
    await expect(page.getByText(top.displayName).first()).toBeVisible();
    await page.getByRole("tab", { name: "Digimon" }).click();
    await expect(page.getByText("Agumon").first()).toBeVisible();
    await page.getByRole("tab", { name: "Pokémon" }).click();
    await page.getByRole("tab", { name: "General" }).click();
    // Staff no ve acciones de administración
    await expect(page.getByRole("button", { name: "Ajustar puntos" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Recalcular mes" })).toHaveCount(0);
    expect((await request.post(`${API}/ranking/recalculate`, { headers: auth(token), data: { month: month() } })).status()).toBe(403);
  });

  test("ajuste general suma en el top general pero no en el del juego", async ({ request }) => {
    const admin = await apiToken(request, ADMIN);
    const g = await games(request, admin);
    const pepe = (await (await request.get(`${API}/customers?q=pepe`, { headers: auth(admin) })).json()).items[0];
    const r = await request.post(`${API}/ranking/adjustments`, {
      headers: auth(admin),
      data: { customerId: pepe.id, gameId: null, month: month(), points: 50, note: "Bono E2E" },
    });
    expect(r.status()).toBe(201);
    const general = await ranking(request, admin);
    expect(general.rows[0].customerId).toBe(pepe.id);
    expect(general.rows[0].points).toBe(50);
    const digimon = await ranking(request, admin, g.digimon);
    expect(digimon.rows.find((x: { customerId: number }) => x.customerId === pepe.id)).toBeUndefined();
  });

  test("nueva versión de tabla para Pokémon y recalcular el mes desde la interfaz", async ({ page, request }) => {
    const admin = await apiToken(request, ADMIN);
    const g = await games(request, admin);
    const before = await ranking(request, admin, g.pokemon);
    const today = new Date();
    const first = `${month()}-01`;
    const rules = { participation: 2, perWin: 2, perDraw: 1, placements: [{ from: 1, to: 1, points: 20 }], minPlayersForPlacements: 4 };
    const t = await request.post(`${API}/points-tables`, { headers: auth(admin), data: { gameId: g.pokemon, effectiveFrom: first, rules } });
    expect(t.status(), `tabla ${today.toISOString()}`).toBe(201);
    // Sin recalcular, los puntos ya asignados no cambian.
    expect((await ranking(request, admin, g.pokemon)).rows[0].points).toBe(before.rows[0].points);

    await loginUI(page, ADMIN);
    await page.goto("/#/ranking");
    await page.getByRole("button", { name: "Recalcular mes" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Recalcular" }).click();
    await expect.poll(async () => (await ranking(request, admin, g.pokemon)).rows[0].points).toBeGreaterThan(before.rows[0].points);
    // Campeón del KO de 5 con siembra 1: participación 2 + victorias × 2 + 1.º 20.
    const champ = (await ranking(request, admin, g.pokemon)).rows[0];
    expect((champ.points - 2 - 20) % 2).toBe(0);
    // La tabla nueva quedó en uso y ya no se puede editar.
    const tables = await (await request.get(`${API}/points-tables`, { headers: auth(admin) })).json();
    const created = tables.find((x: { gameId: number | null; effectiveFrom: string }) => x.gameId === g.pokemon && x.effectiveFrom === first);
    expect(created.inUse).toBe(true);
    expect((await request.patch(`${API}/points-tables/${created.id}`, { headers: auth(admin), data: { rules } })).status()).toBe(409);
  });

  test("la tabla general más antigua no se puede borrar", async ({ request }) => {
    const admin = await apiToken(request, ADMIN);
    const tables = await (await request.get(`${API}/points-tables`, { headers: auth(admin) })).json();
    const base = tables.filter((x: { gameId: number | null }) => x.gameId === null).sort((a: { effectiveFrom: string }, b: { effectiveFrom: string }) => a.effectiveFrom.localeCompare(b.effectiveFrom))[0];
    expect((await request.delete(`${API}/points-tables/${base.id}`, { headers: auth(admin) })).status()).toBe(409);
  });

  test("torneo que no cuenta para el ranking no da puntos", async ({ request }) => {
    const token = await apiToken(request, STAFF);
    const g = await games(request, token);
    const before = (await ranking(request, token, g.yugioh)).rows.length;
    const t = await request.post(`${API}/tournaments`, {
      headers: auth(token),
      data: { name: "Yugi casual E2E", gameId: g.yugioh, scheduledAt: new Date().toISOString(), config: { format: "SINGLE_ELIM", countsForRanking: false } },
    });
    const id = (await t.json()).tournament.id;
    const custs = (await (await request.get(`${API}/customers?limit=4&sort=name`, { headers: auth(token) })).json()).items;
    for (const c of custs.slice(0, 4)) {
      expect((await request.post(`${API}/tournaments/${id}/registrations`, { headers: auth(token), data: { customerId: c.id } })).status()).toBe(201);
    }
    expect((await request.post(`${API}/tournaments/${id}/start`, { headers: auth(token), data: {} })).ok()).toBeTruthy();
    for (let i = 0; i < 5; i++) {
      const d = await (await request.get(`${API}/tournaments/${id}`, { headers: auth(token) })).json();
      const m = d.phases[0].bracket.matches.find((x: { p1: number | null; p2: number | null; result: string }) => x.p1 && x.p2 && x.result === "PENDING");
      if (!m) break;
      await request.put(`${API}/tournaments/${id}/bracket/matches/${m.id}`, { headers: auth(token), data: { result: "P2_WIN" } });
    }
    expect((await request.post(`${API}/tournaments/${id}/finish`, { headers: auth(token), data: {} })).ok()).toBeTruthy();
    expect((await ranking(request, token, g.yugioh)).rows.length).toBe(before);
    const d = await (await request.get(`${API}/tournaments/${id}`, { headers: auth(token) })).json();
    expect(d.registrations.every((r: { rankingPoints: number | null }) => r.rankingPoints === null)).toBe(true);
  });

  test("Inicio, ficha del cliente, configuración de puntos y pantalla TV", async ({ page, request }) => {
    const admin = await apiToken(request, ADMIN);
    const pepe = (await (await request.get(`${API}/customers?q=pepe`, { headers: auth(admin) })).json()).items[0];
    await loginUI(page, ADMIN);
    await expect(page.getByText("Top del mes").first()).toBeVisible();
    await expect(page.getByText("Pepe").first()).toBeVisible();

    await page.goto(`/#/clientes/${pepe.id}`);
    await page.getByRole("tab", { name: "Ranking" }).click();
    await expect(page.getByText("Bono E2E").first()).toBeVisible();

    await page.goto("/#/configuracion/puntos");
    await expect(page.getByText("General").first()).toBeVisible();
    await expect(page.getByText("Pokémon").first()).toBeVisible();

    await page.goto(`/#/pantalla/ranking?mes=${month()}`);
    await expect(page.getByText("Pepe").first()).toBeVisible();
  });
});
