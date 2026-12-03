// Fase 6 (docs/API_FASE6.md): modo red, API pública y reportes de jugadores.
import { request } from "./client";
import { qs } from "./endpoints";
import type { RankingRow } from "./ranking";
import type {
  BestOf,
  GameScore,
  Phase,
  ReportMatchKind,
  ReportResult,
  StandingView,
  TiebreakConfig,
  TournamentFormat,
  TournamentStatus,
} from "./tournaments";
import type { Role } from "./types";

// ---------------------------------------------------------------------------
// Red (ADMIN)
// ---------------------------------------------------------------------------

export type RequestOriginKind = "LOCAL" | "LAN";

export type NetworkStatus = {
  enabled: boolean;
  running: boolean;
  port: number | null;
  configuredPort: number;
  allowAdmin: boolean;
  addresses: string[];
  error: string | null;
  callerOrigin: RequestOriginKind;
  connectedClients: number;
};

export type NetworkSession = {
  id: number;
  userName: string;
  role: Role;
  origin: RequestOriginKind;
  ip: string | null;
  device: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  current: boolean;
  live: boolean;
};

export type UpdateNetworkRequest = Partial<{ enabled: boolean; port: number; allowAdmin: boolean }>;

// ---------------------------------------------------------------------------
// API pública
// ---------------------------------------------------------------------------

export type PublicInfo = {
  storeName: string;
  primaryColor: string;
  secondaryColor: string;
  serverNow: string;
  /** Opcional (no está en el contrato): juegos activos para rotar el ranking de la TV. */
  games?: { id: number; name: string; color: string }[];
};

export type PublicTournamentSummary = {
  id: number;
  name: string;
  gameId: number;
  gameName: string;
  gameColor: string;
  format: TournamentFormat;
  status: TournamentStatus;
  scheduledAt: string;
  playersCount: number;
  currentRound: number | null;
  totalRounds: number | null;
  selfReport: boolean;
};

export type PublicRegistration = {
  id: number;
  displayName: string;
  hasPhoto: boolean;
  photoVersion: string | null;
  droppedAfterRound: number | null;
  finalPosition: number | null;
};

export type PublicStandingRow = Omit<StandingView, "customerId">;

export type PublicPendingReport = { matchKind: ReportMatchKind; matchId: string; registrationId: number; result: ReportResult };

export type PublicTournamentDetail = {
  tournament: PublicTournamentSummary & {
    bestOf: BestOf;
    topBestOf: BestOf;
    allowDraws: boolean;
    tiebreak?: TiebreakConfig;
    topCut?: number | null;
    winner: { registrationId: number; name: string } | null;
  };
  registrations: PublicRegistration[];
  phases: Phase[];
  standings: { phaseId: number; rows: PublicStandingRow[] } | null;
  pendingReports: PublicPendingReport[];
  serverNow: string;
};

export type PublicReportRequest = {
  matchKind: ReportMatchKind;
  matchId: string;
  registrationId: number;
  result: ReportResult;
  games?: GameScore;
};

export type PublicReportResponse = { status: "PENDING" | "AGREED" | "APPLIED" | "CONFLICT"; message: string };

export type PublicRanking = {
  from: string;
  to: string;
  gameId: number | null;
  rows: RankingRow[];
  totalPlayers: number;
  tournamentsCount: number;
};

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

const P = "/api/public";

export const networkApi = {
  status: () => request<NetworkStatus>("/api/network"),
  update: (body: UpdateNetworkRequest) => request<NetworkStatus>("/api/network", { method: "PUT", body }),
  sessions: () => request<NetworkSession[]>("/api/network/sessions"),
  closeSession: (id: number) => request<void>(`/api/network/sessions/${id}`, { method: "DELETE" }),
};

export const publicApi = {
  info: () => request<PublicInfo>(`${P}/info`, { auth: false }),
  tournaments: () => request<PublicTournamentSummary[]>(`${P}/tournaments`, { auth: false }),
  /** Fase 7: RUNNING más los REGISTRATION de hoy en adelante (`days` días, máx. 90). */
  calendar: (days = 30) => request<PublicTournamentSummary[]>(`${P}/calendar${qs({ days })}`, { auth: false }),
  tournament: (id: number) => request<PublicTournamentDetail>(`${P}/tournaments/${id}`, { auth: false }),
  report: (id: number, body: PublicReportRequest) =>
    request<PublicReportResponse>(`${P}/tournaments/${id}/reports`, { method: "POST", body, auth: false }),
  ranking: (p: { month?: string; gameId?: number | null } = {}) => request<PublicRanking>(`${P}/ranking${qs(p)}`, { auth: false }),
};

/** Rutas (relativas a la URL base) de las fotos públicas. */
export const publicPhotoPath = {
  registration: (tournamentId: number, regId: number, version: string | null) =>
    `${P}/tournaments/${tournamentId}/registrations/${regId}/photo${version ? `?v=${encodeURIComponent(version)}` : ""}`,
  ranking: (customerId: number, version: string | null) =>
    `${P}/ranking/photos/${customerId}${version ? `?v=${encodeURIComponent(version)}` : ""}`,
};

export const nqk = {
  all: ["network"] as const,
  status: ["network", "status"] as const,
  sessions: ["network", "sessions"] as const,
};

export const pqk = {
  all: ["public"] as const,
  info: ["public", "info"] as const,
  tournaments: ["public", "tournaments"] as const,
  // Cuelga de pqk.tournaments: se invalida con el tema "tournaments".
  calendar: (days: number) => ["public", "tournaments", "calendar", days] as const,
  tournament: (id: number) => ["public", "tournament", id] as const,
  ranking: (p: { month?: string; gameId?: number | null }) => ["public", "ranking", p] as const,
};
