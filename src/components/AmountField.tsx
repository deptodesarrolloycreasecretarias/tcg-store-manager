import { InputAdornment, TextField, type TextFieldProps } from "@mui/material";
import { parseAmount, sanitizeAmountInput } from "../utils/credits";

type Props = Omit<TextFieldProps, "onChange" | "value"> & {
  value: string;
  onChange: (v: string) => void;
  /** Muestra el error de formato aunque el campo no se haya tocado. */
  showError?: boolean;
};

/** Campo de cantidad de créditos: solo dígitos y hasta 2 decimales. */
export function AmountField({ value, onChange, showError, helperText, slotProps, ...rest }: Props) {
  const invalid = value !== "" && parseAmount(value) === null;
  return (
    <TextField
      {...rest}
      value={value}
      onChange={(e) => onChange(sanitizeAmountInput(e.target.value))}
      error={rest.error || invalid || (showError && value === "")}
      helperText={invalid ? "Cantidad mayor a 0, con 2 decimales como máximo" : helperText}
      slotProps={{
        ...slotProps,
        htmlInput: { inputMode: "decimal", autoComplete: "off", ...((slotProps?.htmlInput as object) ?? {}) },
        input: {
          endAdornment: <InputAdornment position="end">cr</InputAdornment>,
          ...((slotProps?.input as object) ?? {}),
        },
      }}
    />
  );
}
