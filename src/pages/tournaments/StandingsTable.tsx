import { Fragment } from "react";
import { Box, Chip, Table, TableBody, TableCell, TableHead, TableRow, Tooltip, Typography, alpha } from "@mui/material";
import ContentCutRounded from "@mui/icons-material/ContentCutRounded";
import type { StandingView, TiebreakConfig } from "../../api/tournaments";
import { TIEBREAKER_META, formatPct } from "../../utils/tournaments";
import { DISPLAY, MEDAL } from "./common";

type Props = {
  rows: StandingView[];
  tiebreak: TiebreakConfig;
  /** Línea de corte del Top N (entre no retirados). */
  cut?: number | null;
  tieIds?: number[];
  tv?: boolean;
  /** Número inicial de fila para tablas partidas en columnas (TV). */
  dense?: boolean;
};

export function StandingsTable({ rows, tiebreak, cut, tieIds = [], tv, dense }: Props) {
  const cols = tiebreak.order.filter((t) => t !== "HEAD_TO_HEAD");
  const dec = tiebreak.roundToTenthPercent ? 1 : 2;
  const shared = new Map<number, number>();
  for (const r of rows) shared.set(r.rank, (shared.get(r.rank) ?? 0) + 1);
  // Índice (en la lista completa) tras el cual va la línea de corte.
  let cutAfterId: number | null = null;
  if (cut) {
    let n = 0;
    for (const r of rows) {
      if (r.dropped) continue;
      n++;
      if (n === cut) {
        cutAfterId = r.playerId;
        break;
      }
    }
  }
  const fs = tv ? 22 : 14;
  const cell = { py: tv ? 1 : dense ? 0.6 : 0.9, fontSize: fs };
  const num = { ...cell, fontFamily: DISPLAY, fontVariantNumeric: "tabular-nums", textAlign: "right" as const, whiteSpace: "nowrap" as const };
  return (
    <Table size="small" sx={{ "& th": { fontSize: tv ? 16 : undefined } }}>
      <TableHead>
        <TableRow>
          <TableCell sx={{ width: tv ? 70 : 56 }}>Pos</TableCell>
          <TableCell>Jugador</TableCell>
          <TableCell align="right">Pts</TableCell>
          <TableCell align="right">V-D-E</TableCell>
          {cols.map((c) => (
            <TableCell key={c} align="right">
              <Tooltip title={TIEBREAKER_META[c].name}>
                <span>{TIEBREAKER_META[c].label}</span>
              </Tooltip>
            </TableCell>
          ))}
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map((r) => {
          const medal = !r.dropped ? MEDAL[r.rank] : undefined;
          const tie = tieIds.includes(r.playerId);
          return (
            <Fragment key={r.playerId}>
              <TableRow sx={{ opacity: r.dropped ? 0.42 : 1, background: tie ? alpha("#F5B94A", 0.08) : undefined }}>
                <TableCell sx={{ ...cell, fontFamily: DISPLAY, fontWeight: 700, color: medal ?? "text.primary" }}>
                  {r.rank}
                  {(shared.get(r.rank) ?? 0) > 1 && (
                    <Box component="span" sx={{ fontSize: "0.7em", color: "text.secondary", ml: 0.25 }}>
                      =
                    </Box>
                  )}
                </TableCell>
                <TableCell sx={{ ...cell, fontWeight: 600 }}>
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
                    <Typography noWrap sx={{ fontSize: "inherit", fontWeight: 600 }}>
                      {r.displayName}
                    </Typography>
                    {r.dropped && <Chip size="small" label="Retirado" sx={{ height: 20, fontSize: 11 }} />}
                    {tie && <Chip size="small" label="Empate en el corte" color="warning" variant="outlined" sx={{ height: 20, fontSize: 11 }} />}
                  </Box>
                </TableCell>
                <TableCell sx={{ ...num, fontWeight: 700, color: "secondary.main", fontSize: fs + 2 }}>{r.points}</TableCell>
                <TableCell sx={num}>
                  {r.wins + r.byes}-{r.losses}-{r.draws}
                </TableCell>
                {cols.map((c) => (
                  <TableCell key={c} sx={{ ...num, color: "text.secondary" }}>
                    {c === "OMW" ? formatPct(r.omw, dec) : c === "OOMW" ? formatPct(r.oomw, dec) : c === "GW" ? formatPct(r.gw, dec) : c === "OGW" ? formatPct(r.ogw, dec) : r.lossRoundSquares}
                  </TableCell>
                ))}
              </TableRow>
              {cutAfterId === r.playerId && (
                <TableRow>
                  <TableCell colSpan={4 + cols.length} sx={{ p: 0, borderBottom: "none" }}>
                    <Box sx={{ position: "relative", borderTop: "2px dashed #D23C46", my: 0.5 }}>
                      <Chip
                        size="small"
                        icon={<ContentCutRounded />}
                        label={`Corte Top ${cut}`}
                        sx={{ position: "absolute", left: "50%", top: -13, transform: "translateX(-50%)", height: 22, background: "#D23C46", color: "#fff", fontWeight: 700, "& .MuiChip-icon": { color: "#fff" } }}
                      />
                    </Box>
                  </TableCell>
                </TableRow>
              )}
            </Fragment>
          );
        })}
      </TableBody>
    </Table>
  );
}
