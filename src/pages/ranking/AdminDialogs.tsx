// Diálogos del ADMIN: ajustar puntos y recalcular un mes.
import { useState } from "react";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, InputAdornment, MenuItem, Stack, TextField, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import TuneRounded from "@mui/icons-material/TuneRounded";
import RestartAltRounded from "@mui/icons-material/RestartAltRounded";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { invalidateRanking, rankingApi } from "../../api/ranking";
import type { CustomerSummary } from "../../api/types";
import { CustomerPicker } from "../../components/CustomerPicker";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { useToast } from "../../components/Toast";
import { addMonths, capitalize, currentMonth, formatMonth, formatSignedPoints } from "../../utils/ranking";
import { GameDot } from "../tournaments/common";
import { useActiveGames } from "./RankingWidgets";

/** Últimos 13 meses (del actual hacia atrás) más el indicado, para los selectores. */
function monthOptions(extra?: string) {
  const cur = currentMonth();
  const list = Array.from({ length: 13 }, (_, i) => addMonths(cur, -i));
  if (extra && !list.includes(extra)) list.push(extra);
  return list.sort().reverse();
}

type AdjustProps = {
  open: boolean;
  onClose: () => void;
  /** Cliente fijo (desde su ficha). */
  customer?: { id: number; label: string };
  defaultMonth?: string;
  defaultGameId?: number | null;
};

export function AdjustPointsDialog({ open, onClose, customer, defaultMonth, defaultGameId = null }: AdjustProps) {
  const qc = useQueryClient();
  const toast = useToast();
  const games = useActiveGames();
  const [picked, setPicked] = useState<CustomerSummary | null>(null);
  const [gameId, setGameId] = useState<number | null>(defaultGameId);
  const [month, setMonth] = useState(defaultMonth ?? currentMonth());
  const [sign, setSign] = useState<1 | -1>(1);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);

  const customerId = customer?.id ?? picked?.id ?? null;
  const value = Number(amount);
  const points = Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
  const amountError = !amount ? "Escribe los puntos" : !(value > 0 && value <= 1000) ? "De 0.01 a 1000" : Math.abs(value * 100 - Math.round(value * 100)) > 1e-6 ? "Máximo 2 decimales" : null;
  const noteError = note.trim().length < 3 || note.trim().length > 200 ? "De 3 a 200 caracteres" : null;
  const valid = !!customerId && !amountError && !noteError;

  const m = useMutation({
    mutationFn: () => rankingApi.createAdjustment({ customerId: customerId!, gameId, month, points: sign * points, note: note.trim() }),
    onSuccess: (e) => {
      invalidateRanking(qc);
      toast({ title: "Ajuste guardado", message: `${formatSignedPoints(e.points)} pts · ${capitalize(formatMonth(e.month))}` });
      onClose();
    },
  });

  return (
    <Dialog open={open} onClose={m.isPending ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
        <TuneRounded color="secondary" /> Ajustar puntos
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          {customer ? (
            <TextField label="Cliente" value={customer.label} disabled />
          ) : (
            <Box>
              <CustomerPicker value={picked} onChange={setPicked} autoFocus />
              {tried && !customerId && (
                <Typography variant="caption" color="error">
                  Elige un cliente
                </Typography>
              )}
            </Box>
          )}
          <Stack direction="row" spacing={1.5}>
            <TextField select label="Ranking" value={gameId ?? "general"} onChange={(e) => setGameId(e.target.value === "general" ? null : Number(e.target.value))} sx={{ flex: 1 }}>
              <MenuItem value="general">General</MenuItem>
              {games.active.map((g) => (
                <MenuItem key={g.id} value={g.id}>
                  <Stack direction="row" spacing={1} alignItems="center">
                    <GameDot color={g.color} size={8} />
                    <span>{g.name}</span>
                  </Stack>
                </MenuItem>
              ))}
            </TextField>
            <TextField select label="Mes" value={month} onChange={(e) => setMonth(e.target.value)} sx={{ flex: 1 }}>
              {monthOptions(month).map((x) => (
                <MenuItem key={x} value={x}>
                  {capitalize(formatMonth(x))}
                </MenuItem>
              ))}
            </TextField>
          </Stack>
          <Stack direction="row" spacing={1.5} alignItems="flex-start">
            <ToggleButtonGroup exclusive value={sign} onChange={(_, v) => v && setSign(v)} sx={{ height: 56 }}>
              <ToggleButton value={1} sx={{ px: 2, fontWeight: 700, "&.Mui-selected": { color: "#3DD68C" } }}>
                Sumar
              </ToggleButton>
              <ToggleButton value={-1} sx={{ px: 2, fontWeight: 700, "&.Mui-selected": { color: "#FF5C6A" } }}>
                Restar
              </ToggleButton>
            </ToggleButtonGroup>
            <TextField
              label="Puntos"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
              error={tried && !!amountError}
              helperText={tried && amountError ? amountError : " "}
              slotProps={{ htmlInput: { inputMode: "decimal" }, input: { startAdornment: <InputAdornment position="start">{sign > 0 ? "+" : "−"}</InputAdornment>, endAdornment: <InputAdornment position="end">pts</InputAdornment> } }}
              sx={{ flex: 1 }}
            />
          </Stack>
          <TextField
            label="Motivo"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            error={tried && !!noteError}
            helperText={tried && noteError ? noteError : "Queda en el historial del cliente"}
            multiline
            minRows={2}
            slotProps={{ htmlInput: { maxLength: 200 } }}
          />
          {m.error && <ApiErrorAlert error={m.error} />}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={m.isPending}>
          Cancelar
        </Button>
        <Button
          variant="contained"
          loading={m.isPending}
          onClick={() => {
            setTried(true);
            if (valid) m.mutate();
          }}
        >
          Guardar ajuste
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function RecalculateDialog({ open, onClose, defaultMonth }: { open: boolean; onClose: () => void; defaultMonth?: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [month, setMonth] = useState(defaultMonth ?? currentMonth());
  const m = useMutation({
    mutationFn: () => rankingApi.recalculate(month),
    onSuccess: (r) => {
      invalidateRanking(qc, { tables: true, tournaments: true });
      toast({
        title: `${capitalize(formatMonth(month))} recalculado`,
        message: r.tournaments ? `${r.tournaments} ${r.tournaments === 1 ? "torneo" : "torneos"} · ${r.entries} registros de puntos` : "No hubo torneos finalizados ese mes",
      });
      onClose();
    },
  });
  return (
    <Dialog open={open} onClose={m.isPending ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
        <RestartAltRounded color="warning" /> Recalcular mes
      </DialogTitle>
      <DialogContent>
        <TextField select label="Mes" value={month} onChange={(e) => setMonth(e.target.value)} sx={{ mt: 1, mb: 2 }} fullWidth>
          {monthOptions(month).map((x) => (
            <MenuItem key={x} value={x}>
              {capitalize(formatMonth(x))}
            </MenuItem>
          ))}
        </TextField>
        <Alert severity="warning" variant="outlined">
          Se borran y se vuelven a calcular los puntos de <b>todos los torneos finalizados</b> de {formatMonth(month)} con la tabla vigente en la fecha de cada uno. Los ajustes manuales no se tocan.
        </Alert>
        {m.error && <ApiErrorAlert error={m.error} sx={{ mt: 2 }} />}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={m.isPending}>
          Cancelar
        </Button>
        <Button variant="contained" color="warning" loading={m.isPending} onClick={() => m.mutate()}>
          Recalcular
        </Button>
      </DialogActions>
    </Dialog>
  );
}
