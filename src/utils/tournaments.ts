import type {
  MatchResult,
  PenaltyType,
  Phase,
  Registration,
  RoundView,
  Tiebreaker,
  TiebreakPresetName,
  TournamentConfig,
  TournamentDetail,
  TournamentFormat,
  TournamentStatus,
} from "../api/tournaments";

export const FORMAT_META: Record<TournamentFormat, { label: string; short: string; description: string; color: string }> = {
  SWISS: { label: "Suizo", short: "Suizo", description: "Todos juegan todas las rondas contra rivales con puntaje parecido. Gana el mejor récord.", color: "#2FA3E6" },
  SWISS_TOP: { label: "Suizo + Top cut", short: "Suizo + Top", description: "Rondas de suizo y después los mejores pasan a eliminación directa.", color: "#D23C46" },
  SINGLE_ELIM: { label: "Eliminación directa", short: "Elim. directa", description: "Quien pierde queda fuera. Rápido, ideal para pocos jugadores.", color: "#F5B94A" },
  DOUBLE_ELIM: { label: "Doble eliminación", short: "Doble elim.", description: "Hay que perder dos veces para quedar fuera. Bracket de ganadores y perdedores.", color: "#B07CE8" },
  ROUND_ROBIN: { label: "Todos contra todos", short: "Round robin", description: "Cada jugador se enfrenta una vez contra todos. Para grupos pequeños.", color: "#3DD68C" },
};

export const FORMATS: TournamentFormat[] = ["SWISS", "SWISS_TOP", "SINGLE_ELIM", "DOUBLE_ELIM", "ROUND_ROBIN"];

export const STATUS_META: Record<TournamentStatus, { label: string; color: string }> = {
  REGISTRATION: { label: "Inscripciones", color: "#2FA3E6" },
  RUNNING: { label: "En curso", color: "#3DD68C" },
  FINISHED: { label: "Finalizado", color: "#F5B94A" },
  CANCELLED: { label: "Cancelado", color: "#9AA3B5" },
};

export const RESULT_LABEL: Record<MatchResult, string> = {
  PENDING: "Pendiente",
  P1_WIN: "Gana J1",
  P2_WIN: "Gana J2",
  DRAW: "Empate",
  DOUBLE_LOSS: "Doble derrota",
  BYE: "BYE",
};

export const TIEBREAKER_META: Record<Tiebreaker, { label: string; name: string; percent: boolean }> = {
  OMW: { label: "OMW%", name: "% de victorias de los oponentes", percent: true },
  OOMW: { label: "OOMW%", name: "% de victorias de los oponentes de los oponentes", percent: true },
  GW: { label: "GW%", name: "% de juegos ganados", percent: true },
  OGW: { label: "OGW%", name: "% de juegos ganados de los oponentes", percent: true },
  HEAD_TO_HEAD: { label: "Directo", name: "Enfrentamiento directo", percent: false },
  LOSS_ROUND_SQUARES: { label: "Σ r²", name: "Suma de cuadrados de las rondas perdidas (Konami)", percent: false },
};
export const TIEBREAKERS: Tiebreaker[] = ["OMW", "OOMW", "GW", "OGW", "HEAD_TO_HEAD", "LOSS_ROUND_SQUARES"];

export const PRESET_NAMES: Record<TiebreakPresetName, string> = {
  BANDAI: "Bandai",
  POKEMON: "Pokémon",
  KONAMI: "Konami",
  MAGIC: "Magic",
  CUSTOM: "Personalizado",
};

export const PENALTY_META: Record<PenaltyType, { label: string; color: string; effect: string }> = {
  WARNING: { label: "Advertencia", color: "#F5B94A", effect: "Solo queda registrada. No cambia ningún resultado." },
  GAME_LOSS: { label: "Pérdida de juego", color: "#F28C28", effect: "Se registra; ajusta el marcador de la partida a mano." },
  MATCH_LOSS: { label: "Pérdida de partida", color: "#FF5C6A", effect: "Si tiene una partida pendiente en la ronda abierta, se da como victoria del rival." },
  DISQUALIFICATION: { label: "Descalificación", color: "#D23C46", effect: "Como pérdida de partida y además retira al jugador del torneo." },
};

/** Tabla de Konami (igual que engine::swiss::suggested_rounds). */
export function suggestedRounds(n: number): number {
  if (n <= 3) return 2;
  if (n <= 8) return 3;
  if (n <= 16) return 4;
  if (n <= 32) return 5;
  if (n <= 64) return 6;
  if (n <= 128) return 7;
  if (n <= 256) return 8;
  return Math.min(12, Math.ceil(Math.log2(n)));
}
export const ROUNDS_TABLE: [string, number][] = [
  ["2-3", 2],
  ["4-8", 3],
  ["9-16", 4],
  ["17-32", 5],
  ["33-64", 6],
  ["65-128", 7],
];

export function suggestedTopCut(n: number): number {
  if (n < 9) return 0;
  if (n <= 16) return 4;
  return 8;
}

export const ordinal = (n: number) => `${n}.º`;

export function formatPct(v: number | null | undefined, decimals = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${(v * 100).toFixed(decimals)}%`;
}

/** "Digimon semanal 24 nov". */
export function suggestedName(gameName: string, date: Date): string {
  const d = date.toLocaleDateString("es-MX", { day: "numeric", month: "short" }).replace(".", "");
  return `${gameName} semanal ${d}`;
}

/** Valor para `<input type="datetime-local">` a partir de un ISO. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function fromLocalInput(v: string): string | null {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
/** Hoy a las 18:00 (o mañana si ya pasó). */
export function defaultSchedule(): Date {
  const d = new Date();
  d.setHours(18, 0, 0, 0);
  if (d.getTime() < Date.now() - 3 * 3600_000) d.setDate(d.getDate() + 1);
  return d;
}

export function formatSchedule(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("es-MX", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

// ---------------------------------------------------------------------------
// Helpers del detalle
// ---------------------------------------------------------------------------

export function regMap(regs: Registration[]): Map<number, Registration> {
  return new Map(regs.map((r) => [r.id, r]));
}

export function swissPhase(d: Pick<TournamentDetail, "phases">): Phase | null {
  return d.phases.find((p) => p.type === "SWISS" || p.type === "ROUND_ROBIN") ?? null;
}
export function elimPhase(d: Pick<TournamentDetail, "phases">): Phase | null {
  const ps = d.phases.filter((p) => p.type === "SINGLE_ELIM" || p.type === "DOUBLE_ELIM");
  return ps.sort((a, b) => b.order - a.order)[0] ?? null;
}
/** Fase activa: la RUNNING de mayor orden o, si no hay, la última. */
export function activePhase(d: Pick<TournamentDetail, "phases">): Phase | null {
  const sorted = [...d.phases].sort((a, b) => b.order - a.order);
  return sorted.find((p) => p.status === "RUNNING") ?? sorted[0] ?? null;
}
/** Ronda abierta del suizo/RR: la primera incompleta, o la última. */
export function openRound(p: Phase | null): RoundView | null {
  const rounds = p?.rounds ?? [];
  if (rounds.length === 0) return null;
  const sorted = [...rounds].sort((a, b) => a.number - b.number);
  // En round robin todas las rondas existen desde el inicio: la abierta es la primera con pendientes.
  return sorted.find((r) => !r.complete) ?? sorted[sorted.length - 1];
}

/** Puntos de cada inscripción acumulados en las rondas anteriores a `beforeRound`. */
export function pointsBefore(rounds: RoundView[], beforeRound: number, scoring: TournamentConfig["scoring"]): Map<number, number> {
  const pts = new Map<number, number>();
  const add = (id: number, n: number) => pts.set(id, (pts.get(id) ?? 0) + n);
  for (const r of rounds) {
    if (r.number >= beforeRound) continue;
    for (const m of r.matches) {
      switch (m.result) {
        case "BYE":
          add(m.p1, scoring.win);
          break;
        case "P1_WIN":
          add(m.p1, scoring.win);
          if (m.p2) add(m.p2, scoring.loss);
          break;
        case "P2_WIN":
          if (m.p2) add(m.p2, scoring.win);
          add(m.p1, scoring.loss);
          break;
        case "DRAW":
          add(m.p1, scoring.draw);
          if (m.p2) add(m.p2, scoring.draw);
          break;
        case "DOUBLE_LOSS":
          add(m.p1, scoring.loss);
          if (m.p2) add(m.p2, scoring.loss);
          break;
      }
    }
  }
  return pts;
}

/** Récord V-D-E por inscripción en un conjunto de rondas. */
export function recordOf(rounds: RoundView[], id: number): { w: number; l: number; d: number } {
  let w = 0;
  let l = 0;
  let d = 0;
  for (const r of rounds)
    for (const m of r.matches) {
      if (m.p1 !== id && m.p2 !== id) continue;
      const me1 = m.p1 === id;
      if (m.result === "BYE" || (m.result === "P1_WIN" && me1) || (m.result === "P2_WIN" && !me1)) w++;
      else if (m.result === "DRAW") d++;
      else if (m.result !== "PENDING") l++;
    }
  return { w, l, d };
}

/** Marcadores posibles para un mejor de N (desde la perspectiva J1-J2). */
export function scoreOptions(bestOf: number, allowDraws: boolean): { result: MatchResult; p1: number; p2: number; draws: number; label: string }[] {
  if (bestOf <= 1) return [];
  const need = Math.ceil(bestOf / 2);
  const out: { result: MatchResult; p1: number; p2: number; draws: number; label: string }[] = [];
  for (let l = 0; l < need; l++) out.push({ result: "P1_WIN", p1: need, p2: l, draws: 0, label: `${need}-${l}` });
  if (allowDraws) for (let k = 1; k < need; k++) out.push({ result: "DRAW", p1: k, p2: k, draws: 0, label: `${k}-${k}` });
  for (let l = need - 1; l >= 0; l--) out.push({ result: "P2_WIN", p1: l, p2: need, draws: 0, label: `${l}-${need}` });
  return out;
}

export function tieWarningText(w: { kind: string; [k: string]: unknown }, names: (id: number) => string): string {
  switch (w.kind) {
    case "FORCED_REMATCH":
      return `Revancha inevitable: ${names(Number(w.p1))} vs ${names(Number(w.p2))}`;
    case "REPEATED_BYE":
      return `${names(Number(w.player))} recibe un segundo BYE (no había alternativa)`;
    case "TIE_AT_CUT": {
      const ps = Array.isArray(w.players) ? (w.players as number[]).map(names).join(", ") : "";
      return `Empate total en el corte (lugar ${String(w.rank)}): ${ps}`;
    }
    case "FIXED_TABLE_IGNORED":
      return `No se pudo respetar la mesa fija ${String(w.table)} de ${names(Number(w.player))}`;
    default:
      return String(w.kind);
  }
}

// ---------------------------------------------------------------------------
// Validación de la config (sección "Validación de la config" del contrato)
// ---------------------------------------------------------------------------

export type ConfigErrors = Partial<Record<"rounds" | "topCut" | "roundMinutes" | "topRoundMinutes" | "scoring" | "prizes" | "tiebreak" | "maxPlayers" | "pointsMultiplier" | "entryFee" | "lateRegistrationUntilRound", string>>;

const max2 = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

export function validateConfig(c: TournamentConfig): ConfigErrors {
  const e: ConfigErrors = {};
  if (c.rounds !== null && (!Number.isInteger(c.rounds) || c.rounds < 1 || c.rounds > 20)) e.rounds = "De 1 a 20 rondas";
  if (c.topCut !== null && ![2, 4, 8, 16, 32].includes(c.topCut)) e.topCut = "Top 2, 4, 8, 16 o 32";
  const mins = (v: number | null) => v !== null && (!Number.isInteger(v) || v < 5 || v > 180);
  if (mins(c.roundMinutes)) e.roundMinutes = "De 5 a 180 minutos";
  if (mins(c.topRoundMinutes)) e.topRoundMinutes = "De 5 a 180 minutos";
  const s = c.scoring;
  if (!(s.win > s.draw && s.draw >= s.loss && s.loss >= 0)) e.scoring = "Debe cumplirse victoria > empate ≥ derrota ≥ 0";
  if (new Set(c.tiebreak.order).size !== c.tiebreak.order.length) e.tiebreak = "Hay desempates repetidos";
  if (c.maxPlayers !== null && (!Number.isInteger(c.maxPlayers) || c.maxPlayers < 2)) e.maxPlayers = "Mínimo 2 jugadores";
  if (!(c.pointsMultiplier >= 0.5 && c.pointsMultiplier <= 5)) e.pointsMultiplier = "De 0.5 a 5";
  if (!(c.entryFee >= 0) || !max2(c.entryFee)) e.entryFee = "Cantidad con 2 decimales como máximo";
  if (c.lateRegistrationUntilRound !== null && (!Number.isInteger(c.lateRegistrationUntilRound) || c.lateRegistrationUntilRound < 1))
    e.lateRegistrationUntilRound = "Ronda no válida";
  const sorted = [...c.prizes].sort((a, b) => a.from - b.from);
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    if (!Number.isInteger(p.from) || !Number.isInteger(p.to) || p.from < 1 || p.to < p.from) {
      e.prizes = "Rango de posiciones no válido";
      break;
    }
    if (!(p.credits > 0) || !max2(p.credits)) {
      e.prizes = "Los créditos deben ser mayores a 0 (2 decimales)";
      break;
    }
    if (i > 0 && p.from <= sorted[i - 1].to) {
      e.prizes = "Los rangos de premios se traslapan";
      break;
    }
  }
  return e;
}

/** Campos que se pueden cambiar con el torneo en RUNNING. */
export const RUNNING_EDITABLE: (keyof TournamentConfig)[] = [
  "roundMinutes",
  "topRoundMinutes",
  "timeoutResult",
  "prizes",
  "rounds",
  "topCut",
  "lateRegistration",
  "lateRegistrationUntilRound",
  "thirdPlaceMatch",
  "countsForRanking",
  "pointsMultiplier",
  "selfReport",
  "selfReportAutoApply",
];

export function prizeTotal(prizes: { from: number; to: number; credits: number }[]): number {
  return prizes.reduce((a, p) => a + (p.to - p.from + 1) * p.credits, 0);
}

/** Presets de desempate (mismos valores que engine::TiebreakConfig::preset). */
export function presetTiebreak(p: import("../api/tournaments").TiebreakPresetName, floor?: number | null, cap?: number | null): import("../api/tournaments").TiebreakConfig {
  const base = {
    BANDAI: { order: ["OMW", "OOMW", "HEAD_TO_HEAD"], mwMode: "MATCH_POINTS", mwFloor: 0.33, mwCap: 1, droppedMwCap: null, roundToTenthPercent: false, headToHead: "ALL_PLAYED_EACH_OTHER" },
    POKEMON: { order: ["OMW", "OOMW", "HEAD_TO_HEAD"], mwMode: "POKEMON_WINS", mwFloor: 0.25, mwCap: 1, droppedMwCap: 0.75, roundToTenthPercent: false, headToHead: "EXACTLY_TWO" },
    KONAMI: { order: ["OMW", "OOMW", "LOSS_ROUND_SQUARES"], mwMode: "MATCH_POINTS", mwFloor: null, mwCap: null, droppedMwCap: null, roundToTenthPercent: true, headToHead: "ALL_PLAYED_EACH_OTHER" },
    MAGIC: { order: ["OMW", "GW", "OGW"], mwMode: "MATCH_POINTS", mwFloor: 0.33, mwCap: 1, droppedMwCap: null, roundToTenthPercent: false, headToHead: "ALL_PLAYED_EACH_OTHER" },
  } as const;
  const t = base[p === "CUSTOM" ? "BANDAI" : p];
  return { ...t, order: [...t.order], mwFloor: floor !== undefined ? floor : t.mwFloor, mwCap: cap !== undefined ? cap : t.mwCap };
}
