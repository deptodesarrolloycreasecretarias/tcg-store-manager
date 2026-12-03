// Fase 8 (docs/FASE8.md, secciones B–E): punto de venta, inventario y caja.
// Tipos del contrato, endpoints y llaves de caché.
import type { QueryClient } from "@tanstack/react-query";
import { ApiError, request, requestBlob } from "./client";
import { qk, qs } from "./endpoints";
import type { Page, Product } from "./types";

// ---------------------------------------------------------------------------
// Ventas
// ---------------------------------------------------------------------------

export type SaleLineInput =
  | { productId: number; units: number; unitPrice?: number }
  | { description: string; unitPrice: number; units?: number; category?: string };

export type CreateSale = {
  clientRequestId: string;
  customerId?: number | null;
  lines: SaleLineInput[];
  discount?: number;
  payment: { credits?: number; cash?: number; cashReceived?: number };
  allowNegativeStock?: boolean;
  note?: string;
};

export type SaleLine = {
  id: number;
  productId: number | null;
  description: string;
  category: string | null;
  units: number;
  unitPrice: number;
  total: number;
  /** Solo ADMIN. */
  unitCost: number | null;
};

export type SaleStatus = "COMPLETED" | "CANCELLED";

export type Sale = {
  id: number;
  folio: string;
  customerId: number | null;
  customerName: string | null;
  lines: SaleLine[];
  subtotal: number;
  discount: number;
  total: number;
  paidCash: number;
  paidCredits: number;
  cashReceived: number | null;
  change: number;
  creditOperationId: number | null;
  balanceAfter: number | null;
  status: SaleStatus;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  shiftId: number | null;
  userName: string | null;
  device: string | null;
  note: string | null;
  createdAt: string;
};

export type SaleListParams = {
  from?: string;
  to?: string;
  customerId?: number;
  status?: SaleStatus;
  q?: string;
  limit?: number;
  offset?: number;
};

export type SalesReport = {
  count: number;
  total: number;
  cash: number;
  credits: number;
  discount: number;
  cancelled: { count: number; total: number };
  byDay: { date: string; count: number; total: number; cash: number; credits: number }[];
  byCategory: { category: string | null; units: number; total: number; cost: number; profit: number }[];
  byProduct: { productId: number; name: string; category: string | null; units: number; total: number; cost: number; profit: number }[];
  byUser: { userName: string | null; count: number; total: number }[];
  linesWithoutCost?: number;
};

// ---------------------------------------------------------------------------
// Inventario
// ---------------------------------------------------------------------------

export type InventoryMovementType = "ENTRADA" | "AJUSTE" | "VENTA" | "CANCELACION" | "COMPRA_CREDITO";

export type InventoryMovement = {
  id: number;
  productId: number;
  productName: string;
  type: InventoryMovementType;
  units: number;
  stockAfter: number;
  unitCost: number | null;
  reason: string | null;
  saleId: number | null;
  userName: string | null;
  createdAt: string;
};

export type InventoryEntry = { note?: string; lines: { productId: number; units: number; unitCost?: number }[] };
export type InventoryAdjustment = { productId: number; newStock?: number; delta?: number; reason: string };
export type InventoryMovementParams = { productId?: number; type?: InventoryMovementType; from?: string; to?: string; limit?: number; offset?: number };
export type InventorySummary = { products: number; units: number; costValue: number; saleValue: number; lowStock: Product[] };

// ---------------------------------------------------------------------------
// Caja
// ---------------------------------------------------------------------------

export type CashMovementType =
  | "VENTA"
  | "CANCELACION_VENTA"
  | "INSCRIPCION"
  | "DEVOLUCION_INSCRIPCION"
  | "RECARGA"
  | "INGRESO"
  | "RETIRO"
  | "GASTO";

export type CashMovement = {
  id: number;
  shiftId: number | null;
  type: CashMovementType | string;
  amount: number;
  description: string;
  saleId: number | null;
  registrationId: number | null;
  operationId: number | null;
  userName: string | null;
  createdAt: string;
};

export type CashTotals = {
  sales: number;
  cancellations: number;
  registrations: number;
  registrationRefunds: number;
  recharges: number;
  income: number;
  withdrawals: number;
  expenses: number;
};

export type CashShift = {
  id: number;
  openedAt: string;
  openedBy: string | null;
  openingFloat: number;
  closedAt: string | null;
  closedBy: string | null;
  counted: number | null;
  note: string | null;
  totals: CashTotals;
  expected: number;
  difference: number | null;
  salesCount: number;
  creditSales: number;
  movements?: CashMovement[];
};

export type CashCurrent = { shift: CashShift | null; unassigned: number };
export type ManualCashMovementType = "INGRESO" | "RETIRO" | "GASTO";
export type CashShiftParams = { from?: string; to?: string; limit?: number; offset?: number };

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

type DateRange = { from: string; to: string };

export const salesApi = {
  create: (body: CreateSale) => request<Sale>("/api/sales", { method: "POST", body }),
  list: (p: SaleListParams = {}) => request<Page<Sale>>(`/api/sales${qs(p)}`),
  get: (id: number) => request<Sale>(`/api/sales/${id}`),
  cancel: (id: number, reason: string) => request<Sale>(`/api/sales/${id}/cancel`, { method: "POST", body: { reason } }),
  report: (r: DateRange) => request<SalesReport>(`/api/reports/sales${qs(r)}`),
  csv: (r: DateRange) => requestBlob(`/api/reports/sales.csv${qs(r)}`, { accept: "text/csv" }),
};

export const inventoryApi = {
  /** Producto activo con ese código, o null si no existe (404). */
  byCode: async (code: string): Promise<Product | null> => {
    try {
      return await request<Product>(`/api/products/by-code/${encodeURIComponent(code.trim())}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  },
  entry: (body: InventoryEntry) => request<{ movements: InventoryMovement[] }>("/api/inventory/entries", { method: "POST", body }),
  adjust: (body: InventoryAdjustment) => request<InventoryMovement>("/api/inventory/adjustments", { method: "POST", body }),
  movements: (p: InventoryMovementParams = {}) => request<Page<InventoryMovement>>(`/api/inventory/movements${qs(p)}`),
  summary: () => request<InventorySummary>("/api/inventory/summary"),
};

export const cashApi = {
  current: () => request<CashCurrent>("/api/cash/current"),
  open: (openingFloat: number) => request<CashShift>("/api/cash/open", { method: "POST", body: { openingFloat } }),
  movement: (body: { type: ManualCashMovementType; amount: number; description: string }) =>
    request<CashMovement>("/api/cash/movements", { method: "POST", body }),
  close: (counted: number, note?: string) => request<CashShift>("/api/cash/close", { method: "POST", body: { counted, note } }),
  shifts: (p: CashShiftParams = {}) => request<Page<CashShift>>(`/api/cash/shifts${qs(p)}`),
  shift: (id: number) => request<CashShift>(`/api/cash/shifts/${id}`),
};

// ---------------------------------------------------------------------------
// Llaves de caché
// ---------------------------------------------------------------------------

export const vqk = {
  sales: ["sales"] as const,
  saleList: (p: SaleListParams) => ["sales", "list", p] as const,
  sale: (id: number) => ["sales", "detail", id] as const,
  // Cuelga de "reports" para invalidarse con los demás reportes.
  salesReport: (r: DateRange) => ["reports", "sales", r] as const,
  cash: ["cash"] as const,
  cashCurrent: ["cash", "current"] as const,
  cashShifts: (p: CashShiftParams) => ["cash", "shifts", p] as const,
  cashShift: (id: number) => ["cash", "shift", id] as const,
  // El kárdex y el resumen cuelgan de "products" (tema "products" del WebSocket).
  inventoryMovements: (p: InventoryMovementParams) => ["products", "inventory", "movements", p] as const,
  inventorySummary: ["products", "inventory", "summary"] as const,
};

/** Tras vender o cancelar una venta: ventas, caja, stock, inicio, reportes y (si hubo créditos) clientes. */
export function invalidateAfterSale(qc: QueryClient, opts: { credits?: boolean } = {}) {
  void qc.invalidateQueries({ queryKey: vqk.sales });
  void qc.invalidateQueries({ queryKey: vqk.cash });
  void qc.invalidateQueries({ queryKey: qk.products });
  void qc.invalidateQueries({ queryKey: qk.dashboard });
  void qc.invalidateQueries({ queryKey: qk.reports });
  if (opts.credits) {
    void qc.invalidateQueries({ queryKey: qk.customers });
    void qc.invalidateQueries({ queryKey: qk.operations });
  }
}

/** Tras abrir/cerrar la caja o registrar un movimiento. */
export function invalidateCash(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: vqk.cash });
  void qc.invalidateQueries({ queryKey: qk.dashboard });
}

/** Tras una entrada o un ajuste de inventario. */
export function invalidateInventory(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: qk.products });
  void qc.invalidateQueries({ queryKey: qk.reports });
}

/** Datos de un error INSUFFICIENT_STOCK, o null. */
export function insufficientStock(err: unknown): { productId: number; available: number } | null {
  if (!(err instanceof ApiError) || err.code !== "INSUFFICIENT_STOCK") return null;
  const productId = Number(err.details.productId);
  const available = Number(err.details.available);
  if (!Number.isFinite(productId) || !Number.isFinite(available)) return null;
  return { productId, available };
}

// ---------------------------------------------------------------------------
// Etiquetas
// ---------------------------------------------------------------------------

export const CASH_TYPE_LABEL: Record<string, string> = {
  VENTA: "Venta",
  CANCELACION_VENTA: "Cancelación de venta",
  INSCRIPCION: "Inscripción",
  DEVOLUCION_INSCRIPCION: "Devolución de inscripción",
  RECARGA: "Recarga",
  INGRESO: "Ingreso",
  RETIRO: "Retiro",
  GASTO: "Gasto",
};

export const INVENTORY_TYPE_META: Record<InventoryMovementType, { label: string; color: string }> = {
  ENTRADA: { label: "Entrada", color: "#3DD68C" },
  AJUSTE: { label: "Ajuste", color: "#B07CE8" },
  VENTA: { label: "Venta", color: "#FF5C6A" },
  CANCELACION: { label: "Cancelación", color: "#F5B94A" },
  COMPRA_CREDITO: { label: "Compra con créditos", color: "#2FA3E6" },
};

export const PUBLIC_CUSTOMER = "Público general";
export const DEFAULT_FREE_CATEGORY = "Cartas sueltas";
