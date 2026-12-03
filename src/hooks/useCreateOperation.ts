import { useCallback, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/endpoints";
import { invalidateAfterOperation } from "../api/invalidate";
import type { CreateOperationRequest, OperationResult } from "../api/types";
import { newRequestId } from "../utils/credits";

type Payload = Omit<CreateOperationRequest, "clientRequestId">;

/**
 * Crea operaciones con idempotencia: el `clientRequestId` se genera al abrir el diálogo o
 * iniciar el carrito y se reutiliza en los reintentos mientras el contenido no cambie.
 * Si el contenido cambia (otro cliente, otras líneas) se genera uno nuevo para que el
 * servidor no devuelva una operación anterior distinta.
 */
export function useCreateOperation(opts: { onSuccess?: (op: OperationResult, payload: Payload) => void } = {}) {
  const qc = useQueryClient();
  const idRef = useRef<{ id: string; signature: string | null }>({ id: newRequestId(), signature: null });

  const m = useMutation({
    mutationFn: (p: { payload: Payload; clientRequestId: string }) =>
      api.createOperation({ clientRequestId: p.clientRequestId, ...p.payload }),
    onSuccess: (op, vars) => {
      invalidateAfterOperation(qc, { stock: vars.payload.lines.some((l) => l.productId !== undefined) });
      idRef.current = { id: newRequestId(), signature: null };
      opts.onSuccess?.(op, vars.payload);
    },
  });

  const submit = useCallback(
    (payload: Payload) => {
      if (m.isPending) return;
      const signature = JSON.stringify(payload);
      if (idRef.current.signature !== null && idRef.current.signature !== signature) {
        idRef.current = { id: newRequestId(), signature };
      } else {
        idRef.current.signature = signature;
      }
      m.mutate({ payload, clientRequestId: idRef.current.id });
    },
    [m],
  );

  /** Reinicia el identificador (al abrir un diálogo nuevo o vaciar el carrito). */
  const resetRequestId = useCallback(() => {
    idRef.current = { id: newRequestId(), signature: null };
  }, []);

  return { submit, resetRequestId, isPending: m.isPending, error: m.error, reset: m.reset };
}
