import { useRef, useState } from "react";
import { Alert, Box, Button, Card, Stack, Table, TableBody, TableCell, TableHead, TableRow, Tooltip, Typography, alpha } from "@mui/material";
import ImageRounded from "@mui/icons-material/ImageRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import LeaderboardRounded from "@mui/icons-material/LeaderboardRounded";
import { useNavigate } from "react-router-dom";
import { errorMessage } from "../../api/client";
import type { Registration, TournamentDetail } from "../../api/tournaments";
import { CustomerAvatar } from "../../components/CustomerAvatar";
import { Logo } from "../../components/Logo";
import { useToast } from "../../components/Toast";
import { useBrand } from "../../theme/BrandProvider";
import { formatCredits, sumCredits } from "../../utils/credits";
import { saveBlob } from "../../utils/download";
import { formatDate } from "../../utils/format";
import { FORMAT_META, recordOf } from "../../utils/tournaments";
import { DISPLAY, MEDAL, PositionBadge } from "./common";
import { currentMonth, formatPoints } from "../../utils/ranking";

function recordAll(d: TournamentDetail, id: number) {
  let w = 0;
  let l = 0;
  let dr = 0;
  for (const p of d.phases) {
    if (p.rounds) {
      const r = recordOf(p.rounds, id);
      w += r.w;
      l += r.l;
      dr += r.d;
    }
    for (const m of p.bracket?.matches ?? []) {
      if ((m.p1 !== id && m.p2 !== id) || (m.result !== "P1_WIN" && m.result !== "P2_WIN")) continue;
      if ((m.result === "P1_WIN") === (m.p1 === id)) w++;
      else l++;
    }
  }
  return `${w}-${l}-${dr}`;
}

export function ResultsTab({ d }: { d: TournamentDetail }) {
  const t = d.tournament;
  const toast = useToast();
  const navigate = useNavigate();
  const { storeName, storeCity } = useBrand();
  const ref = useRef<HTMLDivElement>(null);
  const [exporting, setExporting] = useState(false);
  const sorted = [...d.registrations].sort((a, b) => (a.finalPosition ?? 999) - (b.finalPosition ?? 999) || a.displayName.localeCompare(b.displayName, "es"));
  const at = (p: number) => sorted.filter((r) => r.finalPosition === p);
  const totalPrizes = sumCredits(d.registrations.map((r) => r.prize ?? 0));
  const counts = t.config.countsForRanking !== false;
  const showPoints = counts && d.registrations.some((r) => r.rankingPoints !== null && r.rankingPoints !== undefined);
  const mult = t.config.pointsMultiplier ?? 1;

  const exportPng = async () => {
    if (!ref.current) return;
    setExporting(true);
    try {
      const { toBlob } = await import("html-to-image");
      const blob = await toBlob(ref.current, { pixelRatio: 2, backgroundColor: "#0B0D12" });
      if (!blob) throw new Error("No se pudo generar la imagen");
      const safe = t.name.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\w]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
      await saveBlob(blob, `resultados-${safe}.png`);
      toast({ message: "Imagen descargada" });
    } catch (e) {
      toast({ severity: "error", message: errorMessage(e, "No se pudo exportar la imagen") });
    } finally {
      setExporting(false);
    }
  };

  return (
    <Stack spacing={1.5}>
      <Stack direction="row" spacing={1.5} alignItems="center">
        {t.endedEarly && (
          <Alert severity="info" sx={{ flex: 1, py: 0 }}>
            Este torneo se finalizó antes de tiempo: algunas partidas quedaron sin jugar.
          </Alert>
        )}
        {counts ? (
          <Stack direction="row" spacing={0.75} alignItems="center" sx={{ flex: 1, minWidth: 0, color: "text.secondary" }}>
            <LeaderboardRounded fontSize="small" sx={{ color: "secondary.main" }} />
            <Typography variant="body2" noWrap>
              {showPoints ? "Puntos de ranking asignados" : "Sin puntos de ranking calculados"}
              {mult !== 1 && <b> · multiplicador ×{mult}</b>}
            </Typography>
            {showPoints && (
              <Button size="small" color="secondary" sx={{ flexShrink: 0 }} onClick={() => navigate(`/ranking?mes=${currentMonth(new Date(t.startedAt ?? t.scheduledAt))}&juego=${t.gameId}`)}>
                Ver ranking
              </Button>
            )}
          </Stack>
        ) : (
          <Alert severity="info" icon={<LeaderboardRounded />} sx={{ flex: 1, py: 0 }}>
            Este torneo no cuenta para el ranking.
          </Alert>
        )}
        <Button variant="contained" color="secondary" startIcon={<ImageRounded />} onClick={exportPng} loading={exporting}>
          Exportar imagen
        </Button>
      </Stack>
      <Card sx={{ overflow: "hidden" }}>
        <Box ref={ref} sx={{ p: 3, background: `radial-gradient(800px 300px at 50% 0%, ${alpha(t.gameColor, 0.28)}, transparent 70%), linear-gradient(180deg, #141822, #0B0D12)` }}>
          <Stack direction="row" spacing={2} alignItems="center" sx={{ mb: 2 }}>
            <Logo height={56} />
            <Box sx={{ flex: 1 }}>
              <Typography variant="overline" sx={{ color: t.gameColor, lineHeight: 1.3 }}>
                {t.gameName} · {FORMAT_META[t.format].label} · {formatDate(t.scheduledAt)}
              </Typography>
              <Typography variant="h4" sx={{ lineHeight: 1.1 }}>
                {t.name}
              </Typography>
            </Box>
            <Box sx={{ textAlign: "right" }}>
              <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 28, lineHeight: 1 }}>{d.registrations.length}</Typography>
              <Typography variant="caption" color="text.secondary">
                jugadores
              </Typography>
            </Box>
          </Stack>

          {/* Podio */}
          <Stack direction="row" spacing={2} alignItems="flex-end" justifyContent="center" sx={{ mb: 3, mt: 1 }}>
            <Step regs={at(2)} place={2} height={120} />
            <Step regs={at(1)} place={1} height={160} />
            <Step regs={at(3)} place={3} height={96} />
          </Stack>

          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell sx={{ width: 76 }}>Lugar</TableCell>
                <TableCell>Jugador</TableCell>
                {t.config.decklist !== "NONE" && <TableCell>Mazo</TableCell>}
                <TableCell align="right">V-D-E</TableCell>
                <TableCell align="right">Premio</TableCell>
                {showPoints && (
                  <TableCell align="right">
                    <Tooltip title="Puntos para el ranking mensual: participación + victorias + lugar final (según la tabla de puntos). No son los puntos de las partidas.">
                      <span>Pts. ranking</span>
                    </Tooltip>
                  </TableCell>
                )}
              </TableRow>
            </TableHead>
            <TableBody>
              {sorted.map((r) => (
                <TableRow key={r.id} sx={{ opacity: r.droppedAfterRound !== null ? 0.6 : 1 }}>
                  <TableCell sx={{ py: 0.6 }}>
                    <PositionBadge position={r.finalPosition} size={28} />
                  </TableCell>
                  <TableCell sx={{ py: 0.6, fontWeight: 600 }}>
                    {r.displayName}
                    {r.droppedAfterRound !== null && (
                      <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>
                        (retirado)
                      </Typography>
                    )}
                  </TableCell>
                  {t.config.decklist !== "NONE" && <TableCell sx={{ py: 0.6, color: "text.secondary" }}>{r.deck ?? "—"}</TableCell>}
                  <TableCell align="right" sx={{ py: 0.6, fontFamily: DISPLAY }}>
                    {recordAll(d, r.id)}
                  </TableCell>
                  <TableCell align="right" sx={{ py: 0.6, fontFamily: DISPLAY, fontWeight: 700, color: r.prize ? "#F5C542" : "text.disabled" }}>
                    {r.prize ? formatCredits(r.prize) : "—"}
                  </TableCell>
                  {showPoints && (
                    <TableCell align="right" sx={{ py: 0.6, fontFamily: DISPLAY, fontWeight: 700, color: r.rankingPoints ? "secondary.main" : "text.disabled" }}>
                      {r.rankingPoints ? `+${formatPoints(r.rankingPoints)}` : "—"}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Stack direction="row" justifyContent="space-between" sx={{ mt: 1.5, color: "text.secondary" }}>
            <Typography variant="caption">
              {storeCity ? `${storeName} · ${storeCity}` : storeName}
            </Typography>
            <Typography variant="caption">Premios pagados: {formatCredits(totalPrizes)}</Typography>
          </Stack>
        </Box>
      </Card>
    </Stack>
  );
}

function Step({ regs, place, height }: { regs: Registration[]; place: number; height: number }) {
  const color = MEDAL[place];
  if (regs.length === 0) return <Box sx={{ width: 200 }} />;
  return (
    <Stack alignItems="center" sx={{ width: regs.length > 1 ? 260 : 200 }} className="gg-fade-up">
      <Stack direction="row" spacing={1} sx={{ mb: 1 }}>
        {regs.map((r) => (
          <Stack key={r.id} alignItems="center" spacing={0.5} sx={{ maxWidth: 130 }}>
            <Box sx={{ position: "relative" }}>
              <CustomerAvatar customer={{ id: r.customerId, name: r.name, nickname: r.nickname, hasPhoto: r.hasPhoto, photoVersion: r.photoVersion }} size={place === 1 ? 84 : 64} sx={{ border: `3px solid ${color}`, boxShadow: `0 0 28px -4px ${color}` }} />
              {place === 1 && <EmojiEventsRounded sx={{ position: "absolute", top: -22, left: "50%", transform: "translateX(-50%)", color, fontSize: 30, filter: `drop-shadow(0 0 8px ${color})` }} />}
            </Box>
            <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: place === 1 ? 20 : 16, textAlign: "center", lineHeight: 1.1 }} noWrap>
              {r.displayName}
            </Typography>
            {r.prize ? (
              <Typography variant="caption" sx={{ color: "#F5C542", fontWeight: 700 }}>
                +{formatCredits(r.prize)}
              </Typography>
            ) : null}
          </Stack>
        ))}
      </Stack>
      <Box
        sx={{
          width: "100%",
          height,
          borderRadius: "14px 14px 4px 4px",
          display: "grid",
          placeItems: "center",
          background: `linear-gradient(180deg, ${alpha(color, 0.55)}, ${alpha(color, 0.08)})`,
          border: `1px solid ${alpha(color, 0.6)}`,
          boxShadow: `0 -10px 40px -20px ${color}`,
        }}
      >
        <Typography sx={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: place === 1 ? 64 : 48, color: "#fff", textShadow: `0 4px 20px ${color}` }}>{place}</Typography>
      </Box>
    </Stack>
  );
}
