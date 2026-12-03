import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { Alert, AlertTitle, Box, Button, Snackbar } from "@mui/material";

type ToastOptions = {
  severity?: "success" | "info" | "warning" | "error";
  title?: string;
  message: ReactNode;
  /** Avisos adicionales (p. ej. stock negativo). */
  warnings?: string[];
  action?: { label: string; onClick: () => void };
  duration?: number;
};

type ToastCtx = { show: (opts: ToastOptions) => void };
const Ctx = createContext<ToastCtx | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<(ToastOptions & { key: number }) | null>(null);
  const [open, setOpen] = useState(false);

  const show = useCallback((opts: ToastOptions) => {
    setToast({ ...opts, key: Date.now() });
    setOpen(true);
  }, []);
  const value = useMemo(() => ({ show }), [show]);
  const close = () => setOpen(false);

  const hasWarnings = !!toast?.warnings?.length;
  return (
    <Ctx.Provider value={value}>
      {children}
      <Snackbar
        key={toast?.key}
        open={open}
        autoHideDuration={toast?.duration ?? (hasWarnings ? 9000 : 5000)}
        onClose={(_, reason) => reason !== "clickaway" && close()}
        anchorOrigin={{ vertical: "top", horizontal: "right" }} sx={{ top: { xs: 84 } }}
      >
        <Alert
          severity={hasWarnings && toast?.severity === "success" ? "warning" : (toast?.severity ?? "success")}
          variant="filled"
          onClose={close}
          sx={{ minWidth: 340, alignItems: "flex-start", boxShadow: "0 18px 40px -16px rgba(0,0,0,.8)" }}
          action={
            toast?.action ? (
              <Button
                color="inherit"
                size="small"
                onClick={() => {
                  toast.action!.onClick();
                  close();
                }}
                sx={{ fontWeight: 700, mt: 0.25 }}
              >
                {toast.action.label}
              </Button>
            ) : undefined
          }
        >
          {toast?.title && <AlertTitle sx={{ fontWeight: 700 }}>{toast.title}</AlertTitle>}
          {toast?.message}
          {hasWarnings && (
            <Box component="ul" sx={{ m: 0, mt: 0.75, pl: 2.25 }}>
              {toast!.warnings!.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </Box>
          )}
        </Alert>
      </Snackbar>
    </Ctx.Provider>
  );
}

export function useToast() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useToast debe usarse dentro de ToastProvider");
  return v.show;
}
