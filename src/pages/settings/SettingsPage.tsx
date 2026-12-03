import { Box, Tab, Tabs, alpha } from "@mui/material";
import StorefrontRounded from "@mui/icons-material/StorefrontRounded";
import PeopleAltRounded from "@mui/icons-material/PeopleAltRounded";
import BackupRounded from "@mui/icons-material/BackupRounded";
import StyleRounded from "@mui/icons-material/StyleRounded";
import HistoryRounded from "@mui/icons-material/HistoryRounded";
import InfoRounded from "@mui/icons-material/InfoRounded";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { PageHeader } from "../../components/PageHeader";
import { StoreTab } from "./StoreTab";
import { UsersTab } from "./UsersTab";
import { BackupsTab } from "./BackupsTab";
import { GamesTab } from "./GamesTab";
import { ActivityTab } from "./ActivityTab";
import { AboutTab } from "./AboutTab";
import { PointsTab } from "./PointsTab";
import LeaderboardRounded from "@mui/icons-material/LeaderboardRounded";
import WifiTetheringRounded from "@mui/icons-material/WifiTetheringRounded";
import { NetworkTab } from "./NetworkTab";

const TABS = [
  { slug: "tienda", label: "Tienda", icon: <StorefrontRounded />, el: <StoreTab /> },
  { slug: "usuarios", label: "Usuarios", icon: <PeopleAltRounded />, el: <UsersTab /> },
  { slug: "respaldos", label: "Respaldos", icon: <BackupRounded />, el: <BackupsTab /> },
  { slug: "juegos", label: "Juegos", icon: <StyleRounded />, el: <GamesTab /> },
  { slug: "puntos", label: "Puntos", icon: <LeaderboardRounded />, el: <PointsTab /> },
  { slug: "red", label: "Red", icon: <WifiTetheringRounded />, el: <NetworkTab /> },
  { slug: "actividad", label: "Actividad", icon: <HistoryRounded />, el: <ActivityTab /> },
  { slug: "acerca", label: "Acerca de", icon: <InfoRounded />, el: <AboutTab /> },
];

export function SettingsPage() {
  const { tab } = useParams();
  const navigate = useNavigate();
  const current = TABS.find((t) => t.slug === tab);
  if (!current) return <Navigate to="/configuracion/tienda" replace />;

  return (
    <>
      <PageHeader title="Configuración" subtitle="Ajusta la tienda, administra usuarios, define los puntos del ranking y protege tus datos." />
      <Box
        sx={(t) => ({
          mb: 3,
          borderRadius: "16px",
          px: 1,
          background: alpha(t.palette.surface.main, 0.7),
          border: `1px solid ${alpha("#fff", 0.06)}`,
          backdropFilter: "blur(10px)",
        })}
      >
        <Tabs
          value={current.slug}
          onChange={(_, v) => navigate(`/configuracion/${v}`)}
          variant="scrollable"
          scrollButtons="auto"
          sx={{ "& .MuiTabs-indicator": { height: 3, borderRadius: 3 } }}
        >
          {TABS.map((t) => (
            <Tab key={t.slug} value={t.slug} label={t.label} icon={t.icon} iconPosition="start" />
          ))}
        </Tabs>
      </Box>
      <Box key={current.slug} className="gg-fade-up">
        {current.el}
      </Box>
    </>
  );
}
