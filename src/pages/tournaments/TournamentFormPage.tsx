import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Alert,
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
  Divider,
  FormControlLabel,
  IconButton,
  InputAdornment,
  MenuItem,
  Skeleton,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import SportsEsportsRounded from "@mui/icons-material/SportsEsportsRounded";
import TimerRounded from "@mui/icons-material/TimerRounded";
import AccountTreeRounded from "@mui/icons-material/AccountTreeRounded";
import BalanceRounded from "@mui/icons-material/BalanceRounded";
import HowToRegRounded from "@mui/icons-material/HowToRegRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import NotesRounded from "@mui/icons-material/NotesRounded";
import AddRounded from "@mui/icons-material/AddRounded";
import DeleteOutlineRounded from "@mui/icons-material/DeleteOutlineRounded";
import BookmarkAddRounded from "@mui/icons-material/BookmarkAddRounded";
import ArrowBackRounded from "@mui/icons-material/ArrowBackRounded";
import InfoOutlined from "@mui/icons-material/InfoOutlined";
import LockRounded from "@mui/icons-material/LockRounded";
import DragIndicatorRounded from "@mui/icons-material/DragIndicatorRounded";
import LeaderboardRounded from "@mui/icons-material/LeaderboardRounded";
import { ApiError, errorMessage } from "../../api/client";
import { rankingApi, rqk } from "../../api/ranking";
import { isValidLocalDate, localDate, parseLocalDate } from "../../utils/dates";
import { rulesSummary } from "../../utils/ranking";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, qk } from "../../api/endpoints";
import { MAX_SERIES, applyDetail, tournamentsApi, tqk, type BestOf, type Tiebreaker, type TournamentConfig, type TournamentFormat } from "../../api/tournaments";
import type { Game } from "../../api/types";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { PageHeader } from "../../components/PageHeader";
import { useToast } from "../../components/Toast";
import { formatCredits, formatMoney } from "../../utils/credits";
import { currencySymbol } from "../../utils/currency";
import {
  FORMAT_META,
  FORMATS,
  PRESET_NAMES,
  ROUNDS_TABLE,
  RUNNING_EDITABLE,
  TIEBREAKERS,
  TIEBREAKER_META,
  defaultSchedule,
  fromLocalInput,
  presetTiebreak,
  prizeTotal,
  suggestedName,
  suggestedRounds,
  toLocalInput,
  validateConfig,
} from "../../utils/tournaments";
import { DISPLAY, GameDot } from "./common";

/** Asistente en una sola pantalla para crear o editar un torneo. */
export function TournamentFormPage({ editId }: { editId?: number }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [sp] = useSearchParams();
  const templateId = sp.get("plantilla") ? Number(sp.get("plantilla")) : null;
  const games = useQuery({ queryKey: qk.games, queryFn: api.games });
  const detail = useQuery({ queryKey: tqk.detail(editId ?? 0), queryFn: () => tournamentsApi.get(editId!), enabled: !!editId });
  const templates = useQuery({ queryKey: tqk.templates, queryFn: tournamentsApi.templates, enabled: !!templateId });

  const [gameId, setGameId] = useState<number | null>(null);
  const [format, setFormat] = useState<TournamentFormat>("SWISS");
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  // Fase 7: desde el calendario llega ?fecha=YYYY-MM-DD (a las 18:00).
  const [scheduled, setScheduled] = useState(() => {
    const f = sp.get("fecha");
    return f && isValidLocalDate(f) ? `${f}T18:00` : toLocalInput(defaultSchedule().toISOString());
  });
  // Fase 7: "Repetir cada semana hasta…" (solo al crear).
  const [repeat, setRepeat] = useState(false);
  const [repeatUntil, setRepeatUntil] = useState("");
  const [notes, setNotes] = useState("");
  const [config, setConfig] = useState<TournamentConfig | null>(null);
  const [tried, setTried] = useState(false);
  const [saveTpl, setSaveTpl] = useState(false);
  const initialized = useRef(false);
  const skipDefaults = useRef(false);

  const status = detail.data?.tournament.status;
  const running = status === "RUNNING";
  const locked = status === "FINISHED" || status === "CANCELLED";
  const activeGames = games.data?.filter((g) => g.active) ?? [];
  const game = games.data?.find((g) => g.id === gameId);

  // Inicialización: edición, plantilla o primer juego.
  useEffect(() => {
    if (initialized.current) return;
    if (editId) {
      const d = detail.data;
      if (!d) return;
      initialized.current = true;
      skipDefaults.current = true;
      setGameId(d.tournament.gameId);
      setFormat(d.tournament.format);
      setName(d.tournament.name);
      setNameTouched(true);
      setScheduled(toLocalInput(d.tournament.scheduledAt));
      setNotes(d.tournament.notes ?? "");
      setConfig(withRankingDefaults(structuredClone(d.tournament.config)));
      return;
    }
    if (templateId) {
      const tp = templates.data?.find((t) => t.id === templateId);
      if (!tp) return;
      initialized.current = true;
      skipDefaults.current = true;
      setGameId(tp.gameId);
      setFormat(tp.config.format);
      setConfig(withRankingDefaults(structuredClone(tp.config)));
      return;
    }
    if (activeGames.length) {
      initialized.current = true;
      setGameId(activeGames[0].id);
    }
  }, [editId, detail.data, templateId, templates.data, activeGames]);

  // Al elegir juego o formato se cargan los valores por defecto (conservando inscripción y premios).
  useEffect(() => {
    if (!gameId || editId) return;
    if (skipDefaults.current) {
      skipDefaults.current = false;
      return;
    }
    let alive = true;
    void qc
      .fetchQuery({ queryKey: tqk.defaults(gameId, format), queryFn: () => tournamentsApi.defaults(gameId, format), staleTime: 60_000 })
      .then((def) => {
        if (!alive) return;
        setConfig((prev) =>
          prev
            ? {
                ...withRankingDefaults(def),
                entryFee: prev.entryFee,
                maxPlayers: prev.maxPlayers,
                prizes: prev.prizes,
                decklist: prev.decklist,
                lateRegistration: prev.lateRegistration,
                lateRegistrationUntilRound: prev.lateRegistrationUntilRound,
                countsForRanking: prev.countsForRanking,
                pointsMultiplier: prev.pointsMultiplier,
                selfReport: prev.selfReport,
                selfReportAutoApply: prev.selfReportAutoApply,
              }
            : withRankingDefaults(def),
        );
      })
      .catch((e) => toast({ severity: "error", message: `No se cargaron los valores por defecto: ${e instanceof Error ? e.message : ""}` }));
    return () => {
      alive = false;
    };
  }, [gameId, format, editId, qc, toast]);

  // Nombre sugerido mientras no se edite a mano.
  useEffect(() => {
    if (nameTouched || !game) return;
    const d = new Date(scheduled);
    setName(suggestedName(game.name, Number.isNaN(d.getTime()) ? new Date() : d));
  }, [game, scheduled, nameTouched]);

  const errors = useMemo(() => (config ? validateConfig(config) : {}), [config]);
  const nameError = name.trim().length < 1 || name.trim().length > 80 ? "De 1 a 80 caracteres" : null;
  const scheduleIso = fromLocalInput(scheduled);
  const seriesCount = repeat && !editId ? weeklyCount(scheduled.slice(0, 10), repeatUntil) : 1;
  const repeatError = !repeat || editId ? null : seriesCount < 1 ? "Elige una fecha igual o posterior a la del primer torneo" : seriesCount > MAX_SERIES ? `Máximo ${MAX_SERIES} torneos (medio año)` : null;
  const valid = !!config && !!gameId && !nameError && !!scheduleIso && !repeatError && Object.keys(errors).length === 0;

  const set = <K extends keyof TournamentConfig>(k: K, v: TournamentConfig[K]) => setConfig((c) => (c ? { ...c, [k]: v } : c));
  const dis = (k: keyof TournamentConfig) => locked || (running && !RUNNING_EDITABLE.includes(k));

  const create = useMutation({
    mutationFn: () => tournamentsApi.create({ name: name.trim(), gameId: gameId!, scheduledAt: scheduleIso!, notes: notes.trim() || undefined, config: { ...config!, format } }),
    onSuccess: (d) => {
      applyDetail(qc, d);
      toast({ title: "Torneo creado", message: d.tournament.name });
      navigate(`/torneos/${d.tournament.id}/inscripciones`, { replace: true });
    },
  });
  const createSeries = useMutation({
    mutationFn: () =>
      tournamentsApi.createSeries({ name: name.trim(), gameId: gameId!, scheduledAt: scheduleIso!, notes: notes.trim() || undefined, config: { ...config!, format }, repeatWeeks: seriesCount }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: tqk.all });
      void qc.invalidateQueries({ queryKey: qk.dashboard });
      toast({ title: `Se crearon ${r.created.length} torneos`, message: `${name.trim()} · cada semana` });
      navigate(`/torneos?modo=calendario&mes=${scheduled.slice(0, 7)}`, { replace: true });
    },
  });
  const update = useMutation({
    mutationFn: () => {
      const orig = detail.data!.tournament;
      const cfg: Partial<TournamentConfig> = {};
      const next = { ...config!, format };
      for (const k of Object.keys(next) as (keyof TournamentConfig)[]) {
        if (JSON.stringify(next[k]) === JSON.stringify(orig.config[k])) continue;
        if (running && !RUNNING_EDITABLE.includes(k)) continue;
        (cfg as Record<string, unknown>)[k] = next[k];
      }
      return tournamentsApi.update(editId!, {
        name: name.trim() !== orig.name ? name.trim() : undefined,
        scheduledAt: scheduleIso !== orig.scheduledAt ? scheduleIso! : undefined,
        notes: (notes.trim() || null) !== orig.notes ? notes.trim() || null : undefined,
        config: Object.keys(cfg).length ? cfg : undefined,
      });
    },
    onSuccess: (d) => {
      applyDetail(qc, d);
      toast({ message: "Cambios guardados" });
      navigate(`/torneos/${d.tournament.id}`, { replace: true });
    },
  });
  const submit = () => {
    setTried(true);
    if (!valid) return;
    if (editId) update.mutate();
    else if (seriesCount > 1) createSeries.mutate();
    else create.mutate();
  };

  if ((editId && detail.isLoading) || games.isLoading) return <Skeleton variant="rounded" height={500} />;
  if (editId && detail.error) return <ApiErrorAlert error={detail.error} />;

  const isSwiss = format === "SWISS" || format === "SWISS_TOP";
  const isElim = format === "SINGLE_ELIM" || format === "DOUBLE_ELIM";
  const players = detail.data?.registrations.filter((r) => r.droppedAfterRound === null).length ?? 0;
  const mutation = editId ? update : seriesCount > 1 ? createSeries : create;

  return (
    <>
      <PageHeader
        title={editId ? "Editar torneo" : "Nuevo torneo"}
        subtitle={editId ? detail.data?.tournament.name : "Elige el juego y el formato; los demás valores se proponen solos."}
        actions={
          <Button color="inherit" startIcon={<ArrowBackRounded />} onClick={() => navigate(editId ? `/torneos/${editId}` : "/torneos")}>
            Volver
          </Button>
        }
      />
      {running && (
        <Alert severity="info" icon={<LockRounded />} sx={{ mb: 2 }}>
          El torneo está en curso: solo se pueden cambiar el tiempo por ronda, las rondas, el top cut, el tercer lugar, la inscripción tardía, los premios y los ajustes del ranking.
        </Alert>
      )}
      {locked && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          El torneo ya terminó; su configuración no se puede cambiar.
        </Alert>
      )}
      <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 290px", gap: 2.5, alignItems: "start" }}>
        <Stack spacing={2}>
          {/* Datos */}
          <Section icon={<SportsEsportsRounded />} title="Datos">
            <Label>Juego</Label>
            <Box sx={{ display: "grid", gridTemplateColumns: `repeat(${Math.max(activeGames.length, 1)}, minmax(0,1fr))`, gap: 1.25, mb: 2.5 }}>
              {activeGames.map((g) => (
                <GameCard key={g.id} game={g} selected={g.id === gameId} disabled={!!editId} onClick={() => setGameId(g.id)} />
              ))}
            </Box>
            <Box sx={{ display: "grid", gridTemplateColumns: "1.6fr 1fr", gap: 2, mb: 2.5 }}>
              <TextField
                label="Nombre"
                value={name}
                disabled={locked}
                onChange={(e) => {
                  setName(e.target.value);
                  setNameTouched(true);
                }}
                error={tried && !!nameError}
                helperText={(tried && nameError) || (!nameTouched ? "Sugerido según el juego y la fecha" : " ")}
                slotProps={{ htmlInput: { maxLength: 80 } }}
              />
              <TextField label="Fecha y hora" type="datetime-local" value={scheduled} disabled={locked} onChange={(e) => setScheduled(e.target.value)} error={!scheduleIso} helperText=" " slotProps={{ inputLabel: { shrink: true } }} />
            </Box>
            {!editId && (
              <Stack direction="row" spacing={2} alignItems="flex-start" sx={{ mt: -1, mb: 2 }}>
                <FormControlLabel
                  control={
                    <Switch
                      checked={repeat}
                      onChange={(e) => {
                        setRepeat(e.target.checked);
                        if (e.target.checked && !repeatUntil) {
                          const d = parseLocalDate(scheduled.slice(0, 10));
                          d.setDate(d.getDate() + 28);
                          setRepeatUntil(localDate(d));
                        }
                      }}
                    />
                  }
                  label="Repetir cada semana hasta…"
                  sx={{ mt: 1, minWidth: 250 }}
                />
                {repeat && (
                  <TextField
                    label="Última fecha"
                    type="date"
                    value={repeatUntil}
                    onChange={(e) => setRepeatUntil(e.target.value)}
                    error={!!repeatError}
                    helperText={repeatError ?? `Se crearán ${seriesCount} torneos iguales, uno cada ${parseLocalDate(scheduled.slice(0, 10)).toLocaleDateString("es-MX", { weekday: "long" })}`}
                    slotProps={{ inputLabel: { shrink: true } }}
                    sx={{ width: 300 }}
                  />
                )}
              </Stack>
            )}
            <Label>Formato</Label>
            <Box sx={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0,1fr))", gap: 1.25 }}>
              {FORMATS.map((f) => (
                <FormatCard key={f} format={f} selected={f === format} disabled={dis("format")} onClick={() => setFormat(f)} />
              ))}
            </Box>
          </Section>

          {config ? (
            <>
              {/* Partidas */}
              <Section icon={<TimerRounded />} title="Partidas">
                <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0,1fr))", gap: 2 }}>
                  <BestOfField label={format === "SWISS_TOP" ? "Mejor de (suizo)" : "Mejor de"} value={config.bestOf} disabled={dis("bestOf")} onChange={(v) => set("bestOf", v)} />
                  <MinutesField label="Minutos por ronda" value={config.roundMinutes} error={errors.roundMinutes} disabled={dis("roundMinutes")} onChange={(v) => set("roundMinutes", v)} />
                  <TextField select label="Al agotarse el tiempo" value={config.timeoutResult} disabled={dis("timeoutResult")} onChange={(e) => set("timeoutResult", e.target.value as TournamentConfig["timeoutResult"])} helperText="Lo que sugiere la mesa de control">
                    <MenuItem value="DRAW">Empate</MenuItem>
                    <MenuItem value="DOUBLE_LOSS">Doble derrota</MenuItem>
                    <MenuItem value="ORGANIZER">Decide el organizador</MenuItem>
                  </TextField>
                  {format === "SWISS_TOP" && (
                    <>
                      <BestOfField label="Mejor de (top cut)" value={config.topBestOf} disabled={dis("topBestOf")} onChange={(v) => set("topBestOf", v)} />
                      <MinutesField label="Minutos por ronda (top)" value={config.topRoundMinutes} error={errors.topRoundMinutes} disabled={dis("topRoundMinutes")} onChange={(v) => set("topRoundMinutes", v)} />
                      <Box />
                    </>
                  )}
                </Box>
                {!isElim && (
                  <Stack direction="row" spacing={2} alignItems="flex-start" sx={{ mt: 2 }}>
                    <FormControlLabel control={<Switch checked={config.allowDraws} disabled={dis("allowDraws")} onChange={(e) => set("allowDraws", e.target.checked)} />} label="Permitir empates" sx={{ minWidth: 190, mt: 1 }} />
                    <NumField label="Victoria" value={config.scoring.win} disabled={dis("scoring")} onChange={(v) => set("scoring", { ...config.scoring, win: v ?? 0 })} error={!!errors.scoring} suffix="pts" />
                    <NumField label="Empate" value={config.scoring.draw} disabled={dis("scoring")} onChange={(v) => set("scoring", { ...config.scoring, draw: v ?? 0 })} error={!!errors.scoring} suffix="pts" />
                    <NumField label="Derrota" value={config.scoring.loss} disabled={dis("scoring")} onChange={(v) => set("scoring", { ...config.scoring, loss: v ?? 0 })} error={!!errors.scoring} suffix="pts" />
                  </Stack>
                )}
                {errors.scoring && <Typography color="error" variant="caption">{errors.scoring}</Typography>}
              </Section>

              {/* Rondas y corte */}
              <Section icon={<AccountTreeRounded />} title={isSwiss ? "Rondas y corte" : "Bracket y siembra"}>
                {isSwiss && (
                  <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 2 }}>
                    <Box>
                      <Stack direction="row" spacing={1.5} alignItems="center">
                        <FormControlLabel
                          control={<Switch checked={config.rounds === null} disabled={dis("rounds")} onChange={(e) => set("rounds", e.target.checked ? null : suggestedRounds(Math.max(players, 8)))} />}
                          label="Rondas automáticas"
                        />
                        {config.rounds !== null && <NumField label="Rondas" value={config.rounds} disabled={dis("rounds")} onChange={(v) => set("rounds", v)} error={!!errors.rounds} width={110} />}
                      </Stack>
                      <Stack direction="row" spacing={0.75} alignItems="center" sx={{ mt: 0.5, color: "text.secondary" }}>
                        <Typography variant="body2">
                          {players > 0 ? `Automático: ${suggestedRounds(players)} rondas para ${players} jugadores` : "Se calculan al iniciar según los jugadores"}
                        </Typography>
                        <Tooltip
                          title={
                            <Box sx={{ p: 0.5 }}>
                              <Typography variant="caption" fontWeight={700}>Rondas sugeridas (Konami)</Typography>
                              {ROUNDS_TABLE.map(([r, n]) => (
                                <Stack key={r} direction="row" justifyContent="space-between" spacing={3}>
                                  <span>{r} jugadores</span>
                                  <b>{n}</b>
                                </Stack>
                              ))}
                            </Box>
                          }
                        >
                          <InfoOutlined fontSize="small" />
                        </Tooltip>
                      </Stack>
                      {errors.rounds && <Typography color="error" variant="caption">{errors.rounds}</Typography>}
                    </Box>
                    {format === "SWISS_TOP" && (
                      <Stack direction="row" spacing={2} alignItems="flex-start">
                        <TextField select label="Top cut" value={config.topCut ?? "auto"} disabled={dis("topCut")} onChange={(e) => set("topCut", e.target.value === "auto" ? null : Number(e.target.value))} helperText="Automático: según jugadores al terminar el suizo">
                          <MenuItem value="auto">Automático</MenuItem>
                          {[2, 4, 8, 16, 32].map((n) => (
                            <MenuItem key={n} value={n}>
                              Top {n}
                            </MenuItem>
                          ))}
                        </TextField>
                        <FormControlLabel control={<Switch checked={config.thirdPlaceMatch} disabled={dis("thirdPlaceMatch")} onChange={(e) => set("thirdPlaceMatch", e.target.checked)} />} label="3.er lugar" sx={{ mt: 1, flexShrink: 0 }} />
                      </Stack>
                    )}
                  </Box>
                )}
                {isElim && (
                  <Stack direction="row" spacing={3} alignItems="center" flexWrap="wrap" useFlexGap>
                    <Box>
                      <Label>Siembra</Label>
                      <ToggleButtonGroup exclusive size="small" value={config.seeding} disabled={dis("seeding")} onChange={(_, v) => v && set("seeding", v)}>
                        <ToggleButton value="RANDOM" sx={{ px: 2 }}>Aleatoria</ToggleButton>
                        <ToggleButton value="MANUAL" sx={{ px: 2 }}>Manual al iniciar</ToggleButton>
                      </ToggleButtonGroup>
                    </Box>
                    {format === "SINGLE_ELIM" && <FormControlLabel control={<Switch checked={config.thirdPlaceMatch} disabled={dis("thirdPlaceMatch")} onChange={(e) => set("thirdPlaceMatch", e.target.checked)} />} label="Partido por el 3.er lugar" />}
                    {format === "DOUBLE_ELIM" && <FormControlLabel control={<Switch checked={config.grandFinalReset} disabled={dis("grandFinalReset")} onChange={(e) => set("grandFinalReset", e.target.checked)} />} label="Reset de la gran final" />}
                  </Stack>
                )}
                {format === "ROUND_ROBIN" && <Typography color="text.secondary">Cada jugador enfrenta a todos una vez: las rondas salen del número de inscritos (n − 1, o n si son impares).</Typography>}
              </Section>

              {/* Desempates */}
              {!isElim && (
                <Section icon={<BalanceRounded />} title="Desempates">
                  <Stack direction="row" spacing={2} alignItems="flex-start">
                    <TextField
                      select
                      label="Preset"
                      value={config.tiebreakPreset}
                      disabled={dis("tiebreakPreset")}
                      sx={{ maxWidth: 220 }}
                      onChange={(e) => {
                        const p = e.target.value as TournamentConfig["tiebreakPreset"];
                        setConfig((c) => (c ? { ...c, tiebreakPreset: p, tiebreak: p === "CUSTOM" ? c.tiebreak : presetTiebreak(p, game?.mwFloor ?? null, game?.mwCap ?? null) } : c));
                      }}
                    >
                      {(Object.keys(PRESET_NAMES) as TournamentConfig["tiebreakPreset"][]).map((p) => (
                        <MenuItem key={p} value={p}>
                          {PRESET_NAMES[p]}
                        </MenuItem>
                      ))}
                    </TextField>
                    <PctField label="Piso MW%" value={config.tiebreak.mwFloor} disabled={dis("tiebreak") || config.tiebreakPreset !== "CUSTOM"} onChange={(v) => set("tiebreak", { ...config.tiebreak, mwFloor: v })} />
                    <PctField label="Tope MW%" value={config.tiebreak.mwCap} disabled={dis("tiebreak") || config.tiebreakPreset !== "CUSTOM"} onChange={(v) => set("tiebreak", { ...config.tiebreak, mwCap: v })} />
                  </Stack>
                  <TiebreakOrder
                    order={config.tiebreak.order}
                    editable={config.tiebreakPreset === "CUSTOM" && !dis("tiebreak")}
                    onChange={(order) => set("tiebreak", { ...config.tiebreak, order })}
                  />
                  {errors.tiebreak && <Typography color="error" variant="caption">{errors.tiebreak}</Typography>}
                </Section>
              )}

              {/* Inscripción */}
              <Section icon={<HowToRegRounded />} title="Inscripción">
                <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0,1fr))", gap: 2 }}>
                  <NumField label="Costo de inscripción" value={config.entryFee} decimals disabled={dis("entryFee")} onChange={(v) => set("entryFee", v ?? 0)} error={!!errors.entryFee} helper={errors.entryFee ?? "0 = gratis"} suffix={currencySymbol()} />
                  <NumField label="Cupo máximo" value={config.maxPlayers} disabled={dis("maxPlayers")} onChange={(v) => set("maxPlayers", v)} error={!!errors.maxPlayers} helper={errors.maxPlayers ?? "Vacío = sin límite"} />
                  <TextField select label="Registro de mazo" value={config.decklist} disabled={dis("decklist")} onChange={(e) => set("decklist", e.target.value as TournamentConfig["decklist"])} helperText=" ">
                    <MenuItem value="NONE">No registrar</MenuItem>
                    <MenuItem value="ARCHETYPE">Arquetipo</MenuItem>
                    <MenuItem value="LIST">Lista completa</MenuItem>
                  </TextField>
                </Box>
                {isSwiss && (
                  <Stack direction="row" spacing={2} alignItems="center">
                    <FormControlLabel control={<Switch checked={config.lateRegistration} disabled={dis("lateRegistration")} onChange={(e) => set("lateRegistration", e.target.checked)} />} label="Inscripción tardía" />
                    {config.lateRegistration && (
                      <NumField label="Hasta la ronda" value={config.lateRegistrationUntilRound} disabled={dis("lateRegistrationUntilRound")} onChange={(v) => set("lateRegistrationUntilRound", v)} width={150} helper="Vacío = cualquiera" error={!!errors.lateRegistrationUntilRound} />
                    )}
                  </Stack>
                )}
                <FormControlLabel
                  control={<Switch checked={!!config.selfReport} disabled={dis("selfReport")} onChange={(e) => set("selfReport", e.target.checked)} />}
                  label={
                    <span>
                      Los jugadores pueden reportar resultados
                      <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block" }}>
                        Desde su celular en el portal del jugador; el staff confirma cada resultado con un clic.
                      </Typography>
                    </span>
                  }
                />
                {config.selfReport && (
                  <FormControlLabel
                    sx={{ ml: 4 }}
                    control={<Switch checked={!!config.selfReportAutoApply} disabled={dis("selfReportAutoApply")} onChange={(e) => set("selfReportAutoApply", e.target.checked)} />}
                    label={
                      <span>
                        Aplicar automáticamente si ambos coinciden
                        <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block" }}>
                          Más rápido, pero la app no puede comprobar quién envía cada reporte. Si no coinciden, siempre decide el staff.
                        </Typography>
                      </span>
                    }
                  />
                )}
              </Section>

              {/* Ranking */}
              <Section icon={<LeaderboardRounded />} title="Ranking">
                <Stack direction="row" spacing={2} alignItems="flex-start">
                  <FormControlLabel
                    control={<Switch checked={config.countsForRanking} disabled={dis("countsForRanking")} onChange={(e) => set("countsForRanking", e.target.checked)} />}
                    label="Cuenta para el ranking"
                    sx={{ minWidth: 240, mt: 1 }}
                  />
                  <NumField
                    label="Multiplicador de puntos"
                    value={config.pointsMultiplier}
                    decimals
                    disabled={dis("pointsMultiplier") || !config.countsForRanking}
                    onChange={(v) => set("pointsMultiplier", v ?? 0)}
                    error={!!errors.pointsMultiplier}
                    helper={errors.pointsMultiplier ?? "De 0.5 a 5 · 2 = puntos dobles"}
                    suffix="×"
                    width={250}
                  />
                </Stack>
                <ApplicableTableLine gameId={gameId} date={scheduleIso} counts={config.countsForRanking} multiplier={config.pointsMultiplier} usedTableId={detail.data?.tournament.pointsTableId ?? null} />
              </Section>

              {/* Premios */}
              <Section icon={<EmojiEventsRounded />} title="Premios" action={<Typography sx={{ fontFamily: DISPLAY, fontWeight: 700 }}>Total: {formatCredits(prizeTotal(config.prizes))}</Typography>}>
                <PrizesEditor prizes={config.prizes} disabled={dis("prizes")} onChange={(p) => set("prizes", p)} />
                {errors.prizes && <Typography color="error" variant="caption">{errors.prizes}</Typography>}
              </Section>
            </>
          ) : (
            <Skeleton variant="rounded" height={400} />
          )}

          <Section icon={<NotesRounded />} title="Notas">
            <TextField multiline minRows={2} value={notes} disabled={locked} onChange={(e) => setNotes(e.target.value)} placeholder="Premios en producto, reglas especiales…" />
          </Section>
        </Stack>

        {/* Resumen */}
        <Card sx={{ position: "sticky", top: 0 }}>
          <CardContent sx={{ p: 2.5 }}>
            <Typography variant="overline" color="secondary">
              Resumen
            </Typography>
            <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 0.5 }}>
              {game && <GameDot color={game.color} />}
              <Typography variant="h6" sx={{ lineHeight: 1.2 }}>
                {name || "Sin nombre"}
              </Typography>
            </Stack>
            <Stack spacing={0.75} sx={{ mt: 1.5, color: "text.secondary", fontSize: 14 }}>
              <SumRow k="Formato" v={FORMAT_META[format].label} />
              {config && <SumRow k="Partidas" v={`Mejor de ${config.bestOf}${config.roundMinutes ? ` · ${config.roundMinutes} min` : " · sin tiempo"}`} />}
              {config && isSwiss && <SumRow k="Rondas" v={config.rounds ?? "Automático"} />}
              {config && format === "SWISS_TOP" && <SumRow k="Top cut" v={config.topCut ? `Top ${config.topCut}` : "Automático"} />}
              {config && <SumRow k="Inscripción" v={config.entryFee > 0 ? formatMoney(config.entryFee) : "Gratis"} />}
              {config && <SumRow k="Cupo" v={config.maxPlayers ?? "Sin límite"} />}
              {config && <SumRow k="Premios" v={formatCredits(prizeTotal(config.prizes))} />}
              {config && <SumRow k="Ranking" v={config.countsForRanking ? (config.pointsMultiplier !== 1 ? `Cuenta · ×${config.pointsMultiplier}` : "Cuenta") : "No cuenta"} />}
            </Stack>
            <Divider sx={{ my: 2 }} />
            {mutation.error && <ApiErrorAlert error={mutation.error} sx={{ mb: 1.5 }} />}
            {tried && !valid && (
              <Alert severity="warning" sx={{ mb: 1.5 }}>
                Revisa los campos marcados.
              </Alert>
            )}
            <Stack spacing={1}>
              <Button variant="contained" size="large" onClick={submit} loading={mutation.isPending} disabled={locked || !config}>
                {editId ? "Guardar cambios" : seriesCount > 1 ? `Crear ${seriesCount} torneos` : "Crear torneo"}
              </Button>
              <Button variant="outlined" color="secondary" startIcon={<BookmarkAddRounded />} disabled={!config || !gameId} onClick={() => setSaveTpl(true)}>
                Guardar como plantilla
              </Button>
            </Stack>
          </CardContent>
        </Card>
      </Box>
      {saveTpl && config && gameId && <SaveTemplateDialog gameId={gameId} config={{ ...config, format }} defaultName={`${game?.name ?? ""} ${FORMAT_META[format].label}`} onClose={() => setSaveTpl(false)} />}
    </>
  );
}


function SaveTemplateDialog({ gameId, config, defaultName, onClose }: { gameId: number; config: TournamentConfig; defaultName: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(defaultName);
  const m = useMutation({
    mutationFn: () => tournamentsApi.createTemplate({ name: name.trim(), gameId, config }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: tqk.templates });
      toast({ message: "Plantilla guardada" });
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Guardar como plantilla</DialogTitle>
      <DialogContent>
        <TextField autoFocus label="Nombre de la plantilla" value={name} onChange={(e) => setName(e.target.value)} sx={{ mt: 1 }} onKeyDown={(e) => e.key === "Enter" && name.trim() && m.mutate()} />
        {m.error && <ApiErrorAlert error={m.error} sx={{ mt: 2 }} />}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose}>
          Cancelar
        </Button>
        <Button variant="contained" disabled={!name.trim()} loading={m.isPending} onClick={() => m.mutate()}>
          Guardar
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Piezas del formulario
// ---------------------------------------------------------------------------

/** Las configs guardadas antes de la fase 5 no traen `countsForRanking` (true por defecto). */
function withRankingDefaults(c: TournamentConfig): TournamentConfig {
  return { ...c, countsForRanking: c.countsForRanking ?? true, pointsMultiplier: c.pointsMultiplier ?? 1, selfReport: c.selfReport ?? false, selfReportAutoApply: c.selfReportAutoApply ?? false };
}

/** Línea informativa con la tabla de puntos que se aplicará (/points-tables/applicable). */
function ApplicableTableLine({ gameId, date, counts, multiplier, usedTableId }: { gameId: number | null; date: string | null; counts: boolean; multiplier: number; usedTableId: number | null }) {
  const day = date ? localDate(new Date(date)) : null;
  const q = useQuery({
    queryKey: rqk.applicable(gameId ?? 0, day ?? ""),
    queryFn: () => rankingApi.applicableTable(gameId!, day!),
    enabled: counts && !!gameId && !!day,
    staleTime: 60_000,
  });
  let text: ReactNode;
  if (!counts) text = "Este torneo no dará puntos de ranking.";
  else if (q.isLoading) text = <Skeleton width={380} />;
  else if (q.error) text = q.error instanceof ApiError && q.error.status === 404 ? "Sin tabla de puntos aplicable: este torneo no dará puntos hasta que se cree una." : `No se pudo consultar la tabla de puntos: ${errorMessage(q.error)}`;
  else if (q.data) {
    const t = q.data;
    text = (
      <>
        Se aplicará la tabla <b>{t.gameName ?? "general"}</b> vigente desde el {formatDay(t.effectiveFrom)}: {rulesSummary(t.rules)}
        {multiplier !== 1 && multiplier > 0 && <b> · todo ×{multiplier}</b>}.
        {usedTableId !== null && usedTableId !== t.id && " (Los puntos ya calculados usaron otra versión.)"}
      </>
    );
  } else text = "Elige el juego y la fecha para ver la tabla de puntos.";
  return (
    <Stack direction="row" spacing={1} alignItems="flex-start" sx={{ p: 1.25, borderRadius: "12px", background: alpha("#2FA3E6", 0.07), border: `1px solid ${alpha("#2FA3E6", 0.2)}`, color: "text.secondary" }}>
      <InfoOutlined fontSize="small" sx={{ color: "secondary.main", mt: 0.25 }} />
      <Typography variant="body2" component="div" sx={{ flex: 1 }}>
        {text}
      </Typography>
    </Stack>
  );
}

const formatDay = (s: string) => parseLocalDate(s).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });

function Section({ icon, title, children, action }: { icon: ReactNode; title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <Card>
      <CardContent sx={{ p: 2.5, "&:last-child": { pb: 2.5 } }}>
        <Stack direction="row" spacing={1.25} alignItems="center" sx={{ mb: 2 }}>
          <Box sx={{ color: "secondary.main", display: "flex" }}>{icon}</Box>
          <Typography variant="h6" sx={{ flex: 1 }}>
            {title}
          </Typography>
          {action}
        </Stack>
        <Stack spacing={1.5}>{children}</Stack>
      </CardContent>
    </Card>
  );
}

function Label({ children }: { children: ReactNode }) {
  return (
    <Typography variant="overline" color="text.secondary" sx={{ display: "block", mb: 0.75, lineHeight: 1.5 }}>
      {children}
    </Typography>
  );
}

function SumRow({ k, v }: { k: string; v: ReactNode }) {
  return (
    <Stack direction="row" justifyContent="space-between" spacing={1}>
      <span>{k}</span>
      <Box component="span" sx={{ color: "text.primary", fontWeight: 600, textAlign: "right" }}>
        {v}
      </Box>
    </Stack>
  );
}

function GameCard({ game, selected, disabled, onClick }: { game: Game; selected: boolean; disabled?: boolean; onClick: () => void }) {
  const c = game.color;
  return (
    <ButtonBase
      disabled={disabled}
      onClick={onClick}
      sx={{
        p: 1.5,
        borderRadius: "12px",
        justifyContent: "flex-start",
        gap: 1.25,
        border: `2px solid ${selected ? c : alpha(c, 0.25)}`,
        background: selected ? `linear-gradient(140deg, ${alpha(c, 0.3)}, ${alpha(c, 0.06)})` : alpha(c, 0.05),
        boxShadow: selected ? `0 10px 26px -14px ${c}` : "none",
        opacity: disabled && !selected ? 0.4 : 1,
        transition: "all .15s ease",
      }}
    >
      <GameDot color={c} size={12} />
      <Box sx={{ textAlign: "left" }}>
        <Typography fontWeight={700} sx={{ fontFamily: DISPLAY, lineHeight: 1.1 }}>
          {game.name}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {PRESET_NAMES[game.tiebreakerPreset]}
        </Typography>
      </Box>
    </ButtonBase>
  );
}

function FormatCard({ format, selected, disabled, onClick }: { format: TournamentFormat; selected: boolean; disabled?: boolean; onClick: () => void }) {
  const m = FORMAT_META[format];
  return (
    <ButtonBase
      disabled={disabled}
      onClick={onClick}
      sx={{
        p: 1.25,
        borderRadius: "12px",
        flexDirection: "column",
        alignItems: "flex-start",
        textAlign: "left",
        height: "100%",
        border: `2px solid ${selected ? m.color : alpha("#fff", 0.08)}`,
        background: selected ? `linear-gradient(160deg, ${alpha(m.color, 0.24)}, ${alpha(m.color, 0.04)})` : alpha("#000", 0.15),
        opacity: disabled && !selected ? 0.4 : 1,
      }}
    >
      <Typography fontWeight={700} sx={{ color: selected ? m.color : "text.primary", lineHeight: 1.15, mb: 0.5, fontSize: 14 }}>
        {m.label}
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.3, fontSize: 11.5 }}>
        {m.description}
      </Typography>
    </ButtonBase>
  );
}

function BestOfField({ label, value, disabled, onChange }: { label: string; value: BestOf; disabled?: boolean; onChange: (v: BestOf) => void }) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 0.5 }}>
        {label}
      </Typography>
      <ToggleButtonGroup exclusive fullWidth size="small" value={value} disabled={disabled} onChange={(_, v) => v && onChange(v)}>
        {[1, 3, 5].map((n) => (
          <ToggleButton key={n} value={n} sx={{ fontWeight: 700, fontFamily: DISPLAY }}>
            BO{n}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </Box>
  );
}

function NumField({ label, value, onChange, disabled, error, helper, suffix, width, decimals }: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  disabled?: boolean;
  error?: boolean;
  helper?: string;
  suffix?: string;
  width?: number;
  decimals?: boolean;
}) {
  const [text, setText] = useState(value === null ? "" : String(value));
  useEffect(() => {
    const cur = text === "" ? null : Number(text);
    if (cur !== value) setText(value === null ? "" : String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <TextField
      label={label}
      value={text}
      disabled={disabled}
      error={error}
      helperText={helper}
      sx={width ? { width, flexShrink: 0 } : undefined}
      onChange={(e) => {
        const raw = e.target.value.replace(decimals ? /[^\d.]/g : /[^\d]/g, "");
        setText(raw);
        onChange(raw === "" ? null : Number(raw));
      }}
      slotProps={{ htmlInput: { inputMode: decimals ? "decimal" : "numeric" }, input: suffix ? { endAdornment: <InputAdornment position="end">{suffix}</InputAdornment> } : undefined }}
    />
  );
}

function MinutesField({ label, value, onChange, disabled, error }: { label: string; value: number | null; onChange: (v: number | null) => void; disabled?: boolean; error?: string }) {
  return (
    <Box>
      <NumField label={label} value={value} onChange={onChange} disabled={disabled || value === null} error={!!error} helper={error} suffix="min" />
      <FormControlLabel
        sx={{ mt: 0.25 }}
        control={<Switch size="small" checked={value === null} disabled={disabled} onChange={(e) => onChange(e.target.checked ? null : 30)} />}
        label={<Typography variant="caption">Sin tiempo</Typography>}
      />
    </Box>
  );
}

function PctField({ label, value, onChange, disabled }: { label: string; value: number | null; onChange: (v: number | null) => void; disabled?: boolean }) {
  return (
    <NumField
      label={label}
      value={value === null ? null : Math.round(value * 100)}
      onChange={(v) => onChange(v === null ? null : Math.min(100, v) / 100)}
      disabled={disabled}
      suffix="%"
      width={130}
      helper="Vacío = sin"
    />
  );
}

/** Orden de desempates: chips arrastrables si el preset es personalizado. */
function TiebreakOrder({ order, editable, onChange }: { order: Tiebreaker[]; editable: boolean; onChange: (o: Tiebreaker[]) => void }) {
  const [drag, setDrag] = useState<number | null>(null);
  const available = TIEBREAKERS.filter((t) => !order.includes(t));
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">
        Orden: puntos y después{editable ? " (arrastra para reordenar)" : ""}
      </Typography>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mt: 0.75 }}>
        <Chip label="Puntos" color="secondary" />
        {order.map((t, i) => (
          <Tooltip key={t} title={TIEBREAKER_META[t].name}>
            <Chip
              label={`${i + 1}. ${TIEBREAKER_META[t].label}`}
              icon={editable ? <DragIndicatorRounded /> : undefined}
              onDelete={editable ? () => onChange(order.filter((x) => x !== t)) : undefined}
              draggable={editable}
              onDragStart={() => setDrag(i)}
              onDragOver={(e) => editable && e.preventDefault()}
              onDrop={() => {
                if (drag === null || drag === i) return;
                const n = [...order];
                const [x] = n.splice(drag, 1);
                n.splice(i, 0, x);
                onChange(n);
                setDrag(null);
              }}
              variant="outlined"
              sx={{ cursor: editable ? "grab" : "default", fontWeight: 700 }}
            />
          </Tooltip>
        ))}
        {editable &&
          available.map((t) => (
            <Chip key={t} label={TIEBREAKER_META[t].label} icon={<AddRounded />} onClick={() => onChange([...order, t])} sx={{ opacity: 0.6 }} variant="outlined" />
          ))}
      </Stack>
    </Box>
  );
}

function PrizesEditor({ prizes, onChange, disabled }: { prizes: TournamentConfig["prizes"]; onChange: (p: TournamentConfig["prizes"]) => void; disabled?: boolean }) {
  const add = () => {
    const last = prizes[prizes.length - 1];
    const from = last ? last.to + 1 : 1;
    onChange([...prizes, { from, to: from, credits: last ? Math.max(10, Math.round(last.credits / 2)) : 300 }]);
  };
  const upd = (i: number, k: "from" | "to" | "credits", v: number | null) => onChange(prizes.map((p, j) => (j === i ? { ...p, [k]: v ?? 0 } : p)));
  return (
    <Stack spacing={1}>
      {prizes.length === 0 && <Typography color="text.secondary">Sin premios en créditos.</Typography>}
      {prizes.map((p, i) => (
        <Stack key={i} direction="row" spacing={1.5} alignItems="center">
          <EmojiEventsRounded sx={{ color: ["#F5C542", "#C9D1DE", "#D98A4E"][i] ?? "text.secondary" }} />
          <NumField label="Del lugar" value={p.from} onChange={(v) => upd(i, "from", v)} disabled={disabled} width={110} />
          <NumField label="Al lugar" value={p.to} onChange={(v) => upd(i, "to", v)} disabled={disabled} width={110} />
          <NumField label="Créditos c/u" value={p.credits} decimals onChange={(v) => upd(i, "credits", v)} disabled={disabled} suffix="cr" width={160} />
          <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
            {p.to >= p.from ? `${p.to - p.from + 1} × ${formatCredits(p.credits)} = ${formatCredits((p.to - p.from + 1) * p.credits)}` : ""}
          </Typography>
          <IconButton disabled={disabled} onClick={() => onChange(prizes.filter((_, j) => j !== i))}>
            <DeleteOutlineRounded />
          </IconButton>
        </Stack>
      ))}
      <Box>
        <Button startIcon={<AddRounded />} color="secondary" onClick={add} disabled={disabled}>
          Agregar rango
        </Button>
      </Box>
    </Stack>
  );
}

/** Torneos de una serie semanal: del día `first` hasta `until` (inclusive), cada 7 días. */
function weeklyCount(first: string, until: string): number {
  if (!isValidLocalDate(first) || !isValidLocalDate(until)) return 0;
  const days = Math.round((parseLocalDate(until).getTime() - parseLocalDate(first).getTime()) / 86400_000);
  return days < 0 ? 0 : Math.floor(days / 7) + 1;
}
