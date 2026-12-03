// Fase 4 (docs/API_FASE4.md): torneos. Tipos exactos del contrato, endpoints y llaves de caché.
import type { QueryClient } from "@tanstack/react-query";
import { request, requestWithWarning } from "./client";
import { qk, qs } from "./endpoints";
import { invalidateRanking } from "./ranking";
import type { Page } from "./types";

// ---------------------------------------------------------------------------
// Tipos del contrato
// ---------------------------------------------------------------------------

export type TournamentFormat = "SWISS" | "SWISS_TOP" | "SINGLE_ELIM" | "DOUBLE_ELIM" | "ROUND_ROBIN";
export type TournamentStatus = "REGISTRATION" | "RUNNING" | "FINISHED" | "CANCELLED";
export type MatchResult = "PENDING" | "P1_WIN" | "P2_WIN" | "DRAW" | "DOUBLE_LOSS" | "BYE";
export type Tiebreaker = "OMW" | "OOMW" | "GW" | "OGW" | "HEAD_TO_HEAD" | "LOSS_ROUND_SQUARES";
export type PhaseType = "SWISS" | "ROUND_ROBIN" | "SINGLE_ELIM" | "DOUBLE_ELIM";
export type TiebreakPresetName = "BANDAI" | "POKEMON" | "KONAMI" | "MAGIC" | "CUSTOM";
export type BestOf = 1 | 3 | 5;

/** Mismo JSON que engine::TiebreakConfig. */
export type TiebreakConfig = {
  order: Tiebreaker[];
  mwMode: "MATCH_POINTS" | "POKEMON_WINS";
  mwFloor: number | null;
  mwCap: number | null;
  droppedMwCap: number | null;
  roundToTenthPercent: boolean;
  headToHead: "EXACTLY_TWO" | "ALL_PLAYED_EACH_OTHER";
};

export type PrizeRange = { from: number; to: number; credits: number };

export type TournamentConfig = {
  format: TournamentFormat;
  /** SWISS/SWISS_TOP: null = sugerido al iniciar (se fija al iniciar). */
  rounds: number | null;
  /** SWISS_TOP: 2|4|8|16|32; null = sugerido al terminar el suizo. */
  topCut: number | null;
  bestOf: BestOf;
  topBestOf: BestOf;
  roundMinutes: number | null;
  topRoundMinutes: number | null;
  timeoutResult: "DRAW" | "DOUBLE_LOSS" | "ORGANIZER";
  scoring: { win: number; draw: number; loss: number };
  allowDraws: boolean;
  tiebreakPreset: TiebreakPresetName;
  tiebreak: TiebreakConfig;
  entryFee: number;
  maxPlayers: number | null;
  lateRegistration: boolean;
  lateRegistrationUntilRound: number | null;
  prizes: PrizeRange[];
  decklist: "NONE" | "ARCHETYPE" | "LIST";
  thirdPlaceMatch: boolean;
  grandFinalReset: boolean;
  seeding: "RANDOM" | "MANUAL";
  /** Multiplica todos los puntos de ranking del torneo (fase 5); por defecto 1. */
  pointsMultiplier: number;
  /** Fase 5: si es false el torneo no genera puntos. `true` por defecto; puede faltar en configs antiguas. */
  countsForRanking: boolean;
  /** Fase 6: los jugadores pueden reportar su resultado desde el portal. `false` por defecto; puede faltar. */
  selfReport?: boolean;
  /** Si ambos jugadores reportan lo mismo se aplica sin el staff. `false` por defecto; puede faltar. */
  selfReportAutoApply?: boolean;
};

export type TournamentSummary = {
  id: number;
  name: string;
  gameId: number;
  gameName: string;
  gameColor: string;
  format: TournamentFormat;
  status: TournamentStatus;
  scheduledAt: string;
  playersCount: number;
  activePlayersCount: number;
  entryFee: number;
  maxPlayers: number | null;
  currentPhase: PhaseType | null;
  currentRound: number | null;
  totalRounds: number | null;
  winner: { registrationId: number; name: string } | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Fase 6: espejo de config.selfReport. */
  selfReport?: boolean;
};

export type Registration = {
  id: number;
  customerId: number;
  name: string;
  nickname: string | null;
  /** apodo ?? nombre */
  displayName: string;
  hasPhoto: boolean;
  photoVersion: string | null;
  deck: string | null;
  joinedRound: number;
  droppedAfterRound: number | null;
  fixedTable: number | null;
  exempt: boolean;
  /** Efectivo (por defecto), crédito de la tienda o cortesía; null si el torneo no tenía costo. */
  paymentMethod: PaymentMethod | null;
  /** Importe cobrado (efectivo o crédito). */
  amountPaid: number;
  feeOperationId: number | null;
  feeRefunded: boolean;
  finalPosition: number | null;
  prize: number | null;
  /** Fase 5: puntos de ranking de esta inscripción; null si el torneo no está FINISHED o no cuenta. */
  rankingPoints: number | null;
  createdAt: string;
};

export type TimerState = { durationSec: number; running: boolean; endsAt: string | null; remainingSec: number };

export type GameScore = { p1: number; p2: number; draws: number };

export type MatchView = {
  id: number;
  table: number;
  p1: number;
  p2: number | null;
  result: MatchResult;
  games: GameScore | null;
  updatedAt: string;
};

export type EngineWarning = {
  kind: "FORCED_REMATCH" | "REPEATED_BYE" | "TIE_AT_CUT" | "FIXED_TABLE_IGNORED";
  [k: string]: unknown;
};

export type RoundView = {
  id: number;
  number: number;
  complete: boolean;
  timer: TimerState | null;
  warnings: EngineWarning[];
  matches: MatchView[];
};

// --- Bracket: JSON de engine::elimination (MOTOR_TORNEOS.md, B.1)
export type BracketSide = "WINNERS" | "LOSERS" | "GRAND_FINAL" | "GRAND_FINAL_RESET" | "THIRD_PLACE";
export type Slot =
  | { kind: "SEED"; seed: number }
  | { kind: "WINNER_OF"; matchId: number }
  | { kind: "LOSER_OF"; matchId: number }
  | { kind: "BYE" };
export type BracketMatch = {
  id: number;
  side: BracketSide;
  round: number;
  position: number;
  slot1: Slot;
  slot2: Slot;
  p1: number | null;
  p2: number | null;
  /** Solo PENDING, P1_WIN, P2_WIN o BYE. */
  result: MatchResult;
  games: GameScore | null;
  label: string;
};
export type Bracket = {
  format: "SINGLE" | "DOUBLE";
  seeds: number[];
  matches: BracketMatch[];
  thirdPlaceMatch: boolean;
  grandFinalReset: boolean;
};

export type Phase = {
  id: number;
  type: PhaseType;
  order: number;
  status: "RUNNING" | "DONE";
  rounds: RoundView[] | null;
  bracket: Bracket | null;
  /** Fase 6: temporizador de las fases de eliminación (null en SWISS/RR). */
  timer?: TimerState | null;
};

export type TournamentActions = {
  canEditConfig: boolean;
  canRegister: boolean;
  canStart: boolean;
  canNextRound: boolean;
  canUndoRound: boolean;
  canStartTopCut: boolean;
  canFinish: boolean;
  canReopen: boolean;
  canCancel: boolean;
  reason: string | null;
};

export type TournamentFull = TournamentSummary & {
  config: TournamentConfig;
  notes: string | null;
  endedEarly: boolean;
  cancelReason: string | null;
  /** Fase 5: tabla de puntos usada (si ya se calcularon puntos). */
  pointsTableId: number | null;
};

export type TournamentDetail = {
  tournament: TournamentFull;
  registrations: Registration[];
  phases: Phase[];
  actions: TournamentActions;
  serverNow: string;
  /** Fase 6: reportes de jugadores PENDING. */
  pendingReports?: PlayerReport[];
};

// --- Fase 6: reportes de los jugadores
export type ReportMatchKind = "ROUND" | "BRACKET";
export type ReportResult = "P1_WIN" | "P2_WIN" | "DRAW";
export type PlayerReport = {
  id: number;
  matchKind: ReportMatchKind;
  matchId: string;
  table: number | null;
  round: number | null;
  registrationId: number;
  displayName: string;
  result: ReportResult;
  games: GameScore | null;
  conflict: boolean;
  /** El rival reportó exactamente lo mismo: listo para aceptar. */
  agreed?: boolean;
  createdAt: string;
  ip: string | null;
};

/** JSON de engine::StandingRow (playerId = id de inscripción). */
export type StandingRow = {
  playerId: number;
  rank: number;
  points: number;
  wins: number;
  losses: number;
  draws: number;
  byes: number;
  roundsPlayed: number;
  mw: number;
  omw: number;
  oomw: number;
  gw: number | null;
  ogw: number | null;
  lossRoundSquares: number;
  dropped: boolean;
};
export type StandingView = StandingRow & { displayName: string; customerId: number };
export type Standings = { phaseId: number; rows: StandingView[]; tieAtCut: EngineWarning | null };

export type PenaltyType = "WARNING" | "GAME_LOSS" | "MATCH_LOSS" | "DISQUALIFICATION";
export type Penalty = {
  id: number;
  registrationId: number;
  displayName: string;
  round: number | null;
  type: PenaltyType;
  note: string;
  userName: string | null;
  createdAt: string;
};

export type TopCutPreview = {
  cut: number;
  seeds: { seed: number; registrationId: number; displayName: string; rank: number }[];
  warning: EngineWarning | null;
};

export type TournamentTemplate = {
  id: number;
  name: string;
  gameId: number;
  gameName: string;
  config: TournamentConfig;
  createdAt: string;
  updatedAt: string;
};

export type CustomerTournament = {
  tournamentId: number;
  name: string;
  gameName: string;
  gameColor: string;
  format: TournamentFormat;
  status: TournamentStatus;
  scheduledAt: string;
  players: number;
  finalPosition: number | null;
  wins: number;
  losses: number;
  draws: number;
  prize: number | null;
  dropped: boolean;
};

export type DashboardTournaments = { running: TournamentSummary[]; upcoming: TournamentSummary[] };

// --- Peticiones
/** `from`/`to` (fase 7): fechas locales YYYY-MM-DD de `scheduledAt`, inclusivas. */
export type TournamentListParams = { status?: string; gameId?: number; q?: string; from?: string; to?: string; limit?: number; offset?: number };
export type CreateTournamentRequest = { name: string; gameId: number; scheduledAt: string; notes?: string; config: TournamentConfig };
/** Fase 7: `repeatWeeks` = número total de torneos (1–26), uno por semana desde `scheduledAt`. */
export type CreateSeriesRequest = CreateTournamentRequest & { repeatWeeks: number };
export const MAX_SERIES = 26;
export type UpdateTournamentRequest = Partial<{ name: string; scheduledAt: string; notes: string | null; config: Partial<TournamentConfig> }>;
export type PaymentMethod = "CASH" | "CREDIT" | "FREE";
/** `payment` por defecto es CASH (efectivo). `chargeFee` se conserva por compatibilidad: true = CREDIT, false = FREE. */
export type CreateRegistrationRequest = { customerId: number; deck?: string; payment?: PaymentMethod; chargeFee?: boolean; fixedTable?: number };
export type UpdateRegistrationRequest = Partial<{ deck: string | null; fixedTable: number | null }>;
export type ReportMatchRequest = { result: MatchResult; games?: GameScore };
export type TimerAction = "START" | "PAUSE" | "RESUME" | "ADD" | "RESET";

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

const T = "/api/tournaments";

export const tournamentsApi = {
  list: (p: TournamentListParams = {}) => request<Page<TournamentSummary>>(`${T}${qs(p)}`),
  defaults: (gameId: number, format: TournamentFormat) => request<TournamentConfig>(`${T}/defaults${qs({ gameId, format })}`),
  create: (body: CreateTournamentRequest) => request<TournamentDetail>(T, { method: "POST", body }),
  createSeries: (body: CreateSeriesRequest) => request<{ created: TournamentSummary[] }>(`${T}/series`, { method: "POST", body }),
  get: (id: number) => request<TournamentDetail>(`${T}/${id}`),
  update: (id: number, body: UpdateTournamentRequest) => request<TournamentDetail>(`${T}/${id}`, { method: "PATCH", body }),
  start: (id: number, seedOrder?: number[]) =>
    request<TournamentDetail>(`${T}/${id}/start`, { method: "POST", body: seedOrder ? { seedOrder } : {} }),
  finish: (id: number, force = false) => request<TournamentDetail>(`${T}/${id}/finish`, { method: "POST", body: { force } }),
  reopen: (id: number) => request<TournamentDetail>(`${T}/${id}/reopen`, { method: "POST" }),
  cancel: (id: number, reason: string) => request<TournamentDetail>(`${T}/${id}/cancel`, { method: "POST", body: { reason } }),

  register: (id: number, body: CreateRegistrationRequest) =>
    request<Registration>(`${T}/${id}/registrations`, { method: "POST", body }),
  updateRegistration: (id: number, regId: number, body: UpdateRegistrationRequest) =>
    request<Registration>(`${T}/${id}/registrations/${regId}`, { method: "PATCH", body }),
  unregister: (id: number, regId: number) => request<void>(`${T}/${id}/registrations/${regId}`, { method: "DELETE" }),
  drop: (id: number, regId: number) => request<TournamentDetail>(`${T}/${id}/registrations/${regId}/drop`, { method: "POST" }),
  undrop: (id: number, regId: number) => request<TournamentDetail>(`${T}/${id}/registrations/${regId}/undrop`, { method: "POST" }),

  reportMatch: (id: number, matchId: number, body: ReportMatchRequest) =>
    requestWithWarning<TournamentDetail>(`${T}/${id}/matches/${matchId}`, { method: "PUT", body }),
  nextRound: (id: number) => request<TournamentDetail>(`${T}/${id}/rounds/next`, { method: "POST" }),
  undoRound: (id: number, force = false) =>
    request<TournamentDetail>(`${T}/${id}/rounds/last${force ? "?force=true" : ""}`, { method: "DELETE" }),
  timer: (id: number, roundId: number, action: TimerAction, seconds?: number) =>
    request<RoundView>(`${T}/${id}/rounds/${roundId}/timer`, { method: "PATCH", body: seconds === undefined ? { action } : { action, seconds } }),
  /** Fase 6: temporizador de una fase de eliminación (top cut / eliminación). */
  phaseTimer: (id: number, phaseId: number, action: TimerAction, seconds?: number) =>
    request<Phase>(`${T}/${id}/phases/${phaseId}/timer`, { method: "PATCH", body: seconds === undefined ? { action } : { action, seconds } }),
  acceptReport: (id: number, reportId: number) => request<TournamentDetail>(`${T}/${id}/reports/${reportId}/accept`, { method: "POST" }),
  rejectReport: (id: number, reportId: number) => request<TournamentDetail>(`${T}/${id}/reports/${reportId}/reject`, { method: "POST" }),
  standings: (id: number) => request<Standings>(`${T}/${id}/standings`),

  reportBracket: (id: number, bracketMatchId: number, body: { result: "P1_WIN" | "P2_WIN"; games?: GameScore }) =>
    request<TournamentDetail>(`${T}/${id}/bracket/matches/${bracketMatchId}`, { method: "PUT", body }),
  topCutPreview: (id: number) => request<TopCutPreview>(`${T}/${id}/top-cut/preview`),
  startTopCut: (id: number, seedOrder?: number[]) =>
    request<TournamentDetail>(`${T}/${id}/top-cut`, { method: "POST", body: seedOrder ? { seedOrder } : {} }),

  penalties: (id: number) => request<Penalty[]>(`${T}/${id}/penalties`),
  addPenalty: (id: number, body: { registrationId: number; type: PenaltyType; note: string }) =>
    request<TournamentDetail>(`${T}/${id}/penalties`, { method: "POST", body }),

  templates: () => request<TournamentTemplate[]>("/api/tournament-templates"),
  createTemplate: (body: { name: string; gameId: number; config: TournamentConfig }) =>
    request<TournamentTemplate>("/api/tournament-templates", { method: "POST", body }),
  updateTemplate: (id: number, body: Partial<{ name: string; gameId: number; config: TournamentConfig }>) =>
    request<TournamentTemplate>(`/api/tournament-templates/${id}`, { method: "PATCH", body }),
  deleteTemplate: (id: number) => request<void>(`/api/tournament-templates/${id}`, { method: "DELETE" }),

  customerTournaments: (customerId: number) => request<CustomerTournament[]>(`/api/customers/${customerId}/tournaments`),
};

export const tqk = {
  all: ["tournaments"] as const,
  list: (p: TournamentListParams) => ["tournaments", "list", p] as const,
  defaults: (gameId: number, format: TournamentFormat) => ["tournaments", "defaults", gameId, format] as const,
  detail: (id: number) => ["tournaments", "detail", id] as const,
  standings: (id: number) => ["tournaments", "standings", id] as const,
  penalties: (id: number) => ["tournaments", "penalties", id] as const,
  topCut: (id: number) => ["tournaments", "top-cut", id] as const,
  templates: ["tournament-templates"] as const,
  // Cuelga de "customers" para que se invalide con los cambios de clientes.
  customerHistory: (customerId: number) => ["customers", "tournaments", customerId] as const,
};

// ---------------------------------------------------------------------------
// Caché
// ---------------------------------------------------------------------------

/**
 * Tras una mutación que devuelve el TournamentDetail: se guarda tal cual y se invalidan
 * las vistas derivadas (clasificación, top cut, listas e inicio). Con `money` también los
 * saldos, el diario y los reportes (inscripción con cobro, retiro, premios, cancelación).
 */
export function applyDetail(qc: QueryClient, detail: TournamentDetail, opts: { money?: boolean; history?: boolean } = {}) {
  const id = detail.tournament.id;
  const prev = qc.getQueryData<TournamentDetail>(tqk.detail(id))?.tournament.status;
  qc.setQueryData(tqk.detail(id), detail);
  // Finalizar, reabrir o cancelar un torneo finalizado cambia los puntos del ranking.
  const next = detail.tournament.status;
  if (prev !== next && (prev === "FINISHED" || next === "FINISHED" || next === "CANCELLED")) invalidateRanking(qc, { tables: true });
  void qc.invalidateQueries({ queryKey: tqk.standings(id) });
  void qc.invalidateQueries({ queryKey: tqk.topCut(id) });
  void qc.invalidateQueries({ queryKey: ["tournaments", "list"] });
  void qc.invalidateQueries({ queryKey: qk.dashboard });
  if (opts.history || opts.money) void qc.invalidateQueries({ queryKey: ["customers", "tournaments"] });
  if (opts.money) {
    void qc.invalidateQueries({ queryKey: qk.customers });
    void qc.invalidateQueries({ queryKey: qk.operations });
    void qc.invalidateQueries({ queryKey: qk.reports });
  }
}

/** Para respuestas que no traen el detalle (inscripciones, temporizador): recarga el detalle. */
export function invalidateTournament(qc: QueryClient, id: number, opts: { money?: boolean } = {}) {
  void qc.invalidateQueries({ queryKey: tqk.detail(id) });
  void qc.invalidateQueries({ queryKey: ["tournaments", "list"] });
  void qc.invalidateQueries({ queryKey: qk.dashboard });
  void qc.invalidateQueries({ queryKey: ["customers", "tournaments"] });
  if (opts.money) {
    void qc.invalidateQueries({ queryKey: qk.customers });
    void qc.invalidateQueries({ queryKey: qk.operations });
    void qc.invalidateQueries({ queryKey: qk.reports });
  }
}
