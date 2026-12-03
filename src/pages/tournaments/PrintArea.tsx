import { useEffect } from "react";
import { createPortal } from "react-dom";
import type { Registration, RoundView, TournamentDetail } from "../../api/tournaments";
import { regMap } from "../../utils/tournaments";
import { pairingsList } from "./RoundTab";

export type PrintJob = { round: RoundView; kind: "sheets" | "pairings" };

/**
 * Hojas imprimibles (CSS @media print en styles/global.css): una hoja por mesa con casillas
 * para el resultado y las firmas, o la lista "¿Dónde me toca?". Se imprime con window.print().
 */
export function PrintArea({ d, job, onDone, auto = true }: { d: TournamentDetail; job: PrintJob; onDone: () => void; auto?: boolean }) {
  useEffect(() => {
    if (!auto) return;
    const after = () => onDone();
    window.addEventListener("afterprint", after);
    const h = window.setTimeout(() => window.print(), 150);
    return () => {
      window.clearTimeout(h);
      window.removeEventListener("afterprint", after);
    };
  }, [auto, onDone]);
  const regs = regMap(d.registrations);
  const t = d.tournament;
  const bestOf = t.config.bestOf;
  return createPortal(
    <div className="gg-print">
      {job.kind === "pairings" ? (
        <div className="gg-print-page">
          <h1>
            {t.name} · Ronda {job.round.number} · ¿Dónde me toca?
          </h1>
          <div className="gg-print-cols">
            {pairingsList(job.round, regs).map((p) => (
              <div key={p.id} className="gg-print-pair">
                <b className="gg-print-table">{p.table ?? "BYE"}</b>
                <span>
                  <b>{p.name}</b>
                  <br />
                  <small>{p.rival ? `vs ${p.rival}` : "Victoria automática"}</small>
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        job.round.matches
          .filter((m) => m.p2 !== null)
          .map((m) => <Sheet key={m.id} t={t} round={job.round.number} table={m.table} p1={regs.get(m.p1)} p2={regs.get(m.p2!)} bestOf={bestOf} allowDraws={t.config.allowDraws} />)
      )}
    </div>,
    document.body,
  );
}

function Sheet({ t, round, table, p1, p2, bestOf, allowDraws }: { t: TournamentDetail["tournament"]; round: number; table: number; p1?: Registration; p2?: Registration; bestOf: number; allowDraws: boolean }) {
  const box = <span className="gg-box" />;
  return (
    <div className="gg-sheet">
      <div className="gg-sheet-head">
        <div>
          <div className="gg-sheet-t">{t.name}</div>
          <div>
            {t.gameName} · Ronda {round} · Mejor de {bestOf}
          </div>
        </div>
        <div className="gg-sheet-table">
          <small>MESA</small>
          {table}
        </div>
      </div>
      <table className="gg-sheet-grid">
        <thead>
          <tr>
            <th>Jugador</th>
            {bestOf > 1 && <th>Juegos ganados</th>}
            <th>Gana</th>
            <th>Firma</th>
          </tr>
        </thead>
        <tbody>
          {[p1, p2].map((p, i) => (
            <tr key={i}>
              <td className="gg-sheet-name">
                <small>J{i + 1}</small> {p?.displayName ?? ""}
              </td>
              {bestOf > 1 && <td className="gg-center">{box}</td>}
              <td className="gg-center">{box}</td>
              <td className="gg-sign" />
            </tr>
          ))}
        </tbody>
      </table>
      <div className="gg-sheet-foot">
        {allowDraws && <span>{box} Empate</span>}
        <span>{box} Doble derrota</span>
        <span className="gg-grow">Juez / notas: ______________________________</span>
      </div>
    </div>
  );
}
