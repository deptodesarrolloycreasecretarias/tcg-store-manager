import { useEffect, useState } from "react";
import { Alert, Box, Card, Chip, IconButton, MenuItem, Stack, TablePagination, TextField, Tooltip, Typography } from "@mui/material";
import FilterAltOffRounded from "@mui/icons-material/FilterAltOffRounded";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api, qk } from "../../api/endpoints";
import type { CustomerSummary, OperationType } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { CustomerPicker } from "../../components/CustomerPicker";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { OperationsTable } from "../../components/OperationsTable";
import { OP_TYPES, OP_TYPE_META, formatSignedCredits, sumCredits } from "../../utils/credits";
import { localDate } from "../../utils/dates";

/** Diario de operaciones. El STAFF solo ve las de hoy (el servidor lo limita). */
export function JournalTab() {
  const { isAdmin } = useAuth();
  const today = localDate();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [type, setType] = useState<OperationType | "">("");
  const [customer, setCustomer] = useState<CustomerSummary | null>(null);
  const [userId, setUserId] = useState<number | "">("");
  const [page, setPage] = useState(0);
  const [limit, setLimit] = useState(25);

  useEffect(() => setPage(0), [from, to, type, customer, userId, limit]);

  const { data: users } = useQuery({ queryKey: qk.users, queryFn: api.users, enabled: isAdmin });
  const params = {
    from: isAdmin ? from || undefined : today,
    to: isAdmin ? to || undefined : today,
    type: type || undefined,
    customerId: customer?.id,
    userId: userId || undefined,
    limit,
    offset: page * limit,
  };
  const { data, isLoading, error } = useQuery({
    queryKey: qk.operationList(params),
    queryFn: () => api.operations(params),
    placeholderData: keepPreviousData,
  });

  const filtered = (isAdmin && (from !== today || to !== today)) || !!type || !!customer || !!userId;
  const pageNet = data ? sumCredits(data.items.filter((o) => o.reversedById === null).map((o) => o.total)) : 0;

  return (
    <Card>
      <Stack direction="row" spacing={1.25} alignItems="center" sx={{ p: 2, pb: 1.5 }} flexWrap="wrap" useFlexGap>
        {isAdmin ? (
          <>
            <TextField size="small" type="date" label="Desde" value={from} onChange={(e) => setFrom(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} sx={{ width: 155 }} />
            <TextField size="small" type="date" label="Hasta" value={to} onChange={(e) => setTo(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} sx={{ width: 155 }} />
          </>
        ) : (
          <Chip label="Hoy" color="secondary" variant="outlined" />
        )}
        <TextField select size="small" label="Tipo" slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }} value={type} onChange={(e) => setType(e.target.value as OperationType | "")} sx={{ width: 140 }}>
          <MenuItem value="">Todos</MenuItem>
          {OP_TYPES.map((t) => (
            <MenuItem key={t} value={t}>
              {OP_TYPE_META[t].label}
            </MenuItem>
          ))}
        </TextField>
        <Box sx={{ width: 240 }}>
          <CustomerPicker value={customer} onChange={setCustomer} size="small" placeholder="Todos" includeInactive />
        </Box>
        {isAdmin && (
          <TextField select size="small" label="Usuario" slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }} value={userId} onChange={(e) => setUserId(e.target.value === "" ? "" : Number(e.target.value))} sx={{ width: 150 }}>
            <MenuItem value="">Todos</MenuItem>
            {users?.map((u) => (
              <MenuItem key={u.id} value={u.id}>
                {u.name}
              </MenuItem>
            ))}
          </TextField>
        )}
        {filtered && (
          <Tooltip title="Quitar filtros">
            <IconButton
              onClick={() => {
                setFrom(today);
                setTo(today);
                setType("");
                setCustomer(null);
                setUserId("");
              }}
            >
              <FilterAltOffRounded />
            </IconButton>
          </Tooltip>
        )}
        <Box sx={{ flex: 1 }} />
        {data && (
          <Typography variant="body2" color="text.secondary">
            {data.total} {data.total === 1 ? "operación" : "operaciones"}
            {data.items.length > 0 && ` · Neto en esta página ${formatSignedCredits(pageNet)}`}
          </Typography>
        )}
      </Stack>
      {!isAdmin && (
        <Alert severity="info" variant="outlined" sx={{ mx: 2, mb: 1.5, py: 0 }}>
          Como staff ves las operaciones de hoy. El historial completo está disponible para administradores.
        </Alert>
      )}
      {error && <ApiErrorAlert error={error} sx={{ mx: 2, mb: 2 }} />}
      <OperationsTable
        operations={data?.items}
        loading={isLoading}
        showCustomer
        canReverse={isAdmin}
        dense
        emptyText={filtered ? "No hay operaciones con estos filtros" : "Todavía no hay operaciones hoy"}
      />
      {data && data.total > 25 && (
        <TablePagination
          component="div"
          count={data.total}
          page={page}
          onPageChange={(_, p) => setPage(p)}
          rowsPerPage={limit}
          rowsPerPageOptions={[25, 50, 100]}
          onRowsPerPageChange={(e) => setLimit(Number(e.target.value))}
          labelRowsPerPage="Por página"
          labelDisplayedRows={({ from: f, to: t, count }) => `${f}–${t} de ${count}`}
        />
      )}
    </Card>
  );
}
