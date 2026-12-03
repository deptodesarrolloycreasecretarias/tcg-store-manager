import { useMemo, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  LinearProgress,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  alpha,
  useTheme,
} from "@mui/material";
import FileDownloadRounded from "@mui/icons-material/FileDownloadRounded";
import TrendingUpRounded from "@mui/icons-material/TrendingUpRounded";
import TrendingDownRounded from "@mui/icons-material/TrendingDownRounded";
import BalanceRounded from "@mui/icons-material/BalanceRounded";
import SavingsRounded from "@mui/icons-material/SavingsRounded";
import ReceiptLongRounded from "@mui/icons-material/ReceiptLongRounded";
import GroupsRounded from "@mui/icons-material/GroupsRounded";
import PointOfSaleRounded from "@mui/icons-material/PointOfSaleRounded";
import { BarChart } from "@mui/x-charts/BarChart";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { errorMessage } from "../../api/client";
import { api, qk } from "../../api/endpoints";
import type { CreditReport } from "../../api/types";
import { CustomerAvatar } from "../../components/CustomerAvatar";
import { BalanceChip, OpTypeChip } from "../../components/Credits";
import { useToast } from "../../components/Toast";
import { formatCredits, formatNumber, formatSignedCredits } from "../../utils/credits";
import { RANGE_PRESET_LABEL, isValidLocalDate, parseLocalDate, presetRange, type RangePreset } from "../../utils/dates";
import { saveBlob } from "../../utils/download";

const PRESETS = Object.keys(RANGE_PRESET_LABEL) as Exclude<RangePreset, "custom">[];

export function ReportsTab() {
  const [preset, setPreset] = useState<RangePreset>("week");
  const [range, setRange] = useState(() => presetRange("week"));
  const valid = isValidLocalDate(range.from) && isValidLocalDate(range.to) && range.from <= range.to;
  const report = useQuery({ queryKey: qk.creditReport(range), queryFn: () => api.creditReport(range), enabled: valid });
  const top = useQuery({ queryKey: qk.topProducts(range), queryFn: () => api.topProducts(range, 10), enabled: valid });
  const balances = useQuery({ queryKey: qk.topBalances, queryFn: () => api.topBalances(10) });

  return (
    <Stack spacing={2}>
      <Card>
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ p: 2 }} flexWrap="wrap" useFlexGap>
          <ToggleButtonGroup
            exclusive
            size="small"
            value={preset}
            onChange={(_, v: RangePreset | null) => {
              if (!v) return;
              setPreset(v);
              if (v !== "custom") setRange(presetRange(v));
            }}
          >
            {PRESETS.map((p) => (
              <ToggleButton key={p} value={p} sx={{ px: 1.75 }}>
                {RANGE_PRESET_LABEL[p]}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          <TextField
            size="small"
            type="date"
            label="Desde"
            value={range.from}
            onChange={(e) => {
              setPreset("custom");
              setRange((r) => ({ ...r, from: e.target.value }));
            }}
            slotProps={{ inputLabel: { shrink: true } }}
            sx={{ width: 160 }}
          />
          <TextField
            size="small"
            type="date"
            label="Hasta"
            value={range.to}
            onChange={(e) => {
              setPreset("custom");
              setRange((r) => ({ ...r, to: e.target.value }));
            }}
            error={!valid}
            slotProps={{ inputLabel: { shrink: true } }}
            sx={{ width: 160 }}
          />
          <Box sx={{ flex: 1 }} />
          <SalesReportLink />
          <ExportButton range={range} disabled={!valid} />
        </Stack>
        {report.isFetching && <LinearProgress sx={{ height: 2 }} />}
      </Card>

      {!valid && <Alert severity="warning">Revisa el rango: la fecha inicial debe ser anterior o igual a la final.</Alert>}
      {report.error && <Alert severity="error">{errorMessage(report.error)}</Alert>}

      <Kpis report={report.data} />

      <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1.7fr) minmax(0, 1fr)", gap: 2 }}>
        <Card>
          <CardContent sx={{ p: 2.5 }}>
            <Typography variant="h6">Créditos por día</Typography>
            <Typography variant="body2" color="text.secondary">
              Emitidos (recargas, premios y ajustes a favor) frente a consumidos (compras, inscripciones y ajustes en contra).
            </Typography>
            {report.data ? <DailyChart report={report.data} /> : <Skeleton variant="rounded" height={280} sx={{ mt: 2 }} />}
          </CardContent>
        </Card>
        <Card>
          <CardContent sx={{ p: 2.5 }}>
            <Typography variant="h6" sx={{ mb: 1.5 }}>
              Por tipo de operación
            </Typography>
            {report.data ? (
              <Table size="small">
                <TableBody>
                  {report.data.byType.map((t) => (
                    <TableRow key={t.type} sx={{ "&:last-child td": { border: 0 } }}>
                      <TableCell sx={{ pl: 0 }}>
                        <OpTypeChip type={t.type} />
                      </TableCell>
                      <TableCell align="right" sx={{ color: "text.secondary" }}>
                        {t.count} {t.count === 1 ? "op." : "ops."}
                      </TableCell>
                      <TableCell align="right" sx={{ pr: 0, fontFamily: '"Oxanium", sans-serif', fontWeight: 700, whiteSpace: "nowrap" }}>
                        {formatSignedCredits(t.total)}
                      </TableCell>
                    </TableRow>
                  ))}
                  {report.data.byType.length === 0 && (
                    <TableRow>
                      <TableCell sx={{ border: 0, color: "text.secondary", pl: 0 }}>Sin operaciones en el rango</TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            ) : (
              <Skeleton variant="rounded" height={200} />
            )}
          </CardContent>
        </Card>
      </Box>

      <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 2 }}>
        <Card>
          <CardContent sx={{ p: 2.5 }}>
            <Typography variant="h6" sx={{ mb: 1 }}>
              Productos más vendidos
            </Typography>
            {top.data ? (
              <Table size="small" sx={{ tableLayout: "fixed" }}>
                <TableHead>
                  <TableRow>
                    <TableCell sx={{ pl: 0 }}>Producto</TableCell>
                    <TableCell align="right" sx={{ width: 84 }}>
                      Unidades
                    </TableCell>
                    <TableCell align="right" sx={{ pr: 0, width: 96 }}>
                      Créditos
                    </TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {top.data.map((p, i) => (
                    <TableRow key={p.productId} sx={{ "&:last-child td": { border: 0 } }}>
                      <TableCell sx={{ pl: 0 }}>
                        <Stack direction="row" spacing={1.25} alignItems="center">
                          <Typography sx={{ width: 20, color: "text.secondary", fontFamily: '"Oxanium", sans-serif', fontWeight: 700 }}>{i + 1}</Typography>
                          <Box sx={{ minWidth: 0 }}>
                            <Typography variant="body2" fontWeight={600} noWrap>
                              {p.name}
                            </Typography>
                            {p.category && (
                              <Typography variant="caption" color="text.secondary">
                                {p.category}
                              </Typography>
                            )}
                          </Box>
                        </Stack>
                      </TableCell>
                      <TableCell align="right" sx={{ fontWeight: 700 }}>
                        {formatNumber(p.units)}
                      </TableCell>
                      <TableCell align="right" sx={{ pr: 0, whiteSpace: "nowrap" }}>
                        {formatCredits(p.total)}
                      </TableCell>
                    </TableRow>
                  ))}
                  {top.data.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={3} sx={{ border: 0, color: "text.secondary", pl: 0 }}>
                        Sin ventas de catálogo en el rango
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            ) : (
              <Skeleton variant="rounded" height={240} />
            )}
          </CardContent>
        </Card>
        <TopBalances data={balances.data} />
      </Box>
    </Stack>
  );
}

/** Fase 8: el reporte de ventas del punto de venta vive en Estadísticas → Ventas. */
function SalesReportLink() {
  const navigate = useNavigate();
  return (
    <Button color="secondary" startIcon={<PointOfSaleRounded />} onClick={() => navigate("/estadisticas/ventas")}>
      Reporte de ventas
    </Button>
  );
}

function ExportButton({ range, disabled }: { range: { from: string; to: string }; disabled: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const { blob, fileName } = await api.operationsCsv(range);
      await saveBlob(blob, fileName ?? `movimientos_${range.from.replace(/-/g, "")}_${range.to.replace(/-/g, "")}.csv`);
    } catch (e) {
      toast({ severity: "error", message: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button variant="outlined" color="secondary" startIcon={<FileDownloadRounded />} loading={busy} disabled={disabled} onClick={() => void run()}>
      Exportar CSV
    </Button>
  );
}

function Kpis({ report }: { report?: CreditReport }) {
  const theme = useTheme();
  const items = [
    { label: "Emitidos", value: report && formatCredits(report.issued), icon: <TrendingUpRounded />, color: theme.palette.secondary.main },
    { label: "Consumidos", value: report && formatCredits(report.consumed), icon: <TrendingDownRounded />, color: theme.palette.primary.main },
    {
      label: "Neto",
      value: report && formatSignedCredits(report.net),
      icon: <BalanceRounded />,
      color: "#B07CE8",
      hint: report && report.reversed !== 0 ? `Reversos ${formatSignedCredits(report.reversed)}` : undefined,
    },
    { label: "En circulación", value: report && formatCredits(report.outstanding), icon: <SavingsRounded />, color: "#3DD68C", hint: "Saldo total actual" },
    { label: "Operaciones", value: report && formatNumber(report.operations), icon: <ReceiptLongRounded />, color: "#F5B94A" },
    { label: "Clientes activos", value: report && formatNumber(report.activeCustomers), icon: <GroupsRounded />, color: "#F28C28", hint: "Con operaciones en el rango" },
  ];
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: "repeat(6, minmax(0, 1fr))", gap: 1.5 }}>
      {items.map((k) => (
        <Card key={k.label}>
          <CardContent sx={{ p: 1.75, "&:last-child": { pb: 1.75 } }}>
            <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.75 }}>
              <Box sx={{ color: k.color, display: "flex", "& svg": { fontSize: 20 } }}>{k.icon}</Box>
              <Typography variant="body2" color="text.secondary" noWrap>
                {k.label}
              </Typography>
            </Stack>
            {k.value ? (
              <Typography sx={{ fontFamily: '"Oxanium", sans-serif', fontWeight: 700, fontSize: 22, lineHeight: 1.15, whiteSpace: "nowrap" }}>{k.value}</Typography>
            ) : (
              <Skeleton width="70%" height={28} />
            )}
            <Typography variant="caption" color="text.secondary" noWrap component="div" sx={{ minHeight: 18 }}>
              {k.hint ?? " "}
            </Typography>
          </CardContent>
        </Card>
      ))}
    </Box>
  );
}

function DailyChart({ report }: { report: CreditReport }) {
  const theme = useTheme();
  const days = report.byDay;
  const many = days.length > 14;
  const labels = useMemo(() => days.map((d) => d.date), [days]);
  const tick = (date: string) => {
    const d = parseLocalDate(date);
    return many ? String(d.getDate()) : d.toLocaleDateString("es-MX", { weekday: "short", day: "numeric" });
  };
  const long = (date: string) => parseLocalDate(date).toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long" });
  const muted = alpha(theme.palette.text.primary, 0.6);
  const empty = days.every((d) => d.issued === 0 && d.consumed === 0);

  return (
    <Box sx={{ position: "relative", mt: 1 }}>
      <BarChart
        height={290}
        margin={{ left: 8, right: 8, top: 8, bottom: 4 }}
        borderRadius={4}
        grid={{ horizontal: true }}
        xAxis={[
          {
            scaleType: "band",
            data: labels,
            categoryGapRatio: many ? 0.25 : 0.4,
            barGapRatio: 0.15,
            valueFormatter: (v: string, ctx) => (ctx.location === "tick" ? tick(v) : long(v)),
            tickLabelStyle: { fill: muted, fontSize: 12 },
            disableTicks: true,
          },
        ]}
        yAxis={[
          {
            width: 56,
            valueFormatter: (v: number) => formatNumber(v),
            tickLabelStyle: { fill: muted, fontSize: 12 },
            disableLine: true,
            disableTicks: true,
          },
        ]}
        series={[
          { data: days.map((d) => d.issued), label: "Emitidos", color: theme.palette.secondary.main, valueFormatter: (v) => formatCredits(v ?? 0) },
          { data: days.map((d) => d.consumed), label: "Consumidos", color: theme.palette.primary.main, valueFormatter: (v) => formatCredits(v ?? 0) },
        ]}
        slotProps={{ legend: { position: { vertical: "top", horizontal: "end" } } }}
        sx={{
          "& .MuiChartsGrid-line": { stroke: alpha("#fff", 0.07) },
          "& .MuiChartsAxis-line": { stroke: alpha("#fff", 0.15) },
          "& .MuiChartsLegend-label": { color: theme.palette.text.secondary, fontSize: 13 },
        }}
      />
      {empty && (
        <Typography color="text.secondary" sx={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", pointerEvents: "none" }}>
          Sin movimientos en el rango
        </Typography>
      )}
    </Box>
  );
}

function TopBalances({ data }: { data?: { id: number; name: string; nickname: string | null; balance: number; hasPhoto: boolean; photoVersion: string | null }[] }) {
  const navigate = useNavigate();
  const max = Math.max(1, ...(data ?? []).map((c) => c.balance));
  return (
    <Card>
      <CardContent sx={{ p: 2.5 }}>
        <Stack direction="row" alignItems="center" sx={{ mb: 1.5 }}>
          <Typography variant="h6" sx={{ flex: 1 }}>
            Mayores saldos
          </Typography>
          <Chip size="small" label="Actual" variant="outlined" />
        </Stack>
        {!data && <Skeleton variant="rounded" height={240} />}
        <Stack spacing={1}>
          {data?.map((c) => (
            <Stack
              key={c.id}
              direction="row"
              spacing={1.25}
              alignItems="center"
              onClick={() => navigate(`/clientes/${c.id}`)}
              sx={{ cursor: "pointer", borderRadius: "10px", p: 0.5, "&:hover": { background: alpha("#fff", 0.04) } }}
            >
              <CustomerAvatar customer={c} size={30} />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" fontWeight={600} noWrap>
                  {c.nickname ?? c.name}
                </Typography>
                <Box sx={{ height: 4, borderRadius: 2, mt: 0.5, background: alpha("#fff", 0.06), overflow: "hidden" }}>
                  <Box sx={{ height: "100%", width: `${Math.max(0, (c.balance / max) * 100)}%`, background: "#3DD68C", borderRadius: 2 }} />
                </Box>
              </Box>
              <BalanceChip value={c.balance} />
            </Stack>
          ))}
          {data?.length === 0 && <Typography color="text.secondary">Ningún cliente tiene saldo</Typography>}
        </Stack>
      </CardContent>
    </Card>
  );
}
