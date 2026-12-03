// Configuración → Puntos: tablas versionadas del ranking, editor con vista previa y recálculo.
import { useMemo, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  MenuItem,
  Skeleton,
  Stack,
  TextField,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import AddRounded from "@mui/icons-material/AddRounded";
import EditRounded from "@mui/icons-material/EditRounded";
import DeleteOutlineRounded from "@mui/icons-material/DeleteOutlineRounded";
import LockRounded from "@mui/icons-material/LockRounded";
import ContentCopyRounded from "@mui/icons-material/ContentCopyRounded";
import LeaderboardRounded from "@mui/icons-material/LeaderboardRounded";
import RestartAltRounded from "@mui/icons-material/RestartAltRounded";
import PublicRounded from "@mui/icons-material/PublicRounded";
import AutoAwesomeRounded from "@mui/icons-material/AutoAwesomeRounded";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, qk } from "../../api/endpoints";
import { invalidateRanking, rankingApi, rqk, type PointsRules, type PointsTable } from "../../api/ranking";
import type { Game } from "../../api/types";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { SectionCard } from "../../components/SectionCard";
import { useToast } from "../../components/Toast";
import { localDate, parseLocalDate } from "../../utils/dates";
import { formatDateTime } from "../../utils/format";
import { DEFAULT_RULES, computePoints, formatPoints, placementLabel, rulesSummary, validateRules } from "../../utils/ranking";
import { DISPLAY, GameDot } from "../tournaments/common";
import { RecalculateDialog } from "../ranking/AdminDialogs";
import { GENERAL_ACCENT, useActiveGames } from "../ranking/RankingWidgets";

const formatDay = (s: string) => (s <= "2000-01-01" ? "siempre" : parseLocalDate(s).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" }));

type Editing = { mode: "new" | "edit" | "version"; table?: PointsTable; gameId: number | null };

export function PointsTab() {
  const q = useQuery({ queryKey: rqk.tables, queryFn: rankingApi.pointsTables });
  const games = useQuery({ queryKey: qk.games, queryFn: api.games });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<PointsTable | null>(null);
  const [recalc, setRecalc] = useState(false);
  const today = localDate();

  const groups = useMemo(() => {
    const list = q.data ?? [];
    const gs: { key: string; game: Game | null; tables: PointsTable[] }[] = [{ key: "general", game: null, tables: list.filter((t) => t.gameId === null) }];
    for (const g of games.data ?? []) {
      const tables = list.filter((t) => t.gameId === g.id);
      if (g.active || tables.length) gs.push({ key: String(g.id), game: g, tables });
    }
    for (const g of gs) g.tables.sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
    return gs;
  }, [q.data, games.data]);
  // La tabla general más antigua no se puede borrar (409 del servidor).
  const oldestGeneralId = [...(groups[0]?.tables ?? [])].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))[0]?.id ?? null;

  return (
    <Stack spacing={2.5}>
      <SectionCard
        icon={<LeaderboardRounded />}
        title="Tablas de puntos"
        subtitle="Cuántos puntos de ranking da cada torneo al finalizar."
        action={
          <Button variant="contained" startIcon={<AddRounded />} onClick={() => setEditing({ mode: "new", gameId: null })}>
            Nueva tabla
          </Button>
        }
      >
        <Alert severity="info" variant="outlined" icon={<AutoAwesomeRounded />} sx={{ mb: 2.5 }}>
          Para cada torneo se usa la tabla <b>de su juego</b> con la fecha de vigencia más reciente que no sea posterior al torneo; si el juego no tiene, se usa la <b>general</b> con el mismo criterio. Cambiar una tabla no recalcula los puntos ya asignados: para eso está <b>Recalcular mes</b>.
        </Alert>
        {q.error && <ApiErrorAlert error={q.error} sx={{ mb: 2 }} />}
        {q.isLoading ? (
          <Skeleton variant="rounded" height={240} />
        ) : (
          <Stack spacing={2}>
            {groups.map((g) => {
              const color = g.game?.color ?? GENERAL_ACCENT;
              const current = g.tables.find((t) => t.effectiveFrom <= today);
              return (
                <Box key={g.key}>
                  <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
                    {g.game ? <GameDot color={color} /> : <PublicRounded sx={{ color, fontSize: 18 }} />}
                    <Typography variant="subtitle1" sx={{ fontFamily: DISPLAY, fontWeight: 700, color }}>
                      {g.game?.name ?? "General"}
                    </Typography>
                    <Box sx={{ flex: 1 }} />
                    <Button size="small" color="inherit" startIcon={<AddRounded />} onClick={() => setEditing({ mode: "new", gameId: g.game?.id ?? null })}>
                      Versión
                    </Button>
                  </Stack>
                  {g.tables.length === 0 ? (
                    <Typography variant="body2" color="text.secondary" sx={{ pl: 3.25, pb: 0.5 }}>
                      Sin tabla propia: usa la tabla general.
                    </Typography>
                  ) : (
                    <Stack spacing={1}>
                      {g.tables.map((t) => (
                        <TableRowCard
                          key={t.id}
                          table={t}
                          color={color}
                          status={t === current ? "current" : t.effectiveFrom > today ? "future" : "past"}
                          canDelete={!t.inUse && t.id !== oldestGeneralId}
                          onEdit={() => setEditing({ mode: "edit", table: t, gameId: t.gameId })}
                          onVersion={() => setEditing({ mode: "version", table: t, gameId: t.gameId })}
                          onDelete={() => setDeleting(t)}
                        />
                      ))}
                    </Stack>
                  )}
                </Box>
              );
            })}
          </Stack>
        )}
      </SectionCard>

      <SectionCard
        icon={<RestartAltRounded />}
        title="Recalcular un mes"
        subtitle="Vuelve a calcular los puntos de todos los torneos finalizados de un mes con la tabla vigente en su fecha. Los ajustes manuales se conservan."
        action={
          <Button variant="outlined" color="warning" startIcon={<RestartAltRounded />} onClick={() => setRecalc(true)}>
            Recalcular mes
          </Button>
        }
      >
        <Typography variant="body2" color="text.secondary">
          Úsalo después de corregir una tabla de puntos que ya estaba en uso o si reabriste y cerraste torneos fuera de orden.
        </Typography>
      </SectionCard>

      {editing && <PointsTableDialog editing={editing} games={games.data ?? []} onClose={() => setEditing(null)} />}
      {deleting && <DeleteTableDialog table={deleting} onClose={() => setDeleting(null)} />}
      {recalc && <RecalculateDialog open onClose={() => setRecalc(false)} />}
    </Stack>
  );
}

function TableRowCard({ table: t, color, status, canDelete, onEdit, onVersion, onDelete }: {
  table: PointsTable;
  color: string;
  status: "current" | "future" | "past";
  canDelete: boolean;
  onEdit: () => void;
  onVersion: () => void;
  onDelete: () => void;
}) {
  return (
    <Stack
      direction="row"
      spacing={1.5}
      alignItems="center"
      sx={{
        p: 1.25,
        pl: 2,
        borderRadius: "12px",
        border: `1px solid ${alpha(color, status === "current" ? 0.45 : 0.15)}`,
        background: status === "current" ? `linear-gradient(90deg, ${alpha(color, 0.12)}, transparent 70%)` : alpha("#fff", 0.02),
        opacity: status === "past" ? 0.75 : 1,
      }}
    >
      <Box sx={{ width: 150, flexShrink: 0 }}>
        <Typography variant="caption" color="text.secondary">
          Vigente desde
        </Typography>
        <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, lineHeight: 1.2 }}>{formatDay(t.effectiveFrom)}</Typography>
      </Box>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2" noWrap title={rulesSummary(t.rules)}>
          {rulesSummary(t.rules)}
        </Typography>
        <Typography variant="caption" color="text.secondary" noWrap component="div">
          {t.rules.minPlayersForPlacements > 0 ? `Posición con ${t.rules.minPlayersForPlacements}+ jugadores` : "Posición siempre"}
          {t.createdBy ? ` · ${t.createdBy}, ${formatDateTime(t.createdAt)}` : ""}
        </Typography>
      </Box>
      <Stack direction="row" spacing={0.75} sx={{ flexShrink: 0 }}>
        {status === "current" && <Chip size="small" label="Vigente" sx={{ color, background: alpha(color, 0.14), border: `1px solid ${alpha(color, 0.4)}`, fontWeight: 700 }} />}
        {status === "future" && <Chip size="small" label="Programada" variant="outlined" color="secondary" />}
        {t.inUse && (
          <Tooltip title="Ya se calcularon puntos con esta tabla: no se puede editar ni borrar">
            <Chip size="small" icon={<LockRounded sx={{ fontSize: 14 }} />} label="En uso" variant="outlined" sx={{ borderColor: alpha("#F5B94A", 0.5), color: "#F5B94A", "& .MuiChip-icon": { color: "#F5B94A" } }} />
          </Tooltip>
        )}
      </Stack>
      <Stack direction="row" spacing={0.25} sx={{ flexShrink: 0 }}>
        {t.inUse ? (
          <Button size="small" color="secondary" startIcon={<ContentCopyRounded />} onClick={onVersion}>
            Crear nueva versión
          </Button>
        ) : (
          <Tooltip title="Editar">
            <IconButton size="small" onClick={onEdit}>
              <EditRounded fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
        <Tooltip title={canDelete ? "Borrar" : t.inUse ? "En uso: no se puede borrar" : "La tabla general base no se puede borrar"}>
          <span>
            <IconButton size="small" onClick={onDelete} disabled={!canDelete}>
              <DeleteOutlineRounded fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
      </Stack>
    </Stack>
  );
}

function DeleteTableDialog({ table, onClose }: { table: PointsTable; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const m = useMutation({
    mutationFn: () => rankingApi.deletePointsTable(table.id),
    onSuccess: () => {
      invalidateRanking(qc, { tables: true });
      toast({ message: "Tabla borrada" });
      onClose();
    },
  });
  return (
    <ConfirmDialog open danger title="¿Borrar esta tabla?" confirmLabel="Borrar" loading={m.isPending} onClose={onClose} onConfirm={() => m.mutate()}>
      Tabla {table.gameName ?? "general"} vigente desde {formatDay(table.effectiveFrom)}.
      {m.error ? <ApiErrorAlert error={m.error} sx={{ mt: 2 }} /> : null}
    </ConfirmDialog>
  );
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

type RulesForm = {
  participation: string;
  perWin: string;
  perDraw: string;
  min: string;
  placements: { from: string; to: string; points: string }[];
};

const toForm = (r: PointsRules): RulesForm => ({
  participation: String(r.participation),
  perWin: String(r.perWin),
  perDraw: String(r.perDraw),
  min: String(r.minPlayersForPlacements),
  placements: [...r.placements].sort((a, b) => a.from - b.from).map((p) => ({ from: String(p.from), to: String(p.to), points: String(p.points) })),
});
const num = (s: string) => (s.trim() === "" ? NaN : Number(s));
const fromForm = (f: RulesForm): PointsRules => ({
  participation: num(f.participation),
  perWin: num(f.perWin),
  perDraw: num(f.perDraw),
  minPlayersForPlacements: num(f.min),
  placements: f.placements.map((p) => ({ from: num(p.from), to: num(p.to), points: num(p.points) })),
});

function PointsTableDialog({ editing, games, onClose }: { editing: Editing; games: Game[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const active = useActiveGames().active;
  const src = editing.table;
  const [gameId, setGameId] = useState<number | null>(editing.gameId);
  const [effectiveFrom, setEffectiveFrom] = useState(editing.mode === "edit" && src ? src.effectiveFrom : localDate());
  const [form, setForm] = useState<RulesForm>(() => toForm(src?.rules ?? DEFAULT_RULES));
  const [tried, setTried] = useState(false);
  const rules = fromForm(form);
  const errors = validateRules(rules);
  const dateError = !/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) ? "Fecha no válida" : null;
  const valid = Object.keys(errors).length === 0 && !dateError;
  const game = games.find((g) => g.id === gameId) ?? null;

  const m = useMutation({
    mutationFn: () =>
      editing.mode === "edit" && src ? rankingApi.updatePointsTable(src.id, { effectiveFrom, rules }) : rankingApi.createPointsTable({ gameId, effectiveFrom, rules }),
    onSuccess: () => {
      invalidateRanking(qc, { tables: true });
      toast({ message: editing.mode === "edit" ? "Tabla actualizada" : "Tabla guardada" });
      onClose();
    },
  });

  const setF = (k: keyof Omit<RulesForm, "placements">) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value.replace(k === "min" ? /[^\d]/g : /[^\d.]/g, "") }));
  const setRow = (i: number, k: "from" | "to" | "points", v: string) =>
    setForm((f) => ({ ...f, placements: f.placements.map((p, j) => (j === i ? { ...p, [k]: v.replace(k === "points" ? /[^\d.]/g : /[^\d]/g, "") } : p)) }));
  const addRow = () =>
    setForm((f) => {
      const last = Math.max(0, ...f.placements.map((p) => Number(p.to) || 0));
      const span = last >= 4 ? last : 1;
      return { ...f, placements: [...f.placements, { from: String(last + 1), to: String(Math.min(256, last + span)), points: "1" }] };
    });

  const title = editing.mode === "edit" ? "Editar tabla de puntos" : editing.mode === "version" ? "Nueva versión de la tabla" : "Nueva tabla de puntos";
  const show = (k: keyof typeof errors) => (tried || k !== "placements" ? (errors[k] as string | undefined) : undefined);

  return (
    <Dialog open onClose={m.isPending ? undefined : onClose} maxWidth="md" fullWidth>
      <DialogTitle sx={{ pb: 1 }}>{title}</DialogTitle>
      <DialogContent>
        {editing.mode === "version" && src && (
          <Alert severity="info" sx={{ mb: 2, py: 0 }}>
            Se copian las reglas de la versión del {formatDay(src.effectiveFrom)}, que ya está en uso. La nueva aplica a los torneos desde la fecha que elijas.
          </Alert>
        )}
        <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1.2fr) minmax(0, 1fr)", gap: 3 }}>
          <Stack spacing={2} sx={{ pt: 1 }}>
            <Stack direction="row" spacing={1.5}>
              <TextField select label="Juego" value={gameId ?? "general"} disabled={editing.mode !== "new"} onChange={(e) => setGameId(e.target.value === "general" ? null : Number(e.target.value))} sx={{ flex: 1 }}>
                <MenuItem value="general">General (todos los juegos)</MenuItem>
                {(editing.mode === "new" ? active : games).map((g) => (
                  <MenuItem key={g.id} value={g.id}>
                    <Stack direction="row" spacing={1} alignItems="center">
                      <GameDot color={g.color} size={8} />
                      <span>{g.name}</span>
                    </Stack>
                  </MenuItem>
                ))}
              </TextField>
              <TextField label="Vigente desde" type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} error={!!dateError} helperText={dateError ?? " "} slotProps={{ inputLabel: { shrink: true } }} sx={{ width: 180 }} />
            </Stack>
            <Stack direction="row" spacing={1.5}>
              <PtsField label="Por participar" value={form.participation} onChange={setF("participation")} error={errors.participation} />
              <PtsField label="Por victoria" value={form.perWin} onChange={setF("perWin")} error={errors.perWin} />
              <PtsField label="Por empate" value={form.perDraw} onChange={setF("perDraw")} error={errors.perDraw} />
            </Stack>
            <Box>
              <Stack direction="row" alignItems="center" sx={{ mb: 1 }}>
                <Typography variant="overline" color="text.secondary" sx={{ flex: 1, lineHeight: 1.5 }}>
                  Por posición final
                </Typography>
                <Button size="small" startIcon={<AddRounded />} onClick={addRow} disabled={form.placements.length >= 16}>
                  Agregar rango
                </Button>
              </Stack>
              <Stack spacing={1}>
                {form.placements.map((p, i) => (
                  <Box key={i}>
                    <Stack direction="row" spacing={1} alignItems="center">
                      <TextField size="small" label="Desde" value={p.from} onChange={(e) => setRow(i, "from", e.target.value)} error={!!errors.rows?.[i]} sx={{ width: 90 }} slotProps={{ htmlInput: { inputMode: "numeric" }, input: { endAdornment: <InputAdornment position="end">.º</InputAdornment> } }} />
                      <TextField size="small" label="Hasta" value={p.to} onChange={(e) => setRow(i, "to", e.target.value)} error={!!errors.rows?.[i]} sx={{ width: 90 }} slotProps={{ htmlInput: { inputMode: "numeric" }, input: { endAdornment: <InputAdornment position="end">.º</InputAdornment> } }} />
                      <TextField size="small" label="Puntos" value={p.points} onChange={(e) => setRow(i, "points", e.target.value)} error={!!errors.rows?.[i]} sx={{ flex: 1 }} slotProps={{ htmlInput: { inputMode: "decimal" }, input: { endAdornment: <InputAdornment position="end">pts</InputAdornment> } }} />
                      <IconButton size="small" onClick={() => setForm((f) => ({ ...f, placements: f.placements.filter((_, j) => j !== i) }))}>
                        <DeleteOutlineRounded fontSize="small" />
                      </IconButton>
                    </Stack>
                    {errors.rows?.[i] && (
                      <Typography variant="caption" color="error">
                        {errors.rows[i]}
                      </Typography>
                    )}
                  </Box>
                ))}
                {form.placements.length === 0 && (
                  <Typography variant="body2" color="text.secondary">
                    Sin puntos por posición.
                  </Typography>
                )}
              </Stack>
            </Box>
            <TextField
              label="Mínimo de jugadores para dar puntos por posición"
              value={form.min}
              onChange={setF("min")}
              error={!!errors.minPlayersForPlacements}
              helperText={errors.minPlayersForPlacements ?? "0 = siempre"}
              slotProps={{ htmlInput: { inputMode: "numeric" } }}
            />
            {show("placements") && <Alert severity="warning" sx={{ py: 0 }}>{show("placements")}</Alert>}
          </Stack>
          <Preview rules={rules} valid={Object.keys(errors).length === 0} color={game?.color ?? GENERAL_ACCENT} />
        </Box>
        {m.error && <ApiErrorAlert error={m.error} sx={{ mt: 2 }} />}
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
          {editing.mode === "edit" ? "Guardar cambios" : "Guardar tabla"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function PtsField({ label, value, onChange, error }: { label: string; value: string; onChange: (e: React.ChangeEvent<HTMLInputElement>) => void; error?: string }) {
  return (
    <TextField
      label={label}
      value={value}
      onChange={onChange}
      error={!!error}
      helperText={error ?? " "}
      sx={{ flex: 1 }}
      slotProps={{ htmlInput: { inputMode: "decimal" }, input: { endAdornment: <InputAdornment position="end">pts</InputAdornment> } }}
    />
  );
}

/** Ejemplos en un torneo de 16 jugadores (suizo de 4 rondas), calculados con la misma fórmula del servidor. */
const EXAMPLES = [
  { label: "1.er lugar", record: "4-0", wins: 4, draws: 0, position: 1 },
  { label: "2.º lugar", record: "3-1", wins: 3, draws: 0, position: 2 },
  { label: "5.º lugar", record: "2-1-1", wins: 2, draws: 1, position: 5 },
  { label: "Jugador 2-1", record: "se retiró · 11.º", wins: 2, draws: 0, position: 11 },
];

function Preview({ rules, valid, color }: { rules: PointsRules; valid: boolean; color: string }) {
  const [players, setPlayers] = useState(16);
  const rows = valid ? EXAMPLES.map((e) => ({ ...e, b: computePoints(rules, { wins: e.wins, draws: e.draws, position: e.position, players }) })) : [];
  const noPlacement = valid && rules.minPlayersForPlacements > players;
  return (
    <Box sx={{ p: 2, borderRadius: "16px", background: `linear-gradient(160deg, ${alpha(color, 0.14)}, ${alpha("#000", 0.2)})`, border: `1px solid ${alpha(color, 0.3)}`, alignSelf: "start", mt: 1 }}>
      <Typography variant="overline" sx={{ color, lineHeight: 1.4 }}>
        Vista previa
      </Typography>
      <Typography variant="body2" color="text.secondary" component="div" sx={{ mb: 1.5 }}>
        Torneo de{" "}
        <TextField
          variant="standard"
          value={players}
          onChange={(e) => setPlayers(Math.max(1, Math.min(256, Number(e.target.value.replace(/\D/g, "")) || 1)))}
          sx={{ width: 36, "& input": { textAlign: "center", fontWeight: 700, py: 0 } }}
          slotProps={{ htmlInput: { inputMode: "numeric" } }}
        />{" "}
        jugadores, suizo de 4 rondas
      </Typography>
      {!valid ? (
        <Typography variant="body2" color="warning.main">
          Corrige los valores marcados para ver el ejemplo.
        </Typography>
      ) : (
        <Stack spacing={1}>
          {rows.map((r) => (
            <Box key={r.label} sx={{ p: 1.25, borderRadius: "12px", background: alpha("#0B0D12", 0.45), border: `1px solid ${alpha("#fff", 0.06)}` }}>
              <Stack direction="row" alignItems="baseline" spacing={1}>
                <Typography fontWeight={700} sx={{ flex: 1 }}>
                  {r.label}{" "}
                  <Typography component="span" variant="caption" color="text.secondary">
                    ({r.record})
                  </Typography>
                </Typography>
                <Typography sx={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 20, color }}>{formatPoints(r.b.total)}</Typography>
                <Typography variant="caption" color="text.secondary">
                  pts
                </Typography>
              </Stack>
              <Typography variant="caption" color="text.secondary">
                {[
                  r.b.participation ? `${formatPoints(r.b.participation)} por participar` : null,
                  r.b.wins ? `${formatPoints(r.b.wins)} por victorias` : null,
                  r.b.draws ? `${formatPoints(r.b.draws)} por empate` : null,
                  r.b.placement ? `${formatPoints(r.b.placement)} por ${placementLabel(r.position, r.position)}` : null,
                ]
                  .filter(Boolean)
                  .join(" + ") || "Sin puntos"}
              </Typography>
            </Box>
          ))}
          {noPlacement && (
            <Typography variant="caption" color="warning.main">
              Con {players} jugadores no hay puntos por posición (mínimo {rules.minPlayersForPlacements}).
            </Typography>
          )}
        </Stack>
      )}
    </Box>
  );
}
