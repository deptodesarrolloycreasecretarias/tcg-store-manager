// Fase 7: pestaña Metajuego (participación por arquetipo, % de victorias y enfrentamientos).
import { useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  FormControlLabel,
  LinearProgress,
  Skeleton,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import ImageRounded from "@mui/icons-material/ImageRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import HowToRegRounded from "@mui/icons-material/HowToRegRounded";
import StyleRounded from "@mui/icons-material/StyleRounded";
import CategoryRounded from "@mui/icons-material/CategoryRounded";
import { PieChart } from "@mui/x-charts/PieChart";
import { BarChart } from "@mui/x-charts/BarChart";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { errorMessage } from "../../api/client";
import { sqk, statsApi, type Metagame } from "../../api/stats";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { Logo } from "../../components/Logo";
import { useToast } from "../../components/Toast";
import { useBrand } from "../../theme/BrandProvider";
import { parseLocalDate } from "../../utils/dates";
import { saveBlob } from "../../utils/download";
import { DISPLAY, EmptyState, GameDot, GlassBar } from "../tournaments/common";
import { useActiveGames } from "../ranking/RankingWidgets";
import { GameChips, Kpi, RANGE_PRESETS, RangeControls, SERIES_COLORS, chartSx, pct, rangeValid, type DateRangeValue } from "./statsCommon";

/** Arquetipos que se muestran por separado en las gráficas (el resto va en "Otros"). */
const TOP_SLICES = 8;
/** Arquetipos de la matriz de enfrentamientos. */
const MATRIX_SIZE = 8;

const fmtDay = (s: string) => parseLocalDate(s).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });

export function MetagameTab() {
  const toast = useToast();
  const { storeName } = useBrand();
  const games = useActiveGames();
  const [sp, setSp] = useSearchParams();
  const [range, setRange] = useState<DateRangeValue>(() => RANGE_PRESETS[1].range());
  const [includeRunning, setIncludeRunning] = useState(false);
  const paramGame = sp.get("juego") ? Number(sp.get("juego")) : null;
  const game = games.active.find((g) => g.id === paramGame) ?? games.active[0] ?? null;
  const valid = rangeValid(range);
  const params = { gameId: game?.id ?? 0, from: range.from, to: range.to, includeRunning: includeRunning || undefined };
  const q = useQuery({ queryKey: sqk.metagame(params), queryFn: () => statsApi.metagame(params), enabled: !!game && valid, placeholderData: keepPreviousData });
  const data = q.data;

  const exportRef = useRef<HTMLDivElement>(null);
  const [exporting, setExporting] = useState(false);
  const exportPng = async () => {
    if (!exportRef.current) return;
    setExporting(true);
    try {
      const { toBlob } = await import("html-to-image");
      // Sin cacheBust: rompe las imágenes blob: (logo y fotos).
      const blob = await toBlob(exportRef.current, { pixelRatio: 2, backgroundColor: "#0B0D12" });
      if (!blob) throw new Error("No se pudo generar la imagen");
      await saveBlob(blob, `metajuego-${(game?.slug ?? "juego").replace(/[^\w-]+/g, "")}-${range.from}_${range.to}.png`);
      toast({ message: "Imagen descargada" });
    } catch (e) {
      toast({ severity: "error", message: errorMessage(e, "No se pudo exportar la imagen") });
    } finally {
      setExporting(false);
    }
  };

  const hasData = !!data && data.archetypes.length > 0;
  const colorOf = useMemo(() => {
    const m = new Map<string, string>();
    data?.archetypes.forEach((a, i) => m.set(a.name, i < TOP_SLICES ? SERIES_COLORS[i % SERIES_COLORS.length] : SERIES_COLORS[SERIES_COLORS.length - 1]));
    return m;
  }, [data]);

  return (
    <Stack spacing={2}>
      <GlassBar sx={{ p: 1.5 }}>
        <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap" useFlexGap>
          <GameChips
            value={game?.id ?? null}
            onChange={(id) => {
              const n = new URLSearchParams(sp);
              if (id === null) n.delete("juego");
              else n.set("juego", String(id));
              setSp(n, { replace: true });
            }}
          />
          <RangeControls value={range} onChange={setRange} presets={["30", "90", "year"]} />
          <FormControlLabel control={<Switch checked={includeRunning} onChange={(e) => setIncludeRunning(e.target.checked)} />} label="Incluir en curso" />
          <Box sx={{ flex: 1 }} />
          <Button variant="contained" color="secondary" startIcon={<ImageRounded />} onClick={exportPng} loading={exporting} disabled={!hasData}>
            Exportar imagen
          </Button>
        </Stack>
        {q.isFetching && <LinearProgress sx={{ mt: 1, height: 2, borderRadius: 2 }} />}
      </GlassBar>

      {!valid && <Alert severity="warning">Revisa el rango: la fecha inicial debe ser anterior o igual a la final.</Alert>}
      {q.error && <ApiErrorAlert error={q.error} />}

      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 1.5 }}>
        <Kpi label="Torneos" value={data?.tournaments} icon={<EmojiEventsRounded />} color="#F5C542" hint={includeRunning ? "Finalizados y en curso" : "Finalizados"} />
        <Kpi label="Inscripciones" value={data?.registrations} icon={<HowToRegRounded />} color="#2FA3E6" />
        <Kpi
          label="Con mazo registrado"
          value={data?.withDeck}
          icon={<StyleRounded />}
          color="#3DD68C"
          hint={data && data.registrations > 0 ? `${pct(data.withDeck / data.registrations)} de las inscripciones` : undefined}
        />
        <Kpi label="Arquetipos" value={data?.archetypes.length} icon={<CategoryRounded />} color="#B07CE8" />
      </Box>

      {q.isLoading && <Skeleton variant="rounded" height={380} />}
      {data && !hasData && (
        <Card>
          <EmptyState
            icon={<StyleRounded />}
            title="Sin mazos registrados en este periodo"
            message="Activa “Registro de mazo” al crear el torneo y anota el arquetipo de cada jugador al inscribirlo."
          />
        </Card>
      )}

      {data && hasData && game && (
        <>
          {/* Zona exportable */}
          <Card ref={exportRef} sx={{ position: "relative", overflow: "hidden" }}>
            <Box aria-hidden sx={{ position: "absolute", inset: 0, background: `radial-gradient(600px 260px at 100% 0%, ${alpha(game.color, 0.18)}, transparent 70%)` }} />
            <CardContent sx={{ p: 3, position: "relative" }}>
              <Stack direction="row" spacing={2} alignItems="center" sx={{ mb: 2 }}>
                <Logo height={56} />
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Stack direction="row" spacing={1} alignItems="center">
                    <GameDot color={game.color} />
                    <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 24, lineHeight: 1.1 }}>Metajuego de {game.name}</Typography>
                  </Stack>
                  <Typography color="text.secondary">
                    {storeName} · {fmtDay(data.from)} – {fmtDay(data.to)} · {data.tournaments} {data.tournaments === 1 ? "torneo" : "torneos"} · {data.withDeck} mazos
                  </Typography>
                </Box>
              </Stack>
              <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.25fr)", gap: 3, alignItems: "center" }}>
                <ShareChart data={data} colorOf={colorOf} />
                <WinRateChart data={data} colorOf={colorOf} />
              </Box>
            </CardContent>
          </Card>

          <ArchetypeTable data={data} colorOf={colorOf} />
          <MatchupMatrix data={data} colorOf={colorOf} />
        </>
      )}
    </Stack>
  );
}

function ShareChart({ data, colorOf }: { data: Metagame; colorOf: Map<string, string> }) {
  const top = data.archetypes.slice(0, TOP_SLICES);
  const rest = data.archetypes.slice(TOP_SLICES);
  const slices = top.map((a, i) => ({ id: i, label: a.name, value: a.players, color: colorOf.get(a.name)! }));
  const restPlayers = rest.reduce((s, a) => s + a.players, 0);
  if (restPlayers > 0) slices.push({ id: TOP_SLICES, label: `Otros (${rest.length})`, value: restPlayers, color: SERIES_COLORS[SERIES_COLORS.length - 1] });
  const total = data.withDeck || 1;
  return (
    <Stack direction="row" spacing={2} alignItems="center">
      <Box sx={{ width: 230, flexShrink: 0 }}>
        <PieChart
          height={230}
          width={230}
          hideLegend
          margin={{ top: 0, bottom: 0, left: 0, right: 0 }}
          series={[
            {
              data: slices,
              innerRadius: 62,
              outerRadius: 110,
              paddingAngle: 1.5,
              cornerRadius: 5,
              valueFormatter: (v) => `${v.value} ${v.value === 1 ? "jugador" : "jugadores"} · ${pct(v.value / total)}`,
              highlightScope: { fade: "global", highlight: "item" },
            },
          ]}
        />
      </Box>
      <Stack spacing={0.75} sx={{ minWidth: 0, flex: 1 }}>
        {slices.map((s) => (
          <Stack key={s.id} direction="row" spacing={1} alignItems="center">
            <Box sx={{ width: 12, height: 12, borderRadius: "4px", background: s.color, flexShrink: 0 }} />
            <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0 }} title={s.label}>
              {s.label}
            </Typography>
            <Typography variant="body2" sx={{ fontFamily: DISPLAY, fontWeight: 700 }}>
              {pct(s.value / total)}
            </Typography>
          </Stack>
        ))}
      </Stack>
    </Stack>
  );
}

function WinRateChart({ data, colorOf }: { data: Metagame; colorOf: Map<string, string> }) {
  const top = data.archetypes.slice(0, TOP_SLICES).filter((a) => a.wins + a.losses + a.draws > 0);
  if (top.length === 0)
    return (
      <Typography color="text.secondary" sx={{ textAlign: "center" }}>
        Aún no hay partidas con resultado para calcular el % de victorias.
      </Typography>
    );
  return (
    <Box>
      <Typography variant="overline" color="text.secondary">
        % de victorias
      </Typography>
      <BarChart
        height={Math.max(160, top.length * 34 + 40)}
        layout="horizontal"
        margin={{ left: 4, right: 16, top: 4, bottom: 4 }}
        borderRadius={6}
        grid={{ vertical: true }}
        hideLegend
        yAxis={[
          {
            scaleType: "band",
            data: top.map((a) => a.name),
            width: 130,
            tickLabelStyle: { fill: alpha("#fff", 0.8), fontSize: 12 },
            disableTicks: true,
            colorMap: { type: "ordinal", values: top.map((a) => a.name), colors: top.map((a) => colorOf.get(a.name)!) },
          },
        ]}
        xAxis={[{ min: 0, max: 100, valueFormatter: (v: number) => `${v}%`, tickLabelStyle: { fill: alpha("#fff", 0.6), fontSize: 11 }, disableTicks: true }]}
        series={[
          {
            data: top.map((a) => Math.round(a.winRate * 1000) / 10),
            label: "% de victorias",
            valueFormatter: (v, { dataIndex }) => {
              const a = top[dataIndex];
              return `${v}% · ${a.wins}-${a.losses}-${a.draws}`;
            },
          },
        ]}
        sx={chartSx}
      />
    </Box>
  );
}

function ArchetypeTable({ data, colorOf }: { data: Metagame; colorOf: Map<string, string> }) {
  return (
    <Card>
      <CardContent sx={{ p: 2.5 }}>
        <Typography variant="h6" sx={{ mb: 1 }}>
          Arquetipos
        </Typography>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell sx={{ pl: 0 }}>Arquetipo</TableCell>
              <TableCell align="right">Jugadores</TableCell>
              <TableCell align="right">Participación</TableCell>
              <TableCell align="center">V-D-E</TableCell>
              <TableCell sx={{ width: 200 }}>% victorias</TableCell>
              <TableCell align="right">Torneos ganados</TableCell>
              <TableCell align="right" sx={{ pr: 0 }}>
                Top 4
              </TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {data.archetypes.map((a) => {
              const games = a.wins + a.losses + a.draws;
              const color = a.winRate >= 0.55 ? "#3DD68C" : a.winRate < 0.45 ? "#F06A6A" : "#F5C542";
              return (
                <TableRow key={a.name} hover sx={{ "&:last-child td": { border: 0 } }}>
                  <TableCell sx={{ pl: 0 }}>
                    <Stack direction="row" spacing={1} alignItems="center">
                      <Box sx={{ width: 10, height: 10, borderRadius: "3px", background: colorOf.get(a.name), flexShrink: 0 }} />
                      <Typography fontWeight={600} noWrap>
                        {a.name}
                      </Typography>
                    </Stack>
                  </TableCell>
                  <TableCell align="right" sx={{ fontWeight: 700 }}>
                    {a.players}
                  </TableCell>
                  <TableCell align="right">{pct(a.share)}</TableCell>
                  <TableCell align="center" sx={{ whiteSpace: "nowrap", color: "text.secondary" }}>
                    {a.wins}-{a.losses}-{a.draws}
                  </TableCell>
                  <TableCell>
                    {games > 0 ? (
                      <Stack direction="row" spacing={1} alignItems="center">
                        <LinearProgress
                          variant="determinate"
                          value={a.winRate * 100}
                          sx={{ flex: 1, height: 8, borderRadius: 4, background: alpha("#fff", 0.08), "& .MuiLinearProgress-bar": { background: color, borderRadius: 4 } }}
                        />
                        <Typography variant="body2" sx={{ fontFamily: DISPLAY, fontWeight: 700, width: 52, textAlign: "right" }}>
                          {pct(a.winRate)}
                        </Typography>
                      </Stack>
                    ) : (
                      <Typography variant="body2" color="text.secondary">
                        Sin partidas
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell align="right">
                    {a.tournamentWins > 0 ? (
                      <Stack direction="row" spacing={0.5} alignItems="center" justifyContent="flex-end">
                        <EmojiEventsRounded sx={{ fontSize: 16, color: "#F5C542" }} />
                        <span>{a.tournamentWins}</span>
                      </Stack>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell align="right" sx={{ pr: 0 }}>
                    {a.top4 || "—"}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

/** Matriz: % de victorias del arquetipo de la fila contra el de la columna. */
function MatchupMatrix({ data, colorOf }: { data: Metagame; colorOf: Map<string, string> }) {
  const names = data.archetypes.slice(0, MATRIX_SIZE).map((a) => a.name);
  const lookup = useMemo(() => {
    const m = new Map<string, { wins: number; losses: number; draws: number }>();
    for (const x of data.matchups) {
      m.set(`${x.a}\u0000${x.b}`, { wins: x.wins, losses: x.losses, draws: x.draws });
      m.set(`${x.b}\u0000${x.a}`, { wins: x.losses, losses: x.wins, draws: x.draws });
    }
    return m;
  }, [data.matchups]);
  if (names.length < 2) return null;
  return (
    <Card>
      <CardContent sx={{ p: 2.5 }}>
        <Typography variant="h6">Enfrentamientos</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          % de victorias del mazo de la fila contra el de la columna (sin espejos). Pasa el cursor para ver victorias, derrotas y empates.
        </Typography>
        <Box sx={{ overflowX: "auto" }}>
          <Box component="table" sx={{ borderCollapse: "separate", borderSpacing: 4, minWidth: "100%" }}>
            <thead>
              <tr>
                <Box component="th" />
                {names.map((n) => (
                  <Box component="th" key={n} sx={{ fontSize: 12, fontWeight: 600, color: "text.secondary", px: 0.5, maxWidth: 110, textAlign: "center", verticalAlign: "bottom" }}>
                    <Box sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={n}>
                      {n}
                    </Box>
                  </Box>
                ))}
              </tr>
            </thead>
            <tbody>
              {names.map((row) => (
                <tr key={row}>
                  <Box component="th" sx={{ textAlign: "left", pr: 1, whiteSpace: "nowrap", fontSize: 13, fontWeight: 600 }}>
                    <Stack direction="row" spacing={1} alignItems="center">
                      <Box sx={{ width: 10, height: 10, borderRadius: "3px", background: colorOf.get(row) }} />
                      <span>{row}</span>
                    </Stack>
                  </Box>
                  {names.map((col) => {
                    if (row === col)
                      return (
                        <Box component="td" key={col} sx={{ height: 44, borderRadius: "8px", background: alpha("#fff", 0.03), textAlign: "center", color: "text.disabled" }}>
                          —
                        </Box>
                      );
                    const r = lookup.get(`${row}\u0000${col}`);
                    const games = r ? r.wins + r.losses + r.draws : 0;
                    const rate = games ? r!.wins / games : null;
                    const bg = rate === null ? alpha("#fff", 0.04) : rate >= 0.5 ? alpha("#3DD68C", 0.12 + (rate - 0.5) * 0.9) : alpha("#F06A6A", 0.12 + (0.5 - rate) * 0.9);
                    return (
                      <Tooltip key={col} title={r && games ? `${row} vs ${col}: ${r.wins} V · ${r.losses} D · ${r.draws} E` : "Sin partidas"} disableInteractive>
                        <Box component="td" sx={{ height: 44, minWidth: 72, borderRadius: "8px", background: bg, textAlign: "center", fontFamily: DISPLAY, fontWeight: 700 }}>
                          {rate === null ? <Typography variant="caption" color="text.disabled">—</Typography> : pct(rate, 0)}
                          {rate !== null && (
                            <Typography variant="caption" component="div" sx={{ fontFamily: "inherit", fontWeight: 500, opacity: 0.7, lineHeight: 1 }}>
                              {games} {games === 1 ? "partida" : "partidas"}
                            </Typography>
                          )}
                        </Box>
                      </Tooltip>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </Box>
        </Box>
      </CardContent>
    </Card>
  );
}
