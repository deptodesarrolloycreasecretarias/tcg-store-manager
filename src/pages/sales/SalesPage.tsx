// Fase 8: Vender (punto de venta) con pestañas Vender / Ventas / Caja.
import { Box, Tab, Tabs, alpha } from "@mui/material";
import PointOfSaleRounded from "@mui/icons-material/PointOfSaleRounded";
import ReceiptLongRounded from "@mui/icons-material/ReceiptLongRounded";
import AccountBalanceWalletRounded from "@mui/icons-material/AccountBalanceWalletRounded";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { PosTab } from "./PosTab";
import { SalesHistoryTab } from "./SalesHistoryTab";
import { CashTab } from "./CashTab";

const TABS = [
  { slug: "", label: "Vender", icon: <PointOfSaleRounded /> },
  { slug: "ventas", label: "Ventas", icon: <ReceiptLongRounded /> },
  { slug: "caja", label: "Caja", icon: <AccountBalanceWalletRounded /> },
];

export function SalesPage() {
  const { tab = "" } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const current = TABS.find((t) => t.slug === tab);
  if (!current) return <Navigate to="/vender" replace />;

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
          onChange={(_, v: string) => navigate(v ? `/vender/${v}` : `/vender${location.search}`)}
          sx={{ minHeight: 48, "& .MuiTab-root": { minHeight: 48 }, "& .MuiTabs-indicator": { height: 3, borderRadius: 3 } }}
        >
          {TABS.map((t) => (
            <Tab key={t.slug || "vender"} value={t.slug} label={t.label} icon={t.icon} iconPosition="start" />
          ))}
        </Tabs>
      </Box>
      <Box key={current.slug} className="gg-fade-up">
        {current.slug === "" && <PosTab />}
        {current.slug === "ventas" && <SalesHistoryTab />}
        {current.slug === "caja" && <CashTab />}
      </Box>
    </>
  );
}
