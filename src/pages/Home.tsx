import { Box, Button, Card, CardContent, Chip, Skeleton, Stack, Typography, alpha } from "@mui/material";
import BackupRounded from "@mui/icons-material/BackupRounded";
import CheckCircleRounded from "@mui/icons-material/CheckCircleRounded";
import ErrorOutlineRounded from "@mui/icons-material/ErrorOutlineRounded";
import ScheduleRounded from "@mui/icons-material/ScheduleRounded";
import StyleRounded from "@mui/icons-material/StyleRounded";
import ArrowForwardRounded from "@mui/icons-material/ArrowForwardRounded";
import { useState, type ReactNode } from "react";
import { Alert, ButtonBase } from "@mui/material";
import PointOfSaleRounded from "@mui/icons-material/PointOfSaleRounded";
import AddCardRounded from "@mui/icons-material/AddCardRounded";
import PersonAddRounded from "@mui/icons-material/PersonAddRounded";
import SearchRounded from "@mui/icons-material/SearchRounded";
import TodayRounded from "@mui/icons-material/TodayRounded";
import GroupsRounded from "@mui/icons-material/GroupsRounded";
import SavingsRounded from "@mui/icons-material/SavingsRounded";
import ReceiptLongRounded from "@mui/icons-material/ReceiptLongRounded";
import { useQuery } from "@tanstack/react-query";
import { errorMessage } from "../api/client";
import { NewCustomerDialog } from "../components/CustomerFormDialog";
import { OpTypeChip, SignedAmount } from "../components/Credits";
import { formatCredits, formatMoney } from "../utils/credits";
import LockOpenRounded from "@mui/icons-material/LockOpenRounded";
import LockRounded from "@mui/icons-material/LockRounded";
import { formatTime, localDate } from "../utils/dates";
import { useNavigate } from "react-router-dom";
import { api, qk } from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import { useBrand } from "../theme/BrandProvider";
import { formatDateTime, formatRelative, greeting } from "../utils/format";
import { TournamentsHomeCard } from "./tournaments/Widgets";
import { TopMonthCard } from "./ranking/TopMonthCard";
import { useLiveInterval } from "../hooks/useLiveEvents";

export function Home() {
  const { user, isAdmin } = useAuth();
  const { storeName } = useBrand();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const today = new Date().toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long" });

  const actions = [
    { label: "Vender", description: "Punto de venta con lector de códigos", icon: <PointOfSaleRounded />, accent: "#D23C46", kbd: "F2 libre · F12 cobrar", onClick: () => navigate("/vender") },
    { label: "Recargar", description: "Agregar créditos a un cliente", icon: <AddCardRounded />, accent: "#2FA3E6", kbd: "50 · 100 · 200 · 500", onClick: () => navigate("/creditos/recarga") },
    { label: "Nuevo cliente", description: "Registro rápido con apodo", icon: <PersonAddRounded />, accent: "#3DD68C", kbd: "Nombre · apodo · tel.", onClick: () => setCreating(true) },
    { label: "Buscar cliente", description: "Desde cualquier pantalla", icon: <SearchRounded />, accent: "#F5B94A", kbd: "Ctrl + K", onClick: () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true })) },
  ];

  return (
    <Stack spacing={3}>
      {/* Bienvenida */}
      <Card
        sx={(t) => ({
          position: "relative",
          overflow: "hidden",
          background: `linear-gradient(120deg, ${alpha(t.palette.primary.main, 0.28)} 0%, ${alpha(t.palette.surface.raised, 0.85)} 45%, ${alpha(t.palette.secondary.main, 0.22)} 100%)`,
        })}
      >
        <Box
          aria-hidden
          sx={(t) => ({
            position: "absolute",
            right: -60,
            top: -80,
            width: 320,
            height: 320,
            borderRadius: "50%",
            background: `radial-gradient(circle, ${alpha(t.palette.secondary.main, 0.35)}, transparent 65%)`,
          })}
        />
        <CardContent sx={{ p: { xs: 3, md: 3.5 }, position: "relative" }}>
          <Typography variant="overline" color="secondary">
            {today}
          </Typography>
          <Typography variant="h3" sx={{ mt: 0.25, fontSize: { xs: 30, xl: 40 } }}>
            {greeting()}, {user?.name}
          </Typography>
          <Typography color="text.secondary" sx={{ mt: 0.75, maxWidth: 680, fontSize: 16 }}>
            Todo listo en {storeName}. Cobra, recarga, organiza torneos y sigue el ranking del mes de tus jugadores.
          </Typography>
        </CardContent>
      </Card>

      {/* Accesos rápidos */}
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 2 }}>
        {actions.map((a, idx) => (
          <ActionCard key={a.label} {...a} index={idx} />
        ))}
      </Box>

      <SalesTodayCard />

      <TournamentsHomeCard />

      <TodaySummary />

      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", lg: "minmax(0, 1fr) minmax(0, 1.25fr)" }, gap: 2.5, alignItems: "stretch" }}>
        <TopMonthCard />
        <Stack spacing={2.5}>
          {isAdmin && <BackupStatusCard />}
          <GamesCard />
        </Stack>
      </Box>

      {creating && (
        <NewCustomerDialog
          open
          onClose={() => setCreating(false)}
          onCreated={(c) => {
            setCreating(false);
            navigate(`/clientes/${c.id}`);
          }}
        />
      )}
    </Stack>
  );
}

function ActionCard({ label, description, icon, accent, kbd, index, onClick }: { label: string; description: string; icon: ReactNode; accent: string; kbd: string; index: number; onClick: () => void }) {
  return (
    <Card
      className="gg-fade-up"
      sx={{
        animationDelay: `${index * 60}ms`,
        position: "relative",
        overflow: "hidden",
        transition: "transform .2s ease, border-color .2s ease, box-shadow .2s ease",
        "&:hover": { transform: "translateY(-3px)", borderColor: alpha(accent, 0.55), boxShadow: `0 18px 40px -20px ${alpha(accent, 0.8)}` },
      }}
    >
      <ButtonBase onClick={onClick} sx={{ display: "block", width: "100%", textAlign: "left", p: 2.25 }}>
        <Box aria-hidden sx={{ position: "absolute", inset: 0, background: `radial-gradient(220px 120px at 100% 0%, ${alpha(accent, 0.22)}, transparent 70%)` }} />
        <Stack direction="row" spacing={1.75} alignItems="center" sx={{ position: "relative" }}>
          <Box
            sx={{
              display: "grid",
              placeItems: "center",
              width: 52,
              height: 52,
              borderRadius: "14px",
              color: "#fff",
              background: `linear-gradient(135deg, ${accent}, ${alpha(accent, 0.6)})`,
              boxShadow: `0 10px 24px -10px ${accent}`,
              "& svg": { fontSize: 28 },
              flexShrink: 0,
            }}
          >
            {icon}
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="h6" sx={{ lineHeight: 1.15 }}>
              {label}
            </Typography>
            <Typography variant="body2" color="text.secondary" noWrap>
              {description}
            </Typography>
          </Box>
        </Stack>
        <Typography variant="caption" sx={{ position: "relative", display: "block", mt: 1.25, color: accent, fontWeight: 600 }}>
          {kbd}
        </Typography>
      </ButtonBase>
    </Card>
  );
}

/** Fase 8: ventas de hoy (total, efectivo, créditos) y estado de la caja. */
function SalesTodayCard() {
  const navigate = useNavigate();
  const dashInterval = useLiveInterval(60_000);
  const { data, isLoading } = useQuery({ queryKey: qk.dashboard, queryFn: api.dashboard, refetchInterval: dashInterval });
  const s = data?.today.sales;
  const cash = data?.cash;
  const tiles = [
    { label: "Total vendido", value: s && formatMoney(s.total), color: "#D23C46", hint: s ? `${s.count} ${s.count === 1 ? "venta" : "ventas"}` : " " },
    { label: "En efectivo", value: s && formatMoney(s.cash), color: "#3DD68C" },
    { label: "Con créditos", value: s && formatCredits(s.credits), color: "#2FA3E6" },
  ];
  return (
    <Card>
      <CardContent sx={{ p: 2.5 }}>
        <Stack direction="row" spacing={1.25} alignItems="center" sx={{ mb: 2 }} flexWrap="wrap" useFlexGap>
          <PointOfSaleRounded color="primary" />
          <Typography variant="h6" sx={{ flex: 1 }}>
            Ventas de hoy
          </Typography>
          {cash && (
            <Chip
              icon={cash.open ? <LockOpenRounded /> : <LockRounded />}
              color={cash.open ? "success" : "warning"}
              variant="outlined"
              label={cash.open ? `Caja abierta · esperado ${formatMoney(cash.expected)}` : "Caja cerrada"}
              onClick={() => navigate("/vender/caja")}
            />
          )}
          <Button size="small" color="secondary" endIcon={<ArrowForwardRounded />} onClick={() => navigate("/vender/ventas")}>
            Ver ventas
          </Button>
        </Stack>
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 1.5 }}>
          {tiles.map((t) => (
            <Box key={t.label} sx={{ p: 1.5, borderRadius: "12px", border: `1px solid ${alpha(t.color, 0.25)}`, background: `linear-gradient(140deg, ${alpha(t.color, 0.12)}, transparent)` }}>
              <Typography variant="caption" color="text.secondary">
                {t.label}
              </Typography>
              {isLoading ? (
                <Skeleton width="60%" height={32} />
              ) : (
                <Typography sx={{ fontFamily: '"Oxanium", sans-serif', fontWeight: 700, fontSize: 24, lineHeight: 1.2 }}>{t.value ?? "—"}</Typography>
              )}
              {t.hint && (
                <Typography variant="caption" color="text.secondary">
                  {t.hint}
                </Typography>
              )}
            </Box>
          ))}
        </Box>
      </CardContent>
    </Card>
  );
}

function TodaySummary() {
  const navigate = useNavigate();
  const dashInterval = useLiveInterval(60_000);
  const { data, isLoading, error } = useQuery({ queryKey: qk.dashboard, queryFn: api.dashboard, refetchInterval: dashInterval });
  const tiles = [
    { label: "Recargado hoy", value: data && formatCredits(data.today.recharged), color: "#2FA3E6" },
    { label: "Consumido hoy", value: data && formatCredits(data.today.spent), color: "#FF5C6A" },
    { label: "Operaciones hoy", value: data && String(data.today.operations), color: "#F5B94A" },
    { label: "Clientes nuevos", value: data && String(data.today.newCustomers), color: "#3DD68C" },
  ];
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", lg: "minmax(0, 1fr) minmax(0, 1.5fr)" }, gap: 2.5 }}>
      <Card>
        <CardContent sx={{ p: 2.5 }}>
          <Stack direction="row" spacing={1.25} alignItems="center" sx={{ mb: 2 }}>
            <TodayRounded color="secondary" />
            <Typography variant="h6" sx={{ flex: 1 }}>
              Resumen del día
            </Typography>
          </Stack>
          {error && <Alert severity="error">{errorMessage(error)}</Alert>}
          <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5 }}>
            {tiles.map((t) => (
              <Box key={t.label} sx={{ p: 1.5, borderRadius: "12px", border: `1px solid ${alpha(t.color, 0.25)}`, background: `linear-gradient(140deg, ${alpha(t.color, 0.12)}, transparent)` }}>
                <Typography variant="caption" color="text.secondary">
                  {t.label}
                </Typography>
                {isLoading ? (
                  <Skeleton width="60%" height={32} />
                ) : (
                  <Typography sx={{ fontFamily: '"Oxanium", sans-serif', fontWeight: 700, fontSize: 24, lineHeight: 1.2 }}>{t.value ?? "—"}</Typography>
                )}
              </Box>
            ))}
          </Box>
          {data && (
            <Stack direction="row" spacing={1} sx={{ mt: 2 }} flexWrap="wrap" useFlexGap>
              <Chip icon={<GroupsRounded />} label={`${data.customers.active} ${data.customers.active === 1 ? "cliente activo" : "clientes activos"}`} variant="outlined" onClick={() => navigate("/clientes")} />
              <Chip icon={<SavingsRounded />} label={`${data.customers.withBalance} con saldo`} variant="outlined" color="success" />
            </Stack>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardContent sx={{ p: 2.5, pb: "12px !important" }}>
          <Stack direction="row" spacing={1.25} alignItems="center" sx={{ mb: 1 }}>
            <ReceiptLongRounded color="primary" />
            <Typography variant="h6" sx={{ flex: 1 }}>
              Últimas operaciones
            </Typography>
            <Button size="small" color="secondary" endIcon={<ArrowForwardRounded />} onClick={() => navigate("/creditos/diario")}>
              Ver diario
            </Button>
          </Stack>
          {isLoading && [0, 1, 2, 3].map((i) => <Skeleton key={i} height={44} />)}
          {data?.recentOperations.length === 0 && (
            <Typography color="text.secondary" sx={{ py: 3, textAlign: "center" }}>
              Aún no hay operaciones. ¡Haz el primer cobro del día!
            </Typography>
          )}
          <Stack>
            {data?.recentOperations.map((op) => (
              <Stack
                key={op.id}
                direction="row"
                spacing={1.5}
                alignItems="center"
                onClick={() => navigate(`/clientes/${op.customerId}`)}
                sx={{
                  py: 0.9,
                  px: 1,
                  mx: -1,
                  borderRadius: "10px",
                  cursor: "pointer",
                  "&:hover": { background: alpha("#fff", 0.04) },
                  opacity: op.reversedById ? 0.55 : 1,
                }}
              >
                <Typography variant="body2" color="text.secondary" sx={{ width: 64, flexShrink: 0, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
                  {localDate(new Date(op.createdAt)) === localDate()
                    ? formatTime(op.createdAt)
                    : new Date(op.createdAt).toLocaleDateString("es-MX", { day: "numeric", month: "short" })}
                </Typography>
                <Box sx={{ width: 96, flexShrink: 0 }}>
                  <OpTypeChip type={op.type} />
                </Box>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography variant="body2" fontWeight={600} noWrap>
                    {op.customerNickname ?? op.customerName}
                    <Box component="span" sx={{ color: "text.secondary", fontWeight: 400 }}>
                      {" · "}
                      {op.lines[0]?.description ?? ""}
                      {op.lines.length > 1 ? ` y ${op.lines.length - 1} más` : ""}
                    </Box>
                  </Typography>
                </Box>
                <SignedAmount value={op.total} />
              </Stack>
            ))}
          </Stack>
        </CardContent>
      </Card>
    </Box>
  );
}

function BackupStatusCard() {
  const navigate = useNavigate();
  const { data, isLoading, isError } = useQuery({ queryKey: qk.backups, queryFn: api.backups });

  const last = data?.lastBackupAt ?? null;
  const ageH = last ? (Date.now() - new Date(last).getTime()) / 3600_000 : Infinity;
  const status = isError
    ? { color: "#FF5C6A", icon: <ErrorOutlineRounded />, label: "No se pudo consultar" }
    : !last
      ? { color: "#F5B94A", icon: <ErrorOutlineRounded />, label: "Aún no hay respaldos" }
      : ageH > 48
        ? { color: "#F5B94A", icon: <ScheduleRounded />, label: "Respaldo atrasado" }
        : { color: "#3DD68C", icon: <CheckCircleRounded />, label: "Datos protegidos" };

  return (
    <Card>
      <CardContent sx={{ p: 3, height: "100%", display: "flex", flexDirection: "column" }}>
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: 2.5 }}>
          <BackupRounded color="secondary" />
          <Typography variant="h6" sx={{ flex: 1 }}>
            Respaldos
          </Typography>
        </Stack>
        {isLoading ? (
          <Skeleton variant="rounded" height={90} />
        ) : (
          <Stack spacing={1.5} sx={{ flex: 1 }}>
            <Stack direction="row" spacing={1.5} alignItems="center">
              <Box
                sx={{
                  display: "grid",
                  placeItems: "center",
                  width: 48,
                  height: 48,
                  borderRadius: "50%",
                  color: status.color,
                  background: alpha(status.color, 0.14),
                  boxShadow: `0 0 24px -6px ${alpha(status.color, 0.7)}`,
                }}
              >
                {status.icon}
              </Box>
              <Box>
                <Typography fontWeight={700}>{status.label}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {last ? `Último: ${formatRelative(last)} · ${formatDateTime(last)}` : "Crea el primero desde Configuración"}
                </Typography>
              </Box>
            </Stack>
            {data && (
              <Typography variant="body2" color="text.secondary">
                {data.items.length} {data.items.length === 1 ? "respaldo guardado" : "respaldos guardados"}
              </Typography>
            )}
          </Stack>
        )}
        <Button
          sx={{ mt: 2, alignSelf: "flex-start" }}
          color="secondary"
          endIcon={<ArrowForwardRounded />}
          onClick={() => navigate("/configuracion/respaldos")}
        >
          Ver respaldos
        </Button>
      </CardContent>
    </Card>
  );
}

function GamesCard() {
  const { data, isLoading } = useQuery({ queryKey: qk.games, queryFn: api.games });
  const games = data?.filter((g) => g.active) ?? [];

  return (
    <Card>
      <CardContent sx={{ p: 3 }}>
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: 2.5 }}>
          <StyleRounded color="primary" />
          <Typography variant="h6" sx={{ flex: 1 }}>
            Juegos activos
          </Typography>
          {data && <Chip size="small" label={games.length} />}
        </Stack>
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))", gap: 1.5 }}>
          {isLoading
            ? [0, 1, 2].map((i) => <Skeleton key={i} variant="rounded" height={84} />)
            : games.map((g) => (
                <Box
                  key={g.id}
                  sx={{
                    position: "relative",
                    overflow: "hidden",
                    p: 2,
                    borderRadius: "12px",
                    border: `1px solid ${alpha(g.color, 0.35)}`,
                    background: `linear-gradient(140deg, ${alpha(g.color, 0.2)}, ${alpha(g.color, 0.04)})`,
                    transition: "transform .2s ease, box-shadow .2s ease",
                    "&:hover": { transform: "translateY(-2px)", boxShadow: `0 12px 28px -14px ${g.color}` },
                  }}
                >
                  <Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: g.color, boxShadow: `0 0 10px ${g.color}`, mb: 1.25 }} />
                  <Typography variant="h6" sx={{ lineHeight: 1.1 }}>
                    {g.name}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    Victoria {g.winPoints} · Empate {g.drawPoints}
                  </Typography>
                </Box>
              ))}
        </Box>
        {!isLoading && games.length === 0 && (
          <Typography color="text.secondary">No hay juegos activos.</Typography>
        )}
      </CardContent>
    </Card>
  );
}
