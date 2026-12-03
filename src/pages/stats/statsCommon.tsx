// Fase 7: piezas compartidas de las estadísticas.
import type { ReactNode } from "react";
import { Box, Card, CardContent, Chip, Skeleton, Stack, TextField, Typography, alpha } from "@mui/material";
import { localDate, isValidLocalDate } from "../../utils/dates";
import { DISPLAY, GameDot } from "../tournaments/common";
import { useActiveGames } from "../ranking/RankingWidgets";

// ---------------------------------------------------------------------------
// Piezas compartidas
// ---------------------------------------------------------------------------

/** Paleta de categorías (arquetipos) sobre fondo oscuro. */
export const SERIES_COLORS = ["#2FA3E6", "#D23C46", "#F5C542", "#3DD68C", "#B07CE8", "#F28C28", "#4DD0E1", "#FF7AB6", "#9CCC65", "#8D9BB0"];

export const pct = (v: number, digits = 1) => `${(v * 100).toFixed(digits).replace(/\.0+$/, "")}%`;

export type DateRangeValue = { from: string; to: string };

const daysAgo = (n: number) => localDate(new Date(Date.now() - n * 86400_000));

export const RANGE_PRESETS: { key: string; label: string; range: () => DateRangeValue }[] = [
  { key: "30", label: "30 días", range: () => ({ from: daysAgo(29), to: localDate() }) },
  { key: "90", label: "90 días", range: () => ({ from: daysAgo(89), to: localDate() }) },
  {
    key: "12m",
    label: "12 meses",
    range: () => {
      const n = new Date();
      return { from: localDate(new Date(n.getFullYear(), n.getMonth() - 11, 1)), to: localDate() };
    },
  },
  { key: "year", label: "Este año", range: () => ({ from: `${new Date().getFullYear()}-01-01`, to: localDate() }) },
];

export const rangeValid = (r: DateRangeValue) => isValidLocalDate(r.from) && isValidLocalDate(r.to) && r.from <= r.to;

/** Fechas "Desde/Hasta" con atajos. */
export function RangeControls({ value, onChange, presets }: { value: DateRangeValue; onChange: (r: DateRangeValue) => void; presets: string[] }) {
  const valid = rangeValid(value);
  return (
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
      {RANGE_PRESETS.filter((p) => presets.includes(p.key)).map((p) => {
        const r = p.range();
        const on = r.from === value.from && r.to === value.to;
        return <Chip key={p.key} label={p.label} variant={on ? "filled" : "outlined"} color={on ? "secondary" : "default"} onClick={() => onChange(r)} />;
      })}
      <TextField size="small" type="date" label="Desde" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} error={!valid} slotProps={{ inputLabel: { shrink: true } }} sx={{ width: 160 }} />
      <TextField size="small" type="date" label="Hasta" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} error={!valid} slotProps={{ inputLabel: { shrink: true } }} sx={{ width: 160 }} />
    </Stack>
  );
}

/** Chips de juego. `allowAll` agrega "Todos" (valor null). */
export function GameChips({ value, onChange, allowAll }: { value: number | null; onChange: (id: number | null) => void; allowAll?: boolean }) {
  const games = useActiveGames();
  if (games.isLoading) return <Skeleton width={260} height={36} />;
  return (
    <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap>
      {allowAll && <Chip label="Todos" onClick={() => onChange(null)} color={value === null ? "secondary" : "default"} variant={value === null ? "filled" : "outlined"} />}
      {games.active.map((g) => (
        <Chip
          key={g.id}
          label={g.name}
          icon={<GameDot color={g.color} size={8} />}
          onClick={() => onChange(g.id)}
          variant={value === g.id ? "filled" : "outlined"}
          sx={value === g.id ? { background: alpha(g.color, 0.25), borderColor: g.color, "& .MuiChip-icon": { ml: 1 } } : { "& .MuiChip-icon": { ml: 1 } }}
        />
      ))}
    </Stack>
  );
}

export function Kpi({ label, value, icon, color, hint }: { label: string; value: ReactNode; icon: ReactNode; color: string; hint?: string }) {
  return (
    <Card>
      <CardContent sx={{ p: 1.75, "&:last-child": { pb: 1.75 } }}>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.75 }}>
          <Box sx={{ color, display: "flex", "& svg": { fontSize: 20 } }}>{icon}</Box>
          <Typography variant="body2" color="text.secondary" noWrap>
            {label}
          </Typography>
        </Stack>
        {value === undefined ? (
          <Skeleton width="60%" height={30} />
        ) : (
          <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 26, lineHeight: 1.1 }}>{value}</Typography>
        )}
        <Typography variant="caption" color="text.secondary" noWrap component="div" sx={{ minHeight: 18 }}>
          {hint ?? " "}
        </Typography>
      </CardContent>
    </Card>
  );
}

export const chartSx = {
  "& .MuiChartsGrid-line": { stroke: alpha("#fff", 0.07) },
  "& .MuiChartsAxis-line": { stroke: alpha("#fff", 0.15) },
} as const;
