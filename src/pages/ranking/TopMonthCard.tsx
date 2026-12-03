import { Box, Button, Card, CardContent, Skeleton, Stack, Typography, alpha } from "@mui/material";
import LeaderboardRounded from "@mui/icons-material/LeaderboardRounded";
import ArrowForwardRounded from "@mui/icons-material/ArrowForwardRounded";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api, qk } from "../../api/endpoints";
import { CustomerAvatar } from "../../components/CustomerAvatar";
import { capitalize, formatMonth, formatPoints } from "../../utils/ranking";
import { DISPLAY, MEDAL } from "../tournaments/common";
import { RankBadge, sharedRank } from "./RankingWidgets";
import { useLiveInterval } from "../../hooks/useLiveEvents";

/** Inicio: top 5 general del mes (dashboard.ranking). */
export function TopMonthCard() {
  const navigate = useNavigate();
  const dashInterval = useLiveInterval(60_000);
  const { data, isLoading } = useQuery({ queryKey: qk.dashboard, queryFn: api.dashboard, refetchInterval: dashInterval });
  const r = data?.ranking;
  const top = r?.top ?? [];
  const max = Math.max(...top.map((x) => x.points), 1);
  return (
    <Card sx={{ position: "relative", overflow: "hidden", height: "100%" }}>
      <Box aria-hidden sx={{ position: "absolute", inset: 0, background: `radial-gradient(320px 160px at 100% 0%, ${alpha("#F5C542", 0.16)}, transparent 70%)` }} />
      <CardContent sx={{ p: 2.5, pb: "16px !important", position: "relative" }}>
        <Stack direction="row" spacing={1.25} alignItems="center" sx={{ mb: 1.5 }}>
          <LeaderboardRounded sx={{ color: "#F5C542" }} />
          <Box sx={{ flex: 1 }}>
            <Typography variant="h6" sx={{ lineHeight: 1.15 }}>
              Top del mes
            </Typography>
            {r && (
              <Typography variant="caption" color="text.secondary">
                {capitalize(formatMonth(r.month))} · ranking general
              </Typography>
            )}
          </Box>
          <Button size="small" color="secondary" endIcon={<ArrowForwardRounded />} onClick={() => navigate("/ranking")}>
            Ver ranking
          </Button>
        </Stack>
        {isLoading && [0, 1, 2, 3, 4].map((i) => <Skeleton key={i} height={46} />)}
        {data && top.length === 0 && (
          <Typography color="text.secondary" sx={{ py: 3, textAlign: "center" }}>
            Aún no hay puntos este mes. Se ganan al finalizar cada torneo.
          </Typography>
        )}
        <Stack spacing={0.5}>
          {top.map((x, i) => (
            <Stack
              key={x.customerId}
              direction="row"
              spacing={1.25}
              alignItems="center"
              className="gg-fade-up"
              onClick={() => navigate(`/clientes/${x.customerId}`)}
              sx={{
                animationDelay: `${i * 60}ms`,
                py: 0.6,
                px: 1,
                mx: -1,
                borderRadius: "10px",
                cursor: "pointer",
                background: x.rank <= 3 ? `linear-gradient(90deg, ${alpha(MEDAL[x.rank], 0.1)}, transparent 60%)` : undefined,
                "&:hover": { background: alpha("#fff", 0.05) },
              }}
            >
              <Box sx={{ width: 42, flexShrink: 0, display: "flex", justifyContent: "center" }}>
                <RankBadge rank={x.rank} shared={sharedRank(top, x.rank)} size={28} />
              </Box>
              <CustomerAvatar customer={{ id: x.customerId, name: x.name, nickname: x.nickname, hasPhoto: x.hasPhoto, photoVersion: x.photoVersion }} size={34} />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography fontWeight={700} noWrap sx={{ lineHeight: 1.2 }}>
                  {x.displayName}
                </Typography>
                <Box sx={{ mt: 0.4, height: 4, borderRadius: 4, background: alpha("#fff", 0.06), overflow: "hidden" }}>
                  <Box sx={{ height: "100%", width: `${(x.points / max) * 100}%`, borderRadius: 4, background: `linear-gradient(90deg, ${alpha("#2FA3E6", 0.5)}, #2FA3E6)` }} />
                </Box>
              </Box>
              <Typography sx={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 18, minWidth: 56, textAlign: "right" }}>
                {formatPoints(x.points)}
                <Box component="span" sx={{ fontSize: 11, color: "text.secondary", ml: 0.5 }}>
                  pts
                </Box>
              </Typography>
            </Stack>
          ))}
        </Stack>
      </CardContent>
    </Card>
  );
}
