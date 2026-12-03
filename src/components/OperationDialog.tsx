import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Box,
  Button,
  ButtonBase,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  alpha,
} from "@mui/material";
import AddCardRounded from "@mui/icons-material/AddCardRounded";
import TuneRounded from "@mui/icons-material/TuneRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import type { CreatableOperationType, CustomerSummary } from "../api/types";
import { useCreateOperation } from "../hooks/useCreateOperation";
import { formatCredits, parseAmount, sumCredits } from "../utils/credits";
import { AmountField } from "./AmountField";
import { ApiErrorAlert } from "./ErrorAlert";
import { useToast } from "./Toast";

export const QUICK_AMOUNTS = [50, 100, 200, 500];

type Mode = Exclude<CreatableOperationType, "COMPRA">;

const META: Record<Mode, { title: string; icon: ReactNode; color: string; confirm: string; done: string; defaultDesc: string }> = {
  RECARGA: { title: "Recargar créditos", icon: <AddCardRounded />, color: "#2FA3E6", confirm: "Recargar", done: "Recarga registrada", defaultDesc: "Recarga de créditos" },
  PREMIO: { title: "Entregar premio", icon: <EmojiEventsRounded />, color: "#F5B94A", confirm: "Entregar premio", done: "Premio entregado", defaultDesc: "Premio" },
  AJUSTE: { title: "Ajuste de saldo", icon: <TuneRounded />, color: "#B07CE8", confirm: "Aplicar ajuste", done: "Ajuste aplicado", defaultDesc: "Ajuste manual" },
};

/** Botón grande de monto rápido. */
export function QuickAmountButton({ value, selected, onClick, color, posTap }: { value: number; selected: boolean; onClick: () => void; color: string; posTap?: boolean }) {
  return (
    <ButtonBase
      onClick={onClick}
      data-pos-tap={posTap ? "" : undefined}
      sx={{
        height: 64,
        borderRadius: "14px",
        fontFamily: '"Oxanium", sans-serif',
        fontSize: 24,
        fontWeight: 700,
        color: selected ? "#fff" : "text.primary",
        border: `1px solid ${selected ? color : alpha("#fff", 0.1)}`,
        background: selected ? `linear-gradient(135deg, ${color}, ${alpha(color, 0.7)})` : alpha("#fff", 0.04),
        boxShadow: selected ? `0 8px 24px -10px ${color}` : "none",
        transition: "all .15s ease",
        "&:hover": { background: selected ? undefined : alpha(color, 0.12) },
        "&:active": { transform: "scale(0.97)" },
      }}
    >
      {value}
      <Box component="span" sx={{ fontSize: 13, ml: 0.5, opacity: 0.8 }}>
        cr
      </Box>
    </ButtonBase>
  );
}

export function OperationDialog({ customer, mode, onClose }: { customer: CustomerSummary; mode: Mode | null; onClose: () => void }) {
  const toast = useToast();
  const [amount, setAmount] = useState("");
  const [desc, setDesc] = useState("");
  const [note, setNote] = useState("");
  const [sign, setSign] = useState<1 | -1>(1);
  const [paidCash, setPaidCash] = useState(true);
  const [tried, setTried] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const op = useCreateOperation({
    onSuccess: (res) => {
      toast({
        title: META[res.type as Mode]?.done ?? "Operación registrada",
        message: `${customer.nickname ?? customer.name}: nuevo saldo ${formatCredits(res.balanceAfter)}`,
        warnings: res.warnings,
      });
      onClose();
    },
  });

  // Nuevo clientRequestId cada vez que se abre el diálogo.
  useEffect(() => {
    if (!mode) return;
    setAmount("");
    setDesc("");
    setNote("");
    setSign(1);
    setPaidCash(true);
    setTried(false);
    op.reset();
    op.resetRequestId();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  if (!mode) return null;
  const meta = META[mode];
  const value = parseAmount(amount);
  const noteOk = mode !== "AJUSTE" || note.trim().length >= 3;
  const valid = value !== null && noteOk && note.length <= 200;
  const delta = value === null ? 0 : mode === "AJUSTE" ? sign * value : value;
  const after = sumCredits([customer.balance, delta]);

  const submit = () => {
    setTried(true);
    if (!valid || value === null) return;
    op.submit({
      customerId: customer.id,
      type: mode,
      note: note.trim() || undefined,
      ...(mode === "RECARGA" ? { paidCash } : {}),
      lines: [{ description: desc.trim() || meta.defaultDesc, units: 1, unitPrice: mode === "AJUSTE" ? sign * value : value }],
    });
  };

  return (
    <Dialog open onClose={op.isPending ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
        <Box sx={{ color: meta.color, display: "flex" }}>{meta.icon}</Box>
        {meta.title}
      </DialogTitle>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Typography color="text.secondary" sx={{ mb: 2 }}>
            {customer.nickname ? `${customer.nickname} · ${customer.name}` : customer.name}
          </Typography>
          <Stack spacing={2}>
            {mode === "AJUSTE" && (
              <ToggleButtonGroup exclusive fullWidth value={sign} onChange={(_, v) => v && setSign(v)} color="secondary">
                <ToggleButton value={1}>Sumar</ToggleButton>
                <ToggleButton value={-1}>Restar</ToggleButton>
              </ToggleButtonGroup>
            )}
            {mode === "RECARGA" && (
              <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 1 }}>
                {QUICK_AMOUNTS.map((a) => (
                  <QuickAmountButton key={a} value={a} color={meta.color} selected={value === a} onClick={() => {
                      setAmount(String(a));
                      amountRef.current?.focus();
                    }}
                  />
                ))}
              </Box>
            )}
            <AmountField
              label={mode === "RECARGA" ? "Otra cantidad" : "Cantidad"}
              autoFocus
              inputRef={amountRef}
              value={amount}
              onChange={setAmount}
              showError={tried}
            />
            {mode === "PREMIO" && (
              <TextField
                label="Descripción"
                placeholder="Ej. 1er lugar torneo semanal Digimon"
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                slotProps={{ htmlInput: { maxLength: 120 } }}
              />
            )}
            <TextField
              label={mode === "AJUSTE" ? "Motivo (obligatorio)" : "Nota (opcional)"}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              error={tried && !noteOk}
              helperText={tried && !noteOk ? "Escribe al menos 3 caracteres" : undefined}
              slotProps={{ htmlInput: { maxLength: 200 } }}
            />
            {mode === "RECARGA" && (
              <FormControlLabel
                control={<Switch checked={paidCash} onChange={(e) => setPaidCash(e.target.checked)} />}
                label="Cobrada en efectivo"
                sx={{ mt: -0.5 }}
              />
            )}
            <Box
              sx={{
                p: 1.5,
                borderRadius: "12px",
                background: alpha("#fff", 0.04),
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Typography color="text.secondary">Saldo</Typography>
              <Typography sx={{ fontFamily: '"Oxanium", sans-serif', fontWeight: 700, fontSize: 18 }}>
                {formatCredits(customer.balance)} →{" "}
                <Box component="span" sx={{ color: after < 0 ? "error.main" : "success.main" }}>
                  {formatCredits(after)}
                </Box>
              </Typography>
            </Box>
            <ApiErrorAlert error={op.error} />
          </Stack>
          <button type="submit" hidden />
        </form>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={op.isPending}>
          Cancelar
        </Button>
        <Button variant="contained" color={mode === "RECARGA" ? "secondary" : "primary"} onClick={submit} loading={op.isPending}>
          {meta.confirm}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
