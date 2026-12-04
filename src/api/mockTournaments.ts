// Mock en memoria de la fase 4 (torneos). Solo lo importa api/mock.ts (VITE_MOCK_API=1, desarrollo).
// La simulación es "suficiente" para la interfaz: no pretende ser idéntica al motor real.
import type { Game } from "./types";
import type {
  PaymentMethod,
  Bracket,
  BracketMatch,
  BracketSide,
  EngineWarning,
  GameScore,
  MatchResult,
  PenaltyType,
  Registration,
  RoundView,
  Slot,
  StandingView,
  TimerState,
  TournamentConfig,
  TournamentDetail,
  TournamentFormat,
  TournamentStatus,
  TournamentSummary,
  TournamentTemplate,
  TiebreakConfig,
  TiebreakPresetName,
} from "./tournaments";
import { mockLedger, type MockCtx } from "./mockCredits";
import { awardPoints, clearPoints, regPoints, setRankingSource, tourTable, type RankTour } from "./mockRanking";

// ---------------------------------------------------------------------------
// Modelo
// ---------------------------------------------------------------------------

type TReg = {
  id: number;
  customerId: number;
  deck: string | null;
  joinedRound: number;
  droppedAfterRound: number | null;
  fixedTable: number | null;
  feeOpId: number | null;
  exempt: boolean;
  payment: PaymentMethod | null;
  paid: number;
  finalPosition: number | null;
  prizeOpId: number | null;
  prize: number | null;
  createdAt: string;
};
type TMatch = { id: number; table: number; p1: number; p2: number | null; result: MatchResult; games: GameScore | null; updatedAt: string };
type TRound = {
  id: number;
  number: number;
  warnings: EngineWarning[];
  timer: { durationSec: number; startedAt: number | null; accumulated: number } | null;
  matches: TMatch[];
};
type TPhase = { id: number; type: "SWISS" | "ROUND_ROBIN" | "SINGLE_ELIM" | "DOUBLE_ELIM"; order: number; status: "RUNNING" | "DONE"; rounds: TRound[] | null; bracket: Bracket | null };
type TPenalty = { id: number; registrationId: number; round: number | null; type: PenaltyType; note: string; userId: number | null; createdAt: string };
type TTour = {
  id: number;
  name: string;
  gameId: number;
  status: TournamentStatus;
  scheduledAt: string;
  config: TournamentConfig;
  notes: string | null;
  endedEarly: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  cancelReason: string | null;
  regs: TReg[];
  phases: TPhase[];
  penalties: TPenalty[];
  /** Solo para la demo: fuerza un empate total en el corte. */
  demoTie?: boolean;
};

const tours: TTour[] = [];
const templates: (Omit<TournamentTemplate, "gameName">)[] = [];
let nextTourId = 1;
let nextRegId = 1;
let nextMatchId = 1;
let nextRoundId = 1;
let nextPhaseId = 1;
let nextPenaltyId = 1;
let nextTemplateId = 1;
let seeded = false;

let seed = 4242;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
function shuffle<T>(a: T[]): T[] {
  const arr = [...a];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function json(status: number, body?: unknown, headers: Record<string, string> = {}): Response {
  if (status === 204 || body === undefined) return new Response(null, { status, headers });
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}
function err(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return json(status, { error: { code, message, ...extra } });
}
const nowIso = () => new Date().toISOString();

// ---------------------------------------------------------------------------
// Configuración por defecto
// ---------------------------------------------------------------------------

function tiebreakPreset(p: TiebreakPresetName, game?: Game): TiebreakConfig {
  const base: Record<Exclude<TiebreakPresetName, "CUSTOM">, TiebreakConfig> = {
    BANDAI: { order: ["OMW", "OOMW", "HEAD_TO_HEAD"], mwMode: "MATCH_POINTS", mwFloor: 0.33, mwCap: 1, droppedMwCap: null, roundToTenthPercent: false, headToHead: "ALL_PLAYED_EACH_OTHER" },
    POKEMON: { order: ["OMW", "OOMW", "HEAD_TO_HEAD"], mwMode: "POKEMON_WINS", mwFloor: 0.25, mwCap: 1, droppedMwCap: 0.75, roundToTenthPercent: false, headToHead: "EXACTLY_TWO" },
    KONAMI: { order: ["OMW", "OOMW", "LOSS_ROUND_SQUARES"], mwMode: "MATCH_POINTS", mwFloor: null, mwCap: null, droppedMwCap: null, roundToTenthPercent: true, headToHead: "ALL_PLAYED_EACH_OTHER" },
    MAGIC: { order: ["OMW", "GW", "OGW"], mwMode: "MATCH_POINTS", mwFloor: 0.33, mwCap: 1, droppedMwCap: null, roundToTenthPercent: false, headToHead: "ALL_PLAYED_EACH_OTHER" },
  };
  const t = { ...base[p === "CUSTOM" ? "BANDAI" : p] };
  if (game) {
    t.mwFloor = game.mwFloor;
    t.mwCap = game.mwCap;
  }
  return t;
}

function defaults(game: Game, format: TournamentFormat): TournamentConfig {
  return {
    format,
    rounds: null,
    topCut: null,
    bestOf: 1,
    topBestOf: 1,
    roundMinutes: 30,
    topRoundMinutes: 30,
    timeoutResult: game.tiebreakerPreset === "BANDAI" ? "DOUBLE_LOSS" : "DRAW",
    scoring: { win: game.winPoints, draw: game.drawPoints, loss: 0 },
    allowDraws: game.allowDraws,
    tiebreakPreset: game.tiebreakerPreset,
    tiebreak: tiebreakPreset(game.tiebreakerPreset, game),
    entryFee: 0,
    maxPlayers: null,
    lateRegistration: true,
    lateRegistrationUntilRound: 2,
    prizes: [],
    decklist: "ARCHETYPE",
    thirdPlaceMatch: false,
    grandFinalReset: true,
    seeding: "RANDOM",
    pointsMultiplier: 1,
    countsForRanking: true,
  };
}

function suggestedRounds(n: number) {
  if (n <= 3) return 2;
  if (n <= 8) return 3;
  if (n <= 16) return 4;
  if (n <= 32) return 5;
  if (n <= 64) return 6;
  return 7;
}
function suggestedTopCut(n: number) {
  return n < 9 ? 2 : n <= 16 ? 4 : 8;
}

// ---------------------------------------------------------------------------
// Bracket (puerto simplificado de engine::elimination)
// ---------------------------------------------------------------------------

function standardSeedOrder(size: number): number[] {
  let order = [1];
  let m = 1;
  while (m < Math.max(size, 1)) {
    m *= 2;
    order = order.flatMap((s) => [s, m + 1 - s]);
  }
  return order;
}

type Proto = { side: BracketSide; round: number; position: number; slot1: Slot; slot2: Slot; label: string };

function wbLabel(single: boolean, round: number, rounds: number) {
  const fromEnd = rounds - round;
  if (single) return ["Final", "Semifinal", "Cuartos de final", "Octavos de final"][fromEnd] ?? `Ronda ${round}`;
  return fromEnd === 0 ? "Final de ganadores" : `Ronda ${round}`;
}
const lbLabel = (round: number, rounds: number) => (round === rounds ? "Final de perdedores" : `Ronda ${round} de perdedores`);

function buildBracket(seeds: number[], double: boolean, thirdPlace: boolean, gfReset: boolean): Bracket {
  const n = seeds.length;
  let size = 1;
  while (size < n) size *= 2;
  const k = Math.log2(size);
  const protos: Proto[] = [];
  const push = (p: Proto) => (protos.push(p), protos.length - 1);
  const w = (i: number): Slot => ({ kind: "WINNER_OF", matchId: i });
  const l = (i: number): Slot => ({ kind: "LOSER_OF", matchId: i });
  const third = !double && thirdPlace && k >= 2;
  const reset = double && gfReset;
  const order = standardSeedOrder(size);
  const seedSlot = (s: number): Slot => (s <= n ? { kind: "SEED", seed: s } : { kind: "BYE" });
  const wb: number[][] = Array.from({ length: k + 1 }, () => []);
  for (let p = 0; p < order.length / 2; p++)
    wb[1].push(push({ side: "WINNERS", round: 1, position: p, slot1: seedSlot(order[2 * p]), slot2: seedSlot(order[2 * p + 1]), label: wbLabel(!double, 1, k) }));
  const lbRounds = 2 * k - 2;
  const lb: number[][] = Array.from({ length: Math.max(lbRounds, 0) + 1 }, () => []);
  for (let r = 2; r <= k; r++) {
    const count = size >> r;
    if (third && r === k) {
      const sf = wb[k - 1];
      push({ side: "THIRD_PLACE", round: 1, position: 0, slot1: l(sf[0]), slot2: l(sf[1]), label: "Tercer lugar" });
    }
    for (let p = 0; p < count; p++) {
      const prev = wb[r - 1];
      wb[r].push(push({ side: "WINNERS", round: r, position: p, slot1: w(prev[2 * p]), slot2: w(prev[2 * p + 1]), label: wbLabel(!double, r, k) }));
    }
    if (double) {
      let lr = 2 * r - 3;
      for (let p = 0; p < count; p++) {
        const [s1, s2] = lr === 1 ? [l(wb[1][2 * p]), l(wb[1][2 * p + 1])] : [w(lb[lr - 1][2 * p]), w(lb[lr - 1][2 * p + 1])];
        lb[lr].push(push({ side: "LOSERS", round: lr, position: p, slot1: s1, slot2: s2, label: lbLabel(lr, lbRounds) }));
      }
      lr = 2 * r - 2;
      for (let p = 0; p < count; p++)
        lb[lr].push(push({ side: "LOSERS", round: lr, position: p, slot1: w(lb[lr - 1][p]), slot2: l(wb[r][count - 1 - p]), label: lbLabel(lr, lbRounds) }));
    }
  }
  if (double) {
    const gf = push({ side: "GRAND_FINAL", round: 1, position: 0, slot1: w(wb[k][0]), slot2: w(lb[lbRounds][0]), label: "Gran final" });
    if (reset) push({ side: "GRAND_FINAL_RESET", round: 1, position: 0, slot1: l(gf), slot2: w(gf), label: "Gran final (reset)" });
  }
  // simplificar
  const isBye = (s: Slot) => s.kind === "BYE";
  const hasBye = (p: Proto) => isBye(p.slot1) || isBye(p.slot2);
  const removed = protos.map(() => false);
  for (let changed = true; changed; ) {
    changed = false;
    protos.forEach((p, i) => {
      if (removed[i]) return;
      for (const which of ["slot1", "slot2"] as const) {
        const s = p[which];
        const becomes = s.kind === "WINNER_OF" ? removed[s.matchId] : s.kind === "LOSER_OF" ? removed[s.matchId] || hasBye(protos[s.matchId]) : false;
        if (becomes) {
          p[which] = { kind: "BYE" };
          changed = true;
        }
      }
      if (isBye(p.slot1) && isBye(p.slot2)) {
        removed[i] = true;
        changed = true;
      }
    });
  }
  const newId: number[] = [];
  let next = 1;
  removed.forEach((r, i) => (newId[i] = r ? 0 : next++));
  const remap = (s: Slot): Slot => (s.kind === "WINNER_OF" || s.kind === "LOSER_OF" ? { ...s, matchId: newId[s.matchId] } : s);
  const matches: BracketMatch[] = protos
    .map((p, i) => ({ p, i }))
    .filter(({ i }) => !removed[i])
    .map(({ p, i }) => ({ id: newId[i], side: p.side, round: p.round, position: p.position, slot1: remap(p.slot1), slot2: remap(p.slot2), p1: null, p2: null, result: "PENDING", games: null, label: p.label }));
  const b: Bracket = { format: double ? "DOUBLE" : "SINGLE", seeds, matches, thirdPlaceMatch: third, grandFinalReset: reset };
  resolveBracket(b);
  return b;
}

type Val = undefined | null | number; // desconocido | vacío | jugador
const byId = (b: Bracket, id: number) => b.matches.find((m) => m.id === id);
function outcome(m: BracketMatch): [Val, Val] {
  if (m.result === "P1_WIN") return [m.p1, m.p2];
  if (m.result === "P2_WIN") return [m.p2, m.p1];
  if (m.result === "BYE") return [m.p1 ?? m.p2, null];
  return [undefined, undefined];
}
function slotVal(b: Bracket, s: Slot): Val {
  if (s.kind === "SEED") return b.seeds[s.seed - 1];
  if (s.kind === "BYE") return null;
  const m = byId(b, s.matchId);
  if (!m) return undefined;
  return outcome(m)[s.kind === "WINNER_OF" ? 0 : 1];
}
function resolveBracket(b: Bracket) {
  for (const m of b.matches) {
    if (m.result !== "PENDING") continue;
    if (m.side === "GRAND_FINAL_RESET") {
      const gfId = m.slot1.kind === "LOSER_OF" ? m.slot1.matchId : -1;
      if (byId(b, gfId)?.result === "P1_WIN") {
        m.p1 = null;
        m.p2 = null;
        m.result = "BYE";
        continue;
      }
    }
    const v1 = slotVal(b, m.slot1);
    const v2 = slotVal(b, m.slot2);
    m.p1 = typeof v1 === "number" ? v1 : null;
    m.p2 = typeof v2 === "number" ? v2 : null;
    if (v1 !== undefined && v2 !== undefined && (v1 === null || v2 === null)) m.result = "BYE";
  }
}
function descendants(b: Bracket, id: number): BracketMatch[] {
  const out: BracketMatch[] = [];
  const queue = [id];
  const seen = new Set<number>();
  while (queue.length) {
    const cur = queue.shift()!;
    for (const m of b.matches) {
      const refs = [m.slot1, m.slot2].some((s) => (s.kind === "WINNER_OF" || s.kind === "LOSER_OF") && s.matchId === cur);
      if (refs && !seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
        queue.push(m.id);
      }
    }
  }
  return out;
}
function reportBracket(b: Bracket, matchId: number, result: MatchResult, games: GameScore | null): string | null {
  if (result !== "P1_WIN" && result !== "P2_WIN") return "En eliminación solo se admite victoria de un jugador";
  if (games && (result === "P1_WIN" ? games.p1 <= games.p2 : games.p2 <= games.p1)) return "El marcador no coincide con el ganador";
  const m = byId(b, matchId);
  if (!m) return `No existe la partida ${matchId}`;
  if (m.result === "BYE") return `La partida ${matchId} se resolvió automáticamente (BYE)`;
  if (m.p1 === null || m.p2 === null) return `La partida ${matchId} aún no tiene a sus dos jugadores`;
  if (m.result !== "PENDING") {
    const desc = descendants(b, matchId);
    const played = desc.find((d) => d.result === "P1_WIN" || d.result === "P2_WIN");
    if (played) return `No se puede corregir la partida ${matchId}: ya se jugó la partida ${played.id}`;
    for (const d of desc) Object.assign(d, { result: "PENDING", games: null, p1: null, p2: null });
  }
  m.result = result;
  m.games = games;
  resolveBracket(b);
  return null;
}
const playable = (b: Bracket) => b.matches.filter((m) => m.result === "PENDING" && m.p1 !== null && m.p2 !== null);
const bracketComplete = (b: Bracket) => b.matches.length > 0 && b.matches.every((m) => m.result !== "PENDING");

function placements(b: Bracket): Map<number, number | null> {
  const real = new Map<string, number>();
  for (const m of b.matches)
    if (m.slot1.kind !== "BYE" && m.slot2.kind !== "BYE") real.set(`${m.side}:${m.round}`, (real.get(`${m.side}:${m.round}`) ?? 0) + 1);
  const realAfter = (side: BracketSide, round: number) => {
    let s = 0;
    for (const [key, c] of real) {
      const [sd, r] = key.split(":");
      if (sd === side && Number(r) > round) s += c;
    }
    return s;
  };
  const wbRounds = Math.max(0, ...b.matches.filter((m) => m.side === "WINNERS").map((m) => m.round));
  const hasReset = b.matches.some((m) => m.side === "GRAND_FINAL_RESET");
  const rank = new Map<number, number>();
  for (const m of b.matches) {
    let winner: number;
    let loser: number;
    if (m.result === "P1_WIN" && m.p1 !== null && m.p2 !== null) [winner, loser] = [m.p1, m.p2];
    else if (m.result === "P2_WIN" && m.p1 !== null && m.p2 !== null) [winner, loser] = [m.p2, m.p1];
    else {
      if (m.result === "BYE" && m.side === "THIRD_PLACE") {
        const wv = m.p1 ?? m.p2;
        if (wv !== null) rank.set(wv, 3);
      }
      continue;
    }
    if (b.format === "SINGLE" && m.side === "WINNERS") {
      if (m.round === wbRounds) {
        rank.set(winner, 1);
        rank.set(loser, 2);
      } else if (!(b.thirdPlaceMatch && m.round + 1 === wbRounds)) rank.set(loser, 2 + realAfter("WINNERS", m.round));
    } else if (m.side === "LOSERS") rank.set(loser, 3 + realAfter("LOSERS", m.round));
    else if (m.side === "THIRD_PLACE") {
      rank.set(winner, 3);
      rank.set(loser, 4);
    } else if (m.side === "GRAND_FINAL") {
      if (m.result === "P1_WIN" || !hasReset) {
        rank.set(winner, 1);
        rank.set(loser, 2);
      }
    } else if (m.side === "GRAND_FINAL_RESET") {
      rank.set(winner, 1);
      rank.set(loser, 2);
    }
  }
  return new Map(b.seeds.map((p) => [p, rank.get(p) ?? null]));
}

/** Los retirados pierden sus partidas jugables del bracket (se resuelven conforme lleguen). */
function autoResolveDrops(t: TTour, b: Bracket) {
  const dropped = new Set(t.regs.filter((r) => r.droppedAfterRound !== null).map((r) => r.id));
  for (let guard = 0; guard < 200; guard++) {
    const m = playable(b).find((x) => dropped.has(x.p1!) || dropped.has(x.p2!));
    if (!m) return;
    reportBracket(b, m.id, dropped.has(m.p1!) ? "P2_WIN" : "P1_WIN", null);
  }
}

// ---------------------------------------------------------------------------
// Suizo, clasificación y todos contra todos (aproximados)
// ---------------------------------------------------------------------------

const isActiveIn = (r: TReg, round: number) => round >= r.joinedRound && (r.droppedAfterRound === null || round <= r.droppedAfterRound);
const regName = (r: TReg) => {
  const c = mockLedger.customer(r.customerId);
  return c?.nickname ?? c?.name ?? `#${r.customerId}`;
};

type Row = StandingView & { opps: number[]; sortName: string };

function computeStandings(t: TTour, phase: TPhase): Row[] {
  const { scoring, tiebreak } = t.config;
  const rounds = (phase.rounds ?? []).map((r) => ({ ...r, matches: r.matches.filter((m) => m.result !== "PENDING") }));
  const anyGames = rounds.some((r) => r.matches.some((m) => m.games));
  const rows = new Map<number, Row & { gw_w: number; gw_d: number; gw_t: number; byesCount: number }>();
  for (const r of t.regs) {
    rows.set(r.id, {
      playerId: r.id, rank: 0, points: 0, wins: 0, losses: 0, draws: 0, byes: 0, roundsPlayed: 0, mw: 0, omw: 0, oomw: 0, gw: null, ogw: null,
      lossRoundSquares: 0, dropped: r.droppedAfterRound !== null, displayName: regName(r), customerId: r.customerId, opps: [], sortName: regName(r).toLowerCase(),
      gw_w: 0, gw_d: 0, gw_t: 0, byesCount: 0,
    });
  }
  for (const rd of rounds) {
    const seen = new Set<number>();
    for (const m of rd.matches) {
      const a = rows.get(m.p1);
      const b = m.p2 !== null ? rows.get(m.p2) : undefined;
      if (!a) continue;
      seen.add(m.p1);
      if (m.p2 !== null) seen.add(m.p2);
      a.roundsPlayed++;
      if (b) b.roundsPlayed++;
      const g = m.games;
      if (m.result === "BYE") {
        a.byes++;
        a.points += scoring.win;
        if (anyGames) (a.gw_w += 2), (a.gw_t += 2);
        continue;
      }
      if (!b) continue;
      a.opps.push(b.playerId);
      b.opps.push(a.playerId);
      if (g) {
        a.gw_w += g.p1; b.gw_w += g.p2; a.gw_d += g.draws; b.gw_d += g.draws;
        a.gw_t += g.p1 + g.p2 + g.draws; b.gw_t += g.p1 + g.p2 + g.draws;
      }
      const lose = (x: typeof a) => {
        x.losses++;
        x.points += scoring.loss;
        x.lossRoundSquares += rd.number * rd.number;
      };
      const win = (x: typeof a) => {
        x.wins++;
        x.points += scoring.win;
      };
      if (m.result === "P1_WIN") (win(a), lose(b));
      else if (m.result === "P2_WIN") (win(b), lose(a));
      else if (m.result === "DRAW") {
        a.draws++; b.draws++; a.points += scoring.draw; b.points += scoring.draw;
      } else if (m.result === "DOUBLE_LOSS") (lose(a), lose(b));
    }
    // Rondas antes de inscribirse: derrota sin oponente.
    for (const r of t.regs)
      if (!seen.has(r.id) && r.joinedRound > rd.number) {
        const x = rows.get(r.id)!;
        x.losses++;
        x.roundsPlayed++;
        x.lossRoundSquares += rd.number * rd.number;
      }
  }
  const floor = tiebreak.mwFloor ?? 0;
  const cap = tiebreak.mwCap ?? 1;
  for (const x of rows.values()) {
    let mw: number;
    if (tiebreak.mwMode === "POKEMON_WINS") {
      const played = x.roundsPlayed - x.byes;
      mw = played > 0 ? (x.wins + 0.5 * x.draws) / played : 0;
    } else mw = x.roundsPlayed > 0 ? x.points / (scoring.win * x.roundsPlayed) : 0;
    let c = cap;
    if (x.dropped && tiebreak.droppedMwCap !== null) c = Math.min(c, tiebreak.droppedMwCap);
    x.mw = Math.min(c, Math.max(floor, mw));
    x.gw = anyGames && x.gw_t > 0 ? (x.gw_w + x.gw_d / 3) / x.gw_t : anyGames ? 0 : null;
  }
  const avg = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const r10 = (v: number) => (tiebreak.roundToTenthPercent ? Math.round(v * 1000) / 1000 : v);
  for (const x of rows.values()) x.omw = r10(avg(x.opps.map((o) => rows.get(o)!.mw)));
  for (const x of rows.values()) {
    x.oomw = r10(avg(x.opps.map((o) => rows.get(o)!.omw)));
    x.ogw = anyGames ? avg(x.opps.map((o) => Math.max(floor, rows.get(o)!.gw ?? 0))) : null;
  }
  const keys = (x: Row): number[] => [
    x.points,
    ...tiebreak.order.map((tb) =>
      tb === "OMW" ? x.omw : tb === "OOMW" ? x.oomw : tb === "GW" ? (x.gw ?? 0) : tb === "OGW" ? (x.ogw ?? 0) : tb === "LOSS_ROUND_SQUARES" ? x.lossRoundSquares : 0,
    ),
  ];
  const cmp = (a: Row, b: Row) => {
    const ka = keys(a);
    const kb = keys(b);
    for (let i = 0; i < ka.length; i++) if (Math.abs(ka[i] - kb[i]) > 1e-9) return kb[i] - ka[i];
    return 0;
  };
  // Solo cuentan quienes ya están inscritos en alguna ronda jugada (o todos si no hay rondas).
  const list = [...rows.values()].sort((a, b) => cmp(a, b) || a.sortName.localeCompare(b.sortName) || a.playerId - b.playerId);
  if (t.demoTie && list.length > (t.config.topCut ?? 4)) {
    const cut = t.config.topCut ?? 4;
    const src = list[cut - 1];
    const dst = list[cut];
    Object.assign(dst, { points: src.points, omw: src.omw, oomw: src.oomw, gw: src.gw, ogw: src.ogw, lossRoundSquares: src.lossRoundSquares, wins: src.wins, losses: src.losses, draws: src.draws });
  }
  list.forEach((x, i) => {
    x.rank = i > 0 && cmp(list[i - 1], x) === 0 ? list[i - 1].rank : i + 1;
  });
  return list;
}

function pairSwiss(t: TTour, phase: TPhase): TRound {
  const rounds = phase.rounds ?? [];
  const n = rounds.length + 1;
  const active = t.regs.filter((r) => isActiveIn(r, n));
  const standings = computeStandings(t, phase);
  const pts = new Map(standings.map((s) => [s.playerId, s.points]));
  const played = new Set<string>();
  const hadBye = new Set<number>();
  for (const r of rounds)
    for (const m of r.matches) {
      if (m.p2 === null) hadBye.add(m.p1);
      else played.add(`${Math.min(m.p1, m.p2)}-${Math.max(m.p1, m.p2)}`);
    }
  const warnings: EngineWarning[] = [];
  let order = n === 1 ? shuffle(active.map((r) => r.id)) : shuffle(active.map((r) => r.id)).sort((a, b) => (pts.get(b) ?? 0) - (pts.get(a) ?? 0));
  let bye: number | null = null;
  if (order.length % 2 === 1) {
    // BYE al de menor puntaje que no haya tenido uno.
    const cand = [...order].reverse().find((id) => !hadBye.has(id)) ?? order[order.length - 1];
    if (hadBye.has(cand)) warnings.push({ kind: "REPEATED_BYE", player: cand });
    bye = cand;
    order = order.filter((id) => id !== cand);
  }
  const key = (a: number, b: number) => `${Math.min(a, b)}-${Math.max(a, b)}`;
  const pairs: [number, number][] = [];
  const solve = (rest: number[], allowRematch: boolean): boolean => {
    if (rest.length === 0) return true;
    const [first, ...others] = rest;
    for (let i = 0; i < others.length; i++) {
      if (!allowRematch && played.has(key(first, others[i]))) continue;
      pairs.push([first, others[i]]);
      if (solve(others.filter((_, j) => j !== i), allowRematch)) return true;
      pairs.pop();
    }
    return false;
  };
  let budget = 0;
  const limited = (rest: number[]) => {
    budget = 0;
    const inner = (r: number[]): boolean => {
      if (++budget > 20000) return false;
      if (r.length === 0) return true;
      const [first, ...others] = r;
      for (let i = 0; i < others.length; i++) {
        if (played.has(key(first, others[i]))) continue;
        pairs.push([first, others[i]]);
        if (inner(others.filter((_, j) => j !== i))) return true;
        pairs.pop();
      }
      return false;
    };
    return inner(rest);
  };
  if (!limited(order)) {
    pairs.length = 0;
    solve(order, true);
    for (const [a, b] of pairs) if (played.has(key(a, b))) warnings.push({ kind: "FORCED_REMATCH", p1: a, p2: b });
  }
  const sorted = pairs
    .map(([a, b]) => ((pts.get(b) ?? 0) > (pts.get(a) ?? 0) ? [b, a] : [a, b]) as [number, number])
    .sort((x, y) => (pts.get(y[0])! + pts.get(y[1])!) - (pts.get(x[0])! + pts.get(x[1])!));
  const matches: TMatch[] = sorted.map(([a, b], i) => ({ id: nextMatchId++, table: i + 1, p1: a, p2: b, result: "PENDING", games: null, updatedAt: nowIso() }));
  // Mesas fijas (si no chocan).
  for (const r of active.filter((x) => x.fixedTable)) {
    const m = matches.find((x) => x.p1 === r.id || x.p2 === r.id);
    if (!m) continue;
    const other = matches.find((x) => x.table === r.fixedTable && x !== m);
    if (other) [other.table, m.table] = [m.table, other.table];
    else m.table = r.fixedTable!;
  }
  matches.sort((a, b) => a.table - b.table);
  if (bye !== null) matches.push({ id: nextMatchId++, table: 0, p1: bye, p2: null, result: "BYE", games: null, updatedAt: nowIso() });
  return { id: nextRoundId++, number: n, warnings, timer: t.config.roundMinutes ? { durationSec: t.config.roundMinutes * 60, startedAt: null, accumulated: 0 } : null, matches };
}

function roundRobin(t: TTour): TRound[] {
  const ids: (number | null)[] = shuffle(t.regs.filter((r) => r.droppedAfterRound === null).map((r) => r.id));
  if (ids.length % 2 === 1) ids.push(null);
  const n = ids.length;
  const out: TRound[] = [];
  let arr = [...ids];
  for (let r = 0; r < n - 1; r++) {
    const matches: TMatch[] = [];
    let table = 1;
    for (let i = 0; i < n / 2; i++) {
      const a = arr[i];
      const b = arr[n - 1 - i];
      if (a === null && b === null) continue;
      if (a === null || b === null) matches.push({ id: nextMatchId++, table: 0, p1: (a ?? b)!, p2: null, result: "BYE", games: null, updatedAt: nowIso() });
      else matches.push({ id: nextMatchId++, table: table++, p1: a, p2: b, result: "PENDING", games: null, updatedAt: nowIso() });
    }
    matches.sort((x, y) => (x.table || 999) - (y.table || 999));
    out.push({ id: nextRoundId++, number: r + 1, warnings: [], timer: t.config.roundMinutes ? { durationSec: t.config.roundMinutes * 60, startedAt: null, accumulated: 0 } : null, matches });
    arr = [arr[0], arr[n - 1], ...arr.slice(1, n - 1)];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Vistas
// ---------------------------------------------------------------------------

function timerView(tm: TRound["timer"]): TimerState | null {
  if (!tm) return null;
  const elapsed = tm.accumulated + (tm.startedAt !== null ? (Date.now() - tm.startedAt) / 1000 : 0);
  return {
    durationSec: tm.durationSec,
    running: tm.startedAt !== null,
    endsAt: tm.startedAt !== null ? new Date(tm.startedAt + (tm.durationSec - tm.accumulated) * 1000).toISOString() : null,
    remainingSec: Math.round(tm.durationSec - elapsed),
  };
}
const roundComplete = (r: TRound) => r.matches.every((m) => m.result !== "PENDING");
function roundView(r: TRound): RoundView {
  return { id: r.id, number: r.number, complete: roundComplete(r), timer: timerView(r.timer), warnings: r.warnings, matches: r.matches.map((m) => ({ ...m })) };
}

const swissOf = (t: TTour) => t.phases.find((p) => p.type === "SWISS" || p.type === "ROUND_ROBIN") ?? null;
const elimOf = (t: TTour) => [...t.phases].filter((p) => p.type === "SINGLE_ELIM" || p.type === "DOUBLE_ELIM").sort((a, b) => b.order - a.order)[0] ?? null;
const activePhaseOf = (t: TTour) => [...t.phases].sort((a, b) => b.order - a.order).find((p) => p.status === "RUNNING") ?? null;
/** Ronda actual: la última emparejada. */
const currentRoundOf = (p: TPhase | null) => (p?.rounds?.length ? p.rounds[p.rounds.length - 1] : null);
/** Ronda abierta: la primera incompleta o la última. */
const openRoundOf = (p: TPhase | null) => p?.rounds?.find((r) => !roundComplete(r)) ?? currentRoundOf(p);

function summaryOf(t: TTour, games: Game[]): TournamentSummary {
  const g = games.find((x) => x.id === t.gameId)!;
  const ph = activePhaseOf(t) ?? [...t.phases].sort((a, b) => b.order - a.order)[0] ?? null;
  const sw = swissOf(t);
  const cur = sw?.type === "ROUND_ROBIN" ? openRoundOf(sw) : currentRoundOf(sw);
  const winner = t.status === "FINISHED" ? t.regs.find((r) => r.finalPosition === 1) : undefined;
  return {
    id: t.id,
    name: t.name,
    gameId: t.gameId,
    gameName: g.name,
    gameColor: g.color,
    format: t.config.format,
    status: t.status,
    scheduledAt: t.scheduledAt,
    playersCount: t.regs.length,
    activePlayersCount: t.regs.filter((r) => r.droppedAfterRound === null).length,
    entryFee: t.config.entryFee,
    maxPlayers: t.config.maxPlayers,
    currentPhase: ph?.type ?? null,
    currentRound: cur?.number ?? null,
    totalRounds: sw ? (t.config.rounds ?? sw.rounds?.length ?? null) : t.config.format === "SWISS" || t.config.format === "SWISS_TOP" || t.config.format === "ROUND_ROBIN" ? t.config.rounds : null,
    winner: winner ? { registrationId: winner.id, name: regName(winner) } : null,
    createdAt: t.createdAt,
    startedAt: t.startedAt,
    finishedAt: t.finishedAt,
  };
}

function regView(r: TReg, t?: TTour): Registration {
  const c = mockLedger.customer(r.customerId)!;
  const counts = !!t && t.status === "FINISHED" && t.config.countsForRanking !== false;
  return {
    id: r.id,
    customerId: r.customerId,
    name: c.name,
    nickname: c.nickname,
    displayName: c.nickname ?? c.name,
    hasPhoto: c.hasPhoto,
    photoVersion: c.photoVersion,
    deck: r.deck,
    joinedRound: r.joinedRound,
    droppedAfterRound: r.droppedAfterRound,
    fixedTable: r.fixedTable,
    exempt: r.exempt,
    paymentMethod: r.payment,
    amountPaid: r.paid,
    feeOperationId: r.feeOpId,
    feeRefunded: r.feeOpId !== null && mockLedger.isReversed(r.feeOpId),
    finalPosition: r.finalPosition,
    prize: r.prize,
    rankingPoints: counts ? regPoints(t!.id, r.id) : null,
    createdAt: r.createdAt,
  };
}

/** Récord de una inscripción en todas las fases (el BYE cuenta como victoria). */
function regRecord(t: TTour, r: TReg) {
  let w = 0, l = 0, d = 0;
  for (const p of t.phases) {
    for (const rd of p.rounds ?? [])
      for (const m of rd.matches) {
        if (m.p1 !== r.id && m.p2 !== r.id) continue;
        const one = m.p1 === r.id;
        if (m.result === "BYE" || (m.result === "P1_WIN" && one) || (m.result === "P2_WIN" && !one)) w++;
        else if (m.result === "DRAW") d++;
        else if (m.result !== "PENDING") l++;
      }
    for (const m of p.bracket?.matches ?? []) {
      if ((m.p1 !== r.id && m.p2 !== r.id) || m.result === "PENDING") continue;
      if (m.result === "BYE" || (m.result === "P1_WIN") === (m.p1 === r.id)) w++;
      else l++;
    }
  }
  return { w, l, d };
}

/** Vista del torneo para el mock del ranking. */
function rankTour(t: TTour): RankTour {
  return {
    id: t.id, name: t.name, gameId: t.gameId, status: t.status, date: t.startedAt ?? t.scheduledAt,
    countsForRanking: t.config.countsForRanking !== false, multiplier: t.config.pointsMultiplier || 1,
    regs: t.regs.map((r) => {
      const rec = regRecord(t, r);
      return { regId: r.id, customerId: r.customerId, finalPosition: r.finalPosition, wins: rec.w, draws: rec.d, losses: rec.l };
    }),
  };
}

function actionsOf(t: TTour, isAdmin: boolean): TournamentDetail["actions"] {
  const a: TournamentDetail["actions"] = {
    canEditConfig: false, canRegister: false, canStart: false, canNextRound: false, canUndoRound: false,
    canStartTopCut: false, canFinish: false, canReopen: false, canCancel: false, reason: null,
  };
  const active = t.regs.filter((r) => r.droppedAfterRound === null).length;
  const full = t.config.maxPlayers !== null && t.regs.length >= t.config.maxPlayers;
  if (t.status === "REGISTRATION") {
    const min = t.config.format === "DOUBLE_ELIM" ? 3 : 2;
    a.canEditConfig = true;
    a.canRegister = !full;
    a.canStart = active >= min;
    a.canCancel = isAdmin;
    if (!a.canStart) a.reason = `Se necesitan al menos ${min} jugadores para iniciar`;
    return a;
  }
  if (t.status === "RUNNING") {
    a.canEditConfig = true;
    a.canCancel = isAdmin;
    const ph = activePhaseOf(t);
    const sw = swissOf(t);
    if (ph && (ph.type === "SWISS" || ph.type === "ROUND_ROBIN")) {
      const pending = (ph.rounds ?? []).reduce((acc, r) => acc + r.matches.filter((m) => m.result === "PENDING").length, 0);
      const cur = currentRoundOf(ph)!;
      const total = t.config.rounds ?? 0;
      const curPending = cur.matches.filter((m) => m.result === "PENDING").length;
      a.canUndoRound = ph.type === "SWISS" && (ph.rounds?.length ?? 0) >= 2;
      a.canRegister = t.config.lateRegistration && ph.type === "SWISS" && !full && (t.config.lateRegistrationUntilRound === null || cur.number <= t.config.lateRegistrationUntilRound);
      if (ph.type === "SWISS" && cur.number < total) {
        a.canNextRound = curPending === 0;
        if (!a.canNextRound) a.reason = `${curPending === 1 ? "Falta 1 resultado" : `Faltan ${curPending} resultados`} de la ronda ${cur.number}`;
      } else if (t.config.format === "SWISS_TOP") {
        a.canStartTopCut = pending === 0;
        if (!a.canStartTopCut) a.reason = `Faltan ${pending} ${pending === 1 ? "resultado" : "resultados"} para cerrar el suizo`;
      } else {
        a.canFinish = pending === 0;
        if (!a.canFinish) a.reason = `Faltan ${pending} ${pending === 1 ? "resultado" : "resultados"}`;
      }
    } else if (ph?.bracket) {
      a.canFinish = bracketComplete(ph.bracket);
      if (!a.canFinish) {
        const n = playable(ph.bracket).length;
        a.reason = n ? `Faltan partidas del bracket (${n} por jugar)` : "Faltan partidas del bracket";
      }
    }
    void sw;
    return a;
  }
  if (t.status === "FINISHED") {
    a.canReopen = isAdmin;
    a.canCancel = isAdmin;
  }
  return a;
}

function detailOf(t: TTour, ctx: MockCtx): TournamentDetail {
  return {
    tournament: { ...summaryOf(t, ctx.games), config: structuredClone(t.config), notes: t.notes, endedEarly: t.endedEarly, cancelReason: t.cancelReason, pointsTableId: tourTable(t.id) },
    registrations: t.regs.map((r) => regView(r, t)),
    phases: t.phases.map((p) => ({
      id: p.id,
      type: p.type,
      order: p.order,
      status: p.status,
      rounds: p.rounds ? p.rounds.map(roundView) : null,
      bracket: p.bracket ? structuredClone(p.bracket) : null,
    })),
    actions: actionsOf(t, ctx.me?.role === "ADMIN"),
    serverNow: nowIso(),
  };
}

// ---------------------------------------------------------------------------
// Operaciones de estado (usadas por la API y por la siembra de ejemplos)
// ---------------------------------------------------------------------------

function register(t: TTour, customerId: number, opts: { deck?: string | null; payment?: PaymentMethod; chargeFee?: boolean; fixedTable?: number | null; userId: number | null; allowNegative: boolean; at?: string }):
  | { reg: TReg }
  | { error: Response } {
  const c = mockLedger.customer(customerId);
  if (!c) return { error: err(404, "NOT_FOUND", "Cliente no encontrado") };
  if (!c.active) return { error: err(422, "VALIDATION", "El cliente está desactivado") };
  if (t.regs.some((r) => r.customerId === customerId)) return { error: err(409, "CONFLICT", `${c.nickname ?? c.name} ya está inscrito en este torneo`) };
  if (t.config.maxPlayers !== null && t.regs.length >= t.config.maxPlayers) return { error: err(409, "CONFLICT", "El torneo está lleno") };
  let joinedRound = 1;
  if (t.status === "RUNNING") {
    const sw = swissOf(t);
    const ph = activePhaseOf(t);
    if (!t.config.lateRegistration || !sw || sw.type !== "SWISS" || ph !== sw)
      return { error: err(409, "CONFLICT", "Este torneo ya no admite inscripciones tardías") };
    const cur = currentRoundOf(sw)!;
    if (t.config.lateRegistrationUntilRound !== null && cur.number > t.config.lateRegistrationUntilRound)
      return { error: err(409, "CONFLICT", `La inscripción tardía cerró en la ronda ${t.config.lateRegistrationUntilRound}`) };
    joinedRound = cur.number + 1;
  } else if (t.status !== "REGISTRATION") return { error: err(409, "CONFLICT", "El torneo no admite inscripciones") };
  let feeOpId: number | null = null;
  const fee = t.config.entryFee;
  const payment: PaymentMethod | null = fee > 0 ? (opts.payment ?? (opts.chargeFee === true ? "CREDIT" : opts.chargeFee === false ? "FREE" : "CASH")) : null;
  if (payment === "CREDIT") {
    const res = mockLedger.post(customerId, "INSCRIPCION", t.config.entryFee, `Inscripción: ${t.name}`, opts.userId, opts.allowNegative, opts.at);
    if ("insufficient" in res) return { error: err(422, "INSUFFICIENT_CREDITS", "Saldo insuficiente", res.insufficient) };
    feeOpId = res.id;
  }
  const reg: TReg = {
    id: nextRegId++, customerId, deck: opts.deck?.trim() || null, joinedRound, droppedAfterRound: null, fixedTable: opts.fixedTable ?? null,
    feeOpId, exempt: payment === "FREE", payment, paid: payment === "CASH" || payment === "CREDIT" ? fee : 0, finalPosition: null, prizeOpId: null, prize: null, createdAt: opts.at ?? nowIso(),
  };
  t.regs.push(reg);
  return { reg };
}

function start(t: TTour, seedOrder?: number[]): string | null {
  const active = t.regs.filter((r) => r.droppedAfterRound === null);
  const min = t.config.format === "DOUBLE_ELIM" ? 3 : 2;
  if (active.length < min) return `Se necesitan al menos ${min} jugadores para iniciar`;
  const f = t.config.format;
  if (f === "SWISS" || f === "SWISS_TOP") {
    if (t.config.rounds === null) t.config.rounds = suggestedRounds(active.length);
    const ph: TPhase = { id: nextPhaseId++, type: "SWISS", order: 1, status: "RUNNING", rounds: [], bracket: null };
    t.phases.push(ph);
    ph.rounds!.push(pairSwiss(t, ph));
  } else if (f === "ROUND_ROBIN") {
    const rounds = roundRobin(t);
    t.config.rounds = rounds.length;
    t.phases.push({ id: nextPhaseId++, type: "ROUND_ROBIN", order: 1, status: "RUNNING", rounds, bracket: null });
  } else {
    let seeds: number[];
    if (t.config.seeding === "MANUAL") {
      if (!seedOrder || seedOrder.length !== active.length || !active.every((r) => seedOrder.includes(r.id))) return "Falta el orden de siembra con todas las inscripciones";
      seeds = seedOrder;
    } else seeds = shuffle(active.map((r) => r.id));
    const b = buildBracket(seeds, f === "DOUBLE_ELIM", t.config.thirdPlaceMatch, t.config.grandFinalReset);
    t.phases.push({ id: nextPhaseId++, type: f === "DOUBLE_ELIM" ? "DOUBLE_ELIM" : "SINGLE_ELIM", order: 1, status: "RUNNING", rounds: null, bracket: b });
  }
  t.status = "RUNNING";
  t.startedAt = nowIso();
  return null;
}

function setMatchResult(t: TTour, m: TMatch, result: MatchResult, games: GameScore | null) {
  m.result = result;
  m.games = result === "PENDING" ? null : games;
  m.updatedAt = nowIso();
  void t;
}

function dropPlayer(t: TTour, r: TReg) {
  const ph = activePhaseOf(t);
  const sw = swissOf(t);
  const open = openRoundOf(sw);
  r.droppedAfterRound = open?.number ?? 0;
  if (ph && ph.rounds && open) {
    const m = open.matches.find((x) => x.result === "PENDING" && (x.p1 === r.id || x.p2 === r.id));
    if (m) setMatchResult(t, m, m.p1 === r.id ? "P2_WIN" : "P1_WIN", null);
  }
  if (ph?.bracket) autoResolveDrops(t, ph.bracket);
}

function topCutPreview(t: TTour) {
  const sw = swissOf(t)!;
  const rows = computeStandings(t, sw).filter((r) => !r.dropped);
  const active = rows.length;
  const cut = Math.min(t.config.topCut ?? suggestedTopCut(active), 2 ** Math.floor(Math.log2(Math.max(2, active))));
  const seeds = rows.slice(0, cut).map((r, i) => ({ seed: i + 1, registrationId: r.playerId, displayName: r.displayName, rank: r.rank }));
  let warning: EngineWarning | null = null;
  if (rows.length > cut && rows[cut - 1].rank === rows[cut].rank) {
    const rank = rows[cut - 1].rank;
    warning = { kind: "TIE_AT_CUT", rank, players: rows.filter((r) => r.rank === rank).map((r) => r.playerId) };
  }
  return { cut, seeds, warning };
}

function startTopCut(t: TTour, seedOrder?: number[]): string | null {
  const sw = swissOf(t);
  if (!sw || t.config.format !== "SWISS_TOP") return "Este torneo no tiene top cut";
  if (elimOf(t)) return "El top cut ya se inició";
  const pv = topCutPreview(t);
  let seeds = pv.seeds.map((s) => s.registrationId);
  if (seedOrder) {
    const valid = new Set(t.regs.filter((r) => r.droppedAfterRound === null).map((r) => r.id));
    if (seedOrder.length !== pv.cut || new Set(seedOrder).size !== seedOrder.length || !seedOrder.every((id) => valid.has(id)))
      return `El orden debe tener exactamente ${pv.cut} jugadores no retirados, sin repetir`;
    seeds = seedOrder;
  }
  t.config.topCut = pv.cut;
  sw.status = "DONE";
  const b = buildBracket(seeds, false, t.config.thirdPlaceMatch, false);
  t.phases.push({ id: nextPhaseId++, type: "SINGLE_ELIM", order: 2, status: "RUNNING", rounds: null, bracket: b });
  return null;
}

function finish(t: TTour, force: boolean, userId: number | null, allowNegative: boolean, at?: string): string | null {
  const acts = actionsOf(t, true);
  if (!acts.canFinish && !force) return acts.reason ?? "El torneo aún no puede finalizar";
  const sw = swissOf(t);
  const el = elimOf(t);
  const pos = new Map<number, number>();
  if (t.config.format === "SINGLE_ELIM" || t.config.format === "DOUBLE_ELIM") {
    const pl = placements(el!.bracket!);
    const defined = [...pl.values()].filter((v): v is number => v !== null);
    const next = (defined.length ? Math.max(...defined) : 0) + 1;
    for (const [id, p] of pl) pos.set(id, p ?? next);
  } else {
    const rows = sw ? computeStandings(t, sw) : [];
    for (const r of rows) pos.set(r.playerId, r.rank);
    if (t.config.format === "SWISS_TOP" && el?.bracket) {
      const cut = el.bracket.seeds.length;
      const pl = placements(el.bracket);
      const defined = [...pl.values()].filter((v): v is number => v !== null);
      const next = (defined.length ? Math.max(...defined) : 0) + 1;
      for (const r of rows) if (!pl.has(r.playerId)) pos.set(r.playerId, Math.max(r.rank, cut + 1));
      for (const [id, p] of pl) pos.set(id, p ?? next);
    }
  }
  for (const r of t.regs) {
    r.finalPosition = pos.get(r.id) ?? null;
    const prize = t.config.prizes.find((p) => r.finalPosition !== null && r.finalPosition >= p.from && r.finalPosition <= p.to);
    if (prize) {
      const res = mockLedger.post(r.customerId, "PREMIO", prize.credits, `Premio ${r.finalPosition}.º lugar: ${t.name}`, userId, allowNegative, at);
      if ("id" in res) {
        r.prizeOpId = res.id;
        r.prize = prize.credits;
      }
    }
  }
  for (const p of t.phases) p.status = "DONE";
  t.status = "FINISHED";
  t.endedEarly = force && !acts.canFinish;
  t.finishedAt = at ?? nowIso();
  awardPoints(rankTour(t), userId);
  return null;
}

// ---------------------------------------------------------------------------
// Datos de ejemplo
// ---------------------------------------------------------------------------

const DECKS: Record<number, string[]> = {
  1: ["Imperialdramon", "Blue Flare", "Royal Knights", "Jesmon", "Bloomlordmon", "Omnimon X", "Beelzemon", "Hudiemon", "Numemon", "Megidramon"],
  2: ["Charizard ex", "Gardevoir ex", "Lost Box", "Dragapult ex", "Raging Bolt", "Regidrago VSTAR", "Lugia VSTAR", "Iron Thorns"],
  3: ["Snake-Eye", "Tenpai Dragon", "Yubel", "Fiendsmith", "Labrynth", "Kashtira", "Branded", "Ryzeal"],
};

function newTour(ctx: MockCtx, p: { name: string; gameId: number; format: TournamentFormat; scheduledAt: string; config?: Partial<TournamentConfig>; notes?: string | null }): TTour {
  const g = ctx.games.find((x) => x.id === p.gameId)!;
  const t: TTour = {
    id: nextTourId++,
    name: p.name,
    gameId: p.gameId,
    status: "REGISTRATION",
    scheduledAt: p.scheduledAt,
    config: { ...defaults(g, p.format), ...p.config },
    notes: p.notes ?? null,
    endedEarly: false,
    createdAt: new Date(new Date(p.scheduledAt).getTime() - 3 * 86400_000).toISOString(),
    startedAt: null,
    finishedAt: null,
    cancelReason: null,
    regs: [],
    phases: [],
    penalties: [],
  };
  tours.push(t);
  return t;
}

function randomResult(t: TTour, m: TMatch) {
  const bo = t.config.bestOf;
  const need = Math.ceil(bo / 2);
  const roll = rnd();
  if (t.config.allowDraws && roll < 0.06) return setMatchResult(t, m, "DRAW", bo > 1 ? { p1: 1, p2: 1, draws: 0 } : null);
  if (roll < 0.08) return setMatchResult(t, m, "DOUBLE_LOSS", null);
  const p1 = roll < 0.6;
  const lost = Math.floor(rnd() * need);
  setMatchResult(t, m, p1 ? "P1_WIN" : "P2_WIN", bo > 1 ? (p1 ? { p1: need, p2: lost, draws: 0 } : { p1: lost, p2: need, draws: 0 }) : null);
}

function playBracket(t: TTour, b: Bracket, limit = Infinity) {
  let n = 0;
  for (let m = playable(b)[0]; m && n < limit; m = playable(b)[0], n++) {
    const bo = t.config.format === "SWISS_TOP" ? t.config.topBestOf : t.config.bestOf;
    const need = Math.ceil(bo / 2);
    const p1 = rnd() < 0.62;
    const lost = Math.floor(rnd() * need);
    reportBracket(b, m.id, p1 ? "P1_WIN" : "P2_WIN", bo > 1 ? (p1 ? { p1: need, p2: lost, draws: 0 } : { p1: lost, p2: need, draws: 0 }) : null);
  }
}

function seedTournaments(ctx: MockCtx) {
  const ids = mockLedger.activeCustomerIds();
  const pickPlayers = (n: number, offset = 0) => {
    const rotated = [...ids.slice(offset), ...ids.slice(0, offset)];
    return shuffle(rotated.slice(0, Math.min(n + 6, rotated.length))).slice(0, n);
  };
  const day = (d: number, h = 18, m = 0) => {
    const x = new Date();
    x.setDate(x.getDate() + d);
    x.setHours(h, m, 0, 0);
    return x.toISOString();
  };
  const regAll = (t: TTour, players: number[], at?: string) => {
    for (const c of players) {
      const deck = t.config.decklist === "NONE" ? null : DECKS[t.gameId][Math.floor(rnd() * DECKS[t.gameId].length)];
      const r = register(t, c, { deck, userId: 1, allowNegative: false, at });
      if ("error" in r) register(t, c, { deck, chargeFee: false, userId: 1, allowNegative: false, at });
    }
  };
  const playSwiss = (t: TTour, fullRounds: number, partialLast = 0) => {
    const sw = swissOf(t)!;
    for (let r = 1; r <= fullRounds; r++) {
      const cur = (sw.type === "ROUND_ROBIN" ? openRoundOf(sw) : currentRoundOf(sw))!;
      for (const m of cur.matches) if (m.result === "PENDING") randomResult(t, m);
      if (sw.type === "SWISS" && r < (t.config.rounds ?? 0)) sw.rounds!.push(pairSwiss(t, sw));
    }
    if (partialLast) {
      const cur = openRoundOf(sw)!;
      cur.matches.filter((m) => m.result === "PENDING").slice(0, partialLast).forEach((m) => randomResult(t, m));
    }
  };

  // 1. Finalizado: Suizo + Top 8 Digimon (hace 7 días)
  {
    const t = newTour(ctx, {
      name: "Digimon semanal 17 nov", gameId: 1, format: "SWISS_TOP", scheduledAt: day(-7),
      config: { entryFee: 60, topCut: 8, prizes: [{ from: 1, to: 1, credits: 500 }, { from: 2, to: 2, credits: 300 }, { from: 3, to: 4, credits: 150 }, { from: 5, to: 8, credits: 60 }] },
    });
    regAll(t, pickPlayers(20, 0), day(-7, 17, 30));
    start(t);
    playSwiss(t, t.config.rounds!);
    startTopCut(t);
    playBracket(t, elimOf(t)!.bracket!);
    t.startedAt = day(-7, 18, 10);
    finish(t, false, 1, true, day(-7, 23, 10));
  }
  // 2. Finalizado: eliminación directa Pokémon (hace 14 días)
  {
    const t = newTour(ctx, { name: "Copa Pokémon Relámpago", gameId: 2, format: "SINGLE_ELIM", scheduledAt: day(-14, 17), config: { entryFee: 40, thirdPlaceMatch: true, prizes: [{ from: 1, to: 1, credits: 250 }, { from: 2, to: 2, credits: 120 }, { from: 3, to: 3, credits: 60 }] } });
    regAll(t, pickPlayers(11, 8), day(-14, 16, 30));
    start(t);
    playBracket(t, t.phases[0].bracket!);
    t.startedAt = day(-14, 17, 10);
    finish(t, false, 1, true, day(-14, 21));
  }
  // Fase 5: más torneos finalizados (este mes y los dos anteriores) para el ranking.
  const past = (p: { name: string; gameId: number; format: TournamentFormat; d: number; players: number; offset: number; config?: Partial<TournamentConfig> }) => {
    const t = newTour(ctx, { name: p.name, gameId: p.gameId, format: p.format, scheduledAt: day(p.d, 18), config: { entryFee: 0, ...p.config } });
    regAll(t, pickPlayers(p.players, p.offset), day(p.d, 17, 30));
    start(t);
    t.startedAt = day(p.d, 18, 10);
    const sw = swissOf(t);
    if (sw) playSwiss(t, sw.type === "ROUND_ROBIN" ? (sw.rounds?.length ?? 0) : t.config.rounds!);
    if (t.config.format === "SWISS_TOP") startTopCut(t);
    const el = elimOf(t);
    if (el?.bracket) playBracket(t, el.bracket);
    finish(t, false, 1, true, day(p.d, 22, 30));
    return t;
  };
  const dom = new Date().getDate();
  // Del mes actual (solo si caben antes de hoy).
  if (dom > 3) past({ name: "Yu-Gi-Oh! Locals del mes", gameId: 3, format: "SWISS_TOP", d: -Math.min(dom - 2, 12), players: 10, offset: 6, config: { topCut: 4 } });
  if (dom > 5) past({ name: "Digimon semanal (inicio de mes)", gameId: 1, format: "SWISS", d: -(dom - 3), players: 14, offset: 1 });
  if (dom > 9) past({ name: "Pokémon Liga de Barrio", gameId: 2, format: "SWISS", d: -(dom - 7), players: 9, offset: 12, config: { pointsMultiplier: 1.5 } });
  if (dom > 2) past({ name: "Partidas casuales (no cuenta)", gameId: 1, format: "ROUND_ROBIN", d: -1 * Math.min(dom - 1, 2), players: 4, offset: 15, config: { countsForRanking: false, decklist: "NONE" } });
  // Meses anteriores.
  past({ name: "Digimon semanal (mes pasado)", gameId: 1, format: "SWISS_TOP", d: -(dom + 8), players: 16, offset: 3, config: { topCut: 8 } });
  past({ name: "Pokémon Cup del mes pasado", gameId: 2, format: "SINGLE_ELIM", d: -(dom + 12), players: 8, offset: 9 });
  past({ name: "Yu-Gi-Oh! Locals (mes pasado)", gameId: 3, format: "SWISS", d: -(dom + 15), players: 8, offset: 5 });
  past({ name: "Gran Copa Digimon", gameId: 1, format: "SWISS_TOP", d: -(dom + 40), players: 18, offset: 0, config: { topCut: 8, pointsMultiplier: 2 } });
  past({ name: "Pokémon de hace dos meses", gameId: 2, format: "SWISS", d: -(dom + 45), players: 10, offset: 11 });
  // 3. Cancelado
  {
    const t = newTour(ctx, { name: "Yu-Gi-Oh! Locals noviembre", gameId: 3, format: "SWISS", scheduledAt: day(-10, 18) });
    regAll(t, pickPlayers(3, 4));
    t.status = "CANCELLED";
    t.cancelReason = "No se juntaron suficientes jugadores";
  }
  // 4. En curso: Suizo + Top 8 Digimon, ronda 3 de 5 con resultados parciales y reloj corriendo
  {
    const t = newTour(ctx, {
      name: "Digimon semanal 24 nov", gameId: 1, format: "SWISS_TOP", scheduledAt: day(0, 17),
      config: { entryFee: 60, rounds: 5, topCut: 8, maxPlayers: 32, prizes: [{ from: 1, to: 1, credits: 600 }, { from: 2, to: 2, credits: 350 }, { from: 3, to: 4, credits: 180 }, { from: 5, to: 8, credits: 60 }] },
      notes: "Promo de BT-20 para el top 4.",
    });
    regAll(t, pickPlayers(23, 2), day(0, 16, 40));
    start(t);
    t.startedAt = day(0, 17, 10);
    playSwiss(t, 2);
    const cur = currentRoundOf(swissOf(t))!;
    cur.matches.filter((m) => m.result === "PENDING").slice(0, 7).forEach((m) => randomResult(t, m));
    cur.timer = { durationSec: 50 * 60, startedAt: Date.now() - (50 * 60 - 13 * 60 - 21) * 1000, accumulated: 0 };
    t.config.roundMinutes = 50;
    // Un retiro y una inscripción tardía.
    dropPlayer(t, t.regs[5]);
    t.penalties.push({ id: nextPenaltyId++, registrationId: t.regs[3].id, round: 2, type: "WARNING", note: "Llegó 5 minutos tarde a la ronda 2", userId: 3, createdAt: day(0, 18, 5) });
    t.penalties.push({ id: nextPenaltyId++, registrationId: t.regs[9].id, round: 3, type: "GAME_LOSS", note: "Mazo con 51 cartas en revisión", userId: 1, createdAt: day(0, 19, 2) });
  }
  // 5. En curso: Suizo + Top 4 Pokémon, suizo terminado con empate en el corte
  {
    const t = newTour(ctx, { name: "Pokémon League Cup Tepic", gameId: 2, format: "SWISS_TOP", scheduledAt: day(0, 15), config: { entryFee: 80, rounds: 4, topCut: 4, bestOf: 3, topBestOf: 3, prizes: [{ from: 1, to: 1, credits: 400 }, { from: 2, to: 2, credits: 200 }, { from: 3, to: 4, credits: 100 }] } });
    regAll(t, pickPlayers(12, 10), day(0, 14, 30));
    start(t);
    t.startedAt = day(0, 15, 10);
    playSwiss(t, 4);
    t.demoTie = true;
  }
  // 6. En curso: eliminación directa de 8 Pokémon
  {
    const t = newTour(ctx, { name: "Pokémon Express 8", gameId: 2, format: "SINGLE_ELIM", scheduledAt: day(0, 19), config: { entryFee: 30, bestOf: 3, thirdPlaceMatch: true, prizes: [{ from: 1, to: 1, credits: 160 }, { from: 2, to: 2, credits: 80 }] } });
    regAll(t, pickPlayers(8, 14));
    start(t);
    t.startedAt = day(0, 19, 5);
    playBracket(t, t.phases[0].bracket!, 3);
  }
  // 7. En curso: doble eliminación de 6 Yu-Gi-Oh!
  {
    const t = newTour(ctx, { name: "Yu-Gi-Oh! Doble Duelo", gameId: 3, format: "DOUBLE_ELIM", scheduledAt: day(0, 18, 30), config: { entryFee: 50, bestOf: 3, prizes: [{ from: 1, to: 1, credits: 200 }, { from: 2, to: 2, credits: 100 }] } });
    regAll(t, pickPlayers(6, 5));
    start(t);
    t.startedAt = day(0, 18, 40);
    playBracket(t, t.phases[0].bracket!, 4);
  }
  // 8. En curso: todos contra todos Digimon (5 jugadores)
  {
    const t = newTour(ctx, { name: "Liga interna Digimon", gameId: 1, format: "ROUND_ROBIN", scheduledAt: day(-1, 18), config: { roundMinutes: 40, decklist: "NONE" } });
    regAll(t, pickPlayers(5, 20));
    start(t);
    t.startedAt = day(-1, 18, 5);
    playSwiss(t, 2, 1);
  }
  // 9. Próximo: Suizo Digimon hoy con inscripciones abiertas
  {
    const t = newTour(ctx, { name: "Digimon nocturno 24 nov", gameId: 1, format: "SWISS", scheduledAt: day(0, 21), config: { entryFee: 50, maxPlayers: 24, prizes: [{ from: 1, to: 1, credits: 300 }, { from: 2, to: 3, credits: 100 }] } });
    regAll(t, pickPlayers(6, 12), day(0, 12));
  }
  // 10. Próximo: Yu-Gi-Oh! todos contra todos la próxima semana
  newTour(ctx, { name: "Yu-Gi-Oh! Round Robin de campeones", gameId: 3, format: "ROUND_ROBIN", scheduledAt: day(5, 17), config: { maxPlayers: 8, entryFee: 100 } });
  // 11. Próximo: Pokémon doble eliminación
  {
    const t = newTour(ctx, { name: "Pokémon semanal 29 nov", gameId: 2, format: "DOUBLE_ELIM", scheduledAt: day(5, 16), config: { entryFee: 40, seeding: "MANUAL" } });
    regAll(t, pickPlayers(4, 3), day(1, 12));
  }

  templates.push(
    { id: nextTemplateId++, name: "Digimon semanal (Suizo + Top 8)", gameId: 1, config: { ...defaults(ctx.games[0], "SWISS_TOP"), entryFee: 60, topCut: 8, roundMinutes: 35, prizes: [{ from: 1, to: 1, credits: 500 }, { from: 2, to: 2, credits: 300 }, { from: 3, to: 4, credits: 150 }] }, createdAt: day(-30), updatedAt: day(-12) },
    { id: nextTemplateId++, name: "Pokémon League Cup", gameId: 2, config: { ...defaults(ctx.games[1], "SWISS_TOP"), bestOf: 3, topBestOf: 3, roundMinutes: 50, entryFee: 80, topCut: 4 }, createdAt: day(-40), updatedAt: day(-40) },
  );
}

// ---------------------------------------------------------------------------
// Rutas
// ---------------------------------------------------------------------------

/** Fecha local YYYY-MM-DD de un ISO. */
function localDay(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const STATUS_ORDER: Record<TournamentStatus, number> = { RUNNING: 0, REGISTRATION: 1, FINISHED: 2, CANCELLED: 2 };
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function validateConfigBody(c: TournamentConfig): string | null {
  if (c.rounds !== null && (c.rounds < 1 || c.rounds > 20)) return "Las rondas deben ser de 1 a 20";
  if (c.topCut !== null && ![2, 4, 8, 16, 32].includes(c.topCut)) return "El top cut debe ser 2, 4, 8, 16 o 32";
  if (![1, 3, 5].includes(c.bestOf) || ![1, 3, 5].includes(c.topBestOf)) return "Mejor de 1, 3 o 5";
  for (const v of [c.roundMinutes, c.topRoundMinutes]) if (v !== null && (v < 5 || v > 180)) return "Los minutos deben ser de 5 a 180";
  if (!(c.scoring.win > c.scoring.draw && c.scoring.draw >= c.scoring.loss && c.scoring.loss >= 0)) return "Puntos no válidos: victoria > empate ≥ derrota ≥ 0";
  if (c.maxPlayers !== null && c.maxPlayers < 2) return "El cupo mínimo es de 2 jugadores";
  if (new Set(c.tiebreak.order).size !== c.tiebreak.order.length) return "Hay desempates repetidos";
  const ps = [...c.prizes].sort((a, b) => a.from - b.from);
  for (let i = 0; i < ps.length; i++) {
    if (ps[i].from < 1 || ps[i].to < ps[i].from || !(ps[i].credits > 0)) return "Rango de premios no válido";
    if (i > 0 && ps[i].from <= ps[i - 1].to) return "Los rangos de premios se traslapan";
  }
  return null;
}

/** Siembra perezosa de los torneos de ejemplo (también la usa el mock del ranking). */
export function ensureTournamentsSeeded(ctx: MockCtx) {
  mockLedger.ensureSeeded();
  if (!seeded) {
    seeded = true;
    seedTournaments(ctx);
  }
}
setRankingSource(() => tours.map(rankTour), ensureTournamentsSeeded);

export async function handleTournaments(method: string, url: URL, body: any, ctx: MockCtx): Promise<Response | null> {
  const path = url.pathname;
  const isTournamentPath = /^\/api\/(tournaments|tournament-templates)/.test(path) || /^\/api\/customers\/\d+\/tournaments$/.test(path);
  if (!isTournamentPath) return null;
  ensureTournamentsSeeded(ctx);
  const me = ctx.me;
  if (!me) return err(401, "UNAUTHORIZED", "Tu sesión expiró. Vuelve a iniciar sesión.");
  const isAdmin = me.role === "ADMIN";
  const allowNeg = !!ctx.settings.allowNegativeBalance;
  const sp = url.searchParams;
  const games = ctx.games;

  // Historial del cliente
  const ch = path.match(/^\/api\/customers\/(\d+)\/tournaments$/);
  if (ch && method === "GET") {
    const cid = Number(ch[1]);
    const out = tours
      .filter((t) => t.regs.some((r) => r.customerId === cid))
      .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))
      .map((t) => {
        const r = t.regs.find((x) => x.customerId === cid)!;
        let w = 0, l = 0, d = 0;
        for (const p of t.phases) {
          for (const rd of p.rounds ?? [])
            for (const m of rd.matches) {
              if (m.p1 !== r.id && m.p2 !== r.id) continue;
              const one = m.p1 === r.id;
              if (m.result === "BYE" || (m.result === "P1_WIN" && one) || (m.result === "P2_WIN" && !one)) w++;
              else if (m.result === "DRAW") d++;
              else if (m.result !== "PENDING") l++;
            }
          for (const m of p.bracket?.matches ?? []) {
            if ((m.p1 !== r.id && m.p2 !== r.id) || m.result === "PENDING" || m.result === "BYE") continue;
            if ((m.result === "P1_WIN") === (m.p1 === r.id)) w++;
            else l++;
          }
        }
        const g = games.find((x) => x.id === t.gameId)!;
        return {
          tournamentId: t.id, name: t.name, gameName: g.name, gameColor: g.color, format: t.config.format, status: t.status, scheduledAt: t.scheduledAt,
          players: t.regs.length, finalPosition: r.finalPosition, wins: w, losses: l, draws: d, prize: r.prize, dropped: r.droppedAfterRound !== null,
        };
      });
    return json(200, out);
  }

  // Plantillas
  if (path === "/api/tournament-templates") {
    if (method === "GET") return json(200, templates.map((x) => ({ ...x, gameName: games.find((g) => g.id === x.gameId)?.name ?? "?" })));
    if (method === "POST") {
      const name = String(body?.name ?? "").trim();
      if (!name) return err(422, "VALIDATION", "El nombre es obligatorio");
      const tp = { id: nextTemplateId++, name, gameId: body.gameId, config: body.config, createdAt: nowIso(), updatedAt: nowIso() };
      templates.push(tp);
      ctx.log(me.id, "TEMPLATE_SAVED", { name });
      return json(201, { ...tp, gameName: games.find((g) => g.id === tp.gameId)?.name ?? "?" });
    }
  }
  const tm = path.match(/^\/api\/tournament-templates\/(\d+)$/);
  if (tm) {
    const i = templates.findIndex((x) => x.id === Number(tm[1]));
    if (i < 0) return err(404, "NOT_FOUND", "Plantilla no encontrada");
    if (method === "DELETE") {
      templates.splice(i, 1);
      return json(204);
    }
    if (method === "PATCH") {
      Object.assign(templates[i], body, { updatedAt: nowIso() });
      return json(200, { ...templates[i], gameName: games.find((g) => g.id === templates[i].gameId)?.name ?? "?" });
    }
  }

  // Lista, defaults y alta
  if (path === "/api/tournaments" && method === "GET") {
    const statuses = (sp.get("status") ?? "").split(",").filter(Boolean);
    const gameId = sp.get("gameId") ? Number(sp.get("gameId")) : null;
    const q = norm(sp.get("q") ?? "");
    const limit = Number(sp.get("limit") ?? 50);
    const offset = Number(sp.get("offset") ?? 0);
    const from = sp.get("from") ?? "";
    const to = sp.get("to") ?? "";
    if (from && to && from > to) return err(422, "VALIDATION", "La fecha inicial no puede ser posterior a la final");
    const inRange = (iso: string) => {
      const day = localDay(iso);
      return (!from || day >= from) && (!to || day <= to);
    };
    const list = tours
      .filter((t) => (!statuses.length || statuses.includes(t.status)) && (!gameId || t.gameId === gameId) && (!q || norm(t.name).includes(q)) && inRange(t.scheduledAt))
      .sort((a, b) => {
        const o = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
        if (o) return o;
        return a.status === "REGISTRATION" || a.status === "RUNNING" ? a.scheduledAt.localeCompare(b.scheduledAt) : b.scheduledAt.localeCompare(a.scheduledAt);
      });
    return json(200, { items: list.slice(offset, offset + limit).map((t) => summaryOf(t, games)), total: list.length });
  }
  if (path === "/api/tournaments/defaults" && method === "GET") {
    const g = games.find((x) => x.id === Number(sp.get("gameId")));
    if (!g) return err(422, "VALIDATION", "Juego no válido");
    return json(200, defaults(g, (sp.get("format") as TournamentFormat) || "SWISS"));
  }
  if (path === "/api/tournaments" && method === "POST") {
    const name = String(body?.name ?? "").trim();
    if (name.length < 1 || name.length > 80) return err(422, "VALIDATION", "El nombre debe tener de 1 a 80 caracteres");
    if (!games.some((g) => g.id === body.gameId)) return err(422, "VALIDATION", "Juego no válido");
    const v = validateConfigBody(body.config);
    if (v) return err(422, "VALIDATION", v);
    const t = newTour(ctx, { name, gameId: body.gameId, format: body.config.format, scheduledAt: body.scheduledAt, config: body.config, notes: body.notes ?? null });
    t.createdAt = nowIso();
    ctx.log(me.id, "TOURNAMENT_CREATED", { id: t.id, name });
    return json(201, detailOf(t, ctx));
  }

  // Fase 7: serie semanal (misma hora local cada semana).
  if (path === "/api/tournaments/series" && method === "POST") {
    const name = String(body?.name ?? "").trim();
    if (name.length < 1 || name.length > 80) return err(422, "VALIDATION", "El nombre debe tener de 1 a 80 caracteres");
    if (!games.some((g) => g.id === body.gameId)) return err(422, "VALIDATION", "Juego no válido");
    const weeks = Number(body.repeatWeeks);
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 26) return err(422, "VALIDATION", "repeatWeeks debe ser de 1 a 26 torneos");
    const v = validateConfigBody(body.config);
    if (v) return err(422, "VALIDATION", v);
    const created: TournamentSummary[] = [];
    for (let i = 0; i < weeks; i++) {
      const d = new Date(body.scheduledAt);
      d.setDate(d.getDate() + 7 * i);
      const t = newTour(ctx, { name, gameId: body.gameId, format: body.config.format, scheduledAt: d.toISOString(), config: body.config, notes: body.notes ?? null });
      t.createdAt = nowIso();
      ctx.log(me.id, "TOURNAMENT_CREATED", { id: t.id, name, series: true });
      created.push(summaryOf(t, games));
    }
    return json(201, { created });
  }

  const m = path.match(/^\/api\/tournaments\/(\d+)(\/.*)?$/);
  if (!m) return null;
  const t = tours.find((x) => x.id === Number(m[1]));
  if (!t) return err(404, "NOT_FOUND", "Torneo no encontrado");
  const sub = m[2] ?? "";
  const ok = () => json(200, detailOf(t, ctx));
  const conflict = (msg: string) => err(409, "CONFLICT", msg);

  if (sub === "" && method === "GET") return ok();
  if (sub === "" && method === "PATCH") {
    if (t.status === "FINISHED" || t.status === "CANCELLED") return conflict("El torneo ya no se puede editar");
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name || name.length > 80) return err(422, "VALIDATION", "El nombre debe tener de 1 a 80 caracteres");
      t.name = name;
    }
    if (body.scheduledAt) t.scheduledAt = body.scheduledAt;
    if (body.notes !== undefined) t.notes = body.notes || null;
    if (body.config) {
      if (t.status === "RUNNING") {
        const allowed = ["roundMinutes", "topRoundMinutes", "timeoutResult", "prizes", "rounds", "topCut", "lateRegistration", "lateRegistrationUntilRound", "thirdPlaceMatch", "countsForRanking", "pointsMultiplier", "selfReport"];
        for (const [k, v] of Object.entries(body.config)) {
          if (JSON.stringify((t.config as Record<string, unknown>)[k]) === JSON.stringify(v)) continue;
          if (!allowed.includes(k)) return json(409, { error: { code: "CONFLICT", message: `No se puede cambiar "${k}" con el torneo en curso` } });
        }
        const cur = currentRoundOf(swissOf(t));
        if (body.config.rounds !== undefined && cur && body.config.rounds < cur.number) return conflict(`Las rondas no pueden ser menos que la ronda actual (${cur.number})`);
        if (body.config.topCut !== undefined && body.config.topCut !== t.config.topCut && elimOf(t) && t.config.format === "SWISS_TOP") return conflict("El top cut ya se inició");
      }
      const next = { ...t.config, ...body.config };
      const v = validateConfigBody(next);
      if (v) return err(422, "VALIDATION", v);
      t.config = next;
    }
    ctx.log(me.id, "TOURNAMENT_UPDATED", { id: t.id });
    return ok();
  }
  if (sub === "/start" && method === "POST") {
    if (t.status !== "REGISTRATION") return conflict("El torneo ya inició");
    const e = start(t, body?.seedOrder);
    if (e) return err(e.startsWith("Falta") ? 422 : 409, e.startsWith("Falta") ? "VALIDATION" : "CONFLICT", e);
    ctx.log(me.id, "TOURNAMENT_STARTED", { id: t.id });
    return ok();
  }
  if (sub === "/finish" && method === "POST") {
    if (t.status !== "RUNNING") return conflict("El torneo no está en curso");
    const e = finish(t, !!body?.force, me.id, true);
    if (e) return conflict(e);
    ctx.log(me.id, "TOURNAMENT_FINISHED", { id: t.id });
    return ok();
  }
  if (sub === "/reopen" && method === "POST") {
    if (!isAdmin) return err(403, "FORBIDDEN", "Solo un administrador puede reabrir torneos");
    if (t.status !== "FINISHED") return conflict("Solo se puede reabrir un torneo finalizado");
    for (const r of t.regs) {
      if (r.prizeOpId) mockLedger.reverse(r.prizeOpId, me.id, `Torneo reabierto: ${t.name}`);
      r.prizeOpId = null;
      r.prize = null;
      r.finalPosition = null;
    }
    clearPoints(t.id);
    const last = [...t.phases].sort((a, b) => b.order - a.order)[0];
    if (last) last.status = "RUNNING";
    t.status = "RUNNING";
    t.finishedAt = null;
    t.endedEarly = false;
    return ok();
  }
  if (sub === "/cancel" && method === "POST") {
    if (!isAdmin) return err(403, "FORBIDDEN", "Solo un administrador puede cancelar torneos");
    const reason = String(body?.reason ?? "").trim();
    if (reason.length < 3) return err(422, "VALIDATION", "Escribe el motivo (mínimo 3 caracteres)");
    if (t.status === "CANCELLED") return conflict("El torneo ya está cancelado");
    for (const r of t.regs) {
      if (r.feeOpId) mockLedger.reverse(r.feeOpId, me.id, `Torneo cancelado: ${t.name}`);
      if (r.prizeOpId) mockLedger.reverse(r.prizeOpId, me.id, `Torneo cancelado: ${t.name}`);
    }
    clearPoints(t.id);
    t.status = "CANCELLED";
    t.cancelReason = reason;
    for (const p of t.phases) p.status = "DONE";
    return ok();
  }

  // Inscripciones
  if (sub === "/registrations" && method === "POST") {
    const r = register(t, Number(body?.customerId), { deck: body?.deck, payment: body?.payment, chargeFee: body?.chargeFee, fixedTable: body?.fixedTable, userId: me.id, allowNegative: allowNeg });
    if ("error" in r) return r.error;
    ctx.log(me.id, "PLAYER_REGISTERED", { tournamentId: t.id, registrationId: r.reg.id });
    return json(201, regView(r.reg));
  }
  const rm = sub.match(/^\/registrations\/(\d+)(\/drop|\/undrop)?$/);
  if (rm) {
    const r = t.regs.find((x) => x.id === Number(rm[1]));
    if (!r) return err(404, "NOT_FOUND", "Inscripción no encontrada");
    if (!rm[2] && method === "PATCH") {
      if (body.deck !== undefined) r.deck = body.deck?.trim() || null;
      if (body.fixedTable !== undefined) r.fixedTable = body.fixedTable || null;
      return json(200, regView(r, t));
    }
    if (!rm[2] && method === "DELETE") {
      if (t.status !== "REGISTRATION") return conflict("Solo se puede quitar a un jugador antes de iniciar; usa Retirar");
      if (r.feeOpId) mockLedger.reverse(r.feeOpId, me.id, `Baja del torneo: ${t.name}`);
      t.regs = t.regs.filter((x) => x !== r);
      return json(204);
    }
    if (rm[2] === "/drop" && method === "POST") {
      if (t.status !== "RUNNING") return conflict("Solo se puede retirar a un jugador con el torneo en curso");
      if (r.droppedAfterRound !== null) return conflict("El jugador ya está retirado");
      dropPlayer(t, r);
      ctx.log(me.id, "PLAYER_DROPPED", { tournamentId: t.id, registrationId: r.id });
      return ok();
    }
    if (rm[2] === "/undrop" && method === "POST") {
      const cur = currentRoundOf(swissOf(t));
      if (r.droppedAfterRound === null) return conflict("El jugador no está retirado");
      if (cur && cur.number > r.droppedAfterRound) return conflict("Ya se emparejó una ronda después del retiro");
      if (elimOf(t)) return conflict("No se puede deshacer el retiro en eliminación");
      r.droppedAfterRound = null;
      return ok();
    }
  }

  // Resultados del suizo / RR
  const mm = sub.match(/^\/matches\/(\d+)$/);
  if (mm && method === "PUT") {
    const ph = swissOf(t);
    if (!ph || ph.status !== "RUNNING") return conflict("La fase ya está cerrada");
    let round: TRound | undefined;
    let match: TMatch | undefined;
    for (const r of ph.rounds ?? []) {
      const x = r.matches.find((y) => y.id === Number(mm[1]));
      if (x) {
        round = r;
        match = x;
      }
    }
    if (!match || !round) return err(404, "NOT_FOUND", "Partida no encontrada");
    const result = body?.result as MatchResult;
    if (result === "BYE" || match.result === "BYE") return err(422, "VALIDATION", "No se puede poner ni cambiar un BYE");
    if (result === "DRAW" && !t.config.allowDraws) return err(422, "VALIDATION", "Este torneo no permite empates");
    const g = body?.games as GameScore | undefined;
    if (g && t.config.bestOf > 1) {
      const need = Math.ceil(t.config.bestOf / 2);
      if ((result === "P1_WIN" && !(g.p1 > g.p2 && g.p1 <= need)) || (result === "P2_WIN" && !(g.p2 > g.p1 && g.p2 <= need)) || (result === "DRAW" && g.p1 !== g.p2))
        return err(422, "VALIDATION", "El marcador no coincide con el resultado");
    }
    const wasFinal = match.result !== "PENDING";
    setMatchResult(t, match, result, t.config.bestOf > 1 ? (g ?? null) : null);
    if (wasFinal) ctx.log(me.id, "RESULT_CORRECTED", { matchId: match.id });
    const later = ph.type === "SWISS" && (ph.rounds ?? []).some((r) => r.number > round!.number);
    return json(200, detailOf(t, ctx), later ? { "X-GG-Warning": "Las rondas siguientes ya se emparejaron con el resultado anterior" } : {});
  }
  if (sub === "/rounds/next" && method === "POST") {
    const ph = swissOf(t);
    if (!ph || ph.type !== "SWISS" || ph.status !== "RUNNING") return conflict("No hay una fase suiza en curso");
    const cur = currentRoundOf(ph)!;
    const pending = cur.matches.filter((x) => x.result === "PENDING").length;
    if (pending) return conflict(`Faltan ${pending} resultados de la ronda ${cur.number}`);
    if (cur.number >= (t.config.rounds ?? 0)) return conflict("Ya se jugaron todas las rondas del suizo");
    if (cur.timer) cur.timer.startedAt = null;
    ph.rounds!.push(pairSwiss(t, ph));
    ctx.log(me.id, "ROUND_PAIRED", { tournamentId: t.id, round: cur.number + 1 });
    return ok();
  }
  if (sub === "/rounds/last" && method === "DELETE") {
    const ph = swissOf(t);
    if (!ph || ph.type !== "SWISS" || ph.status !== "RUNNING" || (ph.rounds?.length ?? 0) < 2) return conflict("No hay una ronda que deshacer");
    const cur = currentRoundOf(ph)!;
    const hasResults = cur.matches.some((x) => x.result !== "PENDING" && x.result !== "BYE");
    if (hasResults && sp.get("force") !== "true") return conflict(`La ronda ${cur.number} ya tiene resultados`);
    ph.rounds!.pop();
    for (const r of t.regs) if (r.joinedRound > cur.number) r.joinedRound = cur.number;
    ctx.log(me.id, "ROUND_UNDONE", { tournamentId: t.id, round: cur.number });
    return ok();
  }
  const tim = sub.match(/^\/rounds\/(\d+)\/timer$/);
  if (tim && method === "PATCH") {
    const r = swissOf(t)?.rounds?.find((x) => x.id === Number(tim[1]));
    if (!r) return err(404, "NOT_FOUND", "Ronda no encontrada");
    if (!r.timer) r.timer = { durationSec: (t.config.roundMinutes ?? 30) * 60, startedAt: null, accumulated: 0 };
    const tmr = r.timer;
    const now = Date.now();
    switch (body?.action) {
      case "START":
        tmr.accumulated = 0;
        tmr.startedAt = now;
        break;
      case "PAUSE":
        if (tmr.startedAt !== null) {
          tmr.accumulated += (now - tmr.startedAt) / 1000;
          tmr.startedAt = null;
        }
        break;
      case "RESUME":
        if (tmr.startedAt === null) tmr.startedAt = now;
        break;
      case "ADD":
        tmr.durationSec = Math.max(60, tmr.durationSec + Number(body.seconds ?? 0));
        break;
      case "RESET":
        tmr.durationSec = (t.config.roundMinutes ?? 30) * 60;
        tmr.accumulated = 0;
        tmr.startedAt = null;
        break;
      default:
        return err(422, "VALIDATION", "Acción no válida");
    }
    return json(200, roundView(r));
  }
  if (sub === "/standings" && method === "GET") {
    const ph = swissOf(t);
    if (!ph) return conflict("Este torneo no tiene fase de suizo ni todos contra todos");
    const rows = computeStandings(t, ph).map(({ opps: _o, sortName: _s, ...rest }) => {
      const x = rest as StandingView & Record<string, unknown>;
      delete x.gw_w;
      delete x.gw_d;
      delete x.gw_t;
      delete x.byesCount;
      return x;
    });
    const tie = t.config.format === "SWISS_TOP" ? topCutPreview(t).warning : null;
    return json(200, { phaseId: ph.id, rows, tieAtCut: tie });
  }

  // Eliminación
  const bm = sub.match(/^\/bracket\/matches\/(\d+)$/);
  if (bm && method === "PUT") {
    const ph = activePhaseOf(t);
    if (!ph?.bracket) return conflict("No hay una fase de eliminación activa");
    const e = reportBracket(ph.bracket, Number(bm[1]), body?.result, body?.games ?? null);
    if (e) return conflict(e);
    autoResolveDrops(t, ph.bracket);
    return ok();
  }
  if (sub === "/top-cut/preview" && method === "GET") {
    if (t.config.format !== "SWISS_TOP" || !swissOf(t)) return conflict("Este torneo no tiene top cut");
    return json(200, topCutPreview(t));
  }
  if (sub === "/top-cut" && method === "POST") {
    if (!actionsOf(t, true).canStartTopCut) return conflict(actionsOf(t, true).reason ?? "Aún no se puede iniciar el top cut");
    const e = startTopCut(t, body?.seedOrder);
    if (e) return conflict(e);
    ctx.log(me.id, "TOP_CUT_STARTED", { tournamentId: t.id });
    return ok();
  }

  // Penalizaciones
  if (sub === "/penalties" && method === "GET")
    return json(
      200,
      t.penalties.map((p) => ({
        id: p.id, registrationId: p.registrationId, displayName: regName(t.regs.find((r) => r.id === p.registrationId)!), round: p.round, type: p.type, note: p.note,
        userName: ctx.users.find((u) => u.id === p.userId)?.name ?? null, createdAt: p.createdAt,
      })),
    );
  if (sub === "/penalties" && method === "POST") {
    const r = t.regs.find((x) => x.id === body?.registrationId);
    if (!r) return err(422, "VALIDATION", "Jugador no válido");
    const note = String(body?.note ?? "").trim();
    if (note.length < 3 || note.length > 300) return err(422, "VALIDATION", "La nota debe tener de 3 a 300 caracteres");
    const type = body.type as PenaltyType;
    const sw = swissOf(t);
    const open = openRoundOf(sw);
    t.penalties.push({ id: nextPenaltyId++, registrationId: r.id, round: open?.number ?? null, type, note, userId: me.id, createdAt: nowIso() });
    if (type === "MATCH_LOSS" || type === "DISQUALIFICATION") {
      const ph = activePhaseOf(t);
      if (ph?.rounds && open) {
        const mt = open.matches.find((x) => x.result === "PENDING" && (x.p1 === r.id || x.p2 === r.id));
        if (mt) setMatchResult(t, mt, mt.p1 === r.id ? "P2_WIN" : "P1_WIN", null);
      }
      if (type === "DISQUALIFICATION") {
        if (r.droppedAfterRound === null) r.droppedAfterRound = open?.number ?? 0;
        if (ph?.bracket) autoResolveDrops(t, ph.bracket);
      }
    }
    ctx.log(me.id, "PENALTY_ADDED", { tournamentId: t.id, registrationId: r.id, type });
    return ok();
  }

  return null;
}

/** Bloque `tournaments` de GET /api/dashboard. */
export function dashboardTournaments(ctx: MockCtx) {
  ensureTournamentsSeeded(ctx);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return {
    running: tours.filter((t) => t.status === "RUNNING").map((t) => summaryOf(t, ctx.games)),
    upcoming: tours
      .filter((t) => t.status === "REGISTRATION" && new Date(t.scheduledAt) >= today)
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
      .slice(0, 5)
      .map((t) => summaryOf(t, ctx.games)),
  };
}

// ---------------------------------------------------------------------------
// Fase 7: estadísticas (mínimas, para la interfaz) y arquetipos
// ---------------------------------------------------------------------------

const foldDeck = (s: string) => norm(s.trim().replace(/\s+/g, " "));

export function handleStats(method: string, url: URL, ctx: MockCtx): Response | null {
  const path = url.pathname;
  const arch = path.match(/^\/api\/games\/(\d+)\/archetypes$/);
  if (!(path.startsWith("/api/stats/") || arch) || method !== "GET") return null;
  if (!ctx.me) return err(401, "UNAUTHORIZED", "Tu sesión expiró. Vuelve a iniciar sesión.");
  if (ctx.me.role === "PANTALLA") return err(403, "FORBIDDEN", "El usuario Pantalla solo puede ver las pantallas");
  ensureTournamentsSeeded(ctx);
  const sp = url.searchParams;
  const today = localDay(nowIso());
  const daysAgo = (n: number) => localDay(new Date(Date.now() - n * 86400_000).toISOString());
  const whenOf = (t: TTour) => localDay(t.startedAt ?? t.scheduledAt);

  if (arch) {
    const gameId = Number(arch[1]);
    const words = norm(sp.get("q") ?? "").split(/\s+/).filter(Boolean);
    const groups = new Map<string, { name: string; uses: number }>();
    for (const t of tours.filter((x) => x.gameId === gameId && x.status !== "CANCELLED"))
      for (const r of t.regs) {
        if (!r.deck || r.deck.length > 80 || r.deck.includes("\n")) continue;
        const key = foldDeck(r.deck);
        if (!key || !words.every((w) => key.includes(w))) continue;
        const g = groups.get(key) ?? { name: r.deck.trim().replace(/\s+/g, " "), uses: 0 };
        g.uses++;
        groups.set(key, g);
      }
    return json(200, [...groups.values()].sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name)).slice(0, 20));
  }

  if (path === "/api/stats/metagame") {
    const gameId = Number(sp.get("gameId"));
    if (!gameId) return err(422, "VALIDATION", "Falta gameId");
    const to = sp.get("to") || today;
    const from = sp.get("from") || daysAgo(89);
    if (from > to) return err(422, "VALIDATION", "La fecha inicial no puede ser posterior a la final");
    const statuses: TournamentStatus[] = sp.get("includeRunning") === "true" ? ["FINISHED", "RUNNING"] : ["FINISHED"];
    const ts = tours.filter((t) => t.gameId === gameId && statuses.includes(t.status) && whenOf(t) >= from && whenOf(t) <= to);
    const deckOf = new Map<number, string>();
    const names = new Map<string, string>();
    type Acc = { players: number; wins: number; losses: number; draws: number; tournamentWins: number; top4: number };
    const acc = new Map<string, Acc>();
    let registrations = 0;
    for (const t of ts)
      for (const r of t.regs) {
        registrations++;
        if (!r.deck?.trim()) continue;
        const key = foldDeck(r.deck);
        deckOf.set(r.id, key);
        if (!names.has(key)) names.set(key, r.deck.trim().replace(/\s+/g, " "));
        const a = acc.get(key) ?? { players: 0, wins: 0, losses: 0, draws: 0, tournamentWins: 0, top4: 0 };
        a.players++;
        if (r.finalPosition === 1) a.tournamentWins++;
        if (r.finalPosition !== null && r.finalPosition <= 4) a.top4++;
        acc.set(key, a);
      }
    const pairs = new Map<string, { a: string; b: string; wins: number; losses: number; draws: number }>();
    const tally = (p1: number, p2: number, res: "W" | "L" | "D") => {
      const flip = { W: "L", L: "W", D: "D" } as const;
      const k1 = deckOf.get(p1);
      const k2 = deckOf.get(p2);
      const add = (a: Acc | undefined, r: "W" | "L" | "D") => {
        if (!a) return;
        if (r === "W") a.wins++;
        else if (r === "L") a.losses++;
        else a.draws++;
      };
      add(k1 ? acc.get(k1) : undefined, res);
      add(k2 ? acc.get(k2) : undefined, flip[res]);
      if (!k1 || !k2 || k1 === k2) return;
      let [a, b, r] = [names.get(k1)!, names.get(k2)!, res as "W" | "L" | "D"];
      if (a > b) [a, b, r] = [b, a, flip[r]];
      const m = pairs.get(`${a}\u0000${b}`) ?? { a, b, wins: 0, losses: 0, draws: 0 };
      if (r === "W") m.wins++;
      else if (r === "L") m.losses++;
      else m.draws++;
      pairs.set(`${a}\u0000${b}`, m);
    };
    for (const t of ts)
      for (const p of t.phases) {
        for (const rd of p.rounds ?? [])
          for (const m of rd.matches) {
            if (m.p2 === null) continue;
            if (m.result === "P1_WIN") tally(m.p1, m.p2, "W");
            else if (m.result === "P2_WIN") tally(m.p1, m.p2, "L");
            else if (m.result === "DRAW") tally(m.p1, m.p2, "D");
          }
        for (const m of p.bracket?.matches ?? []) {
          if (m.p1 === null || m.p2 === null) continue;
          if (m.result === "P1_WIN") tally(m.p1, m.p2, "W");
          else if (m.result === "P2_WIN") tally(m.p1, m.p2, "L");
        }
      }
    const withDeck = deckOf.size;
    const archetypes = [...acc.entries()]
      .map(([key, a]) => {
        const games = a.wins + a.losses + a.draws;
        return { name: names.get(key)!, ...a, share: withDeck ? Math.round((a.players / withDeck) * 10000) / 10000 : 0, winRate: games ? Math.round((a.wins / games) * 10000) / 10000 : 0 };
      })
      .sort((x, y) => y.players - x.players || y.winRate - x.winRate || x.name.localeCompare(y.name));
    const matchups = [...pairs.values()].sort((x, y) => x.a.localeCompare(y.a) || x.b.localeCompare(y.b));
    return json(200, { gameId, from, to, tournaments: ts.length, registrations, withDeck, archetypes, matchups });
  }

  if (path === "/api/stats/attendance") {
    const gameId = sp.get("gameId") ? Number(sp.get("gameId")) : null;
    const to = sp.get("to") || today;
    const now = new Date();
    const from = sp.get("from") || localDay(new Date(now.getFullYear(), now.getMonth() - 11, 1).toISOString());
    if (from > to) return err(422, "VALIDATION", "La fecha inicial no puede ser posterior a la final");
    const all = tours.filter((t) => (t.status === "FINISHED" || t.status === "RUNNING") && (!gameId || t.gameId === gameId));
    const first = new Map<number, string>();
    for (const t of [...all].sort((a, b) => whenOf(a).localeCompare(whenOf(b))))
      for (const r of t.regs) if (!first.has(r.customerId)) first.set(r.customerId, whenOf(t).slice(0, 7));
    const ts = all.filter((t) => whenOf(t) >= from && whenOf(t) <= to);
    const months = new Map<string, { tournaments: number; registrations: number; players: Set<number> }>();
    for (let d = new Date(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, 1); localDay(d.toISOString()).slice(0, 7) <= to.slice(0, 7); d.setMonth(d.getMonth() + 1))
      months.set(localDay(d.toISOString()).slice(0, 7), { tournaments: 0, registrations: 0, players: new Set() });
    const weekdays = Array.from({ length: 7 }, () => ({ tournaments: 0, regs: 0 }));
    const per = new Map<number, number>();
    for (const t of ts) {
      const m = months.get(whenOf(t).slice(0, 7));
      const wd = new Date(t.startedAt ?? t.scheduledAt).getDay();
      weekdays[wd].tournaments++;
      weekdays[wd].regs += t.regs.length;
      if (m) {
        m.tournaments++;
        m.registrations += t.regs.length;
      }
      for (const r of t.regs) {
        m?.players.add(r.customerId);
        per.set(r.customerId, (per.get(r.customerId) ?? 0) + 1);
      }
    }
    const customerName = (id: number) => {
      const c = mockLedger.customer(id);
      return c ? (c.nickname ?? c.name) : `Cliente ${id}`;
    };
    return json(200, {
      from,
      to,
      gameId,
      byMonth: [...months.entries()].map(([month, m]) => ({
        month,
        tournaments: m.tournaments,
        registrations: m.registrations,
        uniquePlayers: m.players.size,
        newPlayers: [...m.players].filter((c) => first.get(c) === month).length,
      })),
      byWeekday: weekdays.map((w, weekday) => ({ weekday, tournaments: w.tournaments, avgPlayers: w.tournaments ? Math.round((w.regs / w.tournaments) * 100) / 100 : 0 })),
      topPlayers: [...per.entries()]
        .map(([customerId, n]) => ({ customerId, displayName: customerName(customerId), tournaments: n }))
        .sort((a, b) => b.tournaments - a.tournaments || a.displayName.localeCompare(b.displayName))
        .slice(0, 10),
    });
  }
  return null;
}
