import { useEffect, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  FormControlLabel,
  IconButton,
  Skeleton,
  Snackbar,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import BackupRounded from "@mui/icons-material/BackupRounded";
import FolderRounded from "@mui/icons-material/FolderRounded";
import SettingsBackupRestoreRounded from "@mui/icons-material/SettingsBackupRestoreRounded";
import DeleteOutlineRounded from "@mui/icons-material/DeleteOutlineRounded";
import SaveRounded from "@mui/icons-material/SaveRounded";
import AutorenewRounded from "@mui/icons-material/AutorenewRounded";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { errorMessage } from "../../api/client";
import { api, qk } from "../../api/endpoints";
import type { Backup, BackupKind, Settings } from "../../api/types";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { SectionCard } from "../../components/SectionCard";
import { BACKUP_KIND_LABEL, formatBytes, formatDateTime, formatRelative } from "../../utils/format";

const KIND_COLOR: Record<BackupKind, "secondary" | "primary" | "warning"> = {
  AUTO: "secondary",
  MANUAL: "primary",
  PRE_RESTORE: "warning",
};

export function BackupsTab() {
  const qc = useQueryClient();
  const backups = useQuery({ queryKey: qk.backups, queryFn: api.backups });
  const settings = useQuery({ queryKey: qk.settings, queryFn: api.settings });
  const [toast, setToast] = useState<string | null>(null);
  const [toRestore, setToRestore] = useState<Backup | null>(null);
  const [toDelete, setToDelete] = useState<Backup | null>(null);

  const create = useMutation({
    mutationFn: api.createBackup,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.backups });
      setToast("Respaldo creado correctamente");
    },
  });

  const restore = useMutation({
    mutationFn: (b: Backup) => api.restoreBackup(b.fileName),
    onSuccess: () => {
      setToRestore(null);
      setToast("Datos restaurados. Recargando…");
      setTimeout(() => window.location.reload(), 1200);
    },
  });

  const remove = useMutation({
    mutationFn: (b: Backup) => api.deleteBackup(b.fileName),
    onSuccess: () => {
      setToDelete(null);
      void qc.invalidateQueries({ queryKey: qk.backups });
      setToast("Respaldo eliminado");
    },
  });

  const last = backups.data?.lastBackupAt ?? null;

  return (
    <Stack spacing={2.5}>
      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", lg: "1fr 1.2fr" }, gap: 2.5 }}>
        {/* Estado + respaldar ahora */}
        <Card
          sx={(t) => ({
            background: `linear-gradient(140deg, ${alpha(t.palette.secondary.main, 0.2)}, ${alpha(t.palette.surface.main, 0.85)} 60%)`,
          })}
        >
          <Stack sx={{ p: 3, height: "100%" }} spacing={2}>
            <Stack direction="row" spacing={1.5} alignItems="center">
              <Box
                sx={(t) => ({
                  display: "grid",
                  placeItems: "center",
                  width: 54,
                  height: 54,
                  borderRadius: "12px",
                  color: t.palette.secondary.main,
                  background: alpha(t.palette.secondary.main, 0.16),
                  boxShadow: `0 0 26px -8px ${t.palette.secondary.main}`,
                })}
              >
                <BackupRounded sx={{ fontSize: 30 }} />
              </Box>
              <Box>
                <Typography variant="overline" color="text.secondary">
                  Último respaldo
                </Typography>
                {backups.isLoading ? (
                  <Skeleton width={180} />
                ) : (
                  <Typography variant="h5" sx={{ lineHeight: 1.1 }}>
                    {last ? formatRelative(last) : "Nunca"}
                  </Typography>
                )}
                {last && (
                  <Typography variant="body2" color="text.secondary">
                    {formatDateTime(last)}
                  </Typography>
                )}
              </Box>
            </Stack>
            <Stack direction="row" spacing={1} alignItems="center" sx={{ color: "text.secondary", minWidth: 0 }}>
              <FolderRounded fontSize="small" />
              <Tooltip title={backups.data?.dir ?? ""}>
                <Typography variant="body2" noWrap sx={{ fontFamily: "monospace" }}>
                  {backups.data?.dir ?? "—"}
                </Typography>
              </Tooltip>
            </Stack>
            <Box sx={{ flex: 1 }} />
            <Button
              variant="contained"
              color="secondary"
              size="large"
              startIcon={<BackupRounded />}
              loading={create.isPending}
              onClick={() => create.mutate()}
            >
              Respaldar ahora
            </Button>
            {create.isError && <Alert severity="error">{errorMessage(create.error)}</Alert>}
          </Stack>
        </Card>

        {settings.data ? (
          <AutoBackupForm settings={settings.data} onSaved={() => setToast("Configuración de respaldos guardada")} />
        ) : settings.isError ? (
          <Alert severity="error">{errorMessage(settings.error)}</Alert>
        ) : (
          <Skeleton variant="rounded" height={260} />
        )}
      </Box>

      {/* Lista */}
      <Card>
        <Box sx={{ p: 3, pb: 2 }}>
          <Typography variant="h6">Respaldos guardados</Typography>
          <Typography variant="body2" color="text.secondary">
            Del más reciente al más antiguo. Los automáticos se depuran solos; los manuales se conservan.
          </Typography>
        </Box>
        {backups.isError && (
          <Alert severity="error" sx={{ mx: 3, mb: 2 }}>
            {errorMessage(backups.error)}
          </Alert>
        )}
        <TableContainer>
          <Table>
            <TableHead>
              <TableRow>
                <TableCell sx={{ pl: 3 }}>Fecha</TableCell>
                <TableCell>Tipo</TableCell>
                <TableCell>Tamaño</TableCell>
                <TableCell>Archivo</TableCell>
                <TableCell align="right" sx={{ pr: 3 }}>
                  Acciones
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {backups.isLoading &&
                [0, 1, 2].map((i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={5} sx={{ px: 3 }}>
                      <Skeleton height={36} />
                    </TableCell>
                  </TableRow>
                ))}
              {backups.data?.items.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} sx={{ textAlign: "center", py: 5, color: "text.secondary" }}>
                    Todavía no hay respaldos. Crea el primero con “Respaldar ahora”.
                  </TableCell>
                </TableRow>
              )}
              {backups.data?.items.map((b) => (
                <TableRow key={b.fileName} hover sx={{ "&:last-child td": { border: 0 } }}>
                  <TableCell sx={{ pl: 3 }}>
                    <Typography fontWeight={600}>{formatDateTime(b.createdAt)}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {formatRelative(b.createdAt)}
                    </Typography>
                  </TableCell>
                  <TableCell>
                    <Chip size="small" variant="outlined" color={KIND_COLOR[b.kind]} label={BACKUP_KIND_LABEL[b.kind]} />
                  </TableCell>
                  <TableCell>{formatBytes(b.sizeBytes)}</TableCell>
                  <TableCell sx={{ fontFamily: "monospace", fontSize: 12.5, color: "text.secondary" }}>{b.fileName}</TableCell>
                  <TableCell align="right" sx={{ pr: 3, whiteSpace: "nowrap" }}>
                    <Button size="small" color="secondary" startIcon={<SettingsBackupRestoreRounded />} onClick={() => setToRestore(b)}>
                      Restaurar
                    </Button>
                    <Tooltip title="Eliminar">
                      <IconButton color="error" onClick={() => setToDelete(b)}>
                        <DeleteOutlineRounded />
                      </IconButton>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </Card>

      <ConfirmDialog
        open={!!toRestore}
        danger
        title="¿Restaurar este respaldo?"
        confirmLabel="Sí, restaurar"
        loading={restore.isPending}
        onClose={() => {
          setToRestore(null);
          restore.reset();
        }}
        onConfirm={() => toRestore && restore.mutate(toRestore)}
      >
        <Typography sx={{ mb: 1.5 }}>
          Los datos actuales se reemplazarán por los del <b>{toRestore && formatDateTime(toRestore.createdAt)}</b>.
        </Typography>
        <Typography variant="body2">
          Antes de restaurar se guardará automáticamente un respaldo “pre-restauración”, por si necesitas regresar.
          La aplicación se recargará al terminar.
        </Typography>
        {restore.isError && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {errorMessage(restore.error)}
          </Alert>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={!!toDelete}
        danger
        title="¿Eliminar respaldo?"
        confirmLabel="Eliminar"
        loading={remove.isPending}
        onClose={() => {
          setToDelete(null);
          remove.reset();
        }}
        onConfirm={() => toDelete && remove.mutate(toDelete)}
      >
        <Typography>
          Se borrará el respaldo del <b>{toDelete && formatDateTime(toDelete.createdAt)}</b>. Esta acción no se puede deshacer.
        </Typography>
        {remove.isError && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {errorMessage(remove.error)}
          </Alert>
        )}
      </ConfirmDialog>

      <Snackbar open={!!toast} autoHideDuration={3500} onClose={() => setToast(null)} anchorOrigin={{ vertical: "top", horizontal: "right" }} sx={{ top: { xs: 84 } }}>
        <Alert severity="success" variant="filled" onClose={() => setToast(null)}>
          {toast}
        </Alert>
      </Snackbar>
    </Stack>
  );
}

function AutoBackupForm({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const qc = useQueryClient();
  const [dir, setDir] = useState(settings.backupDir ?? "");
  const [auto, setAuto] = useState(settings.autoBackup);
  const [retention, setRetention] = useState(String(settings.backupRetention));

  useEffect(() => {
    setDir(settings.backupDir ?? "");
    setAuto(settings.autoBackup);
    setRetention(String(settings.backupRetention));
  }, [settings]);

  const dirValid = dir.trim() === "" || /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(dir.trim());
  const retNum = Number(retention);
  const retValid = Number.isInteger(retNum) && retNum >= 1 && retNum <= 365;
  const dirty =
    (dir.trim() || null) !== settings.backupDir || auto !== settings.autoBackup || retNum !== settings.backupRetention;

  const save = useMutation({
    mutationFn: () => api.updateSettings({ backupDir: dir.trim() || null, autoBackup: auto, backupRetention: retNum }),
    onSuccess: (s) => {
      qc.setQueryData(qk.settings, s);
      void qc.invalidateQueries({ queryKey: qk.backups });
      onSaved();
    },
  });

  return (
    <SectionCard icon={<AutorenewRounded />} title="Respaldo automático" subtitle="Se crea uno al iniciar la app si el último tiene más de 24 horas.">
      <Stack spacing={2}>
        <FormControlLabel
          control={<Switch checked={auto} onChange={(e) => setAuto(e.target.checked)} color="secondary" />}
          label={auto ? "Activado: un respaldo diario" : "Desactivado"}
        />
        <Stack direction="row" spacing={2}>
          <TextField
            label="Conservar automáticos"
            value={retention}
            onChange={(e) => setRetention(e.target.value.replace(/\D/g, "").slice(0, 3))}
            error={!retValid}
            helperText={retValid ? "Los más antiguos se eliminan" : "Entre 1 y 365"}
            slotProps={{ htmlInput: { inputMode: "numeric" } }}
            sx={{ maxWidth: 200 }}
          />
          <TextField
            label="Carpeta de respaldos"
            placeholder="Carpeta por defecto"
            value={dir}
            onChange={(e) => setDir(e.target.value)}
            error={!dirValid}
            helperText={dirValid ? "Vacío = carpeta de datos de la app" : "Escribe una ruta completa, p. ej. D:\\Respaldos"}
            slotProps={{ htmlInput: { style: { fontFamily: "monospace" } } }}
          />
        </Stack>
        {save.isError && <Alert severity="error">{errorMessage(save.error)}</Alert>}
        <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
          <Button variant="contained" startIcon={<SaveRounded />} disabled={!dirty || !retValid || !dirValid} loading={save.isPending} onClick={() => save.mutate()}>
            Guardar
          </Button>
        </Box>
      </Stack>
    </SectionCard>
  );
}
