import { Alert, Box, Button, Card, CardContent, Chip, LinearProgress, Skeleton, Stack, Typography } from "@mui/material";
import { SystemUpdateAltRounded } from "@mui/icons-material";
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { errorMessage, getBaseUrl } from "../../api/client";
import { api, qk } from "../../api/endpoints";
import {
  UPDATER_NOT_CONFIGURED,
  cachedUpdate,
  checkForUpdate,
  installUpdate,
  updaterAvailable,
  type InstallStep,
  type Update,
} from "../../api/updater";
import { Logo } from "../../components/Logo";
import { useBrand } from "../../theme/BrandProvider";

export function AboutTab() {
  const { storeName } = useBrand();
  const health = useQuery({ queryKey: qk.health, queryFn: api.health });
  const base = useQuery({ queryKey: ["api-base"], queryFn: getBaseUrl, staleTime: Infinity });

  return (
    <Card>
      <CardContent sx={{ p: 4 }}>
        <Stack direction={{ xs: "column", md: "row" }} spacing={4} alignItems="center">
          <Logo height={190} glow float />
          <Box sx={{ flex: 1, width: "100%" }}>
            <Typography variant="overline" color="secondary">
              Acerca de
            </Typography>
            <Typography variant="h4">{storeName}</Typography>
            <Typography color="text.secondary" sx={{ mb: 0.5 }}>
              TCG Store Manager: punto de venta, inventario, créditos, torneos y ranking para tiendas de cartas.
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
              © 2026 elery2711 · Software libre bajo la licencia GPL-3.0, sin ninguna garantía.
            </Typography>

            {health.isError && (
              <Alert severity="error" sx={{ mb: 2 }}>
                {errorMessage(health.error)}
              </Alert>
            )}

            <Stack spacing={1.5}>
              <Row label="Versión de la app" value={`v${__APP_VERSION__}`} />
              <Row
                label="Versión del servidor"
                value={health.data ? `v${health.data.version}` : undefined}
                extra={health.data && <Chip size="small" color="success" variant="outlined" label={health.data.status === "ok" ? "En línea" : health.data.status} />}
              />
              <Row label="Base de datos" value={health.data?.dbPath} mono />
              <Row label="Dirección de la API" value={base.data} mono />
            </Stack>
          </Box>
        </Stack>
        <UpdatesSection />
      </CardContent>
    </Card>
  );
}

type CheckState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "upToDate" }
  | { kind: "found"; update: Update }
  | { kind: "installing"; update: Update; step: InstallStep }
  | { kind: "error"; message: string; update?: Update };

function UpdatesSection() {
  const qc = useQueryClient();
  const available = useQuery({ queryKey: ["updater-available"], queryFn: updaterAvailable, staleTime: Infinity });
  const [state, setState] = useState<CheckState>(() => {
    const found = cachedUpdate();
    return found ? { kind: "found", update: found } : { kind: "idle" };
  });

  const check = async () => {
    setState({ kind: "checking" });
    try {
      const update = await checkForUpdate();
      setState(update ? { kind: "found", update } : { kind: "upToDate" });
    } catch (err) {
      setState({ kind: "error", message: `No se pudo buscar actualizaciones: ${errorMessage(err)}` });
    }
  };

  const install = async (update: Update) => {
    setState({ kind: "installing", update, step: { step: "backup" } });
    try {
      await installUpdate(update, (step) => setState({ kind: "installing", update, step }));
    } catch (err) {
      void qc.invalidateQueries({ queryKey: qk.backups });
      setState({ kind: "error", message: `No se pudo instalar la actualización: ${errorMessage(err)}`, update });
    }
  };

  const update = state.kind === "found" || state.kind === "installing" || state.kind === "error" ? state.update : undefined;
  const busy = state.kind === "checking" || state.kind === "installing";

  return (
    <Box sx={{ mt: 4, pt: 3, borderTop: "1px solid rgba(255,255,255,.08)" }}>
      <Stack direction={{ xs: "column", sm: "row" }} spacing={2} alignItems={{ sm: "center" }} justifyContent="space-between">
        <Box>
          <Typography variant="h6">Actualizaciones</Typography>
          <Typography color="text.secondary">Versión instalada: v{__APP_VERSION__}</Typography>
        </Box>
        {available.data && (
          <Button variant="outlined" startIcon={<SystemUpdateAltRounded />} loading={state.kind === "checking"} disabled={busy} onClick={check}>
            Buscar actualizaciones
          </Button>
        )}
      </Stack>

      {available.data === false && (
        <Alert severity="info" sx={{ mt: 2 }}>
          {UPDATER_NOT_CONFIGURED}.
        </Alert>
      )}
      {state.kind === "upToDate" && (
        <Alert severity="success" sx={{ mt: 2 }}>
          Ya tienes la versión más reciente.
        </Alert>
      )}
      {state.kind === "error" && (
        <Alert severity="error" sx={{ mt: 2 }}>
          {state.message}
        </Alert>
      )}

      {update && (
        <Box sx={{ mt: 2, p: 2, borderRadius: 2, border: "1px solid rgba(255,255,255,.1)" }}>
          <Typography sx={{ fontWeight: 700 }}>
            Nueva versión disponible: v{update.version}
            {update.date ? ` · ${formatDate(update.date)}` : ""}
          </Typography>
          {update.body && (
            <Typography color="text.secondary" sx={{ mt: 1, whiteSpace: "pre-wrap" }}>
              {update.body}
            </Typography>
          )}
          {state.kind === "installing" ? (
            <InstallProgress step={state.step} />
          ) : (
            <>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
                Antes de instalar se crea un respaldo de la base de datos. La app se cerrará y volverá a abrir sola.
              </Typography>
              <Button variant="contained" sx={{ mt: 1.5 }} onClick={() => install(update)}>
                Respaldar, instalar y reiniciar
              </Button>
            </>
          )}
        </Box>
      )}
    </Box>
  );
}

function InstallProgress({ step }: { step: InstallStep }) {
  let label: string;
  let value: number | undefined;
  switch (step.step) {
    case "backup":
      label = "Creando respaldo de la base de datos…";
      break;
    case "download":
      if (step.total) {
        value = Math.min(100, (step.downloaded / step.total) * 100);
        label = `Descargando… ${formatBytes(step.downloaded)} de ${formatBytes(step.total)}`;
      } else {
        label = `Descargando… ${formatBytes(step.downloaded)}`;
      }
      break;
    case "install":
      label = "Instalando… la app se cerrará en unos segundos";
      break;
    case "restart":
      label = "Reiniciando TCG Store Manager…";
      break;
  }
  return (
    <Box sx={{ mt: 2 }}>
      <Typography variant="body2" sx={{ mb: 1 }}>
        {label}
      </Typography>
      <LinearProgress variant={value === undefined ? "indeterminate" : "determinate"} value={value} />
    </Box>
  );
}

function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(raw: string): string {
  // Tauri entrega fechas como "2026-11-26 18:00:00.0 +00:00:00" o ISO.
  const d = new Date(raw.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.\d+)? ?([+-]\d{2}:\d{2})?.*$/, "$1T$2$3"));
  return Number.isNaN(d.getTime()) ? raw.slice(0, 10) : d.toLocaleDateString("es-MX", { dateStyle: "long" });
}

function Row({ label, value, mono, extra }: { label: string; value?: string; mono?: boolean; extra?: ReactNode }) {
  return (
    <Stack direction="row" spacing={2} alignItems="center" sx={{ py: 1, borderBottom: "1px solid rgba(255,255,255,.06)" }}>
      <Typography color="text.secondary" sx={{ width: 190, flexShrink: 0 }}>
        {label}
      </Typography>
      {value === undefined ? (
        <Skeleton width={220} />
      ) : (
        <Typography sx={{ fontFamily: mono ? "monospace" : undefined, wordBreak: "break-all", fontWeight: mono ? 400 : 600 }}>{value}</Typography>
      )}
      {extra}
    </Stack>
  );
}
