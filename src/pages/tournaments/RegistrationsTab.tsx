import { useMemo, useRef, useState } from "react";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  IconButton,
  InputAdornment,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import PersonAddRounded from "@mui/icons-material/PersonAddRounded";
import HowToRegRounded from "@mui/icons-material/HowToRegRounded";
import PersonRemoveRounded from "@mui/icons-material/PersonRemoveRounded";
import LogoutRounded from "@mui/icons-material/LogoutRounded";
import UndoRounded from "@mui/icons-material/UndoRounded";
import SearchRounded from "@mui/icons-material/SearchRounded";
import GroupsRounded from "@mui/icons-material/GroupsRounded";
import SavingsRounded from "@mui/icons-material/SavingsRounded";
import PaymentsRounded from "@mui/icons-material/PaymentsRounded";
import AccountBalanceWalletRounded from "@mui/icons-material/AccountBalanceWalletRounded";
import RedeemRounded from "@mui/icons-material/RedeemRounded";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { errorMessage, insufficientCredits } from "../../api/client";
import { invalidateTournament, tournamentsApi, type PaymentMethod, type Registration, type TournamentDetail } from "../../api/tournaments";
import { sqk, statsApi } from "../../api/stats";
import type { CustomerSummary } from "../../api/types";
import { BalanceChip } from "../../components/Credits";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { NewCustomerDialog } from "../../components/CustomerFormDialog";
import { CustomerPicker } from "../../components/CustomerPicker";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { useToast } from "../../components/Toast";
import { formatCredits, formatMoney, sumCredits } from "../../utils/credits";
import { normalizeSearch } from "../../utils/format";
import { DISPLAY, EmptyState, PlayerCell } from "./common";
import { useDetailMutation } from "./useDetailMutation";

export function RegistrationsTab({ d }: { d: TournamentDetail }) {
  const t = d.tournament;
  const id = t.id;
  const qc = useQueryClient();
  const toast = useToast();
  const fee = t.config.entryFee;
  const [customer, setCustomer] = useState<CustomerSummary | null>(null);
  const [deck, setDeck] = useState("");
  // El efectivo es el medio principal; el crédito de la tienda es opcional.
  const [payment, setPayment] = useState<PaymentMethod>("CASH");
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState("");
  const [confirm, setConfirm] = useState<{ kind: "remove" | "drop"; reg: Registration } | null>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const already = customer ? d.registrations.some((r) => r.customerId === customer.id) : false;

  const reg = useMutation({
    mutationFn: (method: PaymentMethod) =>
      tournamentsApi.register(id, { customerId: customer!.id, deck: deck.trim() || undefined, payment: fee > 0 ? method : undefined }),
    onSuccess: (r) => {
      invalidateTournament(qc, id, { money: fee > 0 && r.feeOperationId !== null });
      if (r.deck) void qc.invalidateQueries({ queryKey: sqk.archetypes(t.gameId) });
      toast({ title: "Inscrito", message: `${r.displayName}${r.joinedRound > 1 ? ` · entra en la ronda ${r.joinedRound}` : ""}${paidText(r)}` });
      setCustomer(null);
      setDeck("");
      setPayment("CASH");
      reg.reset();
      setTimeout(() => pickerRef.current?.focus(), 50);
    },
  });
  const ins = insufficientCredits(reg.error);

  const remove = useMutation({
    mutationFn: (r: Registration) => tournamentsApi.unregister(id, r.id),
    onSuccess: (_, r) => {
      invalidateTournament(qc, id, { money: r.feeOperationId !== null });
      toast({ message: `${r.displayName} ya no está inscrito${r.feeOperationId && !r.feeRefunded ? `; se le devolvieron ${formatCredits(r.amountPaid)}` : r.paymentMethod === "CASH" ? `; devuélvele ${formatMoney(r.amountPaid)} en efectivo` : ""}` });
      setConfirm(null);
    },
    onError: (e) => toast({ severity: "error", message: errorMessage(e) }),
  });
  const drop = useDetailMutation((r: Registration) => tournamentsApi.drop(id, r.id), { success: (_, r) => `${r.displayName} se retiró del torneo`, onSuccess: () => setConfirm(null) });
  const undrop = useDetailMutation((r: Registration) => tournamentsApi.undrop(id, r.id), { success: (_, r) => `${r.displayName} vuelve al torneo` });
  const patch = useMutation({
    mutationFn: (v: { r: Registration; deck?: string | null; fixedTable?: number | null }) => tournamentsApi.updateRegistration(id, v.r.id, { deck: v.deck, fixedTable: v.fixedTable }),
    onSuccess: () => invalidateTournament(qc, id),
    onError: (e) => toast({ severity: "error", message: errorMessage(e) }),
  });

  const list = useMemo(() => {
    const q = normalizeSearch(filter);
    return [...d.registrations]
      .filter((r) => !q || normalizeSearch(`${r.displayName} ${r.name} ${r.deck ?? ""}`).includes(q))
      .sort((a, b) => Number(a.droppedAfterRound !== null) - Number(b.droppedAfterRound !== null) || a.displayName.localeCompare(b.displayName, "es"));
  }, [d.registrations, filter]);
  const active = d.registrations.filter((r) => r.droppedAfterRound === null).length;
  const cash = sumCredits(d.registrations.filter((r) => r.paymentMethod === "CASH").map((r) => r.amountPaid));
  const credit = sumCredits(d.registrations.filter((r) => r.paymentMethod === "CREDIT" && !r.feeRefunded).map((r) => r.amountPaid));
  const free = d.registrations.filter((r) => r.paymentMethod === "FREE").length;
  const collectedSub = [credit > 0 && `${formatCredits(credit)} en crédito`, free > 0 && `${free} cortesía${free === 1 ? "" : "s"}`].filter(Boolean).join(" · ") || undefined;
  const pre = t.status === "REGISTRATION";
  const canAdd = d.actions.canRegister;
  const deckLabel = t.config.decklist === "LIST" ? "Lista del mazo" : "Mazo (arquetipo)";

  const submit = () => {
    if (customer && !already && !reg.isPending) reg.mutate(payment);
  };

  return (
    <Stack spacing={2}>
      {canAdd ? (
        <Card>
          <CardContent sx={{ p: 2.25, "&:last-child": { pb: 2.25 } }}>
            <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1.75 }}>
              <HowToRegRounded color="secondary" />
              <Typography variant="h6" sx={{ flex: 1 }}>
                {pre ? "Inscribir jugador" : "Inscripción tardía"}
              </Typography>
              {!pre && <Chip size="small" color="warning" variant="outlined" label={`Entra en la ronda ${(t.currentRound ?? 0) + 1}`} />}
            </Stack>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              <Stack direction="row" spacing={1.5} alignItems="flex-start">
                <Box sx={{ flex: 1.4, minWidth: 0 }}>
                  <CustomerPicker
                    value={customer}
                    onChange={(c) => {
                      setCustomer(c);
                      reg.reset();
                    }}
                    inputRef={pickerRef}
                    autoFocus
                    label="Cliente"
                  />
                </Box>
                {t.config.decklist === "ARCHETYPE" && <DeckField gameId={t.gameId} label={deckLabel} value={deck} onChange={setDeck} />}
                {t.config.decklist === "LIST" && <TextField label={deckLabel} value={deck} onChange={(e) => setDeck(e.target.value)} sx={{ flex: 1 }} slotProps={{ htmlInput: { maxLength: 4000 } }} />}
                <Button variant="contained" size="large" type="submit" disabled={!customer || already} loading={reg.isPending} startIcon={<HowToRegRounded />} sx={{ minHeight: 56, px: 3, flexShrink: 0 }}>
                  Inscribir
                </Button>
                <Tooltip title="Registrar un cliente nuevo">
                  <Button variant="outlined" color="secondary" sx={{ minHeight: 56, flexShrink: 0 }} onClick={() => setCreating(true)} startIcon={<PersonAddRounded />}>
                    Nuevo
                  </Button>
                </Tooltip>
              </Stack>
            </form>
            {customer && (
              <Stack direction="row" spacing={2} alignItems="center" sx={{ mt: 1.5 }} className="gg-fade-up">
                <Typography variant="body2" color="text.secondary">
                  Saldo de {customer.nickname ?? customer.name}:
                </Typography>
                <BalanceChip value={customer.balance} />
                {fee > 0 && (
                  <ToggleButtonGroup exclusive size="small" value={payment} onChange={(_, v: PaymentMethod | null) => v && (setPayment(v), reg.reset())} aria-label="Forma de pago">
                    <ToggleButton value="CASH" sx={{ px: 1.5, gap: 0.75 }}>
                      <PaymentsRounded fontSize="small" /> Efectivo {formatMoney(fee)}
                    </ToggleButton>
                    <ToggleButton value="CREDIT" sx={{ px: 1.5, gap: 0.75 }}>
                      <AccountBalanceWalletRounded fontSize="small" /> Crédito {formatCredits(fee)}
                    </ToggleButton>
                    <ToggleButton value="FREE" sx={{ px: 1.5, gap: 0.75 }}>
                      <RedeemRounded fontSize="small" /> Cortesía
                    </ToggleButton>
                  </ToggleButtonGroup>
                )}
                {fee > 0 && payment === "CREDIT" && customer.balance < fee && (
                  <Typography variant="body2" sx={{ color: "error.main", fontWeight: 600 }}>
                    No le alcanza el saldo
                  </Typography>
                )}
                {already && <Chip size="small" color="info" label="Ya está inscrito" />}
              </Stack>
            )}
            {reg.error && (
              <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 1.5 }}>
                <ApiErrorAlert error={reg.error} sx={{ flex: 1 }} />
                {ins && (
                  <Button variant="contained" color="warning" onClick={() => (setPayment("CASH"), reg.mutate("CASH"))} loading={reg.isPending} sx={{ color: "#0B0D12", flexShrink: 0 }}>
                    Cobrar en efectivo
                  </Button>
                )}
              </Stack>
            )}
          </CardContent>
        </Card>
      ) : (
        d.actions.reason === null &&
        t.status !== "FINISHED" &&
        t.status !== "CANCELLED" && (
          <Alert severity="info" variant="outlined">
            {t.status === "RUNNING" ? "Este torneo ya no admite inscripciones tardías." : "El torneo está lleno."}
          </Alert>
        )
      )}

      <Card>
        <CardContent sx={{ p: 0, "&:last-child": { pb: 0 } }}>
          <Stack direction="row" spacing={2} alignItems="center" sx={{ px: 2.25, py: 1.5 }}>
            <Stat icon={<GroupsRounded />} label="Inscritos" value={`${d.registrations.length}${t.config.maxPlayers ? ` / ${t.config.maxPlayers}` : ""}`} sub={active !== d.registrations.length ? `${active} activos` : undefined} />
            {fee > 0 && <Stat icon={<SavingsRounded />} label="Efectivo" value={formatMoney(cash)} sub={collectedSub} color="#3DD68C" />}
            <Box sx={{ flex: 1 }} />
            <TextField
              size="small"
              placeholder="Buscar inscrito"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              sx={{ maxWidth: 240 }}
              slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> } }}
            />
          </Stack>
          {d.registrations.length === 0 ? (
            <EmptyState icon={<GroupsRounded />} title="Aún no hay inscritos" message="Busca al cliente por nombre, apodo o teléfono y presiona Enter." />
          ) : (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell sx={{ width: 36 }}>#</TableCell>
                  <TableCell>Jugador</TableCell>
                  {t.config.decklist !== "NONE" && <TableCell>Mazo</TableCell>}
                  {fee > 0 && <TableCell>Pago</TableCell>}
                  <TableCell sx={{ width: 96 }}>Mesa fija</TableCell>
                  <TableCell>Estado</TableCell>
                  <TableCell align="right">Acciones</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {list.map((r, i) => {
                  const dropped = r.droppedAfterRound !== null;
                  return (
                    <TableRow key={r.id} hover sx={{ opacity: dropped ? 0.55 : 1 }}>
                      <TableCell sx={{ color: "text.secondary", fontFamily: DISPLAY }}>{i + 1}</TableCell>
                      <TableCell>
                        <PlayerCell reg={r} size={30} sub={r.nickname ? r.name : undefined} />
                      </TableCell>
                      {t.config.decklist !== "NONE" && (
                        <TableCell sx={{ minWidth: 160 }}>
                          <InlineText value={r.deck ?? ""} placeholder="Sin registrar" disabled={t.status === "FINISHED" || t.status === "CANCELLED"} onSave={(v) => patch.mutate({ r, deck: v || null })} />
                        </TableCell>
                      )}
                      {fee > 0 && (
                        <TableCell>
                          <PayChip r={r} />
                        </TableCell>
                      )}
                      <TableCell>
                        <InlineText
                          value={r.fixedTable ? String(r.fixedTable) : ""}
                          placeholder="—"
                          numeric
                          disabled={t.status === "FINISHED" || t.status === "CANCELLED"}
                          onSave={(v) => patch.mutate({ r, fixedTable: v ? Number(v) : null })}
                        />
                      </TableCell>
                      <TableCell>
                        {dropped ? (
                          <Chip size="small" label={r.droppedAfterRound === 0 ? "Retirado antes de iniciar" : `Retirado tras la ronda ${r.droppedAfterRound}`} sx={{ height: 22 }} />
                        ) : r.joinedRound > 1 ? (
                          <Chip size="small" color="warning" variant="outlined" label={`Tardío · desde R${r.joinedRound}`} sx={{ height: 22 }} />
                        ) : (
                          <Chip size="small" color="success" variant="outlined" label="Activo" sx={{ height: 22 }} />
                        )}
                      </TableCell>
                      <TableCell align="right" sx={{ whiteSpace: "nowrap" }}>
                        {pre && (
                          <Tooltip title="Quitar inscripción (devuelve el cobro)">
                            <IconButton color="error" size="small" onClick={() => setConfirm({ kind: "remove", reg: r })}>
                              <PersonRemoveRounded fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        )}
                        {t.status === "RUNNING" && !dropped && (
                          <Button size="small" color="warning" startIcon={<LogoutRounded />} onClick={() => setConfirm({ kind: "drop", reg: r })}>
                            Retirar
                          </Button>
                        )}
                        {t.status === "RUNNING" && dropped && (
                          <Button size="small" color="secondary" startIcon={<UndoRounded />} loading={undrop.isPending && undrop.variables?.id === r.id} onClick={() => undrop.mutate(r)}>
                            Deshacer retiro
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {creating && (
        <NewCustomerDialog
          open
          onClose={() => setCreating(false)}
          onCreated={(c) => {
            setCreating(false);
            setCustomer(c);
          }}
        />
      )}
      <ConfirmDialog
        open={!!confirm}
        danger
        title={confirm?.kind === "remove" ? "Quitar inscripción" : "Retirar jugador"}
        confirmLabel={confirm?.kind === "remove" ? "Quitar" : "Retirar"}
        loading={remove.isPending || drop.isPending}
        onClose={() => setConfirm(null)}
        onConfirm={() => confirm && (confirm.kind === "remove" ? remove.mutate(confirm.reg) : drop.mutate(confirm.reg))}
      >
        {confirm?.kind === "remove" ? (
          <>
            <b>{confirm.reg.displayName}</b> dejará de estar inscrito.{confirm.reg.feeOperationId && !confirm.reg.feeRefunded ? ` Se le devolverán ${formatCredits(confirm.reg.amountPaid)} a sus créditos.` : confirm.reg.paymentMethod === "CASH" ? ` Devuélvele ${formatMoney(confirm.reg.amountPaid)} en efectivo.` : ""}
          </>
        ) : (
          <>
            <b>{confirm?.reg.displayName}</b> ya no se emparejará. Si tiene una partida pendiente, se registra como victoria de su rival.
          </>
        )}
      </ConfirmDialog>
    </Stack>
  );
}

function Stat({ icon, label, value, sub, color = "#2FA3E6" }: { icon: React.ReactNode; label: string; value: string; sub?: string; color?: string }) {
  return (
    <Stack direction="row" spacing={1.25} alignItems="center" sx={{ px: 1.5, py: 0.75, borderRadius: "12px", border: `1px solid ${alpha(color, 0.25)}`, background: alpha(color, 0.08) }}>
      <Box sx={{ color, display: "flex" }}>{icon}</Box>
      <Box>
        <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1 }}>
          {label}
        </Typography>
        <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 20, lineHeight: 1.1 }}>
          {value}
          {sub && (
            <Box component="span" sx={{ fontSize: 12, color: "text.secondary", ml: 1, fontFamily: "Inter", fontWeight: 500 }}>
              {sub}
            </Box>
          )}
        </Typography>
      </Box>
    </Stack>
  );
}

function paidText(r: Registration): string {
  if (r.paymentMethod === "CASH") return ` · efectivo ${formatMoney(r.amountPaid)}`;
  if (r.paymentMethod === "CREDIT") return ` · cobrados ${formatCredits(r.amountPaid)}`;
  if (r.paymentMethod === "FREE") return " · cortesía";
  return "";
}

function PayChip({ r }: { r: Registration }) {
  if (r.feeRefunded) return <Chip size="small" label="Devuelto" sx={{ height: 22 }} />;
  if (r.paymentMethod === "CASH") return <Chip size="small" label="Efectivo" color="success" sx={{ height: 22 }} />;
  if (r.paymentMethod === "CREDIT") return <Chip size="small" label="Crédito" color="info" sx={{ height: 22 }} />;
  if (r.paymentMethod === "FREE") return <Chip size="small" label="Cortesía" color="warning" variant="outlined" sx={{ height: 22 }} />;
  return <Chip size="small" label="—" sx={{ height: 22 }} />;
}

/** Texto editable al hacer clic; guarda al salir o con Enter. */
function InlineText({ value, onSave, placeholder, numeric, disabled }: { value: string; onSave: (v: string) => void; placeholder: string; numeric?: boolean; disabled?: boolean }) {
  const [edit, setEdit] = useState<string | null>(null);
  if (edit === null)
    return (
      <Box
        onClick={() => !disabled && setEdit(value)}
        sx={{ cursor: disabled ? "default" : "text", px: 0.75, py: 0.25, mx: -0.75, borderRadius: "6px", color: value ? "text.primary" : "text.disabled", "&:hover": disabled ? undefined : { background: alpha("#fff", 0.06) }, maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
      >
        {value || placeholder}
      </Box>
    );
  const done = () => {
    const v = edit.trim();
    setEdit(null);
    if (v !== value) onSave(v);
  };
  return (
    <TextField
      size="small"
      autoFocus
      value={edit}
      onChange={(e) => setEdit(numeric ? e.target.value.replace(/\D/g, "").slice(0, 3) : e.target.value)}
      onBlur={done}
      onKeyDown={(e) => {
        if (e.key === "Enter") done();
        if (e.key === "Escape") setEdit(null);
      }}
      sx={{ "& input": { py: 0.5 } }}
    />
  );
}

/** Fase 7: mazo con autocompletar (arquetipos ya usados en el juego, por frecuencia). */
function DeckField({ gameId, label, value, onChange }: { gameId: number; label: string; value: string; onChange: (v: string) => void }) {
  const archetypes = useQuery({ queryKey: sqk.archetypes(gameId), queryFn: () => statsApi.archetypes(gameId), staleTime: 60_000 });
  const options = archetypes.data ?? [];
  return (
    <Autocomplete
      freeSolo
      options={options.map((a) => a.name)}
      inputValue={value}
      onInputChange={(_, v) => onChange(v)}
      // Elegir una opción no envía el formulario: así se puede revisar antes de inscribir.
      onChange={(_, v) => onChange(typeof v === "string" ? v : "")}
      filterOptions={(opts, state) => {
        const q = normalizeSearch(state.inputValue);
        return (q ? opts.filter((o) => normalizeSearch(o).includes(q)) : opts).slice(0, 8);
      }}
      renderOption={(props, option) => {
        const { key, ...rest } = props as typeof props & { key: string };
        const uses = options.find((a) => a.name === option)?.uses ?? 0;
        return (
          <li key={key} {...rest}>
            <Stack direction="row" spacing={1} alignItems="center" sx={{ width: "100%" }}>
              <Typography sx={{ flex: 1 }} noWrap>
                {option}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {uses} {uses === 1 ? "vez" : "veces"}
              </Typography>
            </Stack>
          </li>
        );
      }}
      sx={{ flex: 1 }}
      renderInput={(params) => <TextField {...params} label={label} slotProps={{ htmlInput: { ...params.inputProps, maxLength: 4000 } }} />}
    />
  );
}
