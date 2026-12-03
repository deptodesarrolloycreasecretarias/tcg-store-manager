// Fase 6: /tv — elegir qué mostrar en una pantalla (sin sesión).
import { Box, Button, ButtonBase, Chip, Skeleton, Stack, Typography, alpha } from "@mui/material";
import LeaderboardRounded from "@mui/icons-material/LeaderboardRounded";
import AutorenewRounded from "@mui/icons-material/AutorenewRounded";
import LogoutRounded from "@mui/icons-material/LogoutRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { Logo } from "../../components/Logo";
import { useBrand } from "../../theme/BrandProvider";
import { FORMAT_META, STATUS_META } from "../../utils/tournaments";
import { DISPLAY, GameDot } from "../tournaments/common";
import { TV_VIEWS } from "../tournaments/TvScreen";
import { usePublicTournaments } from "./publicData";
import { UpcomingTournaments } from "./UpcomingTournaments";

function goFullscreen() {
  void document.documentElement.requestFullscreen?.().catch(() => undefined);
}

export function TvPicker() {
  const navigate = useNavigate();
  const { storeName } = useBrand();
  const { user, logout } = useAuth();
  const q = usePublicTournaments();
  const list = q.data ?? [];

  const open = (path: string) => {
    goFullscreen();
    navigate(path);
  };

  return (
    <Box sx={{ position: "relative", zIndex: 1, minHeight: "100vh", px: { xs: 2, md: 5 }, py: { xs: 3, md: 5 } }}>
      <Stack direction="row" spacing={2.5} alignItems="center" sx={{ mb: 4 }}>
        <Logo height={84} glow />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: "clamp(26px, 3vw, 46px)", lineHeight: 1.05 }}>{storeName}</Typography>
          <Typography color="text.secondary" sx={{ fontSize: "clamp(15px, 1.4vw, 22px)" }}>
            ¿Qué quieres mostrar en esta pantalla?
          </Typography>
        </Box>
        {user && (
          <Button variant="outlined" color="inherit" startIcon={<LogoutRounded />} onClick={() => void logout()} sx={{ borderColor: alpha("#fff", 0.16) }}>
            Salir
          </Button>
        )}
      </Stack>

      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "repeat(2, minmax(0, 1fr))", xl: "repeat(3, minmax(0, 1fr))" }, gap: 2.5 }}>
        <ButtonBase
          onClick={() => open("/pantalla/ranking")}
          className="gg-fade-up"
          sx={(t) => ({
            display: "block",
            textAlign: "left",
            p: 3,
            borderRadius: "20px",
            background: `linear-gradient(140deg, ${alpha(t.palette.secondary.main, 0.28)}, ${alpha("#141822", 0.85)})`,
            border: `1px solid ${alpha(t.palette.secondary.main, 0.45)}`,
            transition: "transform .15s",
            "&:hover": { transform: "translateY(-2px)" },
          })}
        >
          <Stack direction="row" spacing={2} alignItems="center">
            <LeaderboardRounded sx={{ fontSize: 56, color: "secondary.main" }} />
            <Box>
              <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 28 }}>Ranking del mes</Typography>
              <Typography color="text.secondary">Top 10 · rota entre General y cada juego</Typography>
            </Box>
          </Stack>
        </ButtonBase>

        {q.isLoading && [0, 1].map((i) => <Skeleton key={i} variant="rounded" height={170} sx={{ borderRadius: "20px" }} />)}

        {list.map((t, i) => {
          const st = STATUS_META[t.status];
          return (
            <Box
              key={t.id}
              className="gg-fade-up"
              sx={{ animationDelay: `${(i + 1) * 60}ms`, p: 2.5, borderRadius: "20px", background: alpha("#141822", 0.8), border: `1px solid ${alpha("#fff", 0.08)}`, borderLeft: `5px solid ${t.gameColor}` }}
            >
              <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                <GameDot color={t.gameColor} />
                <Typography variant="caption" sx={{ color: t.gameColor, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase" }}>
                  {t.gameName}
                </Typography>
                <Chip size="small" label={st.label} sx={{ color: st.color, background: alpha(st.color, 0.12), height: 22 }} />
              </Stack>
              <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 24, lineHeight: 1.15 }} noWrap title={t.name}>
                {t.status === "FINISHED" && <EmojiEventsRounded sx={{ color: "#F5C542", mr: 0.75, verticalAlign: "-3px" }} />}
                {t.name}
              </Typography>
              <Typography color="text.secondary" sx={{ mb: 1.5 }}>
                {FORMAT_META[t.format].label} · {t.playersCount} jugadores
                {t.currentRound ? ` · Ronda ${t.currentRound}${t.totalRounds ? ` de ${t.totalRounds}` : ""}` : ""}
              </Typography>
              <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap", rowGap: 1 }}>
                {TV_VIEWS.map((v) => (
                  <Button key={v.slug} variant="outlined" color="inherit" onClick={() => open(`/pantalla/torneo/${t.id}/${v.slug}?tv`)} sx={{ borderColor: alpha("#fff", 0.16) }}>
                    {v.label}
                  </Button>
                ))}
                <Button variant="contained" color="secondary" startIcon={<AutorenewRounded />} onClick={() => open(`/pantalla/torneo/${t.id}/cruces?rotar&tv`)}>
                  Rotar vistas
                </Button>
              </Stack>
            </Box>
          );
        })}
      </Box>

      {q.data && list.length === 0 && (
        <Typography color="text.secondary" sx={{ mt: 4, textAlign: "center", fontSize: 18 }}>
          No hay torneos hoy. Puedes mostrar el ranking del mes.
        </Typography>
      )}
      {q.error && (
        <Typography color="error" sx={{ mt: 4, textAlign: "center" }}>
          No hay conexión con el servidor. Reintentando…
        </Typography>
      )}
      <UpcomingTournaments exclude={list.map((t) => t.id)} size="tv" limit={9} />
    </Box>
  );
}
