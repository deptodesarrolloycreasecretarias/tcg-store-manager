# Fase 8: punto de venta, inventario y caja

Mismas convenciones que las fases anteriores (ver [ARQUITECTURA.md](ARQUITECTURA.md) y [API_FASE2.md](API_FASE2.md)): JSON camelCase, errores `{error:{code,message}}` en español, importes con ≤ 2 decimales en la API y en centésimos (`*_c INTEGER`) en la BD, fechas ISO UTC, filtros `from`/`to` en fecha local.

**Dinero:** 1 crédito = 1 unidad de la moneda de la tienda (`currency` en Configuración → Tienda; MXN por defecto). El efectivo es el medio de pago principal; los créditos de tienda (saldo del cliente, fase 2) son un medio de pago opcional. Los puntos de ranking no son dinero y no intervienen.

Decisiones del dueño:
- "Pagar con puntos" = pagar con **créditos de tienda**.
- Cartas sueltas y artículos sin código: **línea libre** en la venta (descripción + precio), sin inventario por carta; en reportes se agrupan por su categoría (por defecto "Cartas sueltas").
- **Corte de caja por turno** (abrir con fondo, entradas/salidas, cerrar contando).
- **Costo opcional** de productos para ver la ganancia (solo ADMIN).

## A. Esquema (migración `0007_ventas.sql`)

```sql
-- Códigos de barras: un producto puede tener varios (EAN de distintas ediciones, código interno).
CREATE TABLE productos_codigos (
    codigo      TEXT PRIMARY KEY,               -- recortado; se comparan exactos
    producto_id INTEGER NOT NULL REFERENCES productos (id) ON DELETE CASCADE
);
CREATE INDEX idx_productos_codigos_producto ON productos_codigos (producto_id);
ALTER TABLE productos ADD COLUMN costo_c INTEGER;          -- costo unitario actual (opcional)
ALTER TABLE productos ADD COLUMN stock_minimo INTEGER;     -- alerta de existencias bajas (opcional)

CREATE TABLE caja_turnos (
    id           INTEGER PRIMARY KEY,
    abierta_por  INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    abierta_en   TEXT    NOT NULL,
    fondo_c      INTEGER NOT NULL CHECK (fondo_c >= 0),
    cerrada_por  INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    cerrada_en   TEXT,
    esperado_c   INTEGER,            -- fondo + movimientos, calculado al cerrar
    contado_c    INTEGER,
    nota_cierre  TEXT
);
-- Solo un turno abierto a la vez.
CREATE UNIQUE INDEX ux_caja_turno_abierto ON caja_turnos ((1)) WHERE cerrada_en IS NULL;

CREATE TABLE ventas (
    id                   INTEGER PRIMARY KEY,           -- también es el folio
    cliente_id           INTEGER REFERENCES clientes (id),   -- NULL = público general
    subtotal_c           INTEGER NOT NULL,              -- suma de líneas
    descuento_c          INTEGER NOT NULL DEFAULT 0,    -- descuento global (≥ 0)
    total_c              INTEGER NOT NULL CHECK (total_c >= 0),
    pago_efectivo_c      INTEGER NOT NULL DEFAULT 0,    -- parte cobrada en efectivo (sin cambio)
    pago_credito_c       INTEGER NOT NULL DEFAULT 0,    -- parte cobrada en créditos
    recibido_c           INTEGER,                       -- efectivo entregado por el cliente
    cambio_c             INTEGER NOT NULL DEFAULT 0,
    operacion_credito_id INTEGER REFERENCES operaciones (id),  -- COMPRA por la parte en créditos
    turno_id             INTEGER REFERENCES caja_turnos (id),
    estado               TEXT    NOT NULL DEFAULT 'COMPLETED' CHECK (estado IN ('COMPLETED', 'CANCELLED')),
    cancelada_en         TEXT,
    cancelada_por        INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    motivo_cancelacion   TEXT,
    nota                 TEXT,
    client_request_id    TEXT UNIQUE,
    usuario_id           INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    dispositivo          TEXT,
    creado_en            TEXT    NOT NULL,
    CHECK (pago_efectivo_c + pago_credito_c = total_c)
);
CREATE INDEX idx_ventas_fecha ON ventas (creado_en DESC);
CREATE INDEX idx_ventas_cliente ON ventas (cliente_id, creado_en DESC);

CREATE TABLE ventas_lineas (
    id                INTEGER PRIMARY KEY,
    venta_id          INTEGER NOT NULL REFERENCES ventas (id) ON DELETE CASCADE,
    producto_id       INTEGER REFERENCES productos (id),   -- NULL = línea libre
    descripcion       TEXT    NOT NULL,
    categoria         TEXT,                                -- copia de la del producto o la de la línea libre
    unidades          INTEGER NOT NULL CHECK (unidades >= 1),
    precio_unitario_c INTEGER NOT NULL CHECK (precio_unitario_c >= 0),
    total_c           INTEGER NOT NULL,                    -- unidades × precio
    costo_unitario_c  INTEGER                              -- copia del costo al vender (para la ganancia)
);
CREATE INDEX idx_ventas_lineas_venta ON ventas_lineas (venta_id);
CREATE INDEX idx_ventas_lineas_producto ON ventas_lineas (producto_id);

-- Kárdex: todo cambio de existencias de productos con control de stock.
CREATE TABLE inventario_movimientos (
    id               INTEGER PRIMARY KEY,
    producto_id      INTEGER NOT NULL REFERENCES productos (id),
    tipo             TEXT    NOT NULL CHECK (tipo IN ('ENTRADA', 'AJUSTE', 'VENTA', 'CANCELACION', 'COMPRA_CREDITO')),
    unidades         INTEGER NOT NULL,                 -- con signo
    stock_resultante INTEGER NOT NULL,
    costo_unitario_c INTEGER,                          -- en ENTRADA
    motivo           TEXT,                             -- obligatorio en AJUSTE
    venta_id         INTEGER REFERENCES ventas (id),
    usuario_id       INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    creado_en        TEXT    NOT NULL
);
CREATE INDEX idx_inv_mov_producto ON inventario_movimientos (producto_id, id DESC);

-- Movimientos de efectivo de la caja.
CREATE TABLE caja_movimientos (
    id             INTEGER PRIMARY KEY,
    turno_id       INTEGER REFERENCES caja_turnos (id),   -- NULL si no había caja abierta
    tipo           TEXT    NOT NULL CHECK (tipo IN ('VENTA', 'CANCELACION_VENTA', 'INSCRIPCION', 'DEVOLUCION_INSCRIPCION', 'RECARGA', 'INGRESO', 'RETIRO', 'GASTO')),
    monto_c        INTEGER NOT NULL,                       -- con signo: + entra, − sale
    descripcion    TEXT    NOT NULL,
    venta_id       INTEGER REFERENCES ventas (id),
    inscripcion_id INTEGER,                                -- sin FK: la inscripción puede borrarse
    operacion_id   INTEGER REFERENCES operaciones (id),
    usuario_id     INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    creado_en      TEXT    NOT NULL
);
CREATE INDEX idx_caja_mov_turno ON caja_movimientos (turno_id, id);
CREATE INDEX idx_caja_mov_fecha ON caja_movimientos (creado_en);
```
- `productos.stock` sigue siendo la existencia actual; cada cambio inserta en `inventario_movimientos` en la misma transacción.
- Si al migrar hay productos con `controlar_stock = 1`, se inserta un `AJUSTE` inicial con su stock y motivo "Existencia inicial".

## B. Productos e inventario

Tipos (se agregan a `Product`): `barcodes: string[]`, `cost: number | null` (**solo ADMIN**; para STAFF siempre `null`), `minStock: number | null`, `lowStock: boolean` (`trackStock && minStock !== null && stock <= minStock`).

| Método | Ruta | Permiso | Descripción |
|---|---|---|---|
| GET | `/api/products/by-code/{code}` | STAFF+ | Producto activo con ese código → `Product`; 404 `NOT_FOUND` si no existe |
| POST | `/api/products` | ADMIN | Acepta además `barcodes?`, `cost?`, `minStock?` |
| PATCH | `/api/products/{id}` | ADMIN | Igual; `barcodes` reemplaza la lista. `stockDelta` queda como ajuste con motivo "Ajuste" (compatibilidad) |
| GET | `/api/products?q=` | STAFF+ | `q` también encuentra por código exacto; nuevo filtro `lowStock=true` |
| POST | `/api/inventory/entries` | STAFF+ | Entrada de mercancía: `{ note?, lines: [{ productId, units (≥1), unitCost? }] }` → `{ movements: InventoryMovement[] }` (201). Solo productos con control de stock (422 si no). Si viene `unitCost` y el usuario es ADMIN, actualiza `productos.costo_c` al último costo; si es STAFF, `unitCost` se ignora |
| POST | `/api/inventory/adjustments` | ADMIN | `{ productId, newStock?, delta?, reason }` (uno de los dos; `reason` 3..200) → `InventoryMovement` |
| GET | `/api/inventory/movements?productId=&type=&from=&to=&limit=&offset=` | STAFF+ | `Page<InventoryMovement>` (con `productName`, `userName`) |
| GET | `/api/inventory/summary` | ADMIN | `{ products, units, costValue, saleValue, lowStock: Product[] }` (solo productos activos con control de stock; `costValue` ignora los que no tienen costo) |

- Códigos: se recortan; 1..64 caracteres; únicos entre todos los productos (409 `CONFLICT` con el nombre del producto que ya lo tiene).
- Existencias negativas: una venta que deja el stock < 0 se rechaza con 422 `INSUFFICIENT_STOCK` `{ productId, available }` salvo `allowNegativeStock: true` en la venta (el inventario físico manda; la UI pide confirmación).

## C. Ventas

```ts
type SaleLineInput =
  | { productId: number; units: number; unitPrice?: number }          // unitPrice opcional para cambiar el precio en esta venta
  | { description: string; unitPrice: number; units?: number; category?: string }; // línea libre (cartas sueltas…)
type CreateSale = {
  clientRequestId: string;           // idempotencia, como en las operaciones de crédito
  customerId?: number | null;        // null/ausente = público general
  lines: SaleLineInput[];            // 1..200
  discount?: number;                 // descuento global en $, 0..subtotal
  payment: { credits?: number; cash?: number; cashReceived?: number };
  allowNegativeStock?: boolean;
  note?: string;
};
type Sale = {
  id: number; folio: string;         // folio = "V-000123"
  customerId: number | null; customerName: string | null;   // null = "Público general"
  lines: { id: number; productId: number | null; description: string; category: string | null; units: number; unitPrice: number; total: number; unitCost: number | null /* solo ADMIN */ }[];
  subtotal: number; discount: number; total: number;
  paidCash: number; paidCredits: number; cashReceived: number | null; change: number;
  creditOperationId: number | null; balanceAfter: number | null;   // saldo del cliente tras la venta
  status: "COMPLETED" | "CANCELLED"; cancelledAt: string | null; cancelledBy: string | null; cancelReason: string | null;
  shiftId: number | null; userName: string | null; device: string | null; note: string | null; createdAt: string;
};
```

| Método | Ruta | Permiso | Descripción |
|---|---|---|---|
| POST | `/api/sales` | STAFF+ | `CreateSale` → `Sale` (201; 200 con la misma venta si el `clientRequestId` ya existía) |
| GET | `/api/sales?from=&to=&customerId=&status=&q=&limit=&offset=` | STAFF+ | `Page<Sale>` (más reciente primero). STAFF: solo las de hoy (como las operaciones). `q` busca folio, cliente o descripción de línea |
| GET | `/api/sales/{id}` | STAFF+ | `Sale` |
| POST | `/api/sales/{id}/cancel` | ADMIN | `{ reason }` (3..200) → `Sale`. Ver reglas |

Reglas:
- Líneas de producto: producto activo; precio = `unitPrice` si viene (≥ 0), si no el del catálogo; `descripcion` = nombre del producto; `categoria` = la del producto. Líneas libres: `description` 1..120, `unitPrice` > 0, `units` por defecto 1, `category` por defecto **"Cartas sueltas"** (máx. 40).
- `total = subtotal − discount`. `payment.credits + payment.cash` debe ser exactamente `total` (422 si no). `credits > 0` exige cliente (422 "La venta a público general solo se puede pagar en efectivo").
- Parte en créditos: se crea una operación `COMPRA` del cliente (fase 2: regla de saldo, `INSUFFICIENT_CREDITS` 422 con `required`/`available`, `allowNegativeBalance` de la configuración) con **una línea** "Venta V-000123" por el importe en créditos, `producto_id` NULL. El detalle de productos vive en `ventas_lineas`.
- Efectivo: `cashReceived` opcional (≥ `cash`); `change = cashReceived − cash`. Se inserta un `caja_movimientos` `VENTA` por `cash` (no por lo recibido) en el turno abierto (o `turno_id` NULL si no hay caja abierta).
- Stock: cada línea de producto con control de stock descuenta `units` e inserta `inventario_movimientos` `VENTA`. Se guarda `costo_unitario_c` = costo actual del producto.
- Todo en una transacción `BEGIN IMMEDIATE`.
- **Cancelar** (ADMIN, solo `COMPLETED`, 409 si ya está cancelada): revierte la operación `COMPRA` (reverso de la fase 2 con la razón), regresa el stock (`CANCELACION`), y si hubo efectivo inserta `CANCELACION_VENTA` por `−paidCash` en el turno abierto **actual** (o NULL). Marca `estado`, `cancelada_*`.
- La venta de la fase 2 (`POST /api/operations` tipo `COMPRA` con productos) sigue funcionando por compatibilidad; si descuenta stock, registra `COMPRA_CREDITO` en el kárdex. La UI deja de usarla para vender productos (ahora se vende desde el punto de venta).

## D. Caja

| Método | Ruta | Permiso | Descripción |
|---|---|---|---|
| GET | `/api/cash/current` | STAFF+ | `{ shift: CashShift \| null, unassigned: number }` — el turno abierto con su resumen; `unassigned` = efectivo registrado hoy sin turno |
| POST | `/api/cash/open` | STAFF+ | `{ openingFloat }` → `CashShift` (201). 409 si ya hay uno abierto |
| POST | `/api/cash/movements` | STAFF+ | `{ type: "INGRESO" \| "RETIRO" \| "GASTO", amount (> 0), description (3..120) }` → `CashMovement` (201). Requiere turno abierto (409). RETIRO/GASTO se guardan negativos |
| POST | `/api/cash/close` | STAFF+ | `{ counted, note? }` → `CashShift` cerrado con `expected`, `difference` |
| GET | `/api/cash/shifts?from=&to=&limit=&offset=` | STAFF+ (STAFF: los de hoy) | `Page<CashShift>` |
| GET | `/api/cash/shifts/{id}` | STAFF+ | `CashShift` con `movements: CashMovement[]` |

```ts
type CashShift = {
  id: number; openedAt: string; openedBy: string | null; openingFloat: number;
  closedAt: string | null; closedBy: string | null; counted: number | null; note: string | null;
  // Resumen (en vivo si está abierto, fijo si está cerrado):
  totals: { sales: number; cancellations: number; registrations: number; registrationRefunds: number; recharges: number; income: number; withdrawals: number; expenses: number };
  expected: number;             // openingFloat + suma de movimientos
  difference: number | null;    // counted − expected
  salesCount: number; creditSales: number;   // ventas del turno y lo cobrado en créditos (informativo, no es efectivo)
  movements?: CashMovement[];
};
type CashMovement = { id: number; shiftId: number | null; type: string; amount: number; description: string; saleId: number | null; registrationId: number | null; operationId: number | null; userName: string | null; createdAt: string };
```

Entradas automáticas de efectivo (con el turno abierto o NULL):
- Inscripción a torneo con `payment: "CASH"` → `INSCRIPCION` `+importe`; quitar esa inscripción → `DEVOLUCION_INSCRIPCION` `−importe`.
- Recarga de créditos (`POST /api/operations` tipo `RECARGA`) con nuevo campo `paidCash: boolean` (por defecto **true**) → `RECARGA` `+total`. Las recargas de cortesía/promoción se registran con `paidCash: false`. Las operaciones RECARGA guardan esta marca (columna `operaciones.pago_efectivo INTEGER NOT NULL DEFAULT 0` en la migración; las existentes quedan en 0). Revertir una RECARGA pagada en efectivo **no** saca efectivo automáticamente (el ADMIN registra un RETIRO si devolvió dinero) — la UI lo recuerda.

## E. Reportes y panel

- `GET /api/reports/sales?from=&to=` (ADMIN): `{ count, total, cash, credits, discount, cancelled: {count, total}, byDay: [{date, count, total, cash, credits}], byCategory: [{category, units, total, cost, profit}], byProduct: [{productId, name, category, units, total, cost, profit}] (top 50), byUser: [{userName, count, total}] }`. Solo ventas COMPLETED. `cost`/`profit` solo con líneas que tienen costo; `profit = total − cost` (de esas líneas) y se informa `linesWithoutCost`.
- `GET /api/reports/sales.csv?from=&to=` (ADMIN): una fila por línea de venta (BOM UTF-8 como el CSV de la fase 2): `fecha_local, folio, estado, cliente, descripcion, categoria, unidades, precio_unitario, total_linea, descuento_venta, pago_efectivo, pago_creditos, usuario`.
- `top-products` (fase 2) pasa a contar `ventas_lineas` COMPLETED con producto **más** los movimientos de `COMPRA` antiguos con `producto_id`.
- `GET /api/dashboard` agrega `today.sales: { count, total, cash, credits }` y `cash: { open: boolean, expected: number | null }`.

## F. Actividad y tiempo real

- Acciones: `SALE_CREATED`, `SALE_CANCELLED`, `INVENTORY_ENTRY`, `INVENTORY_ADJUSTED`, `CASH_OPENED`, `CASH_MOVEMENT`, `CASH_CLOSED`.
- Temas WebSocket: `sales`, `products` (stock), `cash`, `dashboard`, y `customers` cuando hay créditos.
- PANTALLA no accede a nada de esto. En LAN, STAFF puede vender (tablet/otra PC como caja).

## G. Frontend

- Menú: **Vender** (nuevo, icono de caja registradora, STAFF+) e **Inventario** (STAFF+). "Créditos" conserva Recarga, Diario y Reportes; la pestaña **Catálogo** se mueve a Inventario → Productos, y el modo "Compra" de la venta rápida se sustituye por un enlace a Vender.
- **Vender** (`/vender`), pensado para usarse con teclado y lector:
  - Buscador grande con foco permanente: escribir busca productos por nombre/código; **Enter con un código exacto agrega el producto**. Además un escucha global detecta el lector (ráfaga de teclas < 40 ms entre sí terminada en Enter) aunque el foco esté en otro lado (excepto en campos de texto distintos del buscador).
  - Código desconocido: aviso "Código 7501234567890 no registrado" con botón **Dar de alta** (ADMIN; abre el formulario de producto con el código ya puesto) o, para STAFF, **Vender como artículo libre**.
  - Botón **Artículo libre / carta suelta** (atajo F2): descripción, precio, unidades, categoría (por defecto "Cartas sueltas", con sugerencias de categorías ya usadas).
  - Rejilla de productos frecuentes/por categoría para tocar.
  - Ticket: líneas con +/−, cambiar precio (lápiz), quitar; descuento global; total grande.
  - Cliente: por defecto **Público general**; selector de cliente (muestra saldo). Con cliente: botones "Todo en créditos", "Todo en efectivo" y pago mixto (créditos + efectivo, se reparte automático: créditos hasta el saldo y el resto en efectivo, editable).
  - Efectivo: campo "Recibido" con botones rápidos ($50, $100, $200, $500, exacto) y **cambio** bien visible.
  - **Cobrar** (F12 / Ctrl+Enter). Al terminar: resumen con folio, cambio, saldo restante del cliente, botones **Imprimir ticket** (vista 80 mm con `window.print`) y **Nueva venta** (Enter).
  - Si no hay caja abierta, aviso no bloqueante "La caja está cerrada: el efectivo no entrará a ningún corte" con botón **Abrir caja**.
  - Stock insuficiente → diálogo "Solo hay N. ¿Vender de todos modos?".
- **Vender → Ventas**: historial (hoy por defecto; ADMIN puede cambiar el rango), búsqueda por folio/cliente, detalle con reimprimir y **Cancelar venta** (ADMIN, con motivo).
- **Vender → Caja**: abrir con fondo; resumen en vivo del turno (ventas, inscripciones, recargas, ingresos, retiros, gastos, esperado); registrar ingreso/retiro/gasto; **Cerrar caja** contando (con ayuda opcional por denominaciones: billetes 1000/500/200/100/50/20 y monedas 20/10/5/2/1/0.5) mostrando la diferencia; historial de cortes con detalle e impresión del corte.
- **Inventario**: pestañas **Productos** (el catálogo actual + códigos de barras —se pueden capturar con el lector—, costo y margen visibles solo para ADMIN, existencia mínima, filtro "Existencias bajas"), **Entradas** (capturar una entrada con el lector: cada escaneo suma 1 a la línea; costo opcional solo ADMIN), **Movimientos** (kárdex filtrable) y, para ADMIN, el resumen de valor del inventario.
- **Créditos → Recarga**: interruptor "Cobrada en efectivo" (activado por defecto).
- **Inicio**: tarjeta "Ventas de hoy" (total, efectivo, créditos) y estado de la caja.
- **Reportes** (Créditos → Reportes o nueva pestaña en Estadísticas, a criterio): ventas por día, por categoría y por producto, ganancia (ADMIN) y exportar CSV.
- **Cliente**: en su ficha, pestaña/listado de sus compras.
- Modo demo (`src/api/mock*.ts`, `VITE_MOCK_API=1`): mínimo necesario para que la app no se rompa en modo demo.

## H. Pruebas

- Rust (`src-tauri/tests/fase8.rs`): venta público general efectivo con cambio; venta con cliente mixta (saldo y operación COMPRA); créditos sin cliente → 422; suma de pagos ≠ total → 422; saldo insuficiente; idempotencia; stock y kárdex; stock insuficiente / `allowNegativeStock`; línea libre con categoría por defecto; cambio de precio; descuento; cancelar (reverso, stock, caja) y doble cancelación; permisos (STAFF no cancela, STAFF no ve costo, PANTALLA 403); caja: abrir/doble apertura/movimientos/cerrar con esperado y diferencia, inscripción CASH y su devolución entran a la caja, recarga `paidCash`; códigos únicos y `by-code`; entradas y ajustes; reportes de ventas y CSV; migración con productos existentes.
- E2E (`e2e/tests/07-fase8.spec.ts`): abrir caja; vender a público general escaneando (simular lector con `keyboard.type` rápido + Enter), con artículo libre y cambio; vender a cliente mixto; código desconocido → alta; cancelar venta (ADMIN); cerrar caja con diferencia; entrada de inventario; recarga en efectivo en la caja.

## Decisiones de implementación (frontend)

- **`InventoryMovement`**: `{ id, productId, productName, type, units, stockAfter, unitCost, reason, saleId, userName, createdAt }` (confirmado por el backend).
- `INSUFFICIENT_CREDITS` en ventas: se acepta tanto `balance` (fase 2) como `available` para mostrar el saldo.
- **Rutas y menú:** `/vender` (Vender), `/vender/ventas`, `/vender/caja`; `/inventario/productos|entradas|movimientos|resumen` (Resumen solo ADMIN). Menú: "Vender" (icono de caja registradora) antes de "Créditos" e "Inventario" después. Créditos queda con `/creditos/recarga`, `/creditos/diario` y `/creditos/reportes`; `/creditos/catalogo` redirige a `/inventario/productos` y `/creditos/cobro?cliente=N` a `/vender?cliente=N` (`?modo=recargar` → `/creditos/recarga`). El botón "Cobrar" de la ficha del cliente y de Ctrl+K pasa a "Vender" (abre `/vender?cliente=N`).
- **Reporte de ventas:** nueva pestaña **Estadísticas → Ventas** (`/estadisticas/ventas`, solo ADMIN) con KPIs, ventas por día (efectivo/créditos apilados), por categoría, por usuario, top de productos, ganancia y "Exportar CSV". Créditos → Reportes tiene un botón "Reporte de ventas" que lleva ahí.
- **Lector de códigos** (`hooks/useBarcodeScanner.ts`): escucha global en fase de captura; ráfaga con < 40 ms entre teclas y ≥ 3 caracteres; el Enter final se acepta hasta 80 ms después del último carácter y se consume (no activa el botón con foco). Se ignora si el foco está en un campo de texto o dentro de un diálogo. Se usa en Vender, Inventario → Entradas (cada lectura suma 1) e Inventario → Productos (con el foco fuera de un campo: abre el producto o, si no existe y es ADMIN, "Nuevo producto" con el código puesto).
- **Vender:** el buscador tiene el foco; cualquier tecla escrita fuera de un campo de texto se manda al buscador (así el lector funciona aunque el foco esté en un botón). Enter en el buscador: código exacto de un producto cargado → lo agrega; solo dígitos (≥ 4) o sin coincidencias por nombre → `GET /api/products/by-code`; si no, agrega el primer resultado por nombre. Atajos: F2 artículo libre, F12 o Ctrl+Enter cobrar, Enter en "Recibido" cobra, Enter (fuera de un botón) tras cobrar = Nueva venta; un escaneo tras cobrar inicia una venta nueva con ese producto.
- Pago con cliente: por defecto **Mixto** (créditos hasta el saldo y el resto en efectivo, editable en "Créditos a usar"); botones "Todo en créditos" / "Mixto" / "Todo en efectivo". `cashReceived` solo se manda si se escribió "Recibido" y hay parte en efectivo. `unitPrice` solo se manda si el precio de la línea difiere del catálogo.
- Código desconocido: "Código X no registrado" con **Dar de alta** (ADMIN; abre el formulario con el código y, al crearlo, lo agrega al ticket) y **Vender como artículo libre** (ADMIN y STAFF; descripción "Artículo X", categoría "Otros").
- "Frecuentes" de la rejilla y las categorías usadas en líneas libres se guardan en `localStorage` del equipo (no hay endpoint).
- **Impresión:** ticket y corte en 80 mm con `window.print()`; mientras se imprime se inyecta `@page { size: 80mm auto }`. El corte se imprime también desde el historial (pide `GET /api/cash/shifts/{id}` para traer los movimientos).
- **Caja:** "Contar por denominación" (billetes 1000/500/200/100/50/20 y monedas 20/10/5/2/1/0.5) suma el contado; la diferencia se muestra como "Sobrante"/"Faltante". Los `totals` se muestran con su signo.
- Las operaciones COMPRA de una venta ("Venta V-…") muestran el botón de revertir deshabilitado con la indicación de cancelar la venta.
- Recarga: interruptor "Cobrada en efectivo" (activado) en Créditos → Recarga y en el diálogo "Recargar" de la ficha; al revertir una RECARGA con `paidCash !== false` se recuerda registrar un RETIRO.
- Nombres accesibles para E2E: botones "Cobrar $N" (o "Cobrar" con el ticket vacío), "Artículo libre / carta suelta", "Agregar" (en el diálogo), "Dar de alta", "Vender como artículo libre", "Todo en créditos", "Mixto", "Todo en efectivo", "$50"/"$100"/"$200"/"$500"/"Exacto", "Imprimir ticket", "Nueva venta", "Abrir caja", "Cerrar caja", "Ingreso", "Retiro", "Gasto", "Registrar", "Imprimir corte", "Cancelar venta" (en el detalle y para confirmar; el detalle se cierra con "Cerrar"), "Vender de todos modos", "Registrar entrada", "Nuevo producto", "Crear producto", "Ajustar existencia", "Guardar ajuste", "Exportar CSV"; campos "Buscar producto", "Cliente", "Descuento", "Créditos a usar", "Recibido", "Fondo inicial", "Efectivo contado", "Monto", "Descripción", "Precio", "Unidades", "Categoría", "Motivo", "Código de barras", "Costo (opcional)", "Existencia mínima", "Escanear código"; interruptores "Cobrada en efectivo" y "Contar por denominación"; líneas del ticket con rol `listitem` y nombre = descripción (botones "Agregar uno", "Quitar uno", "Cambiar precio", "Quitar").

## Decisiones de implementación (backend)

- **`InventoryMovement`**: `{ id, productId, productName, type, units, stockAfter, unitCost, reason, saleId, userName, createdAt }` (coincide con lo que espera el frontend). `units` con signo; `unitCost` solo para ADMIN (STAFF recibe `null`); `reason` es el `motivo` (en ENTRADA guarda la `note` de la entrada; en VENTA/CANCELACION el folio; en COMPRA_CREDITO "Operación N" / "Reverso de la operación N").
- `POST /api/inventory/adjustments` responde **201** con el movimiento. Un ajuste que no cambia la existencia (`delta: 0` o `newStock` igual al actual) → 422. Enviar ambos o ninguno de `newStock`/`delta` → 422.
- `POST /api/inventory/entries`: un producto inexistente o sin control de stock → 422 (no 404). Con costo (ADMIN) el movimiento guarda `costo_unitario_c` y se actualiza `productos.costo_c`.
- `GET /api/inventory/summary`: `units`, `costValue` y `saleValue` ignoran existencias negativas (cuentan como 0). `lowStock` viene ordenado del más faltante al menos.
- **Kárdex al editar productos:** crear un producto con control de stock y `stock ≠ 0` inserta un `AJUSTE` "Existencia inicial"; en `PATCH`, todo cambio de stock (`stock` o `stockDelta`) inserta un `AJUSTE` con motivo "Ajuste" (o "Existencia inicial" si en ese PATCH se activa el control de stock).
- **Códigos de barras:** máximo 20 por producto; los duplicados dentro de la misma lista se ignoran (no es error). El 409 incluye además `productId` y `productName` del dueño del código. `q` encuentra por código **exacto** (no por fragmento) además de la búsqueda por nombre/categoría. `by-code` responde 404 con el mensaje "Código X no registrado" (también si el producto está desactivado).
- `cost` acepta 0 (≥ 0); en `PATCH`, `cost: null` y `minStock: null` los quitan. `minStock` 0..1 000 000.
- **Ventas:**
  - Si una línea trae `productId`, es línea de producto (se ignoran `description`/`category`). Unidades 1..10 000 (por defecto 1). En línea de producto `unitPrice` puede ser 0 (regalo), no negativo.
  - `payment` es opcional (equivale a todo en 0, válido solo si el total es 0). `cashReceived` debe ser ≥ `cash`; si no viene, `cashReceived = null` y `change = 0`.
  - El stock se valida sumando las unidades de todas las líneas del mismo producto. `INSUFFICIENT_STOCK` (422) trae `productId` y `available` (existencia actual, puede ser negativa).
  - Idempotencia: el mismo `clientRequestId` con otro `customerId` → 409. Los `clientRequestId` de ventas y de operaciones son espacios independientes. La operación COMPRA de la venta no lleva `client_request_id` y guarda la `note` de la venta.
  - `balanceAfter`: saldo del cliente tras la operación COMPRA de la venta; si se pagó todo en efectivo, el saldo que tenía al momento de la venta; `null` para público general.
  - `GET /api/sales`: STAFF solo ve las de hoy **salvo cuando filtra por `customerId`** (historial en la ficha del cliente, igual que `/api/customers/{id}/operations`). `q` busca: folio (`V-000123`, `v123` o `123` → id exacto), cliente (nombre/apodo/teléfono, sin acentos) o texto de una línea (LIKE). `status` inválido → 422.
  - La operación COMPRA de una venta **no se puede revertir** con `POST /api/operations/{id}/reverse` (409 "…cancela la venta"); se revierte cancelando la venta. Al cancelar, si la operación ya estaba revertida (datos antiguos) no se revierte dos veces.
- **Fase 2 (compatibilidad):** `POST /api/operations` tipo COMPRA con productos registra `COMPRA_CREDITO` (unidades negativas) y su reverso registra `COMPRA_CREDITO` con unidades positivas.
- **Recargas:** `Operation` agrega el campo `paidCash: boolean` (de `operaciones.pago_efectivo`). `paidCash` solo aplica a RECARGA (en otros tipos se ignora). La descripción del movimiento de caja es "Recarga: {cliente}".
- **Caja:**
  - `totals` llevan **signo** igual que los movimientos: `cancellations`, `registrationRefunds`, `withdrawals` y `expenses` son ≤ 0, de modo que `expected = openingFloat + suma de totals`.
  - `salesCount`/`creditSales` cuentan solo ventas COMPLETED del turno (una venta cancelada deja de contar en su turno original; su `CANCELACION_VENTA` cae en el turno abierto al cancelar).
  - En `GET /api/cash/shifts` no viene `movements` (la propiedad se omite); solo en `GET /api/cash/shifts/{id}` (orden cronológico).
  - El turno lo puede cerrar cualquier STAFF+ (no solo quien lo abrió). `counted` ≥ 0; `note` ≤ 200. `openingFloat` ≥ 0. Movimiento manual: `description` 3..120, `amount` > 0.
  - `unassigned` = suma (con signo) de movimientos de hoy sin turno.
  - Cancelar un torneo **no** devuelve automáticamente el efectivo de las inscripciones CASH (solo quitar la inscripción antes de iniciar genera `DEVOLUCION_INSCRIPCION`); si se devolvió dinero, se registra un RETIRO.
- **Reportes:** `GET /api/reports/sales` agrega `from`, `to` y `linesWithoutCost`. `byCategory`/`byProduct` usan el total de las líneas (antes del descuento global; el `total` general sí es después del descuento). Las líneas sin categoría se agrupan como "Sin categoría". `byCategory` ordenado por total desc (empate: nombre); `byProduct` por total desc (top 50); `byUser` por total desc (`userName` puede ser `null` si el usuario se borró). `cancelled.total` es el total de las ventas canceladas del rango. El CSV incluye también las líneas de ventas canceladas (columna `estado`); `cliente` = "Público general" si no hay cliente; nombre de archivo `ventas_AAAAMMDD_AAAAMMDD.csv`.
- **Dashboard:** `cash.expected` es el esperado en vivo del turno abierto (`null` si no hay).
- **Temas WebSocket:** `POST /api/sales…` → `sales, products, cash, dashboard, customers, credits` (siempre, aunque no haya créditos); `/api/inventory/…` → `products, dashboard`; `/api/cash/…` → `cash, dashboard`; `/api/products…` agrega `products`; `/api/operations…` agrega `cash` y `products`; inscripciones de torneo (`…/registrations…`) agregan `cash`.
- **Migración:** el `AJUSTE` inicial se inserta también para productos con control de stock y `stock` NULL (0 unidades), con `usuario_id` NULL.

## Integración

- **Cancelar un torneo** también registra `DEVOLUCION_INSCRIPCION` en la caja por cada inscripción pagada en efectivo (igual que quitar una inscripción); `POST /api/tournaments/{id}/cancel` publica además el tema `cash`. Prueba: `cancelar_torneo_devuelve_efectivo_de_inscripciones`.
- E2E: `e2e/tests/07-fase8.spec.ts`; las pruebas de la venta rápida de la fase 2 se reescribieron contra el punto de venta.
- Manual de la tienda: sección 5 reescrita (Vender, Caja, Inventario, Créditos, Reportes de ventas).
