-- TCG Store Manager, fase 1: usuarios, sesiones, configuración, actividad y juegos.
-- Todas las fechas se guardan como texto ISO 8601 en UTC: 2026-11-24T18:00:00Z

CREATE TABLE usuarios (
    id                INTEGER PRIMARY KEY,
    nombre            TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    rol               TEXT    NOT NULL CHECK (rol IN ('ADMIN', 'STAFF', 'PANTALLA')),
    pin_hash          TEXT    NOT NULL,
    activo            INTEGER NOT NULL DEFAULT 1,
    intentos_fallidos INTEGER NOT NULL DEFAULT 0,
    bloqueado_hasta   TEXT,
    creado_en         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    ultimo_login      TEXT
);

CREATE TABLE sesiones (
    token_hash  TEXT    PRIMARY KEY,
    usuario_id  INTEGER NOT NULL REFERENCES usuarios (id) ON DELETE CASCADE,
    creado_en   TEXT    NOT NULL,
    expira_en   TEXT    NOT NULL,
    dispositivo TEXT
);

CREATE INDEX idx_sesiones_usuario ON sesiones (usuario_id);
CREATE INDEX idx_sesiones_expira ON sesiones (expira_en);

CREATE TABLE configuracion (
    clave TEXT PRIMARY KEY,
    valor TEXT NOT NULL
);

CREATE TABLE actividad (
    id          INTEGER PRIMARY KEY,
    usuario_id  INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    accion      TEXT    NOT NULL,
    detalle     TEXT,
    dispositivo TEXT,
    creado_en   TEXT    NOT NULL
);

CREATE INDEX idx_actividad_creado ON actividad (creado_en DESC, id DESC);

CREATE TABLE juegos (
    id               INTEGER PRIMARY KEY,
    nombre           TEXT    NOT NULL,
    slug             TEXT    NOT NULL UNIQUE,
    preset_desempate TEXT    NOT NULL CHECK (preset_desempate IN ('BANDAI', 'POKEMON', 'KONAMI', 'MAGIC', 'CUSTOM')),
    puntos_victoria  INTEGER NOT NULL DEFAULT 3,
    puntos_empate    INTEGER NOT NULL DEFAULT 1,
    permite_empate   INTEGER NOT NULL DEFAULT 1,
    piso_mw          REAL,
    tope_mw          REAL,
    color            TEXT    NOT NULL,
    activo           INTEGER NOT NULL DEFAULT 1
);

INSERT INTO juegos (nombre, slug, preset_desempate, puntos_victoria, puntos_empate, permite_empate, piso_mw, tope_mw, color, activo) VALUES
    ('Digimon',   'digimon', 'BANDAI',  3, 1, 1, 0.33, 1.0,  '#F28C28', 1),
    ('Pokémon',   'pokemon', 'POKEMON', 3, 1, 1, 0.25, 1.0,  '#FFCB05', 1),
    ('Yu-Gi-Oh!', 'yugioh',  'KONAMI',  3, 1, 1, NULL, NULL, '#8E44AD', 1);
