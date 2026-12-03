-- TCG Store Manager, fase 2: clientes, créditos (operaciones + movimientos) y catálogo.
-- Las cantidades de créditos se guardan en centésimos (INTEGER): 12.5 cr → 1250.
-- Las fechas, como en la fase 1, son texto ISO 8601 en UTC.

CREATE TABLE clientes (
    id             INTEGER PRIMARY KEY,
    nombre         TEXT    NOT NULL,
    apodo          TEXT    COLLATE NOCASE,
    telefono       TEXT,
    email          TEXT,
    cumpleanos     TEXT,
    notas          TEXT,
    activo         INTEGER NOT NULL DEFAULT 1,
    busqueda       TEXT    NOT NULL,
    creado_en      TEXT    NOT NULL,
    actualizado_en TEXT    NOT NULL
);

CREATE UNIQUE INDEX ux_clientes_apodo ON clientes (apodo) WHERE apodo IS NOT NULL;
CREATE INDEX idx_clientes_creado ON clientes (creado_en);

-- La foto va en la BD para que los respaldos la incluyan. `datos` es la última
-- columna para que leer `actualizado_en` (photoVersion) no recorra el BLOB.
CREATE TABLE clientes_fotos (
    cliente_id     INTEGER PRIMARY KEY REFERENCES clientes (id) ON DELETE CASCADE,
    mime           TEXT    NOT NULL,
    actualizado_en TEXT    NOT NULL,
    datos          BLOB    NOT NULL
);

CREATE TABLE clientes_ids_oficiales (
    cliente_id INTEGER NOT NULL REFERENCES clientes (id) ON DELETE CASCADE,
    juego_id   INTEGER NOT NULL REFERENCES juegos (id),
    id_oficial TEXT    NOT NULL,
    PRIMARY KEY (cliente_id, juego_id)
);

CREATE TABLE productos (
    id              INTEGER PRIMARY KEY,
    nombre          TEXT    NOT NULL,
    categoria       TEXT,
    juego_id        INTEGER REFERENCES juegos (id),
    precio_c        INTEGER NOT NULL CHECK (precio_c > 0),
    controlar_stock INTEGER NOT NULL DEFAULT 0,
    stock           INTEGER,
    activo          INTEGER NOT NULL DEFAULT 1,
    busqueda        TEXT    NOT NULL,
    creado_en       TEXT    NOT NULL,
    actualizado_en  TEXT    NOT NULL
);

CREATE TABLE operaciones (
    id                INTEGER PRIMARY KEY,
    cliente_id        INTEGER NOT NULL REFERENCES clientes (id),
    tipo              TEXT    NOT NULL CHECK (tipo IN ('RECARGA', 'COMPRA', 'INSCRIPCION', 'PREMIO', 'AJUSTE', 'REVERSO')),
    total_c           INTEGER NOT NULL,
    nota              TEXT,
    revierte_a        INTEGER REFERENCES operaciones (id),
    revertida_por     INTEGER REFERENCES operaciones (id),
    torneo_id         INTEGER,
    client_request_id TEXT    UNIQUE,
    usuario_id        INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    dispositivo       TEXT,
    creado_en         TEXT    NOT NULL
);

CREATE INDEX idx_operaciones_cliente ON operaciones (cliente_id, creado_en DESC);
CREATE INDEX idx_operaciones_fecha ON operaciones (creado_en DESC);
-- Saldo por cliente y saldo acumulado (balanceAfter) sin tocar la tabla.
CREATE INDEX idx_operaciones_saldo ON operaciones (cliente_id, id, total_c);
CREATE INDEX idx_operaciones_usuario ON operaciones (usuario_id);

CREATE TABLE movimientos_credito (
    id                INTEGER PRIMARY KEY,
    operacion_id      INTEGER NOT NULL REFERENCES operaciones (id),
    cliente_id        INTEGER NOT NULL REFERENCES clientes (id),
    tipo              TEXT    NOT NULL,
    descripcion       TEXT    NOT NULL,
    producto_id       INTEGER REFERENCES productos (id),
    unidades          INTEGER NOT NULL DEFAULT 1 CHECK (unidades >= 1),
    precio_unitario_c INTEGER NOT NULL,
    cantidad_c        INTEGER NOT NULL,
    creado_en         TEXT    NOT NULL
);

CREATE INDEX idx_movimientos_cliente ON movimientos_credito (cliente_id, creado_en DESC);
CREATE INDEX idx_movimientos_producto ON movimientos_credito (producto_id);
CREATE INDEX idx_movimientos_operacion ON movimientos_credito (operacion_id);
