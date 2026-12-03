import { Suspense, lazy, useEffect, useRef, useState, type ReactElement } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  IconButton,
  ListItemIcon,
  Menu,
  MenuItem,
  Skeleton,
  Stack,
  Tab,
  Tabs,
  TablePagination,
  TextField,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import ArrowBackRounded from "@mui/icons-material/ArrowBackRounded";
import AddCardRounded from "@mui/icons-material/AddCardRounded";
import PointOfSaleRounded from "@mui/icons-material/PointOfSaleRounded";
import TuneRounded from "@mui/icons-material/TuneRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import PhotoCameraRounded from "@mui/icons-material/PhotoCameraRounded";
import DeleteOutlineRounded from "@mui/icons-material/DeleteOutlineRounded";
import PhoneRounded from "@mui/icons-material/PhoneRounded";
import CakeRounded from "@mui/icons-material/CakeRounded";
import MailRounded from "@mui/icons-material/MailRounded";
import ReceiptLongRounded from "@mui/icons-material/ReceiptLongRounded";
import EditNoteRounded from "@mui/icons-material/EditNoteRounded";
import FilterAltOffRounded from "@mui/icons-material/FilterAltOffRounded";
import LeaderboardRounded from "@mui/icons-material/LeaderboardRounded";
import ShoppingBagRounded from "@mui/icons-material/ShoppingBagRounded";
import { CustomerPurchasesTab } from "../sales/CustomerPurchasesTab";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import { ApiError, errorMessage } from "../../api/client";
import { api, qk } from "../../api/endpoints";
import { invalidateCustomers } from "../../api/invalidate";
import type { Customer, OperationType } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { BigBalance } from "../../components/Credits";
import { CustomerAvatar } from "../../components/CustomerAvatar";
import { CustomerFields, customerToForm, formToUpdate, nicknameConflict, validateCustomerForm } from "../../components/CustomerForm";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { OperationDialog } from "../../components/OperationDialog";
import { OperationsTable } from "../../components/OperationsTable";
import { CustomerTournamentsTab } from "../tournaments/Widgets";
import { PhotoCropDialog } from "../../components/PhotoCropDialog";
import { SectionCard } from "../../components/SectionCard";
import { useToast } from "../../components/Toast";
import { OP_TYPES, OP_TYPE_META, formatCredits } from "../../utils/credits";
import { formatBirthday } from "../../utils/dates";
import { formatDate, formatRelative } from "../../utils/format";

type DialogMode = "RECARGA" | "AJUSTE" | "PREMIO" | null;

// Usa @mui/x-charts: se carga aparte.
const CustomerRankingTab = lazy(() => import("../ranking/CustomerRankingTab").then((m) => ({ default: m.CustomerRankingTab })));

export function CustomerDetailPage() {
  const { id: idParam } = useParams();
  const id = Number(idParam);
  const navigate = useNavigate();
  const { data: c, isLoading, error } = useQuery({
    queryKey: qk.customer(id),
    queryFn: () => api.customer(id),
    enabled: Number.isInteger(id) && id > 0,
  });

  if (isLoading) return <Skeleton variant="rounded" height={260} />;
  if (error || !c)
    return (
      <Alert
        severity={error instanceof ApiError && error.status === 404 ? "warning" : "error"}
        action={
          <Button color="inherit" onClick={() => navigate("/clientes")}>
            Volver a clientes
          </Button>
        }
      >
        {error ? errorMessage(error) : "Cliente no encontrado"}
      </Alert>
    );
  return <CustomerView customer={c} />;
}

function CustomerView({ customer: c }: { customer: Customer }) {
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const [tab, setTab] = useState<"movimientos" | "compras" | "datos" | "torneos" | "ranking">("movimientos");
  const [dialog, setDialog] = useState<DialogMode>(null);

  return (
    <Stack spacing={2.5}>
      <Box>
        <Button color="inherit" startIcon={<ArrowBackRounded />} onClick={() => navigate(-1)} sx={{ color: "text.secondary", ml: -1 }}>
          Volver
        </Button>
      </Box>
      <Card
        sx={(t) => ({
          position: "relative",
          overflow: "hidden",
          background: `linear-gradient(120deg, ${alpha(t.palette.secondary.main, 0.18)} 0%, ${alpha(t.palette.surface.raised, 0.88)} 50%, ${alpha(t.palette.primary.main, 0.16)} 100%)`,
        })}
      >
        <CardContent sx={{ p: 3, "&:last-child": { pb: 3 } }}>
          <Stack direction="row" spacing={3} alignItems="center">
            <PhotoControl customer={c} />
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Stack direction="row" spacing={1.25} alignItems="center">
                <Typography variant="h4" noWrap sx={{ lineHeight: 1.1 }}>
                  {c.nickname ?? c.name}
                </Typography>
                {!c.active && <Chip label="Desactivado" color="warning" variant="outlined" size="small" />}
              </Stack>
              {c.nickname && (
                <Typography color="text.secondary" sx={{ fontSize: 17, mt: 0.25 }}>
                  {c.name}
                </Typography>
              )}
              <Stack direction="row" spacing={2} sx={{ mt: 1, color: "text.secondary" }} flexWrap="wrap" useFlexGap>
                {c.phone && <Meta icon={<PhoneRounded />} text={c.phone} />}
                {c.email && <Meta icon={<MailRounded />} text={c.email} />}
                {c.birthday && <Meta icon={<CakeRounded />} text={formatBirthday(c.birthday)} />}
              </Stack>
              {c.officialIds.length > 0 && <OfficialIdChips customer={c} />}
            </Box>
            <Stack alignItems="flex-end" spacing={1.5} sx={{ flexShrink: 0 }}>
              <BigBalance value={c.balance} size={48} />
              <Stack direction="row" spacing={1}>
                <Button variant="contained" color="secondary" startIcon={<AddCardRounded />} disabled={!c.active} onClick={() => setDialog("RECARGA")}>
                  Recargar
                </Button>
                <Button variant="contained" startIcon={<PointOfSaleRounded />} disabled={!c.active} onClick={() => navigate(`/vender?cliente=${c.id}`)}>
                  Vender
                </Button>
              </Stack>
              {isAdmin && (
                <Stack direction="row" spacing={1}>
                  <Button size="small" color="inherit" startIcon={<TuneRounded />} disabled={!c.active} onClick={() => setDialog("AJUSTE")}>
                    Ajustar
                  </Button>
                  <Button size="small" color="warning" startIcon={<EmojiEventsRounded />} disabled={!c.active} onClick={() => setDialog("PREMIO")}>
                    Premio
                  </Button>
                </Stack>
              )}
            </Stack>
          </Stack>
          <Stack direction="row" spacing={4} sx={{ mt: 2.5, pt: 2, borderTop: `1px solid ${alpha("#fff", 0.07)}` }}>
            <Stat label="Operaciones" value={String(c.stats.operations)} />
            <Stat label="Total recargado" value={formatCredits(c.stats.totalRecharged)} />
            <Stat label="Total consumido" value={formatCredits(c.stats.totalSpent)} />
            <Stat label="Última actividad" value={c.lastActivityAt ? formatRelative(c.lastActivityAt) : "—"} />
            <Stat label="Cliente desde" value={formatDate(c.createdAt)} />
          </Stack>
        </CardContent>
      </Card>

      <Box
        sx={(t) => ({
          borderRadius: "16px",
          px: 1,
          background: alpha(t.palette.surface.main, 0.7),
          border: `1px solid ${alpha("#fff", 0.06)}`,
        })}
      >
        <Tabs value={tab} onChange={(_, v) => setTab(v)} sx={{ "& .MuiTabs-indicator": { height: 3, borderRadius: 3 } }}>
          <Tab value="movimientos" label="Movimientos" icon={<ReceiptLongRounded />} iconPosition="start" />
          <Tab value="compras" label="Compras" icon={<ShoppingBagRounded />} iconPosition="start" />
          <Tab value="datos" label="Datos" icon={<EditNoteRounded />} iconPosition="start" />
          <Tab
            value="torneos"
            label="Torneos"
            icon={<EmojiEventsRounded />}
            iconPosition="start"
          />
          <Tab value="ranking" label="Ranking" icon={<LeaderboardRounded />} iconPosition="start" />
        </Tabs>
      </Box>

      <Box key={tab} className="gg-fade-up">
        {tab === "movimientos" && <MovementsTab customer={c} />}
        {tab === "compras" && <CustomerPurchasesTab customerId={c.id} />}
        {tab === "datos" && <DataTab customer={c} />}
        {tab === "torneos" && <CustomerTournamentsTab customerId={c.id} />}
        {tab === "ranking" && (
          <Suspense fallback={<Skeleton variant="rounded" height={320} />}>
            <CustomerRankingTab customer={c} />
          </Suspense>
        )}
      </Box>

      <OperationDialog customer={c} mode={dialog} onClose={() => setDialog(null)} />
    </Stack>
  );
}

function Meta({ icon, text }: { icon: ReactElement; text: string }) {
  return (
    <Stack direction="row" spacing={0.75} alignItems="center" sx={{ "& svg": { fontSize: 18, opacity: 0.8 } }}>
      {icon}
      <Typography variant="body2">{text}</Typography>
    </Stack>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      <Typography fontWeight={700} sx={{ fontFamily: '"Oxanium", sans-serif', fontSize: 17 }}>
        {value}
      </Typography>
    </Box>
  );
}

function OfficialIdChips({ customer }: { customer: Customer }) {
  const { data: games } = useQuery({ queryKey: qk.games, queryFn: api.games });
  return (
    <Stack direction="row" spacing={1} sx={{ mt: 1.25 }} flexWrap="wrap" useFlexGap>
      {customer.officialIds.map((o) => {
        const color = games?.find((g) => g.id === o.gameId)?.color ?? "#9AA3B5";
        return (
          <Tooltip key={o.gameId} title={`ID oficial de ${o.gameName}`}>
            <Chip
              size="small"
              label={
                <span>
                  <b>{o.gameName}</b> · {o.officialId}
                </span>
              }
              sx={{ color: "#fff", background: alpha(color, 0.18), border: `1px solid ${alpha(color, 0.5)}`, fontWeight: 500 }}
              avatar={<Box sx={{ width: "8px !important", height: "8px !important", borderRadius: "50%", bgcolor: color, ml: "10px !important" }} />}
            />
          </Tooltip>
        );
      })}
    </Stack>
  );
}

function PhotoControl({ customer: c }: { customer: Customer }) {
  const qc = useQueryClient();
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [menu, setMenu] = useState<HTMLElement | null>(null);

  const onUpdated = (updated: Customer) => {
    qc.setQueryData(qk.customer(c.id), updated);
    invalidateCustomers(qc);
  };
  const del = useMutation({
    mutationFn: () => api.deleteCustomerPhoto(c.id),
    onSuccess: () => {
      onUpdated({ ...c, hasPhoto: false, photoVersion: null });
      toast({ message: "Foto eliminada" });
    },
    onError: (e) => toast({ severity: "error", message: errorMessage(e) }),
  });

  return (
    <Box sx={{ position: "relative", flexShrink: 0 }}>
      <CustomerAvatar customer={c} size={112} sx={{ fontSize: 40, border: `3px solid ${alpha("#fff", 0.2)}` }} />
      <Tooltip title={c.hasPhoto ? "Cambiar foto" : "Agregar foto"}>
        <IconButton
          onClick={(e) => (c.hasPhoto ? setMenu(e.currentTarget) : inputRef.current?.click())}
          sx={(t) => ({
            position: "absolute",
            right: -2,
            bottom: -2,
            background: t.palette.secondary.main,
            color: "#fff",
            border: `3px solid ${t.palette.surface.raised}`,
            "&:hover": { background: t.palette.secondary.dark },
          })}
          size="small"
        >
          <PhotoCameraRounded fontSize="small" />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
        <MenuItem
          onClick={() => {
            setMenu(null);
            inputRef.current?.click();
          }}
        >
          <ListItemIcon>
            <PhotoCameraRounded fontSize="small" />
          </ListItemIcon>
          Cambiar foto
        </MenuItem>
        <MenuItem
          onClick={() => {
            setMenu(null);
            del.mutate();
          }}
        >
          <ListItemIcon>
            <DeleteOutlineRounded fontSize="small" />
          </ListItemIcon>
          Quitar foto
        </MenuItem>
      </Menu>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = "";
          if (f && !f.type.startsWith("image/")) {
            toast({ severity: "error", message: "El archivo no es una imagen" });
            return;
          }
          setFile(f);
        }}
      />
      <PhotoCropDialog
        file={file}
        onClose={() => setFile(null)}
        onConfirm={async (blob) => {
          const updated = await api.uploadCustomerPhoto(c.id, blob);
          onUpdated(updated);
          toast({ message: "Foto actualizada" });
        }}
      />
    </Box>
  );
}

function MovementsTab({ customer }: { customer: Customer }) {
  const { isAdmin } = useAuth();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [type, setType] = useState<OperationType | "">("");
  const [page, setPage] = useState(0);
  const limit = 25;
  useEffect(() => setPage(0), [from, to, type]);
  const params = { from: from || undefined, to: to || undefined, type: type || undefined, limit, offset: page * limit };
  const { data, isLoading, error } = useQuery({
    queryKey: qk.customerOperations(customer.id, params),
    queryFn: () => api.customerOperations(customer.id, params),
    placeholderData: keepPreviousData,
  });
  const filtered = !!(from || to || type);

  return (
    <Card>
      <Stack direction="row" spacing={1.5} alignItems="center" sx={{ p: 2.5, pb: 1.5 }}>
        <Typography variant="h6" sx={{ flex: 1 }}>
          Movimientos
        </Typography>
        <TextField size="small" type="date" label="Desde" value={from} onChange={(e) => setFrom(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} sx={{ width: 160 }} />
        <TextField size="small" type="date" label="Hasta" value={to} onChange={(e) => setTo(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} sx={{ width: 160 }} />
        <TextField select size="small" label="Tipo" slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }} value={type} onChange={(e) => setType(e.target.value as OperationType | "")} sx={{ width: 150 }}>
          <MenuItem value="">Todos</MenuItem>
          {OP_TYPES.map((t) => (
            <MenuItem key={t} value={t}>
              {OP_TYPE_META[t].label}
            </MenuItem>
          ))}
        </TextField>
        {filtered && (
          <Tooltip title="Quitar filtros">
            <IconButton
              onClick={() => {
                setFrom("");
                setTo("");
                setType("");
              }}
            >
              <FilterAltOffRounded />
            </IconButton>
          </Tooltip>
        )}
      </Stack>
      {error && <ApiErrorAlert error={error} sx={{ mx: 2.5, mb: 2 }} />}
      <OperationsTable
        operations={data?.items}
        loading={isLoading}
        canReverse={isAdmin}
        emptyText={filtered ? "No hay movimientos con estos filtros" : "Este cliente aún no tiene movimientos"}
      />
      {data && data.total > limit && (
        <TablePagination
          component="div"
          count={data.total}
          page={page}
          onPageChange={(_, p) => setPage(p)}
          rowsPerPage={limit}
          rowsPerPageOptions={[limit]}
          labelDisplayedRows={({ from: f, to: t, count }) => `${f}–${t} de ${count}`}
        />
      )}
    </Card>
  );
}

function DataTab({ customer: c }: { customer: Customer }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { isAdmin } = useAuth();
  const [form, setForm] = useState(() => customerToForm(c));
  const [confirmActive, setConfirmActive] = useState(false);
  const initial = JSON.stringify(customerToForm(c));
  const dirty = JSON.stringify(form) !== initial;
  const valid = Object.keys(validateCustomerForm(form)).length === 0;

  // Solo reiniciar el formulario si el cliente se editó (no en cada recarga del saldo).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setForm(customerToForm(c)), [c.updatedAt]);

  const save = useMutation({
    mutationFn: () => api.updateCustomer(c.id, formToUpdate(form)),
    onSuccess: (u) => {
      qc.setQueryData(qk.customer(c.id), u);
      invalidateCustomers(qc);
      toast({ message: "Datos guardados" });
    },
  });
  const toggle = useMutation({
    mutationFn: () => api.updateCustomer(c.id, { active: !c.active }),
    onSuccess: (u) => {
      qc.setQueryData(qk.customer(c.id), u);
      invalidateCustomers(qc);
      setConfirmActive(false);
      toast({ message: u.active ? "Cliente reactivado" : "Cliente desactivado" });
    },
  });

  return (
    <Stack spacing={2.5}>
      <SectionCard icon={<EditNoteRounded />} title="Datos del cliente" subtitle={`Registrado el ${formatDate(c.createdAt)} · Última edición ${formatRelative(c.updatedAt)}`}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty && valid) save.mutate();
          }}
        >
          <CustomerFields value={form} onChange={setForm} serverError={save.error} showErrors />
          {save.error && !nicknameConflict(save.error) ? <ApiErrorAlert error={save.error} sx={{ mt: 2 }} /> : null}
          <Stack direction="row" spacing={1.5} justifyContent="flex-end" sx={{ mt: 2.5 }}>
            <Button color="inherit" disabled={!dirty || save.isPending} onClick={() => setForm(customerToForm(c))}>
              Descartar cambios
            </Button>
            <Button type="submit" variant="contained" disabled={!dirty || !valid} loading={save.isPending}>
              Guardar
            </Button>
          </Stack>
        </form>
      </SectionCard>

      {isAdmin && (
        <SectionCard
          title={c.active ? "Desactivar cliente" : "Reactivar cliente"}
          subtitle={
            c.active
              ? "Un cliente desactivado no aparece en las búsquedas ni puede recargar ni comprar. Su historial se conserva."
              : "El cliente volverá a aparecer en las búsquedas y podrá usar sus créditos."
          }
          action={
            <Button variant="outlined" color={c.active ? "warning" : "success"} onClick={() => setConfirmActive(true)}>
              {c.active ? "Desactivar" : "Reactivar"}
            </Button>
          }
        >
          {c.active && c.balance !== 0 && (
            <Alert severity="warning" variant="outlined">
              Tiene un saldo de {formatCredits(c.balance)}. Considera ajustarlo antes de desactivarlo.
            </Alert>
          )}
        </SectionCard>
      )}

      <ConfirmDialog
        open={confirmActive}
        danger={c.active}
        title={c.active ? "¿Desactivar cliente?" : "¿Reactivar cliente?"}
        confirmLabel={c.active ? "Desactivar" : "Reactivar"}
        loading={toggle.isPending}
        onClose={() => setConfirmActive(false)}
        onConfirm={() => toggle.mutate()}
      >
        {c.nickname ?? c.name}
        {toggle.error ? <ApiErrorAlert error={toggle.error} sx={{ mt: 2 }} /> : null}
      </ConfirmDialog>
    </Stack>
  );
}
