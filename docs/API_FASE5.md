# TCG Store Manager: contrato de la fase 5 (ranking mensual)

Este documento amplía [ARQUITECTURA.md](ARQUITECTURA.md), [API_FASE2.md](API_FASE2.md) y [API_FASE4.md](API_FASE4.md). Se mantienen las mismas convenciones.

## Reglas de negocio
1. **Origen de los puntos:** se ganan **al cerrar un torneo** (`POST /finish`), dentro de la misma transacción. Al **reabrir** o **cancelar** un torneo, sus puntos se borran; al volver a cerrarlo, se recalculan.
2. **Mes de los puntos:** es el mes local de `iniciado_en` del torneo (o de `programado_para` si no tiene). Un torneo que empezó el 31 a las 20:00 y terminó pasada la medianoche cuenta para ese mes.
3. **Tablas versionadas:**
   - Cada tabla tiene `vigente_desde` (fecha local). Para un torneo se usa la tabla **del juego** con la mayor `vigente_desde` ≤ fecha del torneo; si no hay, la **general** (`juego_id NULL`) con el mismo criterio.
   - Cambiar la tabla no recalcula lo ya asignado, salvo que el ADMIN lo pida explícitamente con "Recalcular mes".
4. **Top mensual:**
   - **General:** suma los puntos de todos los juegos.
   - **Por juego:** solo los de ese juego.
   - **Mismos puntos = misma posición** (1, 2, 2, 4). Dentro del empate se ordena por nombre, solo para mostrar.
5. **Precisión:** los puntos admiten **2 decimales** (p. ej. 0.5 por empate). En la BD se guardan como INTEGER en centésimos, igual que los créditos, y en la API como `number`.
6. **Torneos que no cuentan:** un torneo con `config.countsForRanking = false` no genera puntos. Es un campo nuevo de `TournamentConfig`, `true` por defecto, y se acepta su ausencia en configs ya guardadas.
7. **Multiplicador:** `config.pointsMultiplier` multiplica **todos** los puntos del torneo, y se redondea a centésimos al final de cada concepto.

## Reglas de una tabla (`PointsRules`)
```ts
type PointsRules = {
  participation: number;     // por jugar el torneo (incluye a los retirados)
  perWin: number;            // por partida ganada (suizo/RR y bracket; el BYE cuenta como victoria)
  perDraw: number;           // por empate
  placements: { from: number; to: number; points: number }[]; // por posición final, rangos sin traslape
  minPlayersForPlacements: number; // si el torneo tuvo menos jugadores, no hay puntos por posición (0 = siempre)
};
```

**Validación:**
- Todos los valores van de 0 a 1000, con 2 decimales.
- Los rangos de `placements` cumplen `1 ≤ from ≤ to ≤ 256` y no se traslapan.
- `minPlayersForPlacements` va de 0 a 256.

**Tabla general inicial** (se crea en la migración con `vigente_desde = '2000-01-01'`):
```json
{ "participation": 1, "perWin": 1, "perDraw": 0.5,
  "placements": [{"from":1,"to":1,"points":10},{"from":2,"to":2,"points":7},{"from":3,"to":4,"points":5},{"from":5,"to":8,"points":3}],
  "minPlayersForPlacements": 4 }
```

**Cálculo por inscripción** (incluye a los retirados):
- **PARTICIPACION:** `participation`.
- **VICTORIAS:** `perWin × victorias`. Las victorias cuentan las partidas de todas las fases y los BYE.
- **EMPATES:** `perDraw × empates`.
- **POSICION:** los puntos del rango que contenga `posicion_final`. Solo aplica si el número de inscritos ≥ `minPlayersForPlacements`.

Cada concepto se multiplica por `pointsMultiplier`. Los conceptos con 0 puntos no se guardan.

---

## Esquema SQL (migración `0004_ranking.sql`)
```sql
CREATE TABLE tablas_puntos (
  id INTEGER PRIMARY KEY,
  juego_id INTEGER REFERENCES juegos(id),     -- NULL = general
  vigente_desde TEXT NOT NULL,                -- 'YYYY-MM-DD' (local)
  reglas TEXT NOT NULL,                       -- JSON PointsRules
  creado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  creado_en TEXT NOT NULL
);
CREATE UNIQUE INDEX ux_tablas_puntos ON tablas_puntos(COALESCE(juego_id, 0), vigente_desde);

CREATE TABLE puntos_ranking (
  id INTEGER PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  juego_id INTEGER REFERENCES juegos(id),     -- NULL solo en ajustes generales
  torneo_id INTEGER REFERENCES torneos(id),   -- NULL en ajustes
  tabla_id INTEGER REFERENCES tablas_puntos(id),
  concepto TEXT NOT NULL CHECK (concepto IN ('PARTICIPACION','VICTORIAS','EMPATES','POSICION','AJUSTE')),
  unidades INTEGER,                           -- nº de victorias/empates o la posición, según el concepto
  puntos_c INTEGER NOT NULL,                  -- centésimos, con signo (los ajustes pueden ser negativos)
  mes TEXT NOT NULL,                          -- 'YYYY-MM'
  nota TEXT,                                  -- motivo del ajuste
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  creado_en TEXT NOT NULL
);
CREATE INDEX idx_puntos_mes ON puntos_ranking(mes, juego_id, cliente_id);
CREATE INDEX idx_puntos_torneo ON puntos_ranking(torneo_id);
CREATE INDEX idx_puntos_cliente ON puntos_ranking(cliente_id, mes);
```
Además, la migración inserta la tabla general inicial.

---

## Tipos (TypeScript)
```ts
type PointsTable = {
  id: number; gameId: number | null; gameName: string | null; effectiveFrom: string; // 'YYYY-MM-DD'
  rules: PointsRules; inUse: boolean;   // inUse = existen puntos calculados con esta tabla
  createdBy: string | null; createdAt: string;
};

type RankingRow = {
  rank: number; customerId: number; displayName: string; name: string; nickname: string | null;
  hasPhoto: boolean; photoVersion: string | null;
  points: number;
  tournaments: number;   // torneos FINISHED del rango (y juego) en los que participó
  wins: number; draws: number; losses: number;
  bestPosition: number | null; podiums: number; // podiums = veces en posición 1..3
};

type Ranking = {
  from: string; to: string;        // 'YYYY-MM'
  gameId: number | null;           // null = general
  rows: RankingRow[];
  totalPlayers: number;
  tournamentsCount: number;        // torneos que dieron puntos en el rango
};

type PointsEntry = {               // detalle de los puntos de un cliente
  id: number; month: string; gameId: number | null; gameName: string | null;
  tournamentId: number | null; tournamentName: string | null;
  concept: "PARTICIPACION" | "VICTORIAS" | "EMPATES" | "POSICION" | "AJUSTE";
  units: number | null; points: number; note: string | null; userName: string | null; createdAt: string;
};
```

## Endpoints

### Ranking (STAFF+)
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/ranking?month=YYYY-MM&to=YYYY-MM&gameId=&limit=100` | `Ranking`. Sin `month` se usa el mes actual (local). `to` (opcional, ≥ `month`, máximo 12 meses) suma un rango. Sin `gameId` = general |
| GET | `/api/ranking/months` | `string[]`: meses con puntos, del más reciente al más antiguo, siempre incluido el mes actual |
| GET | `/api/customers/{id}/ranking?year=YYYY` | `{ year, months: [{ month, general: { points, rank } \| null, byGame: [{ gameId, gameName, gameColor, points, rank }] }], entries: PointsEntry[] }`. Solo los meses con puntos; `entries` del año, del más reciente al más antiguo |

### Administración de puntos (ADMIN)
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/points-tables` | `PointsTable[]` (todas las versiones), agrupadas por juego (general primero) y por `effectiveFrom` ↓ |
| POST | `/api/points-tables` | `{ gameId: number \| null, effectiveFrom, rules }` → `PointsTable` (201). Si ya existe una versión con el mismo juego y fecha → 409 |
| PATCH | `/api/points-tables/{id}` | `{ effectiveFrom?, rules? }`, solo si `!inUse` (si no → 409 "Ya se usó para calcular puntos; crea una nueva versión") |
| DELETE | `/api/points-tables/{id}` | Solo si `!inUse`, y nunca la última tabla general (409) → 204 |
| GET | `/api/points-tables/applicable?gameId=&date=YYYY-MM-DD` | La `PointsTable` que se aplicaría. **STAFF+** (para mostrarla en el torneo) |
| POST | `/api/ranking/adjustments` | `{ customerId, gameId: number \| null, month, points, note }` (`points` ≠ 0, de −1000 a 1000; `note` de 3 a 200) → `PointsEntry` (201) |
| DELETE | `/api/ranking/adjustments/{id}` | Borra un ajuste (solo concepto AJUSTE) → 204 |
| POST | `/api/ranking/recalculate` | `{ month }`: borra y recalcula los puntos de **todos** los torneos FINISHED de ese mes con la tabla vigente en su fecha. Los ajustes no se tocan → `{ tournaments: number, entries: number }` |

### Cambios en endpoints existentes
- **`TournamentConfig.countsForRanking: boolean`**, `true` por defecto, en `/defaults`, validación y merge.
- **`Registration.rankingPoints: number | null`:** suma de los puntos de ranking de esa inscripción en el torneo. Es null si el torneo no está FINISHED o no cuenta para el ranking.
- **`TournamentDetail.tournament.pointsTableId: number | null`:** la tabla usada (si ya se calcularon puntos).
- **`GET /api/dashboard`:** se agrega `ranking: { month, top: RankingRow[] }` con el **top 5 general** del mes actual.
- **`reopen` y `cancel`:** borran los puntos del torneo. **`finish`:** los calcula, salvo que `countsForRanking` sea false.
- **Actividad (nuevas acciones):** `POINTS_TABLE_SAVED`, `POINTS_TABLE_DELETED`, `RANKING_ADJUSTED`, `RANKING_ADJUSTMENT_DELETED`, `RANKING_RECALCULATED`.

---

## Pantallas (frontend)

### 1. Ranking (`#/ranking`)
- **Encabezado:**
  - Selector de mes con flechas ◀ ▶ y un menú con los meses de `/api/ranking/months`; por defecto, el mes actual.
  - Interruptor **Mes / Rango**. En Rango se eligen dos meses, con atajos "Este trimestre" y "Este año".
  - Acciones: **Pantalla TV**, **Exportar imagen** y (ADMIN) **Ajustar puntos** y **Recalcular mes**.
- **Pestañas:** **General** y luego una por juego activo, con el color de cada juego.
- **Contenido:**
  - **Podio** vistoso del top 3, con foto o avatar, puntos y medallas; si hay empates, el podio muestra a todos los empatados.
  - Debajo, la **tabla**: posición (con "=" si es compartida), jugador, puntos (destacados), torneos, V-E-D, mejor posición y podios.
  - Clic en una fila → ficha del cliente.
  - Estado vacío amable si no hay puntos ese mes.
- **Exportar imagen:** PNG del podio y el top 10 con el logo, el mes y el juego (`html-to-image`, ya instalado).

### 2. Pantalla TV del ranking (`#/pantalla/ranking?mes=YYYY-MM`)
- Fuera del layout principal: tipografía enorme, fondo estrellado y logo.
- Rota cada 20 s entre General y cada juego (se puede fijar uno con `&juego=ID`). Se actualiza cada 30 s.
- Muestra el top 10 con un podio grande.
- **En Tauri:** se abre en una ventana nativa con un comando nuevo `open_ranking_window`, que se agrega en esta fase y es análogo a `open_tv_window`. La URL es `index.html#/pantalla/ranking?mes=…&s=TOKEN` y la etiqueta `tv-ranking`. **En el navegador:** con `window.open`.

### 3. Configuración → pestaña "Puntos" (ADMIN)
- **Lista de tablas**, agrupada en General y cada juego. Cada una con su "vigente desde", si está "En uso" (candado) y un resumen corto ("1 por participar · 1 por victoria · 10/7/5/3 por posición").
- **Editor** (diálogo):
  - Juego (General o uno), vigente desde (fecha), participación, por victoria, por empate, rangos por posición (agregar o quitar filas) y mínimo de jugadores para dar puntos por posición.
  - **Vista previa:** ejemplo de cuántos puntos daría al 1.º, 2.º, 5.º y a un jugador 2-1 en un torneo de 16.
- Las tablas en uso no se editan: se ofrece **"Crear nueva versión"**, que precarga sus reglas con fecha de hoy.
- Explicación breve de cómo se elige la tabla (por juego > general, por fecha).

### 4. Otras pantallas
- **Ficha del cliente → pestaña "Ranking":**
  - Selector de año.
  - Gráfica sencilla de puntos por mes (barras apiladas por juego, `@mui/x-charts`, ya instalado) y tabla con mes, posición general y posición por juego.
  - Debajo, el detalle de `entries`. El ADMIN puede borrar ajustes y agregar uno.
- **Torneo → pestaña Resultados:**
  - Columna **Pts. ranking**. Si el torneo no cuenta, una nota "Este torneo no cuenta para el ranking".
  - En el formulario del torneo: casilla **"Cuenta para el ranking"**, multiplicador de puntos y una línea informativa con la tabla que se aplicará (`/points-tables/applicable`).
- **Inicio:** tarjeta **"Top del mes"** con el top 5 general (desde `dashboard.ranking`) y el enlace "Ver ranking".
- **Navegación:** habilitar **Ranking**.

---

## Decisiones de implementación (fase 5)

### Top y estadísticas
- Las estadísticas del top y `tournamentsCount` cuentan **solo los torneos que dieron puntos** en el rango y juego.
- Aparecen en el top los clientes con cualquier registro en el rango, aunque sumen 0 o negativo.

### Tablas de puntos
- **Sin tabla aplicable:** el torneo no da puntos y `/applicable` responde 404.
- **La general más antigua no se puede borrar** (409), porque garantiza que todo torneo tenga una tabla.
- **Recalcular mes:** recalcula los torneos FINISHED de ese mes y no toca los ajustes.

### Torneos
- `countsForRanking` y `pointsMultiplier` se pueden cambiar con el torneo en RUNNING, porque los puntos se calculan al cerrar.

### Detalles de la API
- `general` en `/customers/{id}/ranking` nunca es null cuando el mes aparece.
- `PARTICIPACION` va con `units` en null.
- Borrar un registro que no es AJUSTE responde 409.
- `limit` va de 1 a 1000.
