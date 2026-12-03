// Fase 6: reportes de resultados hechos por los jugadores desde el portal (/jugador).
import { Fragment } from "react";
import { Alert, AlertTitle, Box, Button, Chip, Stack, Typography, alpha } from "@mui/material";
import CampaignRounded from "@mui/icons-material/CampaignRounded";
import CheckRounded from "@mui/icons-material/CheckRounded";
import CloseRounded from "@mui/icons-material/CloseRounded";
import WarningAmberRounded from "@mui/icons-material/WarningAmberRounded";
import { tournamentsApi, type PlayerReport, type TournamentDetail } from "../../api/tournaments";
import { formatTime } from "../../utils/dates";
import { regMap } from "../../utils/tournaments";
import { DISPLAY } from "./common";
import { useDetailMutation } from "./useDetailMutation";

export const pendingReportsOf = (d: TournamentDetail): PlayerReport[] => d.pendingReports ?? [];

/** Jugadores (J1, J2) de la partida a la que se refiere un reporte. */
function matchPlayers(d: TournamentDetail, r: PlayerReport): { p1: number | null; p2: number | null; label: string } {
  if (r.matchKind === "ROUND") {
    for (const p of d.phases)
      for (const rd of p.rounds ?? [])
        for (const m of rd.matches) if (String(m.id) === r.matchId) return { p1: m.p1, p2: m.p2, label: `Ronda ${rd.number} · Mesa ${m.table}` };
    return { p1: null, p2: null, label: r.table ? `Mesa ${r.table}` : "Partida" };
  }
  for (const p of d.phases)
    for (const m of p.bracket?.matches ?? []) if (String(m.id) === r.matchId) return { p1: m.p1, p2: m.p2, label: `Bracket · P${m.id} ${m.label}` };
  return { p1: null, p2: null, label: `Bracket · P${r.matchId}` };
}

/** "gana Agumon 2-1", "empate 1-1". */
export function reportOutcome(d: TournamentDetail, r: PlayerReport): string {
  const regs = regMap(d.registrations);
  const { p1, p2 } = matchPlayers(d, r);
  const name = (id: number | null, fb: string) => (id !== null ? (regs.get(id)?.displayName ?? fb) : fb);
  const score = r.games ? ` ${r.games.p1}-${r.games.p2}` : "";
  if (r.result === "DRAW") return `empate${score}`;
  return `gana ${r.result === "P1_WIN" ? name(p1, "J1") : name(p2, "J2")}${score}`;
}

function useReportActions(tid: number) {
  const accept = useDetailMutation((id: number) => tournamentsApi.acceptReport(tid, id), { success: "Resultado aplicado" });
  const reject = useDetailMutation((id: number) => tournamentsApi.rejectReport(tid, id), { success: "Reporte rechazado" });
  return { accept, reject, busy: accept.isPending || reject.isPending };
}

function ReportLine({ d, r, actions, compact }: { d: TournamentDetail; r: PlayerReport; actions: ReturnType<typeof useReportActions>; compact?: boolean }) {
  return (
    <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: "wrap", rowGap: 0.5 }}>
      {r.conflict && <WarningAmberRounded fontSize="small" color="error" />}
      {r.agreed && <Chip size="small" color="success" variant="outlined" label="Ambos coinciden" />}
      <Typography variant="body2" sx={{ flex: 1, minWidth: 180 }}>
        <b>{r.displayName}</b> reportó: <b style={{ fontFamily: DISPLAY }}>{reportOutcome(d, r)}</b>
        {!compact && (
          <Box component="span" sx={{ color: "text.secondary" }}>
            {" "}
            · {formatTime(r.createdAt)}
          </Box>
        )}
      </Typography>
      <Button size="small" variant="contained" color="success" sx={{ color: "#0B0D12", fontWeight: 700 }} startIcon={<CheckRounded />} disabled={actions.busy} onClick={() => actions.accept.mutate(r.id)}>
        Aceptar
      </Button>
      <Button size="small" variant="outlined" color="inherit" startIcon={<CloseRounded />} disabled={actions.busy} onClick={() => actions.reject.mutate(r.id)} sx={{ borderColor: alpha("#fff", 0.2) }}>
        Rechazar
      </Button>
    </Stack>
  );
}

/** Franja bajo una mesa de la ronda con los reportes de esa partida. */
export function MatchReportsStrip({ d, reports }: { d: TournamentDetail; reports: PlayerReport[] }) {
  const actions = useReportActions(d.tournament.id);
  if (!reports.length) return null;
  const conflict = reports.some((r) => r.conflict);
  return (
    <Box
      sx={(t) => ({
        ml: 4,
        mt: -0.25,
        px: 1.5,
        py: 0.75,
        borderRadius: "0 0 12px 12px",
        border: `1px solid ${alpha(conflict ? t.palette.error.main : t.palette.secondary.main, 0.45)}`,
        borderTop: "none",
        background: alpha(conflict ? t.palette.error.main : t.palette.secondary.main, 0.08),
      })}
    >
      {conflict && (
        <Typography variant="caption" color="error" fontWeight={700} sx={{ display: "block" }}>
          Los jugadores reportaron resultados distintos: decide tú
        </Typography>
      )}
      <Stack spacing={0.5}>
        {reports.map((r) => (
          <ReportLine key={r.id} d={d} r={r} actions={actions} compact />
        ))}
      </Stack>
    </Box>
  );
}

/** Aviso con todos los reportes pendientes del torneo, agrupados por partida. */
export function PendingReportsBanner({ d, kinds }: { d: TournamentDetail; kinds?: PlayerReport["matchKind"][] }) {
  const actions = useReportActions(d.tournament.id);
  const reports = pendingReportsOf(d).filter((r) => !kinds || kinds.includes(r.matchKind));
  if (!reports.length) return null;
  const groups = new Map<string, PlayerReport[]>();
  for (const r of reports) {
    const k = `${r.matchKind}:${r.matchId}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const conflicts = [...groups.values()].filter((g) => g.some((r) => r.conflict)).length;
  return (
    <Alert severity={conflicts ? "error" : "info"} icon={<CampaignRounded />} sx={{ mb: 1.5, "& .MuiAlert-message": { flex: 1 } }}>
      <AlertTitle sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        Reportes de los jugadores
        <Chip size="small" label={reports.length} color={conflicts ? "error" : "secondary"} />
        {conflicts > 0 && <Chip size="small" variant="outlined" color="error" label={`${conflicts} en conflicto`} />}
      </AlertTitle>
      <Stack spacing={1} divider={<Box sx={{ borderTop: `1px solid ${alpha("#fff", 0.08)}` }} />}>
        {[...groups.entries()].map(([k, list]) => (
          <Fragment key={k}>
            <Box>
              <Typography variant="caption" color={list.some((r) => r.conflict) ? "error" : "text.secondary"} fontWeight={700}>
                {matchPlayers(d, list[0]).label}
                {list.some((r) => r.conflict) ? " · resultados distintos" : ""}
              </Typography>
              <Stack spacing={0.5} sx={{ mt: 0.25 }}>
                {list.map((r) => (
                  <ReportLine key={r.id} d={d} r={r} actions={actions} />
                ))}
              </Stack>
            </Box>
          </Fragment>
        ))}
      </Stack>
    </Alert>
  );
}
