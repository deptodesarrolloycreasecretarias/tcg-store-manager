import { useState } from "react";
import { Box, Button, ButtonBase, Card, Chip, LinearProgress, Skeleton, Stack, Tab, Tabs, ToggleButton, ToggleButtonGroup, Typography, alpha } from "@mui/material";
import ViewModuleRounded from "@mui/icons-material/ViewModuleRounded";
import CalendarViewMonthRounded from "@mui/icons-material/CalendarViewMonthRounded";
import AddRounded from "@mui/icons-material/AddRounded";
import BookmarksRounded from "@mui/icons-material/BookmarksRounded";
import CalendarMonthRounded from "@mui/icons-material/CalendarMonthRounded";
import GroupsRounded from "@mui/icons-material/GroupsRounded";
import TollRounded from "@mui/icons-material/TollRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import PlayCircleRounded from "@mui/icons-material/PlayCircleRounded";
import EventRounded from "@mui/icons-material/EventRounded";
import HistoryRounded from "@mui/icons-material/HistoryRounded";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, qk } from "../../api/endpoints";
import { tournamentsApi, tqk, type TournamentSummary } from "../../api/tournaments";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { PageHeader } from "../../components/PageHeader";
import { formatMoney } from "../../utils/credits";
import { formatSchedule } from "../../utils/tournaments";
import { DISPLAY, EmptyState, FormatChip, GameDot, GlassBar, StatusChip } from "./common";
import { TemplatesDialog } from "./TemplatesDialog";
import { CalendarView } from "./CalendarView";
import { useLiveInterval } from "../../hooks/useLiveEvents";

const TABS = [
  { slug: "en-curso", label: "En curso", status: "RUNNING", icon: <PlayCircleRounded /> },
  { slug: "proximos", label: "Próximos", status: "REGISTRATION", icon: <EventRounded /> },
  { slug: "finalizados", label: "Finalizados", status: "FINISHED,CANCELLED", icon: <HistoryRounded /> },
] as const;

export function TournamentsPage() {
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const tabSlug = sp.get("vista") ?? "en-curso";
  const tab = TABS.find((t) => t.slug === tabSlug) ?? TABS[0];
  const gameId = sp.get("juego") ? Number(sp.get("juego")) : undefined;
  // Fase 7: alternador Lista / Calendario (?modo=calendario&mes=YYYY-MM).
  const calendar = sp.get("modo") === "calendario";
  const games = useQuery({ queryKey: qk.games, queryFn: api.games });

  // Conteos por pestaña (para los badges).
  const counts = useQuery({
    queryKey: tqk.list({ limit: 200, gameId }),
    queryFn: () => tournamentsApi.list({ limit: 200, gameId }),
    staleTime: 10_000,
  });
  const params = { status: tab.status, gameId, limit: 100 };
  const listInterval = useLiveInterval(30_000);
  const list = useQuery({ queryKey: tqk.list(params), queryFn: () => tournamentsApi.list(params), placeholderData: keepPreviousData, refetchInterval: listInterval, enabled: !calendar });
  const countOf = (status: string) => counts.data?.items.filter((t) => status.split(",").includes(t.status)).length;

  const setParam = (k: string, v: string | null) => {
    const n = new URLSearchParams(sp);
    if (v === null) n.delete(k);
    else n.set(k, v);
    setSp(n, { replace: true });
  };

  return (
    <>
      <PageHeader
        title="Torneos"
        subtitle="Inscripciones, rondas, resultados y premios"
        actions={
          <Stack direction="row" spacing={1.25} alignItems="center">
            <ToggleButtonGroup exclusive size="small" value={calendar ? "calendario" : "lista"} onChange={(_, v) => v && setParam("modo", v === "calendario" ? "calendario" : null)}>
              <ToggleButton value="lista" sx={{ px: 1.75, gap: 0.75 }}>
                <ViewModuleRounded fontSize="small" />
                Lista
              </ToggleButton>
              <ToggleButton value="calendario" sx={{ px: 1.75, gap: 0.75 }}>
                <CalendarViewMonthRounded fontSize="small" />
                Calendario
              </ToggleButton>
            </ToggleButtonGroup>
            <Button variant="outlined" color="inherit" startIcon={<BookmarksRounded />} onClick={() => setTemplatesOpen(true)} sx={{ borderColor: alpha("#fff", 0.16) }}>
              Plantillas
            </Button>
            <Button variant="contained" size="large" startIcon={<AddRounded />} onClick={() => navigate("/torneos/nuevo")}>
              Nuevo torneo
            </Button>
          </Stack>
        }
      />

      <GlassBar sx={{ mb: 2.5, px: 1, display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        {calendar ? (
          <Typography sx={{ flex: 1, px: 1.5, py: 1.25, color: "text.secondary" }}>Todos los torneos del mes, del color de su juego</Typography>
        ) : (
          <Tabs value={tab.slug} onChange={(_, v) => setParam("vista", v)} sx={{ flex: 1, minHeight: 48, "& .MuiTab-root": { minHeight: 48 }, "& .MuiTabs-indicator": { height: 3, borderRadius: 3 } }}>
            {TABS.map((t) => (
              <Tab
                key={t.slug}
                value={t.slug}
                icon={t.icon}
                iconPosition="start"
                label={
                  <Stack direction="row" spacing={1} alignItems="center">
                    <span>{t.label}</span>
                    {countOf(t.status) !== undefined && <Chip size="small" label={countOf(t.status)} sx={{ height: 20, fontSize: 11 }} />}
                  </Stack>
                }
              />
            ))}
          </Tabs>
        )}
        <Stack direction="row" spacing={0.75} sx={{ pr: 1 }}>
          <Chip label="Todos" onClick={() => setParam("juego", null)} color={!gameId ? "secondary" : "default"} variant={!gameId ? "filled" : "outlined"} />
          {games.data
            ?.filter((g) => g.active)
            .map((g) => (
              <Chip
                key={g.id}
                label={g.name}
                icon={<GameDot color={g.color} size={8} />}
                onClick={() => setParam("juego", String(g.id))}
                variant={gameId === g.id ? "filled" : "outlined"}
                sx={gameId === g.id ? { background: alpha(g.color, 0.25), borderColor: g.color, "& .MuiChip-icon": { ml: 1 } } : { "& .MuiChip-icon": { ml: 1 } }}
              />
            ))}
        </Stack>
      </GlassBar>

      {calendar && <CalendarView month={sp.get("mes")} gameId={gameId} onMonth={(m) => setParam("mes", m)} />}
      {!calendar && (
        <>
          {list.error && <ApiErrorAlert error={list.error} sx={{ mb: 2 }} />}
          {list.isFetching && !list.isLoading && <LinearProgress sx={{ mb: 1, borderRadius: 2, height: 2 }} />}
          <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 2 }}>
            {list.isLoading && [0, 1, 2, 3].map((i) => <Skeleton key={i} variant="rounded" height={190} sx={{ borderRadius: "18px" }} />)}
            {list.data?.items.map((t, i) => <TournamentCard key={t.id} t={t} index={i} onClick={() => navigate(`/torneos/${t.id}`)} />)}
          </Box>
          {list.data && list.data.items.length === 0 && (
            <Card>
              <EmptyState
                title={tab.slug === "en-curso" ? "No hay torneos en curso" : tab.slug === "proximos" ? "No hay torneos programados" : "Aún no hay torneos finalizados"}
                message="Crea un torneo nuevo o empieza desde una plantilla."
                action={
                  <Button variant="contained" startIcon={<AddRounded />} onClick={() => navigate("/torneos/nuevo")}>
                    Nuevo torneo
                  </Button>
                }
              />
            </Card>
          )}
        </>
      )}
      <TemplatesDialog open={templatesOpen} onClose={() => setTemplatesOpen(false)} />
    </>
  );
}

export function TournamentCard({ t, index = 0, onClick, compact }: { t: TournamentSummary; index?: number; onClick: () => void; compact?: boolean }) {
  const cancelled = t.status === "CANCELLED";
  const c = t.gameColor;
  const roundText =
    t.status === "RUNNING"
      ? t.currentPhase === "SINGLE_ELIM" || t.currentPhase === "DOUBLE_ELIM"
        ? t.format === "SWISS_TOP"
          ? "Top cut"
          : "Bracket"
        : t.currentRound
          ? `Ronda ${t.currentRound}${t.totalRounds ? ` de ${t.totalRounds}` : ""}`
          : null
      : null;
  return (
    <Card
      className="gg-fade-up"
      sx={{
        animationDelay: `${Math.min(index, 8) * 50}ms`,
        position: "relative",
        overflow: "hidden",
        opacity: cancelled ? 0.55 : 1,
        transition: "transform .2s ease, border-color .2s ease, box-shadow .2s ease",
        "&:hover": { transform: "translateY(-3px)", borderColor: alpha(c, 0.55), boxShadow: `0 18px 40px -22px ${c}` },
      }}
    >
      <ButtonBase onClick={onClick} sx={{ display: "block", width: "100%", textAlign: "left", p: compact ? 1.75 : 2.25 }}>
        <Box aria-hidden sx={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 4, background: c, boxShadow: `0 0 16px ${c}` }} />
        <Box aria-hidden sx={{ position: "absolute", inset: 0, background: `radial-gradient(260px 140px at 100% 0%, ${alpha(c, 0.2)}, transparent 70%)` }} />
        <Stack spacing={1.25} sx={{ position: "relative" }}>
          <Stack direction="row" spacing={1} alignItems="center">
            <GameDot color={c} />
            <Typography variant="caption" sx={{ color: c, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase" }}>
              {t.gameName}
            </Typography>
            <Box sx={{ flex: 1 }} />
            <StatusChip status={t.status} />
          </Stack>
          <Typography variant="h6" sx={{ lineHeight: 1.15, fontSize: compact ? 17 : 19 }} noWrap>
            {t.name}
          </Typography>
          <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
            <FormatChip format={t.format} />
            {roundText && <Chip size="small" label={roundText} sx={{ height: 24, fontWeight: 700, background: alpha("#3DD68C", 0.14), color: "#3DD68C" }} />}
          </Stack>
          <Stack direction="row" spacing={2} sx={{ color: "text.secondary" }} flexWrap="wrap" useFlexGap>
            <Meta icon={<CalendarMonthRounded />} text={formatSchedule(t.scheduledAt)} />
            <Meta icon={<GroupsRounded />} text={`${t.playersCount}${t.maxPlayers ? `/${t.maxPlayers}` : ""} jugadores`} />
            <Meta icon={<TollRounded />} text={t.entryFee > 0 ? formatMoney(t.entryFee) : "Gratis"} />
          </Stack>
          {t.winner && (
            <Stack
              direction="row"
              spacing={1}
              alignItems="center"
              sx={{ px: 1.25, py: 0.75, borderRadius: "10px", background: alpha("#F5C542", 0.1), border: `1px solid ${alpha("#F5C542", 0.28)}` }}
            >
              <EmojiEventsRounded sx={{ color: "#F5C542" }} fontSize="small" />
              <Typography variant="body2" sx={{ fontWeight: 700, fontFamily: DISPLAY }} noWrap>
                {t.winner.name}
              </Typography>
            </Stack>
          )}
        </Stack>
      </ButtonBase>
    </Card>
  );
}

function Meta({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <Stack direction="row" spacing={0.5} alignItems="center" sx={{ "& svg": { fontSize: 16 } }}>
      {icon}
      <Typography variant="body2" sx={{ whiteSpace: "nowrap" }}>
        {text}
      </Typography>
    </Stack>
  );
}
