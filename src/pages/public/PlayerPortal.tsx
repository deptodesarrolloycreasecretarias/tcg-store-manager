// Fase 6: portal del jugador (/jugador), pensado para celular. Sin cuenta: usa la API pública.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  InputAdornment,
  Skeleton,
  Stack,
  TextField,
  Typography,
  alpha,
} from "@mui/material";
import ArrowBackRounded from "@mui/icons-material/ArrowBackRounded";
import SearchRounded from "@mui/icons-material/SearchRounded";
import SwapHorizRounded from "@mui/icons-material/SwapHorizRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import TableRestaurantRounded from "@mui/icons-material/TableRestaurantRounded";
import LeaderboardRounded from "@mui/icons-material/LeaderboardRounded";
import AccountTreeRounded from "@mui/icons-material/AccountTreeRounded";
import HourglassTopRounded from "@mui/icons-material/HourglassTopRounded";
import CheckCircleRounded from "@mui/icons-material/CheckCircleRounded";
import WarningAmberRounded from "@mui/icons-material/WarningAmberRounded";
import CampaignRounded from "@mui/icons-material/CampaignRounded";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import { ApiError, errorMessage } from "../../api/client";
import { publicApi, pqk, type PublicReportResponse, type PublicTournamentDetail } from "../../api/network";
import type { BracketMatch, GameScore, MatchView, Registration, ReportMatchKind, ReportResult } from "../../api/tournaments";
import { CustomerAvatar } from "../../components/CustomerAvatar";
import { LiveIndicator } from "../../components/LiveIndicator";
import { Logo } from "../../components/Logo";
import { useBrand } from "../../theme/BrandProvider";
import { normalizeSearch } from "../../utils/format";
import { FORMAT_META, STATUS_META, activePhase, elimPhase, formatSchedule, openRound, regMap, swissPhase } from "../../utils/tournaments";
import { BracketView } from "../tournaments/BracketView";
import { DISPLAY, GameDot, MEDAL } from "../tournaments/common";
import { TimerDigits, useRemaining } from "../tournaments/Timer";
import { currentClock } from "../tournaments/TvScreen";
import { publicRegistrations, serverOffset, TournamentPhotos, usePublicTournament, usePublicTournaments } from "./publicData";
import { UpcomingTournaments } from "./UpcomingTournaments";

const meKey = (tid: number) => `gg.jugador.${tid}`;
function readMe(tid: number): number | null {
  try {
    const v = localStorage.getItem(meKey(tid));
    return v ? Number(v) : null;
  } catch {
    return null;
  }
}
function writeMe(tid: number, regId: number | null) {
  try {
    if (regId === null) localStorage.removeItem(meKey(tid));
    else localStorage.setItem(meKey(tid), String(regId));
  } catch {
    /* sin almacenamiento: se recuerda solo mientras la página esté abierta */
  }
}

/** Contenedor de ancho de celular. */
function Shell({ children }: { children: ReactNode }) {
  return <Box sx={{ position: "relative", zIndex: 1, minHeight: "100vh", maxWidth: 560, mx: "auto", px: 2, pt: 2, pb: 10 }}>{children}</Box>;
}

const glass = { borderRadius: "20px", background: alpha("#141822", 0.82), border: `1px solid ${alpha("#fff", 0.08)}`, backdropFilter: "blur(10px)" } as const;

export function PlayerPortal() {
  const { id } = useParams();
  return id ? <TournamentPortal tid={Number(id)} /> : <PickTournament />;
}

// ---------------------------------------------------------------------------
// 1. Elegir torneo
// ---------------------------------------------------------------------------

function PickTournament() {
  const navigate = useNavigate();
  const { storeName } = useBrand();
  const q = usePublicTournaments();
  const list = q.data ?? [];
  return (
    <Shell>
      <Stack alignItems="center" spacing={1} sx={{ mt: 2, mb: 3, textAlign: "center" }}>
        <Logo height={96} glow float />
        <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 28, lineHeight: 1.1 }}>{storeName}</Typography>
        <Typography color="text.secondary">Elige tu torneo para ver tu mesa, tu rival y tus resultados.</Typography>
      </Stack>
      <Stack spacing={1.5}>
        {q.isLoading && [0, 1, 2].map((i) => <Skeleton key={i} variant="rounded" height={96} sx={{ borderRadius: "20px" }} />)}
        {list.map((t, i) => {
          const st = STATUS_META[t.status];
          return (
            <ButtonBase
              key={t.id}
              onClick={() => navigate(`/jugador/${t.id}`)}
              className="gg-fade-up"
              sx={{ ...glass, animationDelay: `${i * 60}ms`, display: "block", textAlign: "left", p: 2, borderLeft: `5px solid ${t.gameColor}` }}
            >
              <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.25 }}>
                <GameDot color={t.gameColor} size={8} />
                <Typography variant="caption" sx={{ color: t.gameColor, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase" }}>
                  {t.gameName}
                </Typography>
                <Box sx={{ flex: 1 }} />
                <Chip size="small" label={st.label} sx={{ color: st.color, background: alpha(st.color, 0.14), height: 22, fontWeight: 700 }} />
              </Stack>
              <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 20, lineHeight: 1.2 }}>{t.name}</Typography>
              <Typography variant="body2" color="text.secondary">
                {t.playersCount} jugadores
                {t.status === "RUNNING" && t.currentRound ? ` · Ronda ${t.currentRound}${t.totalRounds ? ` de ${t.totalRounds}` : ""}` : ` · ${formatSchedule(t.scheduledAt)}`}
              </Typography>
            </ButtonBase>
          );
        })}
        {q.data && list.length === 0 && (
          <Box sx={{ ...glass, p: 3, textAlign: "center" }}>
            <EmojiEventsRounded sx={{ fontSize: 48, color: "secondary.main", opacity: 0.7 }} />
            <Typography variant="h6">No hay torneos hoy</Typography>
            <Typography color="text.secondary">Cuando el staff abra un torneo aparecerá aquí.</Typography>
          </Box>
        )}
        {q.error && <Alert severity="error">No hay conexión con el servidor de la tienda. Revisa que estés en el Wi-Fi de la tienda.</Alert>}
      </Stack>
      <UpcomingTournaments exclude={list.map((t) => t.id)} onOpen={(t) => navigate(`/jugador/${t.id}`)} />
    </Shell>
  );
}

// ---------------------------------------------------------------------------
// 2. Torneo: ¿quién eres? y vista del jugador
// ---------------------------------------------------------------------------

type Tab = "yo" | "clasificacion" | "bracket";

function TournamentPortal({ tid }: { tid: number }) {
  const navigate = useNavigate();
  const q = usePublicTournament(tid, 10_000);
  const [me, setMe] = useState<number | null>(() => readMe(tid));
  const [tab, setTab] = useState<Tab>("yo");
  const d = q.data;

  const regs = useMemo(() => (d ? publicRegistrations(d) : []), [d]);
  const meReg = regs.find((r) => r.id === me) ?? null;

  if (q.isLoading)
    return (
      <Shell>
        <Skeleton variant="rounded" height={120} sx={{ borderRadius: "20px", mb: 2 }} />
        <Skeleton variant="rounded" height={260} sx={{ borderRadius: "20px" }} />
      </Shell>
    );
  if (!d)
    return (
      <Shell>
        <Alert severity="error" sx={{ mb: 2 }}>
          {q.error instanceof ApiError && q.error.status === 404 ? "Este torneo ya no está disponible." : errorMessage(q.error, "No hay conexión con el servidor de la tienda.")}
        </Alert>
        <Button startIcon={<ArrowBackRounded />} onClick={() => navigate("/jugador")}>
          Ver torneos
        </Button>
      </Shell>
    );

  const t = d.tournament;
  const hasStandings = !!d.standings && d.standings.rows.length > 0;
  const hasBracket = !!elimPhase(d)?.bracket;

  return (
    <TournamentPhotos tournamentId={tid}>
      <Shell>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1.5 }}>
          <Button size="small" color="inherit" startIcon={<ArrowBackRounded />} onClick={() => navigate("/jugador")} sx={{ minWidth: 0 }}>
            Torneos
          </Button>
          <Box sx={{ flex: 1 }} />
          <LiveIndicator compact />
          {meReg && (
            <Button
              size="small"
              color="inherit"
              startIcon={<SwapHorizRounded />}
              onClick={() => {
                writeMe(tid, null);
                setMe(null);
                setTab("yo");
              }}
            >
              No soy {meReg.displayName}
            </Button>
          )}
        </Stack>
        <TournamentHeader d={d} />

        {!meReg ? (
          <WhoAreYou
            regs={regs}
            onPick={(r) => {
              writeMe(tid, r.id);
              setMe(r.id);
            }}
          />
        ) : (
          <>
            <Box key={tab} className="gg-fade-up">
              {tab === "yo" && <MyView d={d} me={meReg} regs={regs} updatedAt={q.dataUpdatedAt} />}
              {tab === "clasificacion" && <StandingsList d={d} me={meReg.id} />}
              {tab === "bracket" && hasBracket && (
                <Box sx={{ ...glass, p: 0.5, overflow: "hidden" }}>
                  <BracketView bracket={elimPhase(d)!.bracket!} names={(pid) => regMap(regs).get(pid)?.displayName ?? `#${pid}`} maxHeight="70vh" />
                </Box>
              )}
            </Box>
            {(hasStandings || hasBracket) && (
              <Box sx={{ position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 10, display: "flex", justifyContent: "center", pb: "max(10px, env(safe-area-inset-bottom))", pt: 1, background: "linear-gradient(0deg, #0B0D12 60%, rgba(11,13,18,0))" }}>
                <Stack direction="row" spacing={0.5} sx={{ ...glass, p: 0.5, borderRadius: "16px" }}>
                  <NavBtn active={tab === "yo"} icon={<TableRestaurantRounded />} label="Mi partida" onClick={() => setTab("yo")} />
                  {hasStandings && <NavBtn active={tab === "clasificacion"} icon={<LeaderboardRounded />} label="Clasificación" onClick={() => setTab("clasificacion")} />}
                  {hasBracket && <NavBtn active={tab === "bracket"} icon={<AccountTreeRounded />} label="Bracket" onClick={() => setTab("bracket")} />}
                </Stack>
              </Box>
            )}
          </>
        )}
        {t.status === "CANCELLED" && <Alert severity="warning">Torneo cancelado.</Alert>}
      </Shell>
    </TournamentPhotos>
  );
}

function NavBtn({ active, icon, label, onClick }: { active: boolean; icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <ButtonBase
      onClick={onClick}
      sx={(t) => ({
        px: 2,
        py: 0.75,
        borderRadius: "12px",
        flexDirection: "column",
        minWidth: 92,
        color: active ? "#fff" : "text.secondary",
        background: active ? alpha(t.palette.primary.main, 0.85) : "transparent",
        "& svg": { fontSize: 22 },
      })}
    >
      {icon}
      <Typography variant="caption" fontWeight={700}>
        {label}
      </Typography>
    </ButtonBase>
  );
}

function TournamentHeader({ d }: { d: PublicTournamentDetail }) {
  const t = d.tournament;
  const ap = activePhase(d);
  const round = openRound(swissPhase(d));
  const st = STATUS_META[t.status];
  const sub =
    t.status === "RUNNING"
      ? ap?.bracket
        ? ap.order === 2
          ? `Top ${ap.bracket.seeds.length}`
          : FORMAT_META[t.format].label
        : round
          ? `Ronda ${round.number}${t.totalRounds ? ` de ${t.totalRounds}` : ""}`
          : ""
      : st.label;
  return (
    <Box sx={{ ...glass, p: 2, mb: 2, position: "relative", overflow: "hidden" }}>
      <Box aria-hidden sx={{ position: "absolute", inset: 0, background: `radial-gradient(120% 80% at 100% 0%, ${alpha(t.gameColor, 0.25)}, transparent 60%)` }} />
      <Box sx={{ position: "relative" }}>
        <Stack direction="row" spacing={0.75} alignItems="center">
          <GameDot color={t.gameColor} size={8} />
          <Typography variant="caption" sx={{ color: t.gameColor, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase" }}>
            {t.gameName}
          </Typography>
        </Stack>
        <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 22, lineHeight: 1.15 }}>{t.name}</Typography>
        <Typography sx={{ fontWeight: 700, color: t.status === "RUNNING" ? "text.primary" : st.color }}>{sub}</Typography>
        {t.status === "FINISHED" && t.winner && (
          <Stack direction="row" spacing={0.75} alignItems="center" sx={{ mt: 0.5, color: "#F5C542" }}>
            <EmojiEventsRounded fontSize="small" />
            <Typography fontWeight={700}>Campeón: {t.winner.name}</Typography>
          </Stack>
        )}
      </Box>
    </Box>
  );
}

function WhoAreYou({ regs, onPick }: { regs: Registration[]; onPick: (r: Registration) => void }) {
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<Registration | null>(null);
  const n = normalizeSearch(q);
  const list = regs.filter((r) => !n || normalizeSearch(r.displayName).includes(n)).sort((a, b) => a.displayName.localeCompare(b.displayName, "es", { sensitivity: "base" }));
  return (
    <Box>
      <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 26, mb: 0.5 }}>¿Quién eres?</Typography>
      <Typography color="text.secondary" sx={{ mb: 1.5 }}>
        Busca tu nombre o apodo. Lo recordaremos en este celular.
      </Typography>
      <TextField
        fullWidth
        placeholder="Escribe tu nombre"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchRounded /></InputAdornment>, sx: { borderRadius: "14px", fontSize: 18 } } }}
        sx={{ mb: 1.5 }}
      />
      <Stack spacing={1}>
        {list.map((r) => (
          <ButtonBase key={r.id} onClick={() => setPick(r)} sx={{ ...glass, borderRadius: "14px", p: 1.25, justifyContent: "flex-start", gap: 1.5 }}>
            <CustomerAvatar customer={{ id: r.id, name: r.displayName, hasPhoto: r.hasPhoto, photoVersion: r.photoVersion }} size={44} />
            <Typography fontWeight={700} fontSize={17} noWrap sx={{ flex: 1, textAlign: "left" }}>
              {r.displayName}
            </Typography>
            {r.droppedAfterRound !== null && <Chip size="small" label="Retirado" />}
          </ButtonBase>
        ))}
        {list.length === 0 && (
          <Typography color="text.secondary" sx={{ textAlign: "center", py: 3 }}>
            No encontramos ese nombre. Pregunta al staff si ya estás inscrito.
          </Typography>
        )}
      </Stack>
      <Dialog open={!!pick} onClose={() => setPick(null)} fullWidth maxWidth="xs">
        <DialogTitle>¿Eres {pick?.displayName}?</DialogTitle>
        <DialogContent>
          <Stack alignItems="center" spacing={1}>
            {pick && <CustomerAvatar customer={{ id: pick.id, name: pick.displayName, hasPhoto: pick.hasPhoto, photoVersion: pick.photoVersion }} size={96} />}
            <Typography color="text.secondary" sx={{ textAlign: "center" }}>
              Verás tu mesa, tu rival y podrás reportar tus resultados si el torneo lo permite.
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button color="inherit" onClick={() => setPick(null)}>
            No
          </Button>
          <Button variant="contained" size="large" onClick={() => pick && onPick(pick)}>
            Sí, soy yo
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

// ---------------------------------------------------------------------------
// Mi partida
// ---------------------------------------------------------------------------

type MyMatch =
  | { kind: "ROUND"; match: MatchView; round: number; bestOf: number }
  | { kind: "BRACKET"; match: BracketMatch; bestOf: number; label: string };

/** Partida vigente del jugador (la de la ronda abierta o la jugable/pendiente del bracket). */
function currentMatch(d: PublicTournamentDetail, me: number): MyMatch | null {
  const ap = activePhase(d);
  if (!ap) return null;
  if (ap.bracket) {
    const mine = ap.bracket.matches.filter((m) => m.p1 === me || m.p2 === me);
    const pending = mine.find((m) => m.result === "PENDING" && m.p1 !== null && m.p2 !== null) ?? mine.find((m) => m.result === "PENDING");
    if (!pending) return null;
    return { kind: "BRACKET", match: pending, bestOf: ap.order === 2 ? d.tournament.topBestOf : d.tournament.bestOf, label: pending.label };
  }
  const round = openRound(ap);
  const m = round?.matches.find((x) => x.p1 === me || x.p2 === me);
  return round && m ? { kind: "ROUND", match: m, round: round.number, bestOf: d.tournament.bestOf } : null;
}

function MyView({ d, me, regs, updatedAt }: { d: PublicTournamentDetail; me: Registration; regs: Registration[]; updatedAt: number }) {
  const t = d.tournament;
  const map = regMap(regs);
  const cur = t.status === "RUNNING" ? currentMatch(d, me.id) : null;
  const offset = serverOffset(d.serverNow, updatedAt);
  const ap = activePhase(d);
  const eliminated = !!ap?.bracket && t.status === "RUNNING" && !cur && ap.bracket.matches.some((m) => (m.p1 === me.id || m.p2 === me.id) && m.result !== "PENDING");

  return (
    <Stack spacing={2}>
      {t.status === "RUNNING" && <ClockCard d={d} offset={offset} />}

      {t.status === "REGISTRATION" && (
        <InfoCard icon={<HourglassTopRounded />} title={`¡Listo, ${me.displayName}!`} text={`Estás inscrito. El torneo empieza ${formatSchedule(t.scheduledAt)}. Tu mesa aparecerá aquí.`} />
      )}
      {t.status === "FINISHED" && <FinalCard d={d} me={me} />}
      {t.status === "RUNNING" && me.droppedAfterRound !== null && <InfoCard icon={<WarningAmberRounded />} title="Te retiraste del torneo" text="Si fue un error, avisa al staff." />}
      {t.status === "RUNNING" && me.droppedAfterRound === null && cur && <MatchHero d={d} me={me} cur={cur} names={map} />}
      {t.status === "RUNNING" && me.droppedAfterRound === null && !cur && (
        <InfoCard
          icon={eliminated ? <EmojiEventsRounded /> : <HourglassTopRounded />}
          title={eliminated ? "Tu participación terminó" : "Esperando la siguiente ronda"}
          text={eliminated ? "Gracias por jugar. Sigue el bracket para ver quién gana." : "El staff aún no empareja la ronda. Esta pantalla se actualiza sola."}
        />
      )}

      <MyResults d={d} me={me.id} names={map} />
    </Stack>
  );
}

function InfoCard({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <Box sx={{ ...glass, p: 2.5, textAlign: "center" }}>
      <Box sx={{ color: "secondary.main", "& svg": { fontSize: 44 } }}>{icon}</Box>
      <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 20 }}>{title}</Typography>
      <Typography color="text.secondary">{text}</Typography>
    </Box>
  );
}

function ClockCard({ d, offset }: { d: PublicTournamentDetail; offset: number }) {
  const { timer, label } = currentClock(d);
  const remaining = useRemaining(timer, offset);
  if (!timer) return null;
  const over = remaining !== null && remaining < 0;
  return (
    <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ ...glass, px: 2, py: 1.25, borderColor: over ? alpha("#FF5C6A", 0.5) : undefined }}>
      <Box>
        <Typography variant="caption" color={over ? "error" : "text.secondary"} fontWeight={700}>
          {over ? "¡Tiempo! · tiempo extra" : `Tiempo de la ${label.startsWith("Ronda") ? label.toLowerCase() : label}`}
        </Typography>
        {!timer.running && <Typography variant="body2" color="text.secondary">{timer.remainingSec === timer.durationSec ? "Aún no inicia" : "En pausa"}</Typography>}
      </Box>
      <TimerDigits remaining={remaining} running={timer.running} size={44} />
    </Stack>
  );
}

function FinalCard({ d, me }: { d: PublicTournamentDetail; me: Registration }) {
  const pos = me.finalPosition;
  const color = pos ? MEDAL[pos] : undefined;
  return (
    <Box sx={{ ...glass, p: 3, textAlign: "center", borderColor: color ? alpha(color, 0.6) : undefined }}>
      <EmojiEventsRounded sx={{ fontSize: 56, color: color ?? "secondary.main" }} />
      <Typography sx={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 40, lineHeight: 1, color: color ?? "text.primary" }}>{pos ? `${pos}.º` : "—"}</Typography>
      <Typography color="text.secondary">{pos ? `Tu posición final de ${d.registrations.length}` : "Torneo finalizado"}</Typography>
    </Box>
  );
}

function MatchHero({ d, me, cur, names }: { d: PublicTournamentDetail; me: Registration; cur: MyMatch; names: Map<number, Registration> }) {
  const m = cur.match;
  const iAmP1 = m.p1 === me.id;
  const rivalId = iAmP1 ? m.p2 : m.p1;
  const rival = rivalId !== null ? names.get(rivalId) : undefined;
  const isBye = cur.kind === "ROUND" ? m.p2 === null : false;
  const table = cur.kind === "ROUND" ? cur.match.table : null;
  const t = d.tournament;
  const done = m.result !== "PENDING";

  return (
    <Box
      sx={(th) => ({
        ...glass,
        p: 2.5,
        position: "relative",
        overflow: "hidden",
        borderColor: alpha(th.palette.primary.main, 0.45),
        background: `linear-gradient(160deg, ${alpha(th.palette.primary.main, 0.22)}, ${alpha("#141822", 0.9)} 55%)`,
      })}
    >
      <Stack direction="row" alignItems="center" spacing={2}>
        <Box sx={{ textAlign: "center", minWidth: 96 }}>
          <Typography variant="caption" color="text.secondary" fontWeight={700} sx={{ letterSpacing: "0.12em" }}>
            {cur.kind === "ROUND" ? (isBye ? "" : "MESA") : "PARTIDA"}
          </Typography>
          <Typography sx={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: isBye ? 40 : 72, lineHeight: 0.95, color: "secondary.main", textShadow: "0 0 24px rgba(47,163,230,.35)" }}>
            {isBye ? "BYE" : (table ?? `P${m.id}`)}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {cur.kind === "ROUND" ? `Ronda ${cur.round}` : cur.label}
          </Typography>
        </Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          {isBye ? (
            <>
              <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 22 }}>¡Descansas esta ronda!</Typography>
              <Typography color="text.secondary">Victoria automática.</Typography>
            </>
          ) : rivalId === null ? (
            <>
              <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 20 }}>Esperando rival</Typography>
              <Typography color="text.secondary">Se define al terminar otra partida.</Typography>
            </>
          ) : (
            <>
              <Typography variant="caption" color="text.secondary" fontWeight={700}>
                TU RIVAL
              </Typography>
              <Stack direction="row" spacing={1.25} alignItems="center" sx={{ mt: 0.5 }}>
                {rival && <CustomerAvatar customer={{ id: rival.id, name: rival.displayName, hasPhoto: rival.hasPhoto, photoVersion: rival.photoVersion }} size={52} />}
                <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 24, lineHeight: 1.1, wordBreak: "break-word" }}>{rival?.displayName ?? `#${rivalId}`}</Typography>
              </Stack>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                Al mejor de {cur.bestOf}
              </Typography>
            </>
          )}
        </Box>
      </Stack>
      {done && !isBye && (
        <Alert severity="success" icon={<CheckCircleRounded />} sx={{ mt: 2 }}>
          Resultado registrado: <b>{outcomeText(m.result, m.games, iAmP1)}</b>
        </Alert>
      )}
      {!done && !isBye && rivalId !== null && t.selfReport && t.status === "RUNNING" && (
        <ReportBox d={d} me={me.id} iAmP1={iAmP1} kind={cur.kind} matchId={String(m.id)} bestOf={cur.bestOf} allowDraw={cur.kind === "ROUND" && t.allowDraws} />
      )}
      {!done && !isBye && rivalId !== null && !t.selfReport && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 2, textAlign: "center" }}>
          Al terminar, avisa al staff el resultado.
        </Typography>
      )}
    </Box>
  );
}

function outcomeText(result: string, games: GameScore | null, iAmP1: boolean): string {
  const score = games ? ` ${iAmP1 ? games.p1 : games.p2}-${iAmP1 ? games.p2 : games.p1}` : "";
  if (result === "DRAW") return `Empate${score}`;
  if (result === "DOUBLE_LOSS") return "Doble derrota";
  if (result === "BYE") return "Victoria (BYE)";
  const won = (result === "P1_WIN") === iAmP1;
  return `${won ? "Ganaste" : "Perdiste"}${score}`;
}

type Choice = { outcome: "WIN" | "LOSS" | "DRAW"; mine: number; theirs: number } | null;

function ReportBox({ d, me, iAmP1, kind, matchId, bestOf, allowDraw }: { d: PublicTournamentDetail; me: number; iAmP1: boolean; kind: ReportMatchKind; matchId: string; bestOf: number; allowDraw: boolean }) {
  const qc = useQueryClient();
  const [step, setStep] = useState<null | "WIN" | "LOSS" | "DRAW">(null);
  const [confirm, setConfirm] = useState<Choice>(null);
  const [last, setLast] = useState<PublicReportResponse | null>(null);
  const reports = d.pendingReports.filter((r) => r.matchKind === kind && r.matchId === matchId);
  const mine = reports.find((r) => r.registrationId === me);
  const theirs = reports.find((r) => r.registrationId !== me);
  const toMine = (r: ReportResult) => (r === "DRAW" ? "Empate" : (r === "P1_WIN") === iAmP1 ? "Gané" : "Perdí");
  const conflict = !!mine && !!theirs && mine.result !== theirs.result;
  const agreed = !!mine && !!theirs && mine.result === theirs.result;
  useEffect(() => setLast(null), [matchId]);

  const send = useMutation({
    mutationFn: (c: NonNullable<Choice>) => {
      const result: ReportResult = c.outcome === "DRAW" ? "DRAW" : (c.outcome === "WIN") === iAmP1 ? "P1_WIN" : "P2_WIN";
      const games = bestOf > 1 ? { p1: iAmP1 ? c.mine : c.theirs, p2: iAmP1 ? c.theirs : c.mine, draws: 0 } : undefined;
      return publicApi.report(d.tournament.id, { matchKind: kind, matchId, registrationId: me, result, games });
    },
    onSuccess: (res) => {
      setLast(res);
      setConfirm(null);
      setStep(null);
      void qc.invalidateQueries({ queryKey: pqk.tournament(d.tournament.id) });
    },
  });

  const need = Math.ceil(bestOf / 2);
  const scores = (o: "WIN" | "LOSS" | "DRAW"): { mine: number; theirs: number }[] => {
    if (o === "WIN") return Array.from({ length: need }, (_, l) => ({ mine: need, theirs: l }));
    if (o === "LOSS") return Array.from({ length: need }, (_, l) => ({ mine: l, theirs: need }));
    return Array.from({ length: Math.max(0, need - 1) }, (_, k) => ({ mine: k + 1, theirs: k + 1 }));
  };
  const choose = (o: "WIN" | "LOSS" | "DRAW") => {
    if (bestOf <= 1 || (o === "DRAW" && scores("DRAW").length === 0)) setConfirm({ outcome: o, mine: 0, theirs: 0 });
    else setStep(o);
  };
  const label = (c: NonNullable<Choice>) => `${c.outcome === "WIN" ? "Gané" : c.outcome === "LOSS" ? "Perdí" : "Empate"}${bestOf > 1 && c.mine + c.theirs > 0 ? ` ${c.mine}-${c.theirs}` : ""}`;

  const status = last?.status ?? (conflict ? "CONFLICT" : agreed ? "AGREED" : mine ? "PENDING" : null);

  return (
    <Box sx={{ mt: 2 }}>
      {status === "CONFLICT" && (
        <Alert severity="error" icon={<CampaignRounded />} sx={{ mb: 1.5 }}>
          Tu rival reportó otra cosa{theirs ? ` (${toMine(theirs.result) === "Gané" ? "dice que ganaste" : toMine(theirs.result) === "Perdí" ? "dice que perdiste" : "dice que fue empate"})` : ""}: avisa al staff.
        </Alert>
      )}
      {status === "PENDING" && (
        <Alert severity="info" icon={<HourglassTopRounded />} sx={{ mb: 1.5 }}>
          {mine ? (
            <>
              Reportaste: <b>{toMine(mine.result)}</b>.{" "}
            </>
          ) : null}
          Esperando a que tu rival confirme o a que el staff lo capture.
        </Alert>
      )}
      {status === "AGREED" && (
        <Alert severity="success" icon={<HourglassTopRounded />} sx={{ mb: 1.5 }}>
          Tu rival reportó lo mismo: el staff lo confirmará en un momento.
        </Alert>
      )}
      {status === "APPLIED" && (
        <Alert severity="success" icon={<CheckCircleRounded />} sx={{ mb: 1.5 }}>
          ¡Resultado aplicado! Ambos reportaron lo mismo.
        </Alert>
      )}
      {!mine && theirs && !last && (
        <Alert severity="info" sx={{ mb: 1.5 }}>
          Tu rival ya reportó. Confirma el resultado.
        </Alert>
      )}

      {step === null ? (
        <>
          <Typography variant="overline" color="secondary" sx={{ display: "block", textAlign: "center" }}>
            {mine ? "¿Te equivocaste? Reporta de nuevo" : "Reportar resultado"}
          </Typography>
          <Stack direction="row" spacing={1}>
            <BigChoice label="Gané" color="#3DD68C" onClick={() => choose("WIN")} />
            {allowDraw && <BigChoice label="Empate" color="#2FA3E6" onClick={() => choose("DRAW")} />}
            <BigChoice label="Perdí" color="#FF5C6A" onClick={() => choose("LOSS")} />
          </Stack>
        </>
      ) : (
        <>
          <Typography variant="overline" color="secondary" sx={{ display: "block", textAlign: "center" }}>
            Marcador (tú - rival)
          </Typography>
          <Stack direction="row" spacing={1} justifyContent="center">
            {scores(step).map((s) => (
              <BigChoice key={`${s.mine}-${s.theirs}`} label={`${s.mine}-${s.theirs}`} color={step === "WIN" ? "#3DD68C" : step === "LOSS" ? "#FF5C6A" : "#2FA3E6"} onClick={() => setConfirm({ outcome: step, ...s })} />
            ))}
          </Stack>
          <Button fullWidth color="inherit" sx={{ mt: 1 }} onClick={() => setStep(null)}>
            Atrás
          </Button>
        </>
      )}

      <Dialog open={!!confirm} onClose={send.isPending ? undefined : () => setConfirm(null)} fullWidth maxWidth="xs">
        <DialogTitle>¿Confirmas tu resultado?</DialogTitle>
        <DialogContent>
          <Typography sx={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 36, textAlign: "center", my: 1 }}>{confirm && label(confirm)}</Typography>
          <Typography color="text.secondary" sx={{ textAlign: "center" }}>
            Si tu rival reporta lo mismo, se aplica de inmediato. Si no, el staff decide.
          </Typography>
          {send.error && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {errorMessage(send.error)}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button color="inherit" onClick={() => setConfirm(null)} disabled={send.isPending}>
            Cancelar
          </Button>
          <Button variant="contained" size="large" loading={send.isPending} onClick={() => confirm && send.mutate(confirm)}>
            Enviar
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

function BigChoice({ label, color, onClick }: { label: string; color: string; onClick: () => void }) {
  return (
    <Button
      fullWidth
      onClick={onClick}
      sx={{
        minHeight: 60,
        fontFamily: DISPLAY,
        fontWeight: 800,
        fontSize: 20,
        borderRadius: "14px",
        color,
        background: alpha(color, 0.12),
        border: `1px solid ${alpha(color, 0.45)}`,
        "&:hover": { background: alpha(color, 0.22) },
      }}
    >
      {label}
    </Button>
  );
}

function MyResults({ d, me, names }: { d: PublicTournamentDetail; me: number; names: Map<number, Registration> }) {
  const rows: { key: string; label: string; rival: string; text: string; color: string }[] = [];
  const sw = swissPhase(d);
  for (const r of [...(sw?.rounds ?? [])].sort((a, b) => a.number - b.number)) {
    const m = r.matches.find((x) => x.p1 === me || x.p2 === me);
    if (!m || m.result === "PENDING") continue;
    const iAmP1 = m.p1 === me;
    const rivalId = iAmP1 ? m.p2 : m.p1;
    const text = m.p2 === null ? "Victoria (BYE)" : outcomeText(m.result, m.games, iAmP1);
    const won = m.result === "BYE" || (m.result === "P1_WIN" && iAmP1) || (m.result === "P2_WIN" && !iAmP1);
    rows.push({ key: `r${m.id}`, label: `R${r.number}`, rival: rivalId !== null ? (names.get(rivalId)?.displayName ?? "") : "—", text, color: won ? "#3DD68C" : m.result === "DRAW" ? "#2FA3E6" : "#FF5C6A" });
  }
  const el = elimPhase(d);
  for (const m of el?.bracket?.matches ?? []) {
    if ((m.p1 !== me && m.p2 !== me) || m.result === "PENDING" || m.result === "BYE") continue;
    const iAmP1 = m.p1 === me;
    const rivalId = iAmP1 ? m.p2 : m.p1;
    const won = (m.result === "P1_WIN") === iAmP1;
    rows.push({ key: `b${m.id}`, label: m.label, rival: rivalId !== null ? (names.get(rivalId)?.displayName ?? "") : "—", text: outcomeText(m.result, m.games, iAmP1), color: won ? "#3DD68C" : "#FF5C6A" });
  }
  if (!rows.length) return null;
  const w = rows.filter((r) => r.color === "#3DD68C").length;
  const l = rows.filter((r) => r.color === "#FF5C6A").length;
  const dr = rows.length - w - l;
  return (
    <Box sx={{ ...glass, p: 2 }}>
      <Stack direction="row" alignItems="baseline" justifyContent="space-between" sx={{ mb: 1 }}>
        <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 18 }}>Mis resultados</Typography>
        <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, color: "text.secondary" }}>
          {w}-{l}
          {dr ? `-${dr}` : ""}
        </Typography>
      </Stack>
      <Stack spacing={0.75}>
        {rows.map((r) => (
          <Stack key={r.key} direction="row" spacing={1.25} alignItems="center" sx={{ py: 0.5, borderBottom: `1px solid ${alpha("#fff", 0.05)}` }}>
            <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, width: 64, flexShrink: 0, color: "text.secondary" }} noWrap>
              {r.label}
            </Typography>
            <Typography noWrap sx={{ flex: 1, minWidth: 0 }}>
              vs {r.rival}
            </Typography>
            <Typography sx={{ fontWeight: 800, color: r.color, whiteSpace: "nowrap" }}>{r.text}</Typography>
          </Stack>
        ))}
      </Stack>
    </Box>
  );
}

function StandingsList({ d, me }: { d: PublicTournamentDetail; me: number }) {
  const rows = d.standings?.rows ?? [];
  return (
    <Box sx={{ ...glass, p: 1 }}>
      <Stack direction="row" sx={{ px: 1, py: 0.75, color: "text.secondary", fontSize: 12, fontWeight: 700 }}>
        <Box sx={{ width: 40 }}>#</Box>
        <Box sx={{ flex: 1 }}>Jugador</Box>
        <Box sx={{ width: 64, textAlign: "center" }}>G-P-E</Box>
        <Box sx={{ width: 44, textAlign: "right" }}>Pts</Box>
      </Stack>
      {rows.map((r) => {
        const mine = r.playerId === me;
        const medal = MEDAL[r.rank];
        return (
          <Stack
            key={r.playerId}
            direction="row"
            alignItems="center"
            sx={(t) => ({
              px: 1,
              py: 1,
              borderRadius: "10px",
              background: mine ? alpha(t.palette.primary.main, 0.22) : "transparent",
              border: mine ? `1px solid ${alpha(t.palette.primary.main, 0.6)}` : "1px solid transparent",
              opacity: r.dropped ? 0.5 : 1,
            })}
          >
            <Box sx={{ width: 40, fontFamily: DISPLAY, fontWeight: 800, color: medal ?? "text.primary" }}>{r.rank}</Box>
            <Typography noWrap sx={{ flex: 1, minWidth: 0, fontWeight: mine ? 800 : 600, textDecoration: r.dropped ? "line-through" : "none" }}>
              {r.displayName}
            </Typography>
            <Box sx={{ width: 64, textAlign: "center", fontFamily: DISPLAY, color: "text.secondary" }}>
              {r.wins}-{r.losses}-{r.draws}
            </Box>
            <Box sx={{ width: 44, textAlign: "right", fontFamily: DISPLAY, fontWeight: 800 }}>{r.points}</Box>
          </Stack>
        );
      })}
      {rows.length === 0 && (
        <Typography color="text.secondary" sx={{ p: 2, textAlign: "center" }}>
          La clasificación aparece al terminar la primera ronda.
        </Typography>
      )}
    </Box>
  );
}
