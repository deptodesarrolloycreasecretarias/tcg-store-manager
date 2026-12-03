import { useState } from "react";
import { Box, Collapse, Button, Skeleton, Stack, TextField, Typography, alpha } from "@mui/material";
import ExpandMoreRounded from "@mui/icons-material/ExpandMoreRounded";
import { useQuery } from "@tanstack/react-query";
import { ApiError } from "../api/client";
import { api, qk } from "../api/endpoints";
import type { CreateCustomerRequest, Customer, UpdateCustomerRequest } from "../api/types";
import { isValidLocalDate } from "../utils/dates";

export type CustomerFormValues = {
  name: string;
  nickname: string;
  phone: string;
  email: string;
  birthday: string;
  notes: string;
  /** gameId → ID oficial */
  officialIds: Record<number, string>;
};

export const emptyCustomerForm = (): CustomerFormValues => ({
  name: "",
  nickname: "",
  phone: "",
  email: "",
  birthday: "",
  notes: "",
  officialIds: {},
});

export function customerToForm(c: Customer): CustomerFormValues {
  return {
    name: c.name,
    nickname: c.nickname ?? "",
    phone: c.phone ?? "",
    email: c.email ?? "",
    birthday: c.birthday ?? "",
    notes: c.notes ?? "",
    officialIds: Object.fromEntries(c.officialIds.map((o) => [o.gameId, o.officialId])),
  };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateCustomerForm(v: CustomerFormValues): Partial<Record<keyof CustomerFormValues, string>> {
  const e: Partial<Record<keyof CustomerFormValues, string>> = {};
  const name = v.name.trim();
  if (!name) e.name = "El nombre es obligatorio";
  else if (name.length > 80) e.name = "Máximo 80 caracteres";
  if (v.nickname.trim().length > 40) e.nickname = "Máximo 40 caracteres";
  if (v.email.trim() && !EMAIL_RE.test(v.email.trim())) e.email = "Correo no válido";
  if (v.birthday && !isValidLocalDate(v.birthday)) e.birthday = "Fecha no válida";
  if (v.notes.length > 2000) e.notes = "Máximo 2000 caracteres";
  return e;
}

const officialList = (v: CustomerFormValues) =>
  Object.entries(v.officialIds)
    .map(([gameId, officialId]) => ({ gameId: Number(gameId), officialId: officialId.trim() }))
    .filter((o) => o.officialId);

export function formToCreate(v: CustomerFormValues): CreateCustomerRequest {
  const opt = (s: string) => (s.trim() ? s.trim() : undefined);
  const ids = officialList(v);
  return {
    name: v.name.trim(),
    nickname: opt(v.nickname),
    phone: opt(v.phone),
    email: opt(v.email),
    birthday: opt(v.birthday),
    notes: opt(v.notes),
    officialIds: ids.length ? ids : undefined,
  };
}

/** PATCH: `null` borra los opcionales; los IDs oficiales se mandan completos. */
export function formToUpdate(v: CustomerFormValues): UpdateCustomerRequest {
  const opt = (s: string) => (s.trim() ? s.trim() : null);
  return {
    name: v.name.trim(),
    nickname: opt(v.nickname),
    phone: opt(v.phone),
    email: opt(v.email),
    birthday: opt(v.birthday),
    notes: opt(v.notes),
    officialIds: officialList(v),
  };
}

/** Error de apodo duplicado (409 CONFLICT) para mostrarlo en el campo. */
export function nicknameConflict(err: unknown): string | null {
  return err instanceof ApiError && err.code === "CONFLICT" ? err.message : null;
}

type Props = {
  value: CustomerFormValues;
  onChange: (v: CustomerFormValues) => void;
  /** Error del servidor (409 de apodo). */
  serverError?: unknown;
  /** En el diálogo rápido, los datos extra van en un desplegable. */
  collapsible?: boolean;
  autoFocus?: boolean;
  showErrors?: boolean;
};

export function CustomerFields({ value, onChange, serverError, collapsible, autoFocus, showErrors }: Props) {
  const [more, setMore] = useState(false);
  const errors = validateCustomerForm(value);
  const set = <K extends keyof CustomerFormValues>(k: K, val: CustomerFormValues[K]) => onChange({ ...value, [k]: val });
  const conflict = nicknameConflict(serverError);
  const err = (k: keyof CustomerFormValues) => (showErrors || value[k] !== "" ? errors[k] : undefined);

  const extra = (
    <Stack spacing={2}>
      <Box sx={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 2 }}>
        <TextField
          label="Correo"
          type="email"
          value={value.email}
          onChange={(e) => set("email", e.target.value)}
          error={!!err("email")}
          helperText={err("email")}
        />
        <TextField
          label="Cumpleaños"
          type="date"
          value={value.birthday}
          onChange={(e) => set("birthday", e.target.value)}
          error={!!err("birthday")}
          helperText={err("birthday")}
          slotProps={{ inputLabel: { shrink: true } }}
        />
      </Box>
      <OfficialIdsFields value={value.officialIds} onChange={(ids) => set("officialIds", ids)} />
      <TextField
        label="Notas"
        multiline
        minRows={2}
        maxRows={6}
        value={value.notes}
        onChange={(e) => set("notes", e.target.value)}
        error={!!err("notes")}
        helperText={err("notes")}
        slotProps={{ htmlInput: { maxLength: 2000 } }}
      />
    </Stack>
  );

  return (
    <Stack spacing={2}>
      <TextField
        label="Nombre"
        required
        autoFocus={autoFocus}
        value={value.name}
        onChange={(e) => set("name", e.target.value)}
        error={!!(showErrors && errors.name) || (value.name.length > 0 && !!errors.name)}
        helperText={(showErrors || value.name.length > 0) && errors.name ? errors.name : undefined}
        slotProps={{ htmlInput: { maxLength: 80 } }}
      />
      <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 2 }}>
        <TextField
          label="Apodo"
          placeholder="Como lo conocen en la tienda"
          value={value.nickname}
          onChange={(e) => set("nickname", e.target.value)}
          error={!!conflict || !!err("nickname")}
          helperText={conflict ?? err("nickname")}
          slotProps={{ htmlInput: { maxLength: 40 } }}
        />
        <TextField
          label="Teléfono"
          value={value.phone}
          onChange={(e) => set("phone", e.target.value)}
          slotProps={{ htmlInput: { inputMode: "tel", maxLength: 30 } }}
        />
      </Box>
      {collapsible ? (
        <>
          <Button
            color="inherit"
            onClick={() => setMore((m) => !m)}
            endIcon={<ExpandMoreRounded sx={{ transition: "transform .2s", transform: more ? "rotate(180deg)" : "none" }} />}
            sx={{ alignSelf: "flex-start", color: "text.secondary" }}
          >
            Más datos
          </Button>
          <Collapse in={more}>{extra}</Collapse>
        </>
      ) : (
        extra
      )}
    </Stack>
  );
}

function OfficialIdsFields({ value, onChange }: { value: Record<number, string>; onChange: (v: Record<number, string>) => void }) {
  const { data: games, isLoading } = useQuery({ queryKey: qk.games, queryFn: api.games });
  const list = games?.filter((g) => g.active || value[g.id]) ?? [];
  return (
    <Box>
      <Typography variant="overline" color="text.secondary">
        IDs oficiales
      </Typography>
      {isLoading ? (
        <Skeleton height={56} />
      ) : (
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 1.5, mt: 0.5 }}>
          {list.map((g) => (
            <TextField
              key={g.id}
              size="small"
              label={g.name}
              value={value[g.id] ?? ""}
              onChange={(e) => onChange({ ...value, [g.id]: e.target.value })}
              slotProps={{
                htmlInput: { maxLength: 40 },
                input: {
                  startAdornment: (
                    <Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: g.color, boxShadow: `0 0 8px ${alpha(g.color, 0.8)}`, mr: 1, flexShrink: 0 }} />
                  ),
                },
              }}
            />
          ))}
        </Box>
      )}
    </Box>
  );
}
