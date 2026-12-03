// Mock en memoria del contrato de la fase 1. Solo se carga con VITE_MOCK_API=1
// mediante import dinámico desde main.tsx; no forma parte del build de producción.
import type {
  ActivityItem,
  Backup,
  BackupKind,
  Game,
  Role,
  Settings,
  User,
} from "./types";
import type { Transport } from "./client";
import { handleCredits } from "./mockCredits";
import { dashboardTournaments, handleStats, handleTournaments } from "./mockTournaments";
import { dashboardRanking, handleRanking } from "./mockRanking";
import { decorateResponse, handleLive } from "./mockLive";
import { dashboardSales, handleSales } from "./mockSales";

type DbUser = User & { pin: string; failed: number; lockedUntil: number | null };

const now = () => new Date().toISOString();
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

// Con "?mock-empty" en la URL se simula una instalación nueva (asistente).
const startEmpty = new URLSearchParams(window.location.search).has("mock-empty");

const db = {
  users: [] as DbUser[],
  sessions: new Map<string, number>(),
  settings: {
    storeName: "TCG Store Manager",
    primaryColor: "#D23C46",
    secondaryColor: "#2FA3E6",
    backupDir: null,
    backupRetention: 14,
    autoBackup: true,
    serverPort: 7777,
    allowNegativeBalance: false,
  } as Settings,
  backups: [] as Backup[],
  activity: [] as ActivityItem[],
  games: [
    { id: 1, name: "Digimon", slug: "digimon", tiebreakerPreset: "BANDAI", winPoints: 3, drawPoints: 1, allowDraws: true, mwFloor: 0.33, mwCap: 1.0, color: "#F28C28", active: true },
    { id: 2, name: "Pokémon", slug: "pokemon", tiebreakerPreset: "POKEMON", winPoints: 3, drawPoints: 1, allowDraws: true, mwFloor: 0.25, mwCap: 1.0, color: "#FFCB05", active: true },
    { id: 3, name: "Yu-Gi-Oh!", slug: "yugioh", tiebreakerPreset: "KONAMI", winPoints: 3, drawPoints: 1, allowDraws: true, mwFloor: null, mwCap: null, color: "#8E44AD", active: true },
  ] as Game[],
};

function stamp(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

function makeBackup(kind: BackupKind, at = new Date()): Backup {
  return {
    fileName: `tcg-store-manager_${stamp(at)}_${kind}.db`,
    sizeBytes: 180_000 + Math.floor(Math.random() * 90_000),
    createdAt: at.toISOString(),
    kind,
  };
}

let nextUserId = 1;
let nextActivityId = 1;

function log(userId: number | null, action: string, detail: Record<string, unknown> | null = null) {
  const u = db.users.find((x) => x.id === userId);
  db.activity.unshift({
    id: nextActivityId++,
    userId,
    userName: u?.name ?? null,
    action,
    detail,
    createdAt: now(),
  });
}

function addUser(name: string, role: Role, pin: string): DbUser {
  const u: DbUser = {
    id: nextUserId++,
    name,
    role,
    active: true,
    createdAt: now(),
    lastLoginAt: null,
    pin,
    failed: 0,
    lockedUntil: null,
  };
  db.users.push(u);
  return u;
}

if (!startEmpty) {
  addUser("Admin", "ADMIN", "1234");
  addUser("Daniela", "STAFF", "1111");
  addUser("Juez Toño", "STAFF", "2222");
  addUser("Pantalla", "PANTALLA", "9999");
  for (let i = 0; i < 60; i++) {
    db.activity.push({
      id: nextActivityId++,
      userId: 1 + (i % 3),
      userName: ["Admin", "Daniela", "Juez Toño"][i % 3],
      action: ["LOGIN", "LOGOUT", "SETTINGS_UPDATED", "BACKUP_CREATED", "LOGIN_FAILED"][i % 5],
      detail: i % 5 === 3 ? { fileName: `tcg-store-manager_2026112${i % 10}-120000_AUTO.db` } : null,
      createdAt: hoursAgo(i * 3 + 1),
    });
  }
  db.backups = [
    makeBackup("AUTO", new Date(Date.now() - 5 * 3600_000)),
    makeBackup("MANUAL", new Date(Date.now() - 28 * 3600_000)),
    makeBackup("AUTO", new Date(Date.now() - 29 * 3600_000)),
    makeBackup("PRE_RESTORE", new Date(Date.now() - 50 * 3600_000)),
    makeBackup("AUTO", new Date(Date.now() - 53 * 3600_000)),
  ];
}

const publicUser = ({ pin: _p, failed: _f, lockedUntil: _l, ...u }: DbUser): User => u;

function json(status: number, body?: unknown): Response {
  if (status === 204 || body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function err(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return json(status, { error: { code, message, ...extra } });
}

function newToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function loginResponse(u: DbUser) {
  const token = newToken();
  db.sessions.set(token, u.id);
  u.lastLoginAt = now();
  return {
    token,
    user: publicUser(u),
    expiresAt: new Date(Date.now() + 12 * 3600_000).toISOString(),
  };
}

const validPin = (pin: unknown) => typeof pin === "string" && /^\d{4,8}$/.test(pin);
const activeAdmins = () => db.users.filter((u) => u.active && u.role === "ADMIN");

async function handle(method: string, url: URL, headers: Headers, body: any, rawBody?: unknown): Promise<Response> {
  const path = url.pathname;
  const token = headers.get("Authorization")?.replace(/^Bearer /, "") ?? null;
  const me = token ? db.users.find((u) => u.id === db.sessions.get(token)) : undefined;
  const requireAuth = () => (me ? null : err(401, "UNAUTHORIZED", "Tu sesión expiró. Vuelve a iniciar sesión."));
  const requireAdmin = () =>
    requireAuth() ?? (me!.role === "ADMIN" ? null : err(403, "FORBIDDEN", "No tienes permiso para esta acción"));

  // --- Sistema
  if (method === "GET" && path === "/api/health")
    return json(200, { status: "ok", version: "1.0.0", dbPath: "C:\\Users\\GG\\AppData\\Roaming\\com.tcgstoremanager.app\\tcg-store-manager.db" });
  if (method === "GET" && path === "/api/setup/status") return json(200, { needsSetup: db.users.length === 0 });
  if (method === "POST" && path === "/api/setup") {
    if (db.users.length > 0) return err(409, "CONFLICT", "La tienda ya está configurada");
    if (!body?.storeName?.trim() || !body?.adminName?.trim()) return err(422, "VALIDATION", "Faltan datos");
    if (!validPin(body.pin)) return err(422, "VALIDATION", "El PIN debe tener de 4 a 8 dígitos");
    db.settings.storeName = body.storeName.trim();
    const u = addUser(body.adminName.trim(), "ADMIN", body.pin);
    log(u.id, "SETUP");
    return json(200, loginResponse(u));
  }

  // --- Auth
  if (method === "GET" && path === "/api/auth/users")
    return json(200, db.users.filter((u) => u.active).map(({ id, name, role }) => ({ id, name, role })));
  if (method === "POST" && path === "/api/auth/login") {
    const u = db.users.find((x) => x.id === body?.userId && x.active);
    if (!u) return err(404, "NOT_FOUND", "Usuario no encontrado");
    if (u.lockedUntil && u.lockedUntil > Date.now()) {
      const secs = Math.ceil((u.lockedUntil - Date.now()) / 1000);
      return err(423, "LOCKED", "Demasiados intentos. Espera un momento.", { retryAfterSeconds: secs });
    }
    if (u.pin !== body?.pin) {
      u.failed++;
      log(u.id, "LOGIN_FAILED");
      if (u.failed >= 5) {
        u.failed = 0;
        u.lockedUntil = Date.now() + 60_000;
        return err(423, "LOCKED", "Demasiados intentos. Espera un momento.", { retryAfterSeconds: 60 });
      }
      return err(401, "INVALID_PIN", "PIN incorrecto");
    }
    u.failed = 0;
    u.lockedUntil = null;
    log(u.id, "LOGIN");
    return json(200, loginResponse(u));
  }
  if (method === "POST" && path === "/api/auth/logout") {
    const e = requireAuth();
    if (e) return e;
    db.sessions.delete(token!);
    log(me!.id, "LOGOUT");
    return json(204);
  }
  if (method === "GET" && path === "/api/auth/me") return requireAuth() ?? json(200, publicUser(me!));

  // --- Usuarios
  if (path === "/api/users" && method === "GET") return requireAdmin() ?? json(200, db.users.map(publicUser));
  if (path === "/api/users" && method === "POST") {
    const e = requireAdmin();
    if (e) return e;
    const name = String(body?.name ?? "").trim();
    if (!name) return err(422, "VALIDATION", "El nombre es obligatorio");
    if (!validPin(body?.pin)) return err(422, "VALIDATION", "El PIN debe tener de 4 a 8 dígitos");
    if (db.users.some((u) => u.name.toLowerCase() === name.toLowerCase()))
      return err(409, "CONFLICT", `Ya existe un usuario llamado "${name}"`);
    const u = addUser(name, body.role, body.pin);
    log(me!.id, "USER_CREATED", { userId: u.id, name });
    return json(201, publicUser(u));
  }
  const userMatch = path.match(/^\/api\/users\/(\d+)$/);
  if (userMatch && method === "PATCH") {
    const e = requireAdmin();
    if (e) return e;
    const u = db.users.find((x) => x.id === Number(userMatch[1]));
    if (!u) return err(404, "NOT_FOUND", "Usuario no encontrado");
    const losesAdmin =
      u.role === "ADMIN" && u.active && ((body.role && body.role !== "ADMIN") || body.active === false);
    if (losesAdmin && activeAdmins().length <= 1)
      return err(409, "CONFLICT", "No puedes desactivar ni quitar el rol al último administrador activo");
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (db.users.some((x) => x.id !== u.id && x.name.toLowerCase() === name.toLowerCase()))
        return err(409, "CONFLICT", `Ya existe un usuario llamado "${name}"`);
      u.name = name;
    }
    if (body.pin !== undefined) {
      if (!validPin(body.pin)) return err(422, "VALIDATION", "El PIN debe tener de 4 a 8 dígitos");
      u.pin = body.pin;
    }
    if (body.role !== undefined) u.role = body.role;
    if (body.active !== undefined) u.active = body.active;
    log(me!.id, "USER_UPDATED", { userId: u.id });
    return json(200, publicUser(u));
  }

  // --- Configuración
  if (method === "GET" && path === "/api/settings/public") {
    const { storeName, primaryColor, secondaryColor, allowNegativeBalance } = db.settings;
    return json(200, { storeName, primaryColor, secondaryColor, allowNegativeBalance });
  }
  if (method === "GET" && path === "/api/settings") return requireAdmin() ?? json(200, db.settings);
  if (method === "PUT" && path === "/api/settings") {
    const e = requireAdmin();
    if (e) return e;
    db.settings = { ...db.settings, ...body };
    log(me!.id, "SETTINGS_UPDATED", body);
    return json(200, db.settings);
  }

  // --- Respaldos
  if (path === "/api/backups" && method === "GET") {
    const e = requireAdmin();
    if (e) return e;
    return json(200, {
      dir: db.settings.backupDir ?? "C:\\Users\\GG\\AppData\\Roaming\\com.tcgstoremanager.app\\backups",
      lastBackupAt: db.backups[0]?.createdAt ?? null,
      items: db.backups,
    });
  }
  if (path === "/api/backups" && method === "POST") {
    const e = requireAdmin();
    if (e) return e;
    const b = makeBackup("MANUAL");
    db.backups.unshift(b);
    log(me!.id, "BACKUP_CREATED", { fileName: b.fileName });
    return json(201, b);
  }
  const restoreMatch = path.match(/^\/api\/backups\/([^/]+)\/restore$/);
  if (restoreMatch && method === "POST") {
    const e = requireAdmin();
    if (e) return e;
    const name = decodeURIComponent(restoreMatch[1]);
    if (!db.backups.some((b) => b.fileName === name)) return err(404, "NOT_FOUND", "Respaldo no encontrado");
    db.backups.unshift(makeBackup("PRE_RESTORE"));
    log(me!.id, "BACKUP_RESTORED", { fileName: name });
    return json(200, { restored: true });
  }
  const delMatch = path.match(/^\/api\/backups\/([^/]+)$/);
  if (delMatch && method === "DELETE") {
    const e = requireAdmin();
    if (e) return e;
    const name = decodeURIComponent(delMatch[1]);
    db.backups = db.backups.filter((b) => b.fileName !== name);
    log(me!.id, "BACKUP_DELETED", { fileName: name });
    return json(204);
  }

  // --- Juegos
  if (method === "GET" && path === "/api/games") return requireAuth() ?? json(200, db.games);

  // --- Actividad
  if (method === "GET" && path === "/api/activity") {
    const e = requireAdmin();
    if (e) return e;
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    return json(200, { items: db.activity.slice(offset, offset + limit), total: db.activity.length });
  }

  const ctx = {
    me: me && me.active ? { id: me.id, name: me.name, role: me.role } : undefined,
    users: db.users,
    settings: db.settings,
    games: db.games,
    log,
  };

  // --- Fase 6: red, API pública, reportes de jugadores y temporizador de fase
  const live = await handleLive(method, url, body, ctx, { tournaments: handleTournaments, ranking: handleRanking, sessions: db.sessions, users: db.users }, token);
  if (live) return live;

  // --- Fase 7: estadísticas y arquetipos
  const stats = handleStats(method, url, ctx);
  if (stats) return stats;

  // --- Fase 5 (antes que la fase 2: /api/customers/{id}/ranking)
  const ranking = await handleRanking(method, url, body, ctx);
  if (ranking) return ranking;

  // --- Fase 4 (antes que la fase 2: /api/customers/{id}/tournaments)
  const tournaments = await handleTournaments(method, url, body, ctx);
  if (tournaments) return decorateResponse(tournaments);

  // --- Fase 8 (antes que la fase 2: /api/products/by-code, /api/reports/sales)
  const salesRes = await handleSales(method, url, body, ctx);
  if (salesRes) return salesRes;

  // --- Fase 2
  const credits = await handleCredits(method, url, body, rawBody, ctx);
  if (credits) {
    if (path === "/api/dashboard" && credits.ok && ctx.me) {
      const data = await credits.json();
      const ds = dashboardSales();
      return json(200, { ...data, today: { ...data.today, sales: ds.sales }, cash: ds.cash, tournaments: dashboardTournaments(ctx), ranking: dashboardRanking(ctx) });
    }
    return credits;
  }

  return err(404, "NOT_FOUND", `Ruta no encontrada: ${method} ${path}`);
}

export const mockTransport: Transport = async (input, init) => {
  await new Promise((r) => setTimeout(r, 150 + Math.random() * 200));
  const url = new URL(input);
  const headers = new Headers(init.headers);
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  return handle(init.method ?? "GET", url, headers, body, init.body);
};
