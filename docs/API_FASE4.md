# TCG Store Manager: contrato de la fase 4 (torneos: datos, API y pantallas)

Este documento amplía [ARQUITECTURA.md](ARQUITECTURA.md) y [API_FASE2.md](API_FASE2.md), y usa el motor de [MOTOR_TORNEOS.md](MOTOR_TORNEOS.md). Se mantienen las convenciones: prefijo `/api`, JSON en camelCase, errores `{error:{code,message}}` en español, fechas ISO UTC, Bearer, créditos con 2 decimales y filtros de fecha locales.

**Fuera de alcance de esta fase:**
- Los puntos del ranking mensual (fase 5). Aquí solo se guardan las posiciones finales y las estadísticas.
- La conexión de otros dispositivos por red y el reporte de resultados por los propios jugadores (fase 6).

## Principios

1. **El motor decide y la BD guarda.** Toda la lógica de torneo (emparejar, clasificar, brackets) sale de `engine::*`. El backend solo traduce entre la BD y los tipos del motor.
2. En el motor, `PlayerId` es el **id de la inscripción** (`inscripciones.id`), no el del cliente.
3. **Toda mutación en una sola transacción:** cada cambio de estado de un torneo se hace dentro de `BEGIN IMMEDIATE`. Se lee el estado, se llama al motor y se escribe, sin ventanas de carrera.
4. **Cobros y premios con el libro de créditos de la fase 2:**
   - La inscripción se cobra como operación `INSCRIPCION`.
   - Los premios se pagan como operación `PREMIO`.
   - Las devoluciones son un `REVERSO` de la operación original.

   Todas llevan `operaciones.torneo_id`. La lógica de crear y revertir operaciones debe **reutilizarse** (refactorizarla a funciones de `ledger` que acepten una conexión o transacción abierta), no duplicarse.
5. **Clasificación siempre calculada:** nunca se guarda acumulada. Se recalcula desde las partidas con `compute_standings`. Lo único que se guarda es la posición final al cerrar el torneo.

---

## Esquema SQL (migración `0003_torneos.sql`)

```sql
CREATE TABLE plantillas_torneo (
  id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, juego_id INTEGER NOT NULL REFERENCES juegos(id),
  config TEXT NOT NULL,                       -- JSON TournamentConfig
  creado_en TEXT NOT NULL, actualizado_en TEXT NOT NULL
);

CREATE TABLE torneos (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL,                       -- 1..80
  juego_id INTEGER NOT NULL REFERENCES juegos(id),
  formato TEXT NOT NULL CHECK (formato IN ('SWISS','SWISS_TOP','SINGLE_ELIM','DOUBLE_ELIM','ROUND_ROBIN')),
  estado TEXT NOT NULL CHECK (estado IN ('REGISTRATION','RUNNING','FINISHED','CANCELLED')),
  programado_para TEXT NOT NULL,              -- ISO UTC (fecha y hora planeadas)
  config TEXT NOT NULL,                       -- JSON TournamentConfig (las rondas y el corte reales se fijan al iniciar)
  semilla INTEGER,                            -- u64 guardado como i64 (bits); se genera al iniciar
  notas TEXT,
  terminado_antes INTEGER NOT NULL DEFAULT 0, -- finalizado con force
  creado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  creado_en TEXT NOT NULL, iniciado_en TEXT, finalizado_en TEXT, cancelado_en TEXT, motivo_cancelacion TEXT
);
CREATE INDEX idx_torneos_estado_fecha ON torneos(estado, programado_para);

CREATE TABLE inscripciones (
  id INTEGER PRIMARY KEY,
  torneo_id INTEGER NOT NULL REFERENCES torneos(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  mazo TEXT,                                  -- arquetipo o lista (según config.decklist), hasta 4000
  ronda_ingreso INTEGER NOT NULL DEFAULT 1,
  retirado_tras_ronda INTEGER,
  mesa_fija INTEGER,
  operacion_inscripcion_id INTEGER REFERENCES operaciones(id),
  exento INTEGER NOT NULL DEFAULT 0,          -- 1 = no se le cobró (pagó en efectivo o cortesía)
  posicion_final INTEGER,
  operacion_premio_id INTEGER REFERENCES operaciones(id),
  creado_en TEXT NOT NULL,
  UNIQUE (torneo_id, cliente_id)
);

CREATE TABLE fases (
  id INTEGER PRIMARY KEY,
  torneo_id INTEGER NOT NULL REFERENCES torneos(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('SWISS','ROUND_ROBIN','SINGLE_ELIM','DOUBLE_ELIM')),
  orden INTEGER NOT NULL,                     -- 1 = principal, 2 = top cut
  estado TEXT NOT NULL CHECK (estado IN ('RUNNING','DONE')),
  bracket TEXT,                               -- JSON engine::elimination::Bracket (solo eliminación)
  creado_en TEXT NOT NULL
);

CREATE TABLE rondas (                         -- solo SWISS y ROUND_ROBIN
  id INTEGER PRIMARY KEY,
  fase_id INTEGER NOT NULL REFERENCES fases(id),
  numero INTEGER NOT NULL,
  avisos TEXT,                                -- JSON EngineWarning[] del emparejamiento
  temporizador_duracion INTEGER,              -- segundos; NULL = sin tiempo
  temporizador_inicio TEXT,                   -- ISO cuando está corriendo
  temporizador_acumulado INTEGER NOT NULL DEFAULT 0, -- segundos ya transcurridos en tramos anteriores
  creado_en TEXT NOT NULL,
  UNIQUE (fase_id, numero)
);

CREATE TABLE partidas (
  id INTEGER PRIMARY KEY,
  ronda_id INTEGER NOT NULL REFERENCES rondas(id) ON DELETE CASCADE,
  mesa INTEGER NOT NULL,
  jugador1_id INTEGER NOT NULL REFERENCES inscripciones(id),
  jugador2_id INTEGER REFERENCES inscripciones(id),   -- NULL = BYE
  resultado TEXT NOT NULL CHECK (resultado IN ('PENDING','P1_WIN','P2_WIN','DRAW','DOUBLE_LOSS','BYE')),
  juegos_j1 INTEGER, juegos_j2 INTEGER, juegos_empate INTEGER,
  actualizado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  actualizado_en TEXT NOT NULL
);
CREATE INDEX idx_partidas_ronda ON partidas(ronda_id);

CREATE TABLE penalizaciones (
  id INTEGER PRIMARY KEY,
  torneo_id INTEGER NOT NULL REFERENCES torneos(id),
  inscripcion_id INTEGER NOT NULL REFERENCES inscripciones(id),
  ronda INTEGER,                              -- número de ronda en que ocurrió (informativo)
  tipo TEXT NOT NULL CHECK (tipo IN ('WARNING','GAME_LOSS','MATCH_LOSS','DISQUALIFICATION')),
  nota TEXT NOT NULL,                         -- 3..300
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  creado_en TEXT NOT NULL
);
```

La semilla es un `u64` guardado como `i64` con los mismos bits (`as i64` / `as u64`).

---

## Tipos (TypeScript)

```ts
type TournamentFormat = "SWISS" | "SWISS_TOP" | "SINGLE_ELIM" | "DOUBLE_ELIM" | "ROUND_ROBIN";
type TournamentStatus = "REGISTRATION" | "RUNNING" | "FINISHED" | "CANCELLED";
type MatchResult = "PENDING" | "P1_WIN" | "P2_WIN" | "DRAW" | "DOUBLE_LOSS" | "BYE";
type Tiebreaker = "OMW" | "OOMW" | "GW" | "OGW" | "HEAD_TO_HEAD" | "LOSS_ROUND_SQUARES";

type TiebreakConfig = {          // mismo JSON que engine::TiebreakConfig
  order: Tiebreaker[]; mwMode: "MATCH_POINTS" | "POKEMON_WINS";
  mwFloor: number | null; mwCap: number | null; droppedMwCap: number | null;
  roundToTenthPercent: boolean; headToHead: "EXACTLY_TWO" | "ALL_PLAYED_EACH_OTHER";
};

type TournamentConfig = {
  format: TournamentFormat;
  rounds: number | null;          // SWISS/SWISS_TOP: null = sugerido al iniciar (se fija al iniciar)
  topCut: number | null;          // SWISS_TOP: 2|4|8|16|32; null = sugerido al terminar el suizo
  bestOf: 1 | 3 | 5;              // suizo / RR / eliminación
  topBestOf: 1 | 3 | 5;           // top cut
  roundMinutes: number | null;    // null = sin tiempo
  topRoundMinutes: number | null;
  timeoutResult: "DRAW" | "DOUBLE_LOSS" | "ORGANIZER"; // qué sugiere la interfaz al agotarse el tiempo
  scoring: { win: number; draw: number; loss: number };
  allowDraws: boolean;
  tiebreakPreset: "BANDAI" | "POKEMON" | "KONAMI" | "MAGIC" | "CUSTOM";
  tiebreak: TiebreakConfig;
  entryFee: number;               // créditos; 0 = gratis
  maxPlayers: number | null;
  lateRegistration: boolean;
  lateRegistrationUntilRound: number | null; // última ronda en la que aún se puede entrar (null = cualquiera)
  prizes: { from: number; to: number; credits: number }[]; // rangos de posiciones, sin traslape
  decklist: "NONE" | "ARCHETYPE" | "LIST";
  thirdPlaceMatch: boolean;       // eliminación directa y top cut
  grandFinalReset: boolean;       // doble eliminación
  seeding: "RANDOM" | "MANUAL";   // eliminación directa/doble sin suizo: MANUAL = orden de siembra dado al iniciar
  pointsMultiplier: number;       // para la fase 5; por defecto 1
};

type TournamentSummary = {
  id: number; name: string; gameId: number; gameName: string; gameColor: string;
  format: TournamentFormat; status: TournamentStatus; scheduledAt: string;
  playersCount: number; activePlayersCount: number; entryFee: number; maxPlayers: number | null;
  currentPhase: "SWISS" | "ROUND_ROBIN" | "SINGLE_ELIM" | "DOUBLE_ELIM" | null;
  currentRound: number | null; totalRounds: number | null;   // de la fase suizo/RR
  winner: { registrationId: number; name: string } | null;
  createdAt: string; startedAt: string | null; finishedAt: string | null;
};

type Registration = {
  id: number; customerId: number; name: string; nickname: string | null; displayName: string; // displayName = apodo ?? nombre
  hasPhoto: boolean; photoVersion: string | null;
  deck: string | null; joinedRound: number; droppedAfterRound: number | null; fixedTable: number | null;
  exempt: boolean; feeOperationId: number | null; feeRefunded: boolean;
  finalPosition: number | null; prize: number | null;
  createdAt: string;
};

type TimerState = { durationSec: number; running: boolean; endsAt: string | null; remainingSec: number };

type MatchView = {
  id: number; table: number; p1: number; p2: number | null;   // ids de inscripción
  result: MatchResult; games: { p1: number; p2: number; draws: number } | null; updatedAt: string;
};
type RoundView = { id: number; number: number; complete: boolean; timer: TimerState | null; warnings: EngineWarning[]; matches: MatchView[] };

type Phase = {
  id: number; type: "SWISS" | "ROUND_ROBIN" | "SINGLE_ELIM" | "DOUBLE_ELIM"; order: number; status: "RUNNING" | "DONE";
  rounds: RoundView[] | null;     // SWISS / ROUND_ROBIN
  bracket: Bracket | null;        // eliminación: JSON del motor (p1/p2 = ids de inscripción)
};

type TournamentDetail = {
  tournament: TournamentSummary & { config: TournamentConfig; notes: string | null; endedEarly: boolean; cancelReason: string | null };
  registrations: Registration[];
  phases: Phase[];
  actions: {
    canEditConfig: boolean; canRegister: boolean; canStart: boolean; canNextRound: boolean; canUndoRound: boolean;
    canStartTopCut: boolean; canFinish: boolean; canReopen: boolean; canCancel: boolean;
    reason: string | null;        // por qué no se puede avanzar (p. ej. "Faltan 3 resultados")
  };
  serverNow: string;              // para sincronizar el temporizador con la hora del servidor
};

type StandingView = StandingRow & { displayName: string; customerId: number };  // StandingRow = JSON del motor (playerId = id de inscripción)
type EngineWarning = { kind: "FORCED_REMATCH" | "REPEATED_BYE" | "TIE_AT_CUT" | "FIXED_TABLE_IGNORED"; [k: string]: unknown };
type Penalty = { id: number; registrationId: number; displayName: string; round: number | null; type: "WARNING" | "GAME_LOSS" | "MATCH_LOSS" | "DISQUALIFICATION"; note: string; userName: string | null; createdAt: string };
```

`Bracket` y `BracketMatch` son exactamente el JSON de `engine::elimination` (ver [MOTOR_TORNEOS.md](MOTOR_TORNEOS.md), B.1).

---

## Endpoints

**Permisos:** STAFF+ para todo, salvo lo marcado como ADMIN.

### Torneos
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/tournaments?status=&gameId=&q=&limit=50&offset=0` | `Page<TournamentSummary>`. `status` admite varios separados por coma. Orden: RUNNING primero, luego REGISTRATION por fecha ↑, luego FINISHED/CANCELLED por fecha ↓ |
| GET | `/api/tournaments/defaults?gameId=&format=` | `TournamentConfig` por defecto para ese juego y formato (ver "Valores por defecto") |
| POST | `/api/tournaments` | `{ name, gameId, scheduledAt, notes?, config }` → `TournamentDetail` (201). Estado inicial: REGISTRATION |
| GET | `/api/tournaments/{id}` | `TournamentDetail` |
| PATCH | `/api/tournaments/{id}` | `{ name?, scheduledAt?, notes?, config? }`. En REGISTRATION se puede cambiar toda la config. En RUNNING solo `roundMinutes`, `topRoundMinutes`, `timeoutResult`, `prizes`, `rounds` (≥ ronda actual), `topCut` (antes de iniciar el corte), `lateRegistration*` y `thirdPlaceMatch` (antes del corte). Cambiar otra cosa → 409 → `TournamentDetail` |
| POST | `/api/tournaments/{id}/start` | Inicia el torneo (ver "Inicio") → `TournamentDetail` |
| POST | `/api/tournaments/{id}/finish` | `{ force?: boolean }` → cierra el torneo y paga premios → `TournamentDetail` |
| POST | `/api/tournaments/{id}/reopen` | **ADMIN.** Solo FINISHED: revierte los premios (REVERSO), borra las posiciones y vuelve a RUNNING → `TournamentDetail` |
| POST | `/api/tournaments/{id}/cancel` | **ADMIN.** `{ reason }`: devuelve inscripciones y premios no revertidos y pasa a CANCELLED → `TournamentDetail` |

### Inscripciones
| Método | Ruta | Descripción |
|---|---|---|
| POST | `/api/tournaments/{id}/registrations` | `{ customerId, deck?, payment?: "CASH" \| "CREDIT" \| "FREE" (CASH), fixedTable? }` → `Registration` (201) |
| PATCH | `/api/tournaments/{id}/registrations/{regId}` | `{ deck?, fixedTable? }` → `Registration` |
| DELETE | `/api/tournaments/{id}/registrations/{regId}` | Solo en REGISTRATION. Devuelve la inscripción si se cobró → 204 |
| POST | `/api/tournaments/{id}/registrations/{regId}/drop` | Retira al jugador (ver "Retiros") → `TournamentDetail` |
| POST | `/api/tournaments/{id}/registrations/{regId}/undrop` | Deshace el retiro, solo si no se ha emparejado ninguna ronda después → `TournamentDetail` |

Reglas de inscripción:
- **Rechazos (409):** el cliente ya está inscrito, el torneo está lleno, el estado no lo permite o el cliente está inactivo (422).
- **Cobro** (si `entryFee > 0`; migración 0006): el medio principal es el **efectivo**.
  - `payment` = `CASH` (por defecto): se guarda `metodo_pago='CASH'` e `importe_c`; no toca el saldo.
  - `CREDIT` (opcional): se crea una operación `INSCRIPCION` con la descripción "Inscripción: {nombre del torneo}", aplicando la regla de saldo de la fase 2 (`INSUFFICIENT_CREDITS` 422).
  - `FREE`: cortesía, `exento=1`.
  - `chargeFee` se acepta por compatibilidad (`true` = CREDIT, `false` = FREE). `Registration` incluye `paymentMethod` (null si no había costo) y `amountPaid`.
- **Inscripción tardía** (RUNNING, solo si `lateRegistration` y la ronda actual ≤ `lateRegistrationUntilRound`):
  - Solo en SWISS y SWISS_TOP durante la fase suizo; en otros formatos → 409.
  - `ronda_ingreso` = ronda actual + 1. Si la ronda actual aún tiene partidas pendientes, el jugador se empareja en la siguiente. Las rondas que no jugó cuentan como derrota (lo maneja el motor con `joined_round`).

### Rondas y resultados (SWISS / ROUND_ROBIN)
| Método | Ruta | Descripción |
|---|---|---|
| PUT | `/api/tournaments/{id}/matches/{matchId}` | `{ result, games? }`: registra o corrige el resultado → `TournamentDetail` |
| POST | `/api/tournaments/{id}/rounds/next` | Empareja la siguiente ronda del suizo → `TournamentDetail` |
| DELETE | `/api/tournaments/{id}/rounds/last?force=` | Deshace la última ronda del suizo (≥ 2). Si tiene resultados (no BYE) → 409, salvo `force=true` → `TournamentDetail` |
| PATCH | `/api/tournaments/{id}/rounds/{roundId}/timer` | `{ action: "START" \| "PAUSE" \| "RESUME" \| "ADD" \| "RESET", seconds? }` → `RoundView` |
| GET | `/api/tournaments/{id}/standings` | `{ phaseId, rows: StandingView[], tieAtCut: EngineWarning \| null }` de la fase SWISS/RR (en vivo, con las partidas pendientes ignoradas) |

Reglas de los resultados:
- **Resultados válidos:**
  - No se puede poner `BYE` a mano, ni cambiar una partida BYE.
  - `DRAW` solo si `allowDraws` → si no, 422.
  - `DOUBLE_LOSS` siempre se permite.
  - `PENDING` se permite para borrar un resultado.
- **`games`** (opcional): para `bestOf > 1`, ganador con más juegos que el perdedor y sin pasar de `ceil(bestOf/2)`; en `DRAW`, juegos iguales; en BO1 se ignoran.
- **Correcciones:** se permite corregir partidas de rondas anteriores mientras la fase siga RUNNING. Si ya existe una ronda posterior, la respuesta incluye el encabezado `X-GG-Warning: Las rondas siguientes ya se emparejaron con el resultado anterior` y el frontend lo muestra.
- **`rounds/next`:**
  - Requiere: fase SWISS, todas las partidas con resultado y ronda actual < `config.rounds`. Si no → 409 con un `reason` claro.
  - Los avisos del motor se guardan en `rondas.avisos`.
  - El temporizador de la ronda nueva se crea con `roundMinutes`, detenido.
- **Temporizador:**
  - `START` arranca desde cero, `PAUSE` acumula, `RESUME` reanuda y `ADD` suma segundos a la duración (puede ser negativo, mínimo 60).
  - `RESET` lo deja detenido en la duración original.
  - `remainingSec` puede ser negativo: indica tiempo extra transcurrido.

### Eliminación (SINGLE_ELIM / DOUBLE_ELIM / top cut)
| Método | Ruta | Descripción |
|---|---|---|
| PUT | `/api/tournaments/{id}/bracket/matches/{bracketMatchId}` | `{ result: "P1_WIN" \| "P2_WIN", games? }` → `engine::elimination::report` sobre la fase de eliminación activa → `TournamentDetail` |
| GET | `/api/tournaments/{id}/top-cut/preview` | `{ cut, seeds: [{ seed, registrationId, displayName, rank }], warning: EngineWarning \| null }` |
| POST | `/api/tournaments/{id}/top-cut` | `{ seedOrder?: number[] }`: crea la fase 2 (SINGLE_ELIM) con `seeds_from_standings`, o con el orden dado (exactamente `cut` inscripciones no retiradas, sin repetir). Requiere SWISS_TOP con el suizo completo. La fase suizo pasa a DONE → `TournamentDetail` |

- Para corregir resultados se usan las reglas del motor: solo si lo que depende sigue pendiente. Un `InvalidState` del motor se traduce a 409.
- **Temporizador del top cut:** para no complicar el modelo de datos, en esta fase **no lleva temporizador en servidor**. El frontend ofrece un cronómetro local con `topRoundMinutes`.

### Penalizaciones
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/tournaments/{id}/penalties` | `Penalty[]` |
| POST | `/api/tournaments/{id}/penalties` | `{ registrationId, type, note }` → `TournamentDetail` |

Efectos:
- `WARNING` y `GAME_LOSS` solo se registran. El GAME_LOSS se refleja ajustando el marcador a mano.
- `MATCH_LOSS`: si el jugador tiene una partida PENDING en la ronda abierta de la fase SWISS/RR, se registra como victoria del rival. Si no la tiene, solo se registra.
- `DISQUALIFICATION`: igual que MATCH_LOSS, y además retira al jugador (`retirado_tras_ronda` = ronda actual). En una fase de eliminación, si tiene una partida jugable, se reporta como victoria del rival.

### Plantillas
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/tournament-templates` | `[{ id, name, gameId, gameName, config, createdAt, updatedAt }]` |
| POST | `/api/tournament-templates` | `{ name, gameId, config }` (201) |
| PATCH | `/api/tournament-templates/{id}` | `{ name?, gameId?, config? }` |
| DELETE | `/api/tournament-templates/{id}` | 204 |

### Historial del cliente y dashboard
- **`GET /api/customers/{id}/tournaments`:** devuelve `[{ tournamentId, name, gameName, gameColor, format, status, scheduledAt, players, finalPosition, wins, losses, draws, prize, dropped }]`, del más reciente al más antiguo. Las victorias, derrotas y empates cuentan las partidas del suizo/RR y del bracket; el BYE cuenta como victoria.
- **`GET /api/dashboard`:** se agrega `tournaments: { running: TournamentSummary[], upcoming: TournamentSummary[] }`. `upcoming` son los REGISTRATION con fecha desde hoy, máximo 5, por fecha ↑.

---

## Lógica de estados

### Inicio (`POST /start`)
1. **Mínimo de jugadores activos:** 2 en SWISS/SWISS_TOP/SINGLE/RR, 3 en DOUBLE. Si no → 409.
2. **Semilla:** se genera una aleatoria `u64` (`rand::random`, que solo se usa aquí) y se guarda.
3. **Según el formato:**
   - **SWISS / SWISS_TOP:** si `config.rounds` es null, se fija con `suggested_rounds(n)` y se guarda en la config. Se crea la fase 1 SWISS y la ronda 1 con `pair_next_round`.
   - **ROUND_ROBIN:** se crea la fase 1 con todas las rondas de `schedule`. `config.rounds` = número de rondas.
   - **SINGLE / DOUBLE:** se crea la fase 1 con el bracket. Con `seeding = MANUAL`, el body de `/start` acepta `{ seedOrder: number[] }` con **todas** las inscripciones; si falta → 422. Con `RANDOM`, se usa `SeedingMode::Random` con la semilla.
4. **Configuración del motor:**
   - `ScoringConfig` sale de `config.scoring`.
   - `TiebreakConfig` sale de `config.tiebreak`.
   - `Player.seed` se usa en la siembra.
   - `joined_round`, `dropped_after_round` y `fixed_table` salen de la inscripción.
5. Estado → RUNNING y `iniciado_en`.

### Retiros (`drop`)
- `retirado_tras_ronda` = número de la ronda abierta (o de la última ronda si todas están completas).
- Si el jugador tiene una partida PENDING en esa ronda, se registra como **victoria del rival**: retirarse antes de jugar es perder la partida (reglas Bandai).
- En una fase de eliminación, el retiro se registra igual: si tiene una partida jugable, se reporta como victoria del rival y las siguientes se resuelven conforme lleguen.
- **Torneo en REGISTRATION:** no se usa drop, se usa DELETE.

### Posiciones finales (`POST /finish`)
- **Requisitos:**
  - Todas las partidas de la fase activa completas y, en SWISS, ronda actual = `config.rounds`.
  - En SWISS_TOP, el top cut iniciado y completo, o `force=true`.
  - Con `force=true` se cierra igual y se marca `terminado_antes = 1`. Las partidas PENDING quedan como están (el motor las ignora).
- **Cálculo de las posiciones:**
  - **SWISS y ROUND_ROBIN:** el `rank` de `compute_standings`.
  - **SINGLE / DOUBLE:** `placements(bracket)`. Si quedaron jugadores sin posición (por `force`), se les asigna la posición siguiente a la última definida, compartida.
  - **SWISS_TOP:** quienes entraron al corte toman la posición de `placements` del top cut. Los demás toman `max(rank_suizo, cut + 1)`, en el orden del suizo. Si el corte nunca se jugó (`force`), se usa solo el suizo.
- **Premios:**
  - A cada inscripción con posición dentro de un rango de `prizes` se le crea una operación `PREMIO` por esos créditos, con la descripción "Premio {posición}.º lugar: {torneo}".
  - Las posiciones compartidas reciben cada una el premio de su posición.
  - Los jugadores retirados también reciben premio si su posición lo amerita.
- Estado → FINISHED y `finalizado_en`. Las fases quedan en DONE.

### Valores por defecto (`/defaults`)

| Campo | Valor por defecto |
|---|---|
| `format` | El parámetro, o SWISS |
| `rounds`, `topCut` | null |
| `bestOf`, `topBestOf` | 1 |
| `roundMinutes`, `topRoundMinutes` | 30 |
| `timeoutResult` | Bandai → DOUBLE_LOSS, los demás → DRAW |
| `scoring` | `{win: juego.puntos_victoria, draw: juego.puntos_empate, loss: 0}` |
| `allowDraws` | `juego.permite_empate` |
| `tiebreakPreset` | `juego.preset_desempate` |
| `tiebreak` | `TiebreakConfig::preset(...)` con `mwFloor`/`mwCap` del juego (`piso_mw`, `tope_mw`) |
| `entryFee`, `maxPlayers` | 0, null |
| `lateRegistration`, `lateRegistrationUntilRound` | true, 2 |
| `prizes` | `[]` |
| `decklist` | ARCHETYPE |
| `thirdPlaceMatch` | false |
| `grandFinalReset` | true |
| `seeding` | RANDOM |
| `pointsMultiplier` | 1 |

### Validación de la config
- `rounds` de 1 a 20 o null.
- `topCut` en {2, 4, 8, 16, 32} o null.
- `bestOf` en {1, 3, 5}.
- Minutos de 5 a 180 o null.
- `scoring.win` > `scoring.draw` ≥ `scoring.loss` ≥ 0.
- Premios con rangos válidos, sin traslape, y créditos > 0 (2 decimales).
- `tiebreak.order` sin repetidos.
- `maxPlayers` ≥ 2.
- `pointsMultiplier` de 0.5 a 5.

### Actividad (acciones nuevas)
`TOURNAMENT_CREATED`, `TOURNAMENT_UPDATED`, `TOURNAMENT_STARTED`, `ROUND_PAIRED`, `ROUND_UNDONE`, `RESULT_CORRECTED` (solo al cambiar un resultado ya final), `PLAYER_REGISTERED`, `PLAYER_UNREGISTERED`, `PLAYER_DROPPED`, `PENALTY_ADDED`, `TOP_CUT_STARTED`, `TOURNAMENT_FINISHED`, `TOURNAMENT_REOPENED`, `TOURNAMENT_CANCELLED`, `TEMPLATE_SAVED`.

---

## Pantallas (frontend)

**Navegación:** habilitar **Torneos**. Rutas:
- `#/torneos`: lista.
- `#/torneos/nuevo?plantilla=ID`: crear.
- `#/torneos/:id/:tab`: mesa de control.
- `#/pantalla/torneo/:id/:vista`: pantalla completa para la TV.

### 1. Lista de torneos
- Pestañas **En curso**, **Próximos** y **Finalizados** (los cancelados van en Finalizados, atenuados).
- Tarjetas con el color del juego, nombre, fecha, formato, jugadores (inscritos/cupo), costo de inscripción, ronda actual y, si terminó, el ganador.
- Filtro por juego. Botones **Nuevo torneo** y **Plantillas**.

### 2. Crear o editar torneo (asistente en una sola pantalla)
- **Datos:** juego (tarjetas con su color), nombre (sugerido: "{Juego} semanal {fecha}"), fecha y hora, y formato (tarjetas con una explicación corta de cada uno).
- **Al elegir juego o formato** se cargan los valores de `/defaults`.
- **Secciones:**
  - Partidas: mejor de, minutos por ronda, qué pasa al agotarse el tiempo, permitir empates y puntos.
  - Rondas y corte: rondas (con "Automático: X para N jugadores", que muestra la tabla), Top cut y partido por el tercer lugar.
  - Desempates: preset y orden editable con chips arrastrables si es CUSTOM, piso y tope.
  - Inscripción: costo, cupo, inscripción tardía y registro de mazo.
  - Premios: tabla de rangos con créditos y totales.
  - Notas.
- **Acciones:** "Guardar como plantilla" y "Crear torneo". Al editar en RUNNING, solo los campos permitidos quedan habilitados.

### 3. Mesa de control (`#/torneos/:id/:tab`)
**Encabezado** fijo:
- Nombre, juego, formato, estado y "Ronda X de Y" (o la fase del top cut).
- **Temporizador grande** con iniciar, pausar, +1/+5 min y reiniciar, sincronizado con `serverNow`, con alarma sonora al llegar a 0 y aviso a los 5 minutos.
- **Botón de acción principal**, según `actions`: Iniciar torneo / Siguiente ronda / Iniciar Top N / Finalizar torneo. Si no se puede, el botón se deshabilita y se muestra `actions.reason`.
- Menú "⋯": editar, deshacer ronda, pantalla para TV, imprimir hojas de resultados, cancelar y reabrir (ADMIN).

**Pestañas:**
- **Inscripciones:**
  - Agregar con `CustomerPicker` + "Nuevo cliente" rápido.
  - Si hay costo, muestra el saldo del cliente y una casilla "Cobrar N cr" marcada por defecto. Ante `INSUFFICIENT_CREDITS` ofrece "Inscribir sin cobro (exento)".
  - Lista con avatar, nombre, mazo (editable), estado de pago (cobrado / exento / devuelto), mesa fija, retirado (desde la ronda X) y acciones: quitar (solo antes de iniciar), retirar y deshacer retiro.
  - Contador inscritos/cupo y total recaudado.
- **Ronda** (SWISS/RR):
  - Selector de ronda (por defecto la abierta).
  - Lista de mesas: mesa, jugador 1 (con sus puntos), jugador 2 y botones rápidos grandes **Gana J1 · Empate · Gana J2 · Doble derrota** (Empate oculto si `!allowDraws`).
  - Si `bestOf > 1`, se elige el marcador (2-0, 2-1, 1-2, 0-2, y 1-1 si hay empate).
  - Las mesas pendientes se resaltan, con filtro "Solo pendientes" y progreso "8/12 resultados".
  - Los avisos del motor (revancha forzada, etc.) se muestran arriba.
  - La vista **"¿Dónde me toca?"** lista alfabéticamente por jugador con su mesa y rival.
  - Botón **Imprimir hojas**: una hoja por mesa con nombres y casillas para el resultado y las firmas.
- **Clasificación** (SWISS/RR):
  - Tabla con posición (compartida si aplica), jugador, puntos, V-D-E y las columnas de desempate del preset (OMW%, OOMW%, GW%, OGW% o la suma de cuadrados, en %, con 1 o 2 decimales).
  - Los retirados aparecen atenuados con la etiqueta "Retirado".
  - Si la línea de corte del Top N está activa, se marca y, si hay `tieAtCut`, se avisa.
- **Bracket** (eliminación o top cut):
  - Dibujo visual del bracket por columnas (rondas), con líneas que conectan las partidas; en doble eliminación, el bracket de ganadores arriba y el de perdedores abajo, y la gran final a la derecha.
  - Cada partida es una tarjeta con los dos jugadores, su siembra y el marcador. Al hacer clic en una partida jugable se reporta el resultado.
  - Se resaltan las partidas jugables y el campeón al final.
- **Top cut** (al terminar el suizo de SWISS_TOP): vista previa de las siembras desde `/top-cut/preview`. Si hay `TIE_AT_CUT`, se permite reordenar a mano los empatados (arrastrar) antes de "Iniciar Top N".
- **Penalizaciones:** lista y botón "Registrar penalización" (jugador, tipo y nota, con una explicación del efecto de cada tipo).
- **Resultados** (FINISHED):
  - Podio vistoso (1.º, 2.º, 3.º), tabla final completa con premios pagados y botón **Exportar imagen** (PNG del podio y la tabla, para redes sociales; usar `html-to-image`).
  - Si fue `endedEarly`, se indica.

### 4. Pantalla para TV (`#/pantalla/torneo/:id/:vista`)
- Pantalla completa, sin barra lateral, con tipografía muy grande y el fondo estrellado. Solo lectura. Se actualiza cada 5 s (polling; en la fase 6 será en tiempo real).
- **Vistas** (pestañas grandes o rotación automática opcional cada 20 s):
  - `cruces`: lista "¿dónde me toca?" en 2 o 3 columnas.
  - `reloj`: temporizador gigante con ronda y nombre del torneo.
  - `clasificacion`.
  - `bracket`.
- Se abre desde la mesa de control en una ventana nueva (`window.open`; en Tauri, una ventana nueva del WebView).

### 5. Otras pantallas
- **Ficha del cliente → pestaña Torneos:** historial desde `/api/customers/{id}/tournaments`, con posición (medallas para el top 3), récord y premio.
- **Inicio:** tarjeta de "Torneos" con los que están en curso (ir a la mesa de control) y los próximos.
- **Plantillas:** un diálogo o página sencilla para listar, renombrar y borrar plantillas, y crear un torneo desde una plantilla.

---

## Decisiones de implementación (fase 4)

### Configuración
- La config de POST, PATCH y plantillas puede ser **parcial**: se mezcla campo por campo sobre los valores por defecto del juego y formato, o sobre la config actual.
- **ROUND_ROBIN:**
  - Por defecto usa `round_robin_tiebreak()` (enfrentamiento directo → GW% → OMW%), con `tiebreakPreset = CUSTOM`.
  - La validación de `rounds` (1-20) no se le aplica.
- **Corte efectivo:** `topCut` o el sugerido. Si el sugerido es 0, se usa Top 4 con 8 o más jugadores activos y Top 2 con menos.

### Retiros y penalizaciones
- En ROUND_ROBIN, retirarse o ser descalificado pierde **todas** las partidas pendientes.
- En un bracket, un retirado pierde automáticamente cada partida suya que se vuelva jugable.
- MATCH_LOSS también aplica en la fase de eliminación.
- "Ronda abierta" = la primera ronda con pendientes (o la última, si todas están completas).

### Posiciones finales
- Con `force` en un bracket, los jugadores sin posición toman la **primera posición libre**, compartida.
- `terminado_antes` solo vale 1 si de verdad faltaba algo.

### Rondas, temporizador y avance
- **Deshacer la ronda N:**
  - Los inscritos tarde con `joinedRound > N` pasan a N.
  - Los retirados con `droppedAfterRound ≥ N` pasan a N−1.
- **Temporizador:** cambiar `roundMinutes` en RUNNING actualiza las rondas cuyo temporizador nunca se usó. Las horas se guardan con milisegundos.
- **`actions`:** `canReopen` y `canCancel` ya consideran el rol.

### Cancelación y reapertura
- **Cancel:** procede desde cualquier estado salvo CANCELLED.
- **Reopen:** deja en RUNNING solo la última fase.

### Ledger
- `ledger::create_operation` y `ledger::reverse_operation` trabajan dentro de una transacción abierta. Las usan `/api/operations` y los torneos.
