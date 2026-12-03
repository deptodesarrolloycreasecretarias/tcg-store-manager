# Fase 7: pulido y versión 1.0

Mismas convenciones que las fases anteriores (ver [ARQUITECTURA.md](ARQUITECTURA.md)): JSON camelCase, errores `{error:{code,message}}` en español, créditos y puntos con ≤ 2 decimales.

## A. Estadísticas de metajuego y asistencia

### A.1 Normalización de mazos
- `inscripciones.mazo` es texto libre. Para agrupar se normaliza: recortar, colapsar espacios, sin distinguir mayúsculas ni acentos. El nombre que se muestra es la variante más usada.
- `GET /api/games/{id}/archetypes?q=` (STAFF+) → `[{ name, uses }]`: mazos usados en ese juego, por frecuencia, para autocompletar al inscribir. Máximo 20.

### A.2 `GET /api/stats/metagame?gameId=&from=&to=` (STAFF+)
- `gameId` obligatorio. `from`/`to` fechas `YYYY-MM-DD` (fecha local del torneo; por defecto los últimos 90 días). Solo torneos FINISHED (y RUNNING si `includeRunning=true`).
```ts
type Metagame = {
  gameId: number; from: string; to: string;
  tournaments: number; registrations: number; withDeck: number;   // inscripciones con mazo
  archetypes: {
    name: string; players: number; share: number;                 // share sobre inscripciones con mazo (0–1)
    wins: number; losses: number; draws: number; winRate: number;  // partidas suizo/RR + bracket; BYE no cuenta
    tournamentWins: number; top4: number;                          // posición final 1 / ≤ 4
  }[];                                                             // orden: players ↓, winRate ↓
  matchups: { a: string; b: string; wins: number; losses: number; draws: number }[]; // a vs b desde el punto de vista de a; solo a < b alfabético, sin espejos
};
```

### A.3 `GET /api/stats/attendance?from=&to=&gameId=` (STAFF+)
```ts
type Attendance = {
  byMonth: { month: string; tournaments: number; registrations: number; uniquePlayers: number; newPlayers: number }[]; // newPlayers = primer torneo de su vida en ese mes
  byWeekday: { weekday: number; tournaments: number; avgPlayers: number }[];  // 0 = domingo
  topPlayers: { customerId: number; displayName: string; tournaments: number }[]; // máx. 10
};
```

### A.4 Frontend
- Nueva sección **"Estadísticas"** en el menú (STAFF+), con pestañas **Metajuego** (pastel/barras de participación, tabla de arquetipos con % de victorias, matriz de enfrentamientos) y **Asistencia** (gráficas por mes, por día de la semana, jugadores más constantes). Usa `@mui/x-charts`.
- Al inscribir, el campo "Mazo" autocompleta con `/archetypes`.
- Exportar la gráfica del metajuego como PNG (como el podio).

## B. Calendario

- `GET /api/tournaments` acepta `from` y `to` (`YYYY-MM-DD`, fecha local de `scheduledAt`) además de los filtros actuales.
- Pestaña/alternador **Calendario** en Torneos: cuadrícula mensual con los torneos como fichas del color del juego; clic en un día vacío → crear torneo con esa fecha; clic en una ficha → abrir el torneo.
- **Repetir semanalmente** al crear: "Repetir cada semana hasta …" crea varios torneos iguales (máx. 26). Endpoint `POST /api/tournaments/series` `{ name, gameId, scheduledAt, notes?, config, repeatWeeks }` → `{ created: TournamentSummary[] }` (201), en una sola transacción.
- Público: `GET /api/public/calendar?days=30` → `PublicTournamentSummary[]` de REGISTRATION/RUNNING desde hoy. El portal del jugador y `/tv` muestran "Próximos torneos".

## C. Versión 1.0, actualizador y CI

- Versión **1.0.0** en `tauri.conf.json`, `Cargo.toml` y `package.json` (+ `packageManager: "pnpm@11..."`).
- **Actualizador** (`tauri-plugin-updater` + `tauri-plugin-process`):
  - La clave pública y el endpoint **no se fijan en el repo**: el workflow de Windows los inyecta con `--config` cuando existen la variable `TAURI_UPDATER_PUBKEY` y el secret `TAURI_SIGNING_PRIVATE_KEY`. Endpoint: `https://github.com/<repo>/releases/latest/download/latest.json` (de `github.repository`).
  - En Rust, el plugin solo se registra si la configuración `plugins.updater` existe (la app local de desarrollo y los builds sin claves funcionan igual).
  - Frontend: en **Configuración → Acerca de**, "Buscar actualizaciones"; al abrir la app (ADMIN, ventana local) se busca en segundo plano y se avisa. Antes de instalar se crea un **respaldo automático**; luego se instala y reinicia. Si el plugin no está disponible, se muestra "Las actualizaciones automáticas no están configuradas en esta versión".
  - Workflow: `tauri-action` crea el borrador del release con instaladores, `.sig` y `latest.json` (`includeUpdaterJson`).
- **CI con E2E:** `scripts/gg.sh` ejecuta directo si no hay `distrobox` (o `GG_NO_DISTROBOX=1`); `ci.yml` agrega un job E2E en Ubuntu (Playwright con su Chromium).
- **Documentación:** `docs/INSTALADOR_WINDOWS.md` (activar el actualizador paso a paso), `docs/PRUEBAS_WINDOWS.md` (lista de verificación en una PC real, incluida la red con celulares) y `docs/MANUAL.md` (manual de uso para la tienda, en lenguaje sencillo). README al día.

## D. Revisión general
Tras A–C, una revisión de código completa (correctitud y seguridad) y la batería `scripts/test-all.sh` con un E2E nuevo `e2e/tests/06-fase7.spec.ts`.

## Decisiones de implementación (A y B)

- **Fecha del torneo en las estadísticas:** se usa `COALESCE(iniciado_en, programado_para)` en hora local (igual que el mes del ranking). El filtro `from`/`to` de `GET /api/tournaments` usa `scheduledAt`, como pide B.
- **Rangos:** `to` = hoy por defecto. Metajuego: `from` = `to` − 89 días. Asistencia: desde el día 1 de hace 11 meses (12 meses). Máximo 3660 días; `from > to` o fechas mal formadas → 422.
- **Metajuego:**
  - Normalización con `text::fold` (minúsculas, sin acentos, espacios colapsados); el nombre mostrado es la variante (recortada y con espacios colapsados) más usada; en empate, la menor alfabéticamente.
  - `winRate = wins / (wins + losses + draws)` con 4 decimales; 0 sin partidas. `share` con 4 decimales.
  - Partidas: suizo/RR y bracket. BYE y pendientes no cuentan. La doble derrota suma una derrota a cada arquetipo pero no entra en `matchups`. Los espejos cuentan en el récord del arquetipo (una victoria y una derrota) pero no en `matchups`.
  - `matchups` se ordena por `a`, `b` (comparación de cadenas de los nombres mostrados).
  - `gameId` inexistente → 404; falta `gameId` → 422.
- **Asistencia:** cuenta torneos FINISHED y RUNNING. `byMonth` incluye todos los meses del rango (en cero si no hubo torneos). `newPlayers` = clientes cuyo primer torneo (FINISHED/RUNNING) cae en ese mes; con `gameId`, el primer torneo **de ese juego**. `avgPlayers` con 2 decimales. `topPlayers` ordena por torneos ↓ y nombre ↑. La respuesta incluye además `from`, `to` y `gameId`.
- **`/archetypes`:** excluye torneos CANCELLED y los mazos con salto de línea o de más de 80 caracteres (son listas completas, modo "Lista completa"). El filtro `q` exige todas las palabras (sin acentos). En el frontend el autocompletar se usa solo con registro de mazo "Arquetipo"; con "Lista completa" sigue el campo de texto libre.
- **Series:** `repeatWeeks` es el **número total de torneos** (1–26, el primero incluido). Cada torneo queda a la misma hora local una semana después (si cambia el horario de verano se conserva la hora de reloj). Mismo nombre, notas y config; se registra un `TOURNAMENT_CREATED` por torneo con `series: true`. Fuera de rango → 422 sin crear nada. Temas en tiempo real: `tournaments`, `dashboard`.
- **Calendario público:** `days` por defecto 30, se acota a 1–90. Devuelve todos los RUNNING (aunque se programaran antes de hoy) y los REGISTRATION con `scheduledAt` en `[hoy 00:00, hoy + days)`, RUNNING primero y luego por fecha.
- **Frontend:**
  - Menú **Estadísticas** (`/estadisticas/:tab?`, pestañas `metajuego` y `asistencia`), para STAFF y ADMIN; carga diferida por `@mui/x-charts`. El juego del metajuego va en `?juego=`.
  - Torneos: alternador **Lista / Calendario** (`?modo=calendario&mes=YYYY-MM`). En el calendario, clic en un día de hoy en adelante → `/torneos/nuevo?fecha=YYYY-MM-DD` (18:00); los días pasados no crean torneos.
  - "Repetir cada semana hasta…" calcula los torneos hasta la "Última fecha" (inclusive); el botón cambia a "Crear N torneos" y al terminar abre el calendario de ese mes.
  - "Próximos torneos" en `/jugador` y `/tv` muestra solo REGISTRATION que no aparezcan ya en la lista de hoy.
