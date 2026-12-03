# TCG Store Manager: contrato de la fase 2 (clientes, créditos, catálogo y reportes)

Este documento amplía [ARQUITECTURA.md](ARQUITECTURA.md). Se mantienen todas sus convenciones: prefijo `/api`, JSON en camelCase, errores `{error:{code,message}}` en español, fechas ISO UTC y Bearer token.

## Reglas generales

### Cantidades de créditos
- En la API son `number` con **máximo 2 decimales** (p. ej. `150`, `12.5`).
- En la BD se guardan como **INTEGER en centésimos** (`cantidad_c`) para no tener errores de redondeo: 12.5 → 1250.
- El backend rechaza más de 2 decimales con 422 `VALIDATION`.
- 1 crédito = 1 unidad de la moneda de la tienda (`currency` en la configuración, MXN por defecto; fase 8). El frontend muestra los saldos de créditos como "150 cr" y el dinero en efectivo como "$150".

### Zona horaria de los filtros
Los parámetros `from` y `to` son fechas locales `YYYY-MM-DD`, ambas inclusivas. Se interpretan en la **zona horaria de la PC principal** (`chrono::Local`) y se convierten a rangos UTC.

### Búsqueda
La búsqueda no distingue mayúsculas **ni acentos**: "jose" encuentra "José".
- Cada cliente y cada producto tiene una columna `busqueda`, calculada en Rust cada vez que se crea o edita: minúsculas, sin acentos y con espacios normalizados.
- En los clientes, `busqueda` junta nombre, apodo, teléfono (solo dígitos), correo e IDs oficiales.
- Se busca con `LIKE '%' || ? || '%'` sobre ese valor normalizado. El término también se normaliza.

### Permisos

| Acción | ADMIN | STAFF |
|---|---|---|
| Ver, crear y editar clientes (incluida la foto y los IDs oficiales) | ✔ | ✔ |
| Desactivar o reactivar clientes | ✔ | — |
| Ver saldo y movimientos de un cliente | ✔ | ✔ |
| Operaciones `RECARGA` y `COMPRA` | ✔ | ✔ |
| Operaciones `AJUSTE` y `PREMIO` | ✔ | — |
| Revertir operaciones | ✔ | — |
| Ver el catálogo de productos | ✔ | ✔ |
| Crear y editar productos | ✔ | — |
| Diario de operaciones (todas) | ✔ | Solo las del día actual |
| Reportes y exportar CSV | ✔ | — |

---

## Esquema SQL (migración `0002_clientes_creditos.sql`)

```sql
CREATE TABLE clientes (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL,                       -- 1..80
  apodo TEXT COLLATE NOCASE,                  -- 1..40, opcional; único entre todos los clientes si no es NULL
  telefono TEXT, email TEXT, cumpleanos TEXT, -- cumpleanos: 'YYYY-MM-DD'
  notas TEXT,                                 -- hasta 2000
  activo INTEGER NOT NULL DEFAULT 1,
  busqueda TEXT NOT NULL,
  creado_en TEXT NOT NULL, actualizado_en TEXT NOT NULL
);
CREATE UNIQUE INDEX ux_clientes_apodo ON clientes(apodo) WHERE apodo IS NOT NULL;

CREATE TABLE clientes_fotos (                 -- en la BD, para que los respaldos las incluyan
  cliente_id INTEGER PRIMARY KEY REFERENCES clientes(id) ON DELETE CASCADE,
  mime TEXT NOT NULL, datos BLOB NOT NULL, actualizado_en TEXT NOT NULL
);

CREATE TABLE clientes_ids_oficiales (
  cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  juego_id INTEGER NOT NULL REFERENCES juegos(id),
  id_oficial TEXT NOT NULL,
  PRIMARY KEY (cliente_id, juego_id)
);

CREATE TABLE productos (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL,                       -- 1..80
  categoria TEXT,                             -- texto libre: "Sobres", "Cajas", "Accesorios", "Bebidas"
  juego_id INTEGER REFERENCES juegos(id),     -- opcional
  precio_c INTEGER NOT NULL CHECK (precio_c > 0),
  controlar_stock INTEGER NOT NULL DEFAULT 0,
  stock INTEGER,                              -- solo si controlar_stock; puede quedar negativo (se avisa, no se bloquea)
  activo INTEGER NOT NULL DEFAULT 1,
  busqueda TEXT NOT NULL,
  creado_en TEXT NOT NULL, actualizado_en TEXT NOT NULL
);

CREATE TABLE operaciones (                    -- encabezado: un cobro con varios productos = 1 operación
  id INTEGER PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('RECARGA','COMPRA','INSCRIPCION','PREMIO','AJUSTE','REVERSO')),
  total_c INTEGER NOT NULL,                   -- suma con signo de sus líneas
  nota TEXT,
  revierte_a INTEGER REFERENCES operaciones(id),   -- solo en REVERSO
  revertida_por INTEGER REFERENCES operaciones(id),
  torneo_id INTEGER,                          -- reservado para la fase 4 (sin FK todavía)
  client_request_id TEXT UNIQUE,              -- idempotencia (evita doble cobro por doble clic)
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  dispositivo TEXT,
  creado_en TEXT NOT NULL
);
CREATE INDEX idx_operaciones_cliente ON operaciones(cliente_id, creado_en DESC);
CREATE INDEX idx_operaciones_fecha ON operaciones(creado_en DESC);

CREATE TABLE movimientos_credito (            -- líneas: el saldo = SUM(cantidad_c) por cliente
  id INTEGER PRIMARY KEY,
  operacion_id INTEGER NOT NULL REFERENCES operaciones(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  tipo TEXT NOT NULL,                         -- igual que el de su operación
  descripcion TEXT NOT NULL,                  -- 1..120
  producto_id INTEGER REFERENCES productos(id),
  unidades INTEGER NOT NULL DEFAULT 1 CHECK (unidades >= 1),
  precio_unitario_c INTEGER NOT NULL,         -- siempre positivo
  cantidad_c INTEGER NOT NULL,                -- con signo: unidades × precio, negativo si resta
  creado_en TEXT NOT NULL
);
CREATE INDEX idx_movimientos_cliente ON movimientos_credito(cliente_id, creado_en DESC);
CREATE INDEX idx_movimientos_producto ON movimientos_credito(producto_id);
```

- **El saldo nunca se guarda:** siempre es `SUM(cantidad_c)`. Para los listados, conviene una vista o subconsulta agregada.
- **Las operaciones y sus líneas nunca se editan ni se borran.**

## Tipos (TypeScript)

```ts
type CustomerSummary = {
  id: number; name: string; nickname: string | null; phone: string | null;
  active: boolean; balance: number; hasPhoto: boolean; photoVersion: string | null; // photoVersion = actualizado_en de la foto (para cache-busting)
  lastActivityAt: string | null;   // fecha de su última operación
};
type Customer = CustomerSummary & {
  email: string | null; birthday: string | null; notes: string | null;
  officialIds: { gameId: number; gameName: string; officialId: string }[];
  createdAt: string; updatedAt: string;
  stats: { operations: number; totalRecharged: number; totalSpent: number };
};
type Product = {
  id: number; name: string; category: string | null; gameId: number | null;
  price: number; trackStock: boolean; stock: number | null; active: boolean;
  createdAt: string; updatedAt: string;
};
type OperationType = "RECARGA" | "COMPRA" | "INSCRIPCION" | "PREMIO" | "AJUSTE" | "REVERSO";
type MovementLine = {
  id: number; description: string; productId: number | null;
  units: number; unitPrice: number; amount: number;  // amount con signo
};
type Operation = {
  id: number; customerId: number; customerName: string; customerNickname: string | null;
  type: OperationType; total: number; note: string | null;
  reversesId: number | null; reversedById: number | null;
  userId: number | null; userName: string | null;
  createdAt: string; lines: MovementLine[];
  balanceAfter: number;  // saldo del cliente justo después de esta operación
};
type Page<T> = { items: T[]; total: number };
```

## Endpoints

### Clientes
| Método | Ruta | Permiso | Descripción |
|---|---|---|---|
| GET | `/api/customers?q=&status=active\|inactive\|all&sort=name\|balance\|recent&limit=50&offset=0` | STAFF+ | `Page<CustomerSummary>`. Por defecto `status=active`, `sort=name` (apodo o, si no tiene, nombre) |
| POST | `/api/customers` | STAFF+ | Body `{ name, nickname?, phone?, email?, birthday?, notes?, officialIds?: [{gameId, officialId}] }` → `Customer` (201) |
| GET | `/api/customers/{id}` | STAFF+ | `Customer` |
| PATCH | `/api/customers/{id}` | STAFF+ (`active` solo ADMIN) | Campos opcionales. `null` borra los campos opcionales. `officialIds`, si viene, reemplaza la lista completa → `Customer` |
| PUT | `/api/customers/{id}/photo` | STAFF+ | Cuerpo binario con `Content-Type: image/jpeg\|image/png\|image/webp`, máx. 1 MB. El frontend ya la recorta y reduce a 512×512. → `Customer` |
| GET | `/api/customers/{id}/photo` | STAFF+ | La imagen con su `Content-Type` y `Cache-Control: private, max-age=31536000`. 404 si no tiene. El frontend la pide con fetch y Bearer y la muestra con un object URL |
| DELETE | `/api/customers/{id}/photo` | STAFF+ | 204 |
| GET | `/api/customers/{id}/operations?from=&to=&type=&limit=50&offset=0` | STAFF+ | `Page<Operation> & { balance: number }`, de la más reciente a la más antigua |

Validaciones:
- Apodo duplicado: 409 `CONFLICT`, "El apodo ya está en uso por otro cliente".
- Teléfono: se guarda como lo escribe el usuario y en `busqueda` van solo sus dígitos.
- `birthday`: debe ser una fecha válida `YYYY-MM-DD`.
- `officialIds`: un ID por juego; `gameId` debe existir.

### Operaciones de crédito
| Método | Ruta | Permiso | Descripción |
|---|---|---|---|
| POST | `/api/operations` | Según tipo | Crea una operación (ver body) → `Operation` (201). Si ya existía otra con el mismo `clientRequestId`, devuelve esa misma operación (200) sin duplicar |
| GET | `/api/operations?from=&to=&type=&customerId=&userId=&limit=50&offset=0` | STAFF+ | `Page<Operation>`. El STAFF solo recibe las de hoy: si pide otro rango, se limita a hoy |
| GET | `/api/operations/{id}` | STAFF+ | `Operation` |
| POST | `/api/operations/{id}/reverse` | ADMIN | Body `{ reason }` (obligatorio, 3..200). Crea un `REVERSO` con las líneas en signo contrario y marca `revertida_por`. No se puede revertir un REVERSO ni una operación ya revertida (409). → `Operation` (el REVERSO) |

Body de `POST /api/operations`:
```ts
{
  clientRequestId: string;        // UUID generado por el frontend al abrir el diálogo
  customerId: number;
  type: "RECARGA" | "COMPRA" | "AJUSTE" | "PREMIO";
  note?: string;                  // hasta 200; obligatoria en AJUSTE (mín. 3)
  lines: {                        // 1..50 líneas
    productId?: number;           // si viene, description y unitPrice son opcionales (se toman del producto)
    description?: string;
    units?: number;               // entero ≥ 1, por defecto 1
    unitPrice?: number;           // > 0 con 2 decimales máx. En AJUSTE puede ser negativo (≠ 0)
  }[];
}
```

Reglas de signo:
- `RECARGA` y `PREMIO` suman.
- `COMPRA` resta.
- `AJUSTE` usa el signo de `unitPrice`.
- `INSCRIPCION` resta. No se puede crear por este endpoint: lo creará el módulo de torneos en la fase 4.

Validaciones:
- Cliente inactivo: 422 "El cliente está desactivado".
- **Saldo insuficiente** (si `allowNegativeBalance` es false y el saldo resultante queda < 0): 422 con código **`INSUFFICIENT_CREDITS`** y `"balance"` y `"required"` dentro del objeto de error.
- Producto inactivo o inexistente: 422.
- `productId` en una RECARGA no tiene sentido: 422.
- Cada operación se registra en una **transacción** (`BEGIN IMMEDIATE`) para que dos cobros simultáneos no dejen el saldo negativo.

Stock:
- Una COMPRA con productos que tienen `controlar_stock` descuenta `unidades` del stock; un REVERSO lo devuelve.
- El stock puede quedar negativo. La respuesta de la operación incluye `warnings: string[]` (p. ej. "Quedan -1 de Booster BT-20"). El campo es opcional y está presente en todas las respuestas de `POST /api/operations`.

### Productos
| Método | Ruta | Permiso | Descripción |
|---|---|---|---|
| GET | `/api/products?q=&status=active\|inactive\|all&category=&gameId=` | STAFF+ | `Product[]`, ordenados por categoría y nombre. Un catálogo de tienda pequeña cabe completo, así que no se pagina |
| GET | `/api/products/categories` | STAFF+ | `string[]`, las categorías en uso |
| POST | `/api/products` | ADMIN | `{ name, category?, gameId?, price, trackStock?, stock? }` → `Product` (201) |
| PATCH | `/api/products/{id}` | ADMIN | Campos opcionales, incluidos `active` y `stockDelta` (entero que se suma al stock, para registrar entradas de inventario) → `Product` |

### Reportes (ADMIN)
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/reports/credits?from=&to=` | Ver tipo `CreditReport` |
| GET | `/api/reports/top-products?from=&to=&limit=10` | `[{ productId, name, category, units, total }]`, ordenado por unidades |
| GET | `/api/reports/top-balances?limit=10` | `CustomerSummary[]` con mayor saldo |
| GET | `/api/reports/operations.csv?from=&to=` | CSV en UTF-8 **con BOM** (para que Excel muestre bien los acentos), separado por comas, una fila por línea de movimiento. Columnas: `fecha_local, operacion_id, tipo, cliente, apodo, descripcion, unidades, precio_unitario, cantidad, nota, usuario, revertida`. Responde con `Content-Disposition: attachment; filename="movimientos_YYYYMMDD_YYYYMMDD.csv"` |

```ts
type CreditReport = {
  from: string; to: string;
  issued: number;       // suma positiva: RECARGA + PREMIO + AJUSTE positivos
  consumed: number;     // valor absoluto: COMPRA + INSCRIPCION + AJUSTE negativos
  reversed: number;     // suma de los REVERSO, con signo
  net: number;          // issued - consumed + reversed
  outstanding: number;  // saldo total actual de todos los clientes (no depende del rango)
  operations: number;   // número de operaciones en el rango (sin REVERSO)
  activeCustomers: number; // clientes distintos con operaciones en el rango
  byType: { type: OperationType; count: number; total: number }[];
  byDay: { date: string; issued: number; consumed: number }[]; // un elemento por día del rango, en fecha local, con ceros si no hubo movimiento
};
```

### Inicio (resumen del día, STAFF+)
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/dashboard` | `{ today: { recharged, spent, operations, newCustomers }, customers: { active, withBalance }, recentOperations: Operation[] (últimas 8) }` |

### Configuración (se agrega a `Settings`)
- `allowNegativeBalance: boolean`, por defecto `false`.

### Actividad (nuevas acciones)
`CUSTOMER_CREATED`, `CUSTOMER_UPDATED`, `CUSTOMER_DEACTIVATED`, `CUSTOMER_REACTIVATED`, `OPERATION_CREATED` (detalle: id, tipo, cliente, total), `OPERATION_REVERSED`, `PRODUCT_CREATED`, `PRODUCT_UPDATED`.

---

## Pantallas (frontend)

1. **Clientes** (`#/clientes`)
   - Buscador grande con foco automático. El atajo `/` lo enfoca.
   - Lista o tabla con avatar (foto o iniciales con un color derivado del id), apodo, nombre, teléfono, **chip de saldo** y fecha de la última actividad.
   - Filtro activos / inactivos / todos y orden por nombre, saldo o reciente. Paginación o scroll infinito.
   - Botón **Nuevo cliente:** un diálogo rápido con nombre, apodo y teléfono, más un "Más datos" desplegable con correo, cumpleaños, notas e IDs oficiales por juego.
2. **Ficha del cliente** (`#/clientes/:id`)
   - Encabezado con foto (subir o cambiar con recorte cuadrado; se reduce a 512 px en canvas antes de subir), nombre, apodo, teléfono e IDs oficiales como chips con el color de cada juego.
   - **Saldo grande** y botones **Recargar**, **Cobrar** y (solo ADMIN) **Ajustar** y **Premio**.
   - Pestañas:
     - **Movimientos:** tabla de operaciones; cada fila se expande para ver sus líneas, muestra el saldo después de la operación y tiene "Revertir" (ADMIN, pide motivo). Filtros por fecha y tipo.
     - **Datos:** formulario de edición, con desactivar o reactivar si es ADMIN.
     - **Torneos:** "Próximamente".
3. **Créditos** (`#/creditos`), con pestañas:
   - **Cobro rápido** (pantalla tipo punto de venta, a lo ancho):
     - A la izquierda, el selector de cliente con autocompletado; muestra la foto, el saldo y un botón "Nuevo cliente".
     - Al centro, la cuadrícula del catálogo: búsqueda, filtros por categoría o juego y tarjetas grandes y tocables con nombre y precio.
     - A la derecha, el **carrito** con líneas, botones + y −, quitar, "Línea libre" (descripción + cantidad), el total, el saldo actual → el saldo después (en rojo si no alcanza) y el botón **Cobrar**.
     - Interruptor de modo **Cobrar / Recargar**. En Recargar no hay catálogo: montos rápidos (50, 100, 200, 500 y otro) y una nota.
     - Al confirmar, un toast de éxito con "Ver ficha", el carrito se limpia y se avisa si hubo `warnings` de stock.
     - Debe poder usarse solo con el teclado: Enter confirma.
   - **Diario:** todas las operaciones con filtros (fechas, tipo, cliente, usuario), expandibles, y revertir si es ADMIN.
   - **Catálogo** (solo ADMIN para editar): tabla de productos con crear o editar en un diálogo (nombre, categoría con autocompletado de las existentes, juego, precio, controlar stock, stock), activar o desactivar y "Entrada de inventario" (`stockDelta`).
   - **Reportes** (ADMIN):
     - Rango de fechas con atajos: hoy, esta semana, este mes, mes anterior.
     - Tarjetas de KPI (emitidos, consumidos, neto, saldo en circulación, operaciones, clientes activos).
     - Gráfica por día (emitidos frente a consumidos), top de productos, top de saldos y botón **Exportar CSV**.
4. **Inicio:** habilitar Clientes y Créditos en la navegación. Agregar accesos rápidos (**Cobrar**, **Recargar**, **Nuevo cliente**), un resumen del día desde `/api/dashboard` y las últimas operaciones.
5. **Búsqueda global** con `Ctrl+K`: un diálogo para buscar un cliente y abrir su ficha, o cobrarle directamente.
6. **Configuración → Tienda:** interruptor "Permitir saldo negativo".

---

## Decisiones de implementación (fase 2)

### Códigos de error nuevos
- `INSUFFICIENT_CREDITS` (422): incluye `balance` y `required`. `required` es el valor absoluto del total de la operación.
- `PAYLOAD_TOO_LARGE` (413): foto de más de 1 MB.

### Operaciones
- **Idempotencia:** repetir un `clientRequestId` con otro cliente u otro tipo → 409.
- **Reverso:**
  - Responde 201 con `warnings: []`.
  - No se bloquea por saldo insuficiente, porque es una corrección del ADMIN.
  - Solo un COMPRA revertido devuelve stock.
- **Avisos de stock:** se generan cuando el stock queda en 0 o menos.
- `INSCRIPCION` o `REVERSO` por `POST /api/operations` → 422. Cliente inexistente → 404.

### Clientes y productos
- **Estadísticas del cliente:** `operations` excluye los REVERSO. `totalRecharged` y `totalSpent` excluyen las operaciones revertidas.
- **Productos:**
  - Enviar `stock` y `stockDelta` juntos → 422. `stockDelta` en un producto sin control de stock → 422.
  - Desactivar `trackStock` deja el stock en null.

### Reportes y dashboard
- **Rango por defecto:** sin `to` se usa hoy; sin `from` se usa el mismo día que `to`.
- **`byType`** trae siempre los 6 tipos.
- **Operaciones revertidas:**
  - En el reporte, `issued` y `consumed` las incluyen y `reversed` las compensa.
  - En el dashboard, `top-products` y `activeCustomers` quedan fuera.
- **`top-balances`** solo incluye clientes con saldo mayor a 0.

### CSV
- Formato: CRLF, importes con punto decimal, `revertida` = "sí"/"no".
- **Protección contra inyección de fórmulas:** los campos de texto libre que empiezan con `= + - @` llevan un apóstrofo delante.
- El CORS expone `Content-Disposition`.

### Límites
- `units` 1-10 000.
- `limit` 1-500 en listados y 1-100 en reportes.
- Teléfono ≤ 30 caracteres y correo ≤ 120.
- ID oficial 1-60 y categoría ≤ 40.
- Máximo 1 000 000 cr por cantidad.
