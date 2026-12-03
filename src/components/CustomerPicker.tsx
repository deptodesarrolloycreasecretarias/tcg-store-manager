import { useState, type CSSProperties, type Ref } from "react";
import { Autocomplete, Box, InputAdornment, Stack, TextField, Typography } from "@mui/material";
import SearchRounded from "@mui/icons-material/SearchRounded";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api, qk } from "../api/endpoints";
import type { CustomerSummary } from "../api/types";
import { useDebounced } from "../hooks/useDebounced";
import { BalanceChip } from "./Credits";
import { CustomerAvatar } from "./CustomerAvatar";

type Props = {
  value: CustomerSummary | null;
  onChange: (c: CustomerSummary | null) => void;
  label?: string;
  placeholder?: string;
  autoFocus?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  size?: "small" | "medium";
  /** Incluir clientes desactivados (filtros del diario). */
  includeInactive?: boolean;
};

export function customerLabel(c: Pick<CustomerSummary, "name" | "nickname">): string {
  return c.nickname ? `${c.nickname} · ${c.name}` : c.name;
}

/** Autocompletado de clientes con búsqueda en el servidor (sin acentos ni mayúsculas). */
export function CustomerPicker({ value, onChange, label = "Cliente", placeholder = "Nombre, apodo o teléfono", autoFocus, inputRef, size = "medium", includeInactive }: Props) {
  const [input, setInput] = useState("");
  const q = useDebounced(input.trim(), 200);
  const params = { q, status: includeInactive ? ("all" as const) : ("active" as const), sort: "recent" as const, limit: 12 };
  const { data, isFetching } = useQuery({
    queryKey: qk.customerList(params),
    queryFn: () => api.customers(params),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });

  return (
    <Autocomplete
      value={value}
      onChange={(_, v) => onChange(v)}
      inputValue={input}
      onInputChange={(_, v, reason) => setInput(reason === "reset" ? "" : v)}
      options={data?.items ?? []}
      filterOptions={(x) => x}
      getOptionLabel={customerLabel}
      isOptionEqualToValue={(a, b) => a.id === b.id}
      loading={isFetching}
      autoHighlight
      slotProps={{ popper: { placement: "bottom-start", style: { minWidth: 340 } as CSSProperties } }}
      openOnFocus
      noOptionsText={q ? "Sin coincidencias" : "Escribe para buscar"}
      loadingText="Buscando…"
      size={size}
      renderOption={({ key, ...props }, c) => (
        <Box component="li" key={key} {...props} sx={{ gap: 1.5, py: "8px !important" }}>
          <CustomerAvatar customer={c} size={34} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography fontWeight={600} noWrap sx={{ lineHeight: 1.2 }}>
              {c.nickname ?? c.name}
            </Typography>
            <Typography variant="caption" color="text.secondary" noWrap component="div">
              {[c.nickname ? c.name : null, c.phone].filter(Boolean).join(" · ") || " "}
            </Typography>
          </Box>
          <Stack alignItems="flex-end">
            <BalanceChip value={c.balance} />
          </Stack>
        </Box>
      )}
      renderInput={(params) => (
        <TextField
          {...params}
          label={label}
          placeholder={placeholder}
          autoFocus={autoFocus}
          inputRef={inputRef}
          slotProps={{
            input: {
              ...params.InputProps,
              startAdornment: (
                <>
                  <InputAdornment position="start">
                    <SearchRounded />
                  </InputAdornment>
                  {params.InputProps.startAdornment}
                </>
              ),
            },
          }}
        />
      )}
    />
  );
}
