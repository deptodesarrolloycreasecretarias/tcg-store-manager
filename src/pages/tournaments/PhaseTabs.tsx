// Pestañas de la mesa de control: Clasificación, Bracket, Top cut y Penalizaciones.
import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  ButtonBase,
  Card,
  CardContent,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Skeleton,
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
import ArrowUpwardRounded from "@mui/icons-material/ArrowUpwardRounded";
import ArrowDownwardRounded from "@mui/icons-material/ArrowDownwardRounded";
import DragIndicatorRounded from "@mui/icons-material/DragIndicatorRounded";
import ContentCutRounded from "@mui/icons-material/ContentCutRounded";
import GavelRounded from "@mui/icons-material/GavelRounded";
import AddRounded from "@mui/icons-material/AddRounded";
import SwapVertRounded from "@mui/icons-material/SwapVertRounded";
import AccountTreeRounded from "@mui/icons-material/AccountTreeRounded";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { tournamentsApi, tqk, type BracketMatch, type PenaltyType, type Registration, type TournamentDetail } from "../../api/tournaments";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { formatDateTime } from "../../utils/format";
import { PENALTY_META, elimPhase, regMap, suggestedTopCut, swissPhase, tieWarningText } from "../../utils/tournaments";
import { BracketView } from "./BracketView";
import { DISPLAY, EmptyState, PlayerCell } from "./common";
import { StandingsTable } from "./StandingsTable";
import { useDetailMutation } from "./useDetailMutation";

// ---------------------------------------------------------------------------
// Clasificación
// ---------------------------------------------------------------------------

export function useStandings(id: number, enabled: boolean, refetchInterval?: number) {
  return useQuery({ queryKey: tqk.standings(id), queryFn: () => tournamentsApi.standings(id), enabled, refetchInterval });
}

export function StandingsTab({ d }: { d: TournamentDetail }) {
  const t = d.tournament;
  const q = useStandings(t.id, true);
  const regs = regMap(d.registrations);
  if (q.isLoading) return <Skeleton variant="rounded" height={400} />;
  if (q.error) return <ApiErrorAlert error={q.error} />;
  const rows = q.data!.rows;
  const active = rows.filter((r) => !r.dropped).length;
  const cut = t.config.format === "SWISS_TOP" && !elimPhase(d) ? (t.config.topCut ?? (suggestedTopCut(active) || null)) : null;
  const tie = q.data!.tieAtCut;
  const tieIds = tie && Array.isArray(tie.players) ? (tie.players as number[]) : [];
  return (
    <Stack spacing={1.5}>
      {tie && cut && (
        <Alert severity="warning" icon={<ContentCutRounded />}>
          {tieWarningText(tie, (id) => regs.get(id)?.displayName ?? `#${id}`)}. Decide el orden en la pestaña Top cut antes de iniciarlo.
        </Alert>
      )}
      <Card>
        <CardContent sx={{ p: 1, "&:last-child": { pb: 1 } }}>
          <StandingsTable rows={rows} tiebreak={t.config.tiebreak} cut={cut} tieIds={tieIds} />
        </CardContent>
      </Card>
      <Typography variant="caption" color="text.secondary">
        Clasificación en vivo: las partidas pendientes no cuentan. "=" indica posición compartida. Desempates: {t.config.tiebreak.order.join(" · ")}.
      </Typography>
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// Bracket
// ---------------------------------------------------------------------------

export function BracketTab({ d }: { d: TournamentDetail }) {
  const t = d.tournament;
  const phase = elimPhase(d);
  const regs = regMap(d.registrations);
  const [reporting, setReporting] = useState<BracketMatch | null>(null);
  if (!phase?.bracket) return <EmptyState icon={<AccountTreeRounded />} title="Aún no hay bracket" message={t.config.format === "SWISS_TOP" ? "El bracket aparece al iniciar el top cut." : "El bracket se genera al iniciar el torneo."} />;
  const editable = phase.status === "RUNNING" && t.status === "RUNNING";
  const playable = phase.bracket.matches.filter((m) => m.result === "PENDING" && m.p1 !== null && m.p2 !== null).length;
  return (
    <Stack spacing={1}>
      <Stack direction="row" spacing={1} alignItems="center">
        <Chip label={phase.bracket.format === "DOUBLE" ? "Doble eliminación" : phase.order === 2 ? `Top ${phase.bracket.seeds.length}` : "Eliminación directa"} color="secondary" variant="outlined" />
        {editable && <Chip label={`${playable} por jugar`} color={playable ? "warning" : "success"} />}
        <Typography variant="caption" color="text.secondary">
          {editable ? "Haz clic en una partida resaltada para reportar el resultado. Para corregir, haz clic en una ya jugada." : ""}
        </Typography>
      </Stack>
      <Card sx={{ p: 0 }}>
        <BracketView bracket={phase.bracket} names={(id) => regs.get(id)?.displayName ?? `#${id}`} onReport={editable ? setReporting : undefined} />
      </Card>
      {reporting && <BracketReportDialog d={d} m={reporting} bestOf={phase.order === 2 ? t.config.topBestOf : t.config.bestOf} onClose={() => setReporting(null)} />}
    </Stack>
  );
}

function BracketReportDialog({ d, m, bestOf, onClose }: { d: TournamentDetail; m: BracketMatch; bestOf: number; onClose: () => void }) {
  const regs = regMap(d.registrations);
  const mut = useDetailMutation((v: { result: "P1_WIN" | "P2_WIN"; games?: { p1: number; p2: number; draws: number } }) => tournamentsApi.reportBracket(d.tournament.id, m.id, v), {
    onSuccess: onClose,
    silentError: true,
  });
  const need = Math.ceil(bestOf / 2);
  const n1 = regs.get(m.p1!)?.displayName ?? "J1";
  const n2 = regs.get(m.p2!)?.displayName ?? "J2";
  const side = (who: 1 | 2) => {
    const name = who === 1 ? n1 : n2;
    const result = who === 1 ? "P1_WIN" : "P2_WIN";
    const scores = bestOf > 1 ? Array.from({ length: need }, (_, l) => (who === 1 ? { p1: need, p2: l, draws: 0 } : { p1: l, p2: need, draws: 0 })) : [];
    const current = m.result === result;
    return (
      <Box sx={{ flex: 1, p: 2, borderRadius: "14px", border: `2px solid ${current ? "#3DD68C" : alpha("#fff", 0.08)}`, background: alpha("#3DD68C", current ? 0.1 : 0.02), textAlign: "center" }}>
        <Typography variant="h6" noWrap sx={{ mb: 1.5 }}>
          {name}
        </Typography>
        {bestOf <= 1 ? (
          <Button fullWidth size="large" variant="contained" color="success" sx={{ color: "#0B0D12", fontWeight: 800 }} onClick={() => mut.mutate({ result })} loading={mut.isPending}>
            Gana {name}
          </Button>
        ) : (
          <Stack direction="row" spacing={1} justifyContent="center">
            {scores.map((g) => (
              <Button key={`${g.p1}-${g.p2}`} size="large" variant="contained" color="success" sx={{ color: "#0B0D12", fontWeight: 800, fontFamily: DISPLAY, fontSize: 18 }} onClick={() => mut.mutate({ result, games: g })} disabled={mut.isPending}>
                {g.p1}-{g.p2}
              </Button>
            ))}
          </Stack>
        )}
      </Box>
    );
  };
  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>
        P{m.id} · {m.label}
        {m.result !== "PENDING" && <Chip size="small" label="Corrección" color="warning" sx={{ ml: 1.5 }} />}
      </DialogTitle>
      <DialogContent>
        <Stack direction="row" spacing={2} alignItems="center">
          {side(1)}
          <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, color: "text.secondary" }}>VS</Typography>
          {side(2)}
        </Stack>
        {bestOf > 1 && (
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1.5, textAlign: "center" }}>
            Al mejor de {bestOf}: elige el marcador del ganador (J1-J2).
          </Typography>
        )}
        {mut.error && <ApiErrorAlert error={mut.error} sx={{ mt: 2 }} />}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button color="inherit" onClick={onClose}>
          Cancelar
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Orden de siembra (top cut y siembra manual al iniciar)
// ---------------------------------------------------------------------------

export function SeedOrderList({ ids, names, onChange, highlight = [], sub }: { ids: number[]; names: (id: number) => string; onChange: (ids: number[]) => void; highlight?: number[]; sub?: (id: number) => string | null }) {
  const [drag, setDrag] = useState<number | null>(null);
  const move = (from: number, to: number) => {
    if (to < 0 || to >= ids.length || from === to) return;
    const n = [...ids];
    const [x] = n.splice(from, 1);
    n.splice(to, 0, x);
    onChange(n);
  };
  return (
    <Stack spacing={0.75}>
      {ids.map((id, i) => {
        const hl = highlight.includes(id);
        return (
          <Stack
            key={id}
            direction="row"
            spacing={1.25}
            alignItems="center"
            draggable
            onDragStart={() => setDrag(i)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => {
              if (drag !== null) move(drag, i);
              setDrag(null);
            }}
            sx={{
              px: 1.25,
              py: 0.75,
              borderRadius: "10px",
              cursor: "grab",
              border: `1px solid ${hl ? alpha("#F5B94A", 0.6) : alpha("#fff", 0.08)}`,
              background: hl ? alpha("#F5B94A", 0.1) : alpha("#000", 0.18),
              opacity: drag === i ? 0.5 : 1,
            }}
          >
            <DragIndicatorRounded sx={{ color: "text.disabled" }} fontSize="small" />
            <Box sx={{ width: 34, height: 30, display: "grid", placeItems: "center", borderRadius: "8px", background: alpha("#2FA3E6", 0.15), color: "secondary.main", fontFamily: DISPLAY, fontWeight: 700 }}>{i + 1}</Box>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography fontWeight={700} noWrap>
                {names(id)}
              </Typography>
              {sub?.(id) && (
                <Typography variant="caption" color="text.secondary">
                  {sub(id)}
                </Typography>
              )}
            </Box>
            {hl && <Chip size="small" label="Empatado" color="warning" variant="outlined" sx={{ height: 22 }} />}
            <IconButton size="small" disabled={i === 0} onClick={() => move(i, i - 1)}>
              <ArrowUpwardRounded fontSize="small" />
            </IconButton>
            <IconButton size="small" disabled={i === ids.length - 1} onClick={() => move(i, i + 1)}>
              <ArrowDownwardRounded fontSize="small" />
            </IconButton>
          </Stack>
        );
      })}
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// Top cut
// ---------------------------------------------------------------------------

export function TopCutTab({ d }: { d: TournamentDetail }) {
  const t = d.tournament;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const started = d.phases.some((p) => p.order === 2);
  const q = useQuery({ queryKey: tqk.topCut(t.id), queryFn: () => tournamentsApi.topCutPreview(t.id), enabled: !started });
  const standings = useQuery({ queryKey: tqk.standings(t.id), queryFn: () => tournamentsApi.standings(t.id), enabled: !started });
  const regs = regMap(d.registrations);
  const [order, setOrder] = useState<number[] | null>(null);
  useEffect(() => {
    if (q.data) setOrder(q.data.seeds.map((s) => s.registrationId));
  }, [q.data]);
  const mut = useDetailMutation((seedOrder: number[] | undefined) => tournamentsApi.startTopCut(t.id, seedOrder), {
    success: (dd) => `¡Top ${dd.tournament.config.topCut ?? ""} iniciado!`,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: tqk.topCut(t.id) });
      navigate(`/torneos/${t.id}/bracket`);
    },
  });
  const rankOf = useMemo(() => new Map((standings.data?.rows ?? []).map((r) => [r.playerId, r])), [standings.data]);

  if (started)
    return (
      <EmptyState
        icon={<ContentCutRounded />}
        title="El top cut ya inició"
        message="Sigue las partidas en la pestaña Bracket."
        action={
          <Button variant="contained" onClick={() => navigate(`/torneos/${t.id}/bracket`)}>
            Ir al bracket
          </Button>
        }
      />
    );
  if (q.isLoading || !order) return q.error ? <ApiErrorAlert error={q.error} /> : <Skeleton variant="rounded" height={360} />;
  const pv = q.data!;
  const tieIds = pv.warning && Array.isArray(pv.warning.players) ? (pv.warning.players as number[]) : [];
  const alternates = tieIds.filter((id) => !order.includes(id));
  const changed = JSON.stringify(order) !== JSON.stringify(pv.seeds.map((s) => s.registrationId));
  const names = (id: number) => regs.get(id)?.displayName ?? `#${id}`;
  const sub = (id: number) => {
    const r = rankOf.get(id);
    return r ? `${r.rank}.º del suizo · ${r.points} pts · ${r.wins + r.byes}-${r.losses}-${r.draws}` : null;
  };
  const swapIn = (alt: number) => {
    // Sustituye al último empatado dentro del corte.
    const idx = [...order].reverse().findIndex((id) => tieIds.includes(id));
    if (idx < 0) return;
    const real = order.length - 1 - idx;
    const n = [...order];
    n[real] = alt;
    setOrder(n);
  };

  return (
    <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1.2fr) minmax(0, 1fr)", gap: 2, alignItems: "start" }}>
      <Card>
        <CardContent sx={{ p: 2.25 }}>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1.5 }}>
            <ContentCutRounded color="primary" />
            <Typography variant="h6" sx={{ flex: 1 }}>
              Siembras del Top {pv.cut}
            </Typography>
            {changed && (
              <Button size="small" color="inherit" onClick={() => setOrder(pv.seeds.map((s) => s.registrationId))}>
                Restablecer
              </Button>
            )}
          </Stack>
          {!d.actions.canStartTopCut && (
            <Alert severity="info" sx={{ mb: 1.5 }}>
              Vista previa con la clasificación actual. {d.actions.reason ?? ""}
            </Alert>
          )}
          {pv.warning && (
            <Alert severity="warning" sx={{ mb: 1.5 }}>
              {tieWarningText(pv.warning, names)}. Ordena a mano a los empatados (arrastra o usa las flechas) y, si corresponde, sube a quien quedó fuera.
            </Alert>
          )}
          <SeedOrderList ids={order} names={names} onChange={setOrder} highlight={tieIds} sub={sub} />
          {alternates.length > 0 && (
            <Box sx={{ mt: 2 }}>
              <Typography variant="overline" color="warning.main">
                Empatados fuera del corte
              </Typography>
              <Stack spacing={0.75} sx={{ mt: 0.5 }}>
                {alternates.map((id) => (
                  <Stack key={id} direction="row" spacing={1.25} alignItems="center" sx={{ px: 1.25, py: 0.75, borderRadius: "10px", border: `1px dashed ${alpha("#F5B94A", 0.6)}` }}>
                    <Typography fontWeight={700} sx={{ flex: 1 }}>
                      {names(id)}
                      <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>
                        {sub(id)}
                      </Typography>
                    </Typography>
                    <Button size="small" color="warning" startIcon={<SwapVertRounded />} onClick={() => swapIn(id)}>
                      Meter al corte
                    </Button>
                  </Stack>
                ))}
              </Stack>
            </Box>
          )}
          <Button
            fullWidth
            size="large"
            variant="contained"
            sx={{ mt: 2 }}
            disabled={!d.actions.canStartTopCut}
            loading={mut.isPending}
            onClick={() => mut.mutate(changed || pv.warning ? order : undefined)}
            startIcon={<AccountTreeRounded />}
          >
            Iniciar Top {pv.cut}
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardContent sx={{ p: 2.25 }}>
          <Typography variant="h6" sx={{ mb: 1 }}>
            {({ 2: "Final", 4: "Semifinales", 8: "Cuartos de final", 16: "Octavos de final" } as Record<number, string>)[pv.cut] ?? "Primera ronda"}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Siembra estándar: 1 contra el último, de modo que 1 y 2 solo se vean en la final.
          </Typography>
          <Stack spacing={1}>
            {standardPairs(order.length).map(([a, b]) => (
              <Stack key={`${a}-${b}`} direction="row" alignItems="center" spacing={1} sx={{ p: 1, borderRadius: "10px", background: alpha("#000", 0.2) }}>
                <Chip size="small" label={a} sx={{ fontFamily: DISPLAY, fontWeight: 700 }} />
                <Typography noWrap sx={{ flex: 1, fontWeight: 600 }}>
                  {names(order[a - 1])}
                </Typography>
                <Typography color="text.secondary" sx={{ fontFamily: DISPLAY }}>
                  vs
                </Typography>
                <Typography noWrap sx={{ flex: 1, fontWeight: 600, textAlign: "right" }}>
                  {order[b - 1] !== undefined ? names(order[b - 1]) : "BYE"}
                </Typography>
                <Chip size="small" label={b} sx={{ fontFamily: DISPLAY, fontWeight: 700 }} />
              </Stack>
            ))}
          </Stack>
          {mut.error && <ApiErrorAlert error={mut.error} sx={{ mt: 2 }} />}
        </CardContent>
      </Card>
    </Box>
  );
}

function standardPairs(n: number): [number, number][] {
  let size = 1;
  while (size < n) size *= 2;
  let order = [1];
  for (let m = 1; m < size; ) {
    m *= 2;
    order = order.flatMap((s) => [s, m + 1 - s]);
  }
  const out: [number, number][] = [];
  for (let i = 0; i < order.length; i += 2) out.push([order[i], order[i + 1]]);
  return out;
}

// ---------------------------------------------------------------------------
// Penalizaciones
// ---------------------------------------------------------------------------

export function PenaltiesTab({ d }: { d: TournamentDetail }) {
  const t = d.tournament;
  const q = useQuery({ queryKey: tqk.penalties(t.id), queryFn: () => tournamentsApi.penalties(t.id) });
  const [open, setOpen] = useState(false);
  const regs = regMap(d.registrations);
  return (
    <Card>
      <CardContent sx={{ p: 2.25 }}>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1.5 }}>
          <GavelRounded color="warning" />
          <Typography variant="h6" sx={{ flex: 1 }}>
            Penalizaciones
          </Typography>
          {t.status === "RUNNING" && (
            <Button variant="contained" color="warning" sx={{ color: "#0B0D12" }} startIcon={<AddRounded />} onClick={() => setOpen(true)}>
              Registrar penalización
            </Button>
          )}
        </Stack>
        {q.error && <ApiErrorAlert error={q.error} />}
        {q.data?.length === 0 && <EmptyState icon={<GavelRounded />} title="Sin penalizaciones" message="¡Juego limpio hasta ahora!" />}
        {q.data && q.data.length > 0 && (
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Jugador</TableCell>
                <TableCell>Tipo</TableCell>
                <TableCell>Ronda</TableCell>
                <TableCell>Nota</TableCell>
                <TableCell>Registró</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {q.data.map((p) => {
                const m = PENALTY_META[p.type];
                return (
                  <TableRow key={p.id}>
                    <TableCell>
                      <PlayerCell reg={regs.get(p.registrationId)} size={28} />
                    </TableCell>
                    <TableCell>
                      <Chip size="small" label={m.label} sx={{ color: m.color, background: alpha(m.color, 0.12), border: `1px solid ${alpha(m.color, 0.35)}` }} />
                    </TableCell>
                    <TableCell>{p.round ?? "—"}</TableCell>
                    <TableCell sx={{ maxWidth: 360 }}>{p.note}</TableCell>
                    <TableCell>
                      <Typography variant="body2">{p.userName ?? "—"}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {formatDateTime(p.createdAt)}
                      </Typography>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
      {open && <PenaltyDialog d={d} onClose={() => setOpen(false)} />}
    </Card>
  );
}

function PenaltyDialog({ d, onClose }: { d: TournamentDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const [reg, setReg] = useState<Registration | null>(null);
  const [type, setType] = useState<PenaltyType>("WARNING");
  const [note, setNote] = useState("");
  const mut = useDetailMutation(() => tournamentsApi.addPenalty(d.tournament.id, { registrationId: reg!.id, type, note: note.trim() }), {
    success: "Penalización registrada",
    silentError: true,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: tqk.penalties(d.tournament.id) });
      onClose();
    },
  });
  const valid = !!reg && note.trim().length >= 3 && note.trim().length <= 300;
  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ display: "flex", gap: 1.25, alignItems: "center" }}>
        <GavelRounded color="warning" /> Registrar penalización
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Autocomplete
            options={d.registrations}
            value={reg}
            onChange={(_, v) => setReg(v)}
            getOptionLabel={(r) => r.displayName}
            renderInput={(p) => <TextField {...p} label="Jugador" autoFocus />}
          />
          <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1 }}>
            {(Object.keys(PENALTY_META) as PenaltyType[]).map((k) => {
              const m = PENALTY_META[k];
              const sel = type === k;
              return (
                <ButtonBase
                  key={k}
                  onClick={() => setType(k)}
                  sx={{ p: 1.25, borderRadius: "12px", textAlign: "left", display: "block", border: `2px solid ${sel ? m.color : alpha("#fff", 0.08)}`, background: sel ? alpha(m.color, 0.14) : "transparent" }}
                >
                  <Typography fontWeight={700} sx={{ color: m.color }}>
                    {m.label}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {m.effect}
                  </Typography>
                </ButtonBase>
              );
            })}
          </Box>
          <TextField label="Nota" multiline minRows={2} value={note} onChange={(e) => setNote(e.target.value)} helperText={`${note.trim().length}/300 · mínimo 3 caracteres`} slotProps={{ htmlInput: { maxLength: 300 } }} />
          {mut.error && <ApiErrorAlert error={mut.error} />}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose}>
          Cancelar
        </Button>
        <Tooltip title={!valid ? "Elige jugador y escribe una nota" : ""}>
          <span>
            <Button variant="contained" color="warning" sx={{ color: "#0B0D12" }} disabled={!valid} loading={mut.isPending} onClick={() => mut.mutate()}>
              Registrar
            </Button>
          </span>
        </Tooltip>
      </DialogActions>
    </Dialog>
  );
}

export { swissPhase };
