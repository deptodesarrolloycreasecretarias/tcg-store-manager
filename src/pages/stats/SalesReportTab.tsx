// Fase 8: reporte de ventas (ADMIN): por día, por categoría, por producto y por usuario; ganancia y CSV.
import { useMemo, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  LinearProgress,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
  alpha,
  useTheme,
} from "@mui/material";
import FileDownloadRounded from "@mui/icons-material/FileDownloadRounded";
import PointOfSaleRounded from "@mui/icons-material/PointOfSaleRounded";
import PaymentsRounded from "@mui/icons-material/PaymentsRounded";
import TollRounded from "@mui/icons-material/TollRounded";
import LocalOfferRounded from "@mui/icons-material/LocalOfferRounded";
import BlockRounded from "@mui/icons-material/BlockRounded";
import TrendingUpRounded from "@mui/icons-material/TrendingUpRounded";
import { BarChart } from "@mui/x-charts/BarChart";
import { useQuery } from "@tanstack/react-query";
import { errorMessage } from "../../api/client";
import { salesApi, vqk, type SalesReport } from "../../api/sales";
import { useToast } from "../../components/Toast";
import { formatCredits, formatMoney, formatNumber, sumCredits } from "../../utils/credits";
import { localDate, parseLocalDate } from "../../utils/dates";
import { saveBlob } from "../../utils/download";
import { Kpi, RangeControls, chartSx, rangeValid, type DateRangeValue } from "./statsCommon";

export function SalesReportTab() {
  const [range, setRange] = useState<DateRangeValue>(() => {
    const n = new Date();
    return { from: localDate(new Date(n.getFullYear(), n.getMonth(), 1)), to: localDate(n) };
  });
  const valid = rangeValid(range);
  const report = useQuery({ queryKey: vqk.salesReport(range), queryFn: () => salesApi.report(range), enabled: valid });
  const r = report.data;
  const profit = r ? sumCredits(r.byCategory.map((c) => c.profit)) : undefined;

  return (
    <Stack spacing={2}>
      <Card>
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ p: 2 }} flexWrap="wrap" useFlexGap>
          <RangeControls value={range} onChange={setRange} presets={["30", "90", "12m", "year"]} />
          <Box sx={{ flex: 1 }} />
          <ExportButton range={range} disabled={!valid} />
        </Stack>
        {report.isFetching && <LinearProgress sx={{ height: 2 }} />}
      </Card>
      {!valid && <Alert severity="warning">Revisa el rango: la fecha inicial debe ser anterior o igual a la final.</Alert>}
      {report.error && <Alert severity="error">{errorMessage(report.error)}</Alert>}

      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "repeat(3, minmax(0, 1fr))", xl: "repeat(6, minmax(0, 1fr))" }, gap: 1.5 }}>
        <Kpi label="Vendido" value={r && formatMoney(r.total)} icon={<PointOfSaleRounded />} color="#D23C46" hint={r ? `${formatNumber(r.count)} ventas` : undefined} />
        <Kpi label="En efectivo" value={r && formatMoney(r.cash)} icon={<PaymentsRounded />} color="#3DD68C" />
        <Kpi label="Con créditos" value={r && formatCredits(r.credits)} icon={<TollRounded />} color="#2FA3E6" />
        <Kpi label="Descuentos" value={r && formatMoney(r.discount)} icon={<LocalOfferRounded />} color="#F5B94A" />
        <Kpi label="Canceladas" value={r && formatNumber(r.cancelled.count)} icon={<BlockRounded />} color="#9AA3B5" hint={r ? formatMoney(r.cancelled.total) : undefined} />
        <Kpi
          label="Ganancia"
          value={profit !== undefined ? formatMoney(profit) : undefined}
          icon={<TrendingUpRounded />}
          color="#B07CE8"
          hint={r?.linesWithoutCost ? `${r.linesWithoutCost} líneas sin costo no cuentan` : "Solo líneas con costo"}
        />
      </Box>

      <Card>
        <CardContent sx={{ p: 2.5 }}>
          <Typography variant="h6">Ventas por día</Typography>
          <Typography variant="body2" color="text.secondary">
            Cobrado en efectivo y en créditos (solo ventas completadas).
          </Typography>
          {r ? <DailyChart report={r} /> : <Skeleton variant="rounded" height={280} sx={{ mt: 2 }} />}
        </CardContent>
      </Card>

      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", lg: "minmax(0, 1fr) minmax(0, 1fr)" }, gap: 2 }}>
        <Card>
          <CardContent sx={{ p: 2.5 }}>
            <Typography variant="h6" sx={{ mb: 1 }}>
              Por categoría
            </Typography>
            {!r && <Skeleton variant="rounded" height={200} />}
            {r && (
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell sx={{ pl: 0 }}>Categoría</TableCell>
                    <TableCell align="right">Unidades</TableCell>
                    <TableCell align="right">Vendido</TableCell>
                    <TableCell align="right" sx={{ pr: 0 }}>
                      Ganancia
                    </TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {r.byCategory.map((c) => (
                    <TableRow key={c.category ?? "—"} sx={{ "&:last-child td": { border: 0 } }}>
                      <TableCell sx={{ pl: 0, fontWeight: 600 }}>{c.category ?? "Sin categoría"}</TableCell>
                      <TableCell align="right">{formatNumber(c.units)}</TableCell>
                      <TableCell align="right" sx={{ fontWeight: 700 }}>
                        {formatMoney(c.total)}
                      </TableCell>
                      <TableCell align="right" sx={{ pr: 0, color: c.profit < 0 ? "error.main" : c.cost > 0 ? "success.main" : "text.secondary" }}>
                        {c.cost > 0 ? formatMoney(c.profit) : "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                  {r.byCategory.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={4} sx={{ border: 0, pl: 0, color: "text.secondary" }}>
                        Sin ventas en el rango
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardContent sx={{ p: 2.5 }}>
            <Typography variant="h6" sx={{ mb: 1 }}>
              Por usuario
            </Typography>
            {!r && <Skeleton variant="rounded" height={200} />}
            {r && (
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell sx={{ pl: 0 }}>Usuario</TableCell>
                    <TableCell align="right">Ventas</TableCell>
                    <TableCell align="right" sx={{ pr: 0 }}>
                      Vendido
                    </TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {r.byUser.map((u, i) => (
                    <TableRow key={u.userName ?? i} sx={{ "&:last-child td": { border: 0 } }}>
                      <TableCell sx={{ pl: 0, fontWeight: 600 }}>{u.userName ?? "—"}</TableCell>
                      <TableCell align="right">{formatNumber(u.count)}</TableCell>
                      <TableCell align="right" sx={{ pr: 0, fontWeight: 700 }}>
                        {formatMoney(u.total)}
                      </TableCell>
                    </TableRow>
                  ))}
                  {r.byUser.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={3} sx={{ border: 0, pl: 0, color: "text.secondary" }}>
                        Sin ventas en el rango
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </Box>

      <Card>
        <CardContent sx={{ p: 2.5 }}>
          <Typography variant="h6" sx={{ mb: 1 }}>
            Productos más vendidos
          </Typography>
          {!r && <Skeleton variant="rounded" height={240} />}
          {r && (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell sx={{ pl: 0, width: 36 }}>#</TableCell>
                  <TableCell>Producto</TableCell>
                  <TableCell>Categoría</TableCell>
                  <TableCell align="right">Unidades</TableCell>
                  <TableCell align="right">Vendido</TableCell>
                  <TableCell align="right">Costo</TableCell>
                  <TableCell align="right" sx={{ pr: 0 }}>
                    Ganancia
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {r.byProduct.map((p, i) => (
                  <TableRow key={p.productId} sx={{ "&:last-child td": { border: 0 } }}>
                    <TableCell sx={{ pl: 0, color: "text.secondary", fontFamily: '"Oxanium", sans-serif', fontWeight: 700 }}>{i + 1}</TableCell>
                    <TableCell sx={{ fontWeight: 600 }}>{p.name}</TableCell>
                    <TableCell sx={{ color: "text.secondary" }}>{p.category ?? "—"}</TableCell>
                    <TableCell align="right">{formatNumber(p.units)}</TableCell>
                    <TableCell align="right" sx={{ fontWeight: 700 }}>
                      {formatMoney(p.total)}
                    </TableCell>
                    <TableCell align="right" sx={{ color: "text.secondary" }}>
                      {p.cost > 0 ? formatMoney(p.cost) : "—"}
                    </TableCell>
                    <TableCell align="right" sx={{ pr: 0, color: p.profit < 0 ? "error.main" : p.cost > 0 ? "success.main" : "text.secondary" }}>
                      {p.cost > 0 ? formatMoney(p.profit) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
                {r.byProduct.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} sx={{ border: 0, pl: 0, color: "text.secondary" }}>
                      Sin ventas de productos del catálogo en el rango
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </Stack>
  );
}

function ExportButton({ range, disabled }: { range: DateRangeValue; disabled: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const { blob, fileName } = await salesApi.csv(range);
      await saveBlob(blob, fileName ?? `ventas_${range.from.replace(/-/g, "")}_${range.to.replace(/-/g, "")}.csv`);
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

function DailyChart({ report }: { report: SalesReport }) {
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
            valueFormatter: (v: string, ctx) => (ctx.location === "tick" ? tick(v) : long(v)),
            tickLabelStyle: { fill: muted, fontSize: 12 },
            disableTicks: true,
          },
        ]}
        yAxis={[{ width: 64, valueFormatter: (v: number) => formatMoney(v), tickLabelStyle: { fill: muted, fontSize: 12 }, disableLine: true, disableTicks: true }]}
        series={[
          { data: days.map((d) => d.cash), label: "Efectivo", stack: "total", color: "#3DD68C", valueFormatter: (v) => formatMoney(v ?? 0) },
          { data: days.map((d) => d.credits), label: "Créditos", stack: "total", color: theme.palette.secondary.main, valueFormatter: (v) => formatCredits(v ?? 0) },
        ]}
        slotProps={{ legend: { position: { vertical: "top", horizontal: "end" } } }}
        sx={{ ...chartSx, "& .MuiChartsLegend-label": { color: theme.palette.text.secondary, fontSize: 13 } }}
      />
      {days.length === 0 && (
        <Typography color="text.secondary" sx={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", pointerEvents: "none" }}>
          Sin ventas en el rango
        </Typography>
      )}
    </Box>
  );
}
