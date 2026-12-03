// Inventario → Entradas: capturar mercancía con el lector (cada escaneo suma 1 a la línea).
import { useMemo, useRef, useState } from "react";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardContent,
  IconButton,
  InputAdornment,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import QrCodeScannerRounded from "@mui/icons-material/QrCodeScannerRounded";
import CloseRounded from "@mui/icons-material/CloseRounded";
import MoveToInboxRounded from "@mui/icons-material/MoveToInboxRounded";
import AddRounded from "@mui/icons-material/AddRounded";
import RemoveRounded from "@mui/icons-material/RemoveRounded";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { errorMessage } from "../../api/client";
import { api, qk } from "../../api/endpoints";
import { inventoryApi, invalidateInventory } from "../../api/sales";
import type { Product } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { MoneyField } from "../../components/MoneyField";
import { useToast } from "../../components/Toast";
import { useBarcodeScanner } from "../../hooks/useBarcodeScanner";
import { formatMoney, fromCents, parseAmountOrZero, toCents } from "../../utils/credits";
import { normalizeSearch } from "../../utils/format";

type EntryLine = { product: Product; units: string; cost: string };

export function EntriesTab() {
  const { isAdmin } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [lines, setLines] = useState<EntryLine[]>([]);
  const [note, setNote] = useState("");
  const [code, setCode] = useState("");
  const [warning, setWarning] = useState<string | null>(null);
  const [lastId, setLastId] = useState<number | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const params = { status: "active" as const };
  const { data: products } = useQuery({ queryKey: qk.productList(params), queryFn: () => api.products(params) });
  const tracked = useMemo(() => (products ?? []).filter((p) => p.trackStock), [products]);

  const addOne = (p: Product) => {
    if (!p.trackStock) {
      setWarning(`${p.name} no controla existencias; actívalo en Productos para registrar entradas.`);
      return;
    }
    setWarning(null);
    setLastId(p.id);
    setLines((ls) => {
      const i = ls.findIndex((l) => l.product.id === p.id);
      if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, units: String((Number(l.units) || 0) + 1) } : l));
      return [...ls, { product: p, units: "1", cost: isAdmin && p.cost != null ? String(p.cost) : "" }];
    });
  };

  const handleCode = async (raw: string) => {
    const c = raw.trim();
    if (!c) return;
    const local = products?.find((p) => (p.barcodes ?? []).includes(c));
    if (local) return addOne(local);
    try {
      const p = await inventoryApi.byCode(c);
      if (p) addOne(p);
      else setWarning(`Código ${c} no registrado${isAdmin ? ": dalo de alta en Productos" : ""}`);
    } catch (e) {
      toast({ severity: "error", message: errorMessage(e) });
    }
  };

  useBarcodeScanner({ onScan: (c) => void handleCode(c) });

  const parsed = lines.map((l) => ({
    l,
    units: /^\d{1,6}$/.test(l.units) && Number(l.units) >= 1 ? Number(l.units) : null,
    cost: l.cost === "" ? undefined : parseAmountOrZero(l.cost),
  }));
  const valid = lines.length > 0 && parsed.every((x) => x.units !== null && x.cost !== null);
  const totalUnits = parsed.reduce((a, x) => a + (x.units ?? 0), 0);
  const totalCostC = parsed.reduce((a, x) => a + (x.units ?? 0) * toCents(x.cost ?? 0), 0);

  const m = useMutation({
    mutationFn: () =>
      inventoryApi.entry({
        note: note.trim() || undefined,
        lines: parsed.map((x) => ({ productId: x.l.product.id, units: x.units!, ...(isAdmin && x.cost !== undefined && x.cost !== null ? { unitCost: x.cost } : {}) })),
      }),
    onSuccess: (r) => {
      invalidateInventory(qc);
      toast({ title: "Entrada registrada", message: `${totalUnits} ${totalUnits === 1 ? "unidad" : "unidades"} en ${r?.movements?.length ?? lines.length} ${lines.length === 1 ? "producto" : "productos"}` });
      setLines([]);
      setNote("");
      setLastId(null);
      codeRef.current?.focus();
    },
  });

  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", lg: "minmax(0, 1fr) 320px" }, gap: 2, alignItems: "start" }}>
      <Card>
        <CardContent sx={{ p: 2.5 }}>
          <Stack direction="row" spacing={1.5} alignItems="center">
            <TextField
              fullWidth
              autoFocus
              inputRef={codeRef}
              label="Escanear código"
              placeholder="Escanea con el lector o escribe el código y presiona Enter"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleCode(code);
                  setCode("");
                }
              }}
              slotProps={{
                htmlInput: { autoComplete: "off" },
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <QrCodeScannerRounded />
                    </InputAdornment>
                  ),
                },
              }}
            />
            <Autocomplete
              options={tracked}
              value={null}
              blurOnSelect
              onChange={(_, p) => p && addOne(p)}
              getOptionLabel={(p) => p.name}
              filterOptions={(opts, s) => {
                const q = normalizeSearch(s.inputValue);
                return q ? opts.filter((p) => normalizeSearch(`${p.name} ${p.category ?? ""}`).includes(q)).slice(0, 30) : opts.slice(0, 30);
              }}
              noOptionsText="Sin productos con control de stock"
              sx={{ width: 300, flexShrink: 0 }}
              renderInput={(params) => <TextField {...params} label="Agregar producto" placeholder="Buscar por nombre" />}
            />
          </Stack>
          {warning && (
            <Alert severity="warning" variant="outlined" onClose={() => setWarning(null)} sx={{ mt: 1.5 }}>
              {warning}
            </Alert>
          )}
          <Table size="small" sx={{ mt: 2, "& td, & th": { py: 0.75 } }}>
            <TableHead>
              <TableRow>
                <TableCell sx={{ pl: 0 }}>Producto</TableCell>
                <TableCell align="right">Existencia</TableCell>
                <TableCell align="center">Unidades</TableCell>
                {isAdmin && <TableCell align="right">Costo unitario</TableCell>}
                <TableCell align="right" sx={{ pr: 0 }} />
              </TableRow>
            </TableHead>
            <TableBody>
              {parsed.map(({ l, units, cost }) => (
                <TableRow key={l.product.id} sx={{ background: lastId === l.product.id ? alpha("#3DD68C", 0.08) : undefined, transition: "background .3s" }}>
                  <TableCell sx={{ pl: 0 }}>
                    <Typography variant="body2" fontWeight={600}>
                      {l.product.name}
                    </Typography>
                    {l.product.category && (
                      <Typography variant="caption" color="text.secondary">
                        {l.product.category}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell align="right" sx={{ color: "text.secondary", whiteSpace: "nowrap" }}>
                    {l.product.stock ?? 0}
                    {units !== null && (
                      <Box component="span" sx={{ color: "success.main", fontWeight: 700 }}>
                        {" "}
                        → {(l.product.stock ?? 0) + units}
                      </Box>
                    )}
                  </TableCell>
                  <TableCell align="center">
                    <Stack direction="row" spacing={0.5} alignItems="center" justifyContent="center">
                      <IconButton size="small" aria-label="Quitar uno" onClick={() => setLines((ls) => ls.map((x) => (x.product.id === l.product.id ? { ...x, units: String(Math.max(1, (Number(x.units) || 1) - 1)) } : x)))}>
                        <RemoveRounded fontSize="small" />
                      </IconButton>
                      <TextField
                        size="small"
                        value={l.units}
                        error={units === null}
                        onChange={(e) => setLines((ls) => ls.map((x) => (x.product.id === l.product.id ? { ...x, units: e.target.value.replace(/\D/g, "").slice(0, 6) } : x)))}
                        slotProps={{ htmlInput: { inputMode: "numeric", "aria-label": `Unidades de ${l.product.name}`, style: { textAlign: "center" } } }}
                        sx={{ width: 76 }}
                      />
                      <IconButton size="small" aria-label="Agregar uno" onClick={() => addOne(l.product)}>
                        <AddRounded fontSize="small" />
                      </IconButton>
                    </Stack>
                  </TableCell>
                  {isAdmin && (
                    <TableCell align="right">
                      <MoneyField
                        size="small"
                        allowZero
                        placeholder="Opcional"
                        value={l.cost}
                        error={cost === null}
                        helperText={undefined}
                        onChange={(v) => setLines((ls) => ls.map((x) => (x.product.id === l.product.id ? { ...x, cost: v } : x)))}
                        slotProps={{ htmlInput: { "aria-label": `Costo de ${l.product.name}` } }}
                        sx={{ width: 130 }}
                      />
                    </TableCell>
                  )}
                  <TableCell align="right" sx={{ pr: 0 }}>
                    <Tooltip title="Quitar">
                      <IconButton size="small" aria-label="Quitar" onClick={() => setLines((ls) => ls.filter((x) => x.product.id !== l.product.id))}>
                        <CloseRounded fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              ))}
              {lines.length === 0 && (
                <TableRow>
                  <TableCell colSpan={isAdmin ? 5 : 4} sx={{ border: 0, py: 6, textAlign: "center", color: "text.secondary" }}>
                    <MoveToInboxRounded sx={{ fontSize: 44, opacity: 0.35, display: "block", mx: "auto" }} />
                    Escanea los productos que llegaron: cada lectura suma una unidad.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Card sx={{ position: { lg: "sticky" }, top: 0 }}>
        <CardContent sx={{ p: 2.5 }}>
          <Typography variant="h6" sx={{ mb: 1.5 }}>
            Entrada de mercancía
          </Typography>
          <Stack spacing={0.75} sx={{ mb: 2 }}>
            <Stack direction="row" justifyContent="space-between">
              <Typography color="text.secondary">Productos</Typography>
              <Typography fontWeight={700}>{lines.length}</Typography>
            </Stack>
            <Stack direction="row" justifyContent="space-between">
              <Typography color="text.secondary">Unidades</Typography>
              <Typography fontWeight={700}>{totalUnits}</Typography>
            </Stack>
            {isAdmin && totalCostC > 0 && (
              <Stack direction="row" justifyContent="space-between">
                <Typography color="text.secondary">Costo total</Typography>
                <Typography fontWeight={700}>{formatMoney(fromCents(totalCostC))}</Typography>
              </Stack>
            )}
          </Stack>
          <TextField fullWidth label="Nota (opcional)" placeholder="Ej. Pedido del distribuidor, factura 123" value={note} onChange={(e) => setNote(e.target.value)} slotProps={{ htmlInput: { maxLength: 200 } }} />
          {isAdmin && (
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1 }}>
              El costo capturado se guarda como el último costo del producto.
            </Typography>
          )}
          <ApiErrorAlert error={m.error} sx={{ mt: 1.5 }} />
          <Button fullWidth size="large" variant="contained" color="secondary" startIcon={<MoveToInboxRounded />} disabled={!valid} loading={m.isPending} onClick={() => m.mutate()} sx={{ mt: 2, minHeight: 52 }}>
            Registrar entrada
          </Button>
          {lines.length > 0 && (
            <Button fullWidth color="inherit" onClick={() => setLines([])} disabled={m.isPending} sx={{ mt: 1, color: "text.secondary" }}>
              Vaciar
            </Button>
          )}
        </CardContent>
      </Card>
    </Box>
  );
}
