import { isTauriApp, session } from "../../api/client";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  Alert,
  Badge,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Skeleton,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
  alpha,
} from "@mui/material";
import MoreHorizRounded from "@mui/icons-material/MoreHorizRounded";
import EditRounded from "@mui/icons-material/EditRounded";
import UndoRounded from "@mui/icons-material/UndoRounded";
import TvRounded from "@mui/icons-material/TvRounded";
import PrintRounded from "@mui/icons-material/PrintRounded";
import BlockRounded from "@mui/icons-material/BlockRounded";
import LockOpenRounded from "@mui/icons-material/LockOpenRounded";
import FlagRounded from "@mui/icons-material/FlagRounded";
import PlayArrowRounded from "@mui/icons-material/PlayArrowRounded";
import SkipNextRounded from "@mui/icons-material/SkipNextRounded";
import ContentCutRounded from "@mui/icons-material/ContentCutRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import HowToRegRounded from "@mui/icons-material/HowToRegRounded";
import TableRestaurantRounded from "@mui/icons-material/TableRestaurantRounded";
import LeaderboardRounded from "@mui/icons-material/LeaderboardRounded";
import AccountTreeRounded from "@mui/icons-material/AccountTreeRounded";
import GavelRounded from "@mui/icons-material/GavelRounded";
import WorkspacePremiumRounded from "@mui/icons-material/WorkspacePremiumRounded";
import ArrowBackRounded from "@mui/icons-material/ArrowBackRounded";
import CheckBoxRounded from "@mui/icons-material/CheckBoxRounded";
import CheckBoxOutlineBlankRounded from "@mui/icons-material/CheckBoxOutlineBlankRounded";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { ApiError } from "../../api/client";
import { tournamentsApi, type TournamentDetail } from "../../api/tournaments";
import { useAuth } from "../../auth/AuthContext";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { formatCredits, formatMoney, sumCredits } from "../../utils/credits";
import { FORMAT_META, activePhase, elimPhase, formatSchedule, openRound, prizeTotal, regMap, suggestedRounds, swissPhase } from "../../utils/tournaments";
import { DISPLAY, FormatChip, GameDot, GlassBar, StatusChip, useTournament } from "./common";
import { PenaltiesTab, SeedOrderList, StandingsTab, BracketTab, TopCutTab } from "./PhaseTabs";
import { PendingReportsBanner, pendingReportsOf } from "./PendingReports";
import { PrintArea, type PrintJob } from "./PrintArea";
import { RegistrationsTab } from "./RegistrationsTab";
import { ResultsTab } from "./ResultsTab";
import { RoundTab } from "./RoundTab";
import { PhaseTimer, ServerTimer } from "./Timer";
import { TournamentFormPage } from "./TournamentFormPage";
import { useDetailMutation } from "./useDetailMutation";

type TabDef = { slug: string; label: string; icon: React.ReactElement };

function tabsFor(d: TournamentDetail): TabDef[] {
  const t = d.tournament;
  const sw = swissPhase(d);
  const tabs: TabDef[] = [{ slug: "inscripciones", label: "Inscripciones", icon: <HowToRegRounded /> }];
  if (sw) {
    tabs.push({ slug: "ronda", label: "Ronda", icon: <TableRestaurantRounded /> });
    tabs.push({ slug: "clasificacion", label: "Clasificación", icon: <LeaderboardRounded /> });
  }
  if (t.format === "SWISS_TOP" && sw) tabs.push({ slug: "topcut", label: "Top cut", icon: <ContentCutRounded /> });
  if (elimPhase(d)) tabs.push({ slug: "bracket", label: "Bracket", icon: <AccountTreeRounded /> });
  if (t.status !== "REGISTRATION") tabs.push({ slug: "penalizaciones", label: "Penalizaciones", icon: <GavelRounded /> });
  if (t.status === "FINISHED") tabs.push({ slug: "resultados", label: "Resultados", icon: <WorkspacePremiumRounded /> });
  return tabs;
}

function defaultTab(d: TournamentDetail): string {
  const t = d.tournament;
  if (t.status === "FINISHED") return "resultados";
  if (t.status !== "RUNNING") return "inscripciones";
  const ap = activePhase(d);
  if (ap?.bracket) return "bracket";
  if (d.actions.canStartTopCut) return "topcut";
  return "ronda";
}

export function ControlPage() {
  const { id, tab } = useParams();
  const tid = Number(id);
  if (tab === "editar") return <TournamentFormPage editId={tid} />;
  return <Control tid={tid} tab={tab} />;
}

export function openTvWindow(id: number, view = "cruces") {
  // En Tauri, window.open no abre ventanas: se usa un comando nativo.
  if (isTauriApp()) {
    void import("@tauri-apps/api/core").then(({ invoke }) =>
      invoke("open_tv_window", { tournamentId: id, view, token: session.getToken() ?? "" }),
    );
    return;
  }
  // Navegador (red local): pestaña nueva con la pantalla pública (no necesita sesión).
  const url = `${window.location.origin}${window.location.pathname}#/pantalla/torneo/${id}/${view}`;
  window.open(url, "_blank", "noopener");
}

function Control({ tid, tab }: { tid: number; tab: string | undefined }) {
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const q = useTournament(tid);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<null | "start" | "finish" | "force" | "cancel" | "reopen" | "undo">(null);
  const [print, setPrint] = useState<PrintJob | null>(null);
  const donePrint = useCallback(() => setPrint(null), []);

  const nextRound = useDetailMutation(() => tournamentsApi.nextRound(tid), { success: (d) => `Ronda ${openRound(swissPhase(d))?.number ?? ""} emparejada` });
  const selfReport = useDetailMutation((v: boolean) => tournamentsApi.update(tid, { config: { selfReport: v } }), {
    success: (_d, v) => (v ? "Los jugadores ya pueden reportar sus resultados" : "Reportes de jugadores desactivados"),
  });

  if (q.isLoading) return <Skeleton variant="rounded" height={480} />;
  if (q.error) return <ApiErrorAlert error={q.error} />;
  const d = q.data!;
  const t = d.tournament;
  const tabs = tabsFor(d);
  const current = tabs.find((x) => x.slug === tab);
  if (!current) return <Navigate to={`/torneos/${tid}/${defaultTab(d)}`} replace />;

  const sw = swissPhase(d);
  const ap = activePhase(d);
  const open = openRound(sw);
  const swissActive = t.status === "RUNNING" && ap && ap === sw;
  const topCutActive = t.status === "RUNNING" && ap?.bracket && ap.order === 2;
  const elimActive = t.status === "RUNNING" && ap?.bracket;
  const roundText =
    t.status === "FINISHED" || t.status === "CANCELLED"
      ? `${d.registrations.length} jugadores`
      : t.status === "REGISTRATION"
      ? `${d.registrations.length} inscritos${t.config.maxPlayers ? ` de ${t.config.maxPlayers}` : ""}`
      : elimActive
        ? topCutActive
          ? `Top ${ap.bracket!.seeds.length}`
          : FORMAT_META[t.format].label
        : open
          ? `Ronda ${open.number} de ${t.config.rounds ?? sw?.rounds?.length ?? "?"}`
          : null;

  // Botón de acción principal.
  let primary: { label: string; icon: ReactNode; onClick: () => void; disabled: boolean; loading?: boolean } | null = null;
  const a = d.actions;
  if (t.status === "REGISTRATION") primary = { label: "Iniciar torneo", icon: <PlayArrowRounded />, onClick: () => setDialog("start"), disabled: !a.canStart };
  else if (t.status === "RUNNING") {
    if (a.canStartTopCut) primary = { label: `Iniciar Top ${t.config.topCut ?? ""}`.trim(), icon: <ContentCutRounded />, onClick: () => navigate(`/torneos/${tid}/topcut`), disabled: false };
    else if (a.canFinish) primary = { label: "Finalizar torneo", icon: <FlagRounded />, onClick: () => setDialog("finish"), disabled: false };
    else if (swissActive && sw?.type === "SWISS" && (open?.number ?? 0) < (t.config.rounds ?? 0))
      primary = { label: "Siguiente ronda", icon: <SkipNextRounded />, onClick: () => nextRound.mutate(), disabled: !a.canNextRound, loading: nextRound.isPending };
    else if (t.format === "SWISS_TOP" && swissActive) primary = { label: `Iniciar Top ${t.config.topCut ?? ""}`.trim(), icon: <ContentCutRounded />, onClick: () => navigate(`/torneos/${tid}/topcut`), disabled: true };
    else primary = { label: "Finalizar torneo", icon: <FlagRounded />, onClick: () => setDialog("finish"), disabled: true };
  }

  const reports = pendingReportsOf(d);
  const reportsRound = reports.filter((r) => r.matchKind === "ROUND").length;
  const reportsBracket = reports.length - reportsRound;
  const reportConflict = reports.some((r) => r.conflict);
  const selfReportOn = !!t.config.selfReport;

  const close = () => setMenu(null);
  return (
    <Box>
      {/* Encabezado fijo */}
      <Box sx={{ position: "sticky", top: { xs: -24, xl: -32 }, zIndex: 5, pt: { xs: 3, xl: 4 }, mt: { xs: -3, xl: -4 }, pb: 1.25, background: "linear-gradient(180deg, #0B0D12 70%, rgba(11,13,18,0))" }}>
        <GlassBar sx={{ p: 1.5, pl: 2, position: "relative", overflow: "hidden" }}>
          <Box aria-hidden sx={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 4, background: t.gameColor, boxShadow: `0 0 18px ${t.gameColor}` }} />
          <Stack direction="row" spacing={1.5} alignItems="center">
            <IconButton size="small" onClick={() => navigate("/torneos")} sx={{ ml: -0.5 }}>
              <ArrowBackRounded fontSize="small" />
            </IconButton>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Stack direction="row" spacing={0.75} alignItems="center" sx={{ mb: 0.25 }}>
                <GameDot color={t.gameColor} size={8} />
                <Typography variant="caption" sx={{ color: t.gameColor, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase" }} noWrap>
                  {t.gameName}
                </Typography>
                <StatusChip status={t.status} />
                <FormatChip format={t.format} />
              </Stack>
              <Typography variant="h5" noWrap sx={{ lineHeight: 1.15 }} title={t.name}>
                {t.name}
              </Typography>
              <Typography variant="body2" color="text.secondary" noWrap>
                {roundText && (
                  <Box component="span" sx={{ color: "text.primary", fontWeight: 700, fontFamily: DISPLAY }}>
                    {roundText} ·{" "}
                  </Box>
                )}
                {formatSchedule(t.scheduledAt)}
                {t.config.entryFee > 0 ? ` · ${formatMoney(t.config.entryFee)}` : " · Gratis"}
              </Typography>
            </Box>
            {swissActive && open && <ServerTimer tournamentId={tid} round={open} />}
            {elimActive && ap && <PhaseTimer tournamentId={tid} phase={ap} label={topCutActive ? `Top ${ap.bracket!.seeds.length}` : "Eliminación"} />}
            {primary && (
              <Stack alignItems="flex-end" sx={{ maxWidth: 210 }}>
                <Button variant="contained" size="large" startIcon={primary.icon} onClick={primary.onClick} disabled={primary.disabled} loading={primary.loading} sx={{ whiteSpace: "nowrap" }}>
                  {primary.label}
                </Button>
                {primary.disabled && a.reason && (
                  <Typography variant="caption" color="warning.main" sx={{ mt: 0.25, textAlign: "right", lineHeight: 1.2 }}>
                    {a.reason}
                  </Typography>
                )}
              </Stack>
            )}
            {t.status === "FINISHED" && t.winner && (
              <Stack direction="row" spacing={1} alignItems="center" sx={{ px: 1.5, py: 1, borderRadius: "12px", background: alpha("#F5C542", 0.12), border: `1px solid ${alpha("#F5C542", 0.4)}` }}>
                <EmojiEventsRounded sx={{ color: "#F5C542" }} />
                <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700 }}>{t.winner.name}</Typography>
              </Stack>
            )}
            <IconButton onClick={(e) => setMenu(e.currentTarget)} sx={{ border: `1px solid ${alpha("#fff", 0.12)}` }}>
              <MoreHorizRounded />
            </IconButton>
          </Stack>
        </GlassBar>
        <GlassBar sx={{ mt: 1, px: 1 }}>
          <Tabs value={current.slug} onChange={(_, v) => navigate(`/torneos/${tid}/${v}`)} variant="scrollable" sx={{ minHeight: 44, "& .MuiTab-root": { minHeight: 44, py: 0 }, "& .MuiTabs-indicator": { height: 3, borderRadius: 3 } }}>
            {tabs.map((x) => {
              const n = x.slug === "ronda" ? reportsRound : x.slug === "bracket" ? reportsBracket : 0;
              return (
                <Tab
                  key={x.slug}
                  value={x.slug}
                  label={
                    n > 0 ? (
                      <Badge badgeContent={n} color={reportConflict ? "error" : "secondary"} sx={{ "& .MuiBadge-badge": { right: -12, top: 2 } }}>
                        {x.label}
                      </Badge>
                    ) : (
                      x.label
                    )
                  }
                  icon={x.icon}
                  iconPosition="start"
                  sx={n > 0 ? { pr: 3 } : undefined}
                />
              );
            })}
          </Tabs>
        </GlassBar>
      </Box>

      <Box key={current.slug} className="gg-fade-up" sx={{ mt: 1 }}>
        {t.status === "CANCELLED" && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            Torneo cancelado{t.cancelReason ? `: ${t.cancelReason}` : ""}. Las inscripciones cobradas se devolvieron.
          </Alert>
        )}
        {t.status === "RUNNING" && <PendingReportsBanner d={d} kinds={current.slug === "ronda" ? ["BRACKET"] : undefined} />}
        {current.slug === "inscripciones" && <RegistrationsTab d={d} />}
        {current.slug === "ronda" && <RoundTab d={d} onPrint={(round, kind) => setPrint({ round, kind })} onNextRound={() => nextRound.mutate()} nextPending={nextRound.isPending} />}
        {current.slug === "clasificacion" && <StandingsTab d={d} />}
        {current.slug === "topcut" && <TopCutTab d={d} />}
        {current.slug === "bracket" && <BracketTab d={d} />}
        {current.slug === "penalizaciones" && <PenaltiesTab d={d} />}
        {current.slug === "resultados" && <ResultsTab d={d} />}
      </Box>

      <Menu anchorEl={menu} open={!!menu} onClose={close} anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}>
        <MenuItem
          disabled={t.status === "FINISHED" || t.status === "CANCELLED"}
          onClick={() => {
            close();
            navigate(`/torneos/${tid}/editar`);
          }}
        >
          <ListItemIcon><EditRounded fontSize="small" /></ListItemIcon>
          <ListItemText primary="Editar torneo" secondary={t.status === "RUNNING" ? "Solo campos permitidos" : undefined} />
        </MenuItem>
        {sw?.type === "SWISS" && (
          <MenuItem
            disabled={!a.canUndoRound}
            onClick={() => {
              close();
              setDialog("undo");
            }}
          >
            <ListItemIcon><UndoRounded fontSize="small" /></ListItemIcon>
            Deshacer última ronda
          </MenuItem>
        )}
        {(t.status === "REGISTRATION" || t.status === "RUNNING") && (
          <MenuItem disabled={selfReport.isPending} onClick={() => selfReport.mutate(!selfReportOn)}>
            <ListItemIcon>{selfReportOn ? <CheckBoxRounded fontSize="small" color="secondary" /> : <CheckBoxOutlineBlankRounded fontSize="small" />}</ListItemIcon>
            <ListItemText primary="Los jugadores pueden reportar resultados" secondary="Desde el portal del jugador (/jugador)" />
          </MenuItem>
        )}
        <Divider />
        {["cruces", "reloj", "clasificacion", "bracket"].map((v) => {
          const enabled = v === "bracket" ? !!elimPhase(d) : v === "reloj" ? !!sw || !!elimPhase(d) : !!sw;
          if (!enabled) return null;
          return (
            <MenuItem
              key={v}
              onClick={() => {
                close();
                openTvWindow(tid, v);
              }}
            >
              <ListItemIcon><TvRounded fontSize="small" /></ListItemIcon>
              Pantalla TV: {v === "cruces" ? "¿Dónde me toca?" : v === "reloj" ? "reloj" : v === "clasificacion" ? "clasificación" : "bracket"}
            </MenuItem>
          );
        })}
        {open && (
          <MenuItem
            onClick={() => {
              close();
              setPrint({ round: open, kind: "sheets" });
            }}
          >
            <ListItemIcon><PrintRounded fontSize="small" /></ListItemIcon>
            Imprimir hojas de la ronda {open.number}
          </MenuItem>
        )}
        {open && (
          <MenuItem
            onClick={() => {
              close();
              setPrint({ round: open, kind: "pairings" });
            }}
          >
            <ListItemIcon><PrintRounded fontSize="small" /></ListItemIcon>
            Imprimir "¿Dónde me toca?"
          </MenuItem>
        )}
        <Divider />
        {t.status === "RUNNING" && !a.canFinish && (
          <MenuItem
            onClick={() => {
              close();
              setDialog("force");
            }}
          >
            <ListItemIcon><FlagRounded fontSize="small" /></ListItemIcon>
            Finalizar antes de tiempo
          </MenuItem>
        )}
        {isAdmin && a.canReopen && (
          <MenuItem
            onClick={() => {
              close();
              setDialog("reopen");
            }}
          >
            <ListItemIcon><LockOpenRounded fontSize="small" /></ListItemIcon>
            Reabrir torneo
          </MenuItem>
        )}
        {isAdmin && a.canCancel && (
          <MenuItem
            onClick={() => {
              close();
              setDialog("cancel");
            }}
            sx={{ color: "error.main" }}
          >
            <ListItemIcon><BlockRounded fontSize="small" color="error" /></ListItemIcon>
            Cancelar torneo
          </MenuItem>
        )}
      </Menu>

      {dialog === "start" && <StartDialog d={d} onClose={() => setDialog(null)} onStarted={(dd) => {
            setDialog(null);
            navigate(`/torneos/${tid}/${defaultTab(dd)}`);
          }} />}
      {(dialog === "finish" || dialog === "force") && <FinishDialog d={d} force={dialog === "force"} onClose={() => setDialog(null)} onDone={() => {
            setDialog(null);
            navigate(`/torneos/${tid}/resultados`);
          }} />}
      {dialog === "cancel" && <CancelDialog d={d} onClose={() => setDialog(null)} />}
      {dialog === "reopen" && <ReopenDialog d={d} onClose={() => setDialog(null)} onDone={() => navigate(`/torneos/${tid}`)} />}
      {dialog === "undo" && <UndoDialog d={d} onClose={() => setDialog(null)} />}
      {print && <PrintArea d={d} job={print} onDone={donePrint} />}
    </Box>
  );
}

// ---------------------------------------------------------------------------
// Diálogos
// ---------------------------------------------------------------------------

function StartDialog({ d, onClose, onStarted }: { d: TournamentDetail; onClose: () => void; onStarted: (d: TournamentDetail) => void }) {
  const t = d.tournament;
  const active = d.registrations.filter((r) => r.droppedAfterRound === null);
  const manual = (t.format === "SINGLE_ELIM" || t.format === "DOUBLE_ELIM") && t.config.seeding === "MANUAL";
  const regs = regMap(d.registrations);
  const [order, setOrder] = useState(() => active.map((r) => r.id));
  const mut = useDetailMutation(() => tournamentsApi.start(t.id, manual ? order : undefined), { success: "¡Torneo iniciado!", onSuccess: (dd) => onStarted(dd), silentError: true });
  const unpaid = t.config.entryFee > 0 ? active.filter((r) => r.paymentMethod === null).length : 0;
  const rounds = t.format === "SWISS" || t.format === "SWISS_TOP" ? (t.config.rounds ?? suggestedRounds(active.length)) : t.format === "ROUND_ROBIN" ? (active.length % 2 ? active.length : active.length - 1) : null;
  return (
    <Dialog open onClose={mut.isPending ? undefined : onClose} maxWidth={manual ? "sm" : "xs"} fullWidth>
      <DialogTitle sx={{ display: "flex", gap: 1.25, alignItems: "center" }}>
        <PlayArrowRounded color="success" /> Iniciar torneo
      </DialogTitle>
      <DialogContent>
        <Stack spacing={1.25}>
          <Typography>
            <b>{active.length}</b> jugadores · {FORMAT_META[t.format].label}
            {rounds ? ` · ${rounds} rondas${t.config.rounds === null && t.format !== "ROUND_ROBIN" ? " (automático)" : ""}` : ""}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Se generará {t.format === "SWISS" || t.format === "SWISS_TOP" ? "el emparejamiento de la ronda 1" : t.format === "ROUND_ROBIN" ? "el calendario completo" : "el bracket"}. Después ya no se puede cambiar el formato.
          </Typography>
          {unpaid > 0 && <Alert severity="warning">{unpaid} inscripciones sin cobro registrado.</Alert>}
          {manual && (
            <>
              <Typography variant="overline" color="secondary">
                Orden de siembra (1 = mejor)
              </Typography>
              <Box sx={{ maxHeight: 360, overflowY: "auto", pr: 0.5 }}>
                <SeedOrderList ids={order} names={(id) => regs.get(id)?.displayName ?? `#${id}`} onChange={setOrder} />
              </Box>
            </>
          )}
          {mut.error && <ApiErrorAlert error={mut.error} />}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={mut.isPending}>
          Cancelar
        </Button>
        <Button variant="contained" color="success" sx={{ color: "#0B0D12" }} onClick={() => mut.mutate()} loading={mut.isPending} startIcon={<PlayArrowRounded />}>
          Iniciar
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function FinishDialog({ d, force, onClose, onDone }: { d: TournamentDetail; force: boolean; onClose: () => void; onDone: () => void }) {
  const t = d.tournament;
  const mut = useDetailMutation(() => tournamentsApi.finish(t.id, force), { money: true, success: "Torneo finalizado y premios pagados", onSuccess: onDone, silentError: true });
  const total = prizeTotal(t.config.prizes);
  return (
    <ConfirmDialog open title={force ? "Finalizar antes de tiempo" : "Finalizar torneo"} confirmLabel="Finalizar y pagar premios" danger={force} loading={mut.isPending} onClose={onClose} onConfirm={() => mut.mutate()}>
      <Stack spacing={1.25}>
        {force && <Alert severity="warning">{d.actions.reason ?? "Hay partidas pendientes."} Se cerrará con lo jugado y quedará marcado como "finalizado antes de tiempo".</Alert>}
        <span>Se calcularán las posiciones finales y se pagarán los premios en créditos:</span>
        {t.config.prizes.length === 0 ? (
          <i>Sin premios configurados.</i>
        ) : (
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {t.config.prizes.map((p, i) => (
              <li key={i}>
                {p.from === p.to ? `${p.from}.º lugar` : `${p.from}.º a ${p.to}.º`}: <b>{formatCredits(p.credits)}</b>
                {p.to > p.from ? " c/u" : ""}
              </li>
            ))}
          </Box>
        )}
        {total > 0 && <span>Total aproximado: <b>{formatCredits(sumCredits([total]))}</b> (las posiciones compartidas reciben cada una su premio).</span>}
        {mut.error && <ApiErrorAlert error={mut.error} />}
      </Stack>
    </ConfirmDialog>
  );
}

function CancelDialog({ d, onClose }: { d: TournamentDetail; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const mut = useDetailMutation(() => tournamentsApi.cancel(d.tournament.id, reason.trim()), { money: true, success: "Torneo cancelado", onSuccess: onClose, silentError: true });
  return (
    <ConfirmDialog open danger title="Cancelar torneo" confirmLabel="Cancelar torneo" loading={mut.isPending} confirmDisabled={reason.trim().length < 3} onClose={onClose} onConfirm={() => mut.mutate()}>
      <Stack spacing={1.5}>
        <span>Se devolverán las inscripciones cobradas y los premios pagados. No se puede deshacer.</span>
        <TextField label="Motivo" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
        {mut.error && <ApiErrorAlert error={mut.error} />}
      </Stack>
    </ConfirmDialog>
  );
}

function ReopenDialog({ d, onClose, onDone }: { d: TournamentDetail; onClose: () => void; onDone: () => void }) {
  const mut = useDetailMutation(() => tournamentsApi.reopen(d.tournament.id), {
    money: true,
    success: "Torneo reabierto",
    onSuccess: () => {
      onClose();
      onDone();
    },
    silentError: true,
  });
  return (
    <ConfirmDialog open danger title="Reabrir torneo" confirmLabel="Reabrir" loading={mut.isPending} onClose={onClose} onConfirm={() => mut.mutate()}>
      <Stack spacing={1.5}>
        <span>Se revertirán los premios pagados, se borrarán las posiciones finales y el torneo volverá a estar en curso.</span>
        {mut.error && <ApiErrorAlert error={mut.error} />}
      </Stack>
    </ConfirmDialog>
  );
}

function UndoDialog({ d, onClose }: { d: TournamentDetail; onClose: () => void }) {
  const [needForce, setNeedForce] = useState(false);
  const mut = useDetailMutation((force: boolean) => tournamentsApi.undoRound(d.tournament.id, force), { success: "Ronda deshecha", onSuccess: onClose, silentError: true });
  useEffect(() => {
    if (mut.error instanceof ApiError && mut.error.status === 409) setNeedForce(true);
  }, [mut.error]);
  const n = swissPhase(d)?.rounds?.length ?? 0;
  return (
    <ConfirmDialog open danger title={`Deshacer la ronda ${n}`} confirmLabel={needForce ? "Deshacer de todos modos" : "Deshacer"} loading={mut.isPending} onClose={onClose} onConfirm={() => mut.mutate(needForce)}>
      <Stack spacing={1.5}>
        <span>Se borrará el emparejamiento de la ronda {n} y se podrá volver a emparejar.</span>
        {mut.error && <ApiErrorAlert error={mut.error} />}
        {needForce && <Alert severity="warning">La ronda ya tiene resultados capturados; se perderán.</Alert>}
      </Stack>
    </ConfirmDialog>
  );
}
