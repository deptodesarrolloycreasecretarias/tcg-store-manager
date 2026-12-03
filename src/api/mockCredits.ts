// Mock en memoria de la fase 2 (clientes, créditos, catálogo, reportes).
// Solo lo importa api/mock.ts, que a su vez solo se carga con VITE_MOCK_API=1 en desarrollo.
import type { Customer, CustomerSummary, Game, Operation, OperationType, Product, Role, Settings } from "./types";

export type MockCtx = {
  me: { id: number; name: string; role: Role } | undefined;
  users: { id: number; name: string }[];
  settings: Settings;
  games: Game[];
  log: (userId: number | null, action: string, detail?: Record<string, unknown> | null) => void;
};

type Line = { id: number; description: string; productId: number | null; units: number; unitPriceC: number; amountC: number };
type Op = {
  id: number;
  customerId: number;
  type: OperationType;
  totalC: number;
  note: string | null;
  reversesId: number | null;
  reversedById: number | null;
  userId: number | null;
  createdAt: string;
  clientRequestId: string | null;
  lines: Line[];
};
type Cust = {
  id: number;
  name: string;
  nickname: string | null;
  phone: string | null;
  email: string | null;
  birthday: string | null;
  notes: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  officialIds: { gameId: number; officialId: string }[];
  photo: { blob: Blob | null; mime: string; updatedAt: string } | null;
};
type Prod = {
  id: number;
  name: string;
  category: string | null;
  gameId: number | null;
  priceC: number;
  trackStock: boolean;
  stock: number | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  /** Fase 8 (opcionales en el mock). */
  barcodes?: string[];
  costC?: number | null;
  minStock?: number | null;
};

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

const localDate = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const parseLocal = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const toC = (n: number) => Math.round(n * 100);
const fromC = (c: number) => c / 100;
const hasMax2Decimals = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

// PRNG determinista para que las capturas sean estables.
let seed = 20261124;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const pick = <T,>(arr: T[]) => arr[Math.floor(rnd() * arr.length)];

function json(status: number, body?: unknown): Response {
  if (status === 204 || body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
function err(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return json(status, { error: { code, message, ...extra } });
}

// ---------------------------------------------------------------------------
// Datos de ejemplo
// ---------------------------------------------------------------------------

const customers: Cust[] = [];
const products: Prod[] = [];
const ops: Op[] = [];
let nextCustomerId = 1;
let nextProductId = 1;
let nextOpId = 1;
let nextLineId = 1;

const SEED_CUSTOMERS: [string, string | null, string | null, Record<number, string>?][] = [
  ["José Ángel Ramírez", "Pikachu_Joe", "311 245 1890", { 2: "3125548890" }],
  ["María Fernanda López", "MaFer", "311 109 7734", { 1: "BT-00918231", 2: "4410027781" }],
  ["Luis Enrique Ortega", "Omnimon", "311 387 2210", { 1: "BT-00710045" }],
  ["Diego Armando Sánchez", "Dragonite", "311 456 0012"],
  ["Ana Karen Flores", "KarenTCG", "311 221 9087", { 3: "0412334455" }],
  ["Carlos Iván Medina", "Exodia", "311 502 3311", { 3: "0398871200" }],
  ["Jesús Alberto Navarro", "Agumon_MX", "311 678 4590", { 1: "BT-00655120" }],
  ["Paola Guadalupe Rivas", "Pao", "311 156 7782"],
  ["Ricardo Gómez Peña", "Blue-Eyes", "311 334 1209", { 3: "0287712345" }],
  ["Fernando Castañeda", "Ferchito", "311 909 3345", { 2: "5512098800" }],
  ["Alejandro Ibarra", "Gengar", "311 772 0098", { 2: "3399887766" }],
  ["Daniela Montes", "DaniMon", "311 448 6612", { 1: "BT-01022334" }],
  ["Óscar Bernal", "Gabumon", "311 261 4473", { 1: "BT-00877001" }],
  ["Héctor Ruiz Valdez", "Jinzo", "311 813 5521", { 3: "0455120987" }],
  ["Valeria Hernández", "Vale", "311 640 2290"],
  ["Miguel Ángel Torres", "Mewtwo", "311 117 6604", { 2: "4455667788" }],
  ["Sofía Ramos", null, "311 925 3378"],
  ["Emiliano Zepeda", "Imperialdramon", "311 374 9910", { 1: "BT-00991234" }],
  ["Brenda Lizeth Cruz", "Brendy", "311 588 4401"],
  ["Jorge Luis Partida", "Dark Magician", "311 203 7765", { 3: "0367745512" }],
  ["Iker Salazar", "Charizard", "311 699 1123", { 2: "5566778899" }],
  ["Kevin Arellano", "Kev", "311 431 8890"],
  ["Ximena Robles", "Xime", "311 812 0045", { 2: "6677889900" }],
  ["Rodrigo Aguilar", "Beelzemon", "311 257 6631", { 1: "BT-00888777" }],
  ["Andrés Villalobos", null, "311 145 2277"],
  ["Gael Domínguez", "Lucario", "311 566 8812", { 2: "7788990011" }],
  ["Mauricio Lara", "Kuriboh", "311 920 4436", { 3: "0311122233" }],
  ["Natalia Becerra", "Nati", null],
  ["Santiago Esparza", "WarGreymon", "311 470 5589", { 1: "BT-00777333" }],
  ["Abril Contreras", "Eevee", "311 392 6670", { 2: "8899001122" }],
  ["Uriel Parra", "Slifer", "311 681 2204", { 3: "0299988877" }],
  ["Luis Fernando Robles", "Wichi", "311 744 1180"],
  ["Erick Montaño", "Yugi_Tepic", "311 205 9947", { 3: "0277766655" }],
  ["Camila Estrada", "Cami", "311 318 4425"],
  ["Rafael Huerta", "Don Rafa", "311 599 7012"],
  ["Tomás Villegas", "Tommy", "311 126 5509"],
];

const PHOTO_COLORS = [
  ["#F28C28", "#D23C46"],
  ["#2FA3E6", "#8E44AD"],
  ["#FFCB05", "#F28C28"],
  ["#3DD68C", "#2FA3E6"],
  ["#E84393", "#8E44AD"],
  ["#00B8A9", "#2FA3E6"],
];

const SEED_PRODUCTS: [string, string, number | null, number, number | null][] = [
  // nombre, categoría, juego, precio, stock (null = no controla)
  ["Sobre Digimon BT-20 Over the X", "Sobres", 1, 95, 48],
  ["Sobre Digimon EX-08 Chain of Liberation", "Sobres", 1, 110, 22],
  ["Booster Box Digimon BT-20 (24 sobres)", "Cajas", 1, 2150, 2],
  ["Starter Deck Digimon ST-19 Fable Waltz", "Mazos", 1, 320, 5],
  ["Sobre Pokémon Chispas Fulgurantes", "Sobres", 2, 90, 60],
  ["Sobre Pokémon Evoluciones Prismáticas", "Sobres", 2, 120, 1],
  ["Elite Trainer Box Pokémon Destinos de Paldea", "Cajas", 2, 1350, 3],
  ["Booster Bundle Pokémon Corona Astral", "Cajas", 2, 560, 4],
  ["Sobre Yu-Gi-Oh! Rage of the Abyss", "Sobres", 3, 75, 36],
  ["Sobre Yu-Gi-Oh! Quarter Century Bonanza", "Sobres", 3, 85, 0],
  ["Booster Box Yu-Gi-Oh! Supreme Darkness", "Cajas", 3, 1890, 1],
  ["Fundas Dragon Shield Matte (100)", "Accesorios", null, 280, 14],
  ["Fundas KMC Hyper Mat (80)", "Accesorios", null, 230, 9],
  ["Fundas Perfect Fit (100)", "Accesorios", null, 120, 20],
  ["Deck box Ultimate Guard Boulder 100+", "Accesorios", null, 210, 6],
  ["Playmat edición estrellas", "Accesorios", null, 450, 8],
  ["Carpeta 9 bolsillos Vault X", "Accesorios", null, 520, 3],
  ["Coca-Cola 600 ml", "Bebidas", null, 25, null],
  ["Agua natural 1 L", "Bebidas", null, 18, null],
  ["Red Bull 250 ml", "Bebidas", null, 45, null],
  ["Electrolit 625 ml", "Bebidas", null, 32, null],
  ["Sabritas original", "Snacks", null, 22, null],
  ["Maruchan con chile", "Snacks", null, 28, null],
];

function seedData() {
  const now = Date.now();
  const startDay = 36;
  SEED_CUSTOMERS.forEach(([name, nickname, phone, ids], i) => {
    const created = new Date(now - (startDay + 20 - i * 1.1) * 86400_000).toISOString();
    customers.push({
      id: nextCustomerId++,
      name,
      nickname,
      phone,
      email: i % 4 === 0 ? `${norm(name).split(" ")[0]}.${i}@gmail.com` : null,
      birthday: i % 3 === 0 ? `${1995 + (i % 15)}-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 27) + 1).padStart(2, "0")}` : null,
      notes: i === 2 ? "Juega Digimon todos los viernes. Prefiere fundas negras." : i === 5 ? "Pidió apartar la próxima Booster Box de Yu-Gi-Oh!" : null,
      active: i !== 24,
      createdAt: created,
      updatedAt: created,
      officialIds: Object.entries(ids ?? {}).map(([g, v]) => ({ gameId: Number(g), officialId: v })),
      photo: [0, 1, 2, 4, 6, 9, 11].includes(i) ? { blob: null, mime: "image/png", updatedAt: created } : null,
    });
  });
  const created = new Date(now - 60 * 86400_000).toISOString();
  for (const [name, category, gameId, price, stock] of SEED_PRODUCTS) {
    products.push({
      id: nextProductId++,
      name,
      category,
      gameId,
      priceC: toC(price),
      trackStock: stock !== null,
      stock,
      active: true,
      createdAt: created,
      updatedAt: created,
      barcodes: stock !== null ? [`750100${String(nextProductId - 1).padStart(7, "0")}`] : [],
      costC: stock !== null ? Math.round(toC(price) * 0.6) : null,
      minStock: stock !== null ? 3 : null,
    });
  }
  products.push({ ...products[0], id: nextProductId++, name: "Sobre Digimon BT-17 Secret Crisis", priceC: 9000, stock: 0, active: false });

  // Operaciones de las últimas semanas, en orden cronológico.
  const balances = new Map<number, number>();
  const raw: Omit<Op, "id">[] = [];
  const buyable = products.filter((p) => p.active);
  const regulars = customers.filter((c) => c.active).slice(0, 30);
  for (let d = startDay; d >= 0; d--) {
    const day = new Date();
    day.setDate(day.getDate() - d);
    const dow = day.getDay();
    const busy = dow === 5 || dow === 6 ? 2 : dow === 1 ? 0.4 : 1; // viernes y sábado de torneo
    const count = Math.round((4 + rnd() * 7) * busy);
    const times: number[] = [];
    for (let k = 0; k < count; k++) {
      const t = new Date(day);
      t.setHours(12 + Math.floor(rnd() * 9), Math.floor(rnd() * 60), Math.floor(rnd() * 60), 0);
      if (t.getTime() < now - 5 * 60_000) times.push(t.getTime());
    }
    times.sort((a, b) => a - b);
    for (const t of times) {
      const c = pick(regulars.slice(0, 12 + Math.floor(rnd() * 18)));
      const bal = balances.get(c.id) ?? 0;
      const userId = rnd() < 0.45 ? 1 : rnd() < 0.7 ? 2 : 3;
      const at = new Date(t).toISOString();
      const roll = rnd();
      if (roll < 0.32 || bal < 60) {
        const amount = pick([50, 100, 100, 200, 200, 300, 500, 500, 1000]);
        raw.push(mkOp(c.id, "RECARGA", userId, at, [{ description: "Recarga de créditos", productId: null, units: 1, unitPriceC: toC(amount), amountC: toC(amount) }], rnd() < 0.2 ? pick(["Pagó en efectivo", "Transferencia", "Pagó con tarjeta"]) : null));
        balances.set(c.id, bal + toC(amount));
      } else if (roll < 0.94) {
        const lines: Line[] = [];
        let remaining = bal;
        const n = 1 + Math.floor(rnd() * 3);
        for (let k = 0; k < n; k++) {
          const p = pick(buyable.filter((x) => x.priceC <= remaining && x.priceC < 150000));
          if (!p) break;
          const units = p.priceC <= 12000 && rnd() < 0.35 ? 2 + Math.floor(rnd() * 3) : 1;
          const u = Math.max(1, Math.min(units, Math.floor(remaining / p.priceC)));
          remaining -= u * p.priceC;
          const existing = lines.find((l) => l.productId === p.id);
          if (existing) {
            existing.units += u;
            existing.amountC -= u * p.priceC;
          } else lines.push({ id: 0, description: p.name, productId: p.id, units: u, unitPriceC: p.priceC, amountC: -u * p.priceC });
        }
        if (lines.length === 0) continue;
        raw.push(mkOp(c.id, "COMPRA", userId, at, lines, null));
        balances.set(c.id, remaining);
      } else if (roll < 0.98) {
        const amount = pick([100, 150, 300]);
        raw.push(mkOp(c.id, "PREMIO", 1, at, [{ id: 0, description: pick(["1er lugar torneo semanal Digimon", "Top 4 torneo Pokémon", "2do lugar Yu-Gi-Oh! Locals", "Premio de participación"]), productId: null, units: 1, unitPriceC: toC(amount), amountC: toC(amount) }], null));
        balances.set(c.id, bal + toC(amount));
      } else {
        const amount = 20;
        raw.push(mkOp(c.id, "AJUSTE", 1, at, [{ id: 0, description: "Ajuste manual", productId: null, units: 1, unitPriceC: toC(amount), amountC: toC(amount) }], "Cortesía por error en cobro anterior"));
        balances.set(c.id, bal + toC(amount));
      }
    }
  }
  for (const r of raw) {
    const op: Op = { ...r, id: nextOpId++, lines: r.lines.map((l) => ({ ...l, id: nextLineId++ })) };
    ops.push(op);
  }
  // Un par de reversos de ejemplo.
  for (const target of [ops[ops.length - 30], ops[Math.floor(ops.length / 2)]]) {
    if (!target || target.type === "REVERSO") continue;
    const at = new Date(new Date(target.createdAt).getTime() + 4 * 60_000).toISOString();
    if (new Date(at).getTime() > now) continue;
    const rev: Op = {
      ...mkOp(target.customerId, "REVERSO", 1, at, target.lines.map((l) => ({ ...l, id: nextLineId++, amountC: -l.amountC })), "Cobro duplicado"),
      id: nextOpId++,
      reversesId: target.id,
    };
    target.reversedById = rev.id;
    ops.push(rev);
  }
  ops.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
}

function mkOp(customerId: number, type: OperationType, userId: number, createdAt: string, lines: Omit<Line, "id">[] | Line[], note: string | null): Omit<Op, "id"> {
  const ls = lines.map((l) => ({ id: 0, ...l }));
  return {
    customerId,
    type,
    totalC: ls.reduce((a, l) => a + l.amountC, 0),
    note,
    reversesId: null,
    reversedById: null,
    userId,
    createdAt,
    clientRequestId: null,
    lines: ls,
  };
}

let seeded = false;

// ---------------------------------------------------------------------------
// Vistas (forma de la API)
// ---------------------------------------------------------------------------

function balanceC(customerId: number) {
  let s = 0;
  for (const o of ops) if (o.customerId === customerId) s += o.totalC;
  return s;
}

function balanceAfterMap(): Map<number, number> {
  const running = new Map<number, number>();
  const out = new Map<number, number>();
  for (const o of ops) {
    const b = (running.get(o.customerId) ?? 0) + o.totalC;
    running.set(o.customerId, b);
    out.set(o.id, b);
  }
  return out;
}

function lastActivity(customerId: number): string | null {
  for (let i = ops.length - 1; i >= 0; i--) if (ops[i].customerId === customerId) return ops[i].createdAt;
  return null;
}

function summary(c: Cust): CustomerSummary {
  return {
    id: c.id,
    name: c.name,
    nickname: c.nickname,
    phone: c.phone,
    active: c.active,
    balance: fromC(balanceC(c.id)),
    hasPhoto: !!c.photo,
    photoVersion: c.photo?.updatedAt ?? null,
    lastActivityAt: lastActivity(c.id),
  };
}

function full(c: Cust, ctx: MockCtx): Customer {
  const mine = ops.filter((o) => o.customerId === c.id);
  return {
    ...summary(c),
    email: c.email,
    birthday: c.birthday,
    notes: c.notes,
    officialIds: c.officialIds.map((o) => ({ ...o, gameName: ctx.games.find((g) => g.id === o.gameId)?.name ?? "?" })),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    stats: {
      operations: mine.filter((o) => o.type !== "REVERSO").length,
      totalRecharged: fromC(mine.filter((o) => o.type === "RECARGA").reduce((a, o) => a + o.totalC, 0)),
      totalSpent: fromC(-mine.filter((o) => o.type === "COMPRA" || o.type === "INSCRIPCION").reduce((a, o) => a + o.totalC, 0)),
    },
  };
}

function opView(o: Op, ctx: MockCtx, after: Map<number, number>): Operation {
  const c = customers.find((x) => x.id === o.customerId)!;
  return {
    id: o.id,
    customerId: o.customerId,
    customerName: c.name,
    customerNickname: c.nickname,
    type: o.type,
    total: fromC(o.totalC),
    note: o.note,
    reversesId: o.reversesId,
    reversedById: o.reversedById,
    userId: o.userId,
    userName: ctx.users.find((u) => u.id === o.userId)?.name ?? null,
    createdAt: o.createdAt,
    lines: o.lines.map((l) => ({ id: l.id, description: l.description, productId: l.productId, units: l.units, unitPrice: fromC(l.unitPriceC), amount: fromC(l.amountC) })),
    balanceAfter: fromC(after.get(o.id) ?? 0),
  };
}

/** Fase 8: productos para el mock de ventas (mockSales.ts). */
export function mockProducts(): { list: Product[]; adjustStock: (id: number, delta: number) => number | null } {
  if (!seeded) {
    seeded = true;
    seedData();
  }
  return {
    list: products.map(productView),
    adjustStock: (id, delta) => {
      const p = products.find((x) => x.id === id);
      if (!p || !p.trackStock) return null;
      p.stock = (p.stock ?? 0) + delta;
      return p.stock;
    },
  };
}

function productView(p: Prod): Product {
  const minStock = p.minStock ?? null;
  return {
    barcodes: p.barcodes ?? [],
    cost: p.costC != null ? fromC(p.costC) : null,
    minStock,
    lowStock: p.trackStock && minStock !== null && (p.stock ?? 0) <= minStock,
    id: p.id,
    name: p.name,
    category: p.category,
    gameId: p.gameId,
    price: fromC(p.priceC),
    trackStock: p.trackStock,
    stock: p.trackStock ? p.stock : null,
    active: p.active,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

function customerSearch(c: Cust) {
  return norm([c.name, c.nickname ?? "", (c.phone ?? "").replace(/\D/g, ""), c.email ?? "", ...c.officialIds.map((o) => o.officialId)].join(" "));
}

/** Filtra operaciones por rango de fechas locales inclusivo. */
function inRange(o: Op, from: string | null, to: string | null) {
  const d = localDate(new Date(o.createdAt));
  return (!from || d >= from) && (!to || d <= to);
}

async function generatedPhoto(c: Cust): Promise<Blob> {
  const size = 256;
  const canvas = new OffscreenCanvas(size, size);
  const g = canvas.getContext("2d")!;
  const [a, b] = PHOTO_COLORS[c.id % PHOTO_COLORS.length];
  const grad = g.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, a);
  grad.addColorStop(1, b);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  g.fillStyle = "rgba(255,255,255,0.8)";
  for (let i = 0; i < 26; i++) {
    const x = ((c.id * 97 + i * 53) % size) + 0.5;
    const y = ((c.id * 31 + i * 89) % size) + 0.5;
    g.beginPath();
    g.arc(x, y, (i % 3) * 0.7 + 0.6, 0, Math.PI * 2);
    g.fill();
  }
  // Silueta sencilla
  g.fillStyle = "rgba(11,13,18,0.55)";
  g.beginPath();
  g.arc(size / 2, size * 0.4, size * 0.18, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.ellipse(size / 2, size * 0.95, size * 0.34, size * 0.3, 0, Math.PI, 0);
  g.fill();
  return canvas.convertToBlob({ type: "image/png" });
}

// ---------------------------------------------------------------------------
// Rutas
// ---------------------------------------------------------------------------

export async function handleCredits(method: string, url: URL, body: any, rawBody: unknown, ctx: MockCtx): Promise<Response | null> {
  const path = url.pathname;
  if (!/^\/api\/(customers|operations|products|reports|dashboard)/.test(path)) return null;
  if (!seeded) {
    seeded = true;
    seedData();
  }
  const me = ctx.me;
  if (!me) return err(401, "UNAUTHORIZED", "Tu sesión expiró. Vuelve a iniciar sesión.");
  const isAdmin = me.role === "ADMIN";
  if (me.role === "PANTALLA") return err(403, "FORBIDDEN", "No tienes permiso para esta acción");
  const forbidden = () => err(403, "FORBIDDEN", "No tienes permiso para esta acción");
  const sp = url.searchParams;
  const limit = Math.min(500, Math.max(1, Number(sp.get("limit") ?? 50)));
  const offset = Math.max(0, Number(sp.get("offset") ?? 0));
  const now = new Date().toISOString();

  // --- Clientes
  if (path === "/api/customers" && method === "GET") {
    const q = norm(sp.get("q") ?? "");
    const status = sp.get("status") ?? "active";
    const sort = sp.get("sort") ?? "name";
    let list = customers.filter((c) => (status === "all" ? true : status === "inactive" ? !c.active : c.active));
    if (q) list = list.filter((c) => customerSearch(c).includes(q.replace(/^(\d[\d\s-]*)$/, (m) => m.replace(/\D/g, ""))));
    let items = list.map(summary);
    if (sort === "balance") items.sort((a, b) => b.balance - a.balance);
    else if (sort === "recent") items.sort((a, b) => (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? ""));
    else items.sort((a, b) => (a.nickname ?? a.name).localeCompare(b.nickname ?? b.name, "es"));
    const total = items.length;
    items = items.slice(offset, offset + limit);
    return json(200, { items, total });
  }
  if (path === "/api/customers" && method === "POST") {
    const v = validateCustomer(body, null);
    if (v) return v;
    const c: Cust = {
      id: nextCustomerId++,
      name: String(body.name).trim(),
      nickname: body.nickname?.trim() || null,
      phone: body.phone?.trim() || null,
      email: body.email?.trim() || null,
      birthday: body.birthday || null,
      notes: body.notes?.trim() || null,
      active: true,
      createdAt: now,
      updatedAt: now,
      officialIds: (body.officialIds ?? []).map((o: any) => ({ gameId: o.gameId, officialId: String(o.officialId).trim() })),
      photo: null,
    };
    customers.push(c);
    ctx.log(me.id, "CUSTOMER_CREATED", { customerId: c.id, name: c.name });
    return json(201, full(c, ctx));
  }
  const cm = path.match(/^\/api\/customers\/(\d+)(\/photo|\/operations)?$/);
  if (cm) {
    const c = customers.find((x) => x.id === Number(cm[1]));
    if (!c) return err(404, "NOT_FOUND", "Cliente no encontrado");
    const sub = cm[2];
    if (!sub && method === "GET") return json(200, full(c, ctx));
    if (!sub && method === "PATCH") {
      if (body.active !== undefined && !isAdmin) return forbidden();
      const v = validateCustomer({ ...c, ...body }, c.id);
      if (v) return v;
      for (const k of ["name", "nickname", "phone", "email", "birthday", "notes"] as const) {
        if (k in body) (c as any)[k] = typeof body[k] === "string" ? body[k].trim() || null : body[k];
      }
      if (body.officialIds) c.officialIds = body.officialIds.map((o: any) => ({ gameId: o.gameId, officialId: String(o.officialId).trim() }));
      if (body.active !== undefined && body.active !== c.active) {
        c.active = body.active;
        ctx.log(me.id, c.active ? "CUSTOMER_REACTIVATED" : "CUSTOMER_DEACTIVATED", { customerId: c.id });
      } else ctx.log(me.id, "CUSTOMER_UPDATED", { customerId: c.id });
      c.updatedAt = now;
      return json(200, full(c, ctx));
    }
    if (sub === "/photo" && method === "PUT") {
      const blob = rawBody instanceof Blob ? rawBody : null;
      if (!blob || !/^image\/(jpeg|png|webp)$/.test(blob.type)) return err(422, "VALIDATION", "La foto debe ser JPEG, PNG o WebP");
      if (blob.size > 1024 * 1024) return err(422, "VALIDATION", "La foto no puede pesar más de 1 MB");
      c.photo = { blob, mime: blob.type, updatedAt: now };
      c.updatedAt = now;
      return json(200, full(c, ctx));
    }
    if (sub === "/photo" && method === "GET") {
      if (!c.photo) return err(404, "NOT_FOUND", "El cliente no tiene foto");
      if (!c.photo.blob) c.photo.blob = await generatedPhoto(c);
      return new Response(c.photo.blob, { status: 200, headers: { "Content-Type": c.photo.mime, "Cache-Control": "private, max-age=31536000" } });
    }
    if (sub === "/photo" && method === "DELETE") {
      c.photo = null;
      return json(204);
    }
    if (sub === "/operations" && method === "GET") {
      const after = balanceAfterMap();
      const type = sp.get("type");
      const list = ops
        .filter((o) => o.customerId === c.id && (!type || o.type === type) && inRange(o, sp.get("from"), sp.get("to")))
        .reverse();
      return json(200, { items: list.slice(offset, offset + limit).map((o) => opView(o, ctx, after)), total: list.length, balance: fromC(balanceC(c.id)) });
    }
  }

  // --- Operaciones
  if (path === "/api/operations" && method === "POST") return createOperation(body, ctx, isAdmin);
  if (path === "/api/operations" && method === "GET") {
    const after = balanceAfterMap();
    const today = localDate(new Date());
    // El STAFF solo ve las de hoy, pida lo que pida.
    const from = isAdmin ? sp.get("from") : today;
    const to = isAdmin ? sp.get("to") : today;
    const type = sp.get("type");
    const customerId = Number(sp.get("customerId")) || null;
    const userId = Number(sp.get("userId")) || null;
    const list = ops
      .filter((o) => inRange(o, from, to) && (!type || o.type === type) && (!customerId || o.customerId === customerId) && (!userId || o.userId === userId))
      .reverse();
    return json(200, { items: list.slice(offset, offset + limit).map((o) => opView(o, ctx, after)), total: list.length });
  }
  const om = path.match(/^\/api\/operations\/(\d+)(\/reverse)?$/);
  if (om) {
    const o = ops.find((x) => x.id === Number(om[1]));
    if (!o) return err(404, "NOT_FOUND", "Operación no encontrada");
    if (!om[2] && method === "GET") return json(200, opView(o, ctx, balanceAfterMap()));
    if (om[2] && method === "POST") {
      if (!isAdmin) return forbidden();
      const reason = String(body?.reason ?? "").trim();
      if (reason.length < 3 || reason.length > 200) return err(422, "VALIDATION", "El motivo debe tener de 3 a 200 caracteres");
      if (o.type === "REVERSO") return err(409, "CONFLICT", "No se puede revertir un reverso");
      if (o.reversedById) return err(409, "CONFLICT", "La operación ya fue revertida");
      const rev: Op = {
        ...mkOp(o.customerId, "REVERSO", me.id, now, o.lines.map((l) => ({ ...l, id: nextLineId++, amountC: -l.amountC })), reason),
        id: nextOpId++,
        reversesId: o.id,
      };
      o.reversedById = rev.id;
      ops.push(rev);
      // El reverso devuelve el stock.
      if (o.type === "COMPRA")
        for (const l of o.lines) {
          const p = products.find((x) => x.id === l.productId);
          if (p?.trackStock) p.stock = (p.stock ?? 0) + l.units;
        }
      ctx.log(me.id, "OPERATION_REVERSED", { operationId: o.id, reverseId: rev.id });
      return json(201, opView(rev, ctx, balanceAfterMap()));
    }
  }

  // --- Productos
  if (path === "/api/products/categories" && method === "GET")
    return json(200, [...new Set(products.filter((p) => p.active && p.category).map((p) => p.category!))].sort((a, b) => a.localeCompare(b, "es")));
  if (path === "/api/products" && method === "GET") {
    const q = norm(sp.get("q") ?? "");
    const status = sp.get("status") ?? "active";
    const category = sp.get("category");
    const gameId = Number(sp.get("gameId")) || null;
    const list = products
      .filter(
        (p) =>
          (status === "all" ? true : status === "inactive" ? !p.active : p.active) &&
          (!category || p.category === category) &&
          (!gameId || p.gameId === gameId) &&
          (!q || norm(`${p.name} ${p.category ?? ""}`).includes(q) || (p.barcodes ?? []).includes((sp.get("q") ?? "").trim())) &&
          (sp.get("lowStock") !== "true" || productView(p).lowStock),
      )
      .sort((a, b) => (a.category ?? "").localeCompare(b.category ?? "", "es") || a.name.localeCompare(b.name, "es"));
    return json(200, list.map(productView));
  }
  if (path === "/api/products" && method === "POST") {
    if (!isAdmin) return forbidden();
    const name = String(body?.name ?? "").trim();
    if (!name || name.length > 80) return err(422, "VALIDATION", "El nombre debe tener de 1 a 80 caracteres");
    if (!hasMax2Decimals(body.price) || body.price <= 0) return err(422, "VALIDATION", "El precio debe ser mayor a 0 con 2 decimales como máximo");
    const p: Prod = {
      id: nextProductId++,
      name,
      category: body.category?.trim() || null,
      gameId: body.gameId ?? null,
      priceC: toC(body.price),
      trackStock: !!body.trackStock,
      stock: body.trackStock ? Number(body.stock ?? 0) : null,
      active: true,
      createdAt: now,
      updatedAt: now,
      barcodes: Array.isArray(body.barcodes) ? body.barcodes.map((c: string) => String(c).trim()).filter(Boolean) : [],
      costC: typeof body.cost === "number" ? toC(body.cost) : null,
      minStock: typeof body.minStock === "number" ? body.minStock : null,
    };
    products.push(p);
    ctx.log(me.id, "PRODUCT_CREATED", { productId: p.id, name });
    return json(201, productView(p));
  }
  const pm = path.match(/^\/api\/products\/(\d+)$/);
  if (pm && method === "PATCH") {
    if (!isAdmin) return forbidden();
    const p = products.find((x) => x.id === Number(pm[1]));
    if (!p) return err(404, "NOT_FOUND", "Producto no encontrado");
    if (body.price !== undefined && (!hasMax2Decimals(body.price) || body.price <= 0)) return err(422, "VALIDATION", "Precio no válido");
    if (body.name !== undefined) p.name = String(body.name).trim();
    if (body.category !== undefined) p.category = body.category;
    if (body.gameId !== undefined) p.gameId = body.gameId;
    if (body.price !== undefined) p.priceC = toC(body.price);
    if (body.trackStock !== undefined) {
      p.trackStock = body.trackStock;
      if (p.trackStock && p.stock === null) p.stock = 0;
    }
    if (body.stock !== undefined) p.stock = body.stock;
    if (body.active !== undefined) p.active = body.active;
    if (Array.isArray(body.barcodes)) p.barcodes = body.barcodes.map((c: string) => String(c).trim()).filter(Boolean);
    if (body.cost !== undefined) p.costC = body.cost === null ? null : toC(body.cost);
    if (body.minStock !== undefined) p.minStock = body.minStock;
    if (body.stockDelta !== undefined) {
      if (!Number.isInteger(body.stockDelta)) return err(422, "VALIDATION", "stockDelta debe ser entero");
      p.stock = (p.stock ?? 0) + body.stockDelta;
    }
    p.updatedAt = now;
    ctx.log(me.id, "PRODUCT_UPDATED", { productId: p.id });
    return json(200, productView(p));
  }

  // --- Reportes (ADMIN)
  if (path.startsWith("/api/reports/")) {
    if (!isAdmin) return forbidden();
    const from = sp.get("from") ?? localDate(new Date());
    const to = sp.get("to") ?? localDate(new Date());
    const inR = ops.filter((o) => inRange(o, from, to));
    if (path === "/api/reports/credits") {
      let issued = 0;
      let consumed = 0;
      let reversed = 0;
      const byType = new Map<OperationType, { count: number; total: number }>();
      const byDay = new Map<string, { issued: number; consumed: number }>();
      for (let d = parseLocal(from); localDate(d) <= to; d.setDate(d.getDate() + 1)) byDay.set(localDate(d), { issued: 0, consumed: 0 });
      for (const o of inR) {
        const t = byType.get(o.type) ?? { count: 0, total: 0 };
        t.count++;
        t.total += o.totalC;
        byType.set(o.type, t);
        const day = byDay.get(localDate(new Date(o.createdAt)));
        if (o.type === "REVERSO") {
          reversed += o.totalC;
          continue;
        }
        for (const l of o.lines) {
          if (l.amountC > 0) {
            issued += l.amountC;
            if (day) day.issued += l.amountC;
          } else {
            consumed += -l.amountC;
            if (day) day.consumed += -l.amountC;
          }
        }
      }
      return json(200, {
        from,
        to,
        issued: fromC(issued),
        consumed: fromC(consumed),
        reversed: fromC(reversed),
        net: fromC(issued - consumed + reversed),
        outstanding: fromC(ops.reduce((a, o) => a + o.totalC, 0)),
        operations: inR.filter((o) => o.type !== "REVERSO").length,
        activeCustomers: new Set(inR.map((o) => o.customerId)).size,
        byType: [...byType.entries()].map(([type, v]) => ({ type, count: v.count, total: fromC(v.total) })),
        byDay: [...byDay.entries()].map(([date, v]) => ({ date, issued: fromC(v.issued), consumed: fromC(v.consumed) })),
      });
    }
    if (path === "/api/reports/top-products") {
      const agg = new Map<number, { units: number; totalC: number }>();
      for (const o of inR)
        if (o.type === "COMPRA" && !o.reversedById)
          for (const l of o.lines)
            if (l.productId) {
              const a = agg.get(l.productId) ?? { units: 0, totalC: 0 };
              a.units += l.units;
              a.totalC += -l.amountC;
              agg.set(l.productId, a);
            }
      const list = [...agg.entries()]
        .map(([productId, a]) => {
          const p = products.find((x) => x.id === productId)!;
          return { productId, name: p.name, category: p.category, units: a.units, total: fromC(a.totalC) };
        })
        .sort((a, b) => b.units - a.units)
        .slice(0, limit === 50 ? 10 : limit);
      return json(200, list);
    }
    if (path === "/api/reports/top-balances") {
      return json(
        200,
        customers
          .filter((c) => c.active)
          .map(summary)
          .filter((c) => c.balance > 0)
          .sort((a, b) => b.balance - a.balance)
          .slice(0, limit === 50 ? 10 : limit),
      );
    }
    if (path === "/api/reports/operations.csv") {
      const esc = (v: unknown) => {
        const s = v === null || v === undefined ? "" : String(v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const rows = [["fecha_local", "operacion_id", "tipo", "cliente", "apodo", "descripcion", "unidades", "precio_unitario", "cantidad", "nota", "usuario", "revertida"]];
      for (const o of inR) {
        const c = customers.find((x) => x.id === o.customerId)!;
        const d = new Date(o.createdAt);
        for (const l of o.lines)
          rows.push([
            `${localDate(d)} ${d.toTimeString().slice(0, 8)}`,
            String(o.id),
            o.type,
            c.name,
            c.nickname ?? "",
            l.description,
            String(l.units),
            String(fromC(l.unitPriceC)),
            String(fromC(l.amountC)),
            o.note ?? "",
            ctx.users.find((u) => u.id === o.userId)?.name ?? "",
            o.reversedById ? "si" : "no",
          ]);
      }
      const csv = "﻿" + rows.map((r) => r.map(esc).join(",")).join("\r\n");
      const fname = `movimientos_${from.replace(/-/g, "")}_${to.replace(/-/g, "")}.csv`;
      return new Response(csv, {
        status: 200,
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${fname}"` },
      });
    }
  }

  // --- Inicio
  if (path === "/api/dashboard" && method === "GET") {
    const today = localDate(new Date());
    const todays = ops.filter((o) => inRange(o, today, today) && !o.reversedById && o.type !== "REVERSO");
    const after = balanceAfterMap();
    const sums = customers.filter((c) => c.active).map((c) => balanceC(c.id));
    return json(200, {
      today: {
        recharged: fromC(todays.filter((o) => o.type === "RECARGA").reduce((a, o) => a + o.totalC, 0)),
        spent: fromC(-todays.filter((o) => o.type === "COMPRA" || o.type === "INSCRIPCION").reduce((a, o) => a + o.totalC, 0)),
        operations: todays.length,
        newCustomers: customers.filter((c) => localDate(new Date(c.createdAt)) === today).length,
      },
      customers: { active: sums.length, withBalance: sums.filter((b) => b > 0).length },
      recentOperations: ops.slice(-8).reverse().map((o) => opView(o, ctx, after)),
    });
  }

  return null;
}

function validateCustomer(body: any, selfId: number | null): Response | null {
  const name = String(body?.name ?? "").trim();
  if (!name || name.length > 80) return err(422, "VALIDATION", "El nombre debe tener de 1 a 80 caracteres");
  const nick = typeof body.nickname === "string" ? body.nickname.trim() : null;
  if (nick && nick.length > 40) return err(422, "VALIDATION", "El apodo debe tener máximo 40 caracteres");
  if (nick && customers.some((c) => c.id !== selfId && c.nickname && c.nickname.toLowerCase() === nick.toLowerCase()))
    return err(409, "CONFLICT", "El apodo ya está en uso por otro cliente");
  if (body.birthday && !/^\d{4}-\d{2}-\d{2}$/.test(body.birthday)) return err(422, "VALIDATION", "La fecha de cumpleaños no es válida");
  const ids = body.officialIds ?? [];
  if (new Set(ids.map((o: any) => o.gameId)).size !== ids.length) return err(422, "VALIDATION", "Solo se permite un ID oficial por juego");
  return null;
}

function createOperation(body: any, ctx: MockCtx, isAdmin: boolean): Response {
  const me = ctx.me!;
  const reqId = typeof body?.clientRequestId === "string" ? body.clientRequestId : null;
  if (!reqId) return err(422, "VALIDATION", "Falta clientRequestId");
  // Idempotencia: la misma petición devuelve la misma operación (200) sin duplicar.
  const dup = ops.find((o) => o.clientRequestId === reqId);
  if (dup) return json(200, { ...opView(dup, ctx, balanceAfterMap()), warnings: [] });

  const type = body.type as OperationType;
  if (!["RECARGA", "COMPRA", "AJUSTE", "PREMIO"].includes(type)) return err(422, "VALIDATION", "Tipo de operación no válido");
  if ((type === "AJUSTE" || type === "PREMIO") && !isAdmin) return err(403, "FORBIDDEN", "Solo un administrador puede registrar ajustes y premios");
  const c = customers.find((x) => x.id === body.customerId);
  if (!c) return err(404, "NOT_FOUND", "Cliente no encontrado");
  if (!c.active) return err(422, "VALIDATION", "El cliente está desactivado");
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (note.length > 200) return err(422, "VALIDATION", "La nota admite hasta 200 caracteres");
  if (type === "AJUSTE" && note.length < 3) return err(422, "VALIDATION", "El ajuste necesita una nota de al menos 3 caracteres");
  const lines = Array.isArray(body.lines) ? body.lines : [];
  if (lines.length < 1 || lines.length > 50) return err(422, "VALIDATION", "La operación debe tener de 1 a 50 líneas");

  const built: Line[] = [];
  const warnings: string[] = [];
  for (const l of lines) {
    const units = l.units ?? 1;
    if (!Number.isInteger(units) || units < 1) return err(422, "VALIDATION", "Las unidades deben ser un entero mayor o igual a 1");
    let description = typeof l.description === "string" ? l.description.trim() : "";
    let priceC: number;
    let productId: number | null = null;
    if (l.productId !== undefined) {
      if (type === "RECARGA") return err(422, "VALIDATION", "Una recarga no puede incluir productos");
      const p = products.find((x) => x.id === l.productId);
      if (!p || !p.active) return err(422, "VALIDATION", "Producto inactivo o inexistente");
      productId = p.id;
      description = description || p.name;
      priceC = l.unitPrice !== undefined ? toC(l.unitPrice) : p.priceC;
    } else {
      if (!hasMax2Decimals(l.unitPrice) || l.unitPrice === 0) return err(422, "VALIDATION", "Cantidad no válida: usa como máximo 2 decimales");
      if (l.unitPrice < 0 && type !== "AJUSTE") return err(422, "VALIDATION", "La cantidad debe ser mayor a 0");
      if (!description || description.length > 120) return err(422, "VALIDATION", "Cada línea necesita una descripción de 1 a 120 caracteres");
      priceC = toC(l.unitPrice);
    }
    const sign = type === "COMPRA" ? -1 : type === "AJUSTE" ? Math.sign(priceC) : 1;
    const abs = Math.abs(priceC);
    built.push({ id: 0, description, productId, units, unitPriceC: abs, amountC: sign * units * abs });
  }
  const totalC = built.reduce((a, l) => a + l.amountC, 0);
  const bal = balanceC(c.id);
  if (!ctx.settings.allowNegativeBalance && totalC < 0 && bal + totalC < 0)
    return err(422, "INSUFFICIENT_CREDITS", "Saldo insuficiente", { balance: fromC(bal), required: fromC(-totalC) });

  if (type === "COMPRA")
    for (const l of built) {
      const p = products.find((x) => x.id === l.productId);
      if (p?.trackStock) {
        p.stock = (p.stock ?? 0) - l.units;
        if (p.stock < 0) warnings.push(`Quedan ${p.stock} de ${p.name}`);
      }
    }
  const op: Op = {
    ...mkOp(c.id, type, me.id, new Date().toISOString(), built.map((l) => ({ ...l, id: nextLineId++ })), note || null),
    id: nextOpId++,
    clientRequestId: reqId,
  };
  ops.push(op);
  ctx.log(me.id, "OPERATION_CREATED", { id: op.id, type, customer: c.nickname ?? c.name, total: fromC(totalC) });
  return json(201, { ...opView(op, ctx, balanceAfterMap()), warnings });
}

// ---------------------------------------------------------------------------
// Libro de créditos para el mock de torneos (fase 4): inscripciones y premios.
// ---------------------------------------------------------------------------

export const mockLedger = {
  ensureSeeded() {
    if (!seeded) {
      seeded = true;
      seedData();
    }
  },
  customer(id: number) {
    const c = customers.find((x) => x.id === id);
    return c ? summary(c) : null;
  },
  activeCustomerIds() {
    return customers.filter((c) => c.active).map((c) => c.id);
  },
  balance(id: number) {
    return fromC(balanceC(id));
  },
  /** Crea una operación INSCRIPCION (resta) o PREMIO (suma). Devuelve el id o un error de saldo. */
  post(customerId: number, type: "INSCRIPCION" | "PREMIO", amount: number, description: string, userId: number | null, allowNegative: boolean, at = new Date().toISOString()):
    | { id: number }
    | { insufficient: { balance: number; required: number } } {
    const sign = type === "INSCRIPCION" ? -1 : 1;
    const amountC = toC(amount);
    const bal = balanceC(customerId);
    if (sign < 0 && !allowNegative && bal - amountC < 0) return { insufficient: { balance: fromC(bal), required: amount } };
    const op: Op = {
      ...mkOp(customerId, type, userId ?? 1, at, [{ id: nextLineId++, description, productId: null, units: 1, unitPriceC: amountC, amountC: sign * amountC }], null),
      id: nextOpId++,
    };
    ops.push(op);
    if (at < (ops[ops.length - 2]?.createdAt ?? "")) ops.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
    return { id: op.id };
  },
  /** REVERSO de una operación (si no estaba ya revertida). */
  reverse(opId: number, userId: number | null, reason: string): number | null {
    const o = ops.find((x) => x.id === opId);
    if (!o || o.reversedById || o.type === "REVERSO") return null;
    const rev: Op = {
      ...mkOp(o.customerId, "REVERSO", userId ?? 1, new Date().toISOString(), o.lines.map((l) => ({ ...l, id: nextLineId++, amountC: -l.amountC })), reason),
      id: nextOpId++,
      reversesId: o.id,
    };
    o.reversedById = rev.id;
    ops.push(rev);
    return rev.id;
  },
  isReversed(opId: number) {
    return !!ops.find((x) => x.id === opId)?.reversedById;
  },
};
