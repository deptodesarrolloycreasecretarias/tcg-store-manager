import { useMutation, useQueryClient } from "@tanstack/react-query";
import { errorMessage } from "../../api/client";
import { applyDetail, type TournamentDetail } from "../../api/tournaments";
import { useToast } from "../../components/Toast";

/**
 * Mutación que devuelve el TournamentDetail: lo guarda en la caché e invalida lo derivado.
 * `money` invalida además saldos, diario y reportes (cobros, devoluciones, premios).
 */
export function useDetailMutation<V = void>(
  fn: (v: V) => Promise<TournamentDetail>,
  opts: { money?: boolean; success?: string | ((d: TournamentDetail, v: V) => string | null); onSuccess?: (d: TournamentDetail, v: V) => void; silentError?: boolean } = {},
) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: (d, v) => {
      applyDetail(qc, d, { money: opts.money, history: true });
      const msg = typeof opts.success === "function" ? opts.success(d, v) : opts.success;
      if (msg) toast({ message: msg });
      opts.onSuccess?.(d, v);
    },
    onError: (e) => {
      if (!opts.silentError) toast({ severity: "error", message: errorMessage(e) });
    },
  });
}
