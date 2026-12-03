-- Fase 4: torneos (ver docs/API_FASE4.md).

CREATE TABLE plantillas_torneo (
    id             INTEGER PRIMARY KEY,
    nombre         TEXT    NOT NULL,
    juego_id       INTEGER NOT NULL REFERENCES juegos (id),
    config         TEXT    NOT NULL,           -- JSON TournamentConfig
    creado_en      TEXT    NOT NULL,
    actualizado_en TEXT    NOT NULL
);

CREATE TABLE torneos (
    id                 INTEGER PRIMARY KEY,
    nombre             TEXT    NOT NULL,
    juego_id           INTEGER NOT NULL REFERENCES juegos (id),
    formato            TEXT    NOT NULL CHECK (formato IN ('SWISS', 'SWISS_TOP', 'SINGLE_ELIM', 'DOUBLE_ELIM', 'ROUND_ROBIN')),
    estado             TEXT    NOT NULL CHECK (estado IN ('REGISTRATION', 'RUNNING', 'FINISHED', 'CANCELLED')),
    programado_para    TEXT    NOT NULL,
    config             TEXT    NOT NULL,       -- JSON TournamentConfig
    semilla            INTEGER,                -- u64 guardado como i64 (mismos bits)
    notas              TEXT,
    terminado_antes    INTEGER NOT NULL DEFAULT 0,
    creado_por         INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    creado_en          TEXT    NOT NULL,
    iniciado_en        TEXT,
    finalizado_en      TEXT,
    cancelado_en       TEXT,
    motivo_cancelacion TEXT
);
CREATE INDEX idx_torneos_estado_fecha ON torneos (estado, programado_para);

CREATE TABLE inscripciones (
    id                       INTEGER PRIMARY KEY,
    torneo_id                INTEGER NOT NULL REFERENCES torneos (id),
    cliente_id               INTEGER NOT NULL REFERENCES clientes (id),
    mazo                     TEXT,
    ronda_ingreso            INTEGER NOT NULL DEFAULT 1,
    retirado_tras_ronda      INTEGER,
    mesa_fija                INTEGER,
    operacion_inscripcion_id INTEGER REFERENCES operaciones (id),
    exento                   INTEGER NOT NULL DEFAULT 0,
    posicion_final           INTEGER,
    operacion_premio_id      INTEGER REFERENCES operaciones (id),
    creado_en                TEXT    NOT NULL,
    UNIQUE (torneo_id, cliente_id)
);
CREATE INDEX idx_inscripciones_cliente ON inscripciones (cliente_id);

CREATE TABLE fases (
    id        INTEGER PRIMARY KEY,
    torneo_id INTEGER NOT NULL REFERENCES torneos (id),
    tipo      TEXT    NOT NULL CHECK (tipo IN ('SWISS', 'ROUND_ROBIN', 'SINGLE_ELIM', 'DOUBLE_ELIM')),
    orden     INTEGER NOT NULL,
    estado    TEXT    NOT NULL CHECK (estado IN ('RUNNING', 'DONE')),
    bracket   TEXT,                            -- JSON engine::elimination::Bracket
    creado_en TEXT    NOT NULL
);
CREATE INDEX idx_fases_torneo ON fases (torneo_id, orden);

CREATE TABLE rondas (
    id                     INTEGER PRIMARY KEY,
    fase_id                INTEGER NOT NULL REFERENCES fases (id),
    numero                 INTEGER NOT NULL,
    avisos                 TEXT,               -- JSON EngineWarning[]
    temporizador_duracion  INTEGER,            -- segundos; NULL = sin tiempo
    temporizador_inicio    TEXT,               -- ISO cuando está corriendo
    temporizador_acumulado INTEGER NOT NULL DEFAULT 0,
    creado_en              TEXT    NOT NULL,
    UNIQUE (fase_id, numero)
);

CREATE TABLE partidas (
    id             INTEGER PRIMARY KEY,
    ronda_id       INTEGER NOT NULL REFERENCES rondas (id) ON DELETE CASCADE,
    mesa           INTEGER NOT NULL,
    jugador1_id    INTEGER NOT NULL REFERENCES inscripciones (id),
    jugador2_id    INTEGER REFERENCES inscripciones (id),
    resultado      TEXT    NOT NULL CHECK (resultado IN ('PENDING', 'P1_WIN', 'P2_WIN', 'DRAW', 'DOUBLE_LOSS', 'BYE')),
    juegos_j1      INTEGER,
    juegos_j2      INTEGER,
    juegos_empate  INTEGER,
    actualizado_por INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    actualizado_en TEXT    NOT NULL
);
CREATE INDEX idx_partidas_ronda ON partidas (ronda_id);

CREATE TABLE penalizaciones (
    id             INTEGER PRIMARY KEY,
    torneo_id      INTEGER NOT NULL REFERENCES torneos (id),
    inscripcion_id INTEGER NOT NULL REFERENCES inscripciones (id),
    ronda          INTEGER,
    tipo           TEXT    NOT NULL CHECK (tipo IN ('WARNING', 'GAME_LOSS', 'MATCH_LOSS', 'DISQUALIFICATION')),
    nota           TEXT    NOT NULL,
    usuario_id     INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
    creado_en      TEXT    NOT NULL
);
CREATE INDEX idx_penalizaciones_torneo ON penalizaciones (torneo_id);

CREATE INDEX idx_operaciones_torneo ON operaciones (torneo_id) WHERE torneo_id IS NOT NULL;
