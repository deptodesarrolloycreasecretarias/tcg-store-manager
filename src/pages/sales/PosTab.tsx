// Vender (punto de venta), docs/FASE8.md sección G. Pensado para teclado, lector de códigos y pantalla táctil.
import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode } from "react";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  ButtonBase,
  Card,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  Skeleton,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import AddRounded from "@mui/icons-material/AddRounded";
import RemoveRounded from "@mui/icons-material/RemoveRounded";
import CloseRounded from "@mui/icons-material/CloseRounded";
import EditRounded from "@mui/icons-material/EditRounded";
import EditNoteRounded from "@mui/icons-material/EditNoteRounded";
import ShoppingCartRounded from "@mui/icons-material/ShoppingCartRounded";
import PointOfSaleRounded from "@mui/icons-material/PointOfSaleRounded";
import PrintRounded from "@mui/icons-material/PrintRounded";
import CheckCircleRounded from "@mui/icons-material/CheckCircleRounded";
import QrCodeScannerRounded from "@mui/icons-material/QrCodeScannerRounded";
import LockOpenRounded from "@mui/icons-material/LockOpenRounded";
import PersonOffRounded from "@mui/icons-material/PersonOffRounded";
import StarRounded from "@mui/icons-material/StarRounded";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { errorMessage } from "../../api/client";
import { api, qk } from "../../api/endpoints";
import {
  DEFAULT_FREE_CATEGORY,
  PUBLIC_CUSTOMER,
  insufficientStock,
  invalidateAfterSale,
  inventoryApi,
  salesApi,
  type CreateSale,
  type Sale,
  type SaleLineInput,
} from "../../api/sales";
import type { CustomerSummary, Game, Product } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { BalanceChip } from "../../components/Credits";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { CustomerAvatar } from "../../components/CustomerAvatar";
import { CustomerPicker } from "../../components/CustomerPicker";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { Kbd } from "../../components/GlobalSearch";
import { MoneyField } from "../../components/MoneyField";
import { useToast } from "../../components/Toast";
import { isEditable, useBarcodeScanner } from "../../hooks/useBarcodeScanner";
import { currency } from "../../utils/currency";
import { formatCredits, formatMoney, fromCents, newRequestId, parseAmount, parseAmountOrZero, toCents } from "../../utils/credits";
import { normalizeSearch } from "../../utils/format";
import { ProductDialog } from "../inventory/ProductsTab";
import { OpenCashDialog, useCashCurrent } from "./CashTab";
import { PrintPortal, SaleTicket } from "./printing";

type CartLine = {
  key: string;
  productId: number | null;
  description: string;
  category: string | null;
  unitPrice: number;
  /** Precio del catálogo (null en líneas libres); si cambia se manda `unitPrice`. */
  catalogPrice: number | null;
  units: number;
  /** Existencia al agregar (solo productos con control de stock). */
  stock: number | null;
};

type PayMode = "credits" | "mixed" | "cash";

/** Alto disponible bajo la barra superior y las pestañas, para que todo quepa sin scroll. */
const POS_HEIGHT = { xs: "calc(100vh - 68px - 48px - 16px - 48px)", xl: "calc(100vh - 68px - 48px - 16px - 64px)" };
const MONEY_FONT = '"Oxanium", sans-serif';
const FREQ_KEY = "gg.pos.frecuentes";
const FREE_CATS_KEY = "gg.pos.categorias-libres";

// --- Preferencias locales (frecuentes y categorías de líneas libres); sin almacenamiento no pasa nada.
function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignorar */
  }
}

/** Atajo visual que no forma parte del nombre accesible del botón. */
function Shortcut({ children }: { children: string }) {
  return (
    <Box component="span" aria-hidden sx={{ display: "inline-flex", ml: 0.5 }}>
      <Kbd>{children}</Kbd>
    </Box>
  );
}

const lineTotalC = (l: CartLine) => l.units * toCents(l.unitPrice);

export function PosTab() {
  const { isAdmin } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();

  const [cart, setCart] = useState<CartLine[]>([]);
  const [customer, setCustomer] = useState<CustomerSummary | null>(null);
  const [discount, setDiscount] = useState("");
  const [payMode, setPayMode] = useState<PayMode>("mixed");
  const [creditsInput, setCreditsInput] = useState<string | null>(null);
  const [received, setReceived] = useState("");
  const [text, setText] = useState("");
  const [done, setDone] = useState<Sale | null>(null);
  const [unknownCode, setUnknownCode] = useState<string | null>(null);
  const [freeOpen, setFreeOpen] = useState<{ description?: string; category?: string } | null>(null);
  const [editing, setEditing] = useState<CartLine | null>(null);
  const [creatingCode, setCreatingCode] = useState<string | null>(null);
  const [stockAsk, setStockAsk] = useState<{ name: string; available: number } | null>(null);
  const [openCash, setOpenCash] = useState(false);
  const [printing, setPrinting] = useState<Sale | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef<{ id: string; signature: string | null }>({ id: newRequestId(), signature: null });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const params = { status: "active" as const };
  const productsQ = useQuery({ queryKey: qk.productList(params), queryFn: () => api.products(params) });
  const products = productsQ.data;
  const { data: games } = useQuery({ queryKey: qk.games, queryFn: api.games });
  const { data: categories } = useQuery({ queryKey: qk.productCategories, queryFn: api.productCategories });
  const cash = useCashCurrent();
  const publicSettings = useQuery({ queryKey: qk.publicSettings, queryFn: api.publicSettings });
  const allowNegative = publicSettings.data?.allowNegativeBalance ?? false;
  const detail = useQuery({ queryKey: qk.customer(customer?.id ?? 0), queryFn: () => api.customer(customer!.id), enabled: !!customer });
  const balance = detail.data?.balance ?? customer?.balance ?? 0;

  const focusSearch = useCallback(() => {
    window.setTimeout(() => searchRef.current?.focus(), 30);
  }, []);

  // Cliente preseleccionado: #/vender?cliente=12
  const preselect = Number(sp.get("cliente"));
  useEffect(() => {
    if (!preselect) return;
    api
      .customer(preselect)
      .then((c) => {
        if (mounted.current && c.active) setCustomer(c);
      })
      .catch(() => undefined);
    const next = new URLSearchParams(sp);
    next.delete("cliente");
    setSp(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preselect]);

  // ---------------------------------------------------------------------------
  // Carrito
  // ---------------------------------------------------------------------------

  const addProduct = useCallback((p: Product, units = 1) => {
    setCart((c) => {
      const i = c.findIndex((l) => l.productId === p.id && l.unitPrice === p.price);
      if (i >= 0) return c.map((l, j) => (j === i ? { ...l, units: l.units + units, stock: p.trackStock ? p.stock : null } : l));
      return [
        ...c,
        { key: `p${p.id}-${Date.now()}`, productId: p.id, description: p.name, category: p.category, unitPrice: p.price, catalogPrice: p.price, units, stock: p.trackStock ? p.stock : null },
      ];
    });
    const freq = readJson<Record<string, number>>(FREQ_KEY, {});
    freq[p.id] = (freq[p.id] ?? 0) + 1;
    writeJson(FREQ_KEY, freq);
    setUnknownCode(null);
  }, []);

  const addFree = (description: string, unitPrice: number, units: number, category: string) => {
    setCart((c) => [...c, { key: `f${Date.now()}`, productId: null, description, category: category || null, unitPrice, catalogPrice: null, units, stock: null }]);
    if (category && category !== DEFAULT_FREE_CATEGORY) {
      const used = readJson<string[]>(FREE_CATS_KEY, []);
      if (!used.includes(category)) writeJson(FREE_CATS_KEY, [category, ...used].slice(0, 20));
    }
    setUnknownCode(null);
  };

  const startNew = useCallback(() => {
    setCart([]);
    setCustomer(null);
    setDiscount("");
    setPayMode("mixed");
    setCreditsInput(null);
    setReceived("");
    setText("");
    setDone(null);
    setUnknownCode(null);
    requestRef.current = { id: newRequestId(), signature: null };
    focusSearch();
  }, [focusSearch]);

  /** Código leído (lector o Enter en el buscador): agrega el producto o avisa que no existe. */
  const handleCode = useCallback(
    async (raw: string) => {
      const code = raw.trim();
      if (!code) return;
      if (done) startNew();
      const local = products?.find((p) => (p.barcodes ?? []).includes(code));
      if (local) {
        addProduct(local);
        return;
      }
      try {
        const p = await inventoryApi.byCode(code);
        if (!mounted.current) return;
        if (p) addProduct(p);
        else setUnknownCode(code);
      } catch (e) {
        toast({ severity: "error", message: errorMessage(e) });
      }
    },
    [products, done, startNew, addProduct, toast],
  );

  const dialogOpen = !!(freeOpen || editing || creatingCode || stockAsk || openCash);
  useBarcodeScanner({ onScan: (c) => void handleCode(c), enabled: !dialogOpen });

  // ---------------------------------------------------------------------------
  // Totales y pago (en centésimos)
  // ---------------------------------------------------------------------------

  const subtotalC = cart.reduce((a, l) => a + lineTotalC(l), 0);
  const discountValue = discount === "" ? 0 : parseAmountOrZero(discount);
  const discountC = discountValue === null ? 0 : toCents(discountValue);
  const discountOk = discountValue !== null && discountC <= subtotalC;
  const totalC = Math.max(0, subtotalC - (discountOk ? discountC : 0));
  const balanceC = toCents(balance);

  let creditsC = 0;
  if (customer) {
    if (payMode === "credits") creditsC = totalC;
    else if (payMode === "mixed") {
      if (creditsInput === null) creditsC = Math.min(Math.max(balanceC, 0), totalC);
      else creditsC = toCents(parseAmountOrZero(creditsInput) ?? 0);
    }
  }
  const creditsOk = creditsC >= 0 && creditsC <= totalC;
  const cashC = Math.max(0, totalC - creditsC);
  const receivedValue = received === "" ? null : parseAmountOrZero(received);
  const receivedC = receivedValue === null ? null : toCents(receivedValue);
  const receivedOk = received === "" || (receivedC !== null && receivedC >= cashC);
  const changeC = receivedC !== null && receivedC >= cashC ? receivedC - cashC : 0;
  const creditsShort = creditsC > balanceC;
  const ready = cart.length > 0 && cart.length <= 200 && discountOk && creditsOk && receivedOk && (!creditsShort || allowNegative);

  // Cambiar de cliente o de forma de pago reinicia el reparto automático.
  useEffect(() => {
    setCreditsInput(null);
  }, [customer?.id, payMode]);

  // ---------------------------------------------------------------------------
  // Cobrar
  // ---------------------------------------------------------------------------

  const sale = useMutation({
    mutationFn: (body: CreateSale) => salesApi.create(body),
    onSuccess: (s) => {
      invalidateAfterSale(qc, { credits: s.paidCredits > 0 });
      requestRef.current = { id: newRequestId(), signature: null };
      setDone(s);
      setStockAsk(null);
    },
    onError: (e) => {
      const ins = insufficientStock(e);
      if (ins) {
        const line = cart.find((l) => l.productId === ins.productId);
        setStockAsk({ name: line?.description ?? "este producto", available: ins.available });
      }
    },
  });

  const submit = (allowNegativeStock = false) => {
    if (!ready || sale.isPending || done) return;
    const lines: SaleLineInput[] = cart.map((l) =>
      l.productId !== null
        ? { productId: l.productId, units: l.units, ...(l.unitPrice !== l.catalogPrice ? { unitPrice: l.unitPrice } : {}) }
        : { description: l.description, unitPrice: l.unitPrice, units: l.units, ...(l.category ? { category: l.category } : {}) },
    );
    const payload: Omit<CreateSale, "clientRequestId"> = {
      customerId: customer?.id ?? null,
      lines,
      discount: discountC > 0 ? fromCents(discountC) : undefined,
      payment: {
        cash: fromCents(cashC),
        credits: fromCents(creditsC),
        cashReceived: receivedC !== null && cashC > 0 ? fromCents(receivedC) : undefined,
      },
      allowNegativeStock: allowNegativeStock || undefined,
    };
    const signature = JSON.stringify(payload);
    if (requestRef.current.signature !== null && requestRef.current.signature !== signature) requestRef.current = { id: newRequestId(), signature };
    else requestRef.current.signature = signature;
    sale.mutate({ clientRequestId: requestRef.current.id, ...payload });
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;

  // Cualquier cambio en la venta limpia el error anterior.
  useEffect(() => {
    if (sale.error) sale.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart, customer?.id, discount, payMode, creditsInput, received]);

  // ---------------------------------------------------------------------------
  // Teclado: F2 artículo libre, F12 / Ctrl+Enter cobrar, Enter nueva venta, escribir enfoca el buscador
  // ---------------------------------------------------------------------------

  const stateRef = useRef({ done, dialogOpen, unknownCode });
  stateRef.current = { done, dialogOpen, unknownCode };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const s = stateRef.current;
      const t = e.target as HTMLElement | null;
      const inDialog = !!t?.closest?.("[role=dialog]") || s.dialogOpen;
      if (inDialog) return;
      if (e.key === "F2") {
        e.preventDefault();
        if (s.done) startNew();
        setFreeOpen({});
        return;
      }
      if (e.key === "F12" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        submitRef.current();
        return;
      }
      if (s.done) {
        // Enter sobre un botón lo activa (p. ej. "Imprimir ticket"); en cualquier otro lado inicia una venta nueva.
        if (e.key === "Enter" && t?.tagName !== "BUTTON") {
          e.preventDefault();
          startNew();
        }
        return;
      }
      if (e.key === "Escape" && s.unknownCode) {
        setUnknownCode(null);
        return;
      }
      // Foco permanente: lo que se teclee fuera de un campo de texto va al buscador.
      if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey && !isEditable(t)) {
        e.preventDefault();
        setText((x) => x + e.key);
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [startNew]);

  // ---------------------------------------------------------------------------
  // Buscador
  // ---------------------------------------------------------------------------

  const q = normalizeSearch(text);
  const filtered = useMemo(
    () => (q ? (products ?? []).filter((p) => normalizeSearch(`${p.name} ${p.category ?? ""} ${(p.barcodes ?? []).join(" ")}`).includes(q)) : []),
    [products, q],
  );

  const onSearchEnter = () => {
    const t = text.trim();
    if (!t) return;
    setText("");
    const exact = products?.find((p) => (p.barcodes ?? []).includes(t));
    if (exact) {
      if (done) startNew();
      addProduct(exact);
    } else if (/^\d{4,}$/.test(t) || filtered.length === 0) {
      void handleCode(t);
    } else {
      if (done) startNew();
      addProduct(filtered[0]);
    }
    focusSearch();
  };

  const chooseCustomer = (c: CustomerSummary | null) => {
    setCustomer(c);
    focusSearch();
  };

  const allCategories = useMemo(() => {
    const used = readJson<string[]>(FREE_CATS_KEY, []);
    return [...new Set([DEFAULT_FREE_CATEGORY, ...used, ...(categories ?? [])])];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories, freeOpen]);

  const cashClosed = cash.data && !cash.data.shift;

  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr) 380px", xl: "minmax(0, 1fr) 420px" }, gap: 2, height: POS_HEIGHT, minHeight: 560 }}>
      {/* Productos */}
      <Card sx={{ display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <Box sx={{ p: 2, pb: 1 }}>
          <TextField
            fullWidth
            inputRef={searchRef}
            autoFocus
            placeholder="Escanea o busca un producto por nombre o código…"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
                e.preventDefault();
                onSearchEnter();
              } else if (e.key === "Escape") setText("");
            }}
            slotProps={{
              htmlInput: { "aria-label": "Buscar producto", autoComplete: "off" },
              input: {
                sx: { fontSize: 18 },
                startAdornment: (
                  <InputAdornment position="start">
                    <QrCodeScannerRounded />
                  </InputAdornment>
                ),
                endAdornment: q ? <Shortcut>Enter agrega</Shortcut> : undefined,
              },
            }}
          />
          <Stack spacing={1} sx={{ mt: 1 }}>
            {unknownCode && (
              <Alert
                severity="warning"
                variant="outlined"
                className="gg-fade-up"
                onClose={() => setUnknownCode(null)}
                action={
                  <Stack direction="row" spacing={0.5} alignItems="center">
                    {isAdmin && (
                      <Button size="small" variant="contained" color="warning" onClick={() => setCreatingCode(unknownCode)} sx={{ color: "#0B0D12" }}>
                        Dar de alta
                      </Button>
                    )}
                    <Button size="small" color="inherit" onClick={() => setFreeOpen({ description: `Artículo ${unknownCode}`, category: "Otros" })}>
                      Vender como artículo libre
                    </Button>
                    <IconButton size="small" aria-label="Cerrar aviso" onClick={() => setUnknownCode(null)}>
                      <CloseRounded fontSize="small" />
                    </IconButton>
                  </Stack>
                }
              >
                Código {unknownCode} no registrado
              </Alert>
            )}
            {cashClosed && (
              <Alert
                severity="warning"
                variant="outlined"
                sx={{ py: 0 }}
                action={
                  <Button size="small" color="inherit" startIcon={<LockOpenRounded />} onClick={() => setOpenCash(true)}>
                    Abrir caja
                  </Button>
                }
              >
                La caja está cerrada: el efectivo no entrará a ningún corte
              </Alert>
            )}
          </Stack>
        </Box>
        <ProductGrid products={products} loading={productsQ.isLoading} games={games ?? []} filtered={q ? filtered : null} onAdd={(p) => (done && startNew(), addProduct(p), focusSearch())} />
        <Box sx={{ px: 2, pb: 2, pt: 1, borderTop: `1px solid ${alpha("#fff", 0.06)}` }}>
          <Button fullWidth variant="outlined" color="secondary" size="large" startIcon={<EditNoteRounded />} onClick={() => (done && startNew(), setFreeOpen({}))} sx={{ minHeight: 48 }}>
            Artículo libre / carta suelta
            <Shortcut>F2</Shortcut>
          </Button>
        </Box>
      </Card>

      {/* Ticket */}
      <Card sx={{ display: "flex", flexDirection: "column", overflow: "hidden" }}>
        {done ? (
          <DoneView sale={done} onPrint={() => setPrinting(done)} onNew={startNew} />
        ) : (
          <>
            <Box sx={{ p: 2, pb: 1 }}>
              {customer ? (
                <Stack direction="row" spacing={1.25} alignItems="center" className="gg-fade-up" key={customer.id}>
                  <CustomerAvatar customer={detail.data ?? customer} size={40} />
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography fontWeight={700} noWrap sx={{ lineHeight: 1.2 }}>
                      {customer.nickname ?? customer.name}
                    </Typography>
                    <Typography variant="caption" color="text.secondary" noWrap component="div">
                      {customer.nickname ? customer.name : "Cliente"}
                    </Typography>
                  </Box>
                  <BalanceChip value={balance} />
                  <Tooltip title="Cambiar a público general">
                    <IconButton size="small" aria-label="Quitar cliente" onClick={() => chooseCustomer(null)}>
                      <PersonOffRounded fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </Stack>
              ) : (
                <CustomerPicker value={null} onChange={chooseCustomer} size="small" label="Cliente" placeholder={`${PUBLIC_CUSTOMER} · buscar cliente`} />
              )}
            </Box>
            <Stack direction="row" alignItems="center" spacing={1} sx={{ px: 2, pb: 0.5 }}>
              <ShoppingCartRounded color="primary" fontSize="small" />
              <Typography fontWeight={700} sx={{ flex: 1 }}>
                Ticket{" "}
                <Box component="span" sx={{ color: "text.secondary", fontWeight: 400 }}>
                  · {customer ? (customer.nickname ?? customer.name) : PUBLIC_CUSTOMER}
                </Box>
              </Typography>
              {cart.length > 0 && (
                <Button size="small" color="inherit" onClick={() => (setCart([]), focusSearch())} sx={{ color: "text.secondary" }}>
                  Vaciar
                </Button>
              )}
            </Stack>
            <Box sx={{ flex: 1, minHeight: 90, overflowY: "auto", px: 1.5 }} aria-label="Artículos del ticket" role="list">
              {cart.length === 0 && (
                <Stack alignItems="center" sx={{ py: 3, color: "text.secondary", textAlign: "center" }}>
                  <QrCodeScannerRounded sx={{ fontSize: 44, opacity: 0.3 }} />
                  <Typography variant="body2">Escanea un código o toca un producto</Typography>
                </Stack>
              )}
              {cart.map((l) => (
                <CartRow
                  key={l.key}
                  line={l}
                  onUnits={(u) => setCart((c) => (u <= 0 ? c.filter((x) => x.key !== l.key) : c.map((x) => (x.key === l.key ? { ...x, units: u } : x))))}
                  onEdit={() => setEditing(l)}
                  onRemove={() => setCart((c) => c.filter((x) => x.key !== l.key))}
                />
              ))}
            </Box>

            <Box sx={{ p: 2, pt: 1.25, borderTop: `1px solid ${alpha("#fff", 0.08)}`, background: alpha("#000", 0.15), overflowY: "auto", maxHeight: "62%" }}>
              <Stack direction="row" spacing={1.5} alignItems="center">
                <MoneyField
                  size="small"
                  label="Descuento"
                  allowZero
                  value={discount}
                  onChange={setDiscount}
                  error={!discountOk}
                  helperText={discountValue !== null && !discountOk ? "Mayor que el subtotal" : undefined}
                  sx={{ width: 140 }}
                />
                <Box sx={{ flex: 1, textAlign: "right" }}>
                  <Typography variant="caption" color="text.secondary">
                    Subtotal {formatMoney(fromCents(subtotalC))}
                  </Typography>
                  <Typography sx={{ fontFamily: MONEY_FONT, fontWeight: 800, fontSize: 34, lineHeight: 1.05 }} data-testid="pos-total" aria-label={`Total ${formatMoney(fromCents(totalC))}`}>
                    {formatMoney(fromCents(totalC))}
                  </Typography>
                </Box>
              </Stack>

              {customer && (
                <Box sx={{ mt: 1.25 }}>
                  <ToggleButtonGroup
                    exclusive
                    fullWidth
                    size="small"
                    value={payMode}
                    onChange={(_, v: PayMode | null) => v && setPayMode(v)}
                    aria-label="Forma de pago"
                    sx={{ "& .MuiToggleButton-root": { textTransform: "none", fontWeight: 600, py: 0.75 } }}
                  >
                    <ToggleButton value="credits">Todo en créditos</ToggleButton>
                    <ToggleButton value="mixed">Mixto</ToggleButton>
                    <ToggleButton value="cash">Todo en efectivo</ToggleButton>
                  </ToggleButtonGroup>
                  {payMode === "mixed" && (
                    <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 1.25 }}>
                      <MoneyField
                        size="small"
                        label="Créditos a usar"
                        allowZero
                        value={creditsInput ?? String(fromCents(creditsC))}
                        onChange={(v) => setCreditsInput(v)}
                        error={!creditsOk}
                        helperText={!creditsOk ? "No puede pasar del total" : undefined}
                        slotProps={{ input: { startAdornment: undefined, endAdornment: <InputAdornment position="end">cr</InputAdornment> } }}
                        sx={{ flex: 1 }}
                      />
                      <Box sx={{ textAlign: "right", minWidth: 96 }}>
                        <Typography variant="caption" color="text.secondary">
                          Efectivo
                        </Typography>
                        <Typography sx={{ fontFamily: MONEY_FONT, fontWeight: 700, fontSize: 18 }}>{formatMoney(fromCents(cashC))}</Typography>
                      </Box>
                    </Stack>
                  )}
                  <Typography variant="body2" sx={{ mt: 0.75, fontFamily: MONEY_FONT, fontVariantNumeric: "tabular-nums" }}>
                    Saldo {formatCredits(balance)} →{" "}
                    <Box component="span" sx={{ fontWeight: 700, color: creditsShort ? (allowNegative ? "warning.main" : "error.main") : "success.main" }}>
                      {formatCredits(fromCents(balanceC - creditsC))}
                    </Box>
                  </Typography>
                  {creditsShort && !allowNegative && (
                    <Alert severity="error" variant="outlined" sx={{ mt: 0.75, py: 0 }}>
                      Saldo insuficiente: faltan {formatCredits(fromCents(creditsC - balanceC))}
                    </Alert>
                  )}
                </Box>
              )}

              {cashC > 0 && (
                <Box sx={{ mt: 1.25 }}>
                  <Stack direction="row" spacing={1.25} alignItems="flex-start">
                    <MoneyField
                      size="small"
                      label="Recibido"
                      allowZero
                      value={received}
                      onChange={setReceived}
                      error={!receivedOk}
                      helperText={!receivedOk && receivedC !== null ? `Faltan ${formatMoney(fromCents(cashC - receivedC))}` : undefined}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
                          e.preventDefault();
                          submit();
                        }
                      }}
                      sx={{ flex: 1 }}
                    />
                    <Box sx={{ textAlign: "right", minWidth: 110 }}>
                      <Typography variant="caption" color="text.secondary">
                        Cambio
                      </Typography>
                      <Typography sx={{ fontFamily: MONEY_FONT, fontWeight: 800, fontSize: 26, lineHeight: 1.05, color: changeC > 0 ? "warning.main" : "text.primary" }} data-testid="pos-change" aria-label={`Cambio ${formatMoney(fromCents(changeC))}`}>
                        {formatMoney(fromCents(changeC))}
                      </Typography>
                    </Box>
                  </Stack>
                  <Stack direction="row" spacing={0.75} sx={{ mt: 1 }}>
                    {currency().quick.map((v) => (
                      <QuickCash key={v} label={formatMoney(v)} selected={receivedC === toCents(v)} disabled={toCents(v) < cashC} onClick={() => setReceived(String(v))} />
                    ))}
                    <QuickCash label="Exacto" selected={receivedC === cashC} onClick={() => setReceived(String(fromCents(cashC)))} />
                  </Stack>
                </Box>
              )}

              {sale.error && !insufficientStock(sale.error) && <ApiErrorAlert error={sale.error} sx={{ mt: 1, py: 0.25 }} />}
              <Button
                fullWidth
                size="large"
                variant="contained"
                disabled={!ready}
                loading={sale.isPending}
                onClick={() => submit()}
                startIcon={<PointOfSaleRounded />}
                sx={{ mt: 1.5, minHeight: 58, fontSize: 19 }}
              >
                {cart.length === 0 ? "Cobrar" : `Cobrar ${formatMoney(fromCents(totalC))}`}
                {ready && <Shortcut>F12</Shortcut>}
              </Button>
            </Box>
          </>
        )}
      </Card>

      {freeOpen && (
        <FreeItemDialog
          initial={freeOpen}
          categories={allCategories}
          onClose={() => (setFreeOpen(null), focusSearch())}
          onAdd={(d, p, u, c) => {
            addFree(d, p, u, c);
            setFreeOpen(null);
            focusSearch();
          }}
        />
      )}
      {editing && (
        <LineEditDialog
          line={editing}
          onClose={() => (setEditing(null), focusSearch())}
          onSave={(unitPrice, units) => {
            setCart((c) => c.map((x) => (x.key === editing.key ? { ...x, unitPrice, units } : x)));
            setEditing(null);
            focusSearch();
          }}
        />
      )}
      {creatingCode && (
        <ProductDialog
          product={null}
          initialBarcode={creatingCode}
          categories={categories ?? []}
          games={games ?? []}
          onClose={() => (setCreatingCode(null), focusSearch())}
          onSaved={(p) => {
            setUnknownCode(null);
            if (p.active !== false) addProduct(p);
          }}
        />
      )}
      {stockAsk && (
        <ConfirmDialog
          open
          danger
          title="Existencias insuficientes"
          confirmLabel="Vender de todos modos"
          loading={sale.isPending}
          onClose={() => (setStockAsk(null), sale.reset())}
          onConfirm={() => submit(true)}
        >
          Solo hay {stockAsk.available} de <b style={{ color: "#fff" }}>{stockAsk.name}</b>. ¿Vender de todos modos?
          <ApiErrorAlert error={sale.error && !insufficientStock(sale.error) ? sale.error : null} sx={{ mt: 2 }} />
        </ConfirmDialog>
      )}
      {openCash && <OpenCashDialog onClose={() => (setOpenCash(false), focusSearch())} />}
      {printing && (
        <PrintPortal onDone={() => setPrinting(null)}>
          <SaleTicket sale={printing} />
        </PrintPortal>
      )}
    </Box>
  );
}

// ---------------------------------------------------------------------------
// Piezas
// ---------------------------------------------------------------------------

function QuickCash({ label, selected, disabled, onClick }: { label: string; selected: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <ButtonBase
      onClick={onClick}
      disabled={disabled}
      sx={(t) => ({
        flex: 1,
        height: 40,
        borderRadius: "10px",
        fontFamily: MONEY_FONT,
        fontWeight: 700,
        fontSize: 15,
        border: `1px solid ${selected ? t.palette.success.main : alpha("#fff", 0.12)}`,
        background: selected ? alpha(t.palette.success.main, 0.25) : alpha("#fff", 0.04),
        opacity: disabled ? 0.35 : 1,
        "&:hover": { background: alpha(t.palette.success.main, 0.15) },
        "&:active": { transform: "scale(0.97)" },
      })}
    >
      {label}
    </ButtonBase>
  );
}

function CartRow({ line, onUnits, onEdit, onRemove }: { line: CartLine; onUnits: (u: number) => void; onEdit: () => void; onRemove: () => void }) {
  const lowStock = line.stock !== null && line.units > line.stock;
  const changed = line.catalogPrice !== null && line.unitPrice !== line.catalogPrice;
  return (
    <Box
      role="listitem"
      aria-label={line.description}
      className="gg-fade-up"
      sx={{
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) auto",
        alignItems: "center",
        gap: 0.5,
        px: 1,
        py: 0.75,
        borderRadius: "10px",
        "&:hover": { background: alpha("#fff", 0.04) },
        "& + &": { borderTop: `1px solid ${alpha("#fff", 0.05)}` },
      }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Typography fontWeight={600} noWrap title={line.description} sx={{ fontSize: 14 }}>
          {line.productId === null && <EditNoteRounded sx={{ fontSize: 15, mr: 0.5, verticalAlign: "-2px", color: "text.secondary" }} />}
          {line.description}
        </Typography>
        <Typography variant="caption" color={lowStock ? "warning.main" : changed ? "info.main" : "text.secondary"}>
          {formatMoney(line.unitPrice)} c/u
          {changed ? ` (antes ${formatMoney(line.catalogPrice)})` : ""}
          {line.productId === null && line.category ? ` · ${line.category}` : ""}
          {lowStock ? ` · Solo hay ${line.stock}` : ""}
        </Typography>
      </Box>
      <Typography sx={{ fontFamily: MONEY_FONT, fontWeight: 700, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{formatMoney(fromCents(lineTotalC(line)))}</Typography>
      <Stack direction="row" alignItems="center" spacing={0.5}>
        <IconButton size="small" onClick={() => onUnits(line.units - 1)} aria-label="Quitar uno" sx={{ border: `1px solid ${alpha("#fff", 0.12)}`, width: 30, height: 30 }}>
          <RemoveRounded fontSize="small" />
        </IconButton>
        <Typography sx={{ minWidth: 28, textAlign: "center", fontWeight: 700 }} aria-label="Unidades">
          {line.units}
        </Typography>
        <IconButton size="small" onClick={() => onUnits(line.units + 1)} aria-label="Agregar uno" sx={{ border: `1px solid ${alpha("#fff", 0.12)}`, width: 30, height: 30 }}>
          <AddRounded fontSize="small" />
        </IconButton>
      </Stack>
      <Stack direction="row" justifyContent="flex-end">
        <Tooltip title="Cambiar precio">
          <IconButton size="small" onClick={onEdit} aria-label="Cambiar precio" sx={{ color: "text.secondary" }}>
            <EditRounded fontSize="small" />
          </IconButton>
        </Tooltip>
        <Tooltip title="Quitar">
          <IconButton size="small" onClick={onRemove} aria-label="Quitar" sx={{ color: "text.secondary" }}>
            <CloseRounded fontSize="small" />
          </IconButton>
        </Tooltip>
      </Stack>
    </Box>
  );
}

function DoneView({ sale, onPrint, onNew }: { sale: Sale; onPrint: () => void; onNew: () => void }) {
  return (
    <Stack spacing={2} alignItems="center" justifyContent="center" sx={{ flex: 1, p: 3, textAlign: "center" }} className="gg-fade-up">
      <CheckCircleRounded color="success" sx={{ fontSize: 64 }} />
      <Box>
        <Typography variant="overline" color="text.secondary">
          Venta registrada
        </Typography>
        <Typography variant="h5" sx={{ fontFamily: MONEY_FONT, fontWeight: 800 }} data-testid="pos-folio">
          {sale.folio}
        </Typography>
        <Typography color="text.secondary">{sale.customerName ?? PUBLIC_CUSTOMER}</Typography>
      </Box>
      <Box sx={{ width: "100%", p: 2, borderRadius: "14px", background: alpha("#fff", 0.04), border: `1px solid ${alpha("#fff", 0.08)}` }}>
        <DoneRow label="Total" value={formatMoney(sale.total)} />
        {sale.paidCredits > 0 && <DoneRow label="Créditos" value={formatCredits(sale.paidCredits)} />}
        {sale.paidCash > 0 && <DoneRow label="Efectivo" value={formatMoney(sale.paidCash)} />}
        {sale.cashReceived !== null && <DoneRow label="Recibido" value={formatMoney(sale.cashReceived)} />}
        {sale.balanceAfter !== null && <DoneRow label="Saldo restante" value={formatCredits(sale.balanceAfter)} />}
      </Box>
      {sale.paidCash > 0 && (
        <Box>
          <Typography variant="overline" color="text.secondary">
            Cambio
          </Typography>
          <Typography sx={{ fontFamily: MONEY_FONT, fontWeight: 800, fontSize: 52, lineHeight: 1, color: sale.change > 0 ? "warning.main" : "text.primary" }} data-testid="pos-done-change">
            {formatMoney(sale.change)}
          </Typography>
        </Box>
      )}
      <Stack direction="row" spacing={1.5} sx={{ width: "100%" }}>
        <Button fullWidth size="large" variant="outlined" startIcon={<PrintRounded />} onClick={onPrint} sx={{ minHeight: 54 }}>
          Imprimir ticket
        </Button>
        <Button fullWidth size="large" variant="contained" color="success" autoFocus onClick={onNew} sx={{ minHeight: 54 }}>
          Nueva venta
          <Shortcut>Enter</Shortcut>
        </Button>
      </Stack>
    </Stack>
  );
}

function DoneRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <Stack direction="row" justifyContent="space-between" sx={{ py: 0.25 }}>
      <Typography color="text.secondary">{label}</Typography>
      <Typography sx={{ fontFamily: MONEY_FONT, fontWeight: 700 }}>{value}</Typography>
    </Stack>
  );
}

function ProductGrid({
  products,
  loading,
  games,
  filtered,
  onAdd,
}: {
  products?: Product[];
  loading: boolean;
  games: Game[];
  filtered: Product[] | null;
  onAdd: (p: Product) => void;
}) {
  const gameById = useMemo(() => new Map(games.map((g) => [g.id, g])), [games]);
  const freq = useMemo(() => readJson<Record<string, number>>(FREQ_KEY, {}), [products]); // eslint-disable-line react-hooks/exhaustive-deps
  const frequent = useMemo(
    () =>
      (products ?? [])
        .filter((p) => (freq[p.id] ?? 0) > 0)
        .sort((a, b) => (freq[b.id] ?? 0) - (freq[a.id] ?? 0))
        .slice(0, 24),
    [products, freq],
  );
  const categories = useMemo(() => [...new Set((products ?? []).map((p) => p.category).filter((c): c is string => !!c))], [products]);
  const [view, setView] = useState<string | null>(null);
  const current = view ?? (frequent.length > 0 ? "__freq" : "__all");

  const list = filtered ?? (current === "__freq" ? frequent : current === "__all" ? (products ?? []) : (products ?? []).filter((p) => p.category === current));

  return (
    <>
      {!filtered && (
        <Stack direction="row" spacing={0.75} sx={{ px: 2, pb: 1, overflowX: "auto", flexShrink: 0, "&::-webkit-scrollbar": { height: 4 } }}>
          {frequent.length > 0 && (
            <Chip icon={<StarRounded />} label="Frecuentes" onClick={() => setView("__freq")} color={current === "__freq" ? "primary" : "default"} variant={current === "__freq" ? "filled" : "outlined"} />
          )}
          <Chip label="Todo" onClick={() => setView("__all")} color={current === "__all" ? "primary" : "default"} variant={current === "__all" ? "filled" : "outlined"} />
          {categories.map((c) => (
            <Chip key={c} label={c} onClick={() => setView(c)} color={current === c ? "primary" : "default"} variant={current === c ? "filled" : "outlined"} />
          ))}
        </Stack>
      )}
      <Box sx={{ flex: 1, minHeight: 0, overflowY: "auto", px: 2, pb: 2 }}>
        {filtered && (
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1 }}>
            {filtered.length} {filtered.length === 1 ? "resultado" : "resultados"}
          </Typography>
        )}
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(136px, 1fr))", gap: 1.25 }}>
          {loading && Array.from({ length: 9 }, (_, i) => <Skeleton key={i} variant="rounded" height={100} />)}
          {list.map((p) => (
            <ProductCard key={p.id} product={p} game={p.gameId ? gameById.get(p.gameId) : undefined} onClick={() => onAdd(p)} />
          ))}
        </Box>
        {products && list.length === 0 && (
          <Typography color="text.secondary" sx={{ textAlign: "center", py: 4 }}>
            {filtered ? "No hay productos que coincidan. Enter busca el código." : "No hay productos en esta vista"}
          </Typography>
        )}
      </Box>
    </>
  );
}

function ProductCard({ product: p, game, onClick }: { product: Product; game?: Game; onClick: () => void }) {
  const accent = game?.color ?? "#9AA3B5";
  const out = p.trackStock && (p.stock ?? 0) <= 0;
  return (
    <ButtonBase
      onClick={onClick}
      aria-label={`Agregar ${p.name}`}
      sx={{
        position: "relative",
        display: "flex",
        flexDirection: "column",
        alignItems: "stretch",
        textAlign: "left",
        height: 100,
        p: 1.25,
        pt: 1.5,
        borderRadius: "12px",
        overflow: "hidden",
        border: `1px solid ${alpha("#fff", 0.08)}`,
        background: `linear-gradient(160deg, ${alpha(accent, 0.14)}, ${alpha("#fff", 0.02)} 60%)`,
        transition: "transform .1s ease, border-color .15s ease, box-shadow .15s ease",
        "&:hover": { borderColor: alpha(accent, 0.6), boxShadow: `0 10px 24px -14px ${accent}` },
        "&:active": { transform: "scale(0.97)" },
        "&::before": { content: '""', position: "absolute", left: 0, top: 0, right: 0, height: 3, background: accent, opacity: 0.85 },
      }}
    >
      <Typography sx={{ fontSize: 13.5, fontWeight: 600, lineHeight: 1.2, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{p.name}</Typography>
      <Box sx={{ flex: 1 }} />
      <Stack direction="row" alignItems="flex-end" justifyContent="space-between">
        <Typography sx={{ fontFamily: MONEY_FONT, fontWeight: 700, fontSize: 18, lineHeight: 1 }}>{formatMoney(p.price)}</Typography>
        {p.trackStock && (
          <Typography variant="caption" sx={{ color: out ? "error.main" : p.lowStock ? "warning.main" : "text.secondary", fontWeight: 600, lineHeight: 1 }}>
            {out ? "Sin stock" : `${p.stock} disp.`}
          </Typography>
        )}
      </Stack>
    </ButtonBase>
  );
}

function FreeItemDialog({
  initial,
  categories,
  onClose,
  onAdd,
}: {
  initial: { description?: string; category?: string };
  categories: string[];
  onClose: () => void;
  onAdd: (description: string, unitPrice: number, units: number, category: string) => void;
}) {
  const [desc, setDesc] = useState(initial.description ?? "");
  const [price, setPrice] = useState("");
  const [units, setUnits] = useState("1");
  const [category, setCategory] = useState(initial.category ?? DEFAULT_FREE_CATEGORY);
  const [tried, setTried] = useState(false);
  const priceValue = parseAmount(price);
  const unitsValue = /^\d{1,4}$/.test(units) && Number(units) >= 1 ? Number(units) : null;
  const valid = desc.trim().length >= 1 && desc.trim().length <= 120 && priceValue !== null && unitsValue !== null && category.trim().length <= 40;
  const submit = () => {
    setTried(true);
    if (valid) onAdd(desc.trim(), priceValue!, unitsValue!, category.trim() || DEFAULT_FREE_CATEGORY);
  };
  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
        <EditNoteRounded color="secondary" /> Artículo libre / carta suelta
      </DialogTitle>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Stack spacing={2} sx={{ pt: 1 }}>
            <TextField
              label="Descripción"
              autoFocus
              placeholder="Ej. Omnimon BT1-084 (alt art)"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              error={tried && !desc.trim()}
              helperText={tried && !desc.trim() ? "Escribe qué se vende" : undefined}
              slotProps={{ htmlInput: { maxLength: 120 } }}
            />
            <Stack direction="row" spacing={1.5}>
              <MoneyField label="Precio" value={price} onChange={setPrice} showError={tried} sx={{ flex: 1 }} />
              <TextField
                label="Unidades"
                value={units}
                onChange={(e) => setUnits(e.target.value.replace(/\D/g, "").slice(0, 4))}
                error={unitsValue === null}
                slotProps={{ htmlInput: { inputMode: "numeric" } }}
                sx={{ width: 110 }}
              />
            </Stack>
            <Autocomplete
              freeSolo
              options={categories}
              inputValue={category}
              onInputChange={(_, v) => setCategory(v)}
              renderInput={(params) => <TextField {...params} label="Categoría" helperText="Para agrupar en los reportes" slotProps={{ htmlInput: { ...params.inputProps, maxLength: 40 } }} />}
            />
          </Stack>
          <button type="submit" hidden />
        </form>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose}>
          Cancelar
        </Button>
        <Button variant="contained" color="secondary" onClick={submit}>
          Agregar
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function LineEditDialog({ line, onClose, onSave }: { line: CartLine; onClose: () => void; onSave: (unitPrice: number, units: number) => void }) {
  const [price, setPrice] = useState(String(line.unitPrice));
  const [units, setUnits] = useState(String(line.units));
  const isFree = line.productId === null;
  const priceValue = isFree ? parseAmount(price) : parseAmountOrZero(price);
  const unitsValue = /^\d{1,4}$/.test(units) && Number(units) >= 1 ? Number(units) : null;
  const valid = priceValue !== null && unitsValue !== null;
  const submit = () => valid && onSave(priceValue!, unitsValue!);
  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Cambiar precio</DialogTitle>
      <DialogContent>
        <Typography color="text.secondary" sx={{ mb: 2 }}>
          {line.description}
          {line.catalogPrice !== null ? ` · precio de catálogo ${formatMoney(line.catalogPrice)}` : ""}
        </Typography>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Stack direction="row" spacing={1.5}>
            <MoneyField label="Precio unitario" autoFocus allowZero={!isFree} value={price} onChange={setPrice} sx={{ flex: 1 }} slotProps={{ htmlInput: { onFocus: (e: FocusEvent<HTMLInputElement>) => e.target.select() } }} />
            <TextField
              label="Unidades"
              value={units}
              onChange={(e) => setUnits(e.target.value.replace(/\D/g, "").slice(0, 4))}
              error={unitsValue === null}
              slotProps={{ htmlInput: { inputMode: "numeric" } }}
              sx={{ width: 110 }}
            />
          </Stack>
          <button type="submit" hidden />
        </form>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        {line.catalogPrice !== null && line.unitPrice !== line.catalogPrice && (
          <Button color="inherit" onClick={() => onSave(line.catalogPrice!, unitsValue ?? line.units)} sx={{ mr: "auto" }}>
            Precio de catálogo
          </Button>
        )}
        <Button color="inherit" onClick={onClose}>
          Cancelar
        </Button>
        <Button variant="contained" onClick={submit} disabled={!valid}>
          Guardar
        </Button>
      </DialogActions>
    </Dialog>
  );
}
