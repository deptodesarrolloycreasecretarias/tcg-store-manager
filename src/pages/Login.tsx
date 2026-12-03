import { useEffect, useState } from "react";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Stack,
  Typography,
  alpha,
} from "@mui/material";
import ArrowBackRounded from "@mui/icons-material/ArrowBackRounded";
import LockClockRounded from "@mui/icons-material/LockClockRounded";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate } from "react-router-dom";
import { ApiError, errorMessage } from "../api/client";
import { api, qk } from "../api/endpoints";
import type { LoginUser } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { Logo } from "../components/Logo";
import { PinDots, PinPad } from "../components/PinPad";
import { UserAvatar } from "../components/UserAvatar";
import { useBrand } from "../theme/BrandProvider";
import { ROLE_LABEL } from "../utils/format";

export function Login() {
  const { user } = useAuth();
  const { storeName } = useBrand();
  const [selected, setSelected] = useState<LoginUser | null>(null);
  const users = useQuery({ queryKey: qk.loginUsers, queryFn: api.loginUsers });

  if (user) return <Navigate to={user.role === "PANTALLA" ? "/tv" : "/"} replace />;

  return (
    <Box sx={{ position: "relative", zIndex: 1, minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", px: 3, py: selected ? 3 : 5 }}>
      <Stack alignItems="center" spacing={selected ? 1 : 1.5} sx={{ mb: selected ? 3 : 5 }} className="gg-fade-up">
        <Logo height={selected ? 84 : 150} glow float sx={{ transition: "height .3s ease" }} />
        <Typography variant="h4">{storeName}</Typography>
        <Typography color="text.secondary">
          {selected ? "Escribe tu PIN para entrar" : "¿Quién va a atender hoy?"}
        </Typography>
      </Stack>

      {selected ? (
        <PinPanel key={selected.id} user={selected} onBack={() => setSelected(null)} />
      ) : users.isLoading ? (
        <CircularProgress />
      ) : users.isError ? (
        <Alert severity="error" action={<Button color="inherit" onClick={() => users.refetch()}>Reintentar</Button>}>
          {errorMessage(users.error)}
        </Alert>
      ) : (
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))",
            gap: 2.5,
            width: "100%",
            maxWidth: 960,
            justifyContent: "center",
          }}
        >
          {users.data?.map((u, i) => (
            <UserCard key={u.id} user={u} index={i} onClick={() => setSelected(u)} />
          ))}
        </Box>
      )}
    </Box>
  );
}

function UserCard({ user, index, onClick }: { user: LoginUser; index: number; onClick: () => void }) {
  return (
    <ButtonBase
      onClick={onClick}
      className="gg-fade-up"
      sx={(t) => ({
        animationDelay: `${index * 60}ms`,
        borderRadius: "20px",
        flexDirection: "column",
        gap: 1.5,
        py: 3.5,
        px: 2,
        background: `linear-gradient(160deg, ${alpha(t.palette.surface.raised, 0.85)}, ${alpha(t.palette.surface.main, 0.8)})`,
        backdropFilter: "blur(10px)",
        border: `1px solid ${alpha("#fff", 0.07)}`,
        transition: "transform .2s ease, border-color .2s ease, box-shadow .2s ease",
        "&:hover, &.Mui-focusVisible": {
          transform: "translateY(-4px)",
          borderColor: alpha(t.palette.primary.main, 0.6),
          boxShadow: `0 14px 34px -14px ${alpha(t.palette.primary.main, 0.7)}`,
        },
        "&:active": { transform: "translateY(-1px) scale(.98)" },
      })}
    >
      <UserAvatar name={user.name} size={84} />
      <Typography variant="h6" sx={{ textAlign: "center", lineHeight: 1.2 }}>
        {user.name}
      </Typography>
      <Chip
        size="small"
        label={ROLE_LABEL[user.role]}
        color={user.role === "ADMIN" ? "primary" : user.role === "STAFF" ? "secondary" : "default"}
        variant="outlined"
      />
    </ButtonBase>
  );
}

function PinPanel({ user, onBack }: { user: LoginUser; onBack: () => void }) {
  const { login } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
  const [busy, setBusy] = useState(false);
  const [lockedFor, setLockedFor] = useState(0);

  useEffect(() => {
    if (lockedFor <= 0) return;
    const t = setTimeout(() => setLockedFor((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [lockedFor]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onBack();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  const submit = async () => {
    if (busy || lockedFor > 0) return;
    setBusy(true);
    setError(null);
    try {
      const u = await login(user.id, pin);
      navigate(u.role === "PANTALLA" ? "/tv" : "/", { replace: true });
    } catch (e) {
      setPin("");
      setShake((s) => s + 1);
      if (e instanceof ApiError && e.code === "SETUP_REQUIRED") {
        void qc.invalidateQueries({ queryKey: qk.setupStatus });
      }
      if (e instanceof ApiError && e.code === "LOCKED") {
        setLockedFor(e.retryAfterSeconds ?? 60);
        setError(e.message);
      } else {
        setError(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const locked = lockedFor > 0;
  const mm = Math.floor(lockedFor / 60);
  const ss = String(lockedFor % 60).padStart(2, "0");

  return (
    <Card sx={{ width: "100%", maxWidth: 420 }} className="gg-fade-up">
      <CardContent sx={{ p: 3, "&:last-child": { pb: 3 } }}>
        <Stack direction="row" alignItems="center" spacing={2} sx={{ mb: 2 }}>
          <Button onClick={onBack} color="inherit" startIcon={<ArrowBackRounded />} sx={{ minWidth: 0 }}>
            Cambiar
          </Button>
          <Box sx={{ flex: 1 }} />
          <Stack alignItems="flex-end">
            <Typography variant="h6" sx={{ lineHeight: 1.1 }}>
              {user.name}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {ROLE_LABEL[user.role]}
            </Typography>
          </Stack>
          <UserAvatar name={user.name} size={52} />
        </Stack>

        <Box key={shake} sx={{ mb: 2 }}>
          <PinDots length={pin.length} error={shake > 0 && !!error && pin.length === 0} />
        </Box>

        <Box sx={{ minHeight: 48, mb: 1.25 }}>
          {locked ? (
            <Alert severity="warning" icon={<LockClockRounded />}>
              {error ?? "Usuario bloqueado"} Intenta de nuevo en{" "}
              <b>
                {mm}:{ss}
              </b>
            </Alert>
          ) : error ? (
            <Alert severity="error">{error}</Alert>
          ) : (
            <Typography variant="body2" color="text.secondary" textAlign="center" sx={{ pt: 1.5 }}>
              También puedes usar el teclado · Enter para entrar
            </Typography>
          )}
        </Box>

        <PinPad value={pin} onChange={(v) => { setPin(v); if (!locked) setError(null); }} onSubmit={submit} disabled={busy || locked} />
      </CardContent>
    </Card>
  );
}
