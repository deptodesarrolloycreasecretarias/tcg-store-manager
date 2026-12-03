import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  InputAdornment,
  MenuItem,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import SearchRounded from "@mui/icons-material/SearchRounded";
import PersonAddRounded from "@mui/icons-material/PersonAddRounded";
import GroupsRounded from "@mui/icons-material/GroupsRounded";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { errorMessage } from "../../api/client";
import { api, qk } from "../../api/endpoints";
import type { CustomerSort, CustomerStatus } from "../../api/types";
import { BalanceChip } from "../../components/Credits";
import { CustomerAvatar } from "../../components/CustomerAvatar";
import { NewCustomerDialog } from "../../components/CustomerFormDialog";
import { Kbd } from "../../components/GlobalSearch";
import { PageHeader } from "../../components/PageHeader";
import { useDebounced } from "../../hooks/useDebounced";
import { formatDateTime, formatRelative } from "../../utils/format";

const PAGE_SIZES = [25, 50, 100];

export function CustomersPage() {
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const [text, setText] = useState(sp.get("q") ?? "");
  const [status, setStatus] = useState<CustomerStatus>("active");
  const [sort, setSort] = useState<CustomerSort>("name");
  const [page, setPage] = useState(0);
  const [limit, setLimit] = useState(25);
  const [creating, setCreating] = useState(sp.get("nuevo") === "1");
  const searchRef = useRef<HTMLInputElement>(null);
  const q = useDebounced(text.trim(), 250);

  useEffect(() => setPage(0), [q, status, sort, limit]);

  // Atajo "/" para enfocar el buscador.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === "/" && !(t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable))) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const params = { q, status, sort, limit, offset: page * limit };
  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: qk.customerList(params),
    queryFn: () => api.customers(params),
    placeholderData: keepPreviousData,
  });

  const closeNew = () => {
    setCreating(false);
    if (sp.has("nuevo")) {
      sp.delete("nuevo");
      setSp(sp, { replace: true });
    }
  };

  return (
    <>
      <PageHeader
        title="Clientes"
        subtitle={data ? `${data.total} ${data.total === 1 ? "cliente" : "clientes"}${status === "active" ? " activos" : status === "inactive" ? " desactivados" : ""}` : "Jugadores registrados en la tienda"}
        actions={
          <Button variant="contained" size="large" startIcon={<PersonAddRounded />} onClick={() => setCreating(true)}>
            Nuevo cliente
          </Button>
        }
      />

      <Card>
        <Stack direction="row" spacing={2} alignItems="center" sx={{ p: 2.5, pb: 2 }}>
          <TextField
            inputRef={searchRef}
            autoFocus
            placeholder="Buscar por nombre, apodo, teléfono, correo o ID oficial…"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setText("");
              if (e.key === "Enter" && data?.items.length === 1) navigate(`/clientes/${data.items[0].id}`);
            }}
            slotProps={{
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchRounded color={isFetching ? "secondary" : "action"} />
                  </InputAdornment>
                ),
                endAdornment: <Kbd>/</Kbd>,
                sx: { fontSize: 17, height: 52 },
              },
            }}
            sx={{ flex: 1 }}
          />
          <ToggleButtonGroup exclusive size="small" value={status} onChange={(_, v) => v && setStatus(v)} sx={{ height: 44 }}>
            <ToggleButton value="active" sx={{ px: 1.75 }}>
              Activos
            </ToggleButton>
            <ToggleButton value="inactive" sx={{ px: 1.75 }}>
              Inactivos
            </ToggleButton>
            <ToggleButton value="all" sx={{ px: 1.75 }}>
              Todos
            </ToggleButton>
          </ToggleButtonGroup>
          <TextField select size="small" label="Orden" value={sort} onChange={(e) => setSort(e.target.value as CustomerSort)} sx={{ width: 170 }}>
            <MenuItem value="name">Nombre</MenuItem>
            <MenuItem value="balance">Mayor saldo</MenuItem>
            <MenuItem value="recent">Actividad reciente</MenuItem>
          </TextField>
        </Stack>

        {error && (
          <Alert severity="error" sx={{ mx: 2.5, mb: 2 }}>
            {errorMessage(error)}
          </Alert>
        )}

        <TableContainer sx={{ opacity: isFetching && !isLoading ? 0.7 : 1, transition: "opacity .2s" }}>
          <Table>
            <TableHead>
              <TableRow>
                <TableCell sx={{ pl: 3 }}>Cliente</TableCell>
                <TableCell>Teléfono</TableCell>
                <TableCell align="right">Saldo</TableCell>
                <TableCell align="right" sx={{ pr: 3 }}>
                  Última actividad
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {isLoading &&
                Array.from({ length: 6 }, (_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={4} sx={{ px: 3 }}>
                      <Skeleton height={44} />
                    </TableCell>
                  </TableRow>
                ))}
              {data?.items.map((c) => (
                <TableRow
                  key={c.id}
                  hover
                  tabIndex={0}
                  onClick={() => navigate(`/clientes/${c.id}`)}
                  onKeyDown={(e) => e.key === "Enter" && navigate(`/clientes/${c.id}`)}
                  sx={{ cursor: "pointer", opacity: c.active ? 1 : 0.55, "&:last-child td": { border: 0 } }}
                >
                  <TableCell sx={{ pl: 3, py: 1.25 }}>
                    <Stack direction="row" spacing={1.5} alignItems="center">
                      <CustomerAvatar customer={c} size={42} />
                      <Box sx={{ minWidth: 0 }}>
                        <Stack direction="row" spacing={1} alignItems="center">
                          <Typography fontWeight={700} noWrap>
                            {c.nickname ?? c.name}
                          </Typography>
                          {!c.active && <Chip size="small" label="Inactivo" variant="outlined" sx={{ height: 20, fontSize: 11 }} />}
                        </Stack>
                        {c.nickname && (
                          <Typography variant="body2" color="text.secondary" noWrap>
                            {c.name}
                          </Typography>
                        )}
                      </Box>
                    </Stack>
                  </TableCell>
                  <TableCell sx={{ color: "text.secondary" }}>{c.phone ?? "—"}</TableCell>
                  <TableCell align="right">
                    <BalanceChip value={c.balance} />
                  </TableCell>
                  <TableCell align="right" sx={{ pr: 3, color: "text.secondary", whiteSpace: "nowrap" }}>
                    <Tooltip title={formatDateTime(c.lastActivityAt)}>
                      <span>{c.lastActivityAt ? formatRelative(c.lastActivityAt) : "Sin operaciones"}</span>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              ))}
              {data && data.items.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} sx={{ py: 7, textAlign: "center", border: 0 }}>
                    <GroupsRounded sx={{ fontSize: 48, color: "text.secondary", opacity: 0.4 }} />
                    <Typography color="text.secondary" sx={{ mb: 2 }}>
                      {q ? `Ningún cliente coincide con “${q}”` : "No hay clientes en esta vista"}
                    </Typography>
                    <Button variant="outlined" startIcon={<PersonAddRounded />} onClick={() => setCreating(true)}>
                      {q ? `Registrar “${q}”` : "Registrar cliente"}
                    </Button>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
        {data && data.total > PAGE_SIZES[0] && (
          <TablePagination
            component="div"
            count={data.total}
            page={page}
            onPageChange={(_, p) => setPage(p)}
            rowsPerPage={limit}
            rowsPerPageOptions={PAGE_SIZES}
            onRowsPerPageChange={(e) => setLimit(Number(e.target.value))}
            labelRowsPerPage="Por página"
            labelDisplayedRows={({ from, to, count }) => `${from}–${to} de ${count}`}
          />
        )}
      </Card>

      {creating && (
        <NewCustomerDialog
          open
          initialName={/^\d/.test(q) ? "" : q}
          onClose={closeNew}
          onCreated={(c) => {
            closeNew();
            navigate(`/clientes/${c.id}`);
          }}
        />
      )}
    </>
  );
}
