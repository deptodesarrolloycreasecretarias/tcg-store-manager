import type { QueryClient } from "@tanstack/react-query";
import { qk } from "./endpoints";

/**
 * Tras crear o revertir una operación: saldo y movimientos del cliente, listas de clientes,
 * diario, inicio y reportes. Si la operación tocó productos, también el catálogo (stock).
 */
export function invalidateAfterOperation(qc: QueryClient, opts: { stock?: boolean } = {}) {
  void qc.invalidateQueries({ queryKey: qk.customers });
  void qc.invalidateQueries({ queryKey: qk.operations });
  void qc.invalidateQueries({ queryKey: qk.dashboard });
  void qc.invalidateQueries({ queryKey: qk.reports });
  // Fase 8: las recargas cobradas en efectivo entran a la caja.
  void qc.invalidateQueries({ queryKey: ["cash"] });
  if (opts.stock) void qc.invalidateQueries({ queryKey: qk.productList({}).slice(0, 2) });
}

/** Tras crear o editar un cliente (nombre, apodo, foto, estado). */
export function invalidateCustomers(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: qk.customers });
  void qc.invalidateQueries({ queryKey: qk.dashboard });
  // Los nombres aparecen en el diario y en los reportes.
  void qc.invalidateQueries({ queryKey: qk.operations });
  void qc.invalidateQueries({ queryKey: qk.reports });
}

/** Tras crear o editar un producto. */
export function invalidateProducts(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: qk.products });
  void qc.invalidateQueries({ queryKey: qk.reports });
}
