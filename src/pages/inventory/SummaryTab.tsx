// Inventario → Resumen (ADMIN): valor del inventario a costo y a precio de venta, y existencias bajas.
import { Box, Card, CardContent, Chip, Skeleton, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import Inventory2Rounded from "@mui/icons-material/Inventory2Rounded";
import WidgetsRounded from "@mui/icons-material/WidgetsRounded";
import PaidRounded from "@mui/icons-material/PaidRounded";
import SellRounded from "@mui/icons-material/SellRounded";
import TrendingUpRounded from "@mui/icons-material/TrendingUpRounded";
import WarningAmberRounded from "@mui/icons-material/WarningAmberRounded";
import { useQuery } from "@tanstack/react-query";
import { inventoryApi, vqk } from "../../api/sales";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { formatMoney, formatNumber, subCredits } from "../../utils/credits";
import { Kpi } from "../stats/statsCommon";

export function SummaryTab() {
  const { data, error } = useQuery({ queryKey: vqk.inventorySummary, queryFn: inventoryApi.summary });
  const potential = data ? subCredits(data.saleValue, data.costValue) : undefined;
  return (
    <Stack spacing={2}>
      <ApiErrorAlert error={error} />
      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "repeat(2, minmax(0, 1fr))", lg: "repeat(5, minmax(0, 1fr))" }, gap: 1.5 }}>
        <Kpi label="Productos con stock" value={data && formatNumber(data.products)} icon={<Inventory2Rounded />} color="#2FA3E6" hint="Activos que controlan existencias" />
        <Kpi label="Unidades" value={data && formatNumber(data.units)} icon={<WidgetsRounded />} color="#F5B94A" />
        <Kpi label="Valor a costo" value={data && formatMoney(data.costValue)} icon={<PaidRounded />} color="#B07CE8" hint="Sin contar productos sin costo" />
        <Kpi label="Valor a precio de venta" value={data && formatMoney(data.saleValue)} icon={<SellRounded />} color="#3DD68C" />
        <Kpi label="Ganancia potencial" value={potential !== undefined ? formatMoney(potential) : undefined} icon={<TrendingUpRounded />} color="#F28C28" hint="Venta − costo (aproximada)" />
      </Box>
      <Card>
        <CardContent sx={{ p: 2.5 }}>
          <Stack direction="row" spacing={1.25} alignItems="center" sx={{ mb: 1.5 }}>
            <WarningAmberRounded color="warning" />
            <Typography variant="h6" sx={{ flex: 1 }}>
              Existencias bajas
            </Typography>
            {data && <Chip size="small" label={data.lowStock.length} color={data.lowStock.length ? "warning" : "default"} />}
          </Stack>
          {!data && <Skeleton variant="rounded" height={160} />}
          {data && data.lowStock.length === 0 && <Typography color="text.secondary">Ningún producto está por debajo de su existencia mínima.</Typography>}
          {data && data.lowStock.length > 0 && (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell sx={{ pl: 0 }}>Producto</TableCell>
                  <TableCell>Categoría</TableCell>
                  <TableCell align="right">Existencia</TableCell>
                  <TableCell align="right" sx={{ pr: 0 }}>
                    Mínimo
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {data.lowStock.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell sx={{ pl: 0, fontWeight: 600 }}>{p.name}</TableCell>
                    <TableCell sx={{ color: "text.secondary" }}>{p.category ?? "—"}</TableCell>
                    <TableCell align="right" sx={{ fontWeight: 700, color: (p.stock ?? 0) <= 0 ? "error.main" : "warning.main" }}>
                      {p.stock ?? 0}
                    </TableCell>
                    <TableCell align="right" sx={{ pr: 0, color: "text.secondary" }}>
                      {p.minStock ?? "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </Stack>
  );
}
