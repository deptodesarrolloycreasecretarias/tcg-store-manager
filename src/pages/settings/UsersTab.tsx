import { useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  MenuItem,
  Skeleton,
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
} from "@mui/material";
import PersonAddRounded from "@mui/icons-material/PersonAddRounded";
import EditRounded from "@mui/icons-material/EditRounded";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { errorMessage } from "../../api/client";
import { api, qk } from "../../api/endpoints";
import type { Role, UpdateUserRequest, User } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { UserAvatar } from "../../components/UserAvatar";
import { ROLE_LABEL, formatDateTime, formatRelative } from "../../utils/format";

const ROLE_HELP: Record<Role, string> = {
  ADMIN: "Acceso total, incluida la configuración",
  STAFF: "Atiende la tienda: cobros, inscripciones y torneos",
  PANTALLA: "Solo muestra pantallas públicas (rondas, ranking)",
};

export function UsersTab() {
  const { data, isLoading, error } = useQuery({ queryKey: qk.users, queryFn: api.users });
  const [editing, setEditing] = useState<User | "new" | null>(null);
  const { user: me } = useAuth();

  return (
    <Card>
      <Stack direction="row" alignItems="center" sx={{ p: 3, pb: 2 }}>
        <Box sx={{ flex: 1 }}>
          <Typography variant="h6">Usuarios</Typography>
          <Typography variant="body2" color="text.secondary">
            Cada persona entra con su propio PIN. Los usuarios no se borran: se desactivan.
          </Typography>
        </Box>
        <Button variant="contained" startIcon={<PersonAddRounded />} onClick={() => setEditing("new")}>
          Nuevo usuario
        </Button>
      </Stack>

      {error && (
        <Alert severity="error" sx={{ mx: 3, mb: 2 }}>
          {errorMessage(error)}
        </Alert>
      )}

      <TableContainer>
        <Table>
          <TableHead>
            <TableRow>
              <TableCell sx={{ pl: 3 }}>Usuario</TableCell>
              <TableCell>Rol</TableCell>
              <TableCell>Estado</TableCell>
              <TableCell>Último acceso</TableCell>
              <TableCell>Alta</TableCell>
              <TableCell align="right" sx={{ pr: 3 }} />
            </TableRow>
          </TableHead>
          <TableBody>
            {isLoading &&
              [0, 1, 2].map((i) => (
                <TableRow key={i}>
                  <TableCell colSpan={6} sx={{ px: 3 }}>
                    <Skeleton height={40} />
                  </TableCell>
                </TableRow>
              ))}
            {data?.map((u) => (
              <TableRow key={u.id} hover sx={{ opacity: u.active ? 1 : 0.55, "&:last-child td": { border: 0 } }}>
                <TableCell sx={{ pl: 3 }}>
                  <Stack direction="row" spacing={1.5} alignItems="center">
                    <UserAvatar name={u.name} size={38} />
                    <Box>
                      <Typography fontWeight={600}>{u.name}</Typography>
                      {u.id === me?.id && (
                        <Typography variant="caption" color="secondary">
                          Tú
                        </Typography>
                      )}
                    </Box>
                  </Stack>
                </TableCell>
                <TableCell>
                  <Chip
                    size="small"
                    label={ROLE_LABEL[u.role]}
                    color={u.role === "ADMIN" ? "primary" : u.role === "STAFF" ? "secondary" : "default"}
                    variant={u.role === "ADMIN" ? "filled" : "outlined"}
                  />
                </TableCell>
                <TableCell>
                  <Chip size="small" label={u.active ? "Activo" : "Inactivo"} color={u.active ? "success" : "default"} variant="outlined" />
                </TableCell>
                <TableCell>
                  <Tooltip title={formatDateTime(u.lastLoginAt)}>
                    <span>{formatRelative(u.lastLoginAt)}</span>
                  </Tooltip>
                </TableCell>
                <TableCell>{formatDateTime(u.createdAt)}</TableCell>
                <TableCell align="right" sx={{ pr: 3 }}>
                  <Tooltip title="Editar">
                    <IconButton onClick={() => setEditing(u)}>
                      <EditRounded />
                    </IconButton>
                  </Tooltip>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      {editing && <UserDialog user={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function UserDialog({ user, onClose }: { user: User | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { user: me } = useAuth();
  const [name, setName] = useState(user?.name ?? "");
  const [role, setRole] = useState<Role>(user?.role ?? "STAFF");
  const [pin, setPin] = useState("");
  const [active, setActive] = useState(user?.active ?? true);
  const [touched, setTouched] = useState(false);

  const isNew = !user;
  const pinValid = isNew ? /^\d{4,8}$/.test(pin) : pin === "" || /^\d{4,8}$/.test(pin);
  const valid = name.trim().length > 0 && pinValid;

  const mutation = useMutation({
    mutationFn: async () => {
      if (isNew) return api.createUser({ name: name.trim(), role, pin });
      const body: UpdateUserRequest = {};
      if (name.trim() !== user.name) body.name = name.trim();
      if (role !== user.role) body.role = role;
      if (active !== user.active) body.active = active;
      if (pin) body.pin = pin;
      if (Object.keys(body).length === 0) return user;
      return api.updateUser(user.id, body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.users });
      void qc.invalidateQueries({ queryKey: qk.loginUsers });
      onClose();
    },
  });

  const submit = () => {
    setTouched(true);
    if (valid) mutation.mutate();
  };

  return (
    <Dialog open onClose={mutation.isPending ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{isNew ? "Nuevo usuario" : `Editar a ${user.name}`}</DialogTitle>
      <DialogContent>
        <Stack
          spacing={2.5}
          sx={{ pt: 1 }}
          component="form"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Stack direction="row" spacing={2} alignItems="center">
            <UserAvatar name={name || "?"} size={56} />
            <TextField
              autoFocus
              label="Nombre"
              value={name}
              onChange={(e) => setName(e.target.value)}
              error={touched && !name.trim()}
              helperText={touched && !name.trim() ? "El nombre es obligatorio" : " "}
              slotProps={{ htmlInput: { maxLength: 40 } }}
            />
          </Stack>
          <TextField select label="Rol" value={role} onChange={(e) => setRole(e.target.value as Role)} helperText={ROLE_HELP[role]}>
            {(["ADMIN", "STAFF", "PANTALLA"] as Role[]).map((r) => (
              <MenuItem key={r} value={r}>
                {ROLE_LABEL[r]}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            label={isNew ? "PIN" : "Nuevo PIN (opcional)"}
            type="password"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
            error={touched && !pinValid}
            helperText={
              touched && !pinValid
                ? "El PIN debe tener de 4 a 8 dígitos"
                : isNew
                  ? "De 4 a 8 dígitos"
                  : "Déjalo vacío para conservar el PIN actual"
            }
            slotProps={{ htmlInput: { inputMode: "numeric", autoComplete: "new-password", style: { letterSpacing: "0.3em" } } }}
          />
          {!isNew && (
            <FormControlLabel
              control={<Switch checked={active} onChange={(e) => setActive(e.target.checked)} disabled={user.id === me?.id} />}
              label={
                <Box>
                  <Typography>Usuario activo</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {user.id === me?.id
                      ? "No puedes desactivar tu propia cuenta"
                      : "Los inactivos no aparecen en la pantalla de inicio de sesión"}
                  </Typography>
                </Box>
              }
            />
          )}
          {mutation.isError && <Alert severity="error">{errorMessage(mutation.error)}</Alert>}
          <button type="submit" hidden />
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={mutation.isPending}>
          Cancelar
        </Button>
        <Button variant="contained" onClick={submit} loading={mutation.isPending}>
          {isNew ? "Crear usuario" : "Guardar cambios"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
