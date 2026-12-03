// Piezas compartidas del ranking: podio, tabla, insignia de posición y selector de mes.
import { useState, type CSSProperties } from "react";
import {
  Box,
  Button,
  Chip,
  IconButton,
  ListItemText,
  Menu,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import ChevronLeftRounded from "@mui/icons-material/ChevronLeftRounded";
import ChevronRightRounded from "@mui/icons-material/ChevronRightRounded";
import CalendarMonthRounded from "@mui/icons-material/CalendarMonthRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import WorkspacePremiumRounded from "@mui/icons-material/WorkspacePremiumRounded";
import { useQuery } from "@tanstack/react-query";
import { api, qk } from "../../api/endpoints";
import type { RankingRow } from "../../api/ranking";
import { CustomerAvatar } from "../../components/CustomerAvatar";
import { addMonths, capitalize, currentMonth, formatMonth, formatPoints } from "../../utils/ranking";
import { DISPLAY, MEDAL } from "../tournaments/common";

export const GENERAL_ACCENT = "#2FA3E6";

/** Juegos activos (para pestañas, selectores y colores). */
export function useActiveGames() {
  const q = useQuery({ queryKey: qk.games, queryFn: api.games, staleTime: 5 * 60_000 });
  return { ...q, active: q.data?.filter((g) => g.active) ?? [] };
}

export const sharedRank = (rows: RankingRow[], rank: number) => rows.filter((r) => r.rank === rank).length > 1;

/** Posición del ranking; medalla para el top 3 y "=" si es compartida. */
export function RankBadge({ rank, shared, size = 34 }: { rank: number; shared?: boolean; size?: number }) {
  const color = MEDAL[rank];
  return (
    <Tooltip title={shared ? "Posición compartida (mismos puntos)" : ""} disableInteractive>
      <Box
        sx={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 0.25,
          minWidth: size + (shared ? 10 : 0),
          height: size,
          px: 0.75,
          borderRadius: "10px",
          fontFamily: DISPLAY,
          fontWeight: 800,
          fontSize: size * 0.44,
          color: color ? "#141822" : "text.primary",
          background: color ? `linear-gradient(140deg, ${color}, ${alpha(color, 0.65)})` : alpha("#fff", 0.06),
          boxShadow: color ? `0 4px 14px -6px ${color}` : "none",
          border: color ? "none" : `1px solid ${alpha("#fff", 0.08)}`,
        }}
      >
        {shared && <span style={{ opacity: 0.75 }}>=</span>}
        {rank}
      </Box>
    </Tooltip>
  );
}

// ---------------------------------------------------------------------------
// Podio
// ---------------------------------------------------------------------------

type PodiumProps = {
  rows: RankingRow[];
  accent: string;
  /** 1 = página; >1 para la TV. */
  scale?: number;
  onSelect?: (row: RankingRow) => void;
  /** Sin animaciones (exportar imagen). */
  still?: boolean;
};

/** Podio del top 3. Con empates, cada escalón muestra a todos los empatados. */
export function Podium({ rows, accent, scale = 1, onSelect, still }: PodiumProps) {
  const top = rows.filter((r) => r.rank <= 3);
  const groups = [1, 2, 3].map((p) => top.filter((r) => r.rank === p));
  const order: [number, number][] = [
    [2, 1],
    [1, 0],
    [3, 2],
  ];
  return (
    <Stack direction="row" alignItems="flex-end" justifyContent="center" sx={{ gap: `${16 * scale}px`, width: "100%" }}>
      {order.map(([place, i]) => (
        <PodiumStep key={place} place={place} rows={groups[i]} accent={accent} scale={scale} onSelect={onSelect} still={still} />
      ))}
    </Stack>
  );
}

const STEP_H: Record<number, number> = { 1: 150, 2: 112, 3: 86 };
const AV: Record<number, number> = { 1: 92, 2: 72, 3: 66 };

function PodiumStep({ place, rows, accent, scale, onSelect, still }: { place: number; rows: RankingRow[]; accent: string; scale: number; onSelect?: (r: RankingRow) => void; still?: boolean }) {
  const color = MEDAL[place];
  const delay = { 1: 380, 2: 160, 3: 0 }[place] ?? 0;
  const s = (n: number) => `${Math.round(n * scale)}px`;
  const shown = rows.slice(0, 4);
  const extra = rows.length - shown.length;
  const tie = rows.length > 1;
  const av = AV[place] * (tie ? (rows.length > 2 ? 0.72 : 0.86) : 1);
  const colW = Math.max(170, shown.length * (av + 34));
  // Escalón vacío (p. ej. 1, 2, 2: no hay 3.er lugar): se dibuja tenue para que el podio quede equilibrado.
  if (rows.length === 0)
    return (
      <Box
        className={still ? undefined : "gg-rise"}
        sx={{ animationDelay: `${delay}ms`, width: s(150), height: s(STEP_H[place] * 0.7), flexShrink: 0, borderRadius: `${s(16)} ${s(16)} ${s(4)} ${s(4)}`, border: `1px dashed ${alpha("#fff", 0.1)}`, borderBottom: "none", background: alpha("#fff", 0.02) }}
      />
    );
  return (
    <Stack alignItems="center" sx={{ width: s(colW), flexShrink: 0, minWidth: 0 }}>
      <Stack direction="row" justifyContent="center" sx={{ gap: s(10), mb: s(10), width: "100%" }}>
        {shown.map((r, k) => (
          <Stack
            key={r.customerId}
            alignItems="center"
            className={still ? undefined : "gg-pop"}
            onClick={onSelect ? () => onSelect(r) : undefined}
            sx={{
              animationDelay: `${delay + 260 + k * 90}ms`,
              minWidth: 0,
              maxWidth: s(av + 52),
              cursor: onSelect ? "pointer" : "default",
              transition: "transform .2s ease",
              "&:hover": onSelect ? { transform: "translateY(-4px)" } : undefined,
            }}
          >
            <Box sx={{ position: "relative", mb: s(6) }}>
              {place === 1 && (
                <EmojiEventsRounded
                  sx={{
                    position: "absolute",
                    top: s(-30),
                    left: "50%",
                    transform: "translateX(-50%)",
                    color,
                    fontSize: s(34),
                    zIndex: 1,
                    ["--gg-glow" as string]: color,
                    animation: still ? undefined : "gg-glow 2.4s ease-in-out infinite",
                  }}
                />
              )}
              <CustomerAvatar
                customer={{ id: r.customerId, name: r.name, nickname: r.nickname, hasPhoto: r.hasPhoto, photoVersion: r.photoVersion }}
                size={Math.round(av * scale)}
                sx={{ border: `${Math.max(3, Math.round(3 * scale))}px solid ${color}`, boxShadow: `0 0 ${s(30)} -4px ${color}` }}
              />
              <Box
                sx={{
                  position: "absolute",
                  right: s(-4),
                  bottom: s(-4),
                  width: s(28),
                  height: s(28),
                  borderRadius: "50%",
                  display: "grid",
                  placeItems: "center",
                  background: `linear-gradient(140deg, ${color}, ${alpha(color, 0.7)})`,
                  border: `2px solid #141822`,
                  color: "#141822",
                }}
              >
                <WorkspacePremiumRounded sx={{ fontSize: s(17) }} />
              </Box>
            </Box>
            <Typography
              noWrap
              title={r.displayName}
              sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: s(place === 1 ? 19 : 16), lineHeight: 1.15, maxWidth: "100%", textAlign: "center" }}
            >
              {r.displayName}
            </Typography>
            <Typography sx={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: s(place === 1 ? 22 : 18), lineHeight: 1.1, color: accent, textShadow: `0 0 18px ${alpha(accent, 0.55)}` }}>
              {formatPoints(r.points)}
              <Box component="span" sx={{ fontSize: "0.6em", fontWeight: 600, color: "text.secondary", ml: 0.5 }}>
                pts
              </Box>
            </Typography>
          </Stack>
        ))}
        {extra > 0 && (
          <Typography sx={{ alignSelf: "center", color: "text.secondary", fontWeight: 700 }}>+{extra}</Typography>
        )}
      </Stack>
      <Box
        className={still ? undefined : "gg-rise"}
        sx={{
          animationDelay: `${delay}ms`,
          position: "relative",
          overflow: "hidden",
          width: "100%",
          height: s(STEP_H[place]),
          borderRadius: `${s(16)} ${s(16)} ${s(4)} ${s(4)}`,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          background: `linear-gradient(180deg, ${alpha(color, 0.55)}, ${alpha(color, 0.06)})`,
          border: `1px solid ${alpha(color, 0.6)}`,
          borderBottom: "none",
          boxShadow: `0 -12px 44px -22px ${color}, inset 0 1px 0 ${alpha("#fff", 0.25)}`,
          "&::after": still
            ? undefined
            : {
                content: '""',
                position: "absolute",
                inset: 0,
                width: "40%",
                background: `linear-gradient(90deg, transparent, ${alpha("#fff", 0.16)}, transparent)`,
                animation: `gg-shine 5s ease-in-out ${1 + place * 0.4}s infinite`,
              },
        }}
      >
        <Typography sx={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: s(place === 1 ? 60 : 46), lineHeight: 1, color: "#fff", textShadow: `0 4px 22px ${color}` }}>{place}</Typography>
        {tie && (
          <Chip
            size="small"
            label="Empate"
            sx={{ mt: s(4), height: s(22), fontSize: s(12), fontWeight: 700, color: "#141822", background: alpha("#fff", 0.82) }}
          />
        )}
      </Box>
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// Tabla
// ---------------------------------------------------------------------------

export function RankingTable({ rows, accent, onSelect, dense, startAt = 0 }: { rows: RankingRow[]; accent: string; onSelect?: (r: RankingRow) => void; dense?: boolean; startAt?: number }) {
  const max = Math.max(...rows.map((r) => r.points), 1);
  const py = dense ? 0.5 : 0.8;
  return (
    <Table size="small" sx={{ "& td, & th": { borderColor: alpha("#fff", 0.06) } }}>
      <TableHead>
        <TableRow>
          <TableCell sx={{ width: 74 }}>Pos.</TableCell>
          <TableCell>Jugador</TableCell>
          <TableCell align="right" sx={{ width: 190 }}>
            Puntos
          </TableCell>
          <TableCell align="center">Torneos</TableCell>
          <TableCell align="center">
            <Tooltip title="Victorias - Empates - Derrotas">
              <span>V-E-D</span>
            </Tooltip>
          </TableCell>
          <TableCell align="center">Mejor pos.</TableCell>
          <TableCell align="center">Podios</TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map((r, i) => (
          <TableRow
            key={r.customerId}
            hover={!!onSelect}
            onClick={onSelect ? () => onSelect(r) : undefined}
            className={dense ? undefined : "gg-fade-up"}
            style={{ animationDelay: `${Math.min(i + startAt, 20) * 28}ms` } as CSSProperties}
            sx={{ cursor: onSelect ? "pointer" : "default", background: r.rank <= 3 ? alpha(MEDAL[r.rank], 0.045) : undefined }}
          >
            <TableCell sx={{ py }}>
              <RankBadge rank={r.rank} shared={sharedRank(rows, r.rank)} size={dense ? 28 : 32} />
            </TableCell>
            <TableCell sx={{ py }}>
              <Stack direction="row" spacing={1.25} alignItems="center" sx={{ minWidth: 0 }}>
                <CustomerAvatar customer={{ id: r.customerId, name: r.name, nickname: r.nickname, hasPhoto: r.hasPhoto, photoVersion: r.photoVersion }} size={dense ? 30 : 36} />
                <Box sx={{ minWidth: 0 }}>
                  <Typography fontWeight={700} noWrap sx={{ lineHeight: 1.2 }}>
                    {r.displayName}
                  </Typography>
                  {r.nickname && (
                    <Typography variant="caption" color="text.secondary" noWrap component="div">
                      {r.name}
                    </Typography>
                  )}
                </Box>
              </Stack>
            </TableCell>
            <TableCell align="right" sx={{ py }}>
              <Typography sx={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: dense ? 17 : 19, lineHeight: 1.1, color: r.rank <= 3 ? accent : "text.primary" }}>
                {formatPoints(r.points)}
              </Typography>
              <Box sx={{ mt: 0.5, ml: "auto", width: 120, height: 4, borderRadius: 4, background: alpha("#fff", 0.06), overflow: "hidden" }}>
                <Box sx={{ height: "100%", width: `${Math.max(0, (r.points / max) * 100)}%`, borderRadius: 4, background: `linear-gradient(90deg, ${alpha(accent, 0.5)}, ${accent})` }} />
              </Box>
            </TableCell>
            <TableCell align="center" sx={{ py, fontFamily: DISPLAY, fontWeight: 600 }}>
              {r.tournaments}
            </TableCell>
            <TableCell align="center" sx={{ py, fontFamily: DISPLAY, whiteSpace: "nowrap" }}>
              <Box component="span" sx={{ color: "#3DD68C" }}>{r.wins}</Box>-<Box component="span" sx={{ color: "text.secondary" }}>{r.draws}</Box>-<Box component="span" sx={{ color: "#FF5C6A" }}>{r.losses}</Box>
            </TableCell>
            <TableCell align="center" sx={{ py, fontFamily: DISPLAY }}>
              {r.bestPosition !== null ? `${r.bestPosition}.º` : "—"}
            </TableCell>
            <TableCell align="center" sx={{ py }}>
              {r.podiums > 0 ? (
                <Stack direction="row" spacing={0.25} alignItems="center" justifyContent="center" sx={{ color: "#F5C542", fontFamily: DISPLAY, fontWeight: 700 }}>
                  <EmojiEventsRounded sx={{ fontSize: 17 }} />
                  <span>{r.podiums}</span>
                </Stack>
              ) : (
                <Typography color="text.disabled">—</Typography>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// ---------------------------------------------------------------------------
// Selector de mes
// ---------------------------------------------------------------------------

/** ◀ Noviembre 2026 ▶ con menú de meses con puntos. No permite meses futuros. */
export function MonthPicker({ value, months, onChange, min }: { value: string; months: string[]; onChange: (m: string) => void; min?: string }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const cur = currentMonth();
  const list = months.includes(value) ? months : [...months, value].sort().reverse();
  return (
    <Stack direction="row" alignItems="center" spacing={0.25}>
      <IconButton size="small" onClick={() => onChange(addMonths(value, -1))} disabled={!!min && addMonths(value, -1) < min} aria-label="Mes anterior">
        <ChevronLeftRounded />
      </IconButton>
      <Button
        color="inherit"
        startIcon={<CalendarMonthRounded sx={{ color: "secondary.main" }} />}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={{ minWidth: 190, fontFamily: DISPLAY, fontWeight: 700, fontSize: 16, border: `1px solid ${alpha("#fff", 0.1)}`, background: alpha("#000", 0.18) }}
      >
        {capitalize(formatMonth(value))}
      </Button>
      <IconButton size="small" onClick={() => onChange(addMonths(value, 1))} disabled={value >= cur} aria-label="Mes siguiente">
        <ChevronRightRounded />
      </IconButton>
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)} slotProps={{ paper: { sx: { maxHeight: 360 } } }}>
        {list.map((m) => (
          <MenuItem
            key={m}
            selected={m === value}
            onClick={() => {
              setAnchor(null);
              onChange(m);
            }}
          >
            <ListItemText primary={capitalize(formatMonth(m))} secondary={m === cur ? "Mes actual" : months.includes(m) ? undefined : "Sin puntos"} />
          </MenuItem>
        ))}
      </Menu>
    </Stack>
  );
}
