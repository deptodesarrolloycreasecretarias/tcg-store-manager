import { useState } from "react";
import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";
import PersonAddRounded from "@mui/icons-material/PersonAddRounded";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, qk } from "../api/endpoints";
import { invalidateCustomers } from "../api/invalidate";
import type { Customer } from "../api/types";
import { CustomerFields, emptyCustomerForm, formToCreate, nicknameConflict, validateCustomerForm } from "./CustomerForm";
import { ApiErrorAlert } from "./ErrorAlert";

/** Alta rápida: nombre, apodo y teléfono, con "Más datos" desplegable. */
export function NewCustomerDialog({ open, onClose, onCreated, initialName = "" }: {
  open: boolean;
  onClose: () => void;
  onCreated: (c: Customer) => void;
  initialName?: string;
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState(() => ({ ...emptyCustomerForm(), name: initialName }));
  const [tried, setTried] = useState(false);
  const valid = Object.keys(validateCustomerForm(form)).length === 0;

  const m = useMutation({
    mutationFn: () => api.createCustomer(formToCreate(form)),
    onSuccess: (c) => {
      qc.setQueryData(qk.customer(c.id), c);
      invalidateCustomers(qc);
      onCreated(c);
    },
  });

  const submit = () => {
    setTried(true);
    if (valid && !m.isPending) m.mutate();
  };

  return (
    <Dialog open={open} onClose={m.isPending ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
        <PersonAddRounded color="secondary" /> Nuevo cliente
      </DialogTitle>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          style={{ paddingTop: 8 }}
        >
          <CustomerFields value={form} onChange={setForm} serverError={m.error} collapsible autoFocus showErrors={tried} />
          <button type="submit" hidden />
        </form>
        {m.error && !nicknameConflict(m.error) ? <ApiErrorAlert error={m.error} sx={{ mt: 2 }} /> : null}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={m.isPending}>
          Cancelar
        </Button>
        <Button variant="contained" onClick={submit} loading={m.isPending} disabled={tried && !valid}>
          Crear cliente
        </Button>
      </DialogActions>
    </Dialog>
  );
}
