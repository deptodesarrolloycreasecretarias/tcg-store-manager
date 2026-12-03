// Historial de torneos en la ficha del cliente y tarjeta de torneos en Inicio.
import { Box, Button, Card, CardContent, Chip, Skeleton, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography, alpha } from "@mui/material";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import ArrowForwardRounded from "@mui/icons-material/ArrowForwardRounded";
import AddRounded from "@mui/icons-material/AddRounded";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api, qk } from "../../api/endpoints";
import { tournamentsApi, tqk, type TournamentSummary } from "../../api/tournaments";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { formatCredits, formatMoney } from "../../utils/credits";
import { formatDate } from "../../utils/format";
import { formatSchedule } from "../../utils/tournaments";
import { DISPLAY, EmptyState, FormatChip, GameDot, PositionBadge, StatusChip } from "./common";
import { useLiveInterval } from "../../hooks/useLiveEvents";

export function CustomerTournamentsTab({ customerId }: { customerId: number }) {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: tqk.customerHistory(customerId), queryFn: () => tournamentsApi.customerTournaments(customerId) });
  if (q.isLoading) return <Skeleton variant="rounded" height={240} />;
  if (q.error) return <ApiErrorAlert error={q.error} />;
  const list = q.data!;
  if (list.length === 0)
    return (
      <Card>
        <EmptyState title="Sin torneos todavía" message="Cuando se inscriba a un torneo aparecerá aquí con su posición, récord y premios." />
      </Card>
    );
  const finished = list.filter((x) => x.status === "FINISHED");
  const wins = finished.filter((x) => x.finalPosition === 1).length;
  const top3 = finished.filter((x) => x.finalPosition !== null && x.finalPosition <= 3).length;
  const prizes = list.reduce((a, x) => a + (x.prize ?? 0), 0);
  const rec = list.reduce((a, x) => ({ w: a.w + x.wins, l: a.l + x.losses, d: a.d + x.draws }), { w: 0, l: 0, d: 0 });
  const tiles = [
    { label: "Torneos", value: String(list.length), color: "#2FA3E6" },
    { label: "Campeonatos", value: String(wins), color: "#F5C542" },
    { label: "Podios", value: String(top3), color: "#D98A4E" },
    { label: "Récord total", value: `${rec.w}-${rec.l}-${rec.d}`, color: "#3DD68C" },
    { label: "Premios", value: formatCredits(prizes), color: "#F5B94A" },
  ];
  return (
    <Stack spacing={2}>
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0,1fr))", gap: 1.5 }}>
        {tiles.map((t) => (
          <Box key={t.label} sx={{ p: 1.5, borderRadius: "12px", border: `1px solid ${alpha(t.color, 0.25)}`, background: `linear-gradient(140deg, ${alpha(t.color, 0.12)}, transparent)` }}>
            <Typography variant="caption" color="text.secondary">
              {t.label}
            </Typography>
            <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 22, lineHeight: 1.2 }}>{t.value}</Typography>
          </Box>
        ))}
      </Box>
      <Card>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell sx={{ width: 84 }}>Lugar</TableCell>
              <TableCell>Torneo</TableCell>
              <TableCell>Fecha</TableCell>
              <TableCell align="right">Jugadores</TableCell>
              <TableCell align="right">V-D-E</TableCell>
              <TableCell align="right">Premio</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.map((x) => (
              <TableRow key={x.tournamentId} hover sx={{ cursor: "pointer", opacity: x.status === "CANCELLED" ? 0.5 : 1 }} onClick={() => navigate(`/torneos/${x.tournamentId}`)}>
                <TableCell>{x.status === "FINISHED" ? <PositionBadge position={x.finalPosition} size={30} /> : <StatusChip status={x.status} />}</TableCell>
                <TableCell>
                  <Stack direction="row" spacing={1} alignItems="center">
                    <GameDot color={x.gameColor} size={8} />
                    <Typography fontWeight={600}>{x.name}</Typography>
                    {x.dropped && <Chip size="small" label="Retirado" sx={{ height: 20 }} />}
                  </Stack>
                  <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 0.25 }}>
                    <Typography variant="caption" color="text.secondary">
                      {x.gameName}
                    </Typography>
                    <FormatChip format={x.format} />
                  </Stack>
                </TableCell>
                <TableCell>{formatDate(x.scheduledAt)}</TableCell>
                <TableCell align="right">{x.players}</TableCell>
                <TableCell align="right" sx={{ fontFamily: DISPLAY, fontWeight: 600 }}>
                  {x.wins}-{x.losses}-{x.draws}
                </TableCell>
                <TableCell align="right" sx={{ fontFamily: DISPLAY, fontWeight: 700, color: x.prize ? "#F5C542" : "text.disabled" }}>
                  {x.prize ? `+${formatCredits(x.prize)}` : "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </Stack>
  );
}

export function TournamentsHomeCard() {
  const navigate = useNavigate();
  const dashInterval = useLiveInterval(60_000);
  const { data, isLoading } = useQuery({ queryKey: qk.dashboard, queryFn: api.dashboard, refetchInterval: dashInterval });
  const tt = data?.tournaments;
  const row = (t: TournamentSummary, running: boolean) => (
    <Stack
      key={t.id}
      direction="row"
      spacing={1.5}
      alignItems="center"
      onClick={() => navigate(`/torneos/${t.id}`)}
      sx={{ py: 1, px: 1.25, mx: -1.25, borderRadius: "10px", cursor: "pointer", "&:hover": { background: alpha("#fff", 0.04) } }}
    >
      <GameDot color={t.gameColor} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography fontWeight={600} noWrap>
          {t.name}
        </Typography>
        <Typography variant="caption" color="text.secondary" noWrap component="div">
          {running
            ? t.currentPhase === "SINGLE_ELIM" || t.currentPhase === "DOUBLE_ELIM"
              ? t.format === "SWISS_TOP"
                ? "Top cut en juego"
                : "Bracket en juego"
              : `Ronda ${t.currentRound ?? "—"}${t.totalRounds ? ` de ${t.totalRounds}` : ""}`
            : formatSchedule(t.scheduledAt)}
          {" · "}
          {t.playersCount}
          {t.maxPlayers ? `/${t.maxPlayers}` : ""} jugadores
        </Typography>
      </Box>
      {running ? (
        <Button size="small" variant="contained" color="secondary" endIcon={<ArrowForwardRounded />} onClick={(e) => (e.stopPropagation(), navigate(`/torneos/${t.id}`))}>
          Mesa de control
        </Button>
      ) : (
        <Chip size="small" label={t.entryFee > 0 ? formatMoney(t.entryFee) : "Gratis"} variant="outlined" />
      )}
    </Stack>
  );
  return (
    <Card>
      <CardContent sx={{ p: 2.5, pb: "14px !important" }}>
        <Stack direction="row" spacing={1.25} alignItems="center" sx={{ mb: 1 }}>
          <EmojiEventsRounded sx={{ color: "#F5C542" }} />
          <Typography variant="h6" sx={{ flex: 1 }}>
            Torneos
          </Typography>
          <Button size="small" startIcon={<AddRounded />} onClick={() => navigate("/torneos/nuevo")}>
            Nuevo
          </Button>
          <Button size="small" color="secondary" endIcon={<ArrowForwardRounded />} onClick={() => navigate("/torneos")}>
            Ver todos
          </Button>
        </Stack>
        {isLoading && [0, 1, 2].map((i) => <Skeleton key={i} height={48} />)}
        {tt && (
          <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 3 }}>
            <Box>
              <Typography variant="overline" sx={{ color: "#3DD68C" }}>
                En curso ({tt.running.length})
              </Typography>
              {tt.running.length === 0 && <Typography color="text.secondary" variant="body2" sx={{ py: 1 }}>Ningún torneo en juego.</Typography>}
              {tt.running.slice(0, 4).map((t) => row(t, true))}
            </Box>
            <Box>
              <Typography variant="overline" color="secondary">
                Próximos
              </Typography>
              {tt.upcoming.length === 0 && <Typography color="text.secondary" variant="body2" sx={{ py: 1 }}>No hay torneos programados.</Typography>}
              {tt.upcoming.map((t) => row(t, false))}
            </Box>
          </Box>
        )}
      </CardContent>
    </Card>
  );
}
