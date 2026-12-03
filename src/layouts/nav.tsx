import type { ReactNode } from "react";
import HomeRounded from "@mui/icons-material/HomeRounded";
import GroupsRounded from "@mui/icons-material/GroupsRounded";
import TollRounded from "@mui/icons-material/TollRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import LeaderboardRounded from "@mui/icons-material/LeaderboardRounded";
import SettingsRounded from "@mui/icons-material/SettingsRounded";
import InsightsRounded from "@mui/icons-material/InsightsRounded";
import PointOfSaleRounded from "@mui/icons-material/PointOfSaleRounded";
import Inventory2Rounded from "@mui/icons-material/Inventory2Rounded";

export type NavItem = {
  label: string;
  to: string;
  icon: ReactNode;
  description: string;
  soon?: boolean;
  adminOnly?: boolean;
};

export const NAV_ITEMS: NavItem[] = [
  { label: "Inicio", to: "/", icon: <HomeRounded />, description: "Resumen de la tienda" },
  { label: "Clientes", to: "/clientes", icon: <GroupsRounded />, description: "Fichas, IDs oficiales e historial de cada jugador" },
  { label: "Vender", to: "/vender", icon: <PointOfSaleRounded />, description: "Punto de venta, ventas del día y caja" },
  { label: "Créditos", to: "/creditos", icon: <TollRounded />, description: "Recargas, diario y reportes de créditos" },
  { label: "Inventario", to: "/inventario", icon: <Inventory2Rounded />, description: "Productos, códigos de barras, entradas y kárdex" },
  { label: "Torneos", to: "/torneos", icon: <EmojiEventsRounded />, description: "Suizo, top cut, eliminación y todos contra todos" },
  { label: "Ranking", to: "/ranking", icon: <LeaderboardRounded />, description: "Puntos del mes y top general o por juego" },
  { label: "Estadísticas", to: "/estadisticas", icon: <InsightsRounded />, description: "Metajuego, asistencia a los torneos y reporte de ventas" },
  { label: "Configuración", to: "/configuracion", icon: <SettingsRounded />, description: "Tienda, usuarios, puntos y respaldos", adminOnly: true },
];
