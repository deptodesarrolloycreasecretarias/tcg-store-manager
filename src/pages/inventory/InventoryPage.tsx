// Fase 8: Inventario (STAFF+): Productos, Entradas, Movimientos (kárdex) y Resumen (ADMIN).
import { Box, Tab, Tabs, alpha } from "@mui/material";
import Inventory2Rounded from "@mui/icons-material/Inventory2Rounded";
import MoveToInboxRounded from "@mui/icons-material/MoveToInboxRounded";
import SwapVertRounded from "@mui/icons-material/SwapVertRounded";
import AssessmentRounded from "@mui/icons-material/AssessmentRounded";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { ProductsTab } from "./ProductsTab";
import { EntriesTab } from "./EntriesTab";
import { MovementsTab } from "./MovementsTab";
import { SummaryTab } from "./SummaryTab";

const TABS = [
  { slug: "productos", label: "Productos", icon: <Inventory2Rounded /> },
  { slug: "entradas", label: "Entradas", icon: <MoveToInboxRounded /> },
  { slug: "movimientos", label: "Movimientos", icon: <SwapVertRounded /> },
  { slug: "resumen", label: "Resumen", icon: <AssessmentRounded />, adminOnly: true },
];

export function InventoryPage() {
  const { tab } = useParams();
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const tabs = TABS.filter((t) => !t.adminOnly || isAdmin);
  const current = tabs.find((t) => t.slug === tab);
  if (!current) return <Navigate to="/inventario/productos" replace />;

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
          onChange={(_, v) => navigate(`/inventario/${v}`)}
          sx={{ minHeight: 48, "& .MuiTab-root": { minHeight: 48 }, "& .MuiTabs-indicator": { height: 3, borderRadius: 3 } }}
        >
          {tabs.map((t) => (
            <Tab key={t.slug} value={t.slug} label={t.label} icon={t.icon} iconPosition="start" />
          ))}
        </Tabs>
      </Box>
      <Box key={current.slug} className="gg-fade-up">
        {current.slug === "productos" && <ProductsTab />}
        {current.slug === "entradas" && <EntriesTab />}
        {current.slug === "movimientos" && <MovementsTab />}
        {current.slug === "resumen" && <SummaryTab />}
      </Box>
    </>
  );
}
