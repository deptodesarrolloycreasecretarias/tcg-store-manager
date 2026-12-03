import { Fragment, useState } from "react";
import {
  Alert,
  Box,
  Collapse,
  IconButton,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import KeyboardArrowDownRounded from "@mui/icons-material/KeyboardArrowDownRounded";
import UndoRounded from "@mui/icons-material/UndoRounded";
import ReceiptLongRounded from "@mui/icons-material/ReceiptLongRounded";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "react-router-dom";
import { api } from "../api/endpoints";
import { invalidateAfterOperation } from "../api/invalidate";
import type { Operation } from "../api/types";
import { formatCredits } from "../utils/credits";
import { formatDateTime, formatRelative } from "../utils/format";
import { ApiErrorAlert } from "./ErrorAlert";
import { OpTypeChip, SignedAmount } from "./Credits";
import { ConfirmDialog } from "./ConfirmDialog";
import { useToast } from "./Toast";

type Props = {
  operations: Operation[] | undefined;
  loading?: boolean;
  /** Mostrar la columna de cliente (diario) o no (ficha). */
  showCustomer?: boolean;
  /** Si es true se muestra "Revertir" (solo ADMIN). */
  canReverse?: boolean;
  emptyText?: string;
  dense?: boolean;
};

function summary(op: Operation): string {
  if (op.lines.length === 0) return op.note ?? "—";
  const first = op.lines[0];
  const firstText = first.units > 1 ? `${first.units} × ${first.description}` : first.description;
  return op.lines.length > 1 ? `${firstText} y ${op.lines.length - 1} más` : firstText;
}

export function OperationsTable({ operations, loading, showCustomer, canReverse, emptyText = "No hay operaciones", dense }: Props) {
  const [open, setOpen] = useState<number | null>(null);
  const [reversing, setReversing] = useState<Operation | null>(null);
  const cols = showCustomer ? 8 : 7;

  return (
    <>
      <TableContainer>
        <Table size={dense ? "small" : "medium"} sx={{ "& td, & th": { py: dense ? 0.75 : 1.1 } }}>
          <TableHead>
            <TableRow>
              <TableCell sx={{ width: 44, pl: 2 }} />
              <TableCell>Fecha</TableCell>
              {showCustomer && <TableCell>Cliente</TableCell>}
              <TableCell>Tipo</TableCell>
              <TableCell>Detalle</TableCell>
              <TableCell align="right">Total</TableCell>
              <TableCell align="right">Saldo después</TableCell>
              <TableCell align="right" sx={{ pr: 2, width: 56 }} />
            </TableRow>
          </TableHead>
          <TableBody>
            {loading &&
              [0, 1, 2, 3].map((i) => (
                <TableRow key={i}>
                  <TableCell colSpan={cols} sx={{ px: 2 }}>
                    <Skeleton height={34} />
                  </TableCell>
                </TableRow>
              ))}
            {!loading && operations?.length === 0 && (
              <TableRow>
                <TableCell colSpan={cols} sx={{ py: 6, textAlign: "center", border: 0 }}>
                  <ReceiptLongRounded sx={{ fontSize: 40, color: "text.secondary", opacity: 0.5 }} />
                  <Typography color="text.secondary">{emptyText}</Typography>
                </TableCell>
              </TableRow>
            )}
            {!loading &&
              operations?.map((op) => {
                const isOpen = open === op.id;
                const reversed = op.reversedById !== null;
                return (
                  <Fragment key={op.id}>
                    <TableRow
                      hover
                      onClick={() => setOpen(isOpen ? null : op.id)}
                      sx={{
                        cursor: "pointer",
                        "& > td": { borderBottom: isOpen ? 0 : undefined },
                        ...(reversed && { "& td": { color: "text.secondary" } }),
                      }}
                    >
                      <TableCell sx={{ pl: 2 }}>
                        <IconButton size="small" aria-label={isOpen ? "Contraer" : "Expandir"}>
                          <KeyboardArrowDownRounded sx={{ transition: "transform .2s", transform: isOpen ? "rotate(180deg)" : "none" }} />
                        </IconButton>
                      </TableCell>
                      <TableCell sx={{ whiteSpace: "nowrap" }}>
                        <Tooltip title={formatDateTime(op.createdAt)}>
                          <span>{formatRelative(op.createdAt)}</span>
                        </Tooltip>
                        <Typography variant="caption" color="text.secondary" sx={{ display: "block", lineHeight: 1.2 }}>
                          #{op.id}
                          {op.userName ? ` · ${op.userName}` : ""}
                        </Typography>
                      </TableCell>
                      {showCustomer && (
                        <TableCell>
                          <Box
                            component={RouterLink}
                            to={`/clientes/${op.customerId}`}
                            onClick={(e) => e.stopPropagation()}
                            sx={{ color: "inherit", textDecoration: "none", "&:hover": { color: "secondary.main" } }}
                          >
                            <Typography fontWeight={600} sx={{ lineHeight: 1.2 }}>
                              {op.customerNickname ?? op.customerName}
                            </Typography>
                            {op.customerNickname && (
                              <Typography variant="caption" color="text.secondary">
                                {op.customerName}
                              </Typography>
                            )}
                          </Box>
                        </TableCell>
                      )}
                      <TableCell>
                        <Stack direction="row" spacing={0.75} alignItems="center">
                          <OpTypeChip type={op.type} />
                          {reversed && (
                            <Typography variant="caption" color="warning.main" fontWeight={600}>
                              Revertida
                            </Typography>
                          )}
                        </Stack>
                      </TableCell>
                      <TableCell sx={{ maxWidth: 280 }}>
                        <Typography noWrap variant="body2">
                          {summary(op)}
                        </Typography>
                      </TableCell>
                      <TableCell align="right">
                        <SignedAmount value={op.total} sx={reversed ? { textDecoration: "line-through", opacity: 0.6 } : undefined} />
                      </TableCell>
                      <TableCell align="right" sx={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                        {formatCredits(op.balanceAfter)}
                      </TableCell>
                      <TableCell align="right" sx={{ pr: 2 }}>
                        {canReverse && op.type !== "REVERSO" && !reversed && isSaleOperation(op) && (
                          <Tooltip title="Se revierte cancelando la venta en Vender → Ventas">
                            <span>
                              <IconButton size="small" disabled aria-label="Se cancela desde la venta">
                                <UndoRounded fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
                        )}
                        {canReverse && op.type !== "REVERSO" && !reversed && !isSaleOperation(op) && (
                          <Tooltip title="Revertir">
                            <IconButton
                              size="small"
                              onClick={(e) => {
                                e.stopPropagation();
                                setReversing(op);
                              }}
                            >
                              <UndoRounded fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        )}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell colSpan={cols} sx={{ p: 0, ...(isOpen ? {} : { borderBottom: 0 }) }}>
                        <Collapse in={isOpen} unmountOnExit>
                          <OperationDetail op={op} />
                        </Collapse>
                      </TableCell>
                    </TableRow>
                  </Fragment>
                );
              })}
          </TableBody>
        </Table>
      </TableContainer>
      {reversing && <ReverseDialog op={reversing} onClose={() => setReversing(null)} />}
    </>
  );
}

/** Fase 8: la operación COMPRA de una venta del punto de venta ("Venta V-000123") se revierte cancelando la venta. */
function isSaleOperation(op: Operation): boolean {
  return op.type === "COMPRA" && op.lines.length === 1 && op.lines[0].productId === null && /^Venta V-\d+$/.test(op.lines[0].description);
}

function OperationDetail({ op }: { op: Operation }) {
  return (
    <Box
      sx={(t) => ({
        mx: 2,
        mb: 2,
        p: 2,
        borderRadius: "12px",
        background: alpha(t.palette.surface.main, 0.7),
        border: `1px solid ${alpha("#fff", 0.06)}`,
      })}
    >
      <Table size="small" sx={{ "& td, & th": { py: 0.6, borderColor: alpha("#fff", 0.05) } }}>
        <TableHead>
          <TableRow>
            <TableCell>Descripción</TableCell>
            <TableCell align="right">Unidades</TableCell>
            <TableCell align="right">Precio unitario</TableCell>
            <TableCell align="right">Cantidad</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {op.lines.map((l) => (
            <TableRow key={l.id}>
              <TableCell>{l.description}</TableCell>
              <TableCell align="right">{l.units}</TableCell>
              <TableCell align="right">{formatCredits(l.unitPrice)}</TableCell>
              <TableCell align="right">
                <SignedAmount value={l.amount} strong={false} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Stack direction="row" spacing={3} flexWrap="wrap" useFlexGap sx={{ mt: 1.5, color: "text.secondary", fontSize: 14 }}>
        <span>{formatDateTime(op.createdAt)}</span>
        {op.userName && <span>Registró: {op.userName}</span>}
        {op.note && (
          <span>
            Nota: <Box component="span" sx={{ color: "text.primary" }}>{op.note}</Box>
          </span>
        )}
        {op.reversesId && <span>Revierte la operación #{op.reversesId}</span>}
        {op.reversedById && (
          <Box component="span" sx={{ color: "warning.main" }}>
            Revertida por la operación #{op.reversedById}
          </Box>
        )}
      </Stack>
    </Box>
  );
}

function ReverseDialog({ op, onClose }: { op: Operation; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const qc = useQueryClient();
  const toast = useToast();
  const valid = reason.trim().length >= 3 && reason.trim().length <= 200;
  const m = useMutation({
    mutationFn: () => api.reverseOperation(op.id, reason.trim()),
    onSuccess: (rev) => {
      invalidateAfterOperation(qc, { stock: op.lines.some((l) => l.productId !== null) });
      toast({
        title: "Operación revertida",
        message: `Se registró el reverso #${rev.id}. Saldo de ${op.customerNickname ?? op.customerName}: ${formatCredits(rev.balanceAfter)}`,
      });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      open
      danger
      title={`Revertir operación #${op.id}`}
      confirmLabel="Revertir"
      loading={m.isPending}
      confirmDisabled={!valid}
      onClose={onClose}
      onConfirm={() => valid && m.mutate()}
    >
      <Typography sx={{ mb: 2 }}>
        Se creará un reverso de <SignedAmount value={-op.total} /> para{" "}
        <b style={{ color: "#fff" }}>{op.customerNickname ?? op.customerName}</b>. Las operaciones no se borran: quedará registro de ambas.
      </Typography>
      {op.type === "RECARGA" && op.paidCash !== false && (
        <Alert severity="info" variant="outlined" sx={{ mb: 2 }}>
          Si la recarga se cobró en efectivo, revertirla no saca el dinero de la caja: si se lo devuelves al cliente, registra un retiro en Vender → Caja.
        </Alert>
      )}
      <TextField
        autoFocus
        label="Motivo"
        placeholder="Ej. Cobro duplicado, producto devuelto…"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        error={reason.length > 0 && !valid}
        helperText={reason.length > 0 && !valid ? "Escribe de 3 a 200 caracteres" : "Obligatorio"}
        slotProps={{ htmlInput: { maxLength: 200 } }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && valid && !m.isPending) m.mutate();
        }}
      />
      <ApiErrorAlert error={m.error} sx={{ mt: 2 }} />
    </ConfirmDialog>
  );
}
