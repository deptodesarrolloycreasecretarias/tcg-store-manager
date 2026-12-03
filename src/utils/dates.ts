/** Fecha local en formato YYYY-MM-DD (lo que esperan `from` y `to`). */
export function localDate(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function parseLocalDate(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

export type RangePreset = "today" | "week" | "month" | "lastMonth" | "custom";

export const RANGE_PRESET_LABEL: Record<Exclude<RangePreset, "custom">, string> = {
  today: "Hoy",
  week: "Esta semana",
  month: "Este mes",
  lastMonth: "Mes anterior",
};

/** Rango de fechas locales (inclusivo). La semana empieza en lunes. */
export function presetRange(preset: Exclude<RangePreset, "custom">, now = new Date()): { from: string; to: string } {
  const y = now.getFullYear();
  const m = now.getMonth();
  switch (preset) {
    case "today":
      return { from: localDate(now), to: localDate(now) };
    case "week": {
      const dow = (now.getDay() + 6) % 7; // 0 = lunes
      const start = new Date(y, m, now.getDate() - dow);
      return { from: localDate(start), to: localDate(now) };
    }
    case "month":
      return { from: localDate(new Date(y, m, 1)), to: localDate(now) };
    case "lastMonth":
      return { from: localDate(new Date(y, m - 1, 1)), to: localDate(new Date(y, m, 0)) };
  }
}

const VALID = /^\d{4}-\d{2}-\d{2}$/;
export const isValidLocalDate = (s: string) => VALID.test(s) && !Number.isNaN(parseLocalDate(s).getTime());

/** "lun 24 nov" para ejes de gráficas. */
export function shortDay(s: string): string {
  return parseLocalDate(s).toLocaleDateString("es-MX", { weekday: "short", day: "numeric", month: "short" });
}

/** Hora corta "18:05" de un ISO. */
export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });
}

/** Cumpleaños "12 de marzo" (sin año). */
export function formatBirthday(s: string | null): string {
  if (!s || !isValidLocalDate(s)) return "—";
  return parseLocalDate(s).toLocaleDateString("es-MX", { day: "numeric", month: "long" });
}
