// Fase 6: datos y utilidades de las pantallas públicas (TV y portal del jugador), sin sesión.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { getBaseUrl, getBaseUrlSync } from "../../api/client";
import { publicApi, publicPhotoPath, pqk, type PublicStandingRow, type PublicTournamentDetail } from "../../api/network";
import type { Registration, StandingView, TiebreakConfig } from "../../api/tournaments";
import { PhotoUrlContext } from "../../components/CustomerAvatar";
import { useLiveInterval } from "../../hooks/useLiveEvents";

// En el mock de desarrollo no hay servidor de fotos: se muestran iniciales.
const MOCK = import.meta.env.DEV && import.meta.env.VITE_MOCK_API === "1";

/** URL base de la API (síncrona en cuanto se resuelve). */
export function useApiBase(): string | null {
  const [base, setBase] = useState(getBaseUrlSync);
  useEffect(() => {
    if (base) return;
    let alive = true;
    void getBaseUrl().then((b) => alive && setBase(b));
    return () => {
      alive = false;
    };
  }, [base]);
  return base;
}

export function usePublicTournament(id: number, pollMs = 5000) {
  const interval = useLiveInterval(pollMs);
  return useQuery({
    queryKey: pqk.tournament(id),
    queryFn: () => publicApi.tournament(id),
    enabled: Number.isFinite(id) && id > 0,
    refetchInterval: interval,
    staleTime: 2_000,
  });
}

export function usePublicTournaments(pollMs = 15_000) {
  const interval = useLiveInterval(pollMs);
  return useQuery({ queryKey: pqk.tournaments, queryFn: publicApi.tournaments, refetchInterval: interval, staleTime: 5_000 });
}

/** Fase 7: próximos torneos (RUNNING y REGISTRATION de hoy en adelante). */
export function usePublicCalendar(days = 30, pollMs = 60_000) {
  const interval = useLiveInterval(pollMs);
  return useQuery({ queryKey: pqk.calendar(days), queryFn: () => publicApi.calendar(days), refetchInterval: interval, staleTime: 30_000 });
}

export function usePublicInfo() {
  return useQuery({ queryKey: pqk.info, queryFn: publicApi.info, staleTime: 5 * 60_000, retry: 1 });
}

/** Diferencia (ms) entre el reloj del servidor y el local según la última respuesta. */
export function serverOffset(serverNow: string | undefined, updatedAt: number): number {
  if (!serverNow || !updatedAt) return 0;
  const t = Date.parse(serverNow);
  return Number.isFinite(t) ? t - updatedAt : 0;
}

/**
 * Convierte las inscripciones públicas al tipo `Registration` para reutilizar los componentes
 * de la mesa de control. `customerId` = id de la inscripción (las fotos se resuelven por inscripción).
 */
export function publicRegistrations(d: PublicTournamentDetail): Registration[] {
  return d.registrations.map((r) => ({
    id: r.id,
    customerId: r.id,
    name: r.displayName,
    nickname: null,
    displayName: r.displayName,
    hasPhoto: r.hasPhoto,
    photoVersion: r.photoVersion,
    deck: null,
    joinedRound: 1,
    droppedAfterRound: r.droppedAfterRound,
    fixedTable: null,
    exempt: false,
    paymentMethod: null,
    amountPaid: 0,
    feeOperationId: null,
    feeRefunded: false,
    finalPosition: r.finalPosition,
    prize: null,
    rankingPoints: null,
    createdAt: "",
  }));
}

export function publicStandingRows(rows: PublicStandingRow[]): StandingView[] {
  return rows.map((r) => ({ ...r, customerId: r.playerId }));
}

/** Desempates del torneo; si el servidor no los manda, se deducen de las columnas con datos. */
export function publicTiebreak(rows: PublicStandingRow[], config?: TiebreakConfig | null): TiebreakConfig {
  if (config) return config;
  const hasGames = rows.some((r) => r.gw !== null && r.gw !== undefined);
  return {
    order: hasGames ? ["OMW", "GW", "OGW"] : ["OMW", "OOMW"],
    mwMode: "MATCH_POINTS",
    mwFloor: null,
    mwCap: null,
    droppedMwCap: null,
    roundToTenthPercent: false,
    headToHead: "EXACTLY_TWO",
  };
}

/** Las fotos de los jugadores de un torneo se cargan por URL pública (por id de inscripción). */
export function TournamentPhotos({ tournamentId, children }: { tournamentId: number; children: ReactNode }) {
  const base = useApiBase();
  const resolve = useCallback(
    (regId: number, version: string | null) => (base && !MOCK ? `${base}${publicPhotoPath.registration(tournamentId, regId, version)}` : null),
    [base, tournamentId],
  );
  return <PhotoUrlContext.Provider value={resolve}>{children}</PhotoUrlContext.Provider>;
}

/** Fotos del ranking público (por id de cliente). */
export function RankingPhotos({ children }: { children: ReactNode }) {
  const base = useApiBase();
  const resolve = useCallback((customerId: number, version: string | null) => (base && !MOCK ? `${base}${publicPhotoPath.ranking(customerId, version)}` : null), [base]);
  return <PhotoUrlContext.Provider value={resolve}>{children}</PhotoUrlContext.Provider>;
}

/** Ruta pública de la pantalla de un torneo (para abrirla en otra pestaña o ventana). */
export function publicScreenUrl(hashPath: string): string {
  return `${window.location.origin}${window.location.pathname}#${hashPath}`;
}
