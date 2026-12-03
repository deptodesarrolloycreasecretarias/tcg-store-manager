import { useEffect, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  FormControlLabel,
  InputAdornment,
  MenuItem,
  Skeleton,
  Snackbar,
  Stack,
  Switch,
  TextField,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import StorefrontRounded from "@mui/icons-material/StorefrontRounded";
import PaletteRounded from "@mui/icons-material/PaletteRounded";
import LanRounded from "@mui/icons-material/LanRounded";
import RestartAltRounded from "@mui/icons-material/RestartAltRounded";
import SaveRounded from "@mui/icons-material/SaveRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import TollRounded from "@mui/icons-material/TollRounded";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { errorMessage } from "../../api/client";
import { api, qk } from "../../api/endpoints";
import type { PublicSettings, Settings } from "../../api/types";
import { StoreLogoField } from "./StoreLogoField";
import { CURRENCIES, DEFAULT_CURRENCY } from "../../utils/currency";
import { SectionCard } from "../../components/SectionCard";
import { useBrand } from "../../theme/BrandProvider";
import { BRAND, isHexColor } from "../../theme/theme";

const SWATCHES = ["#D23C46", "#2FA3E6", "#F28C28", "#8E44AD", "#3DD68C", "#E84393", "#FFCB05", "#00B8A9"];

export function StoreTab() {
  const { data, isLoading, error } = useQuery({ queryKey: qk.settings, queryFn: api.settings });
  if (isLoading) return <Skeleton variant="rounded" height={420} />;
  if (error || !data) return <Alert severity="error">{errorMessage(error)}</Alert>;
  return <StoreForm settings={data} />;
}

function StoreForm({ settings }: { settings: Settings }) {
  const qc = useQueryClient();
  const { setPreview } = useBrand();
  const [storeName, setStoreName] = useState(settings.storeName);
  const [storeCity, setStoreCity] = useState(settings.storeCity ?? "");
  const [currencyCode, setCurrencyCode] = useState(settings.currency ?? DEFAULT_CURRENCY);
  const [primary, setPrimary] = useState(settings.primaryColor);
  const [secondary, setSecondary] = useState(settings.secondaryColor);
  const [port, setPort] = useState(String(settings.serverPort));
  const [allowNegative, setAllowNegative] = useState(settings.allowNegativeBalance ?? false);
  const [saved, setSaved] = useState(false);

  // Vista previa en vivo de los colores en toda la app.
  useEffect(() => {
    if (isHexColor(primary) && isHexColor(secondary)) setPreview({ primaryColor: primary, secondaryColor: secondary });
  }, [primary, secondary, setPreview]);
  useEffect(() => () => setPreview(null), [setPreview]);

  const portNum = Number(port);
  const portValid = Number.isInteger(portNum) && portNum >= 1024 && portNum <= 65535;
  const valid = storeName.trim().length > 0 && isHexColor(primary) && isHexColor(secondary) && portValid;
  const dirty =
    storeName.trim() !== settings.storeName ||
    storeCity.trim() !== (settings.storeCity ?? "") ||
    currencyCode !== (settings.currency ?? DEFAULT_CURRENCY) ||
    primary.toLowerCase() !== settings.primaryColor.toLowerCase() ||
    secondary.toLowerCase() !== settings.secondaryColor.toLowerCase() ||
    portNum !== settings.serverPort ||
    allowNegative !== (settings.allowNegativeBalance ?? false);

  const save = useMutation({
    mutationFn: () =>
      api.updateSettings({
        storeName: storeName.trim(),
        storeCity: storeCity.trim(),
        currency: currencyCode,
        primaryColor: primary,
        secondaryColor: secondary,
        serverPort: portNum,
        allowNegativeBalance: allowNegative,
      }),
    onSuccess: (s) => {
      qc.setQueryData(qk.settings, s);
      qc.setQueryData(qk.publicSettings, (old: PublicSettings | undefined) => ({
        ...old,
        storeName: s.storeName,
        storeCity: s.storeCity,
        currency: s.currency,
        primaryColor: s.primaryColor,
        secondaryColor: s.secondaryColor,
        allowNegativeBalance: s.allowNegativeBalance,
      }));
      setSaved(true);
    },
  });

  const reset = () => {
    setStoreName(settings.storeName);
    setStoreCity(settings.storeCity ?? "");
    setCurrencyCode(settings.currency ?? DEFAULT_CURRENCY);
    setPrimary(settings.primaryColor);
    setSecondary(settings.secondaryColor);
    setPort(String(settings.serverPort));
    setAllowNegative(settings.allowNegativeBalance ?? false);
  };

  return (
    <Stack spacing={2.5}>
      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", lg: "1fr 1fr" }, gap: 2.5 }}>
        <Stack spacing={2.5}>
          <SectionCard icon={<StorefrontRounded />} title="Datos de la tienda" subtitle="El nombre y el logo se muestran en el login, la barra lateral, la TV y los tickets.">
            <TextField
              label="Nombre de la tienda"
              value={storeName}
              onChange={(e) => setStoreName(e.target.value)}
              error={!storeName.trim()}
              helperText={!storeName.trim() ? "El nombre es obligatorio" : " "}
              slotProps={{ htmlInput: { maxLength: 60 } }}
            />
            <TextField
              label="Ciudad (opcional)"
              placeholder="Ej. Tepic, Nayarit"
              value={storeCity}
              onChange={(e) => setStoreCity(e.target.value)}
              helperText="Aparece en las imágenes del podio y del ranking."
              slotProps={{ htmlInput: { maxLength: 60 } }}
            />
            <StoreLogoField />
          </SectionCard>

          <SectionCard icon={<LanRounded />} title="Servidor" subtitle="Puerto local donde escucha la API.">
            <TextField
              label="Puerto"
              value={port}
              onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))}
              error={!portValid}
              helperText={portValid ? "El cambio se aplica al reiniciar la aplicación." : "Usa un puerto entre 1024 y 65535"}
              slotProps={{ htmlInput: { inputMode: "numeric" } }}
              sx={{ maxWidth: 260 }}
            />
          </SectionCard>

          <SectionCard icon={<TollRounded />} title="Moneda y créditos" subtitle="Moneda de los precios y reglas de los saldos de los clientes.">
            <TextField
              select
              label="Moneda"
              value={currencyCode}
              onChange={(e) => setCurrencyCode(e.target.value)}
              helperText={`1 crédito = 1 ${CURRENCIES.find((c) => c.code === currencyCode)?.name.toLowerCase() ?? currencyCode}. Cambia el símbolo, los botones de cobro y el conteo de la caja.`}
              sx={{ maxWidth: 360, mb: 2 }}
            >
              {CURRENCIES.map((c) => (
                <MenuItem key={c.code} value={c.code}>
                  {c.name} ({c.code})
                </MenuItem>
              ))}
            </TextField>
            <FormControlLabel
              control={<Switch checked={allowNegative} onChange={(e) => setAllowNegative(e.target.checked)} color="warning" />}
              label={
                <Box>
                  <Typography fontWeight={600}>Permitir saldo negativo</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {allowNegative
                      ? "Se puede cobrar aunque el cliente no tenga créditos suficientes (queda a deber)."
                      : "Un cobro se rechaza si el cliente no tiene créditos suficientes."}
                  </Typography>
                </Box>
              }
              sx={{ alignItems: "flex-start", m: 0, gap: 1, "& .MuiSwitch-root": { mt: -0.5 } }}
            />
          </SectionCard>
        </Stack>

        <SectionCard icon={<PaletteRounded />} title="Colores de la marca" subtitle="La vista previa se aplica en vivo a toda la app.">
          <Stack spacing={2.5}>
            <ColorField label="Color primario" value={primary} onChange={setPrimary} fallback={BRAND.red} />
            <ColorField label="Color secundario" value={secondary} onChange={setSecondary} fallback={BRAND.blue} />
            <BrandPreview name={storeName.trim() || "Tu tienda"} primary={isHexColor(primary) ? primary : BRAND.red} secondary={isHexColor(secondary) ? secondary : BRAND.blue} />
            <Button
              size="small"
              color="inherit"
              startIcon={<RestartAltRounded />}
              sx={{ alignSelf: "flex-start" }}
              onClick={() => {
                setPrimary(BRAND.red);
                setSecondary(BRAND.blue);
              }}
            >
              Colores predeterminados
            </Button>
          </Stack>
        </SectionCard>
      </Box>

      {save.isError && <Alert severity="error">{errorMessage(save.error)}</Alert>}

      <Stack direction="row" spacing={1.5} justifyContent="flex-end">
        <Button color="inherit" disabled={!dirty || save.isPending} onClick={reset}>
          Descartar cambios
        </Button>
        <Button variant="contained" size="large" startIcon={<SaveRounded />} disabled={!dirty || !valid} loading={save.isPending} onClick={() => save.mutate()}>
          Guardar
        </Button>
      </Stack>

      <Snackbar open={saved} autoHideDuration={3000} onClose={() => setSaved(false)} anchorOrigin={{ vertical: "top", horizontal: "right" }} sx={{ top: { xs: 84 } }}>
        <Alert severity="success" variant="filled" onClose={() => setSaved(false)}>
          Configuración guardada
        </Alert>
      </Snackbar>
    </Stack>
  );
}

function ColorField({
  label,
  value,
  onChange,
  fallback,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  fallback: string;
}) {
  const valid = isHexColor(value);
  return (
    <Box>
      <Stack direction="row" spacing={1.5} alignItems="flex-start">
        <Box
          component="label"
          sx={{
            position: "relative",
            width: 56,
            height: 56,
            flexShrink: 0,
            borderRadius: "12px",
            cursor: "pointer",
            background: valid ? value : fallback,
            border: `2px solid ${alpha("#fff", 0.2)}`,
            boxShadow: `0 6px 20px -8px ${valid ? value : fallback}`,
            transition: "transform .15s ease",
            "&:hover": { transform: "scale(1.05)" },
          }}
        >
          <input
            type="color"
            value={valid && value.length === 7 ? value : fallback}
            onChange={(e) => onChange(e.target.value.toUpperCase())}
            style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer", width: "100%", height: "100%" }}
            aria-label={label}
          />
        </Box>
        <TextField
          label={label}
          value={value}
          onChange={(e) => onChange(e.target.value.trim())}
          error={!valid}
          helperText={valid ? " " : "Formato #RRGGBB"}
          slotProps={{
            input: { startAdornment: <InputAdornment position="start">HEX</InputAdornment> },
            htmlInput: { maxLength: 7, style: { fontFamily: "monospace", textTransform: "uppercase" } },
          }}
        />
      </Stack>
      <Stack direction="row" spacing={1} sx={{ mt: 0.5, ml: "68px" }}>
        {SWATCHES.map((c) => (
          <Tooltip key={c} title={c}>
            <Box
              role="button"
              onClick={() => onChange(c)}
              sx={{
                width: 24,
                height: 24,
                borderRadius: "50%",
                cursor: "pointer",
                background: c,
                border: `2px solid ${value.toLowerCase() === c.toLowerCase() ? "#fff" : "transparent"}`,
                transition: "transform .15s ease",
                "&:hover": { transform: "scale(1.2)" },
              }}
            />
          </Tooltip>
        ))}
      </Stack>
    </Box>
  );
}

function BrandPreview({ name, primary, secondary }: { name: string; primary: string; secondary: string }) {
  return (
    <Box
      sx={{
        p: 2.5,
        borderRadius: "16px",
        border: `1px solid ${alpha("#fff", 0.08)}`,
        background: `linear-gradient(130deg, ${alpha(primary, 0.25)}, ${alpha(BRAND.surface, 0.9)} 50%, ${alpha(secondary, 0.22)})`,
      }}
    >
      <Typography variant="overline" sx={{ color: secondary }}>
        Vista previa
      </Typography>
      <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: 2 }}>
        <EmojiEventsRounded sx={{ color: primary, fontSize: 32 }} />
        <Typography variant="h6">Torneo semanal · {name}</Typography>
      </Stack>
      <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
        <Button variant="contained" color="primary" size="small">
          Inscribir
        </Button>
        <Button variant="contained" color="secondary" size="small">
          Ver ranking
        </Button>
        <Button variant="outlined" color="secondary" size="small">
          Detalles
        </Button>
        <Chip label="En curso" color="primary" size="small" />
        <Chip label="Ronda 3" color="secondary" size="small" variant="outlined" />
      </Stack>
    </Box>
  );
}
