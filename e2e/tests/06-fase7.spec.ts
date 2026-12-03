import { test, expect, type APIRequestContext } from "@playwright/test";
import { ADMIN, STAFF, API, apiToken, auth, loginUI } from "./helpers";

const LAN = "http://127.0.0.1:7780";

async function games(request: APIRequestContext, token: string) {
  const g = await (await request.get(`${API}/games`, { headers: auth(token) })).json();
  return Object.fromEntries(g.map((x: { slug: string; id: number }) => [x.slug, x.id])) as Record<string, number>;
}

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Variantes del mismo mazo (mayúsculas, acentos, espacios) deben agruparse.
const DECKS = ["Imperialdramon", "  imperialdramon ", "Blue Flare", "Jesmón"];

test.describe.serial("Fase 7: metajuego, asistencia, calendario y versión 1.0", () => {
  test("torneo con mazos → metajuego agrupado por arquetipo", async ({ request }) => {
    const token = await apiToken(request, STAFF);
    const g = await games(request, token);
    const t = await request.post(`${API}/tournaments`, {
      headers: auth(token),
      data: { name: "Meta E2E", gameId: g.digimon, scheduledAt: new Date().toISOString(), config: { format: "SWISS", rounds: 2, bestOf: 1, countsForRanking: false } },
    });
    const id = (await t.json()).tournament.id;
    const custs = (await (await request.get(`${API}/customers?limit=4&sort=name`, { headers: auth(token) })).json()).items;
    for (const [i, c] of custs.slice(0, 4).entries()) {
      expect((await request.post(`${API}/tournaments/${id}/registrations`, { headers: auth(token), data: { customerId: c.id, chargeFee: false, deck: DECKS[i] } })).status()).toBe(201);
    }
    expect((await request.post(`${API}/tournaments/${id}/start`, { headers: auth(token), data: {} })).ok()).toBeTruthy();
    for (let round = 1; round <= 2; round++) {
      const d = await (await request.get(`${API}/tournaments/${id}`, { headers: auth(token) })).json();
      const r = d.phases[0].rounds[d.phases[0].rounds.length - 1];
      for (const m of r.matches.filter((x: { result: string }) => x.result === "PENDING")) {
        expect((await request.put(`${API}/tournaments/${id}/matches/${m.id}`, { headers: auth(token), data: { result: "P1_WIN" } })).ok()).toBeTruthy();
      }
      if (round < 2) expect((await request.post(`${API}/tournaments/${id}/rounds/next`, { headers: auth(token), data: {} })).ok()).toBeTruthy();
    }
    expect((await request.post(`${API}/tournaments/${id}/finish`, { headers: auth(token), data: {} })).ok()).toBeTruthy();

    const meta = await (await request.get(`${API}/stats/metagame?gameId=${g.digimon}`, { headers: auth(token) })).json();
    expect(meta.withDeck).toBe(4);
    const imp = meta.archetypes.find((a: { name: string }) => a.name.toLowerCase() === "imperialdramon");
    expect(imp.players).toBe(2);
    expect(imp.share).toBeCloseTo(0.5, 5);
    expect(meta.archetypes).toHaveLength(3);
    // 4 jugadores × 2 rondas, sin BYE: 4 victorias y 4 derrotas en total.
    const wins = meta.archetypes.reduce((s: number, a: { wins: number }) => s + a.wins, 0);
    const losses = meta.archetypes.reduce((s: number, a: { losses: number }) => s + a.losses, 0);
    expect([wins, losses]).toEqual([4, 4]);
    expect(meta.archetypes.reduce((s: number, a: { tournamentWins: number }) => s + a.tournamentWins, 0)).toBe(1);

    const sug = await (await request.get(`${API}/games/${g.digimon}/archetypes?q=imp`, { headers: auth(token) })).json();
    expect(sug[0].name.toLowerCase()).toBe("imperialdramon");
    expect(sug[0].uses).toBe(2);
    // Pantalla no ve estadísticas.
    const tv = await apiToken(request, { name: "TV Tienda", pin: "5555" });
    expect((await request.get(`${API}/stats/metagame?gameId=${g.digimon}`, { headers: auth(tv) })).status()).toBe(403);
  });

  test("página de estadísticas: metajuego y asistencia", async ({ page }) => {
    await loginUI(page, STAFF);
    await page.getByRole("link", { name: "Estadísticas" }).first().click();
    // Digimon es el primer juego activo: viene elegido por defecto.
    await expect(page.getByText("Metajuego de Digimon").first()).toBeVisible();
    await expect(page.getByText(/imperialdramon/i).first()).toBeVisible();
    await expect(page.getByText("Enfrentamientos").first()).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Exportar imagen" }).click();
    expect((await download).suggestedFilename()).toMatch(/^metajuego-digimon-.*\.png$/);

    await page.getByRole("tab", { name: "Asistencia" }).click();
    await expect(page.getByText("Jugadores más constantes").first()).toBeVisible();
    await expect(page.getByText("Por día de la semana").first()).toBeVisible();
  });

  test("asistencia por API: mes actual con torneos y jugadores", async ({ request }) => {
    const token = await apiToken(request, STAFF);
    const a = await (await request.get(`${API}/stats/attendance`, { headers: auth(token) })).json();
    const now = new Date();
    const cur = a.byMonth.find((m: { month: string }) => m.month === `${now.getFullYear()}-${pad(now.getMonth() + 1)}`);
    expect(cur.tournaments).toBeGreaterThanOrEqual(3);
    expect(cur.uniquePlayers).toBeGreaterThanOrEqual(8);
    expect(a.byWeekday).toHaveLength(7);
    expect(a.topPlayers.length).toBeGreaterThan(0);
  });

  test("serie semanal, calendario y próximos torneos públicos", async ({ page, request }) => {
    const token = await apiToken(request, STAFF);
    const g = await games(request, token);
    const first = new Date();
    first.setDate(first.getDate() + 7);
    first.setHours(18, 0, 0, 0);
    const r = await request.post(`${API}/tournaments/series`, {
      headers: auth(token),
      data: { name: "Serie E2E", gameId: g.pokemon, scheduledAt: first.toISOString(), config: { format: "SWISS" }, repeatWeeks: 3 },
    });
    expect(r.status()).toBe(201);
    const created = (await r.json()).created;
    expect(created).toHaveLength(3);
    const gap = new Date(created[1].scheduledAt).getTime() - new Date(created[0].scheduledAt).getTime();
    expect(Math.round(gap / 86_400_000)).toBe(7);
    expect((await request.post(`${API}/tournaments/series`, { headers: auth(token), data: { name: "X", gameId: g.pokemon, scheduledAt: first.toISOString(), config: { format: "SWISS" }, repeatWeeks: 27 } })).status()).toBe(422);

    // Filtro por fechas del listado.
    const day = ymd(first);
    const list = await (await request.get(`${API}/tournaments?from=${day}&to=${day}`, { headers: auth(token) })).json();
    expect(list.items.map((x: { name: string }) => x.name)).toEqual(["Serie E2E"]);

    await loginUI(page, STAFF);
    await page.goto(`/#/torneos?modo=calendario&mes=${day.slice(0, 7)}`);
    await expect(page.getByText("Serie E2E").first()).toBeVisible();
    // Clic en un día libre futuro → nuevo torneo con esa fecha.
    const free = new Date(first);
    free.setDate(free.getDate() + 1);
    if (ymd(free).slice(0, 7) === day.slice(0, 7)) {
      await page.getByLabel(`Programar torneo el ${ymd(free)}`).click();
      await expect(page).toHaveURL(new RegExp(`torneos/nuevo\\?fecha=${ymd(free)}`));
    }

    const cal = await (await request.get(`${LAN}/api/public/calendar?days=30`)).json();
    expect(cal.filter((x: { name: string }) => x.name === "Serie E2E").length).toBeGreaterThanOrEqual(3);
    await page.goto(`${LAN}/#/jugador`);
    await expect(page.getByText("Próximos torneos").first()).toBeVisible();
    await expect(page.getByText("Serie E2E").first()).toBeVisible();
  });

  test("versión 1.0 y actualizador sin configurar fuera de Tauri", async ({ page, request }) => {
    const health = await (await request.get(`${API}/health`)).json();
    expect(health.version).toBe("1.0.0");
    await loginUI(page, ADMIN);
    await page.goto("/#/configuracion/acerca");
    await expect(page.getByText("Las actualizaciones automáticas no están configuradas en esta versión").first()).toBeVisible();
  });
});
