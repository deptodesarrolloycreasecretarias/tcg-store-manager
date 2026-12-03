import { useEffect, useRef, useState } from "react";
import { Box, Button, IconButton, Stack, Tooltip, Typography, alpha } from "@mui/material";
import PlayArrowRounded from "@mui/icons-material/PlayArrowRounded";
import PauseRounded from "@mui/icons-material/PauseRounded";
import RestartAltRounded from "@mui/icons-material/RestartAltRounded";
import VolumeUpRounded from "@mui/icons-material/VolumeUpRounded";
import VolumeOffRounded from "@mui/icons-material/VolumeOffRounded";
import TimerOffRounded from "@mui/icons-material/TimerOffRounded";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { errorMessage } from "../../api/client";
import { tournamentsApi, tqk, type Phase, type RoundView, type TimerAction, type TimerState, type TournamentDetail } from "../../api/tournaments";
import { useToast } from "../../components/Toast";
import { isMuted, playAlarm, playWarning, setMuted, unlockAudio } from "../../utils/sound";
import { DISPLAY, useTournament } from "./common";

export function formatClock(sec: number): string {
  const neg = sec < 0;
  const s = Math.abs(neg ? Math.floor(sec) : Math.ceil(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const body = h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
  return neg ? `+${body}` : body;
}

/** Segundos restantes (puede ser negativo), actualizados cada 250 ms. */
export function useRemaining(timer: Pick<TimerState, "running" | "endsAt" | "remainingSec"> | null, offsetMs: number): number | null {
  const calc = () => {
    if (!timer) return null;
    if (timer.running && timer.endsAt) return (Date.parse(timer.endsAt) - (Date.now() + offsetMs)) / 1000;
    return timer.remainingSec;
  };
  const [value, setValue] = useState(calc);
  useEffect(() => {
    setValue(calc());
    if (!timer?.running) return;
    const h = window.setInterval(() => setValue(calc()), 250);
    return () => window.clearInterval(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timer?.running, timer?.endsAt, timer?.remainingSec, offsetMs]);
  return value;
}

/** Aviso a los 5 minutos y alarma al llegar a 0 (solo al cruzar el umbral mientras corre). */
export function useTimerAlarms(remaining: number | null, running: boolean, enabled = true) {
  const prev = useRef<number | null>(null);
  useEffect(() => {
    const p = prev.current;
    prev.current = remaining;
    if (!enabled || !running || remaining === null || p === null || isMuted()) return;
    if (p > 300 && remaining <= 300 && remaining > 0) playWarning();
    if (p > 0 && remaining <= 0) playAlarm();
  }, [remaining, running, enabled]);
}

export function TimerDigits({ remaining, size = 44, running }: { remaining: number | null; size?: number | string; running: boolean }) {
  const over = remaining !== null && remaining < 0;
  const warn = remaining !== null && remaining >= 0 && remaining <= 300;
  const color = remaining === null ? "text.secondary" : over ? "#FF5C6A" : warn ? "#F5B94A" : "text.primary";
  return (
    <Typography
      component="div"
      sx={{
        fontFamily: DISPLAY,
        fontWeight: 700,
        fontSize: size,
        lineHeight: 1,
        letterSpacing: "0.02em",
        fontVariantNumeric: "tabular-nums",
        color,
        textShadow: over ? "0 0 24px rgba(255,92,106,.55)" : warn ? "0 0 20px rgba(245,185,74,.4)" : "none",
        opacity: running || remaining === null ? 1 : 0.75,
        animation: over && running ? "gg-twinkle .8s ease-in-out infinite alternate" : "none",
        whiteSpace: "nowrap",
      }}
    >
      {remaining === null ? "--:--" : formatClock(remaining)}
    </Typography>
  );
}

function MuteButton() {
  const [muted, setM] = useState(isMuted);
  return (
    <Tooltip title={muted ? "Activar sonido" : "Silenciar alarma"}>
      <IconButton
        size="small"
        onClick={() => {
          setMuted(!muted);
          setM(!muted);
          unlockAudio();
        }}
        sx={{ color: muted ? "text.disabled" : "text.secondary" }}
      >
        {muted ? <VolumeOffRounded fontSize="small" /> : <VolumeUpRounded fontSize="small" />}
      </IconButton>
    </Tooltip>
  );
}

type Controls = {
  running: boolean;
  started: boolean;
  busy?: boolean;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onAdd: (sec: number) => void;
  onReset: () => void;
};

/** Reloj compacto con botones grandes (encabezado de la mesa de control). */
export function TimerPanel({ remaining, label, controls }: { remaining: number | null; label: string; controls: Controls }) {
  const over = remaining !== null && remaining < 0;
  const { running, started, busy } = controls;
  const btn = { minWidth: 0, minHeight: 36, px: 1.25, fontWeight: 700 } as const;
  return (
    <Stack
      direction="row"
      alignItems="center"
      spacing={1.25}
      sx={(t) => ({
        px: 1.5,
        py: 0.75,
        borderRadius: "14px",
        border: `1px solid ${alpha(over ? t.palette.error.main : "#fff", over ? 0.5 : 0.09)}`,
        background: over ? alpha(t.palette.error.main, 0.1) : alpha("#000", 0.25),
      })}
    >
      <Box sx={{ minWidth: 112, textAlign: "center" }}>
        <Typography variant="caption" color={over ? "error" : "text.secondary"} sx={{ display: "block", lineHeight: 1.1, fontWeight: 600 }}>
          {over ? "Tiempo extra" : label}
        </Typography>
        <TimerDigits remaining={remaining} running={running} size={34} />
      </Box>
      <Stack direction="row" spacing={0.5} alignItems="center">
        {!running ? (
          <Button
            variant="contained"
            color="success"
            sx={{ ...btn, color: "#0B0D12", px: 1.5 }}
            disabled={busy}
            onClick={() => {
              unlockAudio();
              if (started) controls.onResume();
              else controls.onStart();
            }}
            startIcon={<PlayArrowRounded />}
          >
            {started ? "Reanudar" : "Iniciar"}
          </Button>
        ) : (
          <Button variant="contained" color="warning" sx={{ ...btn, color: "#0B0D12", px: 1.5 }} disabled={busy} onClick={controls.onPause} startIcon={<PauseRounded />}>
            Pausar
          </Button>
        )}
        <Button variant="outlined" color="inherit" sx={{ ...btn, borderColor: alpha("#fff", 0.18) }} disabled={busy} onClick={() => controls.onAdd(60)}>
          +1
        </Button>
        <Button variant="outlined" color="inherit" sx={{ ...btn, borderColor: alpha("#fff", 0.18) }} disabled={busy} onClick={() => controls.onAdd(300)}>
          +5
        </Button>
        <Tooltip title="Reiniciar a la duración original">
          <span>
            <IconButton size="small" disabled={busy} onClick={controls.onReset}>
              <RestartAltRounded fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <MuteButton />
      </Stack>
    </Stack>
  );
}

/** Temporizador del servidor para una ronda del suizo/RR. */
export function ServerTimer({ tournamentId, round }: { tournamentId: number; round: RoundView }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useTournament(tournamentId);
  const offset = q.data ? Date.parse(q.data.serverNow) - q.dataUpdatedAt : 0;
  const timer = round.timer;
  const remaining = useRemaining(timer, offset);
  useTimerAlarms(remaining, !!timer?.running);

  const m = useMutation({
    mutationFn: (v: { action: TimerAction; seconds?: number }) => tournamentsApi.timer(tournamentId, round.id, v.action, v.seconds),
    onSuccess: (rv) => {
      qc.setQueryData<TournamentDetail>(tqk.detail(tournamentId), (d) =>
        d
          ? {
              ...d,
              serverNow: new Date(Date.now() + offset).toISOString(),
              phases: d.phases.map((p) => (p.rounds ? { ...p, rounds: p.rounds.map((r) => (r.id === rv.id ? rv : r)) } : p)),
            }
          : d,
      );
    },
    onError: (e) => toast({ severity: "error", message: errorMessage(e) }),
  });

  if (!timer)
    return (
      <Stack direction="row" spacing={1} alignItems="center" sx={{ color: "text.secondary", px: 1.5 }}>
        <TimerOffRounded fontSize="small" />
        <Typography variant="body2">Ronda sin tiempo</Typography>
      </Stack>
    );
  const started = timer.running || timer.remainingSec !== timer.durationSec;
  return (
    <TimerPanel
      remaining={remaining}
      label={`Ronda ${round.number}`}
      controls={{
        running: timer.running,
        started,
        busy: m.isPending,
        onStart: () => m.mutate({ action: "START" }),
        onPause: () => m.mutate({ action: "PAUSE" }),
        onResume: () => m.mutate({ action: "RESUME" }),
        onAdd: (s) => m.mutate({ action: "ADD", seconds: s }),
        onReset: () => m.mutate({ action: "RESET" }),
      }}
    />
  );
}

// ---------------------------------------------------------------------------
// Fase 6: temporizador del servidor para las fases de eliminación (top cut / eliminación)
// ---------------------------------------------------------------------------

export function PhaseTimer({ tournamentId, phase, label }: { tournamentId: number; phase: Phase; label: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useTournament(tournamentId);
  const offset = q.data ? Date.parse(q.data.serverNow) - q.dataUpdatedAt : 0;
  const timer = phase.timer ?? null;
  const remaining = useRemaining(timer, offset);
  useTimerAlarms(remaining, !!timer?.running);

  const m = useMutation({
    mutationFn: (v: { action: TimerAction; seconds?: number }) => tournamentsApi.phaseTimer(tournamentId, phase.id, v.action, v.seconds),
    onSuccess: (ph) => {
      qc.setQueryData<TournamentDetail>(tqk.detail(tournamentId), (d) =>
        d ? { ...d, serverNow: new Date(Date.now() + offset).toISOString(), phases: d.phases.map((p) => (p.id === ph.id ? { ...p, ...ph } : p)) } : d,
      );
    },
    onError: (e) => toast({ severity: "error", message: errorMessage(e) }),
  });

  if (!timer)
    return (
      <Stack direction="row" spacing={1} alignItems="center" sx={{ color: "text.secondary", px: 1.5 }}>
        <TimerOffRounded fontSize="small" />
        <Typography variant="body2">{label} sin tiempo</Typography>
      </Stack>
    );
  const started = timer.running || timer.remainingSec !== timer.durationSec;
  return (
    <TimerPanel
      remaining={remaining}
      label={label}
      controls={{
        running: timer.running,
        started,
        busy: m.isPending,
        onStart: () => m.mutate({ action: "START" }),
        onPause: () => m.mutate({ action: "PAUSE" }),
        onResume: () => m.mutate({ action: "RESUME" }),
        onAdd: (s) => m.mutate({ action: "ADD", seconds: s }),
        onReset: () => m.mutate({ action: "RESET" }),
      }}
    />
  );
}
