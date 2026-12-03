import { Box, Chip, Typography, alpha, type SxProps, type Theme } from "@mui/material";
import type { OperationType } from "../api/types";
import { OP_TYPE_META, formatCredits, formatSignedCredits } from "../utils/credits";

const POS = "#3DD68C";
const NEG = "#FF5C6A";

/** Chip de saldo: verde si tiene créditos, gris en cero y rojo si es negativo. */
export function BalanceChip({ value, size = "small" }: { value: number; size?: "small" | "medium" }) {
  const color = value > 0 ? POS : value < 0 ? NEG : "#9AA3B5";
  return (
    <Chip
      size={size}
      label={formatCredits(value)}
      sx={{
        fontFamily: '"Oxanium", sans-serif',
        fontWeight: 700,
        fontVariantNumeric: "tabular-nums",
        color,
        background: alpha(color, 0.12),
        border: `1px solid ${alpha(color, 0.3)}`,
      }}
    />
  );
}

/** Cantidad con signo y color (+ verde/azul, − rojo). */
export function SignedAmount({ value, sx, strong = true }: { value: number; sx?: SxProps<Theme>; strong?: boolean }) {
  return (
    <Box
      component="span"
      sx={[
        {
          fontFamily: '"Oxanium", sans-serif',
          fontWeight: strong ? 700 : 600,
          fontVariantNumeric: "tabular-nums",
          whiteSpace: "nowrap",
          color: value > 0 ? POS : value < 0 ? NEG : "text.secondary",
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      {formatSignedCredits(value)}
    </Box>
  );
}

export function OpTypeChip({ type }: { type: OperationType }) {
  const m = OP_TYPE_META[type];
  return (
    <Chip
      size="small"
      label={m.label}
      sx={{ color: m.color, background: alpha(m.color, 0.12), border: `1px solid ${alpha(m.color, 0.3)}`, height: 24 }}
    />
  );
}

/** Saldo grande (ficha y cobro rápido). */
export function BigBalance({ value, size = 44, label = "Saldo" }: { value: number; size?: number; label?: string }) {
  const color = value < 0 ? NEG : "text.primary";
  return (
    <Box>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.4, display: "block" }}>
        {label}
      </Typography>
      <Typography
        sx={{
          fontFamily: '"Oxanium", sans-serif',
          fontWeight: 700,
          fontSize: size,
          lineHeight: 1,
          color,
          fontVariantNumeric: "tabular-nums",
          whiteSpace: "nowrap",
        }}
      >
        {formatCredits(value).replace(" cr", "")}
        <Box component="span" sx={{ fontSize: size * 0.45, ml: 0.75, color: "secondary.main" }}>
          cr
        </Box>
      </Typography>
    </Box>
  );
}
