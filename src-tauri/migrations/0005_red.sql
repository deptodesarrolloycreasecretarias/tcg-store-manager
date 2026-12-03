-- TCG Store Manager, fase 6: modo red (sesiones con origen, temporizador de las fases
-- de eliminación y reportes de resultados de los jugadores).

ALTER TABLE sesiones ADD COLUMN origen TEXT NOT NULL DEFAULT 'LOCAL' CHECK (origen IN ('LOCAL', 'LAN'));
ALTER TABLE sesiones ADD COLUMN ip TEXT;
ALTER TABLE sesiones ADD COLUMN ultimo_uso TEXT;

-- Temporizador de las fases de eliminación (top cut y eliminación directa/doble).
ALTER TABLE fases ADD COLUMN temporizador_duracion INTEGER;
ALTER TABLE fases ADD COLUMN temporizador_inicio TEXT;
ALTER TABLE fases ADD COLUMN temporizador_acumulado INTEGER NOT NULL DEFAULT 0;

CREATE TABLE reportes_jugador (
    id               INTEGER PRIMARY KEY,
    torneo_id        INTEGER NOT NULL REFERENCES torneos (id),
    -- Suizo / todos contra todos. Al deshacer una ronda sus partidas se borran
    -- y, con ellas, sus reportes.
    partida_id       INTEGER REFERENCES partidas (id) ON DELETE CASCADE,
    -- Eliminación: fase y id del match dentro del bracket JSON.
    fase_id          INTEGER REFERENCES fases (id),
    bracket_match_id INTEGER,
    inscripcion_id   INTEGER NOT NULL REFERENCES inscripciones (id) ON DELETE CASCADE,
    resultado        TEXT    NOT NULL CHECK (resultado IN ('P1_WIN', 'P2_WIN', 'DRAW')),
    juegos           TEXT,   -- JSON {p1,p2,draws} o NULL
    estado           TEXT    NOT NULL DEFAULT 'PENDING' CHECK (estado IN ('PENDING', 'APPLIED', 'REJECTED', 'SUPERSEDED')),
    ip               TEXT,
    creado_en        TEXT    NOT NULL,
    resuelto_en      TEXT,
    CHECK ((partida_id IS NOT NULL) <> (bracket_match_id IS NOT NULL))
);

CREATE INDEX idx_reportes_torneo ON reportes_jugador (torneo_id, estado);
CREATE INDEX idx_reportes_partida ON reportes_jugador (partida_id);
