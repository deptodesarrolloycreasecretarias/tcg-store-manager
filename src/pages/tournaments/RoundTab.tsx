import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  FormControlLabel,
  IconButton,
  InputAdornment,
  LinearProgress,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import TableRestaurantRounded from "@mui/icons-material/TableRestaurantRounded";
import PersonSearchRounded from "@mui/icons-material/PersonSearchRounded";
import PrintRounded from "@mui/icons-material/PrintRounded";
import BackspaceRounded from "@mui/icons-material/BackspaceRounded";
import SearchRounded from "@mui/icons-material/SearchRounded";
import KeyboardRounded from "@mui/icons-material/KeyboardRounded";
import ArrowForwardRounded from "@mui/icons-material/ArrowForwardRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { errorMessage } from "../../api/client";
import { applyDetail, tournamentsApi, tqk, type GameScore, type MatchResult, type MatchView, type Registration, type RoundView, type TournamentDetail } from "../../api/tournaments";
import { Kbd } from "../../components/GlobalSearch";
import { useToast } from "../../components/Toast";
import { normalizeSearch } from "../../utils/format";
import { openRound, pointsBefore, regMap, scoreOptions, swissPhase, tieWarningText } from "../../utils/tournaments";
import { DISPLAY, EmptyState } from "./common";
import { MatchReportsStrip, pendingReportsOf } from "./PendingReports";

type Report = { match: MatchView; result: MatchResult; games?: GameScore };

export function RoundTab({ d, onPrint, onNextRound, nextPending }: { d: TournamentDetail; onPrint: (round: RoundView, kind: "sheets" | "pairings") => void; onNextRound: () => void; nextPending: boolean }) {
  const t = d.tournament;
  const phase = swissPhase(d);
  const rounds = useMemo(() => [...(phase?.rounds ?? [])].sort((a, b) => a.number - b.number), [phase]);
  const open = openRound(phase);
  const [sel, setSel] = useState<number | null>(null);
  const round = rounds.find((r) => r.number === sel) ?? open;
  const [onlyPending, setOnlyPending] = useState(false);
  const [view, setView] = useState<"mesas" | "donde">("mesas");
  const [q, setQ] = useState("");
  const qc = useQueryClient();
  const toast = useToast();
  const regs = useMemo(() => regMap(d.registrations), [d.registrations]);
  const pts = useMemo(() => (round ? pointsBefore(rounds, round.number, t.config.scoring) : new Map<number, number>()), [rounds, round, t.config.scoring]);
  const rowRefs = useRef(new Map<number, HTMLDivElement>());
  const editable = phase?.status === "RUNNING" && t.status === "RUNNING";

  // Al cambiar la ronda abierta (nueva ronda), volver a ella.
  useEffect(() => setSel(null), [open?.id]);

  const report = useMutation({
    mutationFn: (r: Report) => tournamentsApi.reportMatch(t.id, r.match.id, { result: r.result, games: r.games }),
    // Optimista: el resultado se ve al instante.
    onMutate: async (r) => {
      await qc.cancelQueries({ queryKey: tqk.detail(t.id) });
      const prev = qc.getQueryData<TournamentDetail>(tqk.detail(t.id));
      if (prev)
        qc.setQueryData<TournamentDetail>(tqk.detail(t.id), {
          ...prev,
          phases: prev.phases.map((p) =>
            p.rounds
              ? {
                  ...p,
                  rounds: p.rounds.map((rd) => {
                    const matches = rd.matches.map((m) => (m.id === r.match.id ? { ...m, result: r.result, games: r.games ?? null } : m));
                    return { ...rd, matches, complete: matches.every((m) => m.result !== "PENDING") };
                  }),
                }
              : p,
          ),
        });
      return { prev };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(tqk.detail(t.id), ctx.prev);
      toast({ severity: "error", message: errorMessage(e) });
    },
    onSuccess: ({ data, warning }) => {
      applyDetail(qc, data, { history: true });
      if (warning) toast({ severity: "warning", title: "Resultado corregido", message: warning, duration: 9000 });
    },
  });

  if (!phase || !round) return <EmptyState title="Aún no hay rondas" message="Las rondas aparecen al iniciar el torneo." />;

  const playable = round.matches.filter((m) => m.p2 !== null);
  const done = playable.filter((m) => m.result !== "PENDING").length;
  const norm = normalizeSearch(q);
  const matchesQ = (m: MatchView) => !norm || [m.p1, m.p2].some((id) => id !== null && normalizeSearch(regs.get(id)?.displayName ?? "").includes(norm)) || String(m.table) === norm;
  const shown = round.matches.filter((m) => (!onlyPending || m.result === "PENDING") && matchesQ(m));
  const pendingIds = round.matches.filter((m) => m.result === "PENDING").map((m) => m.id);
  const isCurrent = round.id === rounds[rounds.length - 1]?.id;
  const totalRounds = t.config.rounds ?? rounds.length;

  const send = (r: Report) => {
    if (!editable) return;
    report.mutate(r);
    // Pasar el foco a la siguiente pendiente.
    const order = shown.map((m) => m.id);
    const next = order.slice(order.indexOf(r.match.id) + 1).find((id) => pendingIds.includes(id) && id !== r.match.id) ?? pendingIds.find((id) => id !== r.match.id);
    if (next) setTimeout(() => rowRefs.current.get(next)?.focus(), 30);
  };
  const onKey = (e: React.KeyboardEvent, m: MatchView) => {
    if (m.p2 === null) return;
    const idx = shown.findIndex((x) => x.id === m.id);
    const k = e.key.toLowerCase();
    if (k === "arrowdown" || k === "arrowup") {
      e.preventDefault();
      const n = shown[idx + (k === "arrowdown" ? 1 : -1)];
      if (n) rowRefs.current.get(n.id)?.focus();
      return;
    }
    if (t.config.bestOf > 1 && ["1", "2"].includes(k)) {
      const need = Math.ceil(t.config.bestOf / 2);
      send({ match: m, result: k === "1" ? "P1_WIN" : "P2_WIN", games: k === "1" ? { p1: need, p2: 0, draws: 0 } : { p1: 0, p2: need, draws: 0 } });
    } else if (k === "1") send({ match: m, result: "P1_WIN" });
    else if (k === "2") send({ match: m, result: "P2_WIN" });
    else if (k === "e" && t.config.allowDraws) send({ match: m, result: "DRAW", games: t.config.bestOf > 1 ? { p1: 1, p2: 1, draws: 0 } : undefined });
    else if (k === "d") send({ match: m, result: "DOUBLE_LOSS" });
    else if (k === "delete" || k === "backspace") send({ match: m, result: "PENDING" });
    else return;
    e.preventDefault();
  };

  return (
    <Stack spacing={1.5}>
      {/* Barra de ronda */}
      <Card sx={{ p: 1.25, display: "flex", alignItems: "center", gap: 1.5, flexWrap: "wrap" }}>
        <Stack direction="row" spacing={0.75}>
          {rounds.map((r) => (
            <Chip
              key={r.id}
              label={`R${r.number}`}
              onClick={() => setSel(r.number)}
              color={r.id === round.id ? "primary" : "default"}
              variant={r.id === round.id ? "filled" : "outlined"}
              sx={{ fontFamily: DISPLAY, fontWeight: 700, minWidth: 48, ...(r.complete && r.id !== round.id ? { borderColor: alpha("#3DD68C", 0.5), color: "#3DD68C" } : {}) }}
            />
          ))}
          {phase.type === "SWISS" &&
            Array.from({ length: Math.max(0, totalRounds - rounds.length) }, (_, i) => (
              <Chip key={`f${i}`} label={`R${rounds.length + i + 1}`} variant="outlined" disabled sx={{ fontFamily: DISPLAY, minWidth: 48 }} />
            ))}
        </Stack>
        <Box sx={{ flex: 1, minWidth: 160 }}>
          <Stack direction="row" justifyContent="space-between">
            <Typography variant="caption" fontWeight={700}>
              {done}/{playable.length} resultados
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {playable.length - done > 0 ? `faltan ${playable.length - done}` : "ronda completa"}
            </Typography>
          </Stack>
          <LinearProgress variant="determinate" value={playable.length ? (done / playable.length) * 100 : 100} color={done === playable.length ? "success" : "secondary"} sx={{ height: 8, borderRadius: 4, mt: 0.25 }} />
        </Box>
        <ToggleButtonGroup exclusive size="small" value={view} onChange={(_, v) => v && setView(v)}>
          <ToggleButton value="mesas" sx={{ px: 1.5 }}>
            <TableRestaurantRounded fontSize="small" sx={{ mr: 0.75 }} /> Mesas
          </ToggleButton>
          <ToggleButton value="donde" sx={{ px: 1.5 }}>
            <PersonSearchRounded fontSize="small" sx={{ mr: 0.75 }} /> ¿Dónde me toca?
          </ToggleButton>
        </ToggleButtonGroup>
        <Button variant="outlined" color="inherit" startIcon={<PrintRounded />} onClick={() => onPrint(round, view === "donde" ? "pairings" : "sheets")} sx={{ borderColor: alpha("#fff", 0.16) }}>
          Imprimir
        </Button>
      </Card>

      {round.warnings.length > 0 && (
        <Alert severity="warning" variant="outlined">
          {round.warnings.map((w, i) => (
            <div key={i}>{tieWarningText(w, (id) => regs.get(id)?.displayName ?? `#${id}`)}</div>
          ))}
        </Alert>
      )}
      {round.complete && isCurrent && d.actions.canNextRound && (
        <Alert
          severity="success"
          icon={<EmojiEventsRounded />}
          action={
            <Button variant="contained" color="success" sx={{ color: "#0B0D12" }} endIcon={<ArrowForwardRounded />} onClick={onNextRound} loading={nextPending}>
              Emparejar ronda {round.number + 1}
            </Button>
          }
        >
          ¡Ronda {round.number} completa! Ya puedes emparejar la siguiente.
        </Alert>
      )}

      {view === "donde" ? (
        <WhereAmI round={round} regs={regs} />
      ) : (
        <>
          <Stack direction="row" spacing={1.5} alignItems="center">
            <TextField
              size="small"
              placeholder="Buscar jugador o mesa"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              sx={{ maxWidth: 260 }}
              slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> } }}
            />
            <FormControlLabel control={<Switch checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} />} label="Solo pendientes" />
            <Box sx={{ flex: 1 }} />
            {editable && (
              <Tooltip title="Haz clic en una mesa y usa el teclado">
                <Stack direction="row" spacing={0.75} alignItems="center" sx={{ color: "text.secondary", fontSize: 12 }}>
                  <KeyboardRounded fontSize="small" />
                  <span>
                    <Kbd>↑↓</Kbd> mesa · <Kbd>1</Kbd> gana J1 · <Kbd>2</Kbd> gana J2 {t.config.allowDraws && (<>· <Kbd>E</Kbd> empate </>)}· <Kbd>D</Kbd> doble derrota · <Kbd>Supr</Kbd> borrar
                  </span>
                </Stack>
              </Tooltip>
            )}
          </Stack>
          <Stack spacing={0.75}>
            {shown.map((m) => (
              <Box key={m.id}>
              <MatchRow
                m={m}
                regs={regs}
                pts={pts}
                bestOf={t.config.bestOf}
                allowDraws={t.config.allowDraws}
                editable={editable}
                onReport={send}
                onKeyDown={(e) => onKey(e, m)}
                refCb={(el) => (el ? rowRefs.current.set(m.id, el) : rowRefs.current.delete(m.id))}
              />
              {editable && <MatchReportsStrip d={d} reports={pendingReportsOf(d).filter((r) => r.matchKind === "ROUND" && r.matchId === String(m.id))} />}
              </Box>
            ))}
            {shown.length === 0 && (
              <Typography color="text.secondary" sx={{ py: 4, textAlign: "center" }}>
                {onlyPending ? "¡No hay mesas pendientes!" : "Sin coincidencias"}
              </Typography>
            )}
          </Stack>
        </>
      )}
    </Stack>
  );
}

function MatchRow({ m, regs, pts, bestOf, allowDraws, editable, onReport, onKeyDown, refCb }: {
  m: MatchView;
  regs: Map<number, Registration>;
  pts: Map<number, number>;
  bestOf: number;
  allowDraws: boolean;
  editable: boolean;
  onReport: (r: Report) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
  refCb: (el: HTMLDivElement | null) => void;
}) {
  const pending = m.result === "PENDING";
  const bye = m.p2 === null;
  const p1 = regs.get(m.p1);
  const p2 = m.p2 !== null ? regs.get(m.p2) : undefined;
  const w1 = m.result === "P1_WIN" || m.result === "BYE";
  const w2 = m.result === "P2_WIN";
  const opts = scoreOptions(bestOf, allowDraws);
  const sel = (r: MatchResult, g?: { p1: number; p2: number }) => m.result === r && (!g || (m.games?.p1 === g.p1 && m.games?.p2 === g.p2));

  const name = (r: Registration | undefined, id: number | null, win: boolean, align: "left" | "right") => (
    <Box sx={{ flex: 1, minWidth: 0, textAlign: align }}>
      <Typography
        noWrap
        sx={{
          fontWeight: win ? 800 : 600,
          fontSize: 16,
          color: win ? "#3DD68C" : !pending && !bye && m.result !== "DRAW" ? "text.secondary" : "text.primary",
          textDecoration: r?.droppedAfterRound !== null && r?.droppedAfterRound !== undefined ? "line-through" : "none",
        }}
      >
        {align === "right" && win && "👑 "}
        {r?.displayName ?? (id === null ? "" : `#${id}`)}
        {align === "left" && win && " 👑"}
      </Typography>
      {id !== null && (
        <Typography variant="caption" color="text.secondary">
          {pts.get(id) ?? 0} pts
        </Typography>
      )}
    </Box>
  );

  return (
    <Box
      ref={refCb}
      tabIndex={bye ? -1 : 0}
      data-match-row={m.id}
      onKeyDown={onKeyDown}
      sx={(t) => ({
        display: "flex",
        alignItems: "center",
        gap: 1.5,
        px: 1.5,
        py: 1,
        borderRadius: "12px",
        outline: "none",
        border: `1px solid ${pending ? alpha(t.palette.warning.main, 0.4) : alpha("#fff", 0.06)}`,
        borderLeft: `5px solid ${pending ? t.palette.warning.main : bye ? alpha("#fff", 0.15) : t.palette.success.main}`,
        background: pending ? alpha(t.palette.warning.main, 0.06) : alpha(t.palette.surface.main, 0.6),
        transition: "background .15s, box-shadow .15s",
        "&:focus-visible, &:focus": { boxShadow: `0 0 0 2px ${t.palette.secondary.main}` },
      })}
    >
      <Box sx={{ width: 58, textAlign: "center", flexShrink: 0 }}>
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", lineHeight: 1 }}>
          {bye ? "" : "Mesa"}
        </Typography>
        <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 26, lineHeight: 1.05 }}>{bye ? "—" : m.table}</Typography>
      </Box>
      {name(p1, m.p1, w1, "right")}
      <Box sx={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 0.75 }}>
        {bye ? (
          <Chip label="BYE · victoria automática" sx={{ fontWeight: 700, px: 2 }} />
        ) : bestOf <= 1 ? (
          <>
            <ResBtn label="Gana J1" active={sel("P1_WIN")} color="#3DD68C" disabled={!editable} onClick={() => onReport({ match: m, result: "P1_WIN" })} wide />
            {allowDraws && <ResBtn label="Empate" active={sel("DRAW")} color="#2FA3E6" disabled={!editable} onClick={() => onReport({ match: m, result: "DRAW" })} />}
            <ResBtn label="Doble D." title="Doble derrota" active={sel("DOUBLE_LOSS")} color="#FF5C6A" disabled={!editable} onClick={() => onReport({ match: m, result: "DOUBLE_LOSS" })} />
            <ResBtn label="Gana J2" active={sel("P2_WIN")} color="#3DD68C" disabled={!editable} onClick={() => onReport({ match: m, result: "P2_WIN" })} wide />
          </>
        ) : (
          <>
            {opts.map((o) => (
              <ResBtn
                key={o.label}
                label={o.label}
                active={sel(o.result, o)}
                color={o.result === "DRAW" ? "#2FA3E6" : "#3DD68C"}
                disabled={!editable}
                onClick={() => onReport({ match: m, result: o.result, games: { p1: o.p1, p2: o.p2, draws: o.draws } })}
              />
            ))}
            <ResBtn label="DD" title="Doble derrota" active={sel("DOUBLE_LOSS")} color="#FF5C6A" disabled={!editable} onClick={() => onReport({ match: m, result: "DOUBLE_LOSS" })} />
          </>
        )}
      </Box>
      {name(p2, m.p2, w2, "left")}
      <Box sx={{ width: 34, flexShrink: 0 }}>
        {!pending && !bye && editable && (
          <Tooltip title="Borrar resultado">
            <IconButton size="small" onClick={() => onReport({ match: m, result: "PENDING" })}>
              <BackspaceRounded fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
      </Box>
    </Box>
  );
}

function ResBtn({ label, title, active, color, onClick, disabled, wide }: { label: string; title?: string; active: boolean; color: string; onClick: () => void; disabled?: boolean; wide?: boolean }) {
  const btn = (
    <Button
      onClick={onClick}
      disabled={disabled}
      tabIndex={-1}
      sx={{
        minWidth: wide ? 96 : 54,
        minHeight: 44,
        px: wide ? 2 : 1,
        fontWeight: 800,
        fontFamily: DISPLAY,
        fontSize: 15,
        borderRadius: "10px",
        color: active ? "#0B0D12" : color,
        background: active ? color : alpha(color, 0.1),
        border: `1px solid ${alpha(color, active ? 1 : 0.35)}`,
        boxShadow: active ? `0 6px 18px -8px ${color}` : "none",
        "&:hover": { background: active ? color : alpha(color, 0.2) },
        "&.Mui-disabled": { color: active ? "#0B0D12" : alpha(color, 0.4), background: active ? alpha(color, 0.75) : "transparent" },
      }}
    >
      {label}
    </Button>
  );
  return title ? <Tooltip title={title}>{btn}</Tooltip> : btn;
}

/** Lista alfabética: jugador → mesa y rival. */
export function pairingsList(round: RoundView, regs: Map<number, Registration>) {
  const out: { id: number; name: string; table: number | null; rival: string | null }[] = [];
  for (const m of round.matches) {
    const n1 = regs.get(m.p1)?.displayName ?? `#${m.p1}`;
    const n2 = m.p2 !== null ? (regs.get(m.p2)?.displayName ?? `#${m.p2}`) : null;
    out.push({ id: m.p1, name: n1, table: m.p2 === null ? null : m.table, rival: n2 });
    if (m.p2 !== null) out.push({ id: m.p2, name: n2!, table: m.table, rival: n1 });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }));
}

function WhereAmI({ round, regs }: { round: RoundView; regs: Map<number, Registration> }) {
  const list = pairingsList(round, regs);
  return (
    <Card sx={{ p: 2 }}>
      <Box sx={{ columnCount: 3, columnGap: 3 }}>
        {list.map((p) => (
          <Stack key={p.id} direction="row" spacing={1.25} alignItems="center" sx={{ breakInside: "avoid", py: 0.6, borderBottom: `1px solid ${alpha("#fff", 0.05)}` }}>
            <Box sx={{ width: 44, textAlign: "center", fontFamily: DISPLAY, fontWeight: 700, fontSize: 20, color: p.table ? "secondary.main" : "text.secondary" }}>{p.table ?? "BYE"}</Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography fontWeight={700} noWrap>
                {p.name}
              </Typography>
              <Typography variant="caption" color="text.secondary" noWrap component="div">
                {p.rival ? `vs ${p.rival}` : "Victoria automática"}
              </Typography>
            </Box>
          </Stack>
        ))}
      </Box>
    </Card>
  );
}
