// Vender → Ventas: historial (hoy por defecto; ADMIN cambia el rango), búsqueda por folio o
// cliente, detalle con reimpresión y cancelación (ADMIN).
import { useEffect, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  InputAdornment,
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
  Typography,
  alpha,
} from "@mui/material";
import SearchRounded from "@mui/icons-material/SearchRounded";
import PrintRounded from "@mui/icons-material/PrintRounded";
import BlockRounded from "@mui/icons-material/BlockRounded";
import ReceiptLongRounded from "@mui/icons-material/ReceiptLongRounded";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { PUBLIC_CUSTOMER, invalidateAfterSale, salesApi, vqk, type Sale, type SaleListParams, type SaleStatus } from "../../api/sales";
import { useAuth } from "../../auth/AuthContext";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { useToast } from "../../components/Toast";
import { useDebounced } from "../../hooks/useDebounced";
import { formatCredits, formatMoney, formatNumber } from "../../utils/credits";
import { formatTime, localDate } from "../../utils/dates";
import { formatDateTime } from "../../utils/format";
import { PrintPortal, SaleTicket } from "./printing";

const MONEY_FONT = '"Oxanium", sans-serif';

export function SaleStatusChip({ status }: { status: SaleStatus }) {
  return status === "CANCELLED" ? <Chip size="small" color="error" variant="outlined" label="Cancelada" sx={{ height: 22 }} /> : <Chip size="small" color="success" variant="outlined" label="Completada" sx={{ height: 22 }} />;
}

export function PaymentChips({ sale }: { sale: Sale }) {
  return (
    <Stack direction="row" spacing={0.5} justifyContent="flex-end">
      {sale.paidCash > 0 && <Chip size="small" label={`Efectivo ${formatMoney(sale.paidCash)}`} color="success" sx={{ height: 22 }} />}
      {sale.paidCredits > 0 && <Chip size="small" label={`Créditos ${formatCredits(sale.paidCredits)}`} color="info" sx={{ height: 22 }} />}
      {sale.total === 0 && <Chip size="small" label="Sin cobro" sx={{ height: 22 }} />}
    </Stack>
  );
}

export function SalesHistoryTab() {
  const { isAdmin } = useAuth();
  const [text, setText] = useState("");
  const [from, setFrom] = useState(() => localDate());
  const [to, setTo] = useState(() => localDate());
  const [status, setStatus] = useState<SaleStatus | "">("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const q = useDebounced(text.trim(), 250);
  const limit = 25;
  useEffect(() => setPage(0), [q, from, to, status]);
  const params: SaleListParams = { q: q || undefined, status: status || undefined, limit, offset: page * limit, ...(isAdmin ? { from, to } : {}) };

  return (
    <Card>
      <Stack direction="row" spacing={1.5} alignItems="center" sx={{ p: 2, pb: 1.5 }} flexWrap="wrap" useFlexGap>
        <TextField
          size="small"
          placeholder="Folio, cliente o artículo…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> }, htmlInput: { "aria-label": "Buscar venta" } }}
          sx={{ width: 280 }}
        />
        {isAdmin ? (
          <>
            <TextField size="small" type="date" label="Desde" value={from} onChange={(e) => setFrom(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} sx={{ width: 160 }} />
            <TextField size="small" type="date" label="Hasta" value={to} onChange={(e) => setTo(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} sx={{ width: 160 }} />
          </>
        ) : (
          <Chip label="Ventas de hoy" variant="outlined" />
        )}
        <TextField select size="small" label="Estado" value={status} onChange={(e) => setStatus(e.target.value as SaleStatus | "")} slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }} sx={{ width: 150 }}>
          <MenuItem value="">Todas</MenuItem>
          <MenuItem value="COMPLETED">Completadas</MenuItem>
          <MenuItem value="CANCELLED">Canceladas</MenuItem>
        </TextField>
      </Stack>
      <SalesTable params={params} onOpen={setSelected} page={page} onPage={setPage} emptyText={q ? "Ninguna venta coincide con la búsqueda" : "Aún no hay ventas en este periodo"} />
      {selected !== null && <SaleDetailDialog id={selected} onClose={() => setSelected(null)} />}
    </Card>
  );
}

/** Tabla paginada de ventas (historial y ficha del cliente). */
export function SalesTable({
  params,
  onOpen,
  page,
  onPage,
  emptyText,
  hideCustomer,
}: {
  params: SaleListParams;
  onOpen: (id: number) => void;
  page: number;
  onPage: (p: number) => void;
  emptyText: string;
  hideCustomer?: boolean;
}) {
  const { data, isLoading, error } = useQuery({ queryKey: vqk.saleList(params), queryFn: () => salesApi.list(params), placeholderData: keepPreviousData });
  const limit = params.limit ?? 25;
  const cols = hideCustomer ? 5 : 6;
  return (
    <>
      {error && <ApiErrorAlert error={error} sx={{ mx: 2, mb: 2 }} />}
      <TableContainer>
        <Table size="small" sx={{ "& td, & th": { py: 0.9 } }}>
          <TableHead>
            <TableRow>
              <TableCell sx={{ pl: 2.5 }}>Folio</TableCell>
              <TableCell>Fecha</TableCell>
              {!hideCustomer && <TableCell>Cliente</TableCell>}
              <TableCell>Artículos</TableCell>
              <TableCell align="right">Pago</TableCell>
              <TableCell align="right" sx={{ pr: 2.5 }}>
                Total
              </TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {isLoading &&
              [0, 1, 2, 3].map((i) => (
                <TableRow key={i}>
                  <TableCell colSpan={cols} sx={{ px: 2.5 }}>
                    <Skeleton height={30} />
                  </TableCell>
                </TableRow>
              ))}
            {data?.items.map((s) => {
              const cancelled = s.status === "CANCELLED";
              const units = s.lines.reduce((a, l) => a + l.units, 0);
              return (
                <TableRow key={s.id} hover onClick={() => onOpen(s.id)} sx={{ cursor: "pointer", ...(cancelled && { "& td": { color: "text.secondary" } }) }}>
                  <TableCell sx={{ pl: 2.5, fontWeight: 700, whiteSpace: "nowrap" }}>
                    {s.folio}
                    {cancelled && (
                      <Box component="span" sx={{ ml: 1 }}>
                        <SaleStatusChip status={s.status} />
                      </Box>
                    )}
                  </TableCell>
                  <TableCell sx={{ whiteSpace: "nowrap" }}>{localDate(new Date(s.createdAt)) === localDate() ? formatTime(s.createdAt) : formatDateTime(s.createdAt)}</TableCell>
                  {!hideCustomer && <TableCell>{s.customerName ?? <Typography variant="body2" color="text.secondary">{PUBLIC_CUSTOMER}</Typography>}</TableCell>}
                  <TableCell sx={{ maxWidth: 280 }}>
                    <Typography variant="body2" noWrap>
                      {s.lines[0]?.description ?? "—"}
                      {s.lines.length > 1 && (
                        <Box component="span" sx={{ color: "text.secondary" }}>
                          {` y ${s.lines.length - 1} más`}
                        </Box>
                      )}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {formatNumber(units)} {units === 1 ? "unidad" : "unidades"}
                    </Typography>
                  </TableCell>
                  <TableCell align="right">
                    <PaymentChips sale={s} />
                  </TableCell>
                  <TableCell align="right" sx={{ pr: 2.5, fontFamily: MONEY_FONT, fontWeight: 700, whiteSpace: "nowrap", textDecoration: cancelled ? "line-through" : undefined }}>
                    {formatMoney(s.total)}
                  </TableCell>
                </TableRow>
              );
            })}
            {data && data.items.length === 0 && (
              <TableRow>
                <TableCell colSpan={cols} sx={{ border: 0, py: 6, textAlign: "center" }}>
                  <ReceiptLongRounded sx={{ fontSize: 44, color: "text.secondary", opacity: 0.4 }} />
                  <Typography color="text.secondary">{emptyText}</Typography>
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
          onPageChange={(_, p) => onPage(p)}
          rowsPerPage={limit}
          rowsPerPageOptions={[limit]}
          labelDisplayedRows={({ from: f, to: t, count }) => `${f}–${t} de ${count}`}
        />
      )}
    </>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <Stack direction="row" justifyContent="space-between" sx={{ py: 0.25 }}>
      <Typography variant="body2" color={strong ? "text.primary" : "text.secondary"} fontWeight={strong ? 700 : 400}>
        {label}
      </Typography>
      <Typography sx={{ fontFamily: MONEY_FONT, fontWeight: strong ? 800 : 600, fontSize: strong ? 20 : undefined, fontVariantNumeric: "tabular-nums" }}>{value}</Typography>
    </Stack>
  );
}

/** Detalle de una venta: líneas, pago, reimpresión y cancelación (ADMIN). */
export function SaleDetailDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: sale, isLoading, error } = useQuery({ queryKey: vqk.sale(id), queryFn: () => salesApi.get(id) });
  const [printing, setPrinting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const reasonOk = reason.trim().length >= 3 && reason.trim().length <= 200;
  const cancel = useMutation({
    mutationFn: () => salesApi.cancel(id, reason.trim()),
    onSuccess: (s) => {
      qc.setQueryData(vqk.sale(id), s);
      invalidateAfterSale(qc, { credits: s.paidCredits > 0 });
      toast({
        title: `Venta ${s.folio} cancelada`,
        message: [
          s.paidCash > 0 ? `Devuelve ${formatMoney(s.paidCash)} en efectivo.` : null,
          s.paidCredits > 0 ? `Se regresaron ${formatCredits(s.paidCredits)} al cliente.` : null,
          "El stock se repuso.",
        ]
          .filter(Boolean)
          .join(" "),
      });
      setCancelling(false);
    },
  });
  const submitCancel = () => reasonOk && !cancel.isPending && cancel.mutate();

  return (
    <Dialog open onClose={cancel.isPending ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
        <ReceiptLongRounded color="primary" />
        <Box sx={{ flex: 1 }}>Venta {sale?.folio ?? ""}</Box>
        {sale && <SaleStatusChip status={sale.status} />}
      </DialogTitle>
      <DialogContent>
        {isLoading && <Skeleton variant="rounded" height={220} />}
        <ApiErrorAlert error={error} />
        {sale && !cancelling && (
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">
              {formatDateTime(sale.createdAt)}
              {sale.userName ? ` · Atendió ${sale.userName}` : ""}
              {sale.device ? ` · ${sale.device}` : ""}
              <br />
              Cliente:{" "}
              {sale.customerId ? (
                <Box
                  component="button"
                  type="button"
                  onClick={() => {
                    onClose();
                    navigate(`/clientes/${sale.customerId}`);
                  }}
                  sx={{ all: "unset", cursor: "pointer", color: "secondary.main", fontWeight: 600, "&:hover": { textDecoration: "underline" } }}
                >
                  {sale.customerName}
                </Box>
              ) : (
                <b>{PUBLIC_CUSTOMER}</b>
              )}
            </Typography>
            {sale.status === "CANCELLED" && (
              <Alert severity="error" variant="outlined">
                Cancelada {sale.cancelledAt ? formatDateTime(sale.cancelledAt) : ""}
                {sale.cancelledBy ? ` por ${sale.cancelledBy}` : ""}
                {sale.cancelReason ? `: ${sale.cancelReason}` : ""}
              </Alert>
            )}
            <Table size="small" sx={{ "& td, & th": { py: 0.6, borderColor: alpha("#fff", 0.06) } }}>
              <TableHead>
                <TableRow>
                  <TableCell sx={{ pl: 0 }}>Artículo</TableCell>
                  <TableCell align="right">Unidades</TableCell>
                  <TableCell align="right">Precio</TableCell>
                  <TableCell align="right" sx={{ pr: 0 }}>
                    Importe
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {sale.lines.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell sx={{ pl: 0 }}>
                      {l.description}
                      {(l.category || (isAdmin && l.unitCost !== null)) && (
                        <Typography variant="caption" color="text.secondary" component="div">
                          {[l.category, isAdmin && l.unitCost !== null ? `costo ${formatMoney(l.unitCost)} c/u` : null].filter(Boolean).join(" · ")}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell align="right">{formatNumber(l.units)}</TableCell>
                    <TableCell align="right">{formatMoney(l.unitPrice)}</TableCell>
                    <TableCell align="right" sx={{ pr: 0, fontWeight: 700 }}>
                      {formatMoney(l.total)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Box sx={{ p: 1.5, borderRadius: "12px", background: alpha("#fff", 0.04) }}>
              {sale.discount > 0 && (
                <>
                  <Line label="Subtotal" value={formatMoney(sale.subtotal)} />
                  <Line label="Descuento" value={`−${formatMoney(sale.discount)}`} />
                </>
              )}
              <Line label="Total" value={formatMoney(sale.total)} strong />
              {sale.paidCash > 0 && <Line label="Efectivo" value={formatMoney(sale.paidCash)} />}
              {sale.cashReceived !== null && <Line label="Recibido" value={formatMoney(sale.cashReceived)} />}
              {sale.change > 0 && <Line label="Cambio" value={formatMoney(sale.change)} />}
              {sale.paidCredits > 0 && <Line label="Créditos" value={formatCredits(sale.paidCredits)} />}
              {sale.balanceAfter !== null && <Line label="Saldo del cliente tras la venta" value={formatCredits(sale.balanceAfter)} />}
            </Box>
            {sale.note && <Typography variant="body2">Nota: {sale.note}</Typography>}
          </Stack>
        )}
        {sale && cancelling && (
          <Stack spacing={2}>
            <Typography color="text.secondary">
              Se cancelará la venta <b style={{ color: "#fff" }}>{sale.folio}</b> por {formatMoney(sale.total)}: se repone el stock
              {sale.paidCredits > 0 ? `, se regresan ${formatCredits(sale.paidCredits)} al cliente` : ""}
              {sale.paidCash > 0 ? ` y se registra la salida de ${formatMoney(sale.paidCash)} de la caja (devuélvelos al cliente)` : ""}.
            </Typography>
            <TextField
              autoFocus
              label="Motivo"
              placeholder="Ej. Cobro equivocado, devolución del producto…"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && submitCancel()}
              error={reason.length > 0 && !reasonOk}
              helperText={reason.length > 0 && !reasonOk ? "Escribe de 3 a 200 caracteres" : "Obligatorio"}
              slotProps={{ htmlInput: { maxLength: 200 } }}
            />
            <ApiErrorAlert error={cancel.error} />
          </Stack>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        {sale && !cancelling && (
          <>
            {isAdmin && sale.status === "COMPLETED" && (
              <Button color="error" startIcon={<BlockRounded />} onClick={() => setCancelling(true)} sx={{ mr: "auto" }}>
                Cancelar venta
              </Button>
            )}
            <Button startIcon={<PrintRounded />} onClick={() => setPrinting(true)}>
              Imprimir ticket
            </Button>
            <Button variant="contained" onClick={onClose}>
              Cerrar
            </Button>
          </>
        )}
        {sale && cancelling && (
          <>
            <Button color="inherit" onClick={() => setCancelling(false)} disabled={cancel.isPending}>
              Volver
            </Button>
            <Button variant="contained" color="error" startIcon={<BlockRounded />} onClick={submitCancel} disabled={!reasonOk} loading={cancel.isPending}>
              Cancelar venta
            </Button>
          </>
        )}
        {!sale && (
          <Button variant="contained" onClick={onClose}>
            Cerrar
          </Button>
        )}
      </DialogActions>
      {printing && sale && (
        <PrintPortal onDone={() => setPrinting(false)}>
          <SaleTicket sale={sale} />
        </PrintPortal>
      )}
    </Dialog>
  );
}
