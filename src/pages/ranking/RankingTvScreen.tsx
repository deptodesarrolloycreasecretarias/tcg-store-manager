import { useEffect, useState } from "react";
import { Box, Button, ButtonBase, Stack, Typography, alpha } from "@mui/material";
import AutorenewRounded from "@mui/icons-material/AutorenewRounded";
import FullscreenRounded from "@mui/icons-material/FullscreenRounded";
import LeaderboardRounded from "@mui/icons-material/LeaderboardRounded";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { api, qk } from "../../api/endpoints";
import { publicApi, pqk } from "../../api/network";
import type { RankingRow } from "../../api/ranking";
import { useAuth } from "../../auth/AuthContext";
import { useLiveInterval } from "../../hooks/useLiveEvents";
import { RankingPhotos, usePublicInfo } from "../public/publicData";
import { CustomerAvatar } from "../../components/CustomerAvatar";
import { Logo } from "../../components/Logo";
import { capitalize, currentMonth, formatMonth, formatPoints, isValidMonth } from "../../utils/ranking";
import { DISPLAY } from "../tournaments/common";
import { GENERAL_ACCENT, Podium, RankBadge, sharedRank } from "./RankingWidgets";

/**
 * Juegos para rotar: con sesión, `/api/games`; sin sesión, los que traiga `/api/public/info`
 * (campo opcional `games`). Si no hay ninguno, solo se muestra el General.
 */
function useScreenGames() {
  const { user } = useAuth();
  const games = useQuery({ queryKey: qk.games, queryFn: api.games, staleTime: 5 * 60_000, enabled: !!user });
  const info = usePublicInfo();
  if (user && games.data) return games.data.filter((g) => g.active).map((g) => ({ id: g.id, name: g.name, color: g.color }));
  return info.data?.games ?? [];
}

const ROTATE_MS = 20_000;

/** Escala del podio según el tamaño de la ventana (1 = 1366×768). */
function useViewportScale() {
  const calc = () => Math.max(0.8, Math.min(window.innerWidth / 1366, window.innerHeight / 768));
  const [s, setS] = useState(calc);
  useEffect(() => {
    const h = () => setS(calc());
    window.addEventListener("resize", h);
    return () => window.removeEventListener("resize", h);
  }, []);
  return s;
}

/** Pantalla completa del ranking para la TV (API pública): rota entre General y cada juego. */
export function RankingTvScreen() {
  return (
    <RankingPhotos>
      <RankingTv />
    </RankingPhotos>
  );
}

function RankingTv() {
  const [sp, setSp] = useSearchParams();
  const gameList = useScreenGames();
  const month = isValidMonth(sp.get("mes")) ? sp.get("mes")! : currentMonth();
  const fixed = sp.get("juego") ? Number(sp.get("juego")) : null;
  const views: { id: number | null; label: string; color: string }[] = [
    { id: null, label: "General", color: GENERAL_ACCENT },
    ...gameList.map((g) => ({ id: g.id, label: g.name, color: g.color })),
  ];
  const [rotate, setRotate] = useState(fixed === null);
  const [index, setIndex] = useState(0);
  const view = fixed !== null ? (views.find((v) => v.id === fixed) ?? views[0]) : (views[index % views.length] ?? views[0]);
  const scale = useViewportScale();

  useEffect(() => {
    if (!rotate || fixed !== null || views.length < 2) return;
    const h = window.setTimeout(() => setIndex((i) => (i + 1) % views.length), ROTATE_MS);
    return () => window.clearTimeout(h);
  }, [rotate, fixed, index, views.length]);

  const params = { month, gameId: view.id ?? undefined };
  const interval = useLiveInterval(30_000);
  const q = useQuery({ queryKey: pqk.ranking(params), queryFn: () => publicApi.ranking(params), refetchInterval: interval, staleTime: 10_000 });
  const rows = (q.data?.rows ?? []).filter((r) => r.rank <= 10);
  const rest = rows.filter((r) => r.rank > 3);
  const accent = view.color;

  const pick = (id: number | null) => {
    const next = new URLSearchParams(sp);
    if (id === null) next.delete("juego");
    else next.set("juego", String(id));
    setSp(next, { replace: true });
    if (id === null) {
      setIndex(0);
      setRotate(true);
    }
  };

  return (
    <Box sx={{ position: "relative", zIndex: 1, height: "100vh", display: "flex", flexDirection: "column", p: { xs: 2, lg: 3 }, gap: 2, overflow: "hidden" }}>
      <Box aria-hidden sx={{ position: "fixed", inset: 0, zIndex: -1, background: `radial-gradient(70vw 50vh at 30% 0%, ${alpha(accent, 0.22)}, transparent 70%)`, transition: "background 1s ease" }} />
      <Stack direction="row" spacing={2.5} alignItems="center">
        <Logo height={Math.round(64 * scale)} glow />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: "clamp(22px, 2.6vw, 48px)", lineHeight: 1.05 }} noWrap>
            Ranking de {formatMonth(month)}
          </Typography>
          <Typography key={view.label} className="gg-fade-up" sx={{ fontSize: "clamp(15px, 1.5vw, 28px)", color: accent, fontWeight: 700, fontFamily: DISPLAY, letterSpacing: "0.06em", textTransform: "uppercase" }}>
            {view.id === null ? "General · todos los juegos" : view.label}
          </Typography>
        </Box>
        <Stack direction="row" spacing={0.75} sx={{ "& button": { fontSize: 16 } }}>
          {views.map((v, i) => (
            <ButtonBase
              key={v.label}
              onClick={() => {
                if (fixed !== null) pick(v.id);
                else setIndex(i);
              }}
              sx={{ px: 2, py: 1, borderRadius: "12px", fontWeight: 700, background: v.label === view.label ? alpha(v.color, 0.85) : alpha("#fff", 0.06), color: v.label === view.label ? "#0B0D12" : "inherit" }}
            >
              {v.label}
            </ButtonBase>
          ))}
          <Button
            color={rotate && fixed === null ? "secondary" : "inherit"}
            variant={rotate && fixed === null ? "contained" : "text"}
            startIcon={<AutorenewRounded />}
            onClick={() => {
              if (fixed !== null) pick(null);
              else setRotate((r) => !r);
            }}
          >
            Rotar
          </Button>
          <Button color="inherit" onClick={() => void document.documentElement.requestFullscreen?.().catch(() => undefined)} sx={{ minWidth: 0 }}>
            <FullscreenRounded />
          </Button>
        </Stack>
      </Stack>

      <Box
        key={`${view.label}-${month}`}
        className="gg-fade-up"
        sx={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          borderRadius: "20px",
          background: alpha("#141822", 0.72),
          border: `1px solid ${alpha("#fff", 0.07)}`,
          backdropFilter: "blur(8px)",
          p: 3,
          overflow: "hidden",
          display: "grid",
          gridTemplateColumns: rest.length ? "minmax(0, 1.25fr) minmax(0, 1fr)" : "1fr",
          gap: 4,
          alignItems: "center",
        }}
      >
        {q.data && rows.length === 0 && (
          <Stack alignItems="center" justifyContent="center" spacing={2} sx={{ color: "text.secondary", gridColumn: "1 / -1" }}>
            <LeaderboardRounded sx={{ fontSize: 96, color: accent, opacity: 0.7 }} />
            <Typography sx={{ fontFamily: DISPLAY, fontSize: "clamp(24px, 3vw, 52px)", fontWeight: 700, color: "text.primary" }}>¡El ranking está por arrancar!</Typography>
            <Typography sx={{ fontSize: "clamp(16px, 1.6vw, 28px)" }}>Juega un torneo este mes y gana tus primeros puntos.</Typography>
          </Stack>
        )}
        {rows.length > 0 && (
          <Box sx={{ alignSelf: "end", pb: 1 }}>
            <Podium rows={rows} accent={accent} scale={(rest.length ? 1.15 : 1.5) * scale} />
          </Box>
        )}
        {rest.length > 0 && (
          <Stack sx={{ height: "100%", justifyContent: "center", gap: `${Math.round(8 * scale)}px` }}>
            {rest.slice(0, 7).map((r, i) => (
              <TvRow key={r.customerId} row={r} shared={sharedRank(rows, r.rank)} accent={accent} scale={scale} index={i} />
            ))}
          </Stack>
        )}
        {rotate && fixed === null && views.length > 1 && (
          <Box key={`bar-${index}`} sx={{ position: "absolute", left: 0, bottom: 0, height: 3, background: accent, boxShadow: `0 0 12px ${accent}`, animation: `gg-progress ${ROTATE_MS}ms linear both`, "@keyframes gg-progress": { from: { width: "0%" }, to: { width: "100%" } } }} />
        )}
      </Box>
      <Typography sx={{ textAlign: "center", color: "text.secondary", fontSize: "clamp(12px, 1vw, 18px)" }}>
        {capitalize(formatMonth(month))} · Mismos puntos = misma posición · Los puntos se ganan al finalizar cada torneo
      </Typography>
    </Box>
  );
}

function TvRow({ row: r, shared, accent, scale, index }: { row: RankingRow; shared: boolean; accent: string; scale: number; index: number }) {
  const fs = Math.round(24 * scale);
  return (
    <Stack
      direction="row"
      alignItems="center"
      spacing={2}
      className="gg-fade-up"
      sx={{ animationDelay: `${300 + index * 80}ms`, px: 2, py: `${Math.round(8 * scale)}px`, borderRadius: "14px", background: alpha("#fff", 0.035), border: `1px solid ${alpha("#fff", 0.06)}` }}
    >
      <RankBadge rank={r.rank} shared={shared} size={Math.round(42 * scale)} />
      <CustomerAvatar customer={{ id: r.customerId, name: r.name, nickname: r.nickname, hasPhoto: r.hasPhoto, photoVersion: r.photoVersion }} size={Math.round(46 * scale)} />
      <Typography noWrap sx={{ flex: 1, fontWeight: 700, fontSize: fs, minWidth: 0 }}>
        {r.displayName}
      </Typography>
      <Typography sx={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: fs * 1.1, color: accent }}>
        {formatPoints(r.points)}
        <Box component="span" sx={{ fontSize: "0.55em", color: "text.secondary", ml: 0.75 }}>
          pts
        </Box>
      </Typography>
    </Stack>
  );
}
