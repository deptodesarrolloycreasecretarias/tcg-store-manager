import { Suspense, lazy, useEffect, type ReactNode } from "react";
import { Button, Skeleton } from "@mui/material";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { HashRouter, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { ApiError, errorMessage, session } from "./api/client";
import { api, qk } from "./api/endpoints";
import { checkForUpdate, updaterAvailable } from "./api/updater";
import { AuthProvider, useAuth } from "./auth/AuthContext";
import { FullScreenState } from "./components/FullScreenState";
import { Starfield } from "./components/Starfield";
import { ToastProvider, useToast } from "./components/Toast";
import { useLiveEvents } from "./hooks/useLiveEvents";
import { PlayerPortal } from "./pages/public/PlayerPortal";
import { TvPicker } from "./pages/public/TvPicker";
import { CustomersPage } from "./pages/customers/CustomersPage";
import { CustomerDetailPage } from "./pages/customers/CustomerDetailPage";
import { CreditsPage } from "./pages/credits/CreditsPage";
import { SalesPage } from "./pages/sales/SalesPage";
import { InventoryPage } from "./pages/inventory/InventoryPage";
import { MainLayout } from "./layouts/MainLayout";
import { Home } from "./pages/Home";
import { Login } from "./pages/Login";
import { SetupWizard } from "./pages/SetupWizard";
import { SettingsPage } from "./pages/settings/SettingsPage";
import { TournamentsPage } from "./pages/tournaments/TournamentsPage";
import { TournamentFormPage } from "./pages/tournaments/TournamentFormPage";
import { ControlPage } from "./pages/tournaments/ControlPage";
import { TvScreen } from "./pages/tournaments/TvScreen";
import { RankingPage } from "./pages/ranking/RankingPage";
import { RankingTvScreen } from "./pages/ranking/RankingTvScreen";
import { BrandProvider } from "./theme/BrandProvider";

// Fase 7: las estadísticas usan @mui/x-charts; se cargan aparte.
const StatsPage = lazy(() => import("./pages/stats/StatsPage").then((m) => ({ default: m.StatsPage })));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 30_000,
      // Reintentar solo errores de red o del servidor, nunca 4xx.
      retry: (count, err) => count < 2 && err instanceof ApiError && (err.status === 0 || err.status >= 500),
    },
  },
});

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrandProvider>
        <Starfield />
        <ToastProvider>
          <HashRouter>
            <AuthProvider>
              <LiveEvents />
              <StartupUpdateCheck />
              <Gate />
            </AuthProvider>
          </HashRouter>
        </ToastProvider>
      </BrandProvider>
    </QueryClientProvider>
  );
}

function Gate() {
  const status = useQuery({ queryKey: qk.setupStatus, queryFn: api.setupStatus, staleTime: Infinity });

  if (status.isLoading) return <FullScreenState loading message="Conectando con el servidor…" />;
  if (status.isError)
    return (
      <FullScreenState
        title="No hay conexión con el servidor"
        message={errorMessage(status.error)}
        action={
          <Button variant="contained" loading={status.isFetching} onClick={() => status.refetch()}>
            Reintentar
          </Button>
        }
      />
    );
  if (status.data?.needsSetup) return <SetupWizard />;

  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        element={
          <RequireAuth>
            <MainLayout />
          </RequireAuth>
        }
      >
        <Route index element={<Home />} />
        <Route path="clientes" element={<CustomersPage />} />
        <Route path="clientes/:id" element={<CustomerDetailPage />} />
        <Route path="creditos/:tab?" element={<CreditsPage />} />
        <Route path="vender/:tab?" element={<SalesPage />} />
        <Route path="inventario/:tab?" element={<InventoryPage />} />
        <Route path="torneos" element={<TournamentsPage />} />
        <Route path="torneos/nuevo" element={<TournamentFormPage key="nuevo" />} />
        <Route path="torneos/:id/:tab?" element={<ControlPage />} />
        <Route path="ranking" element={<RankingPage />} />
        <Route
          path="estadisticas/:tab?"
          element={
            <Suspense fallback={<Skeleton variant="rounded" height={420} />}>
              <StatsPage />
            </Suspense>
          }
        />
        <Route
          path="configuracion/:tab?"
          element={
            <RequireAdmin>
              <SettingsPage />
            </RequireAdmin>
          }
        />
      </Route>
      {/* Fase 6: pantallas públicas (sin sesión) */}
      <Route path="/pantalla/torneo/:id/:vista?" element={<TvScreen />} />
      <Route path="/pantalla/ranking" element={<RankingTvScreen />} />
      <Route path="/tv" element={<TvPicker />} />
      <Route path="/jugador/:id?" element={<PlayerPortal />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, checking } = useAuth();
  if (!user && checking) return <FullScreenState loading />;
  if (!user) return <Navigate to="/login" replace />;
  // El usuario Pantalla solo ve las pantallas (sin menú).
  if (user.role === "PANTALLA") return <Navigate to="/tv" replace />;
  return children;
}

/** Tiempo real (WebSocket) para toda la app; reconecta al iniciar o cerrar sesión. */
function LiveEvents() {
  const { user, endSession } = useAuth();
  const toast = useToast();
  useLiveEvents(user?.id ?? null, () => {
    if (!session.getToken()) return;
    endSession();
    toast({ severity: "warning", title: "Sesión cerrada", message: "Se cerró tu sesión desde la PC principal", duration: 10_000 });
  });
  return null;
}

let startupUpdateChecked = false;

/** Fase 7: un ADMIN en la ventana principal busca actualizaciones en segundo plano (una vez por arranque). */
function StartupUpdateCheck() {
  const { isAdmin } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  useEffect(() => {
    if (!isAdmin || startupUpdateChecked) return;
    startupUpdateChecked = true;
    let fired = false;
    const timer = window.setTimeout(async () => {
      fired = true;
      try {
        if (!(await updaterAvailable())) return;
        const update = await checkForUpdate();
        if (!update) return;
        toast({
          severity: "info",
          title: `Nueva versión disponible: v${update.version}`,
          message: "Se puede instalar desde Configuración → Acerca de.",
          action: { label: "Ver", onClick: () => navigate("/configuracion/acerca") },
          duration: 15_000,
        });
      } catch (err) {
        console.warn("No se pudo buscar actualizaciones al iniciar", err);
      }
    }, 4_000);
    return () => {
      // Si se desmonta antes de buscar (StrictMode, cierre de sesión), se reintenta después.
      if (!fired) {
        window.clearTimeout(timer);
        startupUpdateChecked = false;
      }
    };
  }, [isAdmin, toast, navigate]);
  return null;
}

function RequireAdmin({ children }: { children: ReactNode }) {
  const { isAdmin } = useAuth();
  if (!isAdmin) return <Navigate to="/" replace />;
  return children;
}
