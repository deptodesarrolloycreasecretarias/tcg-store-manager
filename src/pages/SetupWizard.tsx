import { useState, type FormEvent } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Stack,
  Step,
  StepLabel,
  Stepper,
  TextField,
  Typography,
  alpha,
} from "@mui/material";
import StorefrontRounded from "@mui/icons-material/StorefrontRounded";
import AdminPanelSettingsRounded from "@mui/icons-material/AdminPanelSettingsRounded";
import PasswordRounded from "@mui/icons-material/PasswordRounded";
import RocketLaunchRounded from "@mui/icons-material/RocketLaunchRounded";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { errorMessage } from "../api/client";
import { api, qk } from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import { Logo } from "../components/Logo";
import { UserAvatar } from "../components/UserAvatar";

const STEPS = [
  { label: "Tienda", icon: <StorefrontRounded /> },
  { label: "Administrador", icon: <AdminPanelSettingsRounded /> },
  { label: "PIN", icon: <PasswordRounded /> },
];

const digitsOnly = (v: string) => v.replace(/\D/g, "").slice(0, 8);

export function SetupWizard() {
  const [step, setStep] = useState(0);
  const [storeName, setStoreName] = useState("");
  const [adminName, setAdminName] = useState("");
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { acceptLogin } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const pinValid = /^\d{4,8}$/.test(pin);
  const pinsMatch = pin === pin2;
  const canNext = [storeName.trim().length > 0, adminName.trim().length > 0, pinValid && pinsMatch][step];

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await api.setup({ storeName: storeName.trim(), adminName: adminName.trim(), pin });
      acceptLogin(res);
      await Promise.all([
        qc.invalidateQueries({ queryKey: qk.publicSettings }),
        qc.invalidateQueries({ queryKey: qk.loginUsers }),
      ]);
      qc.setQueryData(qk.setupStatus, { needsSetup: false });
      navigate("/", { replace: true });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!canNext) return;
    if (step < 2) {
      setStep(step + 1);
      setTouched(false);
    } else void submit();
  };

  return (
    <Box sx={{ position: "relative", zIndex: 1, minHeight: "100vh", display: "grid", placeItems: "center", p: 3 }}>
      <Stack direction="row" spacing={6} alignItems="center" sx={{ width: "100%", maxWidth: 1040 }}>
        {/* Bienvenida */}
        <Stack spacing={2.5} sx={{ flex: 1, display: { xs: "none", md: "flex" } }} className="gg-fade-up">
          <Logo height={220} glow float sx={{ alignSelf: "flex-start" }} />
          <Typography variant="overline" color="secondary">
            Primera configuración
          </Typography>
          <Typography variant="h3" sx={{ lineHeight: 1.05 }}>
            ¡Bienvenido a tu nueva
            <Box component="span" sx={{ color: "primary.main" }}>
              {" "}
              central de torneos!
            </Box>
          </Typography>
          <Typography color="text.secondary" sx={{ maxWidth: 420 }}>
            En tres pasos dejamos lista la tienda: su nombre, la cuenta del administrador y un PIN para entrar.
            Todo se guarda en esta computadora.
          </Typography>
        </Stack>

        {/* Formulario */}
        <Card sx={{ flex: 1, maxWidth: 520, width: "100%" }} className="gg-fade-up">
          <CardContent component="form" onSubmit={onSubmit} sx={{ p: { xs: 3, sm: 4 }, "&:last-child": { pb: 4 } }}>
            <Stack alignItems="center" sx={{ display: { xs: "flex", md: "none" }, mb: 2 }}>
              <Logo height={120} glow />
            </Stack>
            <Stepper activeStep={step} alternativeLabel sx={{ mb: 4 }}>
              {STEPS.map((s) => (
                <Step key={s.label}>
                  <StepLabel>{s.label}</StepLabel>
                </Step>
              ))}
            </Stepper>

            <Box key={step} className="gg-fade-up" sx={{ minHeight: 210 }}>
              <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: 2.5 }}>
                <Box
                  sx={(t) => ({
                    display: "grid",
                    placeItems: "center",
                    width: 48,
                    height: 48,
                    borderRadius: "12px",
                    color: t.palette.primary.main,
                    background: alpha(t.palette.primary.main, 0.14),
                    border: `1px solid ${alpha(t.palette.primary.main, 0.3)}`,
                  })}
                >
                  {STEPS[step].icon}
                </Box>
                <Box>
                  <Typography variant="h5">
                    {["¿Cómo se llama la tienda?", "¿Quién administra?", "Crea tu PIN"][step]}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {
                      [
                        "Aparecerá en la barra lateral y en las pantallas.",
                        "Esta cuenta podrá configurar todo y crear más usuarios.",
                        "De 4 a 8 dígitos. Lo usarás para iniciar sesión.",
                      ][step]
                    }
                  </Typography>
                </Box>
              </Stack>

              {step === 0 && (
                <TextField
                  autoFocus
                  label="Nombre de la tienda"
                  placeholder="Ej. Cartas El Dragón"
                  value={storeName}
                  onChange={(e) => setStoreName(e.target.value)}
                  error={touched && !storeName.trim()}
                  helperText={touched && !storeName.trim() ? "Escribe el nombre de la tienda" : " "}
                  slotProps={{ htmlInput: { maxLength: 60 } }}
                />
              )}

              {step === 1 && (
                <Stack spacing={2}>
                  <TextField
                    autoFocus
                    label="Tu nombre"
                    placeholder="Ej. Administrador"
                    value={adminName}
                    onChange={(e) => setAdminName(e.target.value)}
                    error={touched && !adminName.trim()}
                    helperText={touched && !adminName.trim() ? "Escribe el nombre del administrador" : " "}
                    slotProps={{ htmlInput: { maxLength: 40 } }}
                  />
                  {adminName.trim() && (
                    <Stack direction="row" spacing={1.5} alignItems="center" className="gg-fade-up">
                      <UserAvatar name={adminName} size={44} />
                      <Box>
                        <Typography fontWeight={600}>{adminName.trim()}</Typography>
                        <Typography variant="body2" color="text.secondary">
                          Administrador de {storeName.trim() || "la tienda"}
                        </Typography>
                      </Box>
                    </Stack>
                  )}
                </Stack>
              )}

              {step === 2 && (
                <Stack spacing={1}>
                  <TextField
                    autoFocus
                    label="PIN"
                    type="password"
                    value={pin}
                    onChange={(e) => setPin(digitsOnly(e.target.value))}
                    error={touched && !pinValid}
                    helperText={touched && !pinValid ? "El PIN debe tener de 4 a 8 dígitos" : " "}
                    slotProps={{ htmlInput: { inputMode: "numeric", autoComplete: "new-password", style: { letterSpacing: "0.4em", fontSize: 22 } } }}
                  />
                  <TextField
                    label="Confirma el PIN"
                    type="password"
                    value={pin2}
                    onChange={(e) => setPin2(digitsOnly(e.target.value))}
                    error={(touched || pin2.length >= pin.length) && pin2.length > 0 && !pinsMatch}
                    helperText={pin2.length > 0 && !pinsMatch && (touched || pin2.length >= pin.length) ? "Los PIN no coinciden" : " "}
                    slotProps={{ htmlInput: { inputMode: "numeric", autoComplete: "new-password", style: { letterSpacing: "0.4em", fontSize: 22 } } }}
                  />
                </Stack>
              )}
            </Box>

            {error && (
              <Alert severity="error" sx={{ mb: 2 }}>
                {error}
              </Alert>
            )}

            <Stack direction="row" spacing={1.5} justifyContent="space-between">
              <Button color="inherit" disabled={step === 0 || saving} onClick={() => setStep(step - 1)}>
                Atrás
              </Button>
              <Button
                type="submit"
                variant="contained"
                size="large"
                loading={saving}
                endIcon={step === 2 ? <RocketLaunchRounded /> : undefined}
              >
                {step === 2 ? "Comenzar" : "Siguiente"}
              </Button>
            </Stack>
          </CardContent>
        </Card>
      </Stack>
    </Box>
  );
}
