import type { ReactNode } from "react";
import { Box, Chip, Stack, Tooltip, Typography, alpha, type SxProps, type Theme } from "@mui/material";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import { useQuery } from "@tanstack/react-query";
import { tournamentsApi, tqk, type Registration, type TournamentFormat, type TournamentStatus } from "../../api/tournaments";
import { CustomerAvatar } from "../../components/CustomerAvatar";
import { FORMAT_META, STATUS_META } from "../../utils/tournaments";
import { useLiveInterval } from "../../hooks/useLiveEvents";

export const MEDAL = { 1: "#F5C542", 2: "#C9D1DE", 3: "#D98A4E" } as Record<number, string>;
export const DISPLAY = '"Oxanium", sans-serif';

/** Detalle del torneo con caché compartida. */
export function useTournament(id: number, opts: { refetchInterval?: number } = {}) {
  const refetchInterval = useLiveInterval(opts.refetchInterval ?? 20_000);
  return useQuery({
    queryKey: tqk.detail(id),
    queryFn: () => tournamentsApi.get(id),
    refetchInterval,
    staleTime: 2_000,
  });
}

export function GameDot({ color, size = 10 }: { color: string; size?: number }) {
  return <Box component="span" sx={{ display: "inline-block", width: size, height: size, borderRadius: "50%", bgcolor: color, boxShadow: `0 0 10px ${color}`, flexShrink: 0 }} />;
}

export function StatusChip({ status, size = "small" }: { status: TournamentStatus; size?: "small" | "medium" }) {
  const m = STATUS_META[status];
  return (
    <Chip
      size={size}
      label={m.label}
      icon={status === "RUNNING" ? <Box component="span" sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: m.color, ml: "8px !important", animation: "gg-twinkle 1.2s ease-in-out infinite alternate" }} /> : undefined}
      sx={{ color: m.color, background: alpha(m.color, 0.12), border: `1px solid ${alpha(m.color, 0.3)}`, height: size === "small" ? 24 : 30 }}
    />
  );
}

export function FormatChip({ format, size = "small" }: { format: TournamentFormat; size?: "small" | "medium" }) {
  const m = FORMAT_META[format];
  return (
    <Tooltip title={m.description}>
      <Chip size={size} label={m.label} variant="outlined" sx={{ borderColor: alpha(m.color, 0.45), color: m.color, height: size === "small" ? 24 : 30 }} />
    </Tooltip>
  );
}

/** Avatar + nombre de una inscripción. */
export function PlayerCell({ reg, size = 32, sub, dim, sx }: { reg: Registration | undefined; size?: number; sub?: ReactNode; dim?: boolean; sx?: SxProps<Theme> }) {
  if (!reg)
    return (
      <Typography color="text.secondary" sx={sx}>
        —
      </Typography>
    );
  return (
    <Stack direction="row" spacing={1.25} alignItems="center" sx={[{ minWidth: 0, opacity: dim ? 0.5 : 1 }, ...(Array.isArray(sx) ? sx : [sx])]}>
      <CustomerAvatar customer={{ id: reg.customerId, name: reg.name, nickname: reg.nickname, hasPhoto: reg.hasPhoto, photoVersion: reg.photoVersion }} size={size} />
      <Box sx={{ minWidth: 0 }}>
        <Typography fontWeight={600} noWrap sx={{ lineHeight: 1.2 }}>
          {reg.displayName}
        </Typography>
        {sub && (
          <Typography variant="caption" color="text.secondary" noWrap component="div">
            {sub}
          </Typography>
        )}
      </Box>
    </Stack>
  );
}

/** Insignia de posición final (medalla para el top 3). */
export function PositionBadge({ position, size = 32 }: { position: number | null; size?: number }) {
  if (position === null) return <Typography color="text.secondary">—</Typography>;
  const color = MEDAL[position];
  return (
    <Box
      sx={{
        display: "inline-grid",
        placeItems: "center",
        minWidth: size,
        height: size,
        px: 0.75,
        borderRadius: "10px",
        fontFamily: DISPLAY,
        fontWeight: 700,
        fontSize: size * 0.45,
        color: color ? "#141822" : "text.primary",
        background: color ? `linear-gradient(140deg, ${color}, ${alpha(color, 0.65)})` : alpha("#fff", 0.06),
        boxShadow: color ? `0 4px 14px -6px ${color}` : "none",
        gap: 0.25,
      }}
    >
      {position <= 3 ? (
        <Stack direction="row" alignItems="center" spacing={0.25}>
          <EmojiEventsRounded sx={{ fontSize: size * 0.5 }} />
          <span>{position}</span>
        </Stack>
      ) : (
        `${position}.º`
      )}
    </Box>
  );
}

export function EmptyState({ icon, title, message, action }: { icon?: ReactNode; title: string; message?: ReactNode; action?: ReactNode }) {
  return (
    <Stack alignItems="center" spacing={1.25} sx={{ py: 6, textAlign: "center", color: "text.secondary" }}>
      <Box sx={{ "& svg": { fontSize: 48, opacity: 0.6 }, color: "secondary.main" }}>{icon ?? <EmojiEventsRounded />}</Box>
      <Typography variant="h6" color="text.primary">
        {title}
      </Typography>
      {message && <Typography sx={{ maxWidth: 460 }}>{message}</Typography>}
      {action}
    </Stack>
  );
}

/** Contenedor con el estilo de las barras de pestañas de la app. */
export function GlassBar({ children, sx }: { children: ReactNode; sx?: SxProps<Theme> }) {
  return (
    <Box
      sx={[
        (t) => ({
          borderRadius: "16px",
          background: alpha(t.palette.surface.main, 0.78),
          border: `1px solid ${alpha("#fff", 0.07)}`,
          backdropFilter: "blur(12px)",
        }),
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      {children}
    </Box>
  );
}
