// Fase 7: calendario mensual de torneos (fichas del color del juego).
import { useMemo } from "react";
import { Box, Button, ButtonBase, Card, IconButton, LinearProgress, Stack, Tooltip, Typography, alpha } from "@mui/material";
import ChevronLeftRounded from "@mui/icons-material/ChevronLeftRounded";
import ChevronRightRounded from "@mui/icons-material/ChevronRightRounded";
import AddRounded from "@mui/icons-material/AddRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { tournamentsApi, tqk, type TournamentSummary } from "../../api/tournaments";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { useLiveInterval } from "../../hooks/useLiveEvents";
import { localDate, parseLocalDate } from "../../utils/dates";
import { addMonths, capitalize, currentMonth, formatMonth, isValidMonth } from "../../utils/ranking";
import { STATUS_META } from "../../utils/tournaments";
import { DISPLAY } from "./common";

const WEEK_HEAD = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];

/** Días (YYYY-MM-DD) de la cuadrícula del mes: semanas completas de lunes a domingo. */
export function monthGrid(month: string): string[] {
  const first = parseLocalDate(`${month}-01`);
  const start = new Date(first);
  start.setDate(first.getDate() - ((first.getDay() + 6) % 7));
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  const end = new Date(last);
  end.setDate(last.getDate() + ((7 - last.getDay()) % 7));
  const out: string[] = [];
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) out.push(localDate(d));
  return out;
}

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });

export function CalendarView({ month: rawMonth, gameId, onMonth }: { month: string | null; gameId?: number; onMonth: (m: string) => void }) {
  const navigate = useNavigate();
  const month = isValidMonth(rawMonth) ? rawMonth : currentMonth();
  const days = useMemo(() => monthGrid(month), [month]);
  const today = localDate();
  const params = { from: days[0], to: days[days.length - 1], gameId, limit: 500 };
  const interval = useLiveInterval(60_000);
  const q = useQuery({ queryKey: tqk.list(params), queryFn: () => tournamentsApi.list(params), placeholderData: keepPreviousData, refetchInterval: interval });

  const byDay = useMemo(() => {
    const m = new Map<string, TournamentSummary[]>();
    for (const t of q.data?.items ?? []) {
      const d = localDate(new Date(t.scheduledAt));
      m.set(d, [...(m.get(d) ?? []), t]);
    }
    for (const list of m.values()) list.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
    return m;
  }, [q.data]);

  return (
    <Card sx={{ p: 2 }}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1.5 }}>
        <Tooltip title="Mes anterior">
          <IconButton aria-label="Mes anterior" onClick={() => onMonth(addMonths(month, -1))}>
            <ChevronLeftRounded />
          </IconButton>
        </Tooltip>
        <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 22, minWidth: 220, textAlign: "center" }}>{capitalize(formatMonth(month))}</Typography>
        <Tooltip title="Mes siguiente">
          <IconButton aria-label="Mes siguiente" onClick={() => onMonth(addMonths(month, 1))}>
            <ChevronRightRounded />
          </IconButton>
        </Tooltip>
        <Button size="small" color="inherit" onClick={() => onMonth(currentMonth())} disabled={month === currentMonth()} sx={{ borderColor: alpha("#fff", 0.16) }} variant="outlined">
          Hoy
        </Button>
        <Box sx={{ flex: 1 }} />
        <Typography variant="body2" color="text.secondary">
          Clic en un día para programar un torneo
        </Typography>
      </Stack>
      {q.error && <ApiErrorAlert error={q.error} sx={{ mb: 1 }} />}
      <LinearProgress sx={{ height: 2, borderRadius: 2, mb: 1, visibility: q.isFetching ? "visible" : "hidden" }} />
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 0.75 }}>
        {WEEK_HEAD.map((d) => (
          <Typography key={d} variant="caption" sx={{ textAlign: "center", color: "text.secondary", fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase" }}>
            {d}
          </Typography>
        ))}
        {days.map((day) => {
          const inMonth = day.startsWith(month);
          const isToday = day === today;
          const past = day < today;
          const items = byDay.get(day) ?? [];
          return (
            <Box
              key={day}
              data-day={day}
              role={past ? undefined : "button"}
              aria-label={past ? undefined : `Programar torneo el ${day}`}
              onClick={past ? undefined : () => navigate(`/torneos/nuevo?fecha=${day}`)}
              sx={(t) => ({
                position: "relative",
                minHeight: 112,
                p: 0.75,
                borderRadius: "12px",
                border: `1px solid ${isToday ? alpha(t.palette.secondary.main, 0.7) : alpha("#fff", 0.06)}`,
                background: isToday ? alpha(t.palette.secondary.main, 0.08) : alpha("#fff", inMonth ? 0.025 : 0.005),
                opacity: inMonth ? 1 : 0.45,
                cursor: past ? "default" : "pointer",
                transition: "background .15s, border-color .15s",
                "& .gg-add": { opacity: 0 },
                ...(past ? {} : { "&:hover": { background: alpha("#fff", 0.06), borderColor: alpha("#fff", 0.16) }, "&:hover .gg-add": { opacity: 1 } }),
              })}
            >
              <Stack direction="row" alignItems="center" sx={{ mb: 0.5 }}>
                <Typography
                  sx={(t) => ({
                    fontFamily: DISPLAY,
                    fontWeight: 700,
                    fontSize: 14,
                    width: 26,
                    height: 26,
                    display: "grid",
                    placeItems: "center",
                    borderRadius: "50%",
                    ...(isToday ? { background: t.palette.secondary.main, color: "#0B0D12" } : { color: past ? "text.secondary" : "text.primary" }),
                  })}
                >
                  {parseLocalDate(day).getDate()}
                </Typography>
                <Box sx={{ flex: 1 }} />
                {!past && <AddRounded className="gg-add" fontSize="small" sx={{ color: "text.secondary", transition: "opacity .15s" }} />}
              </Stack>
              <Stack spacing={0.5}>
                {items.map((t) => (
                  <TournamentChip key={t.id} t={t} onClick={() => navigate(`/torneos/${t.id}`)} />
                ))}
              </Stack>
            </Box>
          );
        })}
      </Box>
    </Card>
  );
}

function TournamentChip({ t, onClick }: { t: TournamentSummary; onClick: () => void }) {
  const c = t.gameColor;
  const st = STATUS_META[t.status];
  const cancelled = t.status === "CANCELLED";
  return (
    <Tooltip
      disableInteractive
      title={
        <Box>
          <b>{t.name}</b>
          <div>
            {t.gameName} · {timeOf(t.scheduledAt)} · {st.label}
          </div>
          <div>{t.playersCount} jugadores</div>
        </Box>
      }
    >
      <ButtonBase
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 0.5,
          width: "100%",
          justifyContent: "flex-start",
          textAlign: "left",
          px: 0.75,
          py: 0.4,
          borderRadius: "8px",
          background: alpha(c, cancelled ? 0.08 : 0.2),
          borderLeft: `3px solid ${c}`,
          opacity: cancelled ? 0.5 : 1,
          textDecoration: cancelled ? "line-through" : "none",
          "&:hover": { background: alpha(c, 0.32) },
        }}
      >
        {t.status === "FINISHED" ? (
          <EmojiEventsRounded sx={{ fontSize: 13, color: "#F5C542" }} />
        ) : t.status === "RUNNING" ? (
          <Box sx={{ width: 7, height: 7, borderRadius: "50%", background: "#3DD68C", boxShadow: "0 0 6px #3DD68C", flexShrink: 0 }} />
        ) : null}
        <Typography variant="caption" sx={{ fontWeight: 700, color: c, flexShrink: 0 }}>
          {timeOf(t.scheduledAt)}
        </Typography>
        <Typography variant="caption" noWrap sx={{ fontWeight: 600, minWidth: 0 }}>
          {t.name}
        </Typography>
      </ButtonBase>
    </Tooltip>
  );
}
