// Fase 7: pestaña Asistencia (por mes, por día de la semana y jugadores más constantes).
import { useState } from "react";
import { Alert, Box, ButtonBase, Card, CardContent, LinearProgress, Skeleton, Stack, Typography, alpha, useTheme } from "@mui/material";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import HowToRegRounded from "@mui/icons-material/HowToRegRounded";
import PersonAddAlt1Rounded from "@mui/icons-material/PersonAddAlt1Rounded";
import GroupsRounded from "@mui/icons-material/GroupsRounded";
import { BarChart } from "@mui/x-charts/BarChart";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { sqk, statsApi, type Attendance } from "../../api/stats";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { capitalize, formatMonth, formatMonthShort } from "../../utils/ranking";
import { DISPLAY, GlassBar, MEDAL } from "../tournaments/common";
import { GameChips, Kpi, RANGE_PRESETS, RangeControls, chartSx, rangeValid, type DateRangeValue } from "./statsCommon";

const WEEKDAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
/** Lunes primero, como en el calendario. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

export function AttendanceTab() {
  const [range, setRange] = useState<DateRangeValue>(() => RANGE_PRESETS[2].range());
  const [gameId, setGameId] = useState<number | null>(null);
  const valid = rangeValid(range);
  const params = { from: range.from, to: range.to, gameId: gameId ?? undefined };
  const q = useQuery({ queryKey: sqk.attendance(params), queryFn: () => statsApi.attendance(params), enabled: valid, placeholderData: keepPreviousData });
  const data = q.data;
  const totals = data && {
    tournaments: data.byMonth.reduce((s, m) => s + m.tournaments, 0),
    registrations: data.byMonth.reduce((s, m) => s + m.registrations, 0),
    newPlayers: data.byMonth.reduce((s, m) => s + m.newPlayers, 0),
  };

  return (
    <Stack spacing={2}>
      <GlassBar sx={{ p: 1.5 }}>
        <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap" useFlexGap>
          <GameChips value={gameId} onChange={setGameId} allowAll />
          <RangeControls value={range} onChange={setRange} presets={["90", "12m", "year"]} />
        </Stack>
        {q.isFetching && <LinearProgress sx={{ mt: 1, height: 2, borderRadius: 2 }} />}
      </GlassBar>

      {!valid && <Alert severity="warning">Revisa el rango: la fecha inicial debe ser anterior o igual a la final.</Alert>}
      {q.error && <ApiErrorAlert error={q.error} />}

      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 1.5 }}>
        <Kpi label="Torneos" value={totals?.tournaments} icon={<EmojiEventsRounded />} color="#F5C542" hint="Finalizados y en curso" />
        <Kpi label="Inscripciones" value={totals?.registrations} icon={<HowToRegRounded />} color="#2FA3E6" />
        <Kpi label="Jugadores nuevos" value={totals?.newPlayers} icon={<PersonAddAlt1Rounded />} color="#3DD68C" hint="Su primer torneo fue en el periodo" />
        <Kpi
          label="Promedio por torneo"
          value={totals ? (totals.tournaments ? (totals.registrations / totals.tournaments).toFixed(1).replace(/\.0$/, "") : "0") : undefined}
          icon={<GroupsRounded />}
          color="#B07CE8"
          hint="Jugadores"
        />
      </Box>

      {data ? (
        <>
          <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1.7fr) minmax(0, 1fr)", gap: 2 }}>
            <MonthChart data={data} />
            <WeekdayChart data={data} />
          </Box>
          <TopPlayers data={data} />
        </>
      ) : (
        q.isLoading && <Skeleton variant="rounded" height={360} />
      )}
    </Stack>
  );
}

function MonthChart({ data }: { data: Attendance }) {
  const theme = useTheme();
  const muted = alpha(theme.palette.text.primary, 0.6);
  const months = data.byMonth;
  return (
    <Card>
      <CardContent sx={{ p: 2.5 }}>
        <Typography variant="h6">Por mes</Typography>
        <Typography variant="body2" color="text.secondary">
          Inscripciones, jugadores distintos y jugadores nuevos (su primer torneo).
        </Typography>
        <BarChart
          height={290}
          margin={{ left: 4, right: 8, top: 8, bottom: 4 }}
          borderRadius={4}
          grid={{ horizontal: true }}
          xAxis={[
            {
              scaleType: "band",
              data: months.map((m) => m.month),
              valueFormatter: (v: string, ctx) => (ctx.location === "tick" ? formatMonthShort(v, months.length <= 12) : capitalize(formatMonth(v))),
              tickLabelStyle: { fill: muted, fontSize: 12 },
              disableTicks: true,
              categoryGapRatio: 0.3,
              barGapRatio: 0.12,
            },
          ]}
          yAxis={[{ width: 40, tickLabelStyle: { fill: muted, fontSize: 12 }, disableLine: true, disableTicks: true }]}
          series={[
            { data: months.map((m) => m.registrations), label: "Inscripciones", color: theme.palette.secondary.main },
            { data: months.map((m) => m.uniquePlayers), label: "Jugadores", color: "#B07CE8" },
            { data: months.map((m) => m.newPlayers), label: "Nuevos", color: "#3DD68C" },
          ]}
          slotProps={{ legend: { position: { vertical: "top", horizontal: "end" } } }}
          sx={chartSx}
        />
      </CardContent>
    </Card>
  );
}

function WeekdayChart({ data }: { data: Attendance }) {
  const theme = useTheme();
  const muted = alpha(theme.palette.text.primary, 0.6);
  const days = WEEK_ORDER.map((d) => data.byWeekday.find((w) => w.weekday === d) ?? { weekday: d, tournaments: 0, avgPlayers: 0 });
  return (
    <Card>
      <CardContent sx={{ p: 2.5 }}>
        <Typography variant="h6">Por día de la semana</Typography>
        <Typography variant="body2" color="text.secondary">
          Promedio de jugadores por torneo.
        </Typography>
        <BarChart
          height={290}
          margin={{ left: 4, right: 8, top: 8, bottom: 4 }}
          borderRadius={6}
          grid={{ horizontal: true }}
          hideLegend
          xAxis={[
            {
              scaleType: "band",
              data: days.map((d) => d.weekday),
              valueFormatter: (v: number, ctx) => (ctx.location === "tick" ? WEEKDAYS[v].slice(0, 3) : WEEKDAYS[v]),
              tickLabelStyle: { fill: muted, fontSize: 12 },
              disableTicks: true,
            },
          ]}
          yAxis={[{ width: 36, tickLabelStyle: { fill: muted, fontSize: 12 }, disableLine: true, disableTicks: true }]}
          series={[
            {
              data: days.map((d) => d.avgPlayers),
              label: "Promedio de jugadores",
              color: theme.palette.primary.main,
              valueFormatter: (v, { dataIndex }) => `${v ?? 0} jugadores · ${days[dataIndex].tournaments} ${days[dataIndex].tournaments === 1 ? "torneo" : "torneos"}`,
            },
          ]}
          sx={chartSx}
        />
      </CardContent>
    </Card>
  );
}

function TopPlayers({ data }: { data: Attendance }) {
  const navigate = useNavigate();
  const max = Math.max(1, ...data.topPlayers.map((p) => p.tournaments));
  return (
    <Card>
      <CardContent sx={{ p: 2.5 }}>
        <Typography variant="h6" sx={{ mb: 1.5 }}>
          Jugadores más constantes
        </Typography>
        {data.topPlayers.length === 0 && <Typography color="text.secondary">Nadie ha jugado torneos en este periodo.</Typography>}
        <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", columnGap: 3, rowGap: 1 }}>
          {data.topPlayers.map((p, i) => (
            <ButtonBase key={p.customerId} onClick={() => navigate(`/clientes/${p.customerId}`)} sx={{ display: "flex", gap: 1.5, p: 1, borderRadius: "12px", justifyContent: "flex-start", "&:hover": { background: alpha("#fff", 0.04) } }}>
              <Typography sx={{ width: 26, fontFamily: DISPLAY, fontWeight: 700, color: MEDAL[i + 1] ?? "text.secondary", textAlign: "center" }}>{i + 1}</Typography>
              <Box sx={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                <Typography fontWeight={600} noWrap>
                  {p.displayName}
                </Typography>
                <LinearProgress variant="determinate" value={(p.tournaments / max) * 100} sx={{ height: 6, borderRadius: 3, mt: 0.5, background: alpha("#fff", 0.06) }} color="secondary" />
              </Box>
              <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, whiteSpace: "nowrap" }}>
                {p.tournaments} {p.tournaments === 1 ? "torneo" : "torneos"}
              </Typography>
            </ButtonBase>
          ))}
        </Box>
      </CardContent>
    </Card>
  );
}
