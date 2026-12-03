import {
  Box,
  Button,
  Chip,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Stack,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import LogoutRounded from "@mui/icons-material/LogoutRounded";
import SearchRounded from "@mui/icons-material/SearchRounded";
import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { GlobalSearch, Kbd } from "../components/GlobalSearch";
import { LiveIndicator } from "../components/LiveIndicator";
import { Logo } from "../components/Logo";
import { UserAvatar } from "../components/UserAvatar";
import { useBrand } from "../theme/BrandProvider";
import { ROLE_LABEL } from "../utils/format";
import { NAV_ITEMS } from "./nav";

const SIDEBAR_W = 264;

export function MainLayout() {
  const { user, isAdmin, logout } = useAuth();
  const { storeName } = useBrand();
  const location = useLocation();
  const [searchOpen, setSearchOpen] = useState(false);

  // Ctrl+K (o Cmd+K): búsqueda global de clientes.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const items = NAV_ITEMS.filter((i) => !i.adminOnly || isAdmin);
  const current =
    items.find((i) => i.to !== "/" && location.pathname.startsWith(i.to)) ??
    items.find((i) => i.to === location.pathname);

  return (
    <Box sx={{ position: "relative", zIndex: 1, display: "flex", height: "100vh" }}>
      {/* Barra lateral */}
      <Box
        component="nav"
        sx={(t) => ({
          width: SIDEBAR_W,
          flexShrink: 0,
          display: "flex",
          flexDirection: "column",
          borderRight: `1px solid ${alpha("#fff", 0.06)}`,
          background: `linear-gradient(180deg, ${alpha(t.palette.surface.main, 0.85)} 0%, ${alpha(t.palette.background.default, 0.9)} 100%)`,
          backdropFilter: "blur(12px)",
        })}
      >
        <Stack alignItems="center" spacing={1.25} sx={{ pt: 3, pb: 2.5, px: 2 }}>
          <Logo height={104} glow />
          <Typography variant="h6" sx={{ textAlign: "center", lineHeight: 1.1, letterSpacing: "0.04em" }}>
            {storeName}
          </Typography>
        </Stack>

        <List sx={{ px: 1.5, flex: 1, overflowY: "auto" }}>
          {items.map((item) => {
            const active = current?.to === item.to;
            const button = (
              <ListItemButton
                key={item.to}
                component={item.soon ? "div" : NavLink}
                {...(item.soon ? {} : { to: item.to, end: item.to === "/" })}
                disabled={item.soon}
                selected={active}
                sx={(t) => ({
                  borderRadius: "12px",
                  mb: 0.5,
                  minHeight: 50,
                  position: "relative",
                  transition: "background .2s ease, transform .15s ease",
                  "& .MuiListItemIcon-root": { minWidth: 40, color: "text.secondary", transition: "color .2s" },
                  "&:hover": { background: alpha("#fff", 0.05), transform: "translateX(2px)" },
                  "&.Mui-selected": {
                    background: `linear-gradient(90deg, ${alpha(t.palette.primary.main, 0.22)}, ${alpha(t.palette.primary.main, 0.04)})`,
                    "& .MuiListItemIcon-root": { color: t.palette.primary.main },
                    "&::before": {
                      content: '""',
                      position: "absolute",
                      left: -12,
                      top: 10,
                      bottom: 10,
                      width: 4,
                      borderRadius: "16px",
                      background: t.palette.primary.main,
                      boxShadow: `0 0 12px ${t.palette.primary.main}`,
                    },
                  },
                  "&.Mui-selected:hover": { background: alpha(t.palette.primary.main, 0.26) },
                  "&.Mui-disabled": { opacity: 0.55 },
                })}
              >
                <ListItemIcon>{item.icon}</ListItemIcon>
                <ListItemText primary={item.label} slotProps={{ primary: { fontWeight: active ? 700 : 500 } }} />
                {item.soon && (
                  <Chip
                    label="Próximamente"
                    size="small"
                    sx={(t) => ({
                      height: 20,
                      fontSize: 10,
                      color: t.palette.secondary.main,
                      background: alpha(t.palette.secondary.main, 0.12),
                    })}
                  />
                )}
              </ListItemButton>
            );
            return item.soon ? (
              <Tooltip key={item.to} title={item.description} placement="right">
                <span>{button}</span>
              </Tooltip>
            ) : (
              button
            );
          })}
        </List>

        <Typography variant="caption" color="text.secondary" sx={{ px: 3, pb: 2, opacity: 0.6 }}>
          v{__APP_VERSION__}
        </Typography>
      </Box>

      {/* Contenido */}
      <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        <Box
          component="header"
          sx={{
            height: 68,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            px: 4,
            gap: 2,
            borderBottom: `1px solid ${alpha("#fff", 0.06)}`,
            background: alpha("#0B0D12", 0.45),
            backdropFilter: "blur(12px)",
          }}
        >
          <Typography variant="h6" sx={{ color: "text.secondary", fontWeight: 500, minWidth: 120 }}>
            {current?.label ?? ""}
          </Typography>
          <Box sx={{ flex: 1, display: "flex", justifyContent: "center" }}>
            <Button
              onClick={() => setSearchOpen(true)}
              startIcon={<SearchRounded />}
              endIcon={<Kbd>Ctrl K</Kbd>}
              sx={{
                width: "100%",
                maxWidth: 360,
                justifyContent: "flex-start",
                color: "text.secondary",
                fontWeight: 500,
                border: `1px solid ${alpha("#fff", 0.1)}`,
                background: alpha("#000", 0.2),
                "& .MuiButton-endIcon": { ml: "auto" },
                "& .MuiButton-endIcon > kbd": { fontSize: "11px !important" },
                "&:hover": { background: alpha("#fff", 0.06) },
              }}
            >
              Buscar cliente…
            </Button>
          </Box>
          <LiveIndicator />
          {user && (
            <Stack direction="row" spacing={1.5} alignItems="center">
              <Box sx={{ textAlign: "right" }}>
                <Typography fontWeight={600} sx={{ lineHeight: 1.15 }}>
                  {user.name}
                </Typography>
                <Typography variant="caption" color={user.role === "ADMIN" ? "primary" : "secondary"} fontWeight={600}>
                  {ROLE_LABEL[user.role]}
                </Typography>
              </Box>
              <UserAvatar name={user.name} size={40} />
            </Stack>
          )}
          <Button variant="outlined" color="inherit" startIcon={<LogoutRounded />} onClick={() => void logout()} sx={{ borderColor: alpha("#fff", 0.16), ml: 1 }}>
            Salir
          </Button>
        </Box>

        <Box component="main" sx={{ flex: 1, overflowY: "auto", px: { xs: 3, xl: 5 }, py: { xs: 3, xl: 4 } }}>
          <Box key={location.pathname.split("/")[1]} className="gg-fade-up" sx={{ maxWidth: 1280, mx: "auto" }}>
            <Outlet />
          </Box>
        </Box>
      </Box>
      <GlobalSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
    </Box>
  );
}
