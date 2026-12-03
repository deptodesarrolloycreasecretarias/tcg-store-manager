# Fase 6: modo red

Contrato entre backend (Rust) y frontend (React). Complementa [ARQUITECTURA.md](ARQUITECTURA.md), [API_FASE4.md](API_FASE4.md) y [API_FASE5.md](API_FASE5.md). Mismas convenciones: JSON camelCase, errores `{error:{code,message}}` en español, horas ISO UTC.

## Objetivo

- La PC principal puede abrir un **servidor en la red local** con un interruptor. Muestra la dirección y códigos QR.
- Los otros dispositivos **no instalan nada**: abren la dirección en el navegador.
  - **Staff** (con PIN): la misma app, limitada por su rol.
  - **TV / pantalla** (sin PIN): cruces, reloj, clasificación, bracket y top del mes.
  - **Jugadores** (sin cuenta): ven su mesa, rival, tiempo y posiciones y, si el torneo lo permite, reportan su resultado.
- **Tiempo real** por WebSocket: cualquier cambio se refleja al instante en todos los dispositivos (incluida la ventana local).
- **Seguridad:** solo red local, PIN, el administrador solo entra desde la PC principal (salvo que se permita), el servidor se apaga con un clic y las sesiones conectadas se pueden ver y cerrar.
- Pendientes de fases anteriores que se resuelven aquí: temporizador del top cut en el servidor y rol PANTALLA de solo lectura.

---

## 1. Dos servidores, un router

- El servidor **local** sigue igual: `127.0.0.1:<serverPort>` (7777), CORS para los orígenes de Tauri/Vite. Lo usa la ventana de la app.
- El servidor **LAN** es opcional: `0.0.0.0:<lanPort>` (por defecto **7780**; si está ocupado, prueba los 10 siguientes). Sirve:
  - la misma API (`/api/...`),
  - el WebSocket (`/api/events`),
  - y el **frontend compilado** para cualquier otra ruta (`/` → `index.html`; archivo inexistente → `index.html`). `index.html` con `Cache-Control: no-cache`; `assets/*` con caché larga.
  - Sin CORS (mismo origen). Encabezados `X-Content-Type-Options: nosniff` y `X-Frame-Options: DENY`.
- **Origen de la petición:** cada router agrega una extensión `RequestOrigin::Local | RequestOrigin::Lan` según el listener (no según la IP). Ambos usan `into_make_service_with_connect_info::<SocketAddr>()` para conocer la IP del cliente.
- **Archivos del frontend:** `AppState` lleva un proveedor opcional `static_assets` (trait u `Arc<dyn Fn(&str) -> Option<StaticAsset>>`, con `bytes` y `mime`):
  - En Tauri: `app.asset_resolver().get(path)`.
  - En `examples/api_server.rs`: carpeta `GG_STATIC_DIR` o, si no se define, `./dist` si existe.
  - Si no hay proveedor, las rutas que no son `/api` responden 404 con un HTML mínimo "Frontend no disponible".
- **Arranque:** si `lanEnabled` está guardado en `true`, el servidor LAN arranca solo al abrir la app (también en `api_server`). Un fallo al enlazar no impide arrancar; queda en `error` del estado de red.
- **Apagar:** apagado ordenado (`with_graceful_shutdown`), se cierran los WebSocket que llegaron por LAN y se **borran las sesiones con origen LAN**.
- Una función de la biblioteca (p. ej. `start_app(data_dir, static_assets)`) prepara estado, servidor local y LAN, y la usan tanto Tauri como `api_server`, para que las pruebas E2E cubran lo mismo que la app.

### Configuración nueva (`configuracion`)

| Clave | Tipo | Defecto | Notas |
|---|---|---|---|
| `lanEnabled` | bool | `false` | Solo se cambia con `PUT /api/network` |
| `lanPort` | u16 | `7780` | 1024–65535 y distinto de `serverPort` |
| `lanAllowAdmin` | bool | `false` | Si es `false`, un ADMIN no puede iniciar sesión ni usar la API desde la red |

`GET /api/settings` las incluye; `PUT /api/settings` las ignora (o 422) — se cambian solo por `/api/network`.

---

## 2. Migración `0005_red.sql`

```sql
ALTER TABLE sesiones ADD COLUMN origen TEXT NOT NULL DEFAULT 'LOCAL' CHECK (origen IN ('LOCAL','LAN'));
ALTER TABLE sesiones ADD COLUMN ip TEXT;
ALTER TABLE sesiones ADD COLUMN ultimo_uso TEXT;

-- Temporizador de las fases de eliminación (top cut y eliminación directa/doble).
ALTER TABLE fases ADD COLUMN temporizador_duracion INTEGER;
ALTER TABLE fases ADD COLUMN temporizador_inicio TEXT;
ALTER TABLE fases ADD COLUMN temporizador_acumulado INTEGER NOT NULL DEFAULT 0;

CREATE TABLE reportes_jugador (
    id               INTEGER PRIMARY KEY,
    torneo_id        INTEGER NOT NULL REFERENCES torneos (id),
    partida_id       INTEGER REFERENCES partidas (id),   -- suizo / RR
    fase_id          INTEGER REFERENCES fases (id),      -- eliminación
    bracket_match_id TEXT,                               -- id del match en el bracket JSON
    inscripcion_id   INTEGER NOT NULL REFERENCES inscripciones (id),
    resultado        TEXT NOT NULL CHECK (resultado IN ('P1_WIN','P2_WIN','DRAW')),
    juegos           TEXT,                               -- JSON {p1,p2,draws} o NULL
    estado           TEXT NOT NULL DEFAULT 'PENDING' CHECK (estado IN ('PENDING','APPLIED','REJECTED','SUPERSEDED')),
    ip               TEXT,
    creado_en        TEXT NOT NULL,
    resuelto_en      TEXT,
    CHECK ((partida_id IS NOT NULL) <> (bracket_match_id IS NOT NULL))
);
CREATE INDEX idx_reportes_torneo ON reportes_jugador (torneo_id, estado);
```

(Ajustar tipos si `bracket_match_id` es numérico en el motor; lo importante es poder ubicar el match.)

---

## 3. Roles y permisos

- **PANTALLA = solo lectura de pantallas.** Hoy el backend lo trata como STAFF; se corrige en el extractor `AuthUser`: si el rol es PANTALLA, solo se permiten (por `MatchedPath`):
  - `GET /api/auth/me`, `POST /api/auth/logout`, `GET /api/settings/public`, `GET /api/games`,
  - `GET /api/tournaments`, `GET /api/tournaments/{id}`, `GET /api/tournaments/{id}/standings`,
  - `GET /api/ranking`, `GET /api/ranking/months`.
  - Cualquier otra → 403 "El usuario Pantalla solo puede ver las pantallas".
  - (En la práctica las pantallas usan la API pública, sección 5; el rol queda por si alguien inicia sesión con él.)
- **ADMIN desde la red:** con `lanAllowAdmin=false`:
  - `POST /api/auth/login` desde LAN con un ADMIN → 403 "Los administradores solo pueden entrar desde la PC principal".
  - `GET /api/auth/users` desde LAN omite a los ADMIN.
  - Cualquier petición autenticada de un ADMIN que llegue por LAN → 403 (por si se cambió el ajuste con sesiones abiertas).
- **Sesiones:** el login guarda `origen` e `ip`. La renovación (como máximo una escritura por minuto) también actualiza `ultimo_uso`. Una sesión LAN usada cuando el servidor LAN está apagado → 401.
- `AuthUser` expone `origin` para los handlers.

---

## 4. Endpoints de red (ADMIN)

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/network` | `NetworkStatus` |
| PUT | `/api/network` | `{ enabled?, port?, allowAdmin? }` → `NetworkStatus`. **Solo desde LOCAL** (desde LAN → 403 "Esto solo se cambia desde la PC principal"). Encender enlaza el puerto; si no se puede → 409 con el motivo y `lanEnabled` queda en `false`. Cambiar el puerto con el servidor encendido lo reinicia. |
| GET | `/api/network/sessions` | `NetworkSession[]` sesiones vigentes, más reciente primero |
| DELETE | `/api/network/sessions/{id}` | Cierra la sesión: la borra y manda `revoked` a sus WebSocket → 204. La sesión propia → 409 |

```ts
type NetworkStatus = {
  enabled: boolean;              // guardado
  running: boolean;              // escuchando ahora
  port: number | null;           // puerto real (puede diferir del configurado)
  configuredPort: number;
  allowAdmin: boolean;
  addresses: string[];           // "http://192.168.1.20:7780/" por cada IPv4 privada (sin loopback); orden: 192.168 → 10. → 172.16-31
  error: string | null;          // último error al enlazar
  callerOrigin: "LOCAL" | "LAN";
  connectedClients: number;      // WebSocket abiertos (locales + LAN)
};

type NetworkSession = {
  id: number;                    // rowid de `sesiones`
  userName: string; role: Role;
  origin: "LOCAL" | "LAN"; ip: string | null; device: string | null;
  createdAt: string; lastSeenAt: string | null;
  current: boolean;              // es la sesión que hace la petición
  live: boolean;                 // tiene un WebSocket abierto
};
```

- Las IPs se obtienen con una crate ligera (p. ej. `if-addrs` o `local-ip-address`).
- Actividad: `RED_ENCENDIDA`, `RED_APAGADA`, `SESION_CERRADA`.

---

## 5. API pública (sin autenticación, en ambos servidores)

Solo lectura, salvo el reporte de jugadores. Nunca expone teléfono, correo, saldo, notas, mazo ni `customerId` de las inscripciones.

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/public/info` | `{ storeName, primaryColor, secondaryColor, serverNow }` |
| GET | `/api/public/tournaments` | `PublicTournamentSummary[]`: RUNNING, más los REGISTRATION de hoy y los FINISHED de hoy (fecha local), RUNNING primero |
| GET | `/api/public/tournaments/{id}` | `PublicTournamentDetail`. CANCELLED → 404. REGISTRATION/FINISHED también se pueden ver |
| GET | `/api/public/tournaments/{id}/registrations/{regId}/photo` | Foto del cliente de esa inscripción (404 si no tiene) |
| POST | `/api/public/tournaments/{id}/reports` | Reporte de un jugador (sección 6) |
| GET | `/api/public/ranking?month=&gameId=` | Igual que `/api/ranking` pero `rows` limitado a 50 y sin datos privados |
| GET | `/api/public/ranking/photos/{customerId}` | Foto, solo si ese cliente aparece en el ranking de algún mes (si no → 404) |

```ts
type PublicTournamentSummary = {
  id: number; name: string; gameId: number; gameName: string; gameColor: string;
  format: TournamentFormat; status: TournamentStatus; scheduledAt: string;
  playersCount: number; currentRound: number | null; totalRounds: number | null;
  selfReport: boolean;
};

type PublicRegistration = {
  id: number; displayName: string; hasPhoto: boolean; photoVersion: string | null;
  droppedAfterRound: number | null; finalPosition: number | null;
};

type PublicTournamentDetail = {
  tournament: PublicTournamentSummary & {
    bestOf: 1 | 3 | 5; topBestOf: 1 | 3 | 5; allowDraws: boolean;
    winner: { registrationId: number; name: string } | null;
  };
  registrations: PublicRegistration[];
  phases: Phase[];                // mismo tipo de la fase 4 (incluye `timer` nuevo, ver 7)
  standings: { phaseId: number; rows: (Omit<StandingView, "customerId">)[] } | null; // fase SWISS/RR, si existe
  pendingReports: { matchKind: "ROUND" | "BRACKET"; matchId: string; registrationId: number; result: "P1_WIN" | "P2_WIN" | "DRAW" }[];
  serverNow: string;
};
```

- `Phase` y el `Bracket` llevan solo ids de inscripción; el frontend resuelve nombres con `registrations`.
- `matchId` en reportes es string para cubrir ambos tipos (`"123"` para partida de ronda, el id del bracket para eliminación).

---

## 6. Reporte de resultados por jugadores

- Nueva opción de torneo **`config.selfReport: boolean`** (defecto `false`). Se puede cambiar también en RUNNING. Aparece en `TournamentSummary`/`PublicTournamentSummary` como `selfReport`.
- `POST /api/public/tournaments/{id}/reports`:
  ```ts
  { matchKind: "ROUND" | "BRACKET"; matchId: string; registrationId: number;
    result: "P1_WIN" | "P2_WIN" | "DRAW"; games?: { p1: number; p2: number; draws: number } }
  ```
  → 201 `{ status: "PENDING" | "APPLIED" | "CONFLICT"; message: string }`
- **Validaciones** (409/422 con mensaje claro):
  - Torneo RUNNING y `selfReport` activo.
  - `ROUND`: la partida es de la **ronda abierta** de la fase SWISS/RR activa y sigue PENDING. `BRACKET`: el match es jugable (ambos jugadores, sin resultado) en la fase de eliminación activa. Ya capturado → 409 "El resultado ya fue capturado por el staff".
  - `registrationId` es uno de los dos jugadores de esa partida.
  - `DRAW` solo en ROUND y si `allowDraws`. `games` con las mismas reglas que el staff.
  - Límite: 20 reportes por minuto por IP → 429.
- **Lógica:**
  - Un jugador que reporta de nuevo reemplaza su reporte PENDING anterior de esa partida (el anterior pasa a SUPERSEDED).
  - Si **los dos jugadores** tienen un reporte PENDING con el **mismo resultado y marcador** → se aplica automáticamente con la misma función de servicio que usa el staff (sin usuario, actividad "Resultado reportado por los jugadores"). Ambos pasan a APPLIED → `status: "APPLIED"`.
  - Si hay reporte del rival y no coincide → `status: "CONFLICT"`, ambos siguen PENDING para que decida el staff.
  - Si solo hay uno → `status: "PENDING"` ("Esperando a que tu rival confirme o a que el staff lo capture").
  - Cuando el staff captura o corrige el resultado de una partida (o se deshace la ronda), los reportes PENDING de esa partida pasan a SUPERSEDED.
- **Para el staff** (STAFF+):
  - `TournamentDetail` agrega `pendingReports: PlayerReport[]` (solo PENDING).
  - `POST /api/tournaments/{id}/reports/{reportId}/accept` → aplica ese resultado (con `games` del reporte) → `TournamentDetail`. Los demás PENDING de la partida pasan a SUPERSEDED.
  - `POST /api/tournaments/{id}/reports/{reportId}/reject` → REJECTED → `TournamentDetail`.

```ts
type PlayerReport = {
  id: number; matchKind: "ROUND" | "BRACKET"; matchId: string;
  table: number | null; round: number | null;      // mesa y ronda si es suizo/RR
  registrationId: number; displayName: string;
  result: "P1_WIN" | "P2_WIN" | "DRAW"; games: { p1: number; p2: number; draws: number } | null;
  conflict: boolean;                                // el rival reportó algo distinto
  createdAt: string; ip: string | null;
};
```

---

## 7. Temporizador de las fases de eliminación

- Al crear una fase SINGLE_ELIM/DOUBLE_ELIM se crea su temporizador detenido con `topRoundMinutes` (top cut) o `roundMinutes` (torneo de eliminación pura). `null` = sin tiempo.
- `Phase` agrega `timer: TimerState | null` (siempre `null` en SWISS/RR, que usan el temporizador de cada ronda).
- `PATCH /api/tournaments/{id}/phases/{phaseId}/timer` con el mismo cuerpo y reglas que el de rondas → `Phase`. Solo fases de eliminación RUNNING.
- Cambiar `topRoundMinutes`/`roundMinutes` en RUNNING actualiza el temporizador si nunca se usó.

---

## 8. Tiempo real: `GET /api/events` (WebSocket)

- En ambos servidores. Token opcional en la URL: `/api/events?token=...` (el navegador no puede mandar encabezados en WebSocket).
  - Con token válido: canal **autenticado** (todos los temas). Si la sesión se cierra o expira, se manda `revoked` y se cierra.
  - Sin token (o inválido): canal **público** (solo `tournament:*`, `tournaments`, `ranking`, `settings`).
  - PANTALLA recibe lo mismo que el público.
- Mensajes del servidor (texto JSON):
  ```ts
  type ServerEvent =
    | { type: "hello"; serverNow: string; authenticated: boolean }
    | { type: "invalidate"; topics: string[] }
    | { type: "revoked" };
  ```
  Ping cada 30 s. El cliente no necesita enviar nada.
- **Emisión:** una capa (middleware) en el router, tras cada respuesta 2xx de método distinto de GET, calcula los temas por la ruta y los publica en un `tokio::sync::broadcast` de `AppState`. Tabla mínima:

| Ruta mutada | Temas |
|---|---|
| `POST /api/tournaments`, `POST/DELETE /api/tournament-templates*` | `tournaments`, `dashboard` |
| `/api/tournaments/{id}/matches/*`, `bracket/*`, `rounds/*`, `phases/*`, `penalties`, `reports/*` | `tournament:{id}` |
| `/api/tournaments/{id}` (PATCH), `start`, `top-cut`, `registrations*` | `tournament:{id}`, `tournaments`, `dashboard`, `credits` |
| `finish`, `reopen`, `cancel` | `tournament:{id}`, `tournaments`, `dashboard`, `credits`, `ranking` |
| `/api/customers*`, `/api/operations*`, `/api/products*` | `customers`, `credits`, `dashboard` |
| `/api/ranking*`, `/api/points-tables*` | `ranking`, `dashboard` |
| `/api/settings`, `/api/network` | `settings` |
| `/api/users*` | `users` |
| `/api/backups/*/restore` | `*` (recargar todo) |
| reporte público aplicado o pendiente | `tournament:{id}` |

- Se agrupan ráfagas: si se publican varios temas en < 150 ms se pueden juntar en un solo mensaje (opcional).
- `connectedClients` y `live` salen de un registro de conexiones en `AppState`.

---

## 9. Frontend

1. **Configuración → Red** (ADMIN):
   - Interruptor "Abrir en la red local", puerto, "Permitir administradores desde la red".
   - Estado (escuchando / apagado / error) y direcciones.
   - **Tres códigos QR** (librería `qrcode`): Staff `http://ip:puerto/#/login`, Pantalla `…/#/tv`, Jugadores `…/#/jugador`, con botón de imprimir hoja de QR.
   - Ayuda del firewall de Windows: la primera vez Windows pregunta; marcar **solo "Redes privadas"**. La red Wi-Fi de la tienda debe estar como privada.
   - Lista de dispositivos conectados (`/api/network/sessions`) con "Desconectar".
   - Desde un cliente LAN la pestaña se ve en solo lectura ("Solo se cambia desde la PC principal").
2. **Tiempo real:** un hook global (`useLiveEvents`) abre el WebSocket (URL base `http→ws`), reconecta con espera creciente y traduce temas a `invalidateQueries`. Con conexión activa, los `refetchInterval` existentes se alargan (o se apagan) para no duplicar. `revoked` → cerrar sesión con aviso "Se cerró tu sesión desde la PC principal". Indicador discreto de conexión en la barra cuando la app corre en navegador (LAN).
3. **Pantallas públicas (sin sesión):** `/pantalla/torneo/:id/:vista?` y `/pantalla/ranking` pasan a usar la API pública y dejan de exigir sesión. Nueva ruta **`/tv`**: elige torneo en curso (y vista) o el ranking, pantalla completa, sin barra.
4. **Portal del jugador `/jugador`** (celular primero):
   - Elegir torneo (de `/api/public/tournaments`) y "¿Quién eres?" con búsqueda por nombre; se recuerda en `localStorage` por torneo.
   - Mi mesa y rival en grande, ronda, reloj sincronizado con `serverNow`, mis resultados, clasificación y bracket.
   - Si `selfReport`: "Reportar resultado" (gané / perdí / empate, marcador si BO3/BO5), confirmación y estado del reporte ("Esperando a tu rival", "Aplicado", "Tu rival reportó otra cosa: avisa al staff").
5. **Control del torneo (staff):** aviso/insignia con los reportes pendientes; en cada partida "Reportado: P1 gana 2-1 · Aceptar / Rechazar", conflictos resaltados. Opción "Los jugadores pueden reportar resultados" en el formulario (también en RUNNING).
6. **Top cut:** el temporizador usa el del servidor (sección 7) en lugar del cronómetro local.
7. **Rol PANTALLA:** tras iniciar sesión va directo a `/tv`; sin menú.
8. **Navegador (LAN):** "Abrir pantalla TV" abre una pestaña nueva con la ruta pública (en Tauri sigue la ventana aparte). CSV y PNG se descargan con el navegador.
9. El mock de desarrollo (`VITE_MOCK_API=1`) debe seguir funcionando: mocks mínimos de los endpoints nuevos y sin WebSocket.

---

## 10. Pruebas

- **Backend** (`tests/fase6.rs`): PANTALLA bloqueado fuera de la lista; ADMIN desde LAN bloqueado/permitido; encender/apagar LAN (puerto libre, borra sesiones LAN); API pública sin datos privados; WebSocket público vs autenticado y `revoked`; temas emitidos; autorreporte (pendiente, conflicto, aplicación automática, superseded al capturar staff, validaciones, 429); temporizador de fase.
- **E2E** (`e2e/tests/05-fase6.spec.ts`, lo escribe el integrador): el `api_server` arranca la LAN en `7780` sirviendo `dist/`, y los navegadores de prueba entran por `http://127.0.0.1:7780` como clientes de red.

---

## Decisiones de implementación (backend)

### Arranque y servidores
- `tcg_store_manager_lib::start_app(data_dir, static_assets) -> RunningApp { state, local_addr }` la usan Tauri y `api_server`. Tauri pasa `app.asset_resolver()`; `api_server` usa `GG_STATIC_DIR` o `./dist` (relativo al cwd).
- `api_server` acepta además `GG_LAN_ENABLE=1`, `GG_LAN_PORT=<puerto>` y `GG_LAN_ALLOW_ADMIN=1`: se guardan en `configuracion` antes de arrancar (para las E2E: `GG_LAN_ENABLE=1` levanta la red en 7780). Imprime `Red local escuchando en http://0.0.0.0:<puerto>/` o el error.
- Routers: `build_router(state)` (local, con CORS) y `build_router_for(state, RequestOrigin::Lan)` (sin CORS, `nosniff` + `X-Frame-Options: DENY`, fallback al frontend). En el servidor local las rutas que no existen siguen respondiendo JSON 404 (no sirve el frontend).
- Sin `ConnectInfo` (pruebas con `oneshot`) la IP queda en `null`; sin la extensión de origen se asume `LOCAL`.
- Archivos estáticos: `assets/*` → `public, max-age=31536000, immutable`; `index.html` y el resto → `no-cache`. Un archivo inexistente (incluido `assets/x.js`) devuelve `index.html`. Sin proveedor → 404 HTML "Frontend no disponible".
- Si `lanPort` está ocupado se prueban los 10 siguientes; `port` refleja el real y `configuredPort` el guardado. Con los 11 ocupados → 409 con el motivo, `lanEnabled=false` y el motivo en `error`.
- Reiniciar por cambio de puerto también borra las sesiones LAN (los dispositivos tienen que volver a entrar en la nueva dirección).
- `PUT /api/settings` valida además que `serverPort` sea distinto de `lanPort` (422). `PUT /api/network` con `port` < 1024 o igual a `serverPort` → 422.

### Sesiones y roles
- `NetworkSession.id` es el `rowid` de `sesiones`. Orden: `creado_en` ↓. Cerrar una sesión inexistente → 404.
- Al hacer logout se cierran sin aviso los WebSocket de esa sesión (no se manda `revoked`).
- Una sesión cerrada por otros medios (usuario desactivado, vencida, restauración) recibe `revoked` en la siguiente revisión del WebSocket (cada 30 s, junto con el ping).
- WebSocket con token de un ADMIN por LAN sin `lanAllowAdmin`, o token inválido → canal público (`authenticated: false`).
- PANTALLA bloqueado → 403 `FORBIDDEN` con el mensaje del contrato (también en rutas ADMIN).

### Eventos
- Los temas se publican tras cualquier respuesta 2xx de método distinto de GET/HEAD/OPTIONS. `/api/network*` (incluido cerrar sesiones) → `settings`. Las ráfagas que ya están en cola se juntan en un solo `invalidate`; si un cliente se atrasa recibe `["*"]`.
- El canal público recibe `tournament:*`, `tournaments`, `ranking`, `settings` y `*`.

### API pública
- `/api/public/tournaments`: los FINISHED "de hoy" son los que **terminaron** hoy (`finalizado_en`, fecha local); los REGISTRATION son los **programados** para hoy.
- `/api/public/ranking` solo acepta `month` y `gameId`; las filas son las mismas de `/api/ranking` (incluyen `customerId`, que hace falta para `/api/public/ranking/photos/{customerId}`), limitadas a 50.
- Las fotos públicas se sirven con `Cache-Control: public, max-age=31536000` (el frontend debe versionar la URL con `photoVersion`).

### Reportes de jugadores
- `matchId` se acepta como texto o número. En `bracket_match_id` se guarda el id numérico del match del motor y `fase_id` la fase de eliminación.
- Códigos: torneo no RUNNING o sin `selfReport` → 409; CANCELLED o partida inexistente → 404; partida fuera de la ronda abierta, BYE, sin los dos jugadores o ya capturada → 409 ("El resultado ya fue capturado por el staff" en este último caso); inscripción ajena, `DRAW` no permitido, `games` inválido o `matchKind` desconocido → 422; límite por IP → 429 `TOO_MANY_REQUESTS`. El límite cuenta todos los intentos (válidos o no); sin IP conocida se comparte un mismo cubo.
- En ROUND_ROBIN, "ronda abierta" es la primera ronda con partidas pendientes (igual que en el resto del motor).
- La aplicación automática usa `service::report_match` / `service::report_bracket` dentro de la misma transacción `BEGIN IMMEDIATE`, con `actualizado_por = NULL`. Actividad nueva: `RESULT_SELF_REPORTED` (con `note: "Resultado reportado por los jugadores"` e `ip`), `PLAYER_REPORT_ACCEPTED`, `PLAYER_REPORT_REJECTED`.
- SUPERSEDED: al capturar o corregir una partida por cualquier vía (staff, retiro, penalización), al guardar un bracket en el que el match ya no es jugable o el jugador ya no está, y al cerrar o cancelar el torneo.
- **Deshacer la ronda borra sus reportes** (llave foránea `ON DELETE CASCADE` en `partida_id`) en lugar de marcarlos SUPERSEDED, porque sus partidas se borran.
- `status` de la respuesta siempre con 201; `message`: "Esperando a que tu rival confirme o a que el staff lo capture", "Tu rival reportó otro resultado: avisa al staff" o "Resultado aplicado: los dos jugadores reportaron lo mismo".
- `TournamentDetail.pendingReports` se incluye en todas las respuestas `TournamentDetail` (también tras aceptar/rechazar).

### Temporizador de fases
- `Phase.timer` existe en todas las fases (`null` en SWISS/RR o sin tiempo). Mensaje sin tiempo: "La fase no tiene tiempo configurado" (409). Fase SWISS/RR → 409; fase DONE → 409.

---

## Decisiones de implementación (frontend)

- **Tipos tolerantes:** `TournamentDetail.pendingReports`, `Phase.timer`, `TournamentSummary.selfReport` y `config.selfReport` son opcionales en TypeScript (si faltan se tratan como `[]`, `null` y `false`). `Settings.lanEnabled/lanPort/lanAllowAdmin` también (solo lectura; se cambian con `/api/network`).
- **Código nuevo:** `src/api/network.ts` (tipos, `networkApi`, `publicApi`, llaves `nqk`/`pqk`), `src/hooks/useLiveEvents.ts`, `src/pages/public/*` (TV, portal del jugador, utilidades), `src/pages/settings/NetworkTab.tsx`, `src/pages/tournaments/PendingReports.tsx`, `src/components/LiveIndicator.tsx`, `src/api/mockLive.ts`.
- **Fotos públicas:** se cargan con `<img src>` directo a `/api/public/.../photo?v=<photoVersion>` (el `?v=` solo rompe la caché; el backend debe ignorarlo). En el portal y la TV del torneo el avatar usa el **id de inscripción**.
- **Clasificación pública:** como la API pública no trae la configuración de desempates, la TV muestra OMW%/GW%/OGW% si hay `gw`, si no OMW%/OOMW%, y **no dibuja la línea de corte** del top (no se conoce `topCut`).
- **Ranking de la TV sin sesión:** sin `/api/games` solo se muestra "General". Si `/api/public/info` incluye el campo **opcional** `games: {id, name, color}[]` (juegos activos), la TV rota también por juego. Con sesión (p. ej. rol PANTALLA) usa `/api/games`. Se muestran los 10 primeros (`rank ≤ 10`).
- **Rutas:** `/tv` (selector), `/pantalla/torneo/:id/:vista?` y `/pantalla/ranking` sin sesión; `/jugador` y `/jugador/:id`. Parámetros del hash: `?rotar` (rota vistas cada 20 s) y `?tv` (el logo vuelve al selector).
- **Portal del jugador:** la identidad se guarda en `localStorage` con la llave `gg.jugador.<torneoId>` = id de inscripción. El marcador se elige desde la perspectiva del jugador y se convierte a `p1/p2` (con `draws: 0`); en BO1 no se manda `games`; el empate solo se ofrece en `ROUND` con `allowDraws` (en BO3/BO5 como 1-1 / 1-1, 2-2). El aviso de conflicto se deduce de `pendingReports` públicos comparando solo `result` (no traen marcador).
- **WebSocket:** reconexión con espera 1 s → 30 s (exponencial con jitter). Al recibir un segundo `hello` (reconexión) se invalidan todas las consultas activas por si se perdieron eventos. Con la conexión abierta los `refetchInterval` existentes se multiplican ×10 (mínimo 2 min) como red de seguridad. Mapa de temas → llaves: `tournament:{id}` → detalle, clasificación, top cut, penalizaciones, listas y vistas públicas de ese torneo; `tournaments` → todo `["tournaments"]`, plantillas, lista pública e historial; `credits`/`customers` → clientes, operaciones, reportes, productos e inicio; `ranking` → ranking, tablas, historial de clientes, detalle de torneos y todo lo público; `settings` → configuración, juegos, red e info pública; `users` → usuarios y lista del login; `*` → todo.
- **`revoked`:** se borra la sesión local sin llamar a `/api/auth/logout`, se vuelve al login y se muestra "Se cerró tu sesión desde la PC principal". Sin sesión el canal se abre sin `token`.
- **Rol PANTALLA:** tras el login va a `/tv`; cualquier ruta del menú lo redirige a `/tv`. En `/tv` aparece "Salir" solo si hay sesión.
- **Navegador:** "Pantalla TV" (torneo) y la TV del ranking abren una **pestaña nueva** (`_blank`, `noopener`) con la ruta pública; en Tauri siguen los comandos `open_tv_window` / `open_ranking_window`.
- **Reportes en la mesa de control:** franja bajo cada mesa de la ronda abierta con "X reportó: gana Y 2-1 · Aceptar / Rechazar" (roja si hay conflicto), aviso con todos los reportes en las demás pestañas e insignia con el número en las pestañas Ronda/Bracket. Además del formulario, el menú "⋯" del torneo tiene el interruptor "Los jugadores pueden reportar resultados" (PATCH `config.selfReport`, también en RUNNING; se agregó a `RUNNING_EDITABLE`).
- **Temporizador de eliminación:** se quitó el cronómetro local del top cut (localStorage). La mesa de control usa `PATCH /phases/{phaseId}/timer` y la respuesta (`Phase`) se fusiona en la caché por `id`; la TV y el portal leen `Phase.timer` de la fase de eliminación activa.
- **Configuración → Red:** el estado y las sesiones se consultan cada 10 s (`connectedClients` y `live` no generan eventos). Los QR usan la dirección elegida (la primera por defecto; selector si hay varias) + `#/login`, `#/tv`, `#/jugador`. Hoja imprimible con `window.print()` y los estilos `.gg-qr-*` de `global.css`.
- **Indicador "En vivo / Reconectando…":** solo en navegador (no en Tauri) y no en el mock; en la barra superior y en el portal del jugador.
- **Mock (`VITE_MOCK_API=1`):** sin WebSocket; `mockLive.ts` simula red, sesiones, API pública (derivada del detalle de staff), autorreportes (pendiente, conflicto, aplicación automática, aceptar/rechazar) y el temporizador de fase. Las fotos públicas no se piden en el mock.

## Revisión (después de la fase 6)

- **Autorreporte con aprobación del staff por defecto.** Nada acredita quién envía cada reporte (una persona podría reportar por los dos jugadores). Nueva opción de torneo `config.selfReportAutoApply` (por defecto `false`, editable en RUNNING):
  - `false`: si ambos coinciden, la respuesta es `status: "AGREED"` ("Tu rival reportó lo mismo: el staff lo confirmará en un momento") y los reportes quedan PENDING; `PlayerReport.agreed = true` para que el staff acepte con un clic.
  - `true`: comportamiento anterior (`APPLIED`).
- **PANTALLA** ya no puede leer `GET /api/tournaments/{id}` ni `/standings` (traen mazos, cobros y notas); las pantallas usan la API pública.
- **PIN:** cada intento se cuenta de forma atómica antes de verificar el PIN; una ráfaga en paralelo no supera el límite de 5.
- **Último ADMIN:** se vuelve a comprobar dentro de una transacción `BEGIN IMMEDIATE`.
- **WebSocket:** la revisión periódica (30 s) vuelve a evaluar rol y permiso de ADMIN por LAN; si cambió el canal, se cierra para que el cliente se reconecte.
