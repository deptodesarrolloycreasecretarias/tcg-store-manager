-- TCG Store Manager, fase 8: punto de venta, inventario (kárdex) y caja (docs/FASE8.md).
-- Importes en centésimos; fechas ISO 8601 en UTC.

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

-- Recargas cobradas en efectivo (entran a la caja). Las existentes quedan en 0.
ALTER TABLE operaciones ADD COLUMN pago_efectivo INTEGER NOT NULL DEFAULT 0;

-- Existencia inicial en el kárdex de los productos que ya controlaban stock.
INSERT INTO inventario_movimientos (producto_id, tipo, unidades, stock_resultante, motivo, creado_en)
SELECT id, 'AJUSTE', COALESCE(stock, 0), COALESCE(stock, 0), 'Existencia inicial',
       strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
FROM productos
WHERE controlar_stock = 1
ORDER BY id;
