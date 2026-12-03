import { Box, Stack, Tooltip, Typography } from "@mui/material";
import { isTauriApp } from "../api/client";
import { useLiveStatus } from "../hooks/useLiveEvents";

/** Indicador discreto de la conexión en tiempo real (solo en navegador, no en la app de escritorio). */
export function LiveIndicator({ compact }: { compact?: boolean }) {
  const status = useLiveStatus();
  if (status === "off" || isTauriApp()) return null;
  const open = status === "open";
  const color = open ? "#3DD68C" : "#F5B94A";
  const label = open ? "En vivo" : "Reconectando…";
  return (
    <Tooltip title={open ? "Conectado en tiempo real con la PC principal" : "Sin conexión en tiempo real; reintentando"}>
      <Stack direction="row" spacing={0.75} alignItems="center" sx={{ color, flexShrink: 0 }} role="status" aria-label={label}>
        <Box component="span" sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: color, boxShadow: `0 0 8px ${color}`, animation: open ? "none" : "gg-twinkle .8s ease-in-out infinite alternate" }} />
        {!compact && (
          <Typography variant="caption" fontWeight={700}>
            {label}
          </Typography>
        )}
      </Stack>
    </Tooltip>
  );
}
