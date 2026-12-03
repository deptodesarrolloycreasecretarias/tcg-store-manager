import { useEffect, useState, type KeyboardEvent } from "react";
import {
  Box,
  Button,
  Chip,
  Dialog,
  InputAdornment,
  InputBase,
  List,
  ListItemButton,
  Stack,
  Typography,
  alpha,
} from "@mui/material";
import SearchRounded from "@mui/icons-material/SearchRounded";
import PointOfSaleRounded from "@mui/icons-material/PointOfSaleRounded";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api, qk } from "../api/endpoints";
import { useDebounced } from "../hooks/useDebounced";
import { formatRelative } from "../utils/format";
import { BalanceChip } from "./Credits";
import { CustomerAvatar } from "./CustomerAvatar";

/** Kbd visual (atajos de teclado). */
export function Kbd({ children }: { children: string }) {
  return (
    <Box
      component="kbd"
      sx={{
        fontFamily: "inherit",
        fontSize: 11,
        fontWeight: 700,
        px: 0.75,
        py: 0.1,
        borderRadius: "6px",
        border: `1px solid ${alpha("#fff", 0.18)}`,
        background: alpha("#fff", 0.06),
        color: "text.secondary",
      }}
    >
      {children}
    </Box>
  );
}

/** Búsqueda global de clientes (Ctrl+K): abrir ficha o venderle directamente. */
export function GlobalSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const q = useDebounced(text.trim(), 150);
  const params = { q, status: "active" as const, sort: "recent" as const, limit: 8 };
  const { data, isFetching } = useQuery({
    queryKey: qk.customerList(params),
    queryFn: () => api.customers(params),
    enabled: open,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  const items = data?.items ?? [];

  useEffect(() => {
    if (open) {
      setText("");
      setActive(0);
    }
  }, [open]);
  useEffect(() => setActive(0), [q]);

  const go = (id: number, charge: boolean) => {
    onClose();
    navigate(charge ? `/vender?cliente=${id}` : `/clientes/${id}`);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(items.length - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Enter" && items[active]) {
      e.preventDefault();
      go(items[active].id, e.ctrlKey || e.metaKey);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      slotProps={{ paper: { sx: { alignSelf: "flex-start", mt: "12vh", overflow: "hidden" } } }}
    >
      <Box sx={{ px: 2.5, py: 1.75, borderBottom: `1px solid ${alpha("#fff", 0.08)}` }}>
        <InputBase
          autoFocus
          fullWidth
          placeholder="Buscar cliente por nombre, apodo o teléfono…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          startAdornment={
            <InputAdornment position="start">
              <SearchRounded color={isFetching ? "secondary" : "action"} />
            </InputAdornment>
          }
          endAdornment={<Kbd>Esc</Kbd>}
          sx={{ fontSize: 18 }}
          inputProps={{ "aria-label": "Buscar cliente" }}
        />
      </Box>
      <List sx={{ py: 1, maxHeight: 440, overflowY: "auto" }}>
        {!q && items.length > 0 && (
          <Typography variant="overline" color="text.secondary" sx={{ px: 2.5 }}>
            Actividad reciente
          </Typography>
        )}
        {items.map((c, i) => (
          <ListItemButton
            key={c.id}
            selected={i === active}
            onMouseEnter={() => setActive(i)}
            onClick={() => go(c.id, false)}
            sx={{ mx: 1, borderRadius: "12px", gap: 1.5, py: 1 }}
          >
            <CustomerAvatar customer={c} size={38} />
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography fontWeight={600} noWrap>
                {c.nickname ?? c.name}
              </Typography>
              <Typography variant="caption" color="text.secondary" noWrap component="div">
                {[c.nickname ? c.name : null, c.phone, c.lastActivityAt ? `Últ. actividad ${formatRelative(c.lastActivityAt)}` : null]
                  .filter(Boolean)
                  .join(" · ")}
              </Typography>
            </Box>
            <BalanceChip value={c.balance} />
            <Button
              size="small"
              variant={i === active ? "contained" : "outlined"}
              color="primary"
              startIcon={<PointOfSaleRounded />}
              onClick={(e) => {
                e.stopPropagation();
                go(c.id, true);
              }}
              sx={{ minHeight: 32 }}
            >
              Vender
            </Button>
          </ListItemButton>
        ))}
        {data && items.length === 0 && (
          <Typography color="text.secondary" sx={{ px: 3, py: 4, textAlign: "center" }}>
            {q ? `Ningún cliente coincide con “${q}”` : "Aún no hay clientes"}
          </Typography>
        )}
      </List>
      <Stack direction="row" spacing={2} sx={{ px: 2.5, py: 1.25, borderTop: `1px solid ${alpha("#fff", 0.08)}`, color: "text.secondary", fontSize: 12 }}>
        <span>
          <Kbd>↑</Kbd> <Kbd>↓</Kbd> navegar
        </span>
        <span>
          <Kbd>Enter</Kbd> abrir ficha
        </span>
        <span>
          <Kbd>Ctrl</Kbd> + <Kbd>Enter</Kbd> vender
        </span>
        <Box sx={{ flex: 1 }} />
        <Chip size="small" label="Ctrl + K" variant="outlined" sx={{ height: 20, fontSize: 11 }} />
      </Stack>
    </Dialog>
  );
}
