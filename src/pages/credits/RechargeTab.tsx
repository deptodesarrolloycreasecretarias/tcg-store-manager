// Créditos → Recarga (antes "Cobro rápido"). Fase 8: la venta de productos se hace en Vender; aquí
// solo se recargan créditos, con el interruptor "Cobrada en efectivo" (entra a la caja).
import { useEffect, useRef, useState } from "react";
import { Alert, Box, Button, Card, FormControlLabel, Stack, Switch, TextField, Typography, alpha } from "@mui/material";
import PersonAddRounded from "@mui/icons-material/PersonAddRounded";
import CloseRounded from "@mui/icons-material/CloseRounded";
import AddCardRounded from "@mui/icons-material/AddCardRounded";
import OpenInNewRounded from "@mui/icons-material/OpenInNewRounded";
import KeyboardReturnRounded from "@mui/icons-material/KeyboardReturnRounded";
import PersonSearchRounded from "@mui/icons-material/PersonSearchRounded";
import PointOfSaleRounded from "@mui/icons-material/PointOfSaleRounded";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, qk } from "../../api/endpoints";
import type { CustomerSummary } from "../../api/types";
import { AmountField } from "../../components/AmountField";
import { BigBalance } from "../../components/Credits";
import { CustomerAvatar } from "../../components/CustomerAvatar";
import { NewCustomerDialog } from "../../components/CustomerFormDialog";
import { CustomerPicker } from "../../components/CustomerPicker";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { QUICK_AMOUNTS, QuickAmountButton } from "../../components/OperationDialog";
import { useToast } from "../../components/Toast";
import { useCreateOperation } from "../../hooks/useCreateOperation";
import { formatCredits, formatMoney, parseAmount, sumCredits } from "../../utils/credits";
import { useCashCurrent } from "../sales/CashTab";

const BLUE = "#2FA3E6";

export function RechargeTab() {
  const navigate = useNavigate();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const [customer, setCustomer] = useState<CustomerSummary | null>(null);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [paidCash, setPaidCash] = useState(true);
  const [creating, setCreating] = useState(false);
  const pickerRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const detail = useQuery({ queryKey: qk.customer(customer?.id ?? 0), queryFn: () => api.customer(customer!.id), enabled: !!customer });
  const balance = detail.data?.balance ?? customer?.balance ?? 0;
  const cash = useCashCurrent();

  // Cliente preseleccionado: #/creditos/recarga?cliente=12
  const preselect = Number(sp.get("cliente"));
  useEffect(() => {
    if (!preselect) return;
    api
      .customer(preselect)
      .then((c) => {
        if (!mounted.current || !c.active) return;
        setCustomer(c);
        setTimeout(() => amountRef.current?.focus(), 30);
      })
      .catch(() => undefined);
    const next = new URLSearchParams(sp);
    next.delete("cliente");
    next.delete("modo");
    setSp(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preselect]);

  const op = useCreateOperation({
    onSuccess: (res) => {
      const name = res.customerNickname ?? res.customerName;
      toast({
        title: "Recarga registrada",
        message: `${name}: +${formatCredits(Math.abs(res.total))} · Saldo ${formatCredits(res.balanceAfter)}${paidCash ? ` · ${formatMoney(res.total)} a la caja` : ""}`,
        warnings: res.warnings,
        action: { label: "Ver ficha", onClick: () => navigate(`/clientes/${res.customerId}`) },
      });
      setAmount("");
      setNote("");
      setPaidCash(true);
      setCustomer(null);
      setTimeout(() => pickerRef.current?.focus(), 50);
    },
  });

  useEffect(() => {
    if (op.error) op.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amount, customer?.id, paidCash]);

  const total = parseAmount(amount) ?? 0;
  const after = sumCredits([balance, total]);
  const ready = !!customer && total > 0;

  const submit = () => {
    if (!customer || !ready || op.isPending) return;
    op.submit({
      customerId: customer.id,
      type: "RECARGA",
      note: note.trim() || undefined,
      paidCash,
      lines: [{ description: "Recarga de créditos", units: 1, unitPrice: total }],
    });
  };

  // Enter confirma desde cualquier parte, salvo en botones, áreas de texto y diálogos.
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.defaultPrevented || e.isComposing) return;
      const t = e.target as HTMLElement | null;
      if (!t || t.tagName === "TEXTAREA" || t.closest("[role=dialog]")) return;
      if (t.tagName === "BUTTON" && !t.closest("[data-pos-tap]")) return;
      e.preventDefault();
      submitRef.current();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const chooseCustomer = (c: CustomerSummary | null) => {
    setCustomer(c);
    if (c) setTimeout(() => amountRef.current?.focus(), 30);
  };

  return (
    <Stack spacing={2}>
      <Alert
        severity="info"
        variant="outlined"
        icon={<PointOfSaleRounded />}
        action={
          <Button color="inherit" size="small" endIcon={<OpenInNewRounded />} onClick={() => navigate("/vender")}>
            Ir a Vender
          </Button>
        }
      >
        Para vender productos o cartas (en efectivo o con créditos) usa <b>Vender</b>.
      </Alert>
      <Box sx={{ display: "grid", gridTemplateColumns: "280px minmax(0, 1fr) 320px", gap: 2, minHeight: 460 }}>
        {/* Cliente */}
        <Card sx={{ display: "flex", flexDirection: "column", p: 2, gap: 2, overflow: "hidden" }}>
          <CustomerPicker value={customer} onChange={chooseCustomer} autoFocus inputRef={pickerRef} size="small" />
          {customer ? (
            <Stack alignItems="center" spacing={1.25} sx={{ flex: 1, textAlign: "center", minHeight: 0 }} className="gg-fade-up" key={customer.id}>
              <CustomerAvatar customer={detail.data ?? customer} size={96} sx={{ fontSize: 34, mt: 1 }} />
              <Box sx={{ minWidth: 0, maxWidth: "100%" }}>
                <Typography variant="h6" noWrap sx={{ lineHeight: 1.15 }}>
                  {customer.nickname ?? customer.name}
                </Typography>
                {customer.nickname && (
                  <Typography variant="body2" color="text.secondary" noWrap>
                    {customer.name}
                  </Typography>
                )}
              </Box>
              <BigBalance value={balance} size={40} label="Saldo actual" />
              <Stack direction="row" spacing={1}>
                <Button size="small" color="inherit" startIcon={<OpenInNewRounded />} onClick={() => navigate(`/clientes/${customer.id}`)}>
                  Ficha
                </Button>
                <Button
                  size="small"
                  color="inherit"
                  startIcon={<CloseRounded />}
                  onClick={() => {
                    setCustomer(null);
                    pickerRef.current?.focus();
                  }}
                >
                  Cambiar
                </Button>
              </Stack>
            </Stack>
          ) : (
            <Stack alignItems="center" justifyContent="center" spacing={1} sx={{ flex: 1, textAlign: "center", color: "text.secondary" }}>
              <PersonSearchRounded sx={{ fontSize: 56, opacity: 0.35 }} />
              <Typography variant="body2">Busca al cliente por nombre, apodo o teléfono</Typography>
            </Stack>
          )}
          <Button variant="outlined" color="secondary" startIcon={<PersonAddRounded />} onClick={() => setCreating(true)}>
            Nuevo cliente
          </Button>
        </Card>

        {/* Montos */}
        <Card sx={{ p: 2 }}>
          <Stack spacing={2}>
            <Typography variant="overline" color="text.secondary">
              Montos rápidos
            </Typography>
            <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5 }}>
              {QUICK_AMOUNTS.map((a) => (
                <QuickAmountButton key={a} value={a} color={BLUE} selected={parseAmount(amount) === a} onClick={() => setAmount(String(a))} posTap />
              ))}
            </Box>
            <AmountField label="Otro monto" value={amount} onChange={setAmount} inputRef={amountRef} />
            <TextField label="Nota (opcional)" placeholder="Ej. Promoción de cumpleaños" value={note} onChange={(e) => setNote(e.target.value)} slotProps={{ htmlInput: { maxLength: 200 } }} />
            <Box>
              <FormControlLabel control={<Switch checked={paidCash} onChange={(e) => setPaidCash(e.target.checked)} />} label="Cobrada en efectivo" />
              <Typography variant="caption" color="text.secondary" component="div" sx={{ ml: 6, mt: -0.5 }}>
                {paidCash
                  ? cash.data && !cash.data.shift
                    ? "La caja está cerrada: el efectivo no entrará a ningún corte."
                    : "El importe entra a la caja como recarga."
                  : "Cortesía o promoción: no entra efectivo a la caja."}
              </Typography>
            </Box>
          </Stack>
        </Card>

        {/* Resumen */}
        <Card sx={{ display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <Stack direction="row" alignItems="center" spacing={1} sx={{ px: 2, pt: 2, pb: 1 }}>
            <AddCardRounded sx={{ color: BLUE }} />
            <Typography variant="h6">Recarga</Typography>
          </Stack>
          <Stack spacing={1} sx={{ px: 2, py: 1, color: "text.secondary", flex: 1 }}>
            <Row label="Recarga" value={total > 0 ? `+${formatCredits(total)}` : "—"} />
            <Row label="Pago" value={paidCash ? (total > 0 ? `${formatMoney(total)} en efectivo` : "Efectivo") : "Sin cobro (cortesía)"} />
            {note.trim() && <Row label="Nota" value={note.trim()} />}
          </Stack>
          <Box sx={{ p: 2, pt: 1.5, borderTop: `1px solid ${alpha("#fff", 0.08)}`, background: alpha("#000", 0.15) }}>
            <Stack direction="row" justifyContent="space-between" alignItems="center">
              <Typography variant="body2" color="text.secondary">
                Saldo
              </Typography>
              <Typography sx={{ fontFamily: '"Oxanium", sans-serif', fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>
                {customer ? (
                  <>
                    {formatCredits(balance)} →{" "}
                    <Box component="span" sx={{ color: "success.main", fontWeight: 700 }}>
                      {formatCredits(after)}
                    </Box>
                  </>
                ) : (
                  "—"
                )}
              </Typography>
            </Stack>
            <ApiErrorAlert error={op.error} sx={{ mt: 1, py: 0.25 }} />
            <Button
              fullWidth
              size="large"
              variant="contained"
              color="secondary"
              disabled={!ready}
              loading={op.isPending}
              onClick={submit}
              startIcon={<AddCardRounded />}
              endIcon={ready ? <KeyboardReturnRounded sx={{ opacity: 0.7 }} /> : undefined}
              sx={{ mt: 1.5, minHeight: 56, fontSize: 18 }}
            >
              {!customer ? "Elige un cliente" : total <= 0 ? "Elige un monto" : `Recargar ${formatCredits(total)}`}
            </Button>
          </Box>
        </Card>
      </Box>

      {creating && (
        <NewCustomerDialog
          open
          onClose={() => setCreating(false)}
          onCreated={(c) => {
            setCreating(false);
            chooseCustomer(c);
          }}
        />
      )}
    </Stack>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <Stack direction="row" justifyContent="space-between" spacing={2}>
      <Typography variant="body2">{label}</Typography>
      <Typography variant="body2" sx={{ color: "text.primary", fontWeight: 600, textAlign: "right" }}>
        {value}
      </Typography>
    </Stack>
  );
}
