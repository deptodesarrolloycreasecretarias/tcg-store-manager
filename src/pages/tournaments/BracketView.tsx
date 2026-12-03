import { useEffect, useMemo, useRef, useState } from "react";
import { Box, IconButton, Stack, Tooltip, Typography, alpha } from "@mui/material";
import ZoomInRounded from "@mui/icons-material/ZoomInRounded";
import ZoomOutRounded from "@mui/icons-material/ZoomOutRounded";
import FitScreenRounded from "@mui/icons-material/FitScreenRounded";
import EmojiEventsRounded from "@mui/icons-material/EmojiEventsRounded";
import type { Bracket, BracketMatch, Slot } from "../../api/tournaments";
import { DISPLAY } from "./common";

const CARD_W = 196;
const CARD_H = 62;
const ROW_H = 30;
const GAP_Y = 24;
const COL_GAP = 52;
const U = CARD_H + GAP_Y;
const HEAD = 34; // títulos de columna
const SECTION_GAP = 56;

type Placed = { m: BracketMatch; x: number; y: number };
type ColLabel = { x: number; y: number; text: string };

function layout(b: Bracket) {
  const winners = b.matches.filter((m) => m.side === "WINNERS");
  const losers = b.matches.filter((m) => m.side === "LOSERS");
  const k = Math.max(1, ...winners.map((m) => m.round));
  const placed = new Map<number, Placed>();
  const labels: ColLabel[] = [];
  const colX = (c: number) => c * (CARD_W + COL_GAP);

  // Ganadores
  const wTop = HEAD;
  const wHeight = 2 ** (k - 1) * U;
  for (const m of winners) {
    const cy = wTop + (m.position + 0.5) * 2 ** (m.round - 1) * U;
    placed.set(m.id, { m, x: colX(m.round - 1), y: cy - CARD_H / 2 });
  }
  for (let r = 1; r <= k; r++) {
    const any = winners.find((m) => m.round === r);
    if (any) labels.push({ x: colX(r - 1), y: 0, text: any.label });
  }
  let maxCol = k - 1;
  let bottom = wTop + wHeight;

  // Perdedores
  let lTitleY: number | null = null;
  if (losers.length) {
    lTitleY = bottom + SECTION_GAP / 2;
    const lTop = lTitleY + HEAD;
    const lr = Math.max(...losers.map((m) => m.round));
    for (const m of losers) {
      const level = Math.ceil(m.round / 2);
      const cy = lTop + (m.position + 0.5) * 2 ** (level - 1) * U;
      placed.set(m.id, { m, x: colX(m.round - 1), y: cy - CARD_H / 2 });
    }
    for (let r = 1; r <= lr; r++) {
      const any = losers.find((m) => m.round === r);
      if (any) labels.push({ x: colX(r - 1), y: lTop - HEAD, text: any.label });
    }
    maxCol = Math.max(maxCol, lr - 1);
    bottom = lTop + Math.max(1, 2 ** Math.max(0, k - 2)) * U;
  }

  // Gran final y reset
  const gf = b.matches.find((m) => m.side === "GRAND_FINAL");
  const reset = b.matches.find((m) => m.side === "GRAND_FINAL_RESET");
  if (gf) {
    const wf = winners.find((m) => m.round === k);
    const lf = losers.length ? losers.reduce((a, m) => (m.round > a.round ? m : a)) : null;
    const y1 = wf ? placed.get(wf.id)!.y : wTop;
    const y2 = lf ? placed.get(lf.id)!.y : y1;
    const c = maxCol + 1;
    const y = (y1 + y2) / 2;
    placed.set(gf.id, { m: gf, x: colX(c), y });
    labels.push({ x: colX(c), y: y - HEAD + 4, text: gf.label });
    maxCol = c;
    if (reset) {
      placed.set(reset.id, { m: reset, x: colX(c + 1), y });
      labels.push({ x: colX(c + 1), y: y - HEAD + 4, text: reset.label });
      maxCol = c + 1;
    }
  }
  // Tercer lugar: debajo de la final
  const third = b.matches.find((m) => m.side === "THIRD_PLACE");
  if (third) {
    const fin = winners.find((m) => m.round === k);
    const fy = fin ? placed.get(fin.id)!.y : wTop;
    const y = fy + CARD_H + 64;
    placed.set(third.id, { m: third, x: colX(k - 1), y });
    labels.push({ x: colX(k - 1), y: y - 24, text: third.label });
    bottom = Math.max(bottom, y + CARD_H + 10);
  }

  // Campeón
  const finalMatch = reset && reset.result !== "BYE" ? reset : gf ?? winners.find((m) => m.round === k);
  const champCol = maxCol + 1;
  const champ = finalMatch ? { x: colX(champCol), y: placed.get(finalMatch.id)!.y } : null;
  const width = colX(champCol) + CARD_W - 20;
  return { placed: [...placed.values()], labels, lTitleY, width, height: bottom + 8, champ, finalMatch };
}

function winnerOf(m: BracketMatch): number | null {
  if (m.result === "P1_WIN") return m.p1;
  if (m.result === "P2_WIN") return m.p2;
  return null;
}

export function bracketChampion(b: Bracket): number | null {
  const reset = b.matches.find((m) => m.side === "GRAND_FINAL_RESET");
  if (reset && (reset.result === "P1_WIN" || reset.result === "P2_WIN")) return winnerOf(reset);
  const gf = b.matches.find((m) => m.side === "GRAND_FINAL");
  if (gf) {
    if (gf.result === "P1_WIN") return gf.p1;
    if (gf.result === "P2_WIN" && (!reset || reset.result === "BYE")) return gf.p2;
    return null;
  }
  const k = Math.max(...b.matches.filter((m) => m.side === "WINNERS").map((m) => m.round));
  const fin = b.matches.find((m) => m.side === "WINNERS" && m.round === k);
  return fin ? winnerOf(fin) : null;
}

type Props = {
  bracket: Bracket;
  names: (id: number) => string;
  onReport?: (m: BracketMatch) => void;
  /** Pantalla de TV: ajustar siempre al ancho y tipografía mayor. */
  tv?: boolean;
  maxHeight?: number | string;
};

export function BracketView({ bracket, names, onReport, tv, maxHeight = "calc(100vh - 330px)" }: Props) {
  const L = useMemo(() => layout(bracket), [bracket]);
  const box = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const seedOf = (id: number | null) => (id === null ? null : bracket.seeds.indexOf(id) + 1 || null);
  const champion = bracketChampion(bracket);
  const byId = new Map(L.placed.map((p) => [p.m.id, p]));

  const fit = () => {
    const el = box.current;
    if (!el) return;
    const zx = (el.clientWidth - 24) / L.width;
    const zy = tv ? (el.clientHeight - 24) / L.height : Infinity;
    setZoom(Math.max(0.35, Math.min(tv ? 1.8 : 1, zx, zy)));
  };
  useEffect(() => {
    fit();
    if (!tv) return;
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [L.width, L.height, tv]);

  // Conectores ganador → siguiente partida.
  const paths: { d: string; done: boolean }[] = [];
  for (const p of L.placed)
    for (const s of [p.m.slot1, p.m.slot2]) {
      if (s.kind !== "WINNER_OF") continue;
      const from = byId.get(s.matchId);
      if (!from || from.x >= p.x) continue;
      const x1 = from.x + CARD_W;
      const y1 = from.y + CARD_H / 2;
      const x2 = p.x;
      const y2 = p.y + CARD_H / 2;
      const mx = x2 - COL_GAP / 2;
      paths.push({ d: `M${x1},${y1} H${mx} V${y2} H${x2}`, done: from.m.result !== "PENDING" });
    }

  return (
    <Box sx={{ position: "relative" }}>
      {!tv && (
        <Stack direction="row" spacing={0.5} sx={{ position: "absolute", right: 8, top: 8, zIndex: 2, p: 0.5, borderRadius: "10px", background: alpha("#0B0D12", 0.75), border: `1px solid ${alpha("#fff", 0.08)}` }}>
          <Tooltip title="Alejar">
            <IconButton size="small" onClick={() => setZoom((z) => Math.max(0.35, z - 0.1))}>
              <ZoomOutRounded fontSize="small" />
            </IconButton>
          </Tooltip>
          <Typography variant="caption" sx={{ alignSelf: "center", width: 38, textAlign: "center", fontVariantNumeric: "tabular-nums" }}>
            {Math.round(zoom * 100)}%
          </Typography>
          <Tooltip title="Acercar">
            <IconButton size="small" onClick={() => setZoom((z) => Math.min(1.6, z + 0.1))}>
              <ZoomInRounded fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title="Ajustar al ancho">
            <IconButton size="small" onClick={fit}>
              <FitScreenRounded fontSize="small" />
            </IconButton>
          </Tooltip>
        </Stack>
      )}
      <Box ref={box} sx={{ overflow: tv ? "hidden" : "auto", maxHeight, height: tv ? "100%" : undefined, p: 1.5 }}>
        <Box sx={{ width: L.width * zoom, height: L.height * zoom, position: "relative", mx: tv ? "auto" : 0 }}>
          <Box sx={{ position: "absolute", left: 0, top: 0, width: L.width, height: L.height, transform: `scale(${zoom})`, transformOrigin: "0 0" }}>
            <svg width={L.width} height={L.height} style={{ position: "absolute", inset: 0, overflow: "visible" }}>
              {paths.map((p, i) => (
                <path key={i} d={p.d} fill="none" stroke={p.done ? "rgba(47,163,230,.55)" : "rgba(255,255,255,.16)"} strokeWidth={2} strokeLinejoin="round" />
              ))}
            </svg>
            {L.lTitleY !== null && (
              <Box sx={{ position: "absolute", left: 0, right: 0, top: L.lTitleY - 10, borderTop: `1px dashed ${alpha("#fff", 0.12)}` }}>
                <Typography variant="overline" sx={{ color: "#B07CE8", position: "absolute", top: -14, left: 0, px: 1, background: "#141822", borderRadius: 1 }}>
                  Bracket de perdedores
                </Typography>
              </Box>
            )}
            {L.labels.map((l, i) => (
              <Typography key={i} variant="caption" sx={{ position: "absolute", left: l.x, top: l.y, width: CARD_W, fontFamily: DISPLAY, fontWeight: 600, color: "text.secondary", letterSpacing: "0.06em", textTransform: "uppercase" }} noWrap>
                {l.text}
              </Typography>
            ))}
            {L.placed.map((p) => (
              <MatchCard key={p.m.id} p={p} names={names} seedOf={seedOf} onReport={onReport} champion={champion} />
            ))}
            {L.champ && champion !== null && (
              <Box
                className="gg-fade-up"
                sx={{
                  position: "absolute",
                  left: L.champ.x,
                  top: L.champ.y - 14,
                  width: CARD_W - 20,
                  p: 1.25,
                  textAlign: "center",
                  borderRadius: "14px",
                  border: `2px solid ${alpha("#F5C542", 0.7)}`,
                  background: `linear-gradient(160deg, ${alpha("#F5C542", 0.28)}, ${alpha("#F5C542", 0.05)})`,
                  boxShadow: `0 0 32px -6px ${alpha("#F5C542", 0.7)}`,
                }}
              >
                <EmojiEventsRounded sx={{ color: "#F5C542", fontSize: 30 }} />
                <Typography variant="caption" sx={{ display: "block", color: "#F5C542", fontWeight: 700, letterSpacing: "0.1em" }}>
                  CAMPEÓN
                </Typography>
                <Typography sx={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 17 }} noWrap>
                  {names(champion)}
                </Typography>
              </Box>
            )}
          </Box>
        </Box>
      </Box>
    </Box>
  );
}

function slotText(s: Slot): string {
  switch (s.kind) {
    case "WINNER_OF":
      return `Ganador P${s.matchId}`;
    case "LOSER_OF":
      return `Perdedor P${s.matchId}`;
    case "BYE":
      return "BYE";
    default:
      return "Por definir";
  }
}

function MatchCard({ p, names, seedOf, onReport, champion }: { p: Placed; names: (id: number) => string; seedOf: (id: number | null) => number | null; onReport?: (m: BracketMatch) => void; champion: number | null }) {
  const m = p.m;
  const playable = m.result === "PENDING" && m.p1 !== null && m.p2 !== null;
  const decided = m.result === "P1_WIN" || m.result === "P2_WIN";
  const bye = m.result === "BYE";
  const notPlayed = bye && m.p1 === null && m.p2 === null;
  const clickable = !!onReport && (playable || decided);
  const w = winnerOf(m) ?? (bye ? (m.p1 ?? m.p2) : null);
  const row = (id: number | null, slot: Slot, score: number | undefined, top: boolean) => {
    const isW = id !== null && w === id;
    const isL = decided && id !== null && !isW;
    return (
      <Stack
        direction="row"
        alignItems="center"
        sx={{
          height: ROW_H,
          px: 0.75,
          gap: 0.75,
          borderBottom: top ? `1px solid ${alpha("#fff", 0.07)}` : "none",
          background: isW ? alpha("#3DD68C", 0.12) : "transparent",
          opacity: isL ? 0.5 : 1,
        }}
      >
        <Box sx={{ width: 20, textAlign: "center", fontSize: 11, fontWeight: 700, color: "text.secondary", fontFamily: DISPLAY }}>{seedOf(id) ?? ""}</Box>
        <Typography noWrap sx={{ flex: 1, fontSize: 13.5, fontWeight: isW ? 700 : 500, color: id === null ? "text.disabled" : id === champion ? "#F5C542" : "text.primary", fontStyle: id === null ? "italic" : "normal" }}>
          {id !== null ? names(id) : slotText(slot)}
        </Typography>
        <Box sx={{ minWidth: 18, textAlign: "center", fontFamily: DISPLAY, fontWeight: 700, fontSize: 14, color: isW ? "#3DD68C" : "text.secondary" }}>
          {score !== undefined ? score : isW && decided ? "✓" : ""}
        </Box>
      </Stack>
    );
  };
  return (
    <Box
      onClick={clickable ? () => onReport!(m) : undefined}
      sx={(t) => ({
        position: "absolute",
        left: p.x,
        top: p.y,
        width: CARD_W,
        height: CARD_H,
        borderRadius: "10px",
        overflow: "visible",
        cursor: clickable ? "pointer" : "default",
        background: alpha(t.palette.surface.raised, 0.96),
        border: `1.5px ${notPlayed || bye ? "dashed" : "solid"} ${playable ? t.palette.secondary.main : alpha("#fff", decided ? 0.14 : 0.09)}`,
        boxShadow: playable ? `0 0 0 3px ${alpha(t.palette.secondary.main, 0.18)}, 0 8px 22px -12px ${t.palette.secondary.main}` : "0 6px 16px -12px #000",
        opacity: notPlayed ? 0.35 : bye ? 0.6 : 1,
        transition: "transform .12s ease, box-shadow .12s ease",
        "&:hover": clickable ? { transform: "translateY(-1px)", boxShadow: `0 0 0 3px ${alpha(t.palette.secondary.main, 0.35)}` } : undefined,
      })}
    >
      <Box sx={{ position: "absolute", top: -9, left: 8, px: 0.6, fontSize: 10, lineHeight: "16px", fontWeight: 700, borderRadius: "6px", bgcolor: playable ? "secondary.main" : "#262C3D", color: playable ? "#0B0D12" : "text.secondary", fontFamily: DISPLAY }}>
        P{m.id}
        {playable ? " · por jugar" : notPlayed ? " · no fue necesaria" : ""}
      </Box>
      <Box sx={{ borderRadius: "9px", overflow: "hidden" }}>
        {row(m.p1, m.slot1, m.games?.p1, true)}
        {row(m.p2, m.slot2, m.games?.p2, false)}
      </Box>
    </Box>
  );
}
