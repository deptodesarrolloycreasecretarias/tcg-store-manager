// Ficha del cliente → Ranking: puntos por mes (barras apiladas por juego), posiciones y detalle.
// Usa @mui/x-charts: se carga aparte (React.lazy) desde la ficha del cliente.
import { useMemo, useState } from "react";
import {
  Box,
  Button,
  Card,
  Chip,
  IconButton,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
  alpha,
  useTheme,
} from "@mui/material";
import { BarChart } from "@mui/x-charts/BarChart";
import ChevronLeftRounded from "@mui/icons-material/ChevronLeftRounded";
import ChevronRightRounded from "@mui/icons-material/ChevronRightRounded";
import AddRounded from "@mui/icons-material/AddRounded";
import DeleteOutlineRounded from "@mui/icons-material/DeleteOutlineRounded";
import LeaderboardRounded from "@mui/icons-material/LeaderboardRounded";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { invalidateRanking, rankingApi, rqk, type CustomerRanking, type PointsEntry } from "../../api/ranking";
import type { Customer } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { useToast } from "../../components/Toast";
import { formatDate } from "../../utils/format";
import { CONCEPT_META, capitalize, conceptUnits, formatMonth, formatMonthShort, formatPoints, formatSignedPoints, round2 } from "../../utils/ranking";
import { DISPLAY, EmptyState, GameDot } from "../tournaments/common";
import { AdjustPointsDialog } from "./AdminDialogs";
import { GENERAL_ACCENT, RankBadge, useActiveGames } from "./RankingWidgets";

export function CustomerRankingTab({ customer }: { customer: Customer }) {
  const { isAdmin } = useAuth();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [adjusting, setAdjusting] = useState(false);
  const q = useQuery({ queryKey: rqk.customer(customer.id, year), queryFn: () => rankingApi.customerRanking(customer.id, year) });
  const data = q.data;
  const total = data ? round2(data.months.reduce((a, m) => a + (m.general?.points ?? 0), 0)) : 0;
  const bestGeneral = data?.months.reduce<number | null>((b, m) => (m.general && (b === null || m.general.rank < b) ? m.general.rank : b), null) ?? null;
  const firsts = data?.months.filter((m) => m.general?.rank === 1).length ?? 0;

  return (
    <Stack spacing={2}>
      <Card>
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ px: 2.5, py: 1.5 }}>
          <LeaderboardRounded color="secondary" />
          <Typography variant="h6" sx={{ flex: 1 }}>
            Ranking
          </Typography>
          <IconButton size="small" onClick={() => setYear((y) => y - 1)} aria-label="Año anterior">
            <ChevronLeftRounded />
          </IconButton>
          <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 18, minWidth: 52, textAlign: "center" }}>{year}</Typography>
          <IconButton size="small" onClick={() => setYear((y) => y + 1)} disabled={year >= thisYear} aria-label="Año siguiente">
            <ChevronRightRounded />
          </IconButton>
          {isAdmin && (
            <Button variant="outlined" color="secondary" startIcon={<AddRounded />} onClick={() => setAdjusting(true)} disabled={!customer.active} sx={{ ml: 1 }}>
              Agregar ajuste
            </Button>
          )}
        </Stack>
      </Card>

      {q.error && <ApiErrorAlert error={q.error} />}
      {q.isLoading && <Skeleton variant="rounded" height={320} />}
      {data && data.months.length === 0 && data.entries.length === 0 && (
        <Card>
          <EmptyState icon={<LeaderboardRounded />} title={`Sin puntos en ${year}`} message="Los puntos de ranking se ganan al finalizar torneos que cuentan para el ranking." />
        </Card>
      )}
      {data && (data.months.length > 0 || data.entries.length > 0) && (
        <>
          <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0,1fr))", gap: 1.5 }}>
            <Tile label={`Puntos en ${year}`} value={formatPoints(total)} color={GENERAL_ACCENT} />
            <Tile label="Meses con puntos" value={String(data.months.length)} color="#3DD68C" />
            <Tile label="Mejor posición general" value={bestGeneral !== null ? `${bestGeneral}.º` : "—"} color="#F5C542" />
            <Tile label="Meses en 1.er lugar" value={String(firsts)} color="#D98A4E" />
          </Box>
          <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1.25fr) minmax(0, 1fr)", gap: 2 }}>
            <Card sx={{ p: 2 }}>
              <Typography variant="subtitle2" color="text.secondary" sx={{ mb: 0.5 }}>
                Puntos por mes
              </Typography>
              <MonthlyChart data={data} />
            </Card>
            <Card sx={{ overflow: "hidden" }}>
              <PositionsTable data={data} />
            </Card>
          </Box>
          <Card>
            <EntriesTable entries={data.entries} canDelete={isAdmin} />
          </Card>
        </>
      )}
      {adjusting && <AdjustPointsDialog open onClose={() => setAdjusting(false)} customer={{ id: customer.id, label: customer.nickname ? `${customer.nickname} · ${customer.name}` : customer.name }} />}
    </Stack>
  );
}

function Tile({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <Box sx={{ p: 1.5, borderRadius: "12px", border: `1px solid ${alpha(color, 0.25)}`, background: `linear-gradient(140deg, ${alpha(color, 0.12)}, transparent)` }}>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 22, lineHeight: 1.2 }}>{value}</Typography>
    </Box>
  );
}

function MonthlyChart({ data }: { data: CustomerRanking }) {
  const theme = useTheme();
  const games = useActiveGames();
  const muted = alpha(theme.palette.text.primary, 0.6);
  const months = Array.from({ length: 12 }, (_, i) => `${data.year}-${String(i + 1).padStart(2, "0")}`);
  const series = useMemo(() => {
    const byKey = new Map<number, { label: string; color: string }>();
    for (const m of data.months) for (const g of m.byGame) byKey.set(g.gameId, { label: g.gameName, color: g.gameColor });
    const order = [...byKey.keys()].sort((a, b) => a - b);
    const out = order.map((gid) => ({
      id: `g${gid}`,
      label: byKey.get(gid)!.label,
      color: byKey.get(gid)!.color ?? games.active.find((g) => g.id === gid)?.color,
      stack: "total",
      data: months.map((mo) => data.months.find((m) => m.month === mo)?.byGame.find((g) => g.gameId === gid)?.points ?? 0),
      valueFormatter: (v: number | null) => (v ? `${formatPoints(v)} pts` : null),
    }));
    // Ajustes generales: lo que suma el ranking general y no pertenece a ningún juego.
    const extra = months.map((mo) => {
      const m = data.months.find((x) => x.month === mo);
      if (!m?.general) return 0;
      return round2(m.general.points - m.byGame.reduce((a, g) => a + g.points, 0));
    });
    if (extra.some((v) => v !== 0))
      out.push({ id: "adj", label: "Ajustes generales", color: "#9AA3B5", stack: "total", data: extra, valueFormatter: (v: number | null) => (v ? `${formatSignedPoints(v)} pts` : null) });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, games.active.length]);

  return (
    <BarChart
      height={250}
      margin={{ left: 4, right: 8, top: 8, bottom: 4 }}
      borderRadius={4}
      grid={{ horizontal: true }}
      xAxis={[
        {
          scaleType: "band",
          data: months,
          categoryGapRatio: 0.35,
          valueFormatter: (v: string, ctx) => (ctx.location === "tick" ? formatMonthShort(v, true) : capitalize(formatMonth(v))),
          tickLabelStyle: { fill: muted, fontSize: 12 },
          disableTicks: true,
        },
      ]}
      yAxis={[{ width: 40, tickLabelStyle: { fill: muted, fontSize: 12 }, disableLine: true, disableTicks: true }]}
      series={series}
      slotProps={{ legend: { position: { vertical: "top", horizontal: "end" } } }}
      sx={{
        "& .MuiChartsGrid-line": { stroke: alpha("#fff", 0.07) },
        "& .MuiChartsAxis-line": { stroke: alpha("#fff", 0.15) },
        "& .MuiChartsLegend-label": { color: theme.palette.text.secondary, fontSize: 13 },
      }}
    />
  );
}

function PositionsTable({ data }: { data: CustomerRanking }) {
  const navigate = useNavigate();
  const rows = [...data.months].sort((a, b) => b.month.localeCompare(a.month));
  return (
    <Box sx={{ maxHeight: 292, overflowY: "auto" }}>
      <Table size="small" stickyHeader>
        <TableHead>
          <TableRow>
            <TableCell>Mes</TableCell>
            <TableCell>General</TableCell>
            <TableCell>Por juego</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((m) => (
            <TableRow key={m.month} hover sx={{ cursor: "pointer" }} onClick={() => navigate(`/ranking?mes=${m.month}`)}>
              <TableCell sx={{ fontWeight: 600, whiteSpace: "nowrap" }}>{capitalize(formatMonthShort(m.month))}</TableCell>
              <TableCell>
                {m.general ? (
                  <Stack direction="row" spacing={1} alignItems="center">
                    <RankBadge rank={m.general.rank} size={26} />
                    <Typography variant="body2" sx={{ fontFamily: DISPLAY, fontWeight: 700 }}>
                      {formatPoints(m.general.points)}
                    </Typography>
                  </Stack>
                ) : (
                  "—"
                )}
              </TableCell>
              <TableCell>
                <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
                  {m.byGame.map((g) => (
                    <Tooltip key={g.gameId} title={`${g.gameName}: ${formatPoints(g.points)} pts`}>
                      <Chip
                        size="small"
                        label={`${g.rank}.º`}
                        icon={<GameDot color={g.gameColor} size={7} />}
                        sx={{ height: 22, fontFamily: DISPLAY, fontWeight: 700, background: alpha(g.gameColor, 0.14), border: `1px solid ${alpha(g.gameColor, 0.4)}`, "& .MuiChip-icon": { ml: "6px" } }}
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/ranking?mes=${m.month}&juego=${g.gameId}`);
                        }}
                      />
                    </Tooltip>
                  ))}
                </Stack>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Box>
  );
}

function EntriesTable({ entries, canDelete }: { entries: PointsEntry[]; canDelete: boolean }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const games = useActiveGames();
  const [deleting, setDeleting] = useState<PointsEntry | null>(null);
  const [all, setAll] = useState(false);
  const del = useMutation({
    mutationFn: (id: number) => rankingApi.deleteAdjustment(id),
    onSuccess: () => {
      invalidateRanking(qc);
      toast({ message: "Ajuste borrado" });
      setDeleting(null);
    },
  });
  const shown = all ? entries : entries.slice(0, 25);
  const color = (gid: number | null) => games.data?.find((g) => g.id === gid)?.color ?? GENERAL_ACCENT;
  return (
    <>
      <Stack direction="row" alignItems="center" sx={{ px: 2.5, pt: 2, pb: 1 }}>
        <Typography variant="subtitle1" fontWeight={700} sx={{ flex: 1 }}>
          Detalle de puntos
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {entries.length} {entries.length === 1 ? "registro" : "registros"}
        </Typography>
      </Stack>
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>Mes</TableCell>
            <TableCell>Concepto</TableCell>
            <TableCell>Torneo o motivo</TableCell>
            <TableCell>Ranking</TableCell>
            <TableCell align="right">Puntos</TableCell>
            {canDelete && <TableCell sx={{ width: 48 }} />}
          </TableRow>
        </TableHead>
        <TableBody>
          {shown.map((e) => {
            const meta = CONCEPT_META[e.concept];
            return (
              <TableRow key={e.id} hover={!!e.tournamentId} sx={{ cursor: e.tournamentId ? "pointer" : "default" }} onClick={e.tournamentId ? () => navigate(`/torneos/${e.tournamentId}/resultados`) : undefined}>
                <TableCell sx={{ whiteSpace: "nowrap", color: "text.secondary" }}>{capitalize(formatMonthShort(e.month))}</TableCell>
                <TableCell>
                  <Chip size="small" label={meta.label} sx={{ height: 22, color: meta.color, background: alpha(meta.color, 0.12), border: `1px solid ${alpha(meta.color, 0.35)}`, fontWeight: 600 }} />
                  {e.units !== null && (
                    <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>
                      {conceptUnits(e.concept, e.units)}
                    </Typography>
                  )}
                </TableCell>
                <TableCell sx={{ maxWidth: 320 }}>
                  <Typography variant="body2" noWrap title={e.tournamentName ?? e.note ?? ""}>
                    {e.tournamentName ?? e.note ?? "—"}
                  </Typography>
                  {e.concept === "AJUSTE" && (
                    <Typography variant="caption" color="text.secondary" noWrap component="div">
                      {e.userName ?? "—"} · {formatDate(e.createdAt)}
                    </Typography>
                  )}
                </TableCell>
                <TableCell>
                  <Stack direction="row" spacing={0.75} alignItems="center">
                    <GameDot color={color(e.gameId)} size={7} />
                    <Typography variant="body2">{e.gameName ?? "General"}</Typography>
                  </Stack>
                </TableCell>
                <TableCell align="right" sx={{ fontFamily: DISPLAY, fontWeight: 700, color: e.points < 0 ? "error.main" : e.concept === "AJUSTE" ? "#E84393" : "text.primary" }}>
                  {formatSignedPoints(e.points)}
                </TableCell>
                {canDelete && (
                  <TableCell sx={{ py: 0 }}>
                    {e.concept === "AJUSTE" && (
                      <Tooltip title="Borrar ajuste">
                        <IconButton
                          size="small"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setDeleting(e);
                          }}
                        >
                          <DeleteOutlineRounded fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    )}
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {entries.length > 25 && !all && (
        <Box sx={{ p: 1, textAlign: "center" }}>
          <Button size="small" color="secondary" onClick={() => setAll(true)}>
            Ver los {entries.length} registros
          </Button>
        </Box>
      )}
      <ConfirmDialog open={!!deleting} danger title="¿Borrar este ajuste?" confirmLabel="Borrar" loading={del.isPending} onClose={() => setDeleting(null)} onConfirm={() => deleting && del.mutate(deleting.id)}>
        {deleting && (
          <>
            {formatSignedPoints(deleting.points)} pts · {capitalize(formatMonth(deleting.month))} · {deleting.gameName ?? "General"}
            <br />
            <Typography variant="body2" color="text.secondary" component="span">
              {deleting.note}
            </Typography>
          </>
        )}
        {del.error ? <ApiErrorAlert error={del.error} sx={{ mt: 2 }} /> : null}
      </ConfirmDialog>
    </>
  );
}
