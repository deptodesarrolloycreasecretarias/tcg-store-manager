import { Suspense, lazy } from "react";
import { Box, Skeleton, Tab, Tabs, alpha } from "@mui/material";
import AddCardRounded from "@mui/icons-material/AddCardRounded";
import ReceiptLongRounded from "@mui/icons-material/ReceiptLongRounded";
import InsightsRounded from "@mui/icons-material/InsightsRounded";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { RechargeTab } from "./RechargeTab";
import { JournalTab } from "./JournalTab";

// Los reportes usan @mui/x-charts: se cargan aparte.
const ReportsTab = lazy(() => import("./ReportsTab").then((m) => ({ default: m.ReportsTab })));

const TABS = [
  { slug: "recarga", label: "Recarga", icon: <AddCardRounded /> },
  { slug: "diario", label: "Diario", icon: <ReceiptLongRounded /> },
  { slug: "reportes", label: "Reportes", icon: <InsightsRounded />, adminOnly: true },
];

export function CreditsPage() {
  const { tab } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { isAdmin } = useAuth();
  // Fase 8: el catálogo se movió a Inventario → Productos y el cobro con productos a Vender.
  if (tab === "catalogo") return <Navigate to="/inventario/productos" replace />;
  if (tab === "cobro") {
    const sp = new URLSearchParams(location.search);
    const recharge = sp.get("modo") === "recargar";
    sp.delete("modo");
    const q = sp.toString();
    return <Navigate to={`${recharge ? "/creditos/recarga" : "/vender"}${q ? `?${q}` : ""}`} replace />;
  }
  const tabs = TABS.filter((t) => !t.adminOnly || isAdmin);
  const current = tabs.find((t) => t.slug === tab);
  if (!current) return <Navigate to="/creditos/recarga" replace />;

  return (
    <>
      <Box
        sx={(t) => ({
          mb: 2,
          borderRadius: "16px",
          px: 1,
          background: alpha(t.palette.surface.main, 0.7),
          border: `1px solid ${alpha("#fff", 0.06)}`,
          backdropFilter: "blur(10px)",
        })}
      >
        <Tabs
          value={current.slug}
          onChange={(_, v) => navigate(`/creditos/${v}`)}
          sx={{ minHeight: 48, "& .MuiTab-root": { minHeight: 48 }, "& .MuiTabs-indicator": { height: 3, borderRadius: 3 } }}
        >
          {tabs.map((t) => (
            <Tab key={t.slug} value={t.slug} label={t.label} icon={t.icon} iconPosition="start" />
          ))}
        </Tabs>
      </Box>
      <Box key={current.slug} className="gg-fade-up">
        {current.slug === "recarga" && <RechargeTab />}
        {current.slug === "diario" && <JournalTab />}
        {current.slug === "reportes" && (
          <Suspense fallback={<Skeleton variant="rounded" height={420} />}>
            <ReportsTab />
          </Suspense>
        )}
      </Box>
    </>
  );
}
