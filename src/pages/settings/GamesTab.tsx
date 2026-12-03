import { Alert, Box, Card, CardContent, Chip, Divider, Skeleton, Stack, Typography, alpha } from "@mui/material";
import CheckRounded from "@mui/icons-material/CheckRounded";
import CloseRounded from "@mui/icons-material/CloseRounded";
import { useQuery } from "@tanstack/react-query";
import { errorMessage } from "../../api/client";
import { api, qk } from "../../api/endpoints";
import type { Game } from "../../api/types";
import { PRESET_LABEL } from "../../utils/format";

const pts = (n: number) => `${n} ${n === 1 ? "pt" : "pts"}`;
const pct = (v: number | null) => (v == null ? "Sin límite" : `${Math.round(v * 100)}%`);

export function GamesTab() {
  const { data, isLoading, error } = useQuery({ queryKey: qk.games, queryFn: api.games });

  return (
    <Stack spacing={2}>
      <Alert severity="info" variant="outlined">
        Reglas oficiales precargadas. La edición de juegos y la alta de juegos nuevos llegan con el módulo de torneos.
      </Alert>
      {error && <Alert severity="error">{errorMessage(error)}</Alert>}
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: 2.5 }}>
        {isLoading && [0, 1, 2].map((i) => <Skeleton key={i} variant="rounded" height={300} />)}
        {data?.map((g) => <GameCard key={g.id} game={g} />)}
      </Box>
    </Stack>
  );
}

function GameCard({ game: g }: { game: Game }) {
  const preset = PRESET_LABEL[g.tiebreakerPreset] ?? { name: g.tiebreakerPreset, detail: "" };
  return (
    <Card
      sx={{
        position: "relative",
        overflow: "hidden",
        opacity: g.active ? 1 : 0.6,
        transition: "transform .2s ease, box-shadow .2s ease, border-color .2s ease",
        "&:hover": { transform: "translateY(-3px)", borderColor: alpha(g.color, 0.5), boxShadow: `0 18px 40px -22px ${g.color}` },
      }}
    >
      <Box sx={{ height: 6, background: `linear-gradient(90deg, ${g.color}, ${alpha(g.color, 0.2)})` }} />
      <Box
        aria-hidden
        sx={{ position: "absolute", inset: 0, background: `radial-gradient(260px 160px at 100% 0%, ${alpha(g.color, 0.18)}, transparent 70%)` }}
      />
      <CardContent sx={{ p: 3, position: "relative" }}>
        <Stack direction="row" alignItems="center" spacing={1.5} sx={{ mb: 2 }}>
          <Box
            sx={{
              width: 46,
              height: 46,
              borderRadius: "12px",
              display: "grid",
              placeItems: "center",
              fontFamily: '"Oxanium", sans-serif',
              fontWeight: 700,
              fontSize: 20,
              color: "#0B0D12",
              background: g.color,
              boxShadow: `0 6px 18px -6px ${g.color}`,
            }}
          >
            {g.name.charAt(0)}
          </Box>
          <Box sx={{ flex: 1 }}>
            <Typography variant="h6" sx={{ lineHeight: 1.1 }}>
              {g.name}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ fontFamily: "monospace" }}>
              {g.slug}
            </Typography>
          </Box>
          <Chip size="small" label={g.active ? "Activo" : "Inactivo"} color={g.active ? "success" : "default"} variant="outlined" />
        </Stack>

        <Typography variant="overline" color="text.secondary">
          Desempate
        </Typography>
        <Typography fontWeight={600}>{preset.name}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {preset.detail}
        </Typography>

        <Divider sx={{ mb: 2 }} />

        <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", rowGap: 1.5, columnGap: 2 }}>
          <Stat label="Victoria" value={pts(g.winPoints)} color={g.color} />
          <Stat label="Empate" value={pts(g.drawPoints)} color={g.color} />
          <Stat label="Piso MW%" value={pct(g.mwFloor)} />
          <Stat label="Tope MW%" value={pct(g.mwCap)} />
        </Box>
        <Stack direction="row" spacing={0.75} alignItems="center" sx={{ mt: 2, color: g.allowDraws ? "success.main" : "text.secondary" }}>
          {g.allowDraws ? <CheckRounded fontSize="small" /> : <CloseRounded fontSize="small" />}
          <Typography variant="body2">{g.allowDraws ? "Empates permitidos" : "Sin empates"}</Typography>
        </Stack>
      </CardContent>
    </Card>
  );
}

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      <Typography variant="h6" sx={{ lineHeight: 1.1, color }}>
        {value}
      </Typography>
    </Box>
  );
}
