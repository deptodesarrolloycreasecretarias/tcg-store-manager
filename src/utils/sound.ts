// Sonidos generados con Web Audio API (sin archivos externos).

let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  try {
    if (!ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

/** Llamar en un clic del usuario para que el navegador permita el sonido después. */
export function unlockAudio() {
  audio();
}

function tone(ac: AudioContext, freq: number, start: number, dur: number, gain = 0.25, type: OscillatorType = "sine") {
  const o = ac.createOscillator();
  const g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, start);
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(gain, start + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  o.connect(g).connect(ac.destination);
  o.start(start);
  o.stop(start + dur + 0.05);
}

/** Aviso suave (quedan 5 minutos): dos notas. */
export function playWarning() {
  const ac = audio();
  if (!ac) return;
  const t = ac.currentTime + 0.02;
  tone(ac, 880, t, 0.35, 0.2);
  tone(ac, 1175, t + 0.4, 0.5, 0.2);
}

/** Alarma de tiempo agotado: tres ráfagas de pitidos. */
export function playAlarm() {
  const ac = audio();
  if (!ac) return;
  const t = ac.currentTime + 0.02;
  for (let burst = 0; burst < 3; burst++)
    for (let i = 0; i < 4; i++) tone(ac, i % 2 ? 1320 : 990, t + burst * 1.1 + i * 0.16, 0.13, 0.3, "square");
}

const MUTE_KEY = "gg.timer.muted";
export function isMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}
export function setMuted(v: boolean) {
  try {
    localStorage.setItem(MUTE_KEY, v ? "1" : "0");
  } catch {
    /* ignorar */
  }
}
