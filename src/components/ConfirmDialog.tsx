import type { ReactNode } from "react";
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, alpha } from "@mui/material";
import WarningAmberRounded from "@mui/icons-material/WarningAmberRounded";

type Props = {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  loading?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onClose: () => void;
};

export function ConfirmDialog({ open, title, children, confirmLabel, danger, loading, confirmDisabled, onConfirm, onClose }: Props) {
  return (
    <Dialog open={open} onClose={loading ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
        {danger && (
          <Box
            sx={(t) => ({
              display: "grid",
              placeItems: "center",
              width: 40,
              height: 40,
              borderRadius: "8px",
              color: t.palette.warning.main,
              background: alpha(t.palette.warning.main, 0.14),
            })}
          >
            <WarningAmberRounded />
          </Box>
        )}
        {title}
      </DialogTitle>
      <DialogContent sx={{ color: "text.secondary" }}>{children}</DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button onClick={onClose} disabled={loading} color="inherit">
          Cancelar
        </Button>
        <Button variant="contained" color={danger ? "error" : "primary"} loading={!!loading} disabled={confirmDisabled} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
