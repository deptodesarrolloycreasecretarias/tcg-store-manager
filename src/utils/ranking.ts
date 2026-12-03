// Utilidades del ranking mensual (fase 5): meses, formato de puntos y la fórmula de una tabla.
import type { PointsConcept, PointsRules } from "../api/ranking";

const LOCALE = "es-MX";

// ---------------------------------------------------------------------------
// Meses 'YYYY-MM'
// ---------------------------------------------------------------------------

export function currentMonth(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  return currentMonth(new Date(y, m - 1 + delta, 1));
}

export const isValidMonth = (s: string | null | undefined): s is string => !!s && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

/** Número de meses del rango, inclusivo ("2026-01".."2026-03" = 3). */
export function monthSpan(from: string, to: string): number {
  const [y1, m1] = from.split("-").map(Number);
  const [y2, m2] = to.split("-").map(Number);
  return (y2 - y1) * 12 + (m2 - m1) + 1;
}

/** "noviembre 2026" */
export function formatMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(LOCALE, { month: "long", year: "numeric" }).replace(" de ", " ");
}

/** "nov 2026" (o "nov" si `noYear`) */
export function formatMonthShort(month: string, noYear = false): string {
  const [y, m] = month.split("-").map(Number);
  const s = new Date(y, m - 1, 1).toLocaleDateString(LOCALE, { month: "short" }).replace(".", "");
  return noYear ? s : `${s} ${y}`;
}

/** "noviembre 2026" o "septiembre – noviembre 2026" / "dic 2025 – feb 2026". */
export function formatMonthRange(from: string, to: string): string {
  if (from === to) return formatMonth(from);
  const [y1] = from.split("-");
  const [y2] = to.split("-");
  if (y1 === y2) return `${formatMonth(from).replace(` ${y1}`, "")} – ${formatMonth(to)}`;
  return `${formatMonthShort(from)} – ${formatMonthShort(to)}`;
}

export function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Atajos del modo Rango: trimestre natural y año en curso (hasta el mes actual). */
export function quarterRange(now = new Date()): { from: string; to: string } {
  const q = Math.floor(now.getMonth() / 3);
  return { from: currentMonth(new Date(now.getFullYear(), q * 3, 1)), to: currentMonth(now) };
}
export function yearRange(now = new Date()): { from: string; to: string } {
  return { from: `${now.getFullYear()}-01`, to: currentMonth(now) };
}

// ---------------------------------------------------------------------------
// Puntos
// ---------------------------------------------------------------------------

const pointsFmt = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 });

/** 12 · 7.5 · 0.25 (sin decimales sobrantes). */
export function formatPoints(n: number): string {
  return pointsFmt.format(n);
}

export function formatSignedPoints(n: number): string {
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}${pointsFmt.format(Math.abs(n))}`;
}

/** Redondeo a centésimos, como el servidor. */
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export const CONCEPT_META: Record<PointsConcept, { label: string; color: string }> = {
  PARTICIPACION: { label: "Participación", color: "#2FA3E6" },
  VICTORIAS: { label: "Victorias", color: "#3DD68C" },
  EMPATES: { label: "Empates", color: "#9AA3B5" },
  POSICION: { label: "Posición", color: "#F5C542" },
  AJUSTE: { label: "Ajuste", color: "#E84393" },
};

/** Texto de las unidades de un concepto: "3 victorias", "1.er lugar"… */
export function conceptUnits(concept: PointsConcept, units: number | null): string {
  if (units === null) return "";
  switch (concept) {
    case "VICTORIAS":
      return `${units} ${units === 1 ? "victoria" : "victorias"}`;
    case "EMPATES":
      return `${units} ${units === 1 ? "empate" : "empates"}`;
    case "POSICION":
      return `${units}.º lugar`;
    default:
      return "";
  }
}

export type PointsBreakdown = { participation: number; wins: number; draws: number; placement: number; total: number };

/**
 * Puntos de una inscripción con la misma fórmula del contrato:
 * cada concepto × multiplicador, redondeado a centésimos al final de cada concepto.
 */
export function computePoints(
  rules: PointsRules,
  p: { wins: number; draws: number; position: number | null; players: number; multiplier?: number },
): PointsBreakdown {
  const k = p.multiplier ?? 1;
  const participation = round2(rules.participation * k);
  const wins = round2(rules.perWin * p.wins * k);
  const draws = round2(rules.perDraw * p.draws * k);
  let placement = 0;
  const applies = rules.minPlayersForPlacements === 0 || p.players >= rules.minPlayersForPlacements;
  if (applies && p.position !== null) {
    const range = rules.placements.find((r) => p.position! >= r.from && p.position! <= r.to);
    if (range) placement = round2(range.points * k);
  }
  return { participation, wins, draws, placement, total: round2(participation + wins + draws + placement) };
}

/** "1 por participar · 1 por victoria · 10/7/5/3 por posición" */
export function rulesSummary(r: PointsRules): string {
  const parts: string[] = [];
  if (r.participation) parts.push(`${formatPoints(r.participation)} por participar`);
  if (r.perWin) parts.push(`${formatPoints(r.perWin)} por victoria`);
  if (r.perDraw) parts.push(`${formatPoints(r.perDraw)} por empate`);
  const pl = [...r.placements].sort((a, b) => a.from - b.from);
  if (pl.length) parts.push(`${pl.map((x) => formatPoints(x.points)).join("/")} por posición`);
  return parts.length ? parts.join(" · ") : "No da puntos";
}

export function placementLabel(from: number, to: number): string {
  return from === to ? `${from}.º` : `${from}.º – ${to}.º`;
}

const isPts = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1000 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

export type RulesErrors = Partial<Record<"participation" | "perWin" | "perDraw" | "placements" | "minPlayersForPlacements", string>> & { rows?: Record<number, string> };

/** Validación del contrato: valores 0..1000 con 2 decimales, rangos 1..256 sin traslape, mínimo 0..256. */
export function validateRules(r: PointsRules): RulesErrors {
  const e: RulesErrors = {};
  const msg = "De 0 a 1000, con 2 decimales";
  if (!isPts(r.participation)) e.participation = msg;
  if (!isPts(r.perWin)) e.perWin = msg;
  if (!isPts(r.perDraw)) e.perDraw = msg;
  if (!Number.isInteger(r.minPlayersForPlacements) || r.minPlayersForPlacements < 0 || r.minPlayersForPlacements > 256) e.minPlayersForPlacements = "De 0 a 256";
  const rows: Record<number, string> = {};
  r.placements.forEach((p, i) => {
    if (!Number.isInteger(p.from) || !Number.isInteger(p.to) || p.from < 1 || p.to < p.from || p.to > 256) rows[i] = "Rango no válido (1 ≤ desde ≤ hasta ≤ 256)";
    else if (!isPts(p.points)) rows[i] = msg;
  });
  const sorted = r.placements.map((p, i) => ({ ...p, i })).sort((a, b) => a.from - b.from);
  for (let j = 1; j < sorted.length; j++) {
    if (sorted[j].from <= sorted[j - 1].to && !rows[sorted[j].i]) rows[sorted[j].i] = "Se traslapa con otro rango";
  }
  if (Object.keys(rows).length) {
    e.rows = rows;
    e.placements = "Revisa los rangos por posición";
  }
  return e;
}

export const DEFAULT_RULES: PointsRules = {
  participation: 1,
  perWin: 1,
  perDraw: 0.5,
  placements: [
    { from: 1, to: 1, points: 10 },
    { from: 2, to: 2, points: 7 },
    { from: 3, to: 4, points: 5 },
    { from: 5, to: 8, points: 3 },
  ],
  minPlayersForPlacements: 4,
};
