// Fase 7 (docs/FASE7.md, sección A): estadísticas de metajuego y asistencia, y arquetipos para
// autocompletar el mazo. Las llaves cuelgan de "tournaments" para invalidarse con sus cambios.
import { request } from "./client";
import { qs } from "./endpoints";

export type ArchetypeStats = {
  name: string;
  players: number;
  /** Sobre las inscripciones con mazo (0–1). */
  share: number;
  wins: number;
  losses: number;
  draws: number;
  /** wins / (wins + losses + draws), 0–1. */
  winRate: number;
  tournamentWins: number;
  top4: number;
};

export type Matchup = { a: string; b: string; wins: number; losses: number; draws: number };

export type Metagame = {
  gameId: number;
  from: string;
  to: string;
  tournaments: number;
  registrations: number;
  withDeck: number;
  archetypes: ArchetypeStats[];
  /** a vs b desde el punto de vista de a; a < b alfabético, sin espejos. */
  matchups: Matchup[];
};

export type MonthAttendance = { month: string; tournaments: number; registrations: number; uniquePlayers: number; newPlayers: number };
export type WeekdayAttendance = { weekday: number; tournaments: number; avgPlayers: number };
export type TopPlayer = { customerId: number; displayName: string; tournaments: number };

export type Attendance = {
  from: string;
  to: string;
  gameId: number | null;
  byMonth: MonthAttendance[];
  /** 0 = domingo. */
  byWeekday: WeekdayAttendance[];
  topPlayers: TopPlayer[];
};

export type ArchetypeUse = { name: string; uses: number };

export type MetagameParams = { gameId: number; from?: string; to?: string; includeRunning?: boolean };
export type AttendanceParams = { from?: string; to?: string; gameId?: number };

export const statsApi = {
  metagame: (p: MetagameParams) => request<Metagame>(`/api/stats/metagame${qs(p)}`),
  attendance: (p: AttendanceParams = {}) => request<Attendance>(`/api/stats/attendance${qs(p)}`),
  archetypes: (gameId: number, q?: string) => request<ArchetypeUse[]>(`/api/games/${gameId}/archetypes${qs({ q })}`),
};

export const sqk = {
  metagame: (p: MetagameParams) => ["tournaments", "stats", "metagame", p] as const,
  attendance: (p: AttendanceParams) => ["tournaments", "stats", "attendance", p] as const,
  archetypes: (gameId: number) => ["tournaments", "archetypes", gameId] as const,
};
