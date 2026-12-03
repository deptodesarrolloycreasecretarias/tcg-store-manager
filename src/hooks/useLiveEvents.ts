// Fase 6: tiempo real por WebSocket (GET /api/events). Ver docs/API_FASE6.md, sección 8.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { getBaseUrl, session } from "../api/client";
import { qk } from "../api/endpoints";
import { nqk, pqk } from "../api/network";
import { rqk } from "../api/ranking";
import { tqk } from "../api/tournaments";

/** "off": sin WebSocket (mock); "connecting"; "open"; "closed" (reintentando). */
export type LiveStatus = "off" | "connecting" | "open" | "closed";

const MOCK = import.meta.env.DEV && import.meta.env.VITE_MOCK_API === "1";

let status: LiveStatus = MOCK ? "off" : "connecting";
const listeners = new Set<() => void>();
function setStatus(s: LiveStatus) {
  if (s === status) return;
  status = s;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useLiveStatus(): LiveStatus {
  return useSyncExternalStore(subscribe, () => status);
}

/**
 * `refetchInterval` que se alarga mientras el WebSocket está conectado: los cambios llegan
 * por eventos y el sondeo queda solo como red de seguridad.
 */
export function useLiveInterval(ms: number): number {
  const s = useLiveStatus();
  return s === "open" ? Math.max(ms * 10, 120_000) : ms;
}

type ServerEvent = { type: "hello"; serverNow: string; authenticated: boolean } | { type: "invalidate"; topics: string[] } | { type: "revoked" };

/** Llaves de caché que afecta cada tema. */
export function keysForTopic(topic: string): QueryKey[] {
  const tm = /^tournament:(\d+)$/.exec(topic);
  if (tm) {
    const id = Number(tm[1]);
    return [tqk.detail(id), tqk.standings(id), tqk.topCut(id), tqk.penalties(id), ["tournaments", "list"], pqk.tournament(id), pqk.tournaments];
  }
  switch (topic) {
    case "tournaments":
      return [tqk.all, tqk.templates, pqk.tournaments, ["customers", "tournaments"]];
    case "dashboard":
      return [qk.dashboard];
    case "credits":
      return [qk.customers, qk.operations, qk.reports, qk.products, qk.dashboard];
    case "customers":
      return [qk.customers, qk.operations, qk.reports, qk.dashboard];
    case "ranking":
      return [rqk.all, rqk.tables, ["customers", "ranking"], ["tournaments", "detail"], pqk.all];
    case "settings":
      return [["settings"], qk.games, nqk.all, pqk.info];
    case "users":
      return [qk.users, qk.loginUsers];
    // Fase 8
    case "sales":
      return [["sales"], qk.reports, qk.dashboard];
    case "products":
      return [qk.products, qk.reports];
    case "cash":
      return [["cash"], qk.dashboard];
    default:
      return [];
  }
}

function applyTopics(qc: QueryClient, topics: string[]) {
  if (topics.includes("*")) {
    void qc.invalidateQueries();
    return;
  }
  const seen = new Set<string>();
  for (const t of topics)
    for (const key of keysForTopic(t)) {
      const k = JSON.stringify(key);
      if (seen.has(k)) continue;
      seen.add(k);
      void qc.invalidateQueries({ queryKey: key });
    }
}

/**
 * Abre el WebSocket de eventos y lo mantiene vivo (reconexión con espera creciente).
 * `sessionKey` cambia al iniciar/cerrar sesión para reconectar con o sin token.
 */
export function useLiveEvents(sessionKey: string | number | null, onRevoked: () => void) {
  const qc = useQueryClient();
  const revokedRef = useRef(onRevoked);
  revokedRef.current = onRevoked;
  useEffect(() => {
    if (MOCK || typeof WebSocket === "undefined") return;
    let ws: WebSocket | null = null;
    let timer: number | undefined;
    let attempt = 0;
    let stopped = false;
    let hadConnection = false;

    const connect = async () => {
      if (stopped) return;
      setStatus("connecting");
      let base: string;
      try {
        base = await getBaseUrl();
      } catch {
        base = window.location.origin;
      }
      if (stopped) return;
      const token = session.getToken();
      const url = `${base.replace(/^http/i, "ws")}/api/events${token ? `?token=${encodeURIComponent(token)}` : ""}`;
      try {
        ws = new WebSocket(url);
      } catch {
        schedule();
        return;
      }
      ws.onopen = () => {
        attempt = 0;
        setStatus("open");
      };
      ws.onmessage = (ev) => {
        let msg: ServerEvent;
        try {
          msg = JSON.parse(String(ev.data)) as ServerEvent;
        } catch {
          return;
        }
        if (msg.type === "hello") {
          // Tras una reconexión pudimos perder eventos: refrescar lo que esté en pantalla.
          if (hadConnection) void qc.invalidateQueries();
          hadConnection = true;
        } else if (msg.type === "invalidate" && Array.isArray(msg.topics)) {
          applyTopics(qc, msg.topics);
        } else if (msg.type === "revoked") {
          revokedRef.current();
        }
      };
      ws.onclose = () => {
        ws = null;
        if (stopped) return;
        setStatus("closed");
        schedule();
      };
      ws.onerror = () => {
        /* onclose se encarga de reintentar */
      };
    };

    const schedule = () => {
      if (stopped) return;
      const delay = Math.min(30_000, 1000 * 2 ** attempt) + Math.random() * 500;
      attempt = Math.min(attempt + 1, 6);
      timer = window.setTimeout(() => void connect(), delay);
    };

    void connect();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
      setStatus("connecting");
    };
  }, [sessionKey, qc]);
}
