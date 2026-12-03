// Fase 5 (docs/API_FASE5.md): ranking mensual. Tipos exactos del contrato, endpoints y llaves de caché.
import type { QueryClient } from "@tanstack/react-query";
import { request } from "./client";
import { qk, qs } from "./endpoints";

// ---------------------------------------------------------------------------
// Tipos del contrato
// ---------------------------------------------------------------------------

export type PlacementPoints = { from: number; to: number; points: number };

export type PointsRules = {
  /** Por jugar el torneo (incluye a los retirados). */
  participation: number;
  /** Por partida ganada (suizo/RR y bracket; el BYE cuenta como victoria). */
  perWin: number;
  perDraw: number;
  /** Por posición final, rangos sin traslape. */
  placements: PlacementPoints[];
  /** Si el torneo tuvo menos jugadores, no hay puntos por posición (0 = siempre). */
  minPlayersForPlacements: number;
};

export type PointsTable = {
  id: number;
  /** null = general. */
  gameId: number | null;
  gameName: string | null;
  /** 'YYYY-MM-DD' */
  effectiveFrom: string;
  rules: PointsRules;
  /** Existen puntos calculados con esta tabla. */
  inUse: boolean;
  createdBy: string | null;
  createdAt: string;
};

export type RankingRow = {
  rank: number;
  customerId: number;
  displayName: string;
  name: string;
  nickname: string | null;
  hasPhoto: boolean;
  photoVersion: string | null;
  points: number;
  /** Torneos FINISHED del rango (y juego) en los que participó. */
  tournaments: number;
  wins: number;
  draws: number;
  losses: number;
  bestPosition: number | null;
  /** Veces en posición 1..3. */
  podiums: number;
};

export type Ranking = {
  /** 'YYYY-MM' */
  from: string;
  to: string;
  /** null = general. */
  gameId: number | null;
  rows: RankingRow[];
  totalPlayers: number;
  /** Torneos que dieron puntos en el rango. */
  tournamentsCount: number;
};

export type PointsConcept = "PARTICIPACION" | "VICTORIAS" | "EMPATES" | "POSICION" | "AJUSTE";

export type PointsEntry = {
  id: number;
  month: string;
  gameId: number | null;
  gameName: string | null;
  tournamentId: number | null;
  tournamentName: string | null;
  concept: PointsConcept;
  units: number | null;
  points: number;
  note: string | null;
  userName: string | null;
  createdAt: string;
};

export type CustomerRankingMonth = {
  month: string;
  general: { points: number; rank: number } | null;
  byGame: { gameId: number; gameName: string; gameColor: string; points: number; rank: number }[];
};

export type CustomerRanking = { year: number; months: CustomerRankingMonth[]; entries: PointsEntry[] };

/** Bloque `ranking` de GET /api/dashboard. */
export type DashboardRanking = { month: string; top: RankingRow[] };

// --- Peticiones
export type RankingParams = { month?: string; to?: string; gameId?: number | null; limit?: number };
export type CreatePointsTableRequest = { gameId: number | null; effectiveFrom: string; rules: PointsRules };
export type UpdatePointsTableRequest = Partial<{ effectiveFrom: string; rules: PointsRules }>;
export type CreateAdjustmentRequest = { customerId: number; gameId: number | null; month: string; points: number; note: string };
export type RecalculateResult = { tournaments: number; entries: number };

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

export const rankingApi = {
  ranking: (p: RankingParams = {}) => request<Ranking>(`/api/ranking${qs(p)}`),
  months: () => request<string[]>("/api/ranking/months"),
  customerRanking: (customerId: number, year: number) => request<CustomerRanking>(`/api/customers/${customerId}/ranking${qs({ year })}`),

  pointsTables: () => request<PointsTable[]>("/api/points-tables"),
  createPointsTable: (body: CreatePointsTableRequest) => request<PointsTable>("/api/points-tables", { method: "POST", body }),
  updatePointsTable: (id: number, body: UpdatePointsTableRequest) => request<PointsTable>(`/api/points-tables/${id}`, { method: "PATCH", body }),
  deletePointsTable: (id: number) => request<void>(`/api/points-tables/${id}`, { method: "DELETE" }),
  applicableTable: (gameId: number, date: string) => request<PointsTable>(`/api/points-tables/applicable${qs({ gameId, date })}`),

  createAdjustment: (body: CreateAdjustmentRequest) => request<PointsEntry>("/api/ranking/adjustments", { method: "POST", body }),
  deleteAdjustment: (id: number) => request<void>(`/api/ranking/adjustments/${id}`, { method: "DELETE" }),
  recalculate: (month: string) => request<RecalculateResult>("/api/ranking/recalculate", { method: "POST", body: { month } }),
};

export const rqk = {
  all: ["ranking"] as const,
  ranking: (p: RankingParams) => ["ranking", "list", p] as const,
  months: ["ranking", "months"] as const,
  // Cuelga de "customers" para que también se invalide con los cambios de clientes (nombre, foto).
  customer: (customerId: number, year: number) => ["customers", "ranking", customerId, year] as const,
  tables: ["points-tables"] as const,
  applicable: (gameId: number, date: string) => ["points-tables", "applicable", gameId, date] as const,
};

// ---------------------------------------------------------------------------
// Caché
// ---------------------------------------------------------------------------

/**
 * Tras cualquier cambio en los puntos (ajuste, recálculo, cierre/reapertura/cancelación de torneo):
 * ranking, meses, historial de los clientes, inicio y los resultados de los torneos (Pts. ranking).
 * Con `tables` también la lista de tablas (cambia `inUse`).
 */
export function invalidateRanking(qc: QueryClient, opts: { tables?: boolean; tournaments?: boolean } = {}) {
  void qc.invalidateQueries({ queryKey: rqk.all });
  void qc.invalidateQueries({ queryKey: ["customers", "ranking"] });
  void qc.invalidateQueries({ queryKey: qk.dashboard });
  if (opts.tables) void qc.invalidateQueries({ queryKey: rqk.tables });
  if (opts.tournaments) void qc.invalidateQueries({ queryKey: ["tournaments", "detail"] });
}
