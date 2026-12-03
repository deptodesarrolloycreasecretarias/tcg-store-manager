// Fase 7: "Próximos torneos" del portal del jugador y de /tv (API pública del calendario).
import { Box, ButtonBase, Stack, Typography, alpha } from "@mui/material";
import EventRounded from "@mui/icons-material/EventRounded";
import type { PublicTournamentSummary } from "../../api/network";
import { FORMAT_META } from "../../utils/tournaments";
import { DISPLAY, GameDot } from "../tournaments/common";
import { usePublicCalendar } from "./publicData";

function dayLabel(iso: string): { day: string; weekday: string; month: string; time: string; relative: string | null } {
  const d = new Date(iso);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const that = new Date(d);
  that.setHours(0, 0, 0, 0);
  const diff = Math.round((that.getTime() - today.getTime()) / 86400_000);
  return {
    day: String(d.getDate()),
    weekday: d.toLocaleDateString("es-MX", { weekday: "short" }).replace(".", ""),
    month: d.toLocaleDateString("es-MX", { month: "short" }).replace(".", ""),
    time: d.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" }),
    relative: diff === 0 ? "Hoy" : diff === 1 ? "Mañana" : null,
  };
}

/**
 * Lista de los próximos torneos en inscripción. `exclude`: ids que ya se muestran arriba
 * (los de hoy). `onOpen`: si se da, cada ficha es un botón.
 */
export function UpcomingTournaments({ exclude = [], onOpen, size = "phone", limit = 8 }: { exclude?: number[]; onOpen?: (t: PublicTournamentSummary) => void; size?: "phone" | "tv"; limit?: number }) {
  const q = usePublicCalendar();
  const items = (q.data ?? []).filter((t) => t.status === "REGISTRATION" && !exclude.includes(t.id)).slice(0, limit);
  if (items.length === 0) return null;
  const tv = size === "tv";
  return (
    <Box sx={{ mt: tv ? 5 : 3 }} className="gg-fade-up">
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1.5 }}>
        <EventRounded sx={{ color: "secondary.main", fontSize: tv ? 34 : 24 }} />
        <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: tv ? 30 : 20 }}>Próximos torneos</Typography>
      </Stack>
      <Box sx={{ display: "grid", gridTemplateColumns: tv ? { xs: "1fr", md: "repeat(2, minmax(0, 1fr))", xl: "repeat(3, minmax(0, 1fr))" } : "1fr", gap: tv ? 2 : 1.25 }}>
        {items.map((t, i) => {
          const d = dayLabel(t.scheduledAt);
          const content = (
            <Stack direction="row" spacing={1.75} alignItems="center" sx={{ width: "100%" }}>
              <Box
                sx={{
                  width: tv ? 74 : 58,
                  flexShrink: 0,
                  textAlign: "center",
                  borderRadius: "14px",
                  py: 0.75,
                  background: alpha(t.gameColor, 0.16),
                  border: `1px solid ${alpha(t.gameColor, 0.45)}`,
                }}
              >
                <Typography variant="caption" sx={{ display: "block", textTransform: "uppercase", fontWeight: 700, color: t.gameColor, lineHeight: 1.2 }}>
                  {d.relative ?? d.weekday}
                </Typography>
                <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: tv ? 30 : 24, lineHeight: 1.05 }}>{d.day}</Typography>
                <Typography variant="caption" color="text.secondary" sx={{ textTransform: "uppercase", lineHeight: 1.2 }}>
                  {d.month}
                </Typography>
              </Box>
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Stack direction="row" spacing={0.75} alignItems="center">
                  <GameDot color={t.gameColor} size={8} />
                  <Typography variant="caption" sx={{ color: t.gameColor, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase" }} noWrap>
                    {t.gameName}
                  </Typography>
                </Stack>
                <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: tv ? 22 : 18, lineHeight: 1.2 }} noWrap title={t.name}>
                  {t.name}
                </Typography>
                <Typography variant="body2" color="text.secondary" noWrap>
                  {d.time} · {FORMAT_META[t.format].label}
                  {t.playersCount > 0 ? ` · ${t.playersCount} inscritos` : ""}
                </Typography>
              </Box>
            </Stack>
          );
          const sx = {
            display: "flex",
            textAlign: "left",
            p: tv ? 2 : 1.5,
            borderRadius: "18px",
            background: alpha("#141822", 0.82),
            border: `1px solid ${alpha("#fff", 0.08)}`,
            animationDelay: `${i * 50}ms`,
          } as const;
          return onOpen ? (
            <ButtonBase key={t.id} onClick={() => onOpen(t)} className="gg-fade-up" sx={sx}>
              {content}
            </ButtonBase>
          ) : (
            <Box key={t.id} className="gg-fade-up" sx={sx}>
              {content}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
