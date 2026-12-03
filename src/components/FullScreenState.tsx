import type { ReactNode } from "react";
import { Box, CircularProgress, Stack, Typography } from "@mui/material";
import { Logo } from "./Logo";

export function FullScreenState({
  title,
  message,
  action,
  loading,
}: {
  title?: string;
  message?: ReactNode;
  action?: ReactNode;
  loading?: boolean;
}) {
  return (
    <Box sx={{ position: "relative", zIndex: 1, minHeight: "100vh", display: "grid", placeItems: "center", p: 3 }}>
      <Stack alignItems="center" spacing={3} className="gg-fade-up" sx={{ textAlign: "center", maxWidth: 460 }}>
        <Logo height={150} glow float />
        {loading && <CircularProgress size={28} />}
        {title && <Typography variant="h5">{title}</Typography>}
        {message && <Typography color="text.secondary">{message}</Typography>}
        {action}
      </Stack>
    </Box>
  );
}
