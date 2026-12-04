import type { BackupKind, Role, TiebreakerPreset } from "../api/types";

const LOCALE = "es-MX";

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" });
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(LOCALE, { dateStyle: "medium" });
}

const rtf = new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto" });

export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return "nunca";
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return "hace un momento";
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), "day");
  return formatDate(iso);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const ROLE_LABEL: Record<Role, string> = {
  ADMIN: "Administrador",
  STAFF: "Staff",
  PANTALLA: "Pantalla",
};

export const BACKUP_KIND_LABEL: Record<BackupKind, string> = {
  AUTO: "Automático",
  MANUAL: "Manual",
  PRE_RESTORE: "Pre-restauración",
};

export const PRESET_LABEL: Record<TiebreakerPreset, { name: string; detail: string }> = {
  BANDAI: { name: "Bandai", detail: "Puntos · OMW% · OOMW% · Directo" },
  POKEMON: { name: "Pokémon (Play! Pokémon)", detail: "Puntos · OMW% · OOMW% · Directo" },
  KONAMI: { name: "Konami", detail: "Puntos · OMW · OOMW (sin piso)" },
  MAGIC: { name: "Magic (Wizards)", detail: "Puntos · OMW% · GW% · OGW%" },
  CUSTOM: { name: "Personalizado", detail: "Reglas definidas por la tienda" },
};

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

const AVATAR_COLORS = ["#D23C46", "#2FA3E6", "#F28C28", "#8E44AD", "#3DD68C", "#E84393", "#00B8A9", "#F5B94A"];

export function avatarColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function greeting(date = new Date()): string {
  const h = date.getHours();
  if (h < 12) return "Buenos días";
  if (h < 19) return "Buenas tardes";
  return "Buenas noches";
}

/** Minúsculas y sin acentos, para filtrar en el cliente igual que el servidor. */
export function normalizeSearch(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
