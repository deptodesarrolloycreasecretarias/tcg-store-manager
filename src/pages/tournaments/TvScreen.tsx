import { useEffect, useMemo, useState } from "react";
import { Box, Button, ButtonBase, Stack, Typography, alpha } from "@mui/material";
import AutorenewRounded from "@mui/icons-material/AutorenewRounded";
import FullscreenRounded from "@mui/icons-material/FullscreenRounded";
import ArrowBackRounded from "@mui/icons-material/ArrowBackRounded";
import { useNavigate, useParams } from "react-router-dom";
import type { PublicStandingRow, PublicTournamentDetail } from "../../api/network";
import type { TiebreakConfig } from "../../api/tournaments";
import { ApiError } from "../../api/client";
import { Logo } from "../../components/Logo";
import { activePhase, elimPhase, openRound, regMap, swissPhase } from "../../utils/tournaments";
import { publicRegistrations, publicStandingRows, publicTiebreak, serverOffset, TournamentPhotos, usePublicTournament } from "../public/publicData";
import { BracketView } from "./BracketView";
import { DISPLAY } from "./common";
import { pairingsList } from "./RoundTab";
import { StandingsTable } from "./StandingsTable";
import { TimerDigits, useRemaining, useTimerAlarms } from "./Timer";

export const TV_VIEWS = [
  { slug: "cruces", label: "¿Dónde me toca?" },
  { slug: "reloj", label: "Reloj" },
  { slug: "clasificacion", label: "Clasificación" },
  { slug: "bracket", label: "Bracket" },
] as const;

/** Vistas disponibles según las fases del torneo. */
export function availableViews(d: Pick<PublicTournamentDetail, "phases">) {
  const sw = swissPhase(d);
  const el = elimPhase(d);
  return TV_VIEWS.filter((v) => (v.slug === "bracket" ? !!el?.bracket : v.slug === "reloj" ? true : !!sw));
}

/** Pantalla completa para la TV (solo lectura, API pública; tiempo real por WebSocket). */
export function TvScreen() {
  const { id, vista } = useParams();
  const tid = Number(id);
  const navigate = useNavigate();
  const q = usePublicTournament(tid, 5000);
  const d = q.data;
  const [rotate, setRotate] = useState(() => new URLSearchParams(window.location.hash.split("?")[1] ?? "").has("rotar"));
  const fromPicker = new URLSearchParams(window.location.hash.split("?")[1] ?? "").has("tv");
  const available = useMemo(() => (d ? availableViews(d) : []), [d]);
  const view = available.find((v) => v.slug === vista) ?? available[0];
  const suffix = `${rotate ? "?rotar" : ""}${fromPicker ? `${rotate ? "&" : "?"}tv` : ""}`;

  useEffect(() => {
    if (!rotate || available.length < 2) return;
    const h = window.setTimeout(() => {
      const i = available.findIndex((v) => v.slug === view?.slug);
      navigate(`/pantalla/torneo/${tid}/${available[(i + 1) % available.length].slug}${suffix}`, { replace: true });
    }, 20_000);
    return () => window.clearTimeout(h);
  }, [rotate, view?.slug, available, navigate, tid, suffix]);

  if (!d)
    return (
      <Stack alignItems="center" justifyContent="center" spacing={3} sx={{ position: "relative", zIndex: 1, height: "100vh" }}>
        <Logo height={180} glow float />
        {q.error && (
          <>
            <Typography sx={{ fontFamily: DISPLAY, fontSize: 28, fontWeight: 700 }}>
              {q.error instanceof ApiError && q.error.status === 404 ? "Torneo no disponible" : "Sin conexión con el servidor"}
            </Typography>
            <Button variant="outlined" color="inherit" startIcon={<ArrowBackRounded />} onClick={() => navigate("/tv")}>
              Elegir otra pantalla
            </Button>
          </>
        )}
      </Stack>
    );
  const t = d.tournament;
  const regs = regMap(publicRegistrations(d));
  const sw = swissPhase(d);
  const el = elimPhase(d);
  const round = openRound(sw);
  const ap = activePhase(d);
  const sub = ap?.bracket && ap.order === 2 ? `Top ${ap.bracket.seeds.length}` : round ? `Ronda ${round.number} de ${t.totalRounds ?? sw?.rounds?.length}` : "";
  const offset = serverOffset(d.serverNow, q.dataUpdatedAt);

  return (
    <TournamentPhotos tournamentId={tid}>
      <Box sx={{ position: "relative", zIndex: 1, height: "100vh", display: "flex", flexDirection: "column", p: { xs: 2, lg: 3 }, gap: 2, overflow: "hidden" }}>
        <Stack direction="row" spacing={2.5} alignItems="center">
          <ButtonBase onClick={() => fromPicker && navigate("/tv")} sx={{ borderRadius: "12px", cursor: fromPicker ? "pointer" : "default" }} aria-label={fromPicker ? "Elegir otra pantalla" : undefined}>
            <Logo height={64} glow />
          </ButtonBase>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: "clamp(22px, 2.6vw, 44px)", lineHeight: 1.05 }} noWrap>
              {t.name}
            </Typography>
            <Typography sx={{ fontSize: "clamp(14px, 1.4vw, 24px)", color: t.gameColor, fontWeight: 700 }}>
              {t.gameName} {sub && <Box component="span" sx={{ color: "text.primary" }}>· {sub}</Box>}
              {t.status === "FINISHED" && t.winner && <Box component="span" sx={{ color: "#F5C542" }}> · 🏆 {t.winner.name}</Box>}
            </Typography>
          </Box>
          {view?.slug !== "reloj" && t.status === "RUNNING" && <MiniClock d={d} offset={offset} />}
          <Stack direction="row" spacing={0.75} sx={{ "& button": { fontSize: 16 } }}>
            {available.map((v) => (
              <ButtonBase
                key={v.slug}
                onClick={() => navigate(`/pantalla/torneo/${tid}/${v.slug}${suffix}`, { replace: true })}
                sx={{ px: 2, py: 1, borderRadius: "12px", fontWeight: 700, background: v.slug === view?.slug ? alpha("#D23C46", 0.85) : alpha("#fff", 0.06) }}
              >
                {v.label}
              </ButtonBase>
            ))}
            <Button color={rotate ? "secondary" : "inherit"} variant={rotate ? "contained" : "text"} startIcon={<AutorenewRounded />} onClick={() => setRotate((r) => !r)}>
              Rotar
            </Button>
            <Button color="inherit" onClick={() => void document.documentElement.requestFullscreen?.().catch(() => undefined)} sx={{ minWidth: 0 }}>
              <FullscreenRounded />
            </Button>
          </Stack>
        </Stack>

        <Box key={view?.slug} className="gg-fade-up" sx={{ flex: 1, minHeight: 0, borderRadius: "20px", background: alpha("#141822", 0.72), border: `1px solid ${alpha("#fff", 0.07)}`, backdropFilter: "blur(8px)", p: 2.5, overflow: "hidden" }}>
          {view?.slug === "cruces" && round && <Pairings list={pairingsList(round, regs)} />}
          {view?.slug === "cruces" && !round && <Waiting text={t.status === "REGISTRATION" ? "Inscripciones abiertas · el torneo está por comenzar" : "Sin ronda en curso"} />}
          {view?.slug === "reloj" && <BigClock d={d} offset={offset} />}
          {view?.slug === "clasificacion" && d.standings && <TvStandings rows={d.standings.rows} tiebreakConfig={d.tournament.tiebreak} cut={d.tournament.topCut ?? null} />}
          {view?.slug === "clasificacion" && !d.standings && <Waiting text="La clasificación aparece al iniciar el torneo" />}
          {view?.slug === "bracket" && el?.bracket && <BracketView bracket={el.bracket} names={(pid) => regs.get(pid)?.displayName ?? `#${pid}`} tv maxHeight="100%" />}
        </Box>
      </Box>
    </TournamentPhotos>
  );
}

function Waiting({ text }: { text: string }) {
  return (
    <Stack alignItems="center" justifyContent="center" spacing={2} sx={{ height: "100%" }}>
      <Logo height={120} glow float />
      <Typography sx={{ fontFamily: DISPLAY, fontSize: "clamp(20px, 2.4vw, 40px)", fontWeight: 700, color: "text.secondary", textAlign: "center" }}>{text}</Typography>
    </Stack>
  );
}

function Pairings({ list }: { list: ReturnType<typeof pairingsList> }) {
  const cols = list.length > 24 ? 3 : list.length > 10 ? 2 : 1;
  const rows = Math.ceil(list.length / cols);
  const fs = `clamp(14px, ${Math.min(2.4, 62 / rows)}vh, 34px)`;
  return (
    <Box sx={{ height: "100%", display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0,1fr))`, gridAutoFlow: "column", columnGap: 4 }}>
      {list.map((p, i) => (
        <Stack key={p.id} direction="row" alignItems="center" spacing={2} sx={{ borderBottom: `1px solid ${alpha("#fff", 0.06)}`, background: i % 2 ? "transparent" : alpha("#fff", 0.02), px: 1, minHeight: 0 }}>
          <Box sx={{ width: "3.2em", textAlign: "center", fontFamily: DISPLAY, fontWeight: 800, fontSize: fs, color: p.table ? "secondary.main" : "text.secondary" }}>{p.table ?? "BYE"}</Box>
          <Typography noWrap sx={{ fontWeight: 700, fontSize: fs, flex: 1 }}>
            {p.name}
          </Typography>
          <Typography noWrap sx={{ fontSize: `calc(${fs} * 0.7)`, color: "text.secondary", maxWidth: "45%" }}>
            {p.rival ? `vs ${p.rival}` : "victoria automática"}
          </Typography>
        </Stack>
      ))}
    </Box>
  );
}

/** Reloj vigente: el de la ronda abierta (suizo/RR) o el de la fase de eliminación activa. */
export function currentClock(d: Pick<PublicTournamentDetail, "phases">) {
  const sw = swissPhase(d);
  const ap = activePhase(d);
  const round = openRound(sw);
  if (ap?.bracket) return { timer: ap.timer ?? null, label: ap.order === 2 ? `Top ${ap.bracket.seeds.length}` : "Eliminación" };
  if (ap && ap === sw && round) return { timer: round.timer, label: `Ronda ${round.number}` };
  return { timer: null, label: "" };
}

function useClock(d: PublicTournamentDetail, offset: number) {
  const { timer, label } = currentClock(d);
  const remaining = useRemaining(timer, offset);
  useTimerAlarms(remaining, !!timer?.running);
  return { remaining, running: !!timer?.running, label, has: !!timer };
}

function BigClock({ d, offset }: { d: PublicTournamentDetail; offset: number }) {
  const c = useClock(d, offset);
  const over = c.remaining !== null && c.remaining < 0;
  return (
    <Stack alignItems="center" justifyContent="center" sx={{ height: "100%" }}>
      <Typography sx={{ fontFamily: DISPLAY, fontSize: "clamp(24px, 4vw, 64px)", fontWeight: 700, color: over ? "#FF5C6A" : "text.secondary" }}>{over ? "¡Tiempo! · tiempo extra" : c.label || "Sin reloj"}</Typography>
      <TimerDigits remaining={c.remaining} running={c.running} size="clamp(120px, 24vw, 420px)" />
      {!c.running && c.remaining !== null && <Typography sx={{ fontSize: "clamp(18px, 2vw, 32px)", color: "text.secondary" }}>En pausa</Typography>}
    </Stack>
  );
}

function MiniClock({ d, offset }: { d: PublicTournamentDetail; offset: number }) {
  const c = useClock(d, offset);
  if (!c.has) return null;
  return (
    <Box sx={{ px: 2, py: 0.5, borderRadius: "14px", background: alpha("#000", 0.35), border: `1px solid ${alpha("#fff", 0.1)}` }}>
      <TimerDigits remaining={c.remaining} running={c.running} size="clamp(28px, 3vw, 54px)" />
    </Box>
  );
}

function TvStandings({ rows: raw, tiebreakConfig, cut }: { rows: PublicStandingRow[]; tiebreakConfig?: TiebreakConfig; cut: number | null }) {
  const rows = publicStandingRows(raw);
  const tiebreak = publicTiebreak(raw, tiebreakConfig);
  const split = rows.length > 14;
  const half = Math.ceil(rows.length / 2);
  return (
    <Box sx={{ height: "100%", overflow: "hidden", display: "grid", gridTemplateColumns: split ? "1fr 1fr" : "1fr", gap: 3, "& td, & th": { fontSize: split ? "clamp(13px, 1.25vw, 22px) !important" : "clamp(15px, 1.6vw, 28px) !important" } }}>
      <StandingsTable rows={split ? rows.slice(0, half) : rows} tiebreak={tiebreak} cut={cut} dense />
      {split && <StandingsTable rows={rows.slice(half)} tiebreak={tiebreak} cut={null} dense />}
    </Box>
  );
}
