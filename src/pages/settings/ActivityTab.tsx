import { useState } from "react";
import {
  Alert,
  Box,
  Card,
  Chip,
  LinearProgress,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  Tooltip,
  Typography,
} from "@mui/material";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { errorMessage } from "../../api/client";
import { api, qk } from "../../api/endpoints";
import { formatDateTime, formatRelative } from "../../utils/format";

type ChipColor = "default" | "primary" | "secondary" | "success" | "warning" | "error" | "info";

const ACTION_META: Record<string, { label: string; color: ChipColor }> = {
  SETUP: { label: "Configuración inicial", color: "primary" },
  LOGIN: { label: "Inicio de sesión", color: "success" },
  LOGIN_FAILED: { label: "PIN incorrecto", color: "error" },
  LOGOUT: { label: "Cierre de sesión", color: "default" },
  USER_CREATED: { label: "Usuario creado", color: "secondary" },
  USER_UPDATED: { label: "Usuario editado", color: "secondary" },
  SETTINGS_UPDATED: { label: "Ajustes guardados", color: "info" },
  BACKUP_CREATED: { label: "Respaldo creado", color: "info" },
  BACKUP_RESTORED: { label: "Respaldo restaurado", color: "warning" },
  BACKUP_DELETED: { label: "Respaldo eliminado", color: "warning" },
  POINTS_TABLE_SAVED: { label: "Tabla de puntos guardada", color: "secondary" },
  POINTS_TABLE_DELETED: { label: "Tabla de puntos borrada", color: "warning" },
  RANKING_ADJUSTED: { label: "Ajuste de puntos", color: "secondary" },
  RANKING_ADJUSTMENT_DELETED: { label: "Ajuste de puntos borrado", color: "warning" },
  RANKING_RECALCULATED: { label: "Ranking recalculado", color: "warning" },
  SALE_CREATED: { label: "Venta", color: "success" },
  SALE_CANCELLED: { label: "Venta cancelada", color: "error" },
  INVENTORY_ENTRY: { label: "Entrada de inventario", color: "info" },
  INVENTORY_ADJUSTED: { label: "Ajuste de inventario", color: "warning" },
  CASH_OPENED: { label: "Caja abierta", color: "success" },
  CASH_MOVEMENT: { label: "Movimiento de caja", color: "info" },
  CASH_CLOSED: { label: "Corte de caja", color: "secondary" },
};

const FIELD_LABEL: Record<string, string> = {
  fileName: "Archivo",
  userId: "Usuario",
  name: "Nombre",
  storeName: "Tienda",
  primaryColor: "Color primario",
  secondaryColor: "Color secundario",
  backupDir: "Carpeta",
  backupRetention: "Retención",
  autoBackup: "Automático",
  serverPort: "Puerto",
  month: "Mes",
  points: "Puntos",
  customerId: "Cliente",
  tournaments: "Torneos",
};

function formatDetail(detail: unknown): string {
  if (detail == null || detail === "") return "";
  let d = detail;
  if (typeof d === "string") {
    try {
      d = JSON.parse(d);
    } catch {
      return d as string;
    }
  }
  if (d && typeof d === "object" && !Array.isArray(d)) {
    return Object.entries(d as Record<string, unknown>)
      .map(([k, v]) => `${FIELD_LABEL[k] ?? k}: ${typeof v === "boolean" ? (v ? "sí" : "no") : String(v)}`)
      .join(" · ");
  }
  return String(d);
}

export function ActivityTab() {
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState(25);
  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: qk.activity(rows, page * rows),
    queryFn: () => api.activity(rows, page * rows),
    placeholderData: keepPreviousData,
  });

  return (
    <Card>
      <Box sx={{ p: 3, pb: 2 }}>
        <Typography variant="h6">Bitácora de actividad</Typography>
        <Typography variant="body2" color="text.secondary">
          Quién hizo qué y cuándo. Útil para revisar accesos y cambios importantes.
        </Typography>
      </Box>
      <Box sx={{ height: 3 }}>{isFetching && !isLoading && <LinearProgress color="secondary" />}</Box>
      {error && (
        <Alert severity="error" sx={{ mx: 3, my: 2 }}>
          {errorMessage(error)}
        </Alert>
      )}
      <TableContainer>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell sx={{ pl: 3, py: 1.5 }}>Fecha</TableCell>
              <TableCell>Usuario</TableCell>
              <TableCell>Acción</TableCell>
              <TableCell>Detalle</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {isLoading &&
              Array.from({ length: 6 }, (_, i) => (
                <TableRow key={i}>
                  <TableCell colSpan={4} sx={{ px: 3 }}>
                    <Skeleton height={32} />
                  </TableCell>
                </TableRow>
              ))}
            {data?.items.length === 0 && (
              <TableRow>
                <TableCell colSpan={4} sx={{ textAlign: "center", py: 5, color: "text.secondary" }}>
                  Sin actividad registrada.
                </TableCell>
              </TableRow>
            )}
            {data?.items.map((a) => {
              const meta = ACTION_META[a.action] ?? { label: a.action, color: "default" as ChipColor };
              return (
                <TableRow key={a.id} hover>
                  <TableCell sx={{ pl: 3, py: 1.25, whiteSpace: "nowrap" }}>
                    <Tooltip title={formatRelative(a.createdAt)}>
                      <span>{formatDateTime(a.createdAt)}</span>
                    </Tooltip>
                  </TableCell>
                  <TableCell>{a.userName ?? <Typography component="span" color="text.secondary">Sistema</Typography>}</TableCell>
                  <TableCell>
                    <Chip size="small" variant="outlined" color={meta.color} label={meta.label} />
                  </TableCell>
                  <TableCell sx={{ color: "text.secondary", maxWidth: 420, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {formatDetail(a.detail)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
      <TablePagination
        component="div"
        count={data?.total ?? 0}
        page={page}
        onPageChange={(_, p) => setPage(p)}
        rowsPerPage={rows}
        onRowsPerPageChange={(e) => {
          setRows(Number(e.target.value));
          setPage(0);
        }}
        rowsPerPageOptions={[25, 50, 100]}
        labelRowsPerPage="Filas por página"
        labelDisplayedRows={({ from, to, count }) => `${from}–${to} de ${count}`}
      />
    </Card>
  );
}
