import { InputAdornment, TextField, type TextFieldProps } from "@mui/material";
import { parseAmount, parseAmountOrZero, sanitizeAmountInput } from "../utils/credits";
import { currencySymbol } from "../utils/currency";

type Props = Omit<TextFieldProps, "onChange" | "value"> & {
  value: string;
  onChange: (v: string) => void;
  /** Acepta 0 (fondo inicial, efectivo contado). */
  allowZero?: boolean;
  showError?: boolean;
};

/** Campo de dinero en la moneda de la tienda: solo dígitos y hasta 2 decimales. */
export function MoneyField({ value, onChange, allowZero, showError, helperText, slotProps, ...rest }: Props) {
  const parsed = allowZero ? parseAmountOrZero(value) : parseAmount(value);
  const invalid = value !== "" && parsed === null;
  return (
    <TextField
      {...rest}
      value={value}
      onChange={(e) => onChange(sanitizeAmountInput(e.target.value))}
      error={rest.error || invalid || (showError && value === "")}
      helperText={invalid ? (allowZero ? "Cantidad con 2 decimales como máximo" : "Cantidad mayor a 0, con 2 decimales como máximo") : helperText}
      slotProps={{
        ...slotProps,
        htmlInput: { inputMode: "decimal", autoComplete: "off", ...((slotProps?.htmlInput as object) ?? {}) },
        input: {
          startAdornment: <InputAdornment position="start">{currencySymbol()}</InputAdornment>,
          ...((slotProps?.input as object) ?? {}),
        },
      }}
    />
  );
}
