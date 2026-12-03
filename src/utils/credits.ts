import type { OperationType } from "../api/types";
import { formatCurrency } from "./currency";

const LOCALE = "es-MX";
const nf = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 });

/** "150 cr", "12.5 cr", "1,250 cr". */
export function formatCredits(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return `${nf.format(n)} cr`;
}

/** Dinero en la moneda de la tienda: "$150", "€12.5" (1 crédito = 1 unidad). */
export function formatMoney(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return formatCurrency(n);
}

/** Con signo explícito: "+150 cr", "−12.5 cr". */
export function formatSignedCredits(n: number): string {
  if (n > 0) return `+${nf.format(n)} cr`;
  if (n < 0) return `−${nf.format(Math.abs(n))} cr`;
  return "0 cr";
}

export function formatNumber(n: number): string {
  return nf.format(n);
}

/** Pasa a centésimos para sumar sin errores de redondeo. */
export const toCents = (n: number) => Math.round(n * 100);
export const fromCents = (c: number) => c / 100;

/** Suma cantidades con hasta 2 decimales. */
export function sumCredits(values: number[]): number {
  return fromCents(values.reduce((acc, v) => acc + toCents(v), 0));
}

export function mulCredits(units: number, price: number): number {
  return fromCents(units * toCents(price));
}

const AMOUNT_RE = /^\d{1,7}([.,]\d{1,2})?$/;

/**
 * Convierte la entrada del usuario en una cantidad positiva con hasta 2 decimales.
 * Devuelve null si no es válida.
 */
export function parseAmount(input: string): number | null {
  const s = input.trim();
  if (!AMOUNT_RE.test(s)) return null;
  const n = Number(s.replace(",", "."));
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

/** Filtra lo que se teclea en un campo de cantidad (dígitos y un separador decimal con 2 decimales). */
export function sanitizeAmountInput(raw: string): string {
  let s = raw.replace(/[^\d.,]/g, "").replace(",", ".");
  const dot = s.indexOf(".");
  if (dot >= 0) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, "").slice(0, 2);
  return s.slice(0, 10);
}

export type OpTypeMeta = { label: string; color: string; sign: "+" | "−" | "±" };

export const OP_TYPE_META: Record<OperationType, OpTypeMeta> = {
  RECARGA: { label: "Recarga", color: "#2FA3E6", sign: "+" },
  COMPRA: { label: "Compra", color: "#FF5C6A", sign: "−" },
  INSCRIPCION: { label: "Inscripción", color: "#F28C28", sign: "−" },
  PREMIO: { label: "Premio", color: "#F5B94A", sign: "+" },
  AJUSTE: { label: "Ajuste", color: "#B07CE8", sign: "±" },
  REVERSO: { label: "Reverso", color: "#9AA3B5", sign: "±" },
};

export const OP_TYPES: OperationType[] = ["RECARGA", "COMPRA", "INSCRIPCION", "PREMIO", "AJUSTE", "REVERSO"];

/** UUID v4 para `clientRequestId` (con respaldo si randomUUID no existe). */
export function newRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Como `parseAmount`, pero acepta 0 ("0", "0.00"). Devuelve null si está vacío o no es válido. */
export function parseAmountOrZero(input: string): number | null {
  const s = input.trim();
  if (/^0+([.,]0{0,2})?$/.test(s)) return 0;
  return parseAmount(s);
}

/** Resta con hasta 2 decimales. */
export function subCredits(a: number, b: number): number {
  return fromCents(toCents(a) - toCents(b));
}
