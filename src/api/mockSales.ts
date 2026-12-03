// Mock mínimo de la fase 8 (ventas, caja e inventario) para el modo demo (VITE_MOCK_API=1).
// Solo lo importa api/mock.ts. No descuenta créditos de clientes: es solo para navegar la interfaz.
import type { CashMovement, CashShift, InventoryMovement, Sale } from "./sales";
import type { MockCtx } from "./mockCredits";
import { mockProducts } from "./mockCredits";

function json(status: number, body?: unknown): Response {
  if (status === 204 || body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => json(status, { error: { code, message, ...extra } });

const toC = (n: number) => Math.round(n * 100);
const fromC = (c: number) => c / 100;
const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const sales: Sale[] = [];
const shifts: (Omit<CashShift, "totals" | "expected" | "difference" | "salesCount" | "creditSales"> & { closedExpected: number | null })[] = [];
const cashMoves: CashMovement[] = [];
const invMoves: InventoryMovement[] = [];
const requestIds = new Map<string, number>();
let nextSale = 1;
let nextMove = 1;
let nextInv = 1;

const openShift = () => shifts.find((s) => s.closedAt === null) ?? null;

function addCash(type: string, amount: number, description: string, me: MockCtx["me"], saleId: number | null = null) {
  cashMoves.push({ id: nextMove++, shiftId: openShift()?.id ?? null, type, amount, description, saleId, registrationId: null, operationId: null, userName: me?.name ?? null, createdAt: new Date().toISOString() });
}

function shiftView(s: (typeof shifts)[number], withMoves = false): CashShift {
  const moves = cashMoves.filter((m) => m.shiftId === s.id);
  const sum = (t: string) => fromC(moves.filter((m) => m.type === t).reduce((a, m) => a + toC(m.amount), 0));
  const totals = {
    sales: sum("VENTA"),
    cancellations: sum("CANCELACION_VENTA"),
    registrations: sum("INSCRIPCION"),
    registrationRefunds: sum("DEVOLUCION_INSCRIPCION"),
    recharges: sum("RECARGA"),
    income: sum("INGRESO"),
    withdrawals: sum("RETIRO"),
    expenses: sum("GASTO"),
  };
  const expected = s.closedExpected ?? fromC(toC(s.openingFloat) + moves.reduce((a, m) => a + toC(m.amount), 0));
  const shiftSales = sales.filter((v) => v.shiftId === s.id && v.status === "COMPLETED");
  const { closedExpected: _c, ...rest } = s;
  return {
    ...rest,
    totals,
    expected,
    difference: s.counted !== null ? fromC(toC(s.counted) - toC(expected)) : null,
    salesCount: shiftSales.length,
    creditSales: fromC(shiftSales.reduce((a, v) => a + toC(v.paidCredits), 0)),
    ...(withMoves ? { movements: moves } : {}),
  };
}

function inRange(iso: string, from: string | null, to: string | null) {
  const d = localDate(new Date(iso));
  return (!from || d >= from) && (!to || d <= to);
}

export function dashboardSales() {
  const today = localDate(new Date());
  const todays = sales.filter((s) => s.status === "COMPLETED" && localDate(new Date(s.createdAt)) === today);
  const open = openShift();
  return {
    sales: {
      count: todays.length,
      total: fromC(todays.reduce((a, s) => a + toC(s.total), 0)),
      cash: fromC(todays.reduce((a, s) => a + toC(s.paidCash), 0)),
      credits: fromC(todays.reduce((a, s) => a + toC(s.paidCredits), 0)),
    },
    cash: { open: !!open, expected: open ? shiftView(open).expected : null },
  };
}

export async function handleSales(method: string, url: URL, body: any, ctx: MockCtx): Promise<Response | null> {
  const path = url.pathname;
  if (!/^\/api\/(sales|cash|inventory|products\/by-code|reports\/sales)/.test(path)) return null;
  const me = ctx.me;
  if (!me) return err(401, "UNAUTHORIZED", "Tu sesión expiró. Vuelve a iniciar sesión.");
  if (me.role === "PANTALLA") return err(403, "FORBIDDEN", "No tienes permiso para esta acción");
  const isAdmin = me.role === "ADMIN";
  const sp = url.searchParams;
  const limit = Number(sp.get("limit") ?? 50);
  const offset = Number(sp.get("offset") ?? 0);
  const page = <T,>(items: T[]) => json(200, { items: items.slice(offset, offset + limit), total: items.length });
  const now = new Date().toISOString();

  // --- Productos por código
  const bc = path.match(/^\/api\/products\/by-code\/(.+)$/);
  if (bc && method === "GET") {
    const code = decodeURIComponent(bc[1]).trim();
    const p = mockProducts().list.find((x) => x.active && x.barcodes.includes(code));
    return p ? json(200, p) : err(404, "NOT_FOUND", "Producto no encontrado");
  }

  // --- Ventas
  if (path === "/api/sales" && method === "POST") {
    const prev = requestIds.get(body.clientRequestId);
    if (prev) return json(200, sales.find((s) => s.id === prev));
    const products = mockProducts();
    const lines = (body.lines ?? []).map((l: any, i: number) => {
      if (l.productId) {
        const p = products.list.find((x) => x.id === l.productId);
        const price = l.unitPrice ?? p?.price ?? 0;
        return { id: i + 1, productId: l.productId, description: p?.name ?? `Producto #${l.productId}`, category: p?.category ?? null, units: l.units, unitPrice: price, total: fromC(l.units * toC(price)), unitCost: isAdmin ? (p?.cost ?? null) : null };
      }
      const units = l.units ?? 1;
      return { id: i + 1, productId: null, description: l.description, category: l.category ?? "Cartas sueltas", units, unitPrice: l.unitPrice, total: fromC(units * toC(l.unitPrice)), unitCost: null };
    });
    if (!body.allowNegativeStock)
      for (const l of lines) {
        const p = products.list.find((x) => x.id === l.productId);
        if (p?.trackStock && (p.stock ?? 0) < l.units) return err(422, "INSUFFICIENT_STOCK", `Solo hay ${p.stock ?? 0} de ${p.name}`, { productId: p.id, available: p.stock ?? 0 });
      }
    const subtotalC = lines.reduce((a: number, l: { total: number }) => a + toC(l.total), 0);
    const totalC = subtotalC - toC(body.discount ?? 0);
    const cashC = toC(body.payment?.cash ?? 0);
    const creditsC = toC(body.payment?.credits ?? 0);
    if (cashC + creditsC !== totalC) return err(422, "VALIDATION", "La suma de los pagos debe ser igual al total");
    if (creditsC > 0 && !body.customerId) return err(422, "VALIDATION", "La venta a público general solo se puede pagar en efectivo");
    const id = nextSale++;
    const receivedC = body.payment?.cashReceived != null ? toC(body.payment.cashReceived) : null;
    const sale: Sale = {
      id,
      folio: `V-${String(id).padStart(6, "0")}`,
      customerId: body.customerId ?? null,
      customerName: body.customerId ? `Cliente #${body.customerId}` : null,
      lines,
      subtotal: fromC(subtotalC),
      discount: body.discount ?? 0,
      total: fromC(totalC),
      paidCash: fromC(cashC),
      paidCredits: fromC(creditsC),
      cashReceived: receivedC !== null ? fromC(receivedC) : null,
      change: receivedC !== null ? fromC(receivedC - cashC) : 0,
      creditOperationId: null,
      balanceAfter: null,
      status: "COMPLETED",
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      shiftId: openShift()?.id ?? null,
      userName: me.name,
      device: "Demo",
      note: body.note ?? null,
      createdAt: now,
    };
    sales.unshift(sale);
    requestIds.set(body.clientRequestId, id);
    if (cashC > 0) addCash("VENTA", fromC(cashC), `Venta ${sale.folio}`, me, id);
    for (const l of lines) if (l.productId) products.adjustStock(l.productId, -l.units);
    ctx.log(me.id, "SALE_CREATED", { folio: sale.folio });
    return json(201, sale);
  }
  if (path === "/api/sales" && method === "GET") {
    const q = (sp.get("q") ?? "").toLowerCase();
    const today = localDate(new Date());
    const from = isAdmin ? sp.get("from") : today;
    const to = isAdmin ? sp.get("to") : today;
    const customerId = Number(sp.get("customerId")) || null;
    const status = sp.get("status");
    return page(
      sales.filter(
        (s) =>
          inRange(s.createdAt, from, to) &&
          (!customerId || s.customerId === customerId) &&
          (!status || s.status === status) &&
          (!q || `${s.folio} ${s.customerName ?? ""} ${s.lines.map((l) => l.description).join(" ")}`.toLowerCase().includes(q)),
      ),
    );
  }
  const sm = path.match(/^\/api\/sales\/(\d+)(\/cancel)?$/);
  if (sm) {
    const s = sales.find((x) => x.id === Number(sm[1]));
    if (!s) return err(404, "NOT_FOUND", "Venta no encontrada");
    if (!sm[2] && method === "GET") return json(200, s);
    if (sm[2] && method === "POST") {
      if (!isAdmin) return err(403, "FORBIDDEN", "No tienes permiso para esta acción");
      if (s.status === "CANCELLED") return err(409, "CONFLICT", "La venta ya está cancelada");
      Object.assign(s, { status: "CANCELLED", cancelledAt: now, cancelledBy: me.name, cancelReason: body.reason });
      if (s.paidCash > 0) addCash("CANCELACION_VENTA", -s.paidCash, `Cancelación ${s.folio}`, me, s.id);
      const products = mockProducts();
      for (const l of s.lines) if (l.productId) products.adjustStock(l.productId, l.units);
      return json(200, s);
    }
  }

  // --- Caja
  if (path === "/api/cash/current" && method === "GET") {
    const open = openShift();
    const today = localDate(new Date());
    const unassigned = fromC(cashMoves.filter((m) => m.shiftId === null && localDate(new Date(m.createdAt)) === today).reduce((a, m) => a + toC(m.amount), 0));
    return json(200, { shift: open ? shiftView(open) : null, unassigned });
  }
  if (path === "/api/cash/open" && method === "POST") {
    if (openShift()) return err(409, "CONFLICT", "Ya hay una caja abierta");
    const s = { id: shifts.length + 1, openedAt: now, openedBy: me.name, openingFloat: Number(body.openingFloat) || 0, closedAt: null, closedBy: null, counted: null, note: null, closedExpected: null };
    shifts.push(s);
    return json(201, shiftView(s));
  }
  if (path === "/api/cash/movements" && method === "POST") {
    if (!openShift()) return err(409, "CONFLICT", "No hay una caja abierta");
    const sign = body.type === "INGRESO" ? 1 : -1;
    addCash(body.type, sign * Number(body.amount), String(body.description), me);
    return json(201, cashMoves[cashMoves.length - 1]);
  }
  if (path === "/api/cash/close" && method === "POST") {
    const s = openShift();
    if (!s) return err(409, "CONFLICT", "No hay una caja abierta");
    s.closedExpected = shiftView(s).expected;
    Object.assign(s, { closedAt: now, closedBy: me.name, counted: Number(body.counted), note: body.note ?? null });
    return json(200, shiftView(s, true));
  }
  if (path === "/api/cash/shifts" && method === "GET") {
    const today = localDate(new Date());
    const from = isAdmin ? sp.get("from") : today;
    const to = isAdmin ? sp.get("to") : today;
    return page([...shifts].reverse().filter((s) => inRange(s.openedAt, from, to)).map((s) => shiftView(s)));
  }
  const cm = path.match(/^\/api\/cash\/shifts\/(\d+)$/);
  if (cm && method === "GET") {
    const s = shifts.find((x) => x.id === Number(cm[1]));
    return s ? json(200, shiftView(s, true)) : err(404, "NOT_FOUND", "Turno no encontrado");
  }

  // --- Inventario
  if (path === "/api/inventory/entries" && method === "POST") {
    const products = mockProducts();
    const movements: InventoryMovement[] = [];
    for (const l of body.lines ?? []) {
      const p = products.list.find((x) => x.id === l.productId);
      const after = products.adjustStock(l.productId, l.units);
      if (after === null) return err(422, "VALIDATION", "El producto no controla existencias");
      const mv: InventoryMovement = { id: nextInv++, productId: l.productId, productName: p?.name ?? "", type: "ENTRADA", units: l.units, stockAfter: after, unitCost: l.unitCost ?? null, reason: body.note ?? null, saleId: null, userName: me.name, createdAt: now };
      invMoves.unshift(mv);
      movements.push(mv);
    }
    return json(201, { movements });
  }
  if (path === "/api/inventory/adjustments" && method === "POST") {
    if (!isAdmin) return err(403, "FORBIDDEN", "No tienes permiso para esta acción");
    const products = mockProducts();
    const p = products.list.find((x) => x.id === body.productId);
    if (!p?.trackStock) return err(422, "VALIDATION", "El producto no controla existencias");
    const delta = body.newStock !== undefined ? body.newStock - (p.stock ?? 0) : Number(body.delta);
    const after = products.adjustStock(p.id, delta)!;
    const mv: InventoryMovement = { id: nextInv++, productId: p.id, productName: p.name, type: "AJUSTE", units: delta, stockAfter: after, unitCost: null, reason: body.reason, saleId: null, userName: me.name, createdAt: now };
    invMoves.unshift(mv);
    return json(201, mv);
  }
  if (path === "/api/inventory/movements" && method === "GET") {
    const productId = Number(sp.get("productId")) || null;
    const type = sp.get("type");
    return page(invMoves.filter((m) => (!productId || m.productId === productId) && (!type || m.type === type) && inRange(m.createdAt, sp.get("from"), sp.get("to"))));
  }
  if (path === "/api/inventory/summary" && method === "GET") {
    if (!isAdmin) return err(403, "FORBIDDEN", "No tienes permiso para esta acción");
    const list = mockProducts().list.filter((p) => p.active && p.trackStock);
    const units = list.reduce((a, p) => a + Math.max(0, p.stock ?? 0), 0);
    return json(200, {
      products: list.length,
      units,
      costValue: fromC(list.reduce((a, p) => a + (p.cost != null ? Math.max(0, p.stock ?? 0) * toC(p.cost) : 0), 0)),
      saleValue: fromC(list.reduce((a, p) => a + Math.max(0, p.stock ?? 0) * toC(p.price), 0)),
      lowStock: list.filter((p) => p.lowStock),
    });
  }

  // --- Reportes
  if (path === "/api/reports/sales" && method === "GET") {
    if (!isAdmin) return err(403, "FORBIDDEN", "No tienes permiso para esta acción");
    const inR = sales.filter((s) => inRange(s.createdAt, sp.get("from"), sp.get("to")));
    const done = inR.filter((s) => s.status === "COMPLETED");
    const sumC = (xs: number[]) => xs.reduce((a, x) => a + toC(x), 0);
    const byDay = new Map<string, Sale[]>();
    for (const s of done) byDay.set(localDate(new Date(s.createdAt)), [...(byDay.get(localDate(new Date(s.createdAt))) ?? []), s]);
    const byCat = new Map<string, { units: number; totalC: number; costC: number }>();
    for (const l of done.flatMap((s) => s.lines)) {
      const k = l.category ?? "Sin categoría";
      const e = byCat.get(k) ?? { units: 0, totalC: 0, costC: 0 };
      e.units += l.units;
      e.totalC += toC(l.total);
      e.costC += l.unitCost != null ? l.units * toC(l.unitCost) : 0;
      byCat.set(k, e);
    }
    return json(200, {
      count: done.length,
      total: fromC(sumC(done.map((s) => s.total))),
      cash: fromC(sumC(done.map((s) => s.paidCash))),
      credits: fromC(sumC(done.map((s) => s.paidCredits))),
      discount: fromC(sumC(done.map((s) => s.discount))),
      cancelled: { count: inR.length - done.length, total: fromC(sumC(inR.filter((s) => s.status === "CANCELLED").map((s) => s.total))) },
      byDay: [...byDay.entries()].sort().map(([date, xs]) => ({ date, count: xs.length, total: fromC(sumC(xs.map((s) => s.total))), cash: fromC(sumC(xs.map((s) => s.paidCash))), credits: fromC(sumC(xs.map((s) => s.paidCredits))) })),
      byCategory: [...byCat.entries()].map(([category, e]) => ({ category, units: e.units, total: fromC(e.totalC), cost: fromC(e.costC), profit: fromC(e.totalC - e.costC) })),
      byProduct: [],
      byUser: [{ userName: me.name, count: done.length, total: fromC(sumC(done.map((s) => s.total))) }],
      linesWithoutCost: 0,
    });
  }
  if (path === "/api/reports/sales.csv" && method === "GET") {
    const csv = "﻿fecha_local,folio,estado,cliente,descripcion,categoria,unidades,precio_unitario,total_linea,descuento_venta,pago_efectivo,pago_creditos,usuario\n";
    return new Response(csv, { status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="ventas.csv"' } });
  }

  return null;
}
