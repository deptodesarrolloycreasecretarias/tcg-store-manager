// Inventario → Movimientos: kárdex filtrable por producto, tipo y fechas.
import { useEffect, useState } from "react";
import {
  Autocomplete,
  Card,
  Chip,
  IconButton,
  MenuItem,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import FilterAltOffRounded from "@mui/icons-material/FilterAltOffRounded";
import SwapVertRounded from "@mui/icons-material/SwapVertRounded";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api, qk } from "../../api/endpoints";
import { INVENTORY_TYPE_META, inventoryApi, vqk, type InventoryMovementType } from "../../api/sales";
import type { Product } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { formatMoney } from "../../utils/credits";
import { formatDateTime } from "../../utils/format";

const TYPES = Object.keys(INVENTORY_TYPE_META) as InventoryMovementType[];

export function MovementsTab() {
  const { isAdmin } = useAuth();
  const [product, setProduct] = useState<Product | null>(null);
  const [type, setType] = useState<InventoryMovementType | "">("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(0);
  const limit = 25;
  useEffect(() => setPage(0), [product?.id, type, from, to]);
  const params = { productId: product?.id, type: type || undefined, from: from || undefined, to: to || undefined, limit, offset: page * limit };
  const { data, isLoading, error } = useQuery({ queryKey: vqk.inventoryMovements(params), queryFn: () => inventoryApi.movements(params), placeholderData: keepPreviousData });
  const allParams = { status: "all" as const };
  const { data: products } = useQuery({ queryKey: qk.productList(allParams), queryFn: () => api.products(allParams) });
  const filtered = !!(product || type || from || to);
  const cols = isAdmin ? 8 : 7;

  return (
    <Card>
      <Stack direction="row" spacing={1.5} alignItems="center" sx={{ p: 2, pb: 1.5 }} flexWrap="wrap" useFlexGap>
        <Autocomplete
          options={(products ?? []).filter((p) => p.trackStock)}
          value={product}
          onChange={(_, p) => setProduct(p)}
          getOptionLabel={(p) => p.name}
          isOptionEqualToValue={(a, b) => a.id === b.id}
          size="small"
          sx={{ width: 280 }}
          renderInput={(params) => <TextField {...params} label="Producto" placeholder="Todos" />}
        />
        <TextField select size="small" label="Tipo" value={type} onChange={(e) => setType(e.target.value as InventoryMovementType | "")} slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }} sx={{ width: 190 }}>
          <MenuItem value="">Todos</MenuItem>
          {TYPES.map((t) => (
            <MenuItem key={t} value={t}>
              {INVENTORY_TYPE_META[t].label}
            </MenuItem>
          ))}
        </TextField>
        <TextField size="small" type="date" label="Desde" value={from} onChange={(e) => setFrom(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} sx={{ width: 160 }} />
        <TextField size="small" type="date" label="Hasta" value={to} onChange={(e) => setTo(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} sx={{ width: 160 }} />
        {filtered && (
          <Tooltip title="Quitar filtros">
            <IconButton
              aria-label="Quitar filtros"
              onClick={() => {
                setProduct(null);
                setType("");
                setFrom("");
                setTo("");
              }}
            >
              <FilterAltOffRounded />
            </IconButton>
          </Tooltip>
        )}
      </Stack>
      {error && <ApiErrorAlert error={error} sx={{ mx: 2, mb: 2 }} />}
      <TableContainer>
        <Table size="small" sx={{ "& td, & th": { py: 0.9 } }}>
          <TableHead>
            <TableRow>
              <TableCell sx={{ pl: 2.5 }}>Fecha</TableCell>
              <TableCell>Producto</TableCell>
              <TableCell>Tipo</TableCell>
              <TableCell align="right">Unidades</TableCell>
              <TableCell align="right">Existencia</TableCell>
              {isAdmin && <TableCell align="right">Costo</TableCell>}
              <TableCell>Detalle</TableCell>
              <TableCell sx={{ pr: 2.5 }}>Usuario</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {isLoading &&
              [0, 1, 2, 3].map((i) => (
                <TableRow key={i}>
                  <TableCell colSpan={cols} sx={{ px: 2.5 }}>
                    <Skeleton height={28} />
                  </TableCell>
                </TableRow>
              ))}
            {data?.items.map((m) => {
              const meta = INVENTORY_TYPE_META[m.type] ?? { label: m.type, color: "#9AA3B5" };
              return (
                <TableRow key={m.id} hover>
                  <TableCell sx={{ pl: 2.5, whiteSpace: "nowrap", color: "text.secondary" }}>{formatDateTime(m.createdAt)}</TableCell>
                  <TableCell sx={{ fontWeight: 600 }}>{m.productName}</TableCell>
                  <TableCell>
                    <Chip size="small" label={meta.label} sx={{ color: meta.color, background: alpha(meta.color, 0.12), border: `1px solid ${alpha(meta.color, 0.3)}`, height: 22 }} />
                  </TableCell>
                  <TableCell align="right" sx={{ fontFamily: '"Oxanium", sans-serif', fontWeight: 700, color: m.units > 0 ? "success.main" : m.units < 0 ? "error.main" : undefined }}>
                    {m.units > 0 ? `+${m.units}` : m.units < 0 ? `−${Math.abs(m.units)}` : "0"}
                  </TableCell>
                  <TableCell align="right" sx={{ fontWeight: 600 }}>
                    {m.stockAfter}
                  </TableCell>
                  {isAdmin && <TableCell align="right" sx={{ color: "text.secondary" }}>{m.unitCost != null ? formatMoney(m.unitCost) : "—"}</TableCell>}
                  <TableCell sx={{ color: "text.secondary" }}>{[m.reason, m.saleId ? `Venta V-${String(m.saleId).padStart(6, "0")}` : null].filter(Boolean).join(" · ") || "—"}</TableCell>
                  <TableCell sx={{ pr: 2.5, color: "text.secondary" }}>{m.userName ?? "—"}</TableCell>
                </TableRow>
              );
            })}
            {data && data.items.length === 0 && (
              <TableRow>
                <TableCell colSpan={cols} sx={{ border: 0, py: 6, textAlign: "center" }}>
                  <SwapVertRounded sx={{ fontSize: 44, color: "text.secondary", opacity: 0.4 }} />
                  <Typography color="text.secondary">{filtered ? "No hay movimientos con estos filtros" : "Aún no hay movimientos de inventario"}</Typography>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </TableContainer>
      {data && data.total > limit && (
        <TablePagination
          component="div"
          count={data.total}
          page={page}
          onPageChange={(_, p) => setPage(p)}
          rowsPerPage={limit}
          rowsPerPageOptions={[limit]}
          labelDisplayedRows={({ from: f, to: t, count }) => `${f}–${t} de ${count}`}
        />
      )}
    </Card>
  );
}
