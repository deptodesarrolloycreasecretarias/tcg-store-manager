import { Alert, AlertTitle, Box, type SxProps, type Theme } from "@mui/material";
import { errorMessage, insufficientCredits } from "../api/client";
import { formatCredits, sumCredits } from "../utils/credits";

/** Muestra un error de la API; INSUFFICIENT_CREDITS con saldo, requerido y faltante. */
export function ApiErrorAlert({ error, sx }: { error: unknown; sx?: SxProps<Theme> }) {
  if (!error) return null;
  const ins = insufficientCredits(error);
  if (ins) {
    const missing = sumCredits([ins.required, -ins.balance]);
    return (
      <Alert severity="error" variant="outlined" sx={sx}>
        <AlertTitle sx={{ fontWeight: 700 }}>Saldo insuficiente</AlertTitle>
        <Box sx={{ display: "grid", gridTemplateColumns: "auto auto", columnGap: 2, rowGap: 0.25, width: "fit-content" }}>
          <span>Saldo actual</span>
          <b style={{ textAlign: "right" }}>{formatCredits(ins.balance)}</b>
          <span>Se requieren</span>
          <b style={{ textAlign: "right" }}>{formatCredits(ins.required)}</b>
          {missing > 0 && (
            <>
              <span>Faltan</span>
              <b style={{ textAlign: "right" }}>{formatCredits(missing)}</b>
            </>
          )}
        </Box>
      </Alert>
    );
  }
  return (
    <Alert severity="error" sx={sx}>
      {errorMessage(error)}
    </Alert>
  );
}
