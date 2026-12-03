# TCG Store Manager: arquitectura y contrato de API (fase 1)

Este documento es la **fuente de verdad** que comparten el backend (Rust) y el frontend (React). Cualquier cambio de contrato se refleja aquí primero.

## Estructura

```
GG Store/
├── PROPUESTA.md            Propuesta funcional
├── docs/ARQUITECTURA.md    Este documento
├── assets/logo.png         Logo original sin fondo
├── scripts/gg.sh           Ejecuta comandos de desarrollo (directo, o en el distrobox gg-dev si existe)
├── src/                    Frontend React + TypeScript + MUI   (dueño: agente frontend)
├── src-tauri/              App Tauri + API axum + SQLite       (dueño: agente backend)
│   ├── migrations/         Migraciones SQL (sqlx), numeradas: 0001_*.sql
│   └── src/
└── public/logo.png
```

Los scripts compilan y ejecutan Rust a través de `scripts/gg.sh`: en una distro normal corre directo; en distros inmutables (Bazzite, Silverblue) puede usar un contenedor distrobox (ver README).

```
scripts/gg.sh cargo check --manifest-path src-tauri/Cargo.toml
scripts/gg.sh cargo test  --manifest-path src-tauri/Cargo.toml
scripts/gg.sh pnpm tauri dev
```

Node y pnpm sí existen en el host (`pnpm install`, `pnpm build`, `pnpm exec tsc --noEmit`).

## Modelo de ejecución

1. Tauri arranca y resuelve `app_data_dir` (en Windows: `%APPDATA%\com.tcgstoremanager.app\`).
2. Abre o crea `tcg-store-manager.db` (SQLite, modo WAL, `foreign_keys=ON`) y corre las migraciones embebidas (`sqlx::migrate!`).
3. Levanta un servidor **axum** en `127.0.0.1:<puerto>`: por defecto **7777**. Si está ocupado, prueba los siguientes 10 puertos.
   - En la fase 6 ("modo servidor") se podrá enlazar a `0.0.0.0` y servir también el frontend compilado (`dist/`) para los clientes en red. Por eso **toda** la lógica vive en la API HTTP y no en comandos de Tauri.
4. El frontend obtiene la URL base de la API así:
   - Dentro de Tauri: `invoke<string>("api_base_url")` devuelve p. ej. `http://127.0.0.1:7777`.
   - En un navegador (clientes en red, fase 6): `window.location.origin`.
   - En desarrollo con `pnpm dev` sin Tauri: variable `VITE_API_BASE`, o `http://127.0.0.1:7777` por defecto.
5. CORS: la API acepta los orígenes `http://localhost:1420`, `tauri://localhost`, `http://tauri.localhost` y `https://tauri.localhost`.

Único comando Tauri en la fase 1: `api_base_url() -> String`.

## Convenciones de la API

- Prefijo `/api`. JSON en `camelCase` (`#[serde(rename_all = "camelCase")]`).
- Fechas: ISO 8601 en UTC (`2026-11-24T18:00:00Z`).
- IDs: enteros (`INTEGER PRIMARY KEY`).
- Autenticación: `Authorization: Bearer <token>`.
- Errores: código HTTP adecuado y cuerpo
  ```json
  { "error": { "code": "INVALID_PIN", "message": "PIN incorrecto" } }
  ```
  Los mensajes van en **español** y se pueden mostrar al usuario tal cual.
  Códigos comunes: `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `VALIDATION` (422), `CONFLICT` (409), `LOCKED` (423), `SETUP_REQUIRED` (409), `INTERNAL` (500).

## Roles

| Rol | Valor | Permisos fase 1 |
|---|---|---|
| Administrador | `ADMIN` | Todo |
| Staff | `STAFF` | Iniciar sesión y ver inicio. En fases siguientes: cobrar, inscribir, torneos |
| Pantalla | `PANTALLA` | Solo lectura de pantallas públicas (fase 6) |

## Endpoints de la fase 1

### Sistema
| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| GET | `/api/health` | — | `{ "status": "ok", "version": "1.0.0", "dbPath": "..." }` |
| GET | `/api/setup/status` | — | `{ "needsSetup": true }` cuando no existe ningún usuario |
| POST | `/api/setup` | — | Solo si `needsSetup`. Body `{ "storeName": "TCG Store Manager", "adminName": "Admin", "pin": "1234" }`. Crea la configuración y el ADMIN y devuelve la misma respuesta que el login. Si ya hay usuarios: 409 `CONFLICT` |

### Autenticación
| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| GET | `/api/auth/users` | — | Usuarios activos para la pantalla de login: `[{ "id", "name", "role" }]` |
| POST | `/api/auth/login` | — | `{ "userId": 1, "pin": "1234" }` → `{ "token": "...", "user": User, "expiresAt": "..." }` |
| POST | `/api/auth/logout` | sí | Invalida el token. 204 |
| GET | `/api/auth/me` | sí | `User` |

Reglas:
- PIN de **4 a 8 dígitos**, guardado con **argon2id**.
- Sesión: token aleatorio de 32 bytes (hex o base64url). En la BD se guarda solo su hash SHA-256. Vence a las **12 h**, renovable con el uso.
- Bloqueo: 5 PIN fallidos seguidos bloquean al usuario 60 s (423 `LOCKED`, con `"retryAfterSeconds"` en el error).

### Usuarios (solo ADMIN)
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/users` | Lista todos, incluidos los inactivos |
| POST | `/api/users` | `{ "name", "role", "pin" }` → `User` (201) |
| PATCH | `/api/users/:id` | Campos opcionales `{ "name", "role", "pin", "active" }` → `User` |

Restricciones: no se puede desactivar ni quitar el rol ADMIN al **último ADMIN activo** (409). Los nombres son únicos sin distinguir mayúsculas (409).

```ts
type User = { id: number; name: string; role: "ADMIN"|"STAFF"|"PANTALLA"; active: boolean; createdAt: string; lastLoginAt: string|null }
```

### Configuración
| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| GET | `/api/settings/public` | — | `{ "storeName", "primaryColor", "secondaryColor" }` para el login y la marca |
| GET | `/api/settings` | ADMIN | `Settings` |
| PUT | `/api/settings` | ADMIN | `Settings` parcial → `Settings` |

```ts
type Settings = {
  storeName: string;          // "TCG Store Manager"
  primaryColor: string;       // "#D23C46"  (rojo del logo)
  secondaryColor: string;     // "#2FA3E6"  (azul de la espada)
  backupDir: string | null;   // null = carpeta por defecto (app_data_dir/backups)
  backupRetention: number;    // 14
  autoBackup: boolean;        // true
  serverPort: number;         // 7777
}
```

La configuración se guarda en la tabla clave-valor `configuracion(clave TEXT PK, valor TEXT)`, con el valor en JSON.

### Respaldos (solo ADMIN)
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/backups` | `{ "dir": "...", "lastBackupAt": "...", "items": [Backup] }`, del más reciente al más antiguo |
| POST | `/api/backups` | Respaldo manual → `Backup` (201) |
| POST | `/api/backups/:fileName/restore` | Restaura. Antes crea un respaldo automático "pre-restauración". Responde `{ "restored": true }`; el frontend luego recarga la app |
| DELETE | `/api/backups/:fileName` | 204 |

```ts
type Backup = { fileName: string; sizeBytes: number; createdAt: string; kind: "AUTO"|"MANUAL"|"PRE_RESTORE" }
```

- Se generan con `VACUUM INTO`. Nombre del archivo: `tcg-store-manager_YYYYMMDD-HHMMSS_<kind>.db`.
- `fileName` se valida contra el patrón `^tcg-store-manager_\d{8}-\d{6}_(AUTO|MANUAL|PRE_RESTORE)\.db$`, para que no se pueda escapar del directorio.
- **Automáticos:** al iniciar y cada hora, si `autoBackup` está activo y el último respaldo AUTO tiene más de 24 h, se crea uno. Al final se conservan los `backupRetention` AUTO más recientes. Los MANUAL no se borran solos.
- **Restaurar:** se cierra el pool, se reemplaza el archivo de la BD (y se borran los `-wal`/`-shm`), se reabre el pool y se vuelven a correr las migraciones. El pool se comparte detrás de un `RwLock` o similar para poder cambiarlo.

### Juegos (lectura, cualquier usuario autenticado)
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/games` | `[Game]` |

```ts
type Game = { id: number; name: string; slug: string; tiebreakerPreset: "BANDAI"|"POKEMON"|"KONAMI"|"MAGIC"|"CUSTOM";
  winPoints: number; drawPoints: number; allowDraws: boolean; mwFloor: number|null; mwCap: number|null; color: string; active: boolean }
```

Juegos precargados por la migración:
| name | slug | preset | win | draw | allowDraws | mwFloor | mwCap | color |
|---|---|---|---|---|---|---|---|---|
| Digimon | digimon | BANDAI | 3 | 1 | true | 0.33 | 1.0 | `#F28C28` |
| Pokémon | pokemon | POKEMON | 3 | 1 | true | 0.25 | 1.0 | `#FFCB05` |
| Yu-Gi-Oh! | yugioh | KONAMI | 3 | 1 | true | null | null | `#8E44AD` |

### Actividad (solo ADMIN)
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/activity?limit=50&offset=0` | `{ "items": [{ "id", "userId", "userName", "action", "detail", "createdAt" }], "total" }` |

Se registran: `SETUP`, `LOGIN`, `LOGIN_FAILED`, `LOGOUT`, `USER_CREATED`, `USER_UPDATED`, `SETTINGS_UPDATED`, `BACKUP_CREATED`, `BACKUP_RESTORED`, `BACKUP_DELETED`.

## Esquema SQL de la fase 1 (migración `0001_init.sql`)

```sql
usuarios(id, nombre UNIQUE COLLATE NOCASE, rol CHECK IN ('ADMIN','STAFF','PANTALLA'), pin_hash,
         activo INTEGER DEFAULT 1, intentos_fallidos INTEGER DEFAULT 0, bloqueado_hasta TEXT,
         creado_en TEXT, ultimo_login TEXT)
sesiones(token_hash TEXT PK, usuario_id FK, creado_en, expira_en, dispositivo TEXT)
configuracion(clave TEXT PK, valor TEXT)
actividad(id, usuario_id FK NULL, accion, detalle TEXT JSON, dispositivo TEXT, creado_en)
juegos(id, nombre, slug UNIQUE, preset_desempate, puntos_victoria, puntos_empate, permite_empate,
       piso_mw REAL NULL, tope_mw REAL NULL, color, activo)
```

Las tablas usan nombres en español (como en la propuesta). Los structs de Rust y el JSON de la API usan inglés en camelCase.

## Decisiones de implementación (fase 1)

- `POST /api/setup` responde **200** con el mismo cuerpo que el login. Un login antes del setup responde 409 `SETUP_REQUIRED`.
- Login:
  - PIN incorrecto: 401 `INVALID_PIN`. Usuario inexistente o inactivo: 401 `UNAUTHORIZED`.
  - El frontend **no** aplica su manejo global de 401 a `/api/auth/login`.
  - El 5.º fallo ya responde 423 con `retryAfterSeconds: 60`. Durante el bloqueo, ni el PIN correcto entra. Cambiar el PIN levanta el bloqueo.
- Respaldos:
  - Nombre inválido: 422 `VALIDATION`. Nombre válido pero inexistente: 404. Archivo dañado: 422 (la BD actual no se toca).
  - La hora del nombre del archivo está en UTC.
  - `lastBackupAt` es el respaldo más reciente de cualquier tipo.
  - Antes de restaurar se verifica el archivo (`PRAGMA quick_check` y que exista la tabla `usuarios`).
- Configuración:
  - Las claves de la tabla `configuracion` son los nombres en camelCase.
  - Validaciones: colores `#RRGGBB`, `storeName` 1-60, `backupRetention` 1-365, `serverPort` ≥ 1024, `backupDir` ruta absoluta o `null`.
  - El cambio de `serverPort` aplica al reiniciar la app.
- Usuarios: nombre de 1 a 40 caracteres. Los nombres se comparan sin distinguir mayúsculas, también en letras acentuadas.
- Actividad: `detail` es un objeto JSON o `null`. `limit` va de 1 a 500.
- Sesiones: la renovación se escribe como máximo una vez por minuto. Desactivar a un usuario borra sus sesiones.

## Frontend

- React 19 + TypeScript + Vite + **MUI 7** + React Router 7 + TanStack Query.
- Idioma: español (México).
- Tema oscuro por defecto, con los colores del logo:
  - Rojo `#D23C46`, azul `#2FA3E6`, negro `#0B0D12`, superficies `#141822` / `#1B2030` y texto `#F5F7FA`.
  - Fondo con un cielo estrellado sutil (CSS, sin imágenes pesadas), como homenaje a la imagen original del logo.
  - Tipografía con carácter para títulos (p. ej. "Rajdhani" o "Oxanium", empaquetada localmente con `@fontsource`, porque la app debe funcionar sin internet) e "Inter" para el texto.
- Flujo:
  1. `GET /api/setup/status` → si `needsSetup`, mostrar el asistente de primera configuración (tienda, administrador, PIN).
  2. Login: tarjetas con los usuarios y un teclado numérico para el PIN (también acepta teclado físico).
  3. Layout principal: barra lateral con el logo y la navegación, y barra superior con el usuario y "Salir".
- Navegación de la fase 1:
  - Funcionales: **Inicio**, **Configuración** (pestañas: Tienda, Usuarios, Respaldos, Juegos, Actividad, Acerca de).
  - Visibles pero marcadas "Próximamente": Clientes, Créditos, Torneos, Ranking.
- El token se guarda en `sessionStorage`. Ante un 401, se vuelve al login.
