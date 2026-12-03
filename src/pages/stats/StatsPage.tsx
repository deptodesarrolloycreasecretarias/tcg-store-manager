// Fase 7: Estadísticas (STAFF+). Pestañas Metajuego y Asistencia; fase 8: Ventas (ADMIN).
// Usa @mui/x-charts (se carga aparte).
import { Box, Tab, Tabs } from "@mui/material";
import StyleRounded from "@mui/icons-material/StyleRounded";
import GroupsRounded from "@mui/icons-material/GroupsRounded";
import PointOfSaleRounded from "@mui/icons-material/PointOfSaleRounded";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { PageHeader } from "../../components/PageHeader";
import { GlassBar } from "../tournaments/common";
import { MetagameTab } from "./MetagameTab";
import { AttendanceTab } from "./AttendanceTab";
import { SalesReportTab } from "./SalesReportTab";

const TABS = [
  { slug: "metajuego", label: "Metajuego", icon: <StyleRounded /> },
  { slug: "asistencia", label: "Asistencia", icon: <GroupsRounded /> },
  { slug: "ventas", label: "Ventas", icon: <PointOfSaleRounded />, adminOnly: true },
];

export function StatsPage() {
  const { tab } = useParams();
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const tabs = TABS.filter((t) => !t.adminOnly || isAdmin);
  const current = tabs.find((t) => t.slug === tab);
  if (!current) return <Navigate to="/estadisticas/metajuego" replace />;

  return (
    <>
      <PageHeader title="Estadísticas" subtitle={isAdmin ? "Qué se juega, quién viene a los torneos y cómo van las ventas." : "Qué se juega, qué gana y quién viene a los torneos."} />
      <GlassBar sx={{ px: 1, mb: 2 }}>
        <Tabs
          value={current.slug}
          onChange={(_, v) => navigate(`/estadisticas/${v}`)}
          sx={{ minHeight: 48, "& .MuiTab-root": { minHeight: 48 }, "& .MuiTabs-indicator": { height: 3, borderRadius: 3 } }}
        >
          {tabs.map((t) => (
            <Tab key={t.slug} value={t.slug} label={t.label} icon={t.icon} iconPosition="start" />
          ))}
        </Tabs>
      </GlassBar>
      <Box key={current.slug} className="gg-fade-up">
        {current.slug === "metajuego" && <MetagameTab />}
        {current.slug === "asistencia" && <AttendanceTab />}
        {current.slug === "ventas" && <SalesReportTab />}
      </Box>
    </>
  );
}
