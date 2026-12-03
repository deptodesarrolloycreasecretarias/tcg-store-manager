import { useState } from "react";
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Skeleton,
  Stack,
  TextField,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import BookmarksRounded from "@mui/icons-material/BookmarksRounded";
import DeleteOutlineRounded from "@mui/icons-material/DeleteOutlineRounded";
import EditRounded from "@mui/icons-material/EditRounded";
import CheckRounded from "@mui/icons-material/CheckRounded";
import CloseRounded from "@mui/icons-material/CloseRounded";
import AddRounded from "@mui/icons-material/AddRounded";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api, qk } from "../../api/endpoints";
import { tournamentsApi, tqk, type TournamentTemplate } from "../../api/tournaments";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { formatMoney } from "../../utils/credits";
import { formatDate } from "../../utils/format";
import { EmptyState, FormatChip, GameDot } from "./common";

/** Listar, renombrar y borrar plantillas, y crear un torneo desde una de ellas. */
export function TemplatesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: tqk.templates, queryFn: tournamentsApi.templates, enabled: open });
  const games = useQuery({ queryKey: qk.games, queryFn: api.games });
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);
  const rename = useMutation({
    mutationFn: (v: { id: number; name: string }) => tournamentsApi.updateTemplate(v.id, { name: v.name }),
    onSuccess: () => {
      setEditing(null);
      void qc.invalidateQueries({ queryKey: tqk.templates });
    },
  });
  const del = useMutation({
    mutationFn: (id: number) => tournamentsApi.deleteTemplate(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: tqk.templates }),
  });
  const color = (t: TournamentTemplate) => games.data?.find((g) => g.id === t.gameId)?.color ?? "#888";

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
        <BookmarksRounded color="secondary" /> Plantillas de torneo
      </DialogTitle>
      <DialogContent>
        {(rename.error || del.error) && <ApiErrorAlert error={rename.error ?? del.error} sx={{ mb: 2 }} />}
        {list.isLoading && [0, 1].map((i) => <Skeleton key={i} height={64} />)}
        {list.data?.length === 0 && <EmptyState icon={<BookmarksRounded />} title="Aún no hay plantillas" message='Al crear un torneo usa "Guardar como plantilla" para reutilizar su configuración.' />}
        <Stack spacing={1}>
          {list.data?.map((t) => (
            <Stack
              key={t.id}
              direction="row"
              spacing={1.5}
              alignItems="center"
              sx={{ p: 1.5, borderRadius: "12px", border: `1px solid ${alpha(color(t), 0.3)}`, background: `linear-gradient(90deg, ${alpha(color(t), 0.1)}, transparent)` }}
            >
              <GameDot color={color(t)} />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                {editing?.id === t.id ? (
                  <TextField
                    size="small"
                    autoFocus
                    value={editing.name}
                    onChange={(e) => setEditing({ id: t.id, name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && editing.name.trim()) rename.mutate({ id: t.id, name: editing.name.trim() });
                      if (e.key === "Escape") setEditing(null);
                    }}
                  />
                ) : (
                  <Typography fontWeight={700} noWrap>
                    {t.name}
                  </Typography>
                )}
                <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 0.5 }}>
                  <Typography variant="caption" color="text.secondary">
                    {t.gameName}
                  </Typography>
                  <FormatChip format={t.config.format} />
                  <Typography variant="caption" color="text.secondary">
                    {t.config.entryFee > 0 ? formatMoney(t.config.entryFee) : "Gratis"} · actualizada {formatDate(t.updatedAt)}
                  </Typography>
                </Stack>
              </Box>
              {editing?.id === t.id ? (
                <>
                  <IconButton color="success" onClick={() => editing.name.trim() && rename.mutate({ id: t.id, name: editing.name.trim() })}>
                    <CheckRounded />
                  </IconButton>
                  <IconButton onClick={() => setEditing(null)}>
                    <CloseRounded />
                  </IconButton>
                </>
              ) : (
                <>
                  <Tooltip title="Renombrar">
                    <IconButton onClick={() => setEditing({ id: t.id, name: t.name })}>
                      <EditRounded fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  <Tooltip title="Borrar">
                    <IconButton color="error" onClick={() => window.confirm(`¿Borrar la plantilla "${t.name}"?`) && del.mutate(t.id)}>
                      <DeleteOutlineRounded fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  <Button variant="contained" color="secondary" startIcon={<AddRounded />} onClick={() => navigate(`/torneos/nuevo?plantilla=${t.id}`)}>
                    Usar
                  </Button>
                </>
              )}
            </Stack>
          ))}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose}>
          Cerrar
        </Button>
      </DialogActions>
    </Dialog>
  );
}
