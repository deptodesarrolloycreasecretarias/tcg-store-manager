import { useEffect } from "react";
import { Box, ButtonBase, alpha, useTheme } from "@mui/material";
import BackspaceOutlined from "@mui/icons-material/BackspaceOutlined";
import ArrowForwardRounded from "@mui/icons-material/ArrowForwardRounded";

export const PIN_MAX = 8;
export const PIN_MIN = 4;

type Props = {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
  /** Escuchar el teclado físico (dígitos, Backspace, Enter). */
  captureKeyboard?: boolean;
};

/** Indicador de dígitos capturados. */
export function PinDots({ length, error }: { length: number; error?: boolean }) {
  const theme = useTheme();
  const slots = Math.max(PIN_MIN, Math.min(PIN_MAX, length + (length < PIN_MAX ? 1 : 0)));
  return (
    <Box
      sx={{
        display: "flex",
        gap: 1.5,
        justifyContent: "center",
        minHeight: 22,
        animation: error ? "gg-shake .45s" : undefined,
      }}
    >
      {Array.from({ length: slots }, (_, i) => {
        const filled = i < length;
        const c = error ? theme.palette.error.main : theme.palette.primary.main;
        return (
          <Box
            key={i}
            sx={{
              width: 16,
              height: 16,
              borderRadius: "50%",
              transition: "all .15s ease",
              border: `2px solid ${filled ? c : alpha("#fff", 0.25)}`,
              background: filled ? c : "transparent",
              boxShadow: filled ? `0 0 12px ${alpha(c, 0.7)}` : "none",
              transform: filled ? "scale(1.05)" : "scale(1)",
            }}
          />
        );
      })}
    </Box>
  );
}

export function PinPad({ value, onChange, onSubmit, disabled, captureKeyboard = true }: Props) {
  const theme = useTheme();

  const press = (k: string) => {
    if (disabled) return;
    if (k === "back") onChange(value.slice(0, -1));
    else if (k === "ok") {
      if (value.length >= PIN_MIN) onSubmit();
    } else if (value.length < PIN_MAX) onChange(value + k);
  };

  useEffect(() => {
    if (!captureKeyboard) return;
    const handler = (e: KeyboardEvent) => {
      if (disabled) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        press(e.key);
      } else if (e.key === "Backspace") {
        e.preventDefault();
        press("back");
      } else if (e.key === "Enter") {
        e.preventDefault();
        press("ok");
      } else if (e.key === "Delete") {
        onChange("");
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });

  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "back", "0", "ok"];

  return (
    <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 1.25, width: "100%", maxWidth: 330, mx: "auto" }}>
      {keys.map((k) => {
        const isOk = k === "ok";
        const isBack = k === "back";
        const okReady = isOk && value.length >= PIN_MIN;
        return (
          <ButtonBase
            key={k}
            onClick={() => press(k)}
            disabled={disabled || (isOk && !okReady) || (isBack && value.length === 0)}
            aria-label={isOk ? "Entrar" : isBack ? "Borrar" : k}
            sx={{
              height: 60,
              borderRadius: "16px",
              fontFamily: '"Oxanium", sans-serif',
              fontSize: 28,
              fontWeight: 600,
              color: "text.primary",
              border: `1px solid ${alpha("#fff", 0.08)}`,
              background: okReady
                ? `linear-gradient(135deg, ${theme.palette.primary.main}, ${alpha(theme.palette.primary.main, 0.75)})`
                : alpha(theme.palette.surface.raised, 0.85),
              boxShadow: okReady ? `0 8px 24px -10px ${theme.palette.primary.main}` : "none",
              transition: "transform .08s ease, background .15s ease, box-shadow .15s ease",
              "&:hover": { background: okReady ? undefined : alpha("#fff", 0.08) },
              "&:active": { transform: "scale(0.95)" },
              "&.Mui-disabled": { opacity: isOk || isBack ? 0.4 : 0.5 },
            }}
          >
            {isBack ? <BackspaceOutlined /> : isOk ? <ArrowForwardRounded sx={{ fontSize: 32 }} /> : k}
          </ButtonBase>
        );
      })}
    </Box>
  );
}
