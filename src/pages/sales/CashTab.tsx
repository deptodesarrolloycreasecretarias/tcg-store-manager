// Vender → Caja: abrir con fondo, resumen en vivo del turno, ingresos/retiros/gastos, corte con
// conteo por denominaciones e historial de cortes (docs/FASE8.md, secciones D y G).
import { useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  Skeleton,
  Stack,
  Switch,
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
import LockOpenRounded from "@mui/icons-material/LockOpenRounded";
import LockRounded from "@mui/icons-material/LockRounded";
import AddCircleOutlineRounded from "@mui/icons-material/AddCircleOutlineRounded";
import RemoveCircleOutlineRounded from "@mui/icons-material/RemoveCircleOutlineRounded";
import ReceiptRounded from "@mui/icons-material/ReceiptRounded";
import PrintRounded from "@mui/icons-material/PrintRounded";
import HistoryRounded from "@mui/icons-material/HistoryRounded";
import PointOfSaleRounded from "@mui/icons-material/PointOfSaleRounded";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CASH_TYPE_LABEL, cashApi, invalidateCash, vqk, type CashShift, type ManualCashMovementType } from "../../api/sales";
import { useAuth } from "../../auth/AuthContext";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { currency } from "../../utils/currency";
import { MoneyField } from "../../components/MoneyField";
import { useToast } from "../../components/Toast";
import { useLiveInterval } from "../../hooks/useLiveEvents";
import { formatCredits, formatMoney, fromCents, parseAmount, parseAmountOrZero, toCents } from "../../utils/credits";
import { formatTime, localDate } from "../../utils/dates";
import { formatDateTime } from "../../utils/format";
import { CashShiftPrint, PrintPortal, cashDifference } from "./printing";

const MONEY_FONT = '"Oxanium", sans-serif';

/** Estado de la caja (compartido con el punto de venta y el inicio). */
export function useCashCurrent() {
  const interval = useLiveInterval(30_000);
  return useQuery({ queryKey: vqk.cashCurrent, queryFn: cashApi.current, refetchInterval: interval });
}

export function CashTab() {
  const current = useCashCurrent();
  const [printing, setPrintingState] = useState<CashShift | null>(null);
  // La lista de turnos y el cierre no traen los movimientos: se piden antes de imprimir.
  const setPrinting = (s: CashShift | null) => {
    if (!s || s.movements) return setPrintingState(s);
    cashApi
      .shift(s.id)
      .then((full) => setPrintingState(full))
      .catch(() => setPrintingState(s));
  };
  return (
    <Stack spacing={2}>
      {current.error && <ApiErrorAlert error={current.error} />}
      {current.isLoading && <Skeleton variant="rounded" height={260} />}
      {current.data && !current.data.shift && <OpenCashCard unassigned={current.data.unassigned} />}
      {current.data?.shift && <OpenShiftView shift={current.data.shift} onPrint={setPrinting} />}
      <ShiftHistory onPrint={setPrinting} />
      {printing && (
        <PrintPortal onDone={() => setPrintingState(null)}>
          <CashShiftPrint shift={printing} />
        </PrintPortal>
      )}
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// Abrir caja
// ---------------------------------------------------------------------------

function OpenCashForm({ onOpened, autoFocus }: { onOpened?: (s: CashShift) => void; autoFocus?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [float, setFloat] = useState("");
  const value = parseAmountOrZero(float);
  const m = useMutation({
    mutationFn: () => cashApi.open(value ?? 0),
    onSuccess: (s) => {
      invalidateCash(qc);
      toast({ title: "Caja abierta", message: `Fondo inicial ${formatMoney(s.openingFloat)}` });
      onOpened?.(s);
    },
  });
  const submit = () => value !== null && !m.isPending && m.mutate();
  return (
    <Stack spacing={1.5}>
      <Stack direction="row" spacing={1.5} alignItems="flex-start">
        <MoneyField
          label="Fondo inicial"
          allowZero
          autoFocus={autoFocus}
          value={float}
          onChange={setFloat}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          helperText="Efectivo con el que empieza la caja"
          sx={{ maxWidth: 240 }}
        />
        <Button variant="contained" color="success" size="large" startIcon={<LockOpenRounded />} disabled={value === null} loading={m.isPending} onClick={submit} sx={{ minHeight: 56 }}>
          Abrir caja
        </Button>
      </Stack>
      <ApiErrorAlert error={m.error} />
    </Stack>
  );
}

function OpenCashCard({ unassigned }: { unassigned: number }) {
  return (
    <Card>
      <CardContent sx={{ p: 3 }}>
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: 2 }}>
          <LockRounded color="warning" />
          <Typography variant="h6">La caja está cerrada</Typography>
        </Stack>
        <Typography color="text.secondary" sx={{ mb: 2.5 }}>
          Abre la caja con el fondo inicial para que las ventas, inscripciones y recargas en efectivo entren al corte.
        </Typography>
        <OpenCashForm autoFocus />
        {unassigned !== 0 && (
          <Alert severity="info" variant="outlined" sx={{ mt: 2 }}>
            Hoy se registraron {formatMoney(unassigned)} en efectivo sin caja abierta (no entran a ningún corte).
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}

/** Diálogo para abrir la caja desde el punto de venta. */
export function OpenCashDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
        <LockOpenRounded color="success" /> Abrir caja
      </DialogTitle>
      <DialogContent>
        <Box sx={{ pt: 1 }}>
          <OpenCashForm autoFocus onOpened={onClose} />
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose}>
          Cerrar
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Turno abierto
// ---------------------------------------------------------------------------

function SummaryRow({ label, value, strong, muted }: { label: string; value: number; strong?: boolean; muted?: boolean }) {
  return (
    <Stack direction="row" justifyContent="space-between" sx={{ py: 0.5, opacity: muted && value === 0 ? 0.55 : 1 }}>
      <Typography variant="body2" color={strong ? "text.primary" : "text.secondary"} fontWeight={strong ? 700 : 400}>
        {label}
      </Typography>
      <Typography sx={{ fontFamily: MONEY_FONT, fontWeight: strong ? 700 : 600, fontVariantNumeric: "tabular-nums", color: value < 0 ? "error.main" : undefined }}>
        {value < 0 ? `−${formatMoney(-value)}` : formatMoney(value)}
      </Typography>
    </Stack>
  );
}

/** Desglose del turno: fondo, entradas y salidas, esperado. */
export function ShiftSummary({ shift }: { shift: CashShift }) {
  const t = shift.totals;
  return (
    <Box>
      <SummaryRow label="Fondo inicial" value={shift.openingFloat} />
      <SummaryRow label={`Ventas (${shift.salesCount})`} value={t.sales} />
      <SummaryRow label="Cancelaciones de venta" value={t.cancellations} muted />
      <SummaryRow label="Inscripciones" value={t.registrations} muted />
      <SummaryRow label="Devoluciones de inscripción" value={t.registrationRefunds} muted />
      <SummaryRow label="Recargas de créditos" value={t.recharges} muted />
      <SummaryRow label="Ingresos" value={t.income} muted />
      <SummaryRow label="Retiros" value={t.withdrawals} muted />
      <SummaryRow label="Gastos" value={t.expenses} muted />
      <Box sx={{ borderTop: `1px solid ${alpha("#fff", 0.1)}`, mt: 1, pt: 1 }}>
        <Stack direction="row" justifyContent="space-between" alignItems="baseline">
          <Typography fontWeight={700}>Esperado en caja</Typography>
          <Typography sx={{ fontFamily: MONEY_FONT, fontWeight: 800, fontSize: 28 }} data-testid="cash-expected">
            {formatMoney(shift.expected)}
          </Typography>
        </Stack>
        {shift.counted !== null && <SummaryRow label="Contado" value={shift.counted} strong />}
        {shift.difference !== null && <DifferenceRow difference={shift.difference} />}
        <Typography variant="caption" color="text.secondary">
          Cobrado en créditos (informativo, no es efectivo): {formatCredits(shift.creditSales)}
        </Typography>
      </Box>
    </Box>
  );
}

function DifferenceRow({ difference }: { difference: number }) {
  const color = difference === 0 ? "success.main" : difference > 0 ? "info.main" : "error.main";
  const label = difference === 0 ? "Cuadra exacto" : difference > 0 ? "Sobrante" : "Faltante";
  return (
    <Stack direction="row" justifyContent="space-between" alignItems="baseline" sx={{ py: 0.5 }}>
      <Typography fontWeight={700} sx={{ color }}>
        Diferencia · {label}
      </Typography>
      <Typography sx={{ fontFamily: MONEY_FONT, fontWeight: 800, fontSize: 22, color }} data-testid="cash-difference">
        {difference > 0 ? "+" : difference < 0 ? "−" : ""}
        {formatMoney(Math.abs(difference))}
      </Typography>
    </Stack>
  );
}

function OpenShiftView({ shift, onPrint }: { shift: CashShift; onPrint: (s: CashShift) => void }) {
  const [movement, setMovement] = useState<ManualCashMovementType | null>(null);
  const [closing, setClosing] = useState(false);
  const detail = useQuery({ queryKey: vqk.cashShift(shift.id), queryFn: () => cashApi.shift(shift.id) });
  const movements = detail.data?.movements ?? [];

  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", lg: "minmax(0, 1fr) minmax(0, 1.2fr)" }, gap: 2 }}>
      <Card>
        <CardContent sx={{ p: 2.5 }}>
          <Stack direction="row" spacing={1.25} alignItems="center" sx={{ mb: 0.5 }}>
            <PointOfSaleRounded color="success" />
            <Typography variant="h6" sx={{ flex: 1 }}>
              Caja abierta
            </Typography>
            <Chip size="small" color="success" variant="outlined" label={`Turno #${shift.id}`} />
          </Stack>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Abrió {shift.openedBy ?? "—"} · {formatDateTime(shift.openedAt)}
          </Typography>
          <ShiftSummary shift={shift} />
          <Stack direction="row" spacing={1} sx={{ mt: 2.5 }} flexWrap="wrap" useFlexGap>
            <Button variant="outlined" color="success" startIcon={<AddCircleOutlineRounded />} onClick={() => setMovement("INGRESO")}>
              Ingreso
            </Button>
            <Button variant="outlined" color="warning" startIcon={<RemoveCircleOutlineRounded />} onClick={() => setMovement("RETIRO")}>
              Retiro
            </Button>
            <Button variant="outlined" color="error" startIcon={<ReceiptRounded />} onClick={() => setMovement("GASTO")}>
              Gasto
            </Button>
            <Tooltip title="Imprimir resumen del turno">
              <IconButton aria-label="Imprimir resumen" onClick={() => onPrint({ ...shift, movements })}>
                <PrintRounded />
              </IconButton>
            </Tooltip>
          </Stack>
          <Button fullWidth size="large" variant="contained" startIcon={<LockRounded />} onClick={() => setClosing(true)} sx={{ mt: 2, minHeight: 52 }}>
            Cerrar caja
          </Button>
        </CardContent>
      </Card>
      <Card sx={{ display: "flex", flexDirection: "column", maxHeight: 640 }}>
        <Typography variant="h6" sx={{ px: 2.5, pt: 2.5, pb: 1 }}>
          Movimientos del turno
        </Typography>
        <Box sx={{ flex: 1, overflowY: "auto" }}>
          <MovementsTable movements={movements} loading={detail.isLoading} />
        </Box>
      </Card>
      {movement && <MovementDialog type={movement} onClose={() => setMovement(null)} />}
      {closing && <CloseCashDialog shift={shift} onClose={() => setClosing(false)} onPrint={onPrint} />}
    </Box>
  );
}

function MovementsTable({ movements, loading }: { movements: NonNullable<CashShift["movements"]>; loading?: boolean }) {
  return (
    <Table size="small" stickyHeader>
      <TableHead>
        <TableRow>
          <TableCell sx={{ pl: 2.5 }}>Hora</TableCell>
          <TableCell>Tipo</TableCell>
          <TableCell>Descripción</TableCell>
          <TableCell align="right" sx={{ pr: 2.5 }}>
            Monto
          </TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {loading &&
          [0, 1, 2].map((i) => (
            <TableRow key={i}>
              <TableCell colSpan={4}>
                <Skeleton height={28} />
              </TableCell>
            </TableRow>
          ))}
        {[...movements].reverse().map((m) => (
          <TableRow key={m.id} hover>
            <TableCell sx={{ pl: 2.5, color: "text.secondary", whiteSpace: "nowrap" }}>{formatTime(m.createdAt)}</TableCell>
            <TableCell sx={{ whiteSpace: "nowrap" }}>{CASH_TYPE_LABEL[m.type] ?? m.type}</TableCell>
            <TableCell sx={{ color: "text.secondary" }}>
              {m.description}
              {m.userName ? ` · ${m.userName}` : ""}
            </TableCell>
            <TableCell align="right" sx={{ pr: 2.5, fontFamily: MONEY_FONT, fontWeight: 700, whiteSpace: "nowrap", color: m.amount < 0 ? "error.main" : "success.main" }}>
              {m.amount < 0 ? `−${formatMoney(-m.amount)}` : `+${formatMoney(m.amount)}`}
            </TableCell>
          </TableRow>
        ))}
        {!loading && movements.length === 0 && (
          <TableRow>
            <TableCell colSpan={4} sx={{ border: 0, py: 4, textAlign: "center", color: "text.secondary" }}>
              Aún no hay movimientos en este turno
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}

const MOVEMENT_META: Record<ManualCashMovementType, { title: string; placeholder: string; color: "success" | "warning" | "error" }> = {
  INGRESO: { title: "Registrar ingreso", placeholder: "Ej. Cambio que trajo el dueño", color: "success" },
  RETIRO: { title: "Registrar retiro", placeholder: "Ej. Depósito al banco, devolución de recarga", color: "warning" },
  GASTO: { title: "Registrar gasto", placeholder: "Ej. Garrafón de agua, papelería", color: "error" },
};

function MovementDialog({ type, onClose }: { type: ManualCashMovementType; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const meta = MOVEMENT_META[type];
  const [amount, setAmount] = useState("");
  const [desc, setDesc] = useState("");
  const value = parseAmount(amount);
  const descOk = desc.trim().length >= 3 && desc.trim().length <= 120;
  const valid = value !== null && descOk;
  const m = useMutation({
    mutationFn: () => cashApi.movement({ type, amount: value!, description: desc.trim() }),
    onSuccess: () => {
      invalidateCash(qc);
      toast({ message: `${CASH_TYPE_LABEL[type]} de ${formatMoney(value)} registrado` });
      onClose();
    },
  });
  const submit = () => valid && !m.isPending && m.mutate();
  return (
    <Dialog open onClose={m.isPending ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{meta.title}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <MoneyField label="Monto" autoFocus value={amount} onChange={setAmount} />
          <TextField
            label="Descripción"
            placeholder={meta.placeholder}
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            error={desc.length > 0 && !descOk}
            helperText={desc.length > 0 && !descOk ? "Escribe de 3 a 120 caracteres" : " "}
            slotProps={{ htmlInput: { maxLength: 120 } }}
          />
          <ApiErrorAlert error={m.error} />
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={m.isPending}>
          Cancelar
        </Button>
        <Button variant="contained" color={meta.color} onClick={submit} disabled={!valid} loading={m.isPending}>
          Registrar
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Cerrar caja
// ---------------------------------------------------------------------------

/** Billetes y monedas de la moneda configurada (Configuración → Tienda). */
const denominations = (): { key: string; value: number; label: string }[] => [
  ...currency().bills.map((v) => ({ key: `b${v}`, value: v, label: `Billetes de ${formatMoney(v)}` })),
  ...currency().coins.map((v) => ({ key: `m${v}`, value: v, label: `Monedas de ${formatMoney(v)}` })),
];

function CloseCashDialog({ shift, onClose, onPrint }: { shift: CashShift; onClose: () => void; onPrint: (s: CashShift) => void }) {
  const qc = useQueryClient();
  const [counted, setCounted] = useState("");
  const [byDenom, setByDenom] = useState(false);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [closed, setClosed] = useState<CashShift | null>(null);

  const denomTotal = fromCents(denominations().reduce((acc, d) => acc + (Number(counts[d.key]) || 0) * toCents(d.value), 0));
  const value = byDenom ? denomTotal : parseAmountOrZero(counted);
  const diff = value !== null ? cashDifference(value, shift.expected) : null;

  const m = useMutation({
    mutationFn: () => cashApi.close(value!, note.trim() || undefined),
    onSuccess: (s) => {
      invalidateCash(qc);
      setClosed(s);
    },
  });
  const submit = () => value !== null && !m.isPending && m.mutate();

  if (closed)
    return (
      <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
          <LockRounded color="success" /> Caja cerrada
        </DialogTitle>
        <DialogContent>
          <ShiftSummary shift={closed} />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button startIcon={<PrintRounded />} onClick={() => onPrint(closed)}>
            Imprimir corte
          </Button>
          <Button variant="contained" onClick={onClose} autoFocus>
            Listo
          </Button>
        </DialogActions>
      </Dialog>
    );

  return (
    <Dialog open onClose={m.isPending ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
        <LockRounded /> Cerrar caja
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Stack direction="row" justifyContent="space-between" alignItems="baseline" sx={{ p: 1.5, borderRadius: "12px", background: alpha("#fff", 0.04) }}>
            <Typography color="text.secondary">Esperado en caja</Typography>
            <Typography sx={{ fontFamily: MONEY_FONT, fontWeight: 800, fontSize: 24 }}>{formatMoney(shift.expected)}</Typography>
          </Stack>
          <FormControlLabel control={<Switch checked={byDenom} onChange={(e) => setByDenom(e.target.checked)} />} label="Contar por denominación" />
          <Collapse in={byDenom} unmountOnExit>
            <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 1.25 }}>
              {denominations().map((d) => {
                const n = Number(counts[d.key]) || 0;
                return (
                  <TextField
                    key={d.key}
                    size="small"
                    label={d.label}
                    value={counts[d.key] ?? ""}
                    onChange={(e) => setCounts((c) => ({ ...c, [d.key]: e.target.value.replace(/\D/g, "").slice(0, 5) }))}
                    helperText={n > 0 ? formatMoney(fromCents(n * toCents(d.value))) : " "}
                    slotProps={{ htmlInput: { inputMode: "numeric", autoComplete: "off" } }}
                  />
                );
              })}
            </Box>
          </Collapse>
          {byDenom ? (
            <Stack direction="row" justifyContent="space-between" alignItems="baseline">
              <Typography fontWeight={700}>Efectivo contado</Typography>
              <Typography sx={{ fontFamily: MONEY_FONT, fontWeight: 800, fontSize: 22 }}>{formatMoney(denomTotal)}</Typography>
            </Stack>
          ) : (
            <MoneyField label="Efectivo contado" allowZero autoFocus value={counted} onChange={setCounted} onKeyDown={(e) => e.key === "Enter" && submit()} />
          )}
          {diff !== null && <DifferenceRow difference={diff} />}
          <TextField label="Nota (opcional)" placeholder="Ej. Faltante por cambio mal dado" value={note} onChange={(e) => setNote(e.target.value)} slotProps={{ htmlInput: { maxLength: 200 } }} />
          <ApiErrorAlert error={m.error} />
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={m.isPending}>
          Cancelar
        </Button>
        <Button variant="contained" startIcon={<LockRounded />} onClick={submit} disabled={value === null} loading={m.isPending}>
          Cerrar caja
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Historial de cortes
// ---------------------------------------------------------------------------

function ShiftHistory({ onPrint }: { onPrint: (s: CashShift) => void }) {
  const { isAdmin } = useAuth();
  const [from, setFrom] = useState(() => localDate());
  const [to, setTo] = useState(() => localDate());
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const limit = 10;
  const params = isAdmin ? { from, to, limit, offset: page * limit } : { limit, offset: page * limit };
  const { data, isLoading, error } = useQuery({ queryKey: vqk.cashShifts(params), queryFn: () => cashApi.shifts(params), placeholderData: keepPreviousData });

  return (
    <Card>
      <Stack direction="row" spacing={1.5} alignItems="center" sx={{ p: 2.5, pb: 1.5 }} flexWrap="wrap" useFlexGap>
        <HistoryRounded color="secondary" />
        <Typography variant="h6" sx={{ flex: 1 }}>
          Cortes de caja
        </Typography>
        {isAdmin ? (
          <>
            <TextField size="small" type="date" label="Desde" value={from} onChange={(e) => (setFrom(e.target.value), setPage(0))} slotProps={{ inputLabel: { shrink: true } }} sx={{ width: 160 }} />
            <TextField size="small" type="date" label="Hasta" value={to} onChange={(e) => (setTo(e.target.value), setPage(0))} slotProps={{ inputLabel: { shrink: true } }} sx={{ width: 160 }} />
          </>
        ) : (
          <Chip size="small" label="Hoy" variant="outlined" />
        )}
      </Stack>
      {error && <ApiErrorAlert error={error} sx={{ mx: 2.5, mb: 2 }} />}
      <TableContainer>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell sx={{ pl: 2.5 }}>Turno</TableCell>
              <TableCell>Apertura</TableCell>
              <TableCell>Cierre</TableCell>
              <TableCell align="right">Fondo</TableCell>
              <TableCell align="right">Esperado</TableCell>
              <TableCell align="right">Contado</TableCell>
              <TableCell align="right" sx={{ pr: 2.5 }}>
                Diferencia
              </TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {isLoading && (
              <TableRow>
                <TableCell colSpan={7}>
                  <Skeleton height={32} />
                </TableCell>
              </TableRow>
            )}
            {data?.items.map((s) => (
              <TableRow key={s.id} hover onClick={() => setSelected(s.id)} sx={{ cursor: "pointer" }}>
                <TableCell sx={{ pl: 2.5, fontWeight: 600 }}>#{s.id}</TableCell>
                <TableCell sx={{ whiteSpace: "nowrap" }}>
                  {formatDateTime(s.openedAt)}
                  <Typography variant="caption" color="text.secondary" component="div">
                    {s.openedBy ?? ""}
                  </Typography>
                </TableCell>
                <TableCell sx={{ whiteSpace: "nowrap" }}>
                  {s.closedAt ? formatDateTime(s.closedAt) : <Chip size="small" color="success" label="Abierta" />}
                  <Typography variant="caption" color="text.secondary" component="div">
                    {s.closedBy ?? ""}
                  </Typography>
                </TableCell>
                <TableCell align="right">{formatMoney(s.openingFloat)}</TableCell>
                <TableCell align="right" sx={{ fontWeight: 700 }}>
                  {formatMoney(s.expected)}
                </TableCell>
                <TableCell align="right">{s.counted !== null ? formatMoney(s.counted) : "—"}</TableCell>
                <TableCell align="right" sx={{ pr: 2.5, fontWeight: 700, color: s.difference == null ? undefined : s.difference < 0 ? "error.main" : s.difference > 0 ? "info.main" : "success.main" }}>
                  {s.difference == null ? "—" : `${s.difference > 0 ? "+" : s.difference < 0 ? "−" : ""}${formatMoney(Math.abs(s.difference))}`}
                </TableCell>
              </TableRow>
            ))}
            {data && data.items.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} sx={{ border: 0, py: 4, textAlign: "center", color: "text.secondary" }}>
                  No hay cortes en este periodo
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
      {selected !== null && <ShiftDetailDialog id={selected} onClose={() => setSelected(null)} onPrint={onPrint} />}
    </Card>
  );
}

function ShiftDetailDialog({ id, onClose, onPrint }: { id: number; onClose: () => void; onPrint: (s: CashShift) => void }) {
  const { data, isLoading, error } = useQuery({ queryKey: vqk.cashShift(id), queryFn: () => cashApi.shift(id) });
  return (
    <Dialog open onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>Turno #{id}</DialogTitle>
      <DialogContent>
        {isLoading && <Skeleton variant="rounded" height={240} />}
        <ApiErrorAlert error={error} />
        {data && (
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(0, 1fr) minmax(0, 1.3fr)" }, gap: 2.5 }}>
            <Box>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Abrió {data.openedBy ?? "—"} · {formatDateTime(data.openedAt)}
                <br />
                {data.closedAt ? `Cerró ${data.closedBy ?? "—"} · ${formatDateTime(data.closedAt)}` : "Sigue abierta"}
              </Typography>
              <ShiftSummary shift={data} />
              {data.note && (
                <Alert severity="info" variant="outlined" sx={{ mt: 1.5 }}>
                  {data.note}
                </Alert>
              )}
            </Box>
            <Box sx={{ maxHeight: 460, overflowY: "auto" }}>
              <MovementsTable movements={data.movements ?? []} />
            </Box>
          </Box>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        {data && (
          <Button startIcon={<PrintRounded />} onClick={() => onPrint(data)}>
            {data.closedAt ? "Imprimir corte" : "Imprimir resumen"}
          </Button>
        )}
        <Button variant="contained" onClick={onClose}>
          Cerrar
        </Button>
      </DialogActions>
    </Dialog>
  );
}
