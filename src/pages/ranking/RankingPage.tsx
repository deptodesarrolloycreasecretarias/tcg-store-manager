import { useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  MenuItem,
  Skeleton,
  Stack,
  Tab,
  Tabs,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  alpha,
} from "@mui/material";
import TvRounded from "@mui/icons-material/TvRounded";
import ImageRounded from "@mui/icons-material/ImageRounded";
import TuneRounded from "@mui/icons-material/TuneRounded";
import RestartAltRounded from "@mui/icons-material/RestartAltRounded";
import LeaderboardRounded from "@mui/icons-material/LeaderboardRounded";
import PublicRounded from "@mui/icons-material/PublicRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import GroupsRounded from "@mui/icons-material/GroupsRounded";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { errorMessage, session } from "../../api/client";
import { rankingApi, rqk, type Ranking, type RankingParams } from "../../api/ranking";
import type { Game } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { ApiErrorAlert } from "../../components/ErrorAlert";
import { Logo } from "../../components/Logo";
import { PageHeader } from "../../components/PageHeader";
import { useToast } from "../../components/Toast";
import { useBrand } from "../../theme/BrandProvider";
import { saveBlob } from "../../utils/download";
import { addMonths, capitalize, currentMonth, formatMonth, formatMonthRange, formatPoints, isValidMonth, monthSpan, quarterRange, yearRange } from "../../utils/ranking";
import { DISPLAY, EmptyState, GameDot, GlassBar } from "../tournaments/common";
import { AdjustPointsDialog, RecalculateDialog } from "./AdminDialogs";
import { GENERAL_ACCENT, MonthPicker, Podium, RankingTable, useActiveGames } from "./RankingWidgets";

/** Abre la pantalla de TV del ranking (ventana nativa en Tauri, pestaña nueva en el navegador). */
export function openRankingWindow(month: string, gameId: number | null) {
  if ("__TAURI_INTERNALS__" in window) {
    void import("@tauri-apps/api/core").then(({ invoke }) => invoke("open_ranking_window", { month, gameId, token: session.getToken() ?? "" }));
    return;
  }
  const q = new URLSearchParams({ mes: month });
  if (gameId) q.set("juego", String(gameId));
  // Navegador (red local): pestaña nueva con la pantalla pública.
  window.open(`${window.location.origin}${window.location.pathname}#/pantalla/ranking?${q}`, "_blank", "noopener");
}

export function RankingPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const { isAdmin } = useAuth();
  const [sp, setSp] = useSearchParams();
  const games = useActiveGames();
  const cur = currentMonth();

  const from = isValidMonth(sp.get("mes")) && sp.get("mes")! <= cur ? sp.get("mes")! : cur;
  const rangeTo = isValidMonth(sp.get("hasta")) ? sp.get("hasta")! : null;
  const mode: "month" | "range" = rangeTo ? "range" : "month";
  const to = rangeTo ?? from;
  const gameId = sp.get("juego") ? Number(sp.get("juego")) : null;
  const game = games.active.find((g) => g.id === gameId) ?? null;
  const accent = game?.color ?? GENERAL_ACCENT;
  const rangeError = mode === "range" ? (to < from ? "El mes final debe ser posterior al inicial" : monthSpan(from, to) > 12 ? "El rango máximo es de 12 meses" : null) : null;

  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    setSp(next, { replace: true });
  };

  const months = useQuery({ queryKey: rqk.months, queryFn: rankingApi.months });
  const params: RankingParams = { month: from, to: mode === "range" ? to : undefined, gameId: gameId ?? undefined, limit: 100 };
  const q = useQuery({ queryKey: rqk.ranking(params), queryFn: () => rankingApi.ranking(params), enabled: !rangeError, placeholderData: keepPreviousData });
  const data = q.data;

  const [dialog, setDialog] = useState<null | "adjust" | "recalc">(null);
  const exportRef = useRef<HTMLDivElement>(null);
  const [exporting, setExporting] = useState(false);
  const periodLabel = capitalize(formatMonthRange(from, to));

  const exportPng = async () => {
    if (!exportRef.current) return;
    setExporting(true);
    try {
      const { toBlob } = await import("html-to-image");
      const blob = await toBlob(exportRef.current, { pixelRatio: 2, backgroundColor: "#0B0D12" });
      if (!blob) throw new Error("No se pudo generar la imagen");
      const slug = (game?.slug ?? "general").replace(/[^\w-]+/g, "");
      await saveBlob(blob, `ranking-${slug}-${from}${mode === "range" ? `_${to}` : ""}.png`);
      toast({ message: "Imagen descargada" });
    } catch (e) {
      toast({ severity: "error", message: errorMessage(e, "No se pudo exportar la imagen") });
    } finally {
      setExporting(false);
    }
  };

  const tabValue = game ? String(game.id) : "general";
  const hasRows = !!data && data.rows.length > 0;

  return (
    <>
      <PageHeader
        title="Ranking"
        subtitle={
          data && !rangeError ? (
            <>
              {periodLabel} · {data.tournamentsCount} {data.tournamentsCount === 1 ? "torneo" : "torneos"} con puntos · {data.totalPlayers} {data.totalPlayers === 1 ? "jugador" : "jugadores"}
            </>
          ) : (
            "Puntos del mes, general o por juego."
          )
        }
        actions={
          <Stack direction="row" spacing={1} sx={{ flexShrink: 0, "& button": { whiteSpace: "nowrap" } }}>
            <Button variant="outlined" color="secondary" startIcon={<TvRounded />} onClick={() => openRankingWindow(from, gameId)}>
              Pantalla TV
            </Button>
            <Button variant="contained" color="secondary" startIcon={<ImageRounded />} onClick={exportPng} loading={exporting} disabled={!hasRows}>
              Exportar imagen
            </Button>
          </Stack>
        }
      />

      {/* Periodo */}
      <GlassBar sx={{ p: 1, px: 1.5, mb: 1.25 }}>
        <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" useFlexGap>
          <ToggleButtonGroup
            exclusive
            size="small"
            value={mode}
            onChange={(_, v) => {
              if (v === "range") update({ hasta: from });
              else if (v === "month") update({ hasta: null });
            }}
          >
            <ToggleButton value="month" sx={{ px: 2 }}>
              Mes
            </ToggleButton>
            <ToggleButton value="range" sx={{ px: 2 }}>
              Rango
            </ToggleButton>
          </ToggleButtonGroup>
          {mode === "month" ? (
            <MonthPicker value={from} months={months.data ?? [cur]} onChange={(m) => update({ mes: m })} />
          ) : (
            <>
              <MonthSelect label="Desde" value={from} onChange={(m) => update({ mes: m })} />
              <MonthSelect label="Hasta" value={to} onChange={(m) => update({ hasta: m })} />
              <Chip label="Este trimestre" variant="outlined" onClick={() => update({ mes: quarterRange().from, hasta: quarterRange().to })} color={from === quarterRange().from && to === quarterRange().to ? "secondary" : "default"} />
              <Chip label="Este año" variant="outlined" onClick={() => update({ mes: yearRange().from, hasta: yearRange().to })} color={from === yearRange().from && to === yearRange().to ? "secondary" : "default"} />
            </>
          )}
          <Box sx={{ flex: 1 }} />
          {rangeError && (
            <Typography variant="body2" color="error">
              {rangeError}
            </Typography>
          )}
          {isAdmin && (
            <Stack direction="row" spacing={0.5} sx={{ "& button": { whiteSpace: "nowrap" } }}>
              <Button size="small" color="inherit" startIcon={<TuneRounded />} onClick={() => setDialog("adjust")}>
                Ajustar puntos
              </Button>
              <Button size="small" color="inherit" startIcon={<RestartAltRounded />} onClick={() => setDialog("recalc")}>
                Recalcular mes
              </Button>
            </Stack>
          )}
        </Stack>
      </GlassBar>

      {/* Pestañas: General y una por juego */}
      <GlassBar sx={{ px: 1, mb: 2 }}>
        <Tabs
          value={tabValue}
          onChange={(_, v: string) => update({ juego: v === "general" ? null : v })}
          variant="scrollable"
          sx={{
            minHeight: 48,
            "& .MuiTab-root": { minHeight: 48, py: 0, fontWeight: 600 },
            "& .MuiTabs-indicator": { height: 3, borderRadius: 3, background: accent, boxShadow: `0 0 12px ${accent}` },
          }}
        >
          <Tab value="general" label="General" icon={<PublicRounded />} iconPosition="start" sx={{ "&.Mui-selected": { color: GENERAL_ACCENT } }} />
          {games.active.map((g) => (
            <Tab key={g.id} value={String(g.id)} label={g.name} icon={<Box component="span" sx={{ display: "inline-flex", mr: 1 }}><GameDot color={g.color} size={9} /></Box>} iconPosition="start" sx={{ "&.Mui-selected": { color: g.color } }} />
          ))}
        </Tabs>
      </GlassBar>

      {q.error && !rangeError && <ApiErrorAlert error={q.error} sx={{ mb: 2 }} />}
      {rangeError && <Alert severity="warning">{rangeError}</Alert>}
      {!rangeError && q.isLoading && <Skeleton variant="rounded" height={420} />}
      {!rangeError && data && (
        <Box key={`${tabValue}-${from}-${to}`} className="gg-fade-up" sx={{ opacity: q.isPlaceholderData ? 0.6 : 1, transition: "opacity .2s" }}>
          {hasRows ? (
            <RankingContent data={data} accent={accent} game={game} periodLabel={periodLabel} onSelect={(id) => navigate(`/clientes/${id}`)} />
          ) : (
            <Card>
              <EmptyState
                icon={<LeaderboardRounded />}
                title={mode === "range" ? "Sin puntos en este rango" : `Aún no hay puntos en ${formatMonth(from)}`}
                message={
                  <>
                    Los puntos se ganan al finalizar un torneo que cuenta para el ranking{game ? ` de ${game.name}` : ""}. ¡El primer torneo del mes decide quién arranca arriba!
                  </>
                }
                action={
                  mode === "month" && from === cur && months.data && months.data.length > 1 ? (
                    <Button color="secondary" onClick={() => update({ mes: addMonths(cur, -1) })}>
                      Ver el mes anterior
                    </Button>
                  ) : undefined
                }
              />
            </Card>
          )}
        </Box>
      )}

      {/* Lienzo fuera de pantalla para exportar la imagen */}
      {hasRows && (
        <Box aria-hidden sx={{ position: "fixed", left: -10000, top: 0, pointerEvents: "none" }}>
          <ExportCanvas innerRef={exportRef} data={data!} accent={accent} game={game} periodLabel={periodLabel} />
        </Box>
      )}

      {dialog === "adjust" && <AdjustPointsDialog open onClose={() => setDialog(null)} defaultMonth={to} defaultGameId={gameId} />}
      {dialog === "recalc" && <RecalculateDialog open onClose={() => setDialog(null)} defaultMonth={from} />}
    </>
  );
}

function MonthSelect({ label, value, onChange }: { label: string; value: string; onChange: (m: string) => void }) {
  const cur = currentMonth();
  const options = Array.from({ length: 24 }, (_, i) => addMonths(cur, -i));
  if (!options.includes(value)) options.push(value);
  return (
    <TextField select size="small" label={label} value={value} onChange={(e) => onChange(e.target.value)} sx={{ width: 190 }}>
      {options.map((m) => (
        <MenuItem key={m} value={m}>
          {capitalize(formatMonth(m))}
        </MenuItem>
      ))}
    </TextField>
  );
}

function RankingContent({ data, accent, game, periodLabel, onSelect }: { data: Ranking; accent: string; game: Game | null; periodLabel: string; onSelect: (customerId: number) => void }) {
  const leader = data.rows.filter((r) => r.rank === 1);
  return (
    <Stack spacing={2}>
      <Card sx={{ position: "relative", overflow: "hidden" }}>
        <Box
          aria-hidden
          sx={{
            position: "absolute",
            inset: 0,
            background: `radial-gradient(700px 260px at 50% 0%, ${alpha(accent, 0.3)}, transparent 70%), radial-gradient(400px 200px at 0% 100%, ${alpha("#D23C46", 0.12)}, transparent 70%)`,
          }}
        />
        <Box sx={{ position: "relative", px: 3, pt: 2, pb: 0 }}>
          <Stack direction="row" alignItems="center" spacing={1.5}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="overline" sx={{ color: accent, lineHeight: 1.4 }}>
                {game ? game.name : "General · todos los juegos"}
              </Typography>
              <Typography variant="h5" sx={{ lineHeight: 1.1 }}>
                Top de {periodLabel.toLowerCase()}
              </Typography>
            </Box>
            <Stat icon={<EmojiEventsRounded />} label="Torneos" value={data.tournamentsCount} color="#F5C542" />
            <Stat icon={<GroupsRounded />} label="Jugadores" value={data.totalPlayers} color={accent} />
          </Stack>
          <Box sx={{ mt: 4.5 }}>
            <Podium rows={data.rows} accent={accent} onSelect={(r) => onSelect(r.customerId)} />
          </Box>
        </Box>
        {leader.length > 0 && (
          <Box sx={{ position: "relative", px: 3, py: 1, borderTop: `1px solid ${alpha("#fff", 0.07)}`, background: alpha("#000", 0.18) }}>
            <Typography variant="body2" color="text.secondary" textAlign="center">
              {leader.length > 1 ? (
                <>
                  ¡Empate en el primer lugar entre <b>{leader.map((r) => r.displayName).join(" y ")}</b>!
                </>
              ) : (
                <>
                  <b style={{ color: "#F5C542" }}>{leader[0].displayName}</b> lidera
                  {data.rows.length > 1 ? ` con ${formatPoints(leader[0].points - data.rows.find((r) => r.rank > 1)!.points)} puntos de ventaja` : ""}.
                </>
              )}
            </Typography>
          </Box>
        )}
      </Card>
      <Card>
        <RankingTable rows={data.rows} accent={accent} onSelect={(r) => onSelect(r.customerId)} />
      </Card>
    </Stack>
  );
}

function Stat({ icon, label, value, color }: { icon: React.ReactNode; label: string; value: number; color: string }) {
  return (
    <Stack direction="row" spacing={1} alignItems="center" sx={{ px: 1.5, py: 0.75, borderRadius: "12px", background: alpha(color, 0.1), border: `1px solid ${alpha(color, 0.28)}`, "& svg": { color, fontSize: 20 } }}>
      {icon}
      <Box>
        <Typography sx={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 18, lineHeight: 1 }}>{value}</Typography>
        <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1 }}>
          {label}
        </Typography>
      </Box>
    </Stack>
  );
}

/** Imagen para redes: logo, periodo, juego, podio y top 10. */
function ExportCanvas({ innerRef, data, accent, game, periodLabel }: { innerRef: React.Ref<HTMLDivElement>; data: Ranking; accent: string; game: Game | null; periodLabel: string }) {
  const { storeName, storeCity } = useBrand();
  const top10 = data.rows.filter((r) => r.rank <= 10).slice(0, 12);
  return (
    <Box
      ref={innerRef}
      sx={{
        width: 1080,
        p: 5,
        color: "#F5F7FA",
        fontFamily: '"Inter", sans-serif',
        background: `radial-gradient(900px 380px at 50% 0%, ${alpha(accent, 0.34)}, transparent 70%), radial-gradient(600px 300px at 100% 100%, ${alpha("#D23C46", 0.18)}, transparent 70%), linear-gradient(180deg, #141822, #0B0D12)`,
      }}
    >
      <Stack direction="row" alignItems="center" spacing={3} sx={{ mb: 5 }}>
        <Logo height={96} />
        <Box sx={{ flex: 1 }}>
          <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, color: accent, letterSpacing: "0.16em", textTransform: "uppercase", fontSize: 18 }}>
            {game ? game.name : "Ranking general"}
          </Typography>
          <Typography sx={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 46, lineHeight: 1.05 }}>Top de {periodLabel.toLowerCase()}</Typography>
        </Box>
        <Box sx={{ textAlign: "right" }}>
          <Typography sx={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 36, lineHeight: 1 }}>{data.tournamentsCount}</Typography>
          <Typography sx={{ color: "rgba(245,247,250,.66)" }}>{data.tournamentsCount === 1 ? "torneo" : "torneos"}</Typography>
        </Box>
      </Stack>
      <Box sx={{ mt: 6, mb: 3 }}>
        <Podium rows={data.rows} accent={accent} scale={1.25} still />
      </Box>
      <Box sx={{ borderRadius: "18px", background: alpha("#141822", 0.8), border: `1px solid ${alpha("#fff", 0.08)}`, overflow: "hidden" }}>
        <RankingTable rows={top10} accent={accent} dense />
      </Box>
      <Stack direction="row" justifyContent="space-between" sx={{ mt: 2.5, color: "rgba(245,247,250,.6)", fontSize: 16 }}>
        <span>{storeCity ? `${storeName} · ${storeCity}` : storeName}</span>
        <span>Mismos puntos = misma posición</span>
      </Stack>
    </Box>
  );
}
