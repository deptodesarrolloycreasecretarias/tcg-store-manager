// Mock en memoria de la fase 5 (ranking mensual). Solo lo importan api/mock.ts y api/mockTournaments.ts
// (VITE_MOCK_API=1, desarrollo). Los puntos se derivan de los torneos finalizados del mock.
import type { Game } from "./types";
import type { CustomerRankingMonth, PointsConcept, PointsEntry, PointsRules, PointsTable, Ranking, RankingRow } from "./ranking";
import { mockLedger, type MockCtx } from "./mockCredits";
import { addMonths, currentMonth, monthSpan, round2 } from "../utils/ranking";
import { localDate } from "../utils/dates";

/** Lo que el ranking necesita saber de un torneo del mock. */
export type RankTour = {
  id: number;
  name: string;
  gameId: number;
  status: string;
  /** ISO: iniciado_en ?? programado_para. */
  date: string;
  countsForRanking: boolean;
  multiplier: number;
  regs: { regId: number; customerId: number; finalPosition: number | null; wins: number; draws: number; losses: number }[];
};

type DbTable = { id: number; gameId: number | null; effectiveFrom: string; rules: PointsRules; createdBy: number | null; createdAt: string };
type DbEntry = {
  id: number;
  customerId: number;
  gameId: number | null;
  tournamentId: number | null;
  regId: number | null;
  tableId: number | null;
  concept: PointsConcept;
  units: number | null;
  pointsC: number;
  month: string;
  note: string | null;
  userId: number | null;
  createdAt: string;
};

let source: () => RankTour[] = () => [];
let ensureSource: (ctx: MockCtx) => void = () => undefined;
/** Lo registra mockTournaments: lista de torneos y su siembra perezosa. */
export function setRankingSource(list: () => RankTour[], ensure: (ctx: MockCtx) => void) {
  source = list;
  ensureSource = ensure;
}

const toC = (n: number) => Math.round(n * 100);
const fromC = (c: number) => c / 100;
const nowIso = () => new Date().toISOString();
const monthOf = (iso: string) => currentMonth(new Date(iso));

function json(status: number, body?: unknown): Response {
  if (status === 204 || body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
function err(status: number, code: string, message: string) {
  return json(status, { error: { code, message } });
}

// ---------------------------------------------------------------------------
// Tablas iniciales (relativas al mes actual para que la demo siempre tenga sentido)
// ---------------------------------------------------------------------------

const today = new Date();
const monthStart = (delta: number) => localDate(new Date(today.getFullYear(), today.getMonth() + delta, 1));
let nextTableId = 1;
let nextEntryId = 1;
const tables: DbTable[] = [
  {
    id: nextTableId++, gameId: null, effectiveFrom: "2000-01-01", createdBy: null, createdAt: new Date(today.getFullYear() - 1, 0, 3).toISOString(),
    rules: { participation: 1, perWin: 1, perDraw: 0.5, placements: [{ from: 1, to: 1, points: 10 }, { from: 2, to: 2, points: 7 }, { from: 3, to: 4, points: 5 }, { from: 5, to: 8, points: 3 }], minPlayersForPlacements: 4 },
  },
  {
    id: nextTableId++, gameId: null, effectiveFrom: monthStart(-1), createdBy: 1, createdAt: new Date(today.getFullYear(), today.getMonth() - 1, 1, 10).toISOString(),
    rules: { participation: 2, perWin: 1, perDraw: 0.5, placements: [{ from: 1, to: 1, points: 10 }, { from: 2, to: 2, points: 7 }, { from: 3, to: 4, points: 5 }, { from: 5, to: 8, points: 3 }], minPlayersForPlacements: 4 },
  },
  {
    id: nextTableId++, gameId: 1, effectiveFrom: monthStart(0), createdBy: 1, createdAt: new Date(today.getFullYear(), today.getMonth(), 1, 11).toISOString(),
    rules: { participation: 2, perWin: 1.5, perDraw: 0.5, placements: [{ from: 1, to: 1, points: 12 }, { from: 2, to: 2, points: 8 }, { from: 3, to: 4, points: 5 }, { from: 5, to: 8, points: 2.5 }], minPlayersForPlacements: 6 },
  },
  {
    id: nextTableId++, gameId: 2, effectiveFrom: monthStart(1), createdBy: 1, createdAt: nowIso(),
    rules: { participation: 1, perWin: 2, perDraw: 1, placements: [{ from: 1, to: 1, points: 15 }, { from: 2, to: 2, points: 10 }, { from: 3, to: 4, points: 6 }], minPlayersForPlacements: 8 },
  },
];
const entries: DbEntry[] = [];

function applicable(gameId: number, date: string): DbTable | null {
  const best = (list: DbTable[]) => list.filter((t) => t.effectiveFrom <= date).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0] ?? null;
  return best(tables.filter((t) => t.gameId === gameId)) ?? best(tables.filter((t) => t.gameId === null));
}

// ---------------------------------------------------------------------------
// Ganchos usados por mockTournaments
// ---------------------------------------------------------------------------

/** Al finalizar un torneo: calcula y guarda los puntos (salvo que no cuente). */
export function awardPoints(t: RankTour, userId: number | null = null) {
  clearPoints(t.id);
  if (!t.countsForRanking) return 0;
  const table = applicable(t.gameId, localDate(new Date(t.date)));
  if (!table) return 0;
  const r = table.rules;
  const k = t.multiplier || 1;
  const month = monthOf(t.date);
  const players = t.regs.length;
  let n = 0;
  for (const g of t.regs) {
    const add = (concept: PointsConcept, units: number | null, pts: number) => {
      const c = toC(round2(pts * k));
      if (c === 0) return;
      entries.push({ id: nextEntryId++, customerId: g.customerId, gameId: t.gameId, tournamentId: t.id, regId: g.regId, tableId: table.id, concept, units, pointsC: c, month, note: null, userId, createdAt: nowIso() });
      n++;
    };
    add("PARTICIPACION", null, r.participation);
    add("VICTORIAS", g.wins, r.perWin * g.wins);
    add("EMPATES", g.draws, r.perDraw * g.draws);
    if (g.finalPosition !== null && (r.minPlayersForPlacements === 0 || players >= r.minPlayersForPlacements)) {
      const pl = r.placements.find((p) => g.finalPosition! >= p.from && g.finalPosition! <= p.to);
      if (pl) add("POSICION", g.finalPosition, pl.points);
    }
  }
  return n;
}

/** Al reabrir o cancelar: borra los puntos del torneo. */
export function clearPoints(tournamentId: number) {
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i].tournamentId === tournamentId) entries.splice(i, 1);
}

/** `Registration.rankingPoints` */
export function regPoints(tournamentId: number, regId: number): number {
  return fromC(entries.filter((e) => e.tournamentId === tournamentId && e.regId === regId).reduce((a, e) => a + e.pointsC, 0));
}

/** `TournamentDetail.tournament.pointsTableId` */
export function tourTable(tournamentId: number): number | null {
  return entries.find((e) => e.tournamentId === tournamentId)?.tableId ?? null;
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

const inRange = (m: string, from: string, to: string) => m >= from && m <= to;

function computeRanking(from: string, to: string, gameId: number | null, limit = 100): Ranking {
  const list = entries.filter((e) => inRange(e.month, from, to) && (gameId === null || e.gameId === gameId));
  const pts = new Map<number, number>();
  for (const e of list) pts.set(e.customerId, (pts.get(e.customerId) ?? 0) + e.pointsC);
  const tids = new Set(list.map((e) => e.tournamentId).filter((x): x is number => x !== null));
  // Las estadísticas cuentan solo los torneos que dieron puntos.
  const finished = source().filter((t) => tids.has(t.id));
  const rows: RankingRow[] = [];
  for (const [cid, c] of pts) {
    const cust = mockLedger.customer(cid);
    if (!cust) continue;
    let tournaments = 0, wins = 0, draws = 0, losses = 0, podiums = 0;
    let best: number | null = null;
    for (const t of finished) {
      const g = t.regs.find((x) => x.customerId === cid);
      if (!g) continue;
      tournaments++;
      wins += g.wins;
      draws += g.draws;
      losses += g.losses;
      if (g.finalPosition !== null) {
        best = best === null ? g.finalPosition : Math.min(best, g.finalPosition);
        if (g.finalPosition <= 3) podiums++;
      }
    }
    rows.push({
      rank: 0, customerId: cid, displayName: cust.nickname ?? cust.name, name: cust.name, nickname: cust.nickname, hasPhoto: cust.hasPhoto, photoVersion: cust.photoVersion,
      points: fromC(c), tournaments, wins, draws, losses, bestPosition: best, podiums,
    });
  }
  rows.sort((a, b) => b.points - a.points || a.displayName.localeCompare(b.displayName, "es"));
  rows.forEach((r, i) => (r.rank = i > 0 && rows[i - 1].points === r.points ? rows[i - 1].rank : i + 1));
  return { from, to, gameId, rows: rows.slice(0, limit), totalPlayers: rows.length, tournamentsCount: tids.size };
}

function entryView(e: DbEntry, ctx: MockCtx): PointsEntry {
  const t = e.tournamentId !== null ? source().find((x) => x.id === e.tournamentId) : undefined;
  return {
    id: e.id, month: e.month, gameId: e.gameId, gameName: ctx.games.find((g) => g.id === e.gameId)?.name ?? null,
    tournamentId: e.tournamentId, tournamentName: t?.name ?? null, concept: e.concept, units: e.units, points: fromC(e.pointsC), note: e.note,
    userName: ctx.users.find((u) => u.id === e.userId)?.name ?? null, createdAt: e.createdAt,
  };
}

function tableView(t: DbTable, ctx: MockCtx): PointsTable {
  return {
    id: t.id, gameId: t.gameId, gameName: ctx.games.find((g) => g.id === t.gameId)?.name ?? null, effectiveFrom: t.effectiveFrom, rules: structuredClone(t.rules),
    inUse: entries.some((e) => e.tableId === t.id), createdBy: ctx.users.find((u) => u.id === t.createdBy)?.name ?? null, createdAt: t.createdAt,
  };
}

function sortedTables(): DbTable[] {
  return [...tables].sort((a, b) => (a.gameId ?? 0) - (b.gameId ?? 0) || b.effectiveFrom.localeCompare(a.effectiveFrom));
}

const isPts = (n: unknown) => typeof n === "number" && n >= 0 && n <= 1000 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
function validateRules(r: PointsRules | undefined): string | null {
  if (!r) return "Faltan las reglas";
  if (![r.participation, r.perWin, r.perDraw].every(isPts)) return "Los puntos van de 0 a 1000, con 2 decimales";
  if (!Number.isInteger(r.minPlayersForPlacements) || r.minPlayersForPlacements < 0 || r.minPlayersForPlacements > 256) return "El mínimo de jugadores va de 0 a 256";
  const ps = [...(r.placements ?? [])].sort((a, b) => a.from - b.from);
  for (let i = 0; i < ps.length; i++) {
    if (!(ps[i].from >= 1 && ps[i].to >= ps[i].from && ps[i].to <= 256) || !isPts(ps[i].points)) return "Rango por posición no válido";
    if (i > 0 && ps[i].from <= ps[i - 1].to) return "Los rangos por posición se traslapan";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Datos de ejemplo: ajustes en varios meses y empates en el podio del mes actual
// ---------------------------------------------------------------------------

let demoSeeded = false;
function seedDemo(ctx: MockCtx) {
  if (demoSeeded) return;
  demoSeeded = true;
  const cur = currentMonth();
  const adj = (customerId: number, gameId: number | null, month: string, points: number, note: string, userId = 1) =>
    entries.push({ id: nextEntryId++, customerId, gameId, tournamentId: null, regId: null, tableId: null, concept: "AJUSTE", units: null, pointsC: toC(points), month, note, userId, createdAt: nowIso() });

  // Empate en el 2.º lugar del ranking de Digimon del mes.
  const dg = computeRanking(cur, cur, 1).rows;
  if (dg.length >= 3 && dg[1].points !== dg[2].points) adj(dg[2].customerId, 1, cur, round2(dg[1].points - dg[2].points), "Apoyo como juez en el Digimon semanal");
  // Empate en el 3.er lugar del ranking general.
  const gen = computeRanking(cur, cur, null).rows;
  if (gen.length >= 4 && !gen.slice(0, 4).some((r, i, a) => i > 0 && a[i - 1].points === r.points)) {
    adj(gen[3].customerId, null, cur, round2(gen[2].points - gen[3].points), "Bonificación por traer a un jugador nuevo");
  }
  // Algunos ajustes de meses anteriores.
  const ids = mockLedger.activeCustomerIds();
  if (ids.length > 6) {
    adj(ids[1], null, addMonths(cur, -1), 3, "Ayudó a montar el Locals de octubre");
    adj(ids[4], 3, addMonths(cur, -1), -2, "Penalización por conducta antideportiva", 1);
    adj(ids[6], 2, addMonths(cur, -2), 1.5, "Corrección: no se registró un BYE");
  }
  void ctx;
}

// ---------------------------------------------------------------------------
// Rutas
// ---------------------------------------------------------------------------

export function dashboardRanking(ctx: MockCtx) {
  ensureSource(ctx);
  seedDemo(ctx);
  const m = currentMonth();
  return { month: m, top: computeRanking(m, m, null, 5).rows };
}

export async function handleRanking(method: string, url: URL, body: any, ctx: MockCtx): Promise<Response | null> {
  const path = url.pathname;
  const isRankingPath = /^\/api\/(ranking|points-tables)(\/|$)/.test(path) || /^\/api\/customers\/\d+\/ranking$/.test(path);
  if (!isRankingPath) return null;
  const me = ctx.me;
  if (!me) return err(401, "UNAUTHORIZED", "Tu sesión expiró. Vuelve a iniciar sesión.");
  ensureSource(ctx);
  seedDemo(ctx);
  const isAdmin = me.role === "ADMIN";
  const forbidden = () => err(403, "FORBIDDEN", "No tienes permiso para esta acción");
  const sp = url.searchParams;
  const games: Game[] = ctx.games;

  if (path === "/api/ranking" && method === "GET") {
    const from = sp.get("month") || currentMonth();
    const to = sp.get("to") || from;
    if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to)) return err(422, "VALIDATION", "Mes no válido");
    if (to < from) return err(422, "VALIDATION", "El mes final debe ser igual o posterior al inicial");
    if (monthSpan(from, to) > 12) return err(422, "VALIDATION", "El rango máximo es de 12 meses");
    const gameId = sp.get("gameId") ? Number(sp.get("gameId")) : null;
    return json(200, computeRanking(from, to, gameId, Number(sp.get("limit") ?? 100)));
  }
  if (path === "/api/ranking/months" && method === "GET") {
    const set = new Set(entries.map((e) => e.month));
    set.add(currentMonth());
    return json(200, [...set].sort().reverse());
  }
  const cr = path.match(/^\/api\/customers\/(\d+)\/ranking$/);
  if (cr && method === "GET") {
    const cid = Number(cr[1]);
    if (!mockLedger.customer(cid)) return err(404, "NOT_FOUND", "Cliente no encontrado");
    const year = Number(sp.get("year") ?? new Date().getFullYear());
    const mine = entries.filter((e) => e.customerId === cid && e.month.startsWith(`${year}-`));
    const months = [...new Set(mine.map((e) => e.month))].sort();
    const out: CustomerRankingMonth[] = months.map((m) => {
      const genRow = computeRanking(m, m, null).rows.find((r) => r.customerId === cid);
      const gameIds = [...new Set(mine.filter((e) => e.month === m && e.gameId !== null).map((e) => e.gameId!))];
      return {
        month: m,
        general: genRow ? { points: genRow.points, rank: genRow.rank } : null,
        byGame: gameIds
          .map((gid) => {
            const g = games.find((x) => x.id === gid)!;
            const row = computeRanking(m, m, gid).rows.find((r) => r.customerId === cid);
            return row ? { gameId: gid, gameName: g.name, gameColor: g.color, points: row.points, rank: row.rank } : null;
          })
          .filter((x): x is NonNullable<typeof x> => !!x)
          .sort((a, b) => a.gameId - b.gameId),
      };
    });
    const list = [...mine].sort((a, b) => b.month.localeCompare(a.month) || b.createdAt.localeCompare(a.createdAt) || b.id - a.id).map((e) => entryView(e, ctx));
    return json(200, { year, months: out, entries: list });
  }

  // Tablas
  if (path === "/api/points-tables/applicable" && method === "GET") {
    const gid = Number(sp.get("gameId"));
    const date = sp.get("date") || localDate();
    const t = applicable(gid, date);
    return t ? json(200, tableView(t, ctx)) : err(404, "NOT_FOUND", "No hay tabla de puntos aplicable");
  }
  if (path === "/api/points-tables" && method === "GET") return isAdmin ? json(200, sortedTables().map((t) => tableView(t, ctx))) : forbidden();
  if (path === "/api/points-tables" && method === "POST") {
    if (!isAdmin) return forbidden();
    const v = validateRules(body?.rules);
    if (v) return err(422, "VALIDATION", v);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body?.effectiveFrom ?? ""))) return err(422, "VALIDATION", "Fecha no válida");
    const gameId = body.gameId ?? null;
    if (tables.some((t) => t.gameId === gameId && t.effectiveFrom === body.effectiveFrom)) return err(409, "CONFLICT", "Ya existe una versión con el mismo juego y fecha");
    const t: DbTable = { id: nextTableId++, gameId, effectiveFrom: body.effectiveFrom, rules: body.rules, createdBy: me.id, createdAt: nowIso() };
    tables.push(t);
    ctx.log(me.id, "POINTS_TABLE_SAVED", { id: t.id });
    return json(201, tableView(t, ctx));
  }
  const tm = path.match(/^\/api\/points-tables\/(\d+)$/);
  if (tm) {
    if (!isAdmin) return forbidden();
    const t = tables.find((x) => x.id === Number(tm[1]));
    if (!t) return err(404, "NOT_FOUND", "Tabla no encontrada");
    const inUse = entries.some((e) => e.tableId === t.id);
    if (method === "PATCH") {
      if (inUse) return err(409, "CONFLICT", "Ya se usó para calcular puntos; crea una nueva versión");
      if (body.rules) {
        const v = validateRules(body.rules);
        if (v) return err(422, "VALIDATION", v);
      }
      if (body.effectiveFrom && tables.some((x) => x !== t && x.gameId === t.gameId && x.effectiveFrom === body.effectiveFrom))
        return err(409, "CONFLICT", "Ya existe una versión con el mismo juego y fecha");
      if (body.effectiveFrom) t.effectiveFrom = body.effectiveFrom;
      if (body.rules) t.rules = body.rules;
      ctx.log(me.id, "POINTS_TABLE_SAVED", { id: t.id });
      return json(200, tableView(t, ctx));
    }
    if (method === "DELETE") {
      if (inUse) return err(409, "CONFLICT", "Ya se usó para calcular puntos; no se puede borrar");
      const oldest = tables.filter((x) => x.gameId === null).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))[0];
      if (t === oldest) return err(409, "CONFLICT", "La tabla general más antigua no se puede borrar");
      tables.splice(tables.indexOf(t), 1);
      ctx.log(me.id, "POINTS_TABLE_DELETED", { id: t.id });
      return json(204);
    }
  }

  // Ajustes y recálculo
  if (path === "/api/ranking/adjustments" && method === "POST") {
    if (!isAdmin) return forbidden();
    const pts = Number(body?.points);
    const note = String(body?.note ?? "").trim();
    if (!mockLedger.customer(Number(body?.customerId))) return err(422, "VALIDATION", "Cliente no válido");
    if (!/^\d{4}-\d{2}$/.test(String(body?.month ?? ""))) return err(422, "VALIDATION", "Mes no válido");
    if (!pts || pts < -1000 || pts > 1000 || Math.abs(pts * 100 - Math.round(pts * 100)) > 1e-6) return err(422, "VALIDATION", "Los puntos van de −1000 a 1000 (distintos de 0), con 2 decimales");
    if (note.length < 3 || note.length > 200) return err(422, "VALIDATION", "El motivo debe tener de 3 a 200 caracteres");
    const e: DbEntry = { id: nextEntryId++, customerId: Number(body.customerId), gameId: body.gameId ?? null, tournamentId: null, regId: null, tableId: null, concept: "AJUSTE", units: null, pointsC: toC(pts), month: body.month, note, userId: me.id, createdAt: nowIso() };
    entries.push(e);
    ctx.log(me.id, "RANKING_ADJUSTED", { id: e.id, customerId: e.customerId, points: pts });
    return json(201, entryView(e, ctx));
  }
  const am = path.match(/^\/api\/ranking\/adjustments\/(\d+)$/);
  if (am && method === "DELETE") {
    if (!isAdmin) return forbidden();
    const i = entries.findIndex((e) => e.id === Number(am[1]));
    if (i < 0) return err(404, "NOT_FOUND", "Ajuste no encontrado");
    if (entries[i].concept !== "AJUSTE") return err(409, "CONFLICT", "Solo se pueden borrar ajustes");
    entries.splice(i, 1);
    ctx.log(me.id, "RANKING_ADJUSTMENT_DELETED", { id: Number(am[1]) });
    return json(204);
  }
  if (path === "/api/ranking/recalculate" && method === "POST") {
    if (!isAdmin) return forbidden();
    const month = String(body?.month ?? "");
    if (!/^\d{4}-\d{2}$/.test(month)) return err(422, "VALIDATION", "Mes no válido");
    const list = source().filter((t) => t.status === "FINISHED" && monthOf(t.date) === month);
    let n = 0;
    for (const t of list) n += awardPoints(t, me.id);
    ctx.log(me.id, "RANKING_RECALCULATED", { month, tournaments: list.length });
    return json(200, { tournaments: list.length, entries: n });
  }

  return null;
}
