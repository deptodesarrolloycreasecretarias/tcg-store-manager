// Inventario → Productos (antes Créditos → Catálogo). Fase 8: códigos de barras, costo y margen
// (solo ADMIN), existencia mínima y filtro de existencias bajas.
import { useState } from "react";
import {
  Autocomplete,
  Box,
  Button,
  Card,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  InputAdornment,
  MenuItem,
  Skeleton,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import AddRounded from "@mui/icons-material/AddRounded";
import EditRounded from "@mui/icons-material/EditRounded";
import SearchRounded from "@mui/icons-material/SearchRounded";
import TuneRounded from "@mui/icons-material/TuneRounded";
import Inventory2Rounded from "@mui/icons-material/Inventory2Rounded";
import QrCodeScannerRounded from "@mui/icons-material/QrCodeScannerRounded";
import WarningAmberRounded from "@mui/icons-material/WarningAmberRounded";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, qk } from "../../api/endpoints";
import { invalidateProducts } from "../../api/invalidate";
import { inventoryApi, invalidateInventory } from "../../api/sales";
import type { CustomerStatus, Game, Product } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AmountField } from "../../components/AmountField";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { MoneyField } from "../../components/MoneyField";
import { useToast } from "../../components/Toast";
import { useBarcodeScanner } from "../../hooks/useBarcodeScanner";
import { useDebounced } from "../../hooks/useDebounced";
import { formatMoney, parseAmount, parseAmountOrZero, subCredits } from "../../utils/credits";

export function ProductsTab() {
  const { isAdmin } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState("");
  const [status, setStatus] = useState<CustomerStatus>("active");
  const [category, setCategory] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [editing, setEditing] = useState<Product | "new" | null>(null);
  const [newCode, setNewCode] = useState<string | undefined>(undefined);
  const [adjusting, setAdjusting] = useState<Product | null>(null);
  const q = useDebounced(text.trim(), 200);
  const params = { q: q || undefined, status, category: category || undefined, lowStock: lowOnly || undefined };
  const { data, isLoading, error } = useQuery({ queryKey: qk.productList(params), queryFn: () => api.products(params) });
  const { data: categories } = useQuery({ queryKey: qk.productCategories, queryFn: api.productCategories });
  const { data: games } = useQuery({ queryKey: qk.games, queryFn: api.games });
  const gameById = new Map((games ?? []).map((g) => [g.id, g]));

  // Escanear con el foco fuera de un campo: busca el producto por su código; si no existe, el ADMIN lo da de alta.
  useBarcodeScanner({
    enabled: !editing && !adjusting,
    onScan: async (code) => {
      try {
        const p = await inventoryApi.byCode(code);
        if (p) {
          setText(code);
          if (isAdmin) setEditing(p);
        } else if (isAdmin) {
          setNewCode(code);
          setEditing("new");
        } else {
          toast({ severity: "warning", message: `Código ${code} no registrado` });
        }
      } catch (e) {
        toast({ severity: "error", message: (e as Error).message });
      }
    },
  });

  const toggle = useMutation({
    mutationFn: (p: Product) => api.updateProduct(p.id, { active: !p.active }),
    onSuccess: (p) => {
      invalidateProducts(qc);
      toast({ message: `${p.name} ${p.active ? "activado" : "desactivado"}` });
    },
    onError: (e) => toast({ severity: "error", message: (e as Error).message }),
  });

  const cols = 6 + (isAdmin ? 4 : 0);
  return (
    <Card>
      <Stack direction="row" spacing={1.5} alignItems="center" sx={{ p: 2, pb: 1.5 }} flexWrap="wrap" useFlexGap>
        <TextField
          size="small"
          placeholder="Buscar producto o código…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> }, htmlInput: { "aria-label": "Buscar producto" } }}
          sx={{ width: 260 }}
        />
        <TextField select size="small" label="Categoría" slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }} value={category} onChange={(e) => setCategory(e.target.value)} sx={{ width: 170 }}>
          <MenuItem value="">Todas</MenuItem>
          {categories?.map((c) => (
            <MenuItem key={c} value={c}>
              {c}
            </MenuItem>
          ))}
        </TextField>
        <ToggleButtonGroup exclusive size="small" value={status} onChange={(_, v) => v && setStatus(v)}>
          <ToggleButton value="active">Activos</ToggleButton>
          <ToggleButton value="inactive">Inactivos</ToggleButton>
          <ToggleButton value="all">Todos</ToggleButton>
        </ToggleButtonGroup>
        <Chip
          icon={<WarningAmberRounded />}
          label="Existencias bajas"
          color={lowOnly ? "warning" : "default"}
          variant={lowOnly ? "filled" : "outlined"}
          onClick={() => setLowOnly((v) => !v)}
          aria-pressed={lowOnly}
        />
        <Box sx={{ flex: 1 }} />
        {isAdmin && (
          <Button
            variant="contained"
            startIcon={<AddRounded />}
            onClick={() => {
              setNewCode(undefined);
              setEditing("new");
            }}
          >
            Nuevo producto
          </Button>
        )}
      </Stack>
      {error && <ApiErrorAlert error={error} sx={{ mx: 2, mb: 2 }} />}
      <TableContainer>
        <Table size="small" sx={{ "& td, & th": { py: 1 } }}>
          <TableHead>
            <TableRow>
              <TableCell sx={{ pl: 3 }}>Producto</TableCell>
              <TableCell>Categoría</TableCell>
              <TableCell>Juego</TableCell>
              <TableCell align="right">Precio</TableCell>
              {isAdmin && <TableCell align="right">Costo</TableCell>}
              {isAdmin && <TableCell align="right">Margen</TableCell>}
              <TableCell align="right">Stock</TableCell>
              <TableCell align="right">Mínimo</TableCell>
              {isAdmin && <TableCell align="center">Activo</TableCell>}
              {isAdmin && <TableCell align="right" sx={{ pr: 2 }} />}
            </TableRow>
          </TableHead>
          <TableBody>
            {isLoading &&
              [0, 1, 2, 3, 4].map((i) => (
                <TableRow key={i}>
                  <TableCell colSpan={cols} sx={{ px: 3 }}>
                    <Skeleton height={32} />
                  </TableCell>
                </TableRow>
              ))}
            {data?.map((p) => {
              const g = p.gameId ? gameById.get(p.gameId) : undefined;
              const codes = p.barcodes ?? [];
              const margin = p.cost != null ? subCredits(p.price, p.cost) : null;
              return (
                <TableRow key={p.id} hover sx={{ opacity: p.active ? 1 : 0.5 }}>
                  <TableCell sx={{ pl: 3 }}>
                    <Typography fontWeight={600} variant="body2">
                      {p.name}
                    </Typography>
                    {codes.length > 0 && (
                      <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: "tabular-nums" }}>
                        <QrCodeScannerRounded sx={{ fontSize: 13, mr: 0.5, verticalAlign: "-2px" }} />
                        {codes[0]}
                        {codes.length > 1 ? ` +${codes.length - 1}` : ""}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell sx={{ color: "text.secondary" }}>{p.category ?? "—"}</TableCell>
                  <TableCell>{g ? <GameTag game={g} /> : <Typography color="text.secondary">—</Typography>}</TableCell>
                  <TableCell align="right" sx={{ fontFamily: '"Oxanium", sans-serif', fontWeight: 700, whiteSpace: "nowrap" }}>
                    {formatMoney(p.price)}
                  </TableCell>
                  {isAdmin && (
                    <TableCell align="right" sx={{ whiteSpace: "nowrap", color: "text.secondary" }}>
                      {p.cost != null ? formatMoney(p.cost) : "—"}
                    </TableCell>
                  )}
                  {isAdmin && (
                    <TableCell align="right" sx={{ whiteSpace: "nowrap" }}>
                      {margin !== null ? (
                        <Typography variant="body2" sx={{ color: margin < 0 ? "error.main" : "success.main", fontWeight: 600 }}>
                          {formatMoney(margin)}
                          {p.price > 0 && (
                            <Box component="span" sx={{ color: "text.secondary", fontWeight: 400, ml: 0.5 }}>
                              ({Math.round((margin / p.price) * 100)}%)
                            </Box>
                          )}
                        </Typography>
                      ) : (
                        <Typography variant="body2" color="text.secondary">
                          —
                        </Typography>
                      )}
                    </TableCell>
                  )}
                  <TableCell align="right">
                    {p.trackStock ? (
                      <Chip
                        size="small"
                        label={p.stock ?? 0}
                        color={(p.stock ?? 0) <= 0 ? "error" : p.lowStock ? "warning" : "default"}
                        variant="outlined"
                        icon={p.lowStock ? <WarningAmberRounded /> : undefined}
                        sx={{ minWidth: 44, fontVariantNumeric: "tabular-nums" }}
                      />
                    ) : (
                      <Typography variant="body2" color="text.secondary">
                        No controla
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell align="right" sx={{ color: "text.secondary" }}>
                    {p.trackStock && p.minStock != null ? p.minStock : "—"}
                  </TableCell>
                  {isAdmin && (
                    <TableCell align="center">
                      <Switch size="small" checked={p.active} disabled={toggle.isPending} onChange={() => toggle.mutate(p)} slotProps={{ input: { "aria-label": `Activo: ${p.name}` } }} />
                    </TableCell>
                  )}
                  {isAdmin && (
                    <TableCell align="right" sx={{ pr: 2, whiteSpace: "nowrap" }}>
                      {p.trackStock && (
                        <Tooltip title="Ajustar existencia">
                          <IconButton size="small" aria-label="Ajustar existencia" onClick={() => setAdjusting(p)}>
                            <TuneRounded fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      )}
                      <Tooltip title="Editar">
                        <IconButton size="small" aria-label="Editar" onClick={() => setEditing(p)}>
                          <EditRounded fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
            {data && data.length === 0 && (
              <TableRow>
                <TableCell colSpan={cols} sx={{ py: 6, textAlign: "center", border: 0 }}>
                  <Inventory2Rounded sx={{ fontSize: 44, color: "text.secondary", opacity: 0.4 }} />
                  <Typography color="text.secondary">{lowOnly ? "Ningún producto tiene existencias bajas" : "No hay productos en esta vista"}</Typography>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </TableContainer>
      {editing && (
        <ProductDialog
          product={editing === "new" ? null : editing}
          initialBarcode={editing === "new" ? newCode : undefined}
          categories={categories ?? []}
          games={games ?? []}
          onClose={() => setEditing(null)}
        />
      )}
      {adjusting && <AdjustDialog product={adjusting} onClose={() => setAdjusting(null)} />}
    </Card>
  );
}

export function GameTag({ game }: { game: Game }) {
  return (
    <Stack direction="row" spacing={0.75} alignItems="center">
      <Box sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: game.color, boxShadow: `0 0 8px ${alpha(game.color, 0.8)}` }} />
      <Typography variant="body2">{game.name}</Typography>
    </Stack>
  );
}

/** Formulario de producto (ADMIN). También se abre desde Vender con el código escaneado ya puesto. */
export function ProductDialog({
  product,
  initialBarcode,
  categories,
  games,
  onClose,
  onSaved,
}: {
  product: Product | null;
  initialBarcode?: string;
  categories: string[];
  games: Game[];
  onClose: () => void;
  onSaved?: (p: Product) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(product?.name ?? "");
  const [category, setCategory] = useState(product?.category ?? "");
  const [gameId, setGameId] = useState<number | "">(product?.gameId ?? "");
  const [price, setPrice] = useState(product ? String(product.price) : "");
  const [cost, setCost] = useState(product?.cost != null ? String(product.cost) : "");
  const [trackStock, setTrackStock] = useState(product?.trackStock ?? false);
  const [stock, setStock] = useState(product?.stock != null ? String(product.stock) : "0");
  const [minStock, setMinStock] = useState(product?.minStock != null ? String(product.minStock) : "");
  const [barcodes, setBarcodes] = useState<string[]>(product?.barcodes ?? (initialBarcode ? [initialBarcode.trim()] : []));
  const [codeInput, setCodeInput] = useState("");
  const [tried, setTried] = useState(false);

  const priceValue = parseAmount(price);
  const costValue = cost === "" ? null : parseAmountOrZero(cost);
  const costOk = cost === "" || costValue !== null;
  const stockValue = /^-?\d{1,6}$/.test(stock) ? Number(stock) : null;
  const minValue = minStock === "" ? null : /^\d{1,6}$/.test(minStock) ? Number(minStock) : NaN;
  const minOk = !Number.isNaN(minValue);
  const valid = name.trim().length > 0 && name.trim().length <= 80 && priceValue !== null && costOk && minOk && (!trackStock || stockValue !== null);
  const margin = priceValue !== null && costValue !== null ? subCredits(priceValue, costValue) : null;

  const addCode = () => {
    const c = codeInput.trim();
    if (!c) return;
    if (c.length > 64 || barcodes.length >= 20) return;
    if (!barcodes.includes(c)) setBarcodes((b) => [...b, c]);
    setCodeInput("");
  };

  const m = useMutation({
    mutationFn: () => {
      const codes = codeInput.trim() && !barcodes.includes(codeInput.trim()) ? [...barcodes, codeInput.trim()] : barcodes;
      const base = { name: name.trim(), price: priceValue!, trackStock };
      if (product)
        return api.updateProduct(product.id, {
          ...base,
          category: category.trim() || null,
          gameId: gameId || null,
          barcodes: codes,
          cost: costValue,
          minStock: trackStock ? minValue : null,
          // Al activar el control de stock por primera vez se fija el stock inicial.
          ...(trackStock && !product.trackStock ? { stock: stockValue } : {}),
        });
      return api.createProduct({
        ...base,
        category: category.trim() || undefined,
        gameId: gameId || undefined,
        stock: trackStock ? (stockValue ?? 0) : undefined,
        barcodes: codes.length ? codes : undefined,
        cost: costValue ?? undefined,
        minStock: trackStock && minValue !== null ? minValue : undefined,
      });
    },
    onSuccess: (p) => {
      invalidateProducts(qc);
      toast({ message: product ? `${p.name} actualizado` : `${p.name} agregado al catálogo` });
      onSaved?.(p);
      onClose();
    },
  });

  const submit = () => {
    setTried(true);
    if (valid && !m.isPending) m.mutate();
  };
  const showStockInput = trackStock && (!product || !product.trackStock);

  return (
    <Dialog open onClose={m.isPending ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{product ? "Editar producto" : "Nuevo producto"}</DialogTitle>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Stack spacing={2} sx={{ pt: 1 }}>
            <TextField
              label="Nombre"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              error={tried && !name.trim()}
              helperText={tried && !name.trim() ? "El nombre es obligatorio" : undefined}
              slotProps={{ htmlInput: { maxLength: 80 } }}
            />
            <Autocomplete
              freeSolo
              options={categories}
              value={category}
              onInputChange={(_, v) => setCategory(v)}
              renderInput={(params) => <TextField {...params} label="Categoría" placeholder="Sobres, Cajas, Accesorios, Bebidas…" />}
            />
            <TextField select label="Juego" value={gameId} onChange={(e) => setGameId(e.target.value === "" ? "" : Number(e.target.value))}>
              <MenuItem value="">Ninguno</MenuItem>
              {games.map((g) => (
                <MenuItem key={g.id} value={g.id}>
                  <GameTag game={g} />
                </MenuItem>
              ))}
            </TextField>
            <Stack direction="row" spacing={1.5}>
              <AmountField label="Precio" value={price} onChange={setPrice} showError={tried} fullWidth />
              <MoneyField
                label="Costo (opcional)"
                allowZero
                value={cost}
                onChange={setCost}
                fullWidth
                helperText={margin !== null ? `Margen ${formatMoney(margin)}${priceValue ? ` (${Math.round((margin / priceValue) * 100)}%)` : ""}` : "Solo lo ve el administrador"}
              />
            </Stack>
            <Box>
              <TextField
                fullWidth
                label="Código de barras"
                placeholder="Escanea o escribe y presiona Enter"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                onKeyDown={(e) => {
                  // El lector termina con Enter: agrega el código en vez de enviar el formulario.
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addCode();
                  }
                }}
                slotProps={{
                  htmlInput: { maxLength: 64, autoComplete: "off" },
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <QrCodeScannerRounded fontSize="small" />
                      </InputAdornment>
                    ),
                    endAdornment: codeInput.trim() ? (
                      <Button size="small" onClick={addCode}>
                        Agregar código
                      </Button>
                    ) : undefined,
                  },
                }}
              />
              {barcodes.length > 0 && (
                <Stack direction="row" spacing={0.75} sx={{ mt: 1 }} flexWrap="wrap" useFlexGap>
                  {barcodes.map((c) => (
                    <Chip key={c} label={c} size="small" onDelete={() => setBarcodes((b) => b.filter((x) => x !== c))} sx={{ fontVariantNumeric: "tabular-nums" }} />
                  ))}
                </Stack>
              )}
            </Box>
            <FormControlLabel control={<Switch checked={trackStock} onChange={(e) => setTrackStock(e.target.checked)} />} label="Controlar stock" />
            {trackStock && (
              <Stack direction="row" spacing={1.5}>
                {showStockInput && (
                  <TextField
                    label="Stock inicial"
                    value={stock}
                    onChange={(e) => setStock(e.target.value.replace(/[^\d-]/g, "").slice(0, 7))}
                    error={stockValue === null}
                    helperText={stockValue === null ? "Número entero" : undefined}
                    slotProps={{ htmlInput: { inputMode: "numeric" } }}
                    fullWidth
                  />
                )}
                <TextField
                  label="Existencia mínima"
                  placeholder="Opcional"
                  value={minStock}
                  onChange={(e) => setMinStock(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  error={!minOk}
                  helperText="Avisa cuando queden estas o menos"
                  slotProps={{ htmlInput: { inputMode: "numeric" } }}
                  fullWidth
                />
              </Stack>
            )}
            {trackStock && product?.trackStock && (
              <Typography variant="body2" color="text.secondary">
                Stock actual: <b>{product.stock ?? 0}</b>. Registra mercancía nueva en Inventario → Entradas.
              </Typography>
            )}
            <ApiErrorAlert error={m.error} />
          </Stack>
          <button type="submit" hidden />
        </form>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={m.isPending}>
          Cancelar
        </Button>
        <Button variant="contained" onClick={submit} loading={m.isPending}>
          {product ? "Guardar cambios" : "Crear producto"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Ajuste de existencia (ADMIN): fija la existencia contada o suma/resta, con motivo. */
function AdjustDialog({ product, onClose }: { product: Product; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [mode, setMode] = useState<"set" | "delta">("set");
  const [sign, setSign] = useState<1 | -1>(-1);
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const n = /^\d{1,6}$/.test(value) ? Number(value) : null;
  const current = product.stock ?? 0;
  const result = n === null ? null : mode === "set" ? n : current + sign * n;
  const reasonOk = reason.trim().length >= 3 && reason.trim().length <= 200;
  const valid = n !== null && reasonOk && (mode === "set" ? n !== current : n > 0);
  const m = useMutation({
    mutationFn: () =>
      inventoryApi.adjust({ productId: product.id, reason: reason.trim(), ...(mode === "set" ? { newStock: n! } : { delta: sign * n! }) }),
    onSuccess: (mv) => {
      invalidateInventory(qc);
      toast({ message: `${product.name}: existencia ${mv?.stockAfter ?? result}` });
      onClose();
    },
  });
  const submit = () => valid && !m.isPending && m.mutate();
  return (
    <Dialog open onClose={m.isPending ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
        <TuneRounded color="secondary" /> Ajustar existencia
      </DialogTitle>
      <DialogContent>
        <Typography sx={{ mb: 2 }}>
          {product.name} · existencia actual <b>{current}</b>
        </Typography>
        <Stack spacing={2}>
          <ToggleButtonGroup exclusive fullWidth size="small" value={mode} onChange={(_, v) => v && setMode(v)}>
            <ToggleButton value="set">Existencia contada</ToggleButton>
            <ToggleButton value="delta">Sumar / restar</ToggleButton>
          </ToggleButtonGroup>
          {mode === "delta" && (
            <ToggleButtonGroup exclusive fullWidth size="small" value={sign} onChange={(_, v) => v && setSign(v)}>
              <ToggleButton value={1}>Sumar</ToggleButton>
              <ToggleButton value={-1}>Restar (merma)</ToggleButton>
            </ToggleButtonGroup>
          )}
          <TextField
            autoFocus
            label={mode === "set" ? "Nueva existencia" : "Unidades"}
            value={value}
            onChange={(e) => setValue(e.target.value.replace(/\D/g, "").slice(0, 6))}
            helperText={result !== null ? `Quedarán ${result}` : " "}
            slotProps={{ htmlInput: { inputMode: "numeric" } }}
          />
          <TextField
            label="Motivo"
            placeholder="Ej. Conteo físico, producto dañado…"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            error={reason.length > 0 && !reasonOk}
            helperText={reason.length > 0 && !reasonOk ? "Escribe de 3 a 200 caracteres" : "Obligatorio"}
            slotProps={{ htmlInput: { maxLength: 200 } }}
          />
          <ApiErrorAlert error={m.error} />
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={m.isPending}>
          Cancelar
        </Button>
        <Button variant="contained" color="secondary" onClick={submit} disabled={!valid} loading={m.isPending}>
          Guardar ajuste
        </Button>
      </DialogActions>
    </Dialog>
  );
}

