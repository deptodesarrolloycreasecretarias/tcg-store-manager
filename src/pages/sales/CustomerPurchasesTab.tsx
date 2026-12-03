// Fase 8: compras (ventas del punto de venta) de un cliente, en su ficha.
import { useState } from "react";
import { Card, Stack, Typography } from "@mui/material";
import { SaleDetailDialog, SalesTable } from "./SalesHistoryTab";

export function CustomerPurchasesTab({ customerId }: { customerId: number }) {
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const limit = 20;
  return (
    <Card>
      <Stack direction="row" spacing={1.5} alignItems="center" sx={{ p: 2.5, pb: 1.5 }}>
        <Typography variant="h6" sx={{ flex: 1 }}>
          Compras
        </Typography>
      </Stack>
      <SalesTable
        params={{ customerId, limit, offset: page * limit }}
        page={page}
        onPage={setPage}
        onOpen={setSelected}
        hideCustomer
        emptyText="Este cliente aún no tiene compras"
      />
      {selected !== null && <SaleDetailDialog id={selected} onClose={() => setSelected(null)} />}
    </Card>
  );
}
