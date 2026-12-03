// Mock mínimo de la fase 6 (modo red, API pública, reportes de jugadores y temporizador de fase).
// Solo lo importa api/mock.ts (VITE_MOCK_API=1, desarrollo). Sin WebSocket.
import type { MockCtx } from "./mockCredits";
import type { NetworkSession, NetworkStatus, PublicTournamentDetail, PublicTournamentSummary } from "./network";
import type { Phase, PlayerReport, StandingView, TimerState, TournamentDetail, TournamentSummary } from "./tournaments";

type Handler = (method: string, url: URL, body: unknown, ctx: MockCtx) => Promise<Response | null>;
export type LiveDeps = {
  tournaments: Handler;
  ranking: Handler;
  /** Sesiones abiertas del mock principal: token → userId. */
  sessions: Map<string, number>;
  users: { id: number; name: string; role: NetworkSession["role"] }[];
};

const json = (status: number, body?: unknown) =>
  status === 204 || body === undefined ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const err = (status: number, code: string, message: string) => json(status, { error: { code, message } });
const nowIso = () => new Date().toISOString();

// ---------------------------------------------------------------------------
// Red
// ---------------------------------------------------------------------------

const net = { enabled: false, port: 7780, allowAdmin: false, error: null as string | null };
const sessionMeta = new Map<string, { id: number; createdAt: string; origin: "LOCAL" | "LAN"; ip: string | null; device: string | null }>();
let nextSessionId = 1;

function metaOf(token: string) {
  let m = sessionMeta.get(token);
  if (!m) {
    m = { id: nextSessionId++, createdAt: nowIso(), origin: "LOCAL", ip: "127.0.0.1", device: navigator.userAgent.slice(0, 60) };
    sessionMeta.set(token, m);
  }
  return m;
}

function status(deps: LiveDeps): NetworkStatus {
  return {
    enabled: net.enabled,
    running: net.enabled,
    port: net.enabled ? net.port : null,
    configuredPort: net.port,
    allowAdmin: net.allowAdmin,
    addresses: net.enabled ? [`http://192.168.1.20:${net.port}/`, `http://10.0.0.5:${net.port}/`] : [],
    error: net.error,
    callerOrigin: "LOCAL",
    connectedClients: net.enabled ? deps.sessions.size + 2 : deps.sessions.size,
  };
}

// ---------------------------------------------------------------------------
// Reportes y temporizador de fase
// ---------------------------------------------------------------------------

type MReport = PlayerReport & { tournamentId: number; status: "PENDING" | "APPLIED" | "REJECTED" | "SUPERSEDED" };
const reports: MReport[] = [];
let nextReportId = 1;

type PTimer = { durationSec: number; startedAt: number | null; accumulated: number; base: number };
const phaseTimers = new Map<number, PTimer>();

function timerView(t: PTimer): TimerState {
  const elapsed = t.accumulated + (t.startedAt !== null ? (Date.now() - t.startedAt) / 1000 : 0);
  return {
    durationSec: t.durationSec,
    running: t.startedAt !== null,
    endsAt: t.startedAt !== null ? new Date(t.startedAt + (t.durationSec - t.accumulated) * 1000).toISOString() : null,
    remainingSec: Math.round(t.durationSec - elapsed),
  };
}

function phaseTimerOf(p: Phase, d: TournamentDetail): PTimer | null {
  if (!p.bracket) return null;
  const minutes = p.order === 2 ? d.tournament.config.topRoundMinutes : d.tournament.config.roundMinutes;
  if (!minutes) return null;
  let t = phaseTimers.get(p.id);
  if (!t) {
    t = { durationSec: minutes * 60, startedAt: null, accumulated: 0, base: minutes * 60 };
    phaseTimers.set(p.id, t);
  }
  return t;
}

/** Ubica la partida de un reporte y devuelve sus jugadores. */
function findMatch(d: TournamentDetail, kind: "ROUND" | "BRACKET", matchId: string) {
  for (const p of d.phases) {
    if (kind === "ROUND")
      for (const r of p.rounds ?? []) {
        const m = r.matches.find((x) => String(x.id) === matchId);
        if (m) return { p1: m.p1, p2: m.p2, result: m.result, table: m.table, round: r.number, phase: p };
      }
    else {
      const m = p.bracket?.matches.find((x) => String(x.id) === matchId);
      if (m) return { p1: m.p1, p2: m.p2, result: m.result, table: null, round: null, phase: p };
    }
  }
  return null;
}

/** Agrega a un TournamentDetail los campos de la fase 6. */
function decorate(d: TournamentDetail): TournamentDetail {
  const tid = d.tournament.id;
  // Los reportes de partidas ya capturadas pasan a SUPERSEDED.
  for (const r of reports) {
    if (r.tournamentId !== tid || r.status !== "PENDING") continue;
    const m = findMatch(d, r.matchKind, r.matchId);
    if (!m || m.result !== "PENDING") r.status = "SUPERSEDED";
  }
  const pending = reports.filter((r) => r.tournamentId === tid && r.status === "PENDING");
  return {
    ...d,
    tournament: { ...d.tournament, config: { ...d.tournament.config, selfReport: !!d.tournament.config.selfReport }, selfReport: !!d.tournament.config.selfReport },
    phases: d.phases.map((p) => {
      const t = p.bracket && p.status === "RUNNING" ? phaseTimerOf(p, d) : p.bracket ? phaseTimers.get(p.id) : null;
      return { ...p, timer: t ? timerView(t) : null };
    }),
    pendingReports: pending.map(({ tournamentId: _t, status: _s, ...r }) => {
      const rival = pending.find((x) => x.matchKind === r.matchKind && x.matchId === r.matchId && x.registrationId !== r.registrationId);
      return { ...r, conflict: !!rival && (rival.result !== r.result || JSON.stringify(rival.games) !== JSON.stringify(r.games)) };
    }),
  };
}

export async function decorateResponse(res: Response): Promise<Response> {
  if (!res.ok || res.status === 204) return res;
  const data = await res.clone().json().catch(() => null);
  if (!data || typeof data !== "object") return res;
  if ("tournament" in data && "phases" in data && "actions" in data)
    return new Response(JSON.stringify(decorate(data as TournamentDetail)), { status: res.status, headers: res.headers });
  return res;
}

// ---------------------------------------------------------------------------
// API pública
// ---------------------------------------------------------------------------

const adminCtx = (ctx: MockCtx): MockCtx => ({ ...ctx, me: { id: 1, name: "Sistema", role: "ADMIN" } });

async function staffDetail(deps: LiveDeps, ctx: MockCtx, id: number): Promise<TournamentDetail | null> {
  const res = await deps.tournaments("GET", new URL(`http://mock/api/tournaments/${id}`), undefined, adminCtx(ctx));
  if (!res || !res.ok) return null;
  return decorate((await res.json()) as TournamentDetail);
}

function publicSummary(t: TournamentSummary & { config?: TournamentDetail["tournament"]["config"] }): PublicTournamentSummary {
  return {
    id: t.id, name: t.name, gameId: t.gameId, gameName: t.gameName, gameColor: t.gameColor, format: t.format, status: t.status,
    scheduledAt: t.scheduledAt, playersCount: t.playersCount, currentRound: t.currentRound, totalRounds: t.totalRounds,
    selfReport: !!(t.selfReport ?? t.config?.selfReport),
  };
}

async function publicDetail(deps: LiveDeps, ctx: MockCtx, id: number): Promise<PublicTournamentDetail | null> {
  const d = await staffDetail(deps, ctx, id);
  if (!d || d.tournament.status === "CANCELLED") return null;
  const t = d.tournament;
  let standings: PublicTournamentDetail["standings"] = null;
  if (d.phases.some((p) => p.rounds)) {
    const res = await deps.tournaments("GET", new URL(`http://mock/api/tournaments/${id}/standings`), undefined, adminCtx(ctx));
    if (res?.ok) {
      const s = (await res.json()) as { phaseId: number; rows: StandingView[] };
      standings = { phaseId: s.phaseId, rows: s.rows.map(({ customerId: _c, ...r }) => r) };
    }
  }
  return {
    tournament: { ...publicSummary(t), bestOf: t.config.bestOf, topBestOf: t.config.topBestOf, allowDraws: t.config.allowDraws, winner: t.winner },
    registrations: d.registrations.map((r) => ({ id: r.id, displayName: r.displayName, hasPhoto: false, photoVersion: null, droppedAfterRound: r.droppedAfterRound, finalPosition: r.finalPosition })),
    phases: d.phases,
    standings,
    pendingReports: (d.pendingReports ?? []).map((r) => ({ matchKind: r.matchKind, matchId: r.matchId, registrationId: r.registrationId, result: r.result })),
    serverNow: nowIso(),
  };
}

async function applyResult(deps: LiveDeps, ctx: MockCtx, tid: number, r: MReport): Promise<Response | null> {
  const path = r.matchKind === "ROUND" ? `/api/tournaments/${tid}/matches/${r.matchId}` : `/api/tournaments/${tid}/bracket/matches/${r.matchId}`;
  return deps.tournaments("PUT", new URL(`http://mock${path}`), { result: r.result, games: r.games ?? undefined }, adminCtx(ctx));
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export async function handleLive(method: string, url: URL, body: any, ctx: MockCtx, deps: LiveDeps, token: string | null): Promise<Response | null> {
  const path = url.pathname;
  const me = ctx.me;

  // --- Red (ADMIN)
  if (path.startsWith("/api/network")) {
    if (!me) return err(401, "UNAUTHORIZED", "Tu sesión expiró. Vuelve a iniciar sesión.");
    if (me.role !== "ADMIN") return err(403, "FORBIDDEN", "No tienes permiso para esta acción");
    if (path === "/api/network" && method === "GET") return json(200, status(deps));
    if (path === "/api/network" && method === "PUT") {
      if (body?.port !== undefined) {
        const p = Number(body.port);
        if (!Number.isInteger(p) || p < 1024 || p > 65535 || p === ctx.settings.serverPort) return err(422, "VALIDATION", "Puerto no válido");
        net.port = p;
      }
      if (body?.allowAdmin !== undefined) net.allowAdmin = !!body.allowAdmin;
      if (body?.enabled !== undefined) {
        net.enabled = !!body.enabled;
        net.error = null;
        ctx.log(me.id, net.enabled ? "RED_ENCENDIDA" : "RED_APAGADA");
      }
      return json(200, status(deps));
    }
    if (path === "/api/network/sessions" && method === "GET") {
      const list: NetworkSession[] = [...deps.sessions.entries()].map(([tk, uid]) => {
        const m = metaOf(tk);
        const u = deps.users.find((x) => x.id === uid);
        return { id: m.id, userName: u?.name ?? "?", role: u?.role ?? "STAFF", origin: m.origin, ip: m.ip, device: m.device, createdAt: m.createdAt, lastSeenAt: nowIso(), current: tk === token, live: false };
      });
      if (net.enabled) list.push({ id: 9999, userName: "Daniela", role: "STAFF", origin: "LAN", ip: "192.168.1.34", device: "Chrome · Android", createdAt: nowIso(), lastSeenAt: nowIso(), current: false, live: true });
      return json(200, list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    }
    const sm = path.match(/^\/api\/network\/sessions\/(\d+)$/);
    if (sm && method === "DELETE") {
      const id = Number(sm[1]);
      for (const [tk] of deps.sessions) {
        if (metaOf(tk).id !== id) continue;
        if (tk === token) return err(409, "CONFLICT", "No puedes cerrar tu propia sesión");
        deps.sessions.delete(tk);
        sessionMeta.delete(tk);
      }
      ctx.log(me.id, "SESION_CERRADA", { id });
      return json(204);
    }
    return null;
  }

  // --- API pública
  if (path.startsWith("/api/public/")) {
    if (path === "/api/public/info" && method === "GET") {
      const { storeName, primaryColor, secondaryColor } = ctx.settings;
      return json(200, { storeName, primaryColor, secondaryColor, serverNow: nowIso(), games: ctx.games.filter((g) => g.active).map((g) => ({ id: g.id, name: g.name, color: g.color })) });
    }
    if (path === "/api/public/tournaments" && method === "GET") {
      const res = await deps.tournaments("GET", new URL("http://mock/api/tournaments?limit=200"), undefined, adminCtx(ctx));
      const items = ((await res?.json()) as { items: TournamentSummary[] }).items;
      const order = { RUNNING: 0, REGISTRATION: 1, FINISHED: 2, CANCELLED: 3 } as const;
      const out = items
        .filter((t) => t.status !== "CANCELLED")
        .sort((a, b) => order[a.status] - order[b.status])
        .filter((t, i, arr) => t.status === "RUNNING" || arr.filter((x, j) => j < i && x.status === t.status).length < 2)
        .map((t) => publicSummary(t));
      return json(200, out);
    }
    if (path === "/api/public/calendar" && method === "GET") {
      const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days") ?? 30) || 30));
      const res = await deps.tournaments("GET", new URL("http://mock/api/tournaments?status=RUNNING,REGISTRATION&limit=500"), undefined, adminCtx(ctx));
      const items = ((await res?.json()) as { items: TournamentSummary[] }).items;
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      const end = new Date(start);
      end.setDate(end.getDate() + days);
      const out = items
        .filter((t) => t.status === "RUNNING" || (new Date(t.scheduledAt) >= start && new Date(t.scheduledAt) < end))
        .map((t) => publicSummary(t));
      return json(200, out);
    }
    const pd = path.match(/^\/api\/public\/tournaments\/(\d+)$/);
    if (pd && method === "GET") {
      const d = await publicDetail(deps, ctx, Number(pd[1]));
      return d ? json(200, d) : err(404, "NOT_FOUND", "Torneo no encontrado");
    }
    if (/^\/api\/public\/tournaments\/\d+\/registrations\/\d+\/photo$/.test(path)) return err(404, "NOT_FOUND", "Sin foto");
    if (/^\/api\/public\/ranking\/photos\/\d+$/.test(path)) return err(404, "NOT_FOUND", "Sin foto");
    const pr = path.match(/^\/api\/public\/tournaments\/(\d+)\/reports$/);
    if (pr && method === "POST") {
      const tid = Number(pr[1]);
      const d = await staffDetail(deps, ctx, tid);
      if (!d) return err(404, "NOT_FOUND", "Torneo no encontrado");
      if (d.tournament.status !== "RUNNING" || !d.tournament.config.selfReport) return err(409, "CONFLICT", "Este torneo no permite que los jugadores reporten resultados");
      const m = findMatch(d, body?.matchKind, String(body?.matchId));
      if (!m || m.phase.status !== "RUNNING") return err(409, "CONFLICT", "La partida no está en juego");
      if (m.result !== "PENDING") return err(409, "CONFLICT", "El resultado ya fue capturado por el staff");
      if (body.registrationId !== m.p1 && body.registrationId !== m.p2) return err(422, "VALIDATION", "No eres jugador de esta partida");
      if (body.result === "DRAW" && (body.matchKind !== "ROUND" || !d.tournament.config.allowDraws)) return err(422, "VALIDATION", "No se permiten empates");
      for (const r of reports) if (r.tournamentId === tid && r.status === "PENDING" && r.matchKind === body.matchKind && r.matchId === String(body.matchId) && r.registrationId === body.registrationId) r.status = "SUPERSEDED";
      const reg = d.registrations.find((r) => r.id === body.registrationId)!;
      const rep: MReport = {
        id: nextReportId++, tournamentId: tid, status: "PENDING", matchKind: body.matchKind, matchId: String(body.matchId), table: m.table, round: m.round,
        registrationId: body.registrationId, displayName: reg.displayName, result: body.result, games: body.games ?? null, conflict: false, createdAt: nowIso(), ip: "192.168.1.50",
      };
      reports.push(rep);
      const rival = reports.find((r) => r.tournamentId === tid && r.status === "PENDING" && r.matchKind === rep.matchKind && r.matchId === rep.matchId && r.registrationId !== rep.registrationId);
      if (!rival) return json(201, { status: "PENDING", message: "Esperando a que tu rival confirme o a que el staff lo capture" });
      if (rival.result !== rep.result || JSON.stringify(rival.games) !== JSON.stringify(rep.games)) return json(201, { status: "CONFLICT", message: "Tu rival reportó otra cosa: avisa al staff" });
      const res = await applyResult(deps, ctx, tid, rep);
      if (!res?.ok) return res ?? err(500, "INTERNAL", "Error");
      rep.status = "APPLIED";
      rival.status = "APPLIED";
      return json(201, { status: "APPLIED", message: "Resultado aplicado" });
    }
    if (path === "/api/public/ranking" && method === "GET") {
      const res = await deps.ranking("GET", new URL(`http://mock/api/ranking${url.search}`), undefined, adminCtx(ctx));
      if (!res?.ok) return res;
      const data = await res.json();
      return json(200, { ...data, rows: data.rows.slice(0, 50) });
    }
    return err(404, "NOT_FOUND", `Ruta no encontrada: ${method} ${path}`);
  }

  // --- Staff: aceptar / rechazar reportes y temporizador de fase
  const rr = path.match(/^\/api\/tournaments\/(\d+)\/reports\/(\d+)\/(accept|reject)$/);
  if (rr && method === "POST") {
    if (!me) return err(401, "UNAUTHORIZED", "Tu sesión expiró. Vuelve a iniciar sesión.");
    const tid = Number(rr[1]);
    const rep = reports.find((r) => r.id === Number(rr[2]) && r.tournamentId === tid);
    if (!rep || rep.status !== "PENDING") return err(404, "NOT_FOUND", "Reporte no encontrado");
    if (rr[3] === "reject") rep.status = "REJECTED";
    else {
      const res = await applyResult(deps, ctx, tid, rep);
      if (!res?.ok) return res;
      rep.status = "APPLIED";
      for (const r of reports) if (r !== rep && r.status === "PENDING" && r.tournamentId === tid && r.matchKind === rep.matchKind && r.matchId === rep.matchId) r.status = "SUPERSEDED";
    }
    const d = await staffDetail(deps, ctx, tid);
    return json(200, d);
  }
  const pt = path.match(/^\/api\/tournaments\/(\d+)\/phases\/(\d+)\/timer$/);
  if (pt && method === "PATCH") {
    if (!me) return err(401, "UNAUTHORIZED", "Tu sesión expiró. Vuelve a iniciar sesión.");
    const d = await staffDetail(deps, ctx, Number(pt[1]));
    const phase = d?.phases.find((p) => p.id === Number(pt[2]));
    if (!d || !phase) return err(404, "NOT_FOUND", "Fase no encontrada");
    if (!phase.bracket || phase.status !== "RUNNING") return err(409, "CONFLICT", "Solo las fases de eliminación en curso tienen temporizador");
    const t = phaseTimerOf(phase, d);
    if (!t) return err(409, "CONFLICT", "Esta fase no tiene tiempo configurado");
    const now = Date.now();
    switch (body?.action) {
      case "START":
        t.accumulated = 0;
        t.startedAt = now;
        break;
      case "PAUSE":
        if (t.startedAt !== null) {
          t.accumulated += (now - t.startedAt) / 1000;
          t.startedAt = null;
        }
        break;
      case "RESUME":
        if (t.startedAt === null) t.startedAt = now;
        break;
      case "ADD":
        t.durationSec = Math.max(60, t.durationSec + Number(body.seconds ?? 0));
        break;
      case "RESET":
        t.durationSec = t.base;
        t.accumulated = 0;
        t.startedAt = null;
        break;
      default:
        return err(422, "VALIDATION", "Acción no válida");
    }
    return json(200, { ...phase, timer: timerView(t) });
  }
  return null;
}
