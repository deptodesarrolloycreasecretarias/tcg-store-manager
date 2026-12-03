-- Fase 5: ranking mensual (ver docs/API_FASE5.md).

CREATE TABLE tablas_puntos (
    id            INTEGER PRIMARY KEY,
    juego_id      INTEGER REFERENCES juegos (id),          -- NULL = general
    vigente_desde TEXT    NOT NULL,                        -- 'YYYY-MM-DD' (local)
    reglas        TEXT    NOT NULL,                        -- JSON PointsRules
    creado_por    INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    creado_en     TEXT    NOT NULL
);
CREATE UNIQUE INDEX ux_tablas_puntos ON tablas_puntos (COALESCE(juego_id, 0), vigente_desde);

CREATE TABLE puntos_ranking (
    id         INTEGER PRIMARY KEY,
    cliente_id INTEGER NOT NULL REFERENCES clientes (id),
    juego_id   INTEGER REFERENCES juegos (id),             -- NULL solo en ajustes generales
    torneo_id  INTEGER REFERENCES torneos (id),            -- NULL en ajustes
    tabla_id   INTEGER REFERENCES tablas_puntos (id),
    concepto   TEXT    NOT NULL CHECK (concepto IN ('PARTICIPACION', 'VICTORIAS', 'EMPATES', 'POSICION', 'AJUSTE')),
    unidades   INTEGER,                                    -- nº de victorias/empates o la posición
    puntos_c   INTEGER NOT NULL,                           -- centésimos, con signo
    mes        TEXT    NOT NULL,                           -- 'YYYY-MM'
    nota       TEXT,                                       -- motivo del ajuste
    usuario_id INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    creado_en  TEXT    NOT NULL
);
CREATE INDEX idx_puntos_mes ON puntos_ranking (mes, juego_id, cliente_id);
CREATE INDEX idx_puntos_torneo ON puntos_ranking (torneo_id);
CREATE INDEX idx_puntos_cliente ON puntos_ranking (cliente_id, mes);

-- Tabla general inicial.
INSERT INTO tablas_puntos (juego_id, vigente_desde, reglas, creado_por, creado_en) VALUES (
    NULL,
    '2000-01-01',
    '{"participation":1,"perWin":1,"perDraw":0.5,"placements":[{"from":1,"to":1,"points":10},{"from":2,"to":2,"points":7},{"from":3,"to":4,"points":5},{"from":5,"to":8,"points":3}],"minPlayersForPlacements":4}',
    NULL,
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
);
