// Fase 8: ticket de venta (80 mm) y corte de caja imprimibles con window.print().
import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CASH_TYPE_LABEL, PUBLIC_CUSTOMER, type CashShift, type Sale } from "../../api/sales";
import { useBrand } from "../../theme/BrandProvider";
import { formatMoney, formatNumber, subCredits } from "../../utils/credits";
import { formatDateTime } from "../../utils/format";

/**
 * Renderiza `children` fuera de #root (que se oculta al imprimir, ver styles/global.css) y abre
 * el diálogo de impresión. Para el ticket fija la página a 80 mm de ancho mientras se imprime.
 */
export function PrintPortal({ children, paper = "ticket", onDone }: { children: ReactNode; paper?: "ticket" | "letter"; onDone: () => void }) {
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  useEffect(() => {
    let style: HTMLStyleElement | null = null;
    if (paper === "ticket") {
      style = document.createElement("style");
      style.textContent = "@media print { @page { size: 80mm auto; margin: 3mm 2mm; } }";
      document.head.appendChild(style);
    }
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      doneRef.current();
    };
    window.addEventListener("afterprint", finish);
    const h = window.setTimeout(() => {
      window.print();
      // Algunos WebViews no emiten afterprint: window.print() es bloqueante, así que al volver ya terminó.
      window.setTimeout(finish, 500);
    }, 120);
    return () => {
      window.clearTimeout(h);
      window.removeEventListener("afterprint", finish);
      style?.remove();
    };
  }, [paper]);
  return createPortal(<div className="gg-print">{children}</div>, document.body);
}

/** Dinero con signo para los totales de caja (las salidas vienen negativas). */
const signedMoney = (n: number) => (n < 0 ? `−${formatMoney(-n)}` : formatMoney(n));

function Row({ label, value, className }: { label: ReactNode; value: ReactNode; className?: string }) {
  return (
    <tr className={className}>
      <td>{label}</td>
      <td className="gg-t-num">{value}</td>
    </tr>
  );
}

/** Ticket de una venta (80 mm). */
export function SaleTicket({ sale }: { sale: Sale }) {
  const { storeName } = useBrand();
  return (
    <div className="gg-ticket">
      <h1>{storeName}</h1>
      <div className="gg-t-center gg-t-muted">
        Folio <b>{sale.folio}</b>
        <br />
        {formatDateTime(sale.createdAt)}
        {sale.userName ? ` · Atendió ${sale.userName}` : ""}
      </div>
      <div className="gg-t-center" style={{ marginTop: "1mm" }}>
        Cliente: <b>{sale.customerName ?? PUBLIC_CUSTOMER}</b>
      </div>
      {sale.status === "CANCELLED" && <div className="gg-t-cancel">VENTA CANCELADA</div>}
      <hr />
      <table>
        <tbody>
          {sale.lines.map((l) => (
            <tr key={l.id}>
              <td>
                {l.description}
                <br />
                <span className="gg-t-muted">
                  {formatNumber(l.units)} × {formatMoney(l.unitPrice)}
                </span>
              </td>
              <td className="gg-t-num">{formatMoney(l.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <hr />
      <table>
        <tbody>
          {sale.discount > 0 && (
            <>
              <Row label="Subtotal" value={formatMoney(sale.subtotal)} />
              <Row label="Descuento" value={`−${formatMoney(sale.discount)}`} />
            </>
          )}
          <Row className="gg-t-total" label="TOTAL" value={formatMoney(sale.total)} />
          {sale.paidCredits > 0 && <Row label="Pagado con créditos" value={`${formatNumber(sale.paidCredits)} cr`} />}
          {sale.paidCash > 0 && <Row label="Efectivo" value={formatMoney(sale.paidCash)} />}
          {sale.cashReceived !== null && <Row label="Recibido" value={formatMoney(sale.cashReceived)} />}
          {sale.change > 0 && <Row className="gg-t-strong" label="Cambio" value={formatMoney(sale.change)} />}
          {sale.balanceAfter !== null && <Row label="Saldo restante" value={`${formatNumber(sale.balanceAfter)} cr`} />}
        </tbody>
      </table>
      {sale.note && (
        <>
          <hr />
          <div className="gg-t-muted">{sale.note}</div>
        </>
      )}
      <hr />
      <div className="gg-t-center">¡Gracias por tu compra!</div>
    </div>
  );
}

/** Corte de caja (también en 80 mm, para la misma impresora de tickets). */
export function CashShiftPrint({ shift }: { shift: CashShift }) {
  const { storeName } = useBrand();
  const t = shift.totals;
  return (
    <div className="gg-ticket">
      <h1>{storeName}</h1>
      <div className="gg-t-center">
        <b>{shift.closedAt ? "CORTE DE CAJA" : "RESUMEN DE CAJA (abierta)"}</b> · Turno #{shift.id}
      </div>
      <div className="gg-t-center gg-t-muted">
        Abrió {shift.openedBy ?? "—"} · {formatDateTime(shift.openedAt)}
        {shift.closedAt && (
          <>
            <br />
            Cerró {shift.closedBy ?? "—"} · {formatDateTime(shift.closedAt)}
          </>
        )}
      </div>
      <hr />
      <table>
        <tbody>
          <Row label="Fondo inicial" value={formatMoney(shift.openingFloat)} />
          <Row label={`Ventas (${shift.salesCount})`} value={signedMoney(t.sales)} />
          {t.cancellations !== 0 && <Row label="Cancelaciones" value={signedMoney(t.cancellations)} />}
          <Row label="Inscripciones" value={signedMoney(t.registrations)} />
          {t.registrationRefunds !== 0 && <Row label="Devoluciones de inscripción" value={signedMoney(t.registrationRefunds)} />}
          <Row label="Recargas" value={signedMoney(t.recharges)} />
          <Row label="Ingresos" value={signedMoney(t.income)} />
          <Row label="Retiros" value={signedMoney(t.withdrawals)} />
          <Row label="Gastos" value={signedMoney(t.expenses)} />
          <Row className="gg-t-total" label="Esperado" value={formatMoney(shift.expected)} />
          {shift.counted !== null && <Row className="gg-t-strong" label="Contado" value={formatMoney(shift.counted)} />}
          {shift.difference !== null && (
            <Row className="gg-t-strong" label={shift.difference > 0 ? "Sobrante" : shift.difference < 0 ? "Faltante" : "Diferencia"} value={formatMoney(Math.abs(shift.difference))} />
          )}
        </tbody>
      </table>
      <div className="gg-t-muted" style={{ marginTop: "1mm" }}>
        Cobrado en créditos (no es efectivo): {formatNumber(shift.creditSales)} cr
      </div>
      {shift.note && (
        <>
          <hr />
          <div>Nota: {shift.note}</div>
        </>
      )}
      {shift.movements && shift.movements.length > 0 && (
        <>
          <hr />
          <table>
            <tbody>
              {shift.movements.map((m) => (
                <tr key={m.id}>
                  <td>
                    {new Date(m.createdAt).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })} {CASH_TYPE_LABEL[m.type] ?? m.type}
                    <br />
                    <span className="gg-t-muted">{m.description}</span>
                  </td>
                  <td className="gg-t-num">{signedMoney(m.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <hr />
      <div className="gg-t-center gg-t-muted">Impreso {formatDateTime(new Date().toISOString())}</div>
      {shift.closedAt && (
        <div style={{ marginTop: "8mm" }} className="gg-t-center">
          ______________________
          <br />
          Firma
        </div>
      )}
    </div>
  );
}

/** Diferencia contada − esperada, con 2 decimales. */
export const cashDifference = (counted: number, expected: number) => subCredits(counted, expected);
