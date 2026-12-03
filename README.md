# TCG Store Manager

App de escritorio para administrar una **tienda de juegos de cartas coleccionables** (Digimon, Pokémon, Yu-Gi-Oh y los que agregues), pensada para tiendas pequeñas: una PC principal con Windows y, si quieres, celulares, tabletas y TVs conectados por Wi-Fi.

- **Punto de venta:** lector de código de barras, venta a clientes o a público general, pago en efectivo, créditos de tienda o mixto, cartas sueltas con precio libre, tickets de 80 mm.
- **Caja:** apertura con fondo, entradas y salidas, corte con diferencia.
- **Inventario:** códigos de barras, existencias mínimas, entradas de mercancía, kárdex y costo/ganancia.
- **Clientes y créditos de tienda** con historial completo.
- **Torneos:** suizo, suizo + Top cut, eliminación directa, doble eliminación y todos contra todos, con desempates oficiales, empates permitidos y autorreporte de resultados desde el celular.
- **Ranking mensual** general y por juego, con tablas de puntos configurables.
- **Modo red:** portal del jugador, pantallas de TV y QR, sin instalar nada en los demás dispositivos.
- **Estadísticas** de metajuego, asistencia y ventas; calendario de torneos; respaldos automáticos; actualizador.

Cada tienda configura su nombre, ciudad, colores y logo. La interfaz está en español (México).

**Estado: versión 1.0.0.**

- Manual de uso para la tienda: [docs/MANUAL.md](docs/MANUAL.md)
- Instalador de Windows, releases y actualizador: [docs/INSTALADOR_WINDOWS.md](docs/INSTALADOR_WINDOWS.md)
- Versión portable (zip sin instalar) y pruebas del backend de Windows en Wine: [docs/PORTABLE_WINDOWS.md](docs/PORTABLE_WINDOWS.md)
- Lista de pruebas en una PC real con Windows: [docs/PRUEBAS_WINDOWS.md](docs/PRUEBAS_WINDOWS.md)
- Propuesta funcional: [PROPUESTA.md](PROPUESTA.md)
- Arquitectura y contrato de API: [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md)

## Stack
Tauri 2 · Rust (axum + sqlx + SQLite) · React 19 + TypeScript + MUI 7

## Desarrollo (Bazzite / Linux inmutable)

Rust y las librerías de Tauri viven en el contenedor distrobox `gg-dev`. Node y pnpm están en el host.

```bash
pnpm install                                   # dependencias del frontend (host)
scripts/gg.sh pnpm tauri dev                   # app completa en modo desarrollo
scripts/gg.sh cargo test --manifest-path src-tauri/Cargo.toml
VITE_MOCK_API=1 pnpm dev                       # solo frontend, con API simulada
scripts/test-all.sh                            # TODAS las pruebas (Rust, tipos, build y E2E)
```

Las pruebas E2E (`e2e/`) levantan la API real con una base nueva y recorren la app en Chromium.
Reporte HTML de la última corrida: `pnpm --dir e2e exec playwright show-report`.
La primera vez: `pnpm --dir e2e install --ignore-workspace` y, si no hay Chromium local,
`pnpm --dir e2e exec playwright install chromium`.

`scripts/gg.sh` usa el contenedor `gg-dev`; si `distrobox` no existe (otra distro, CI) o con
`GG_NO_DISTROBOX=1`, ejecuta el comando directamente con el Rust del sistema.

Si el contenedor no existe:

```bash
distrobox create --name gg-dev --image registry.fedoraproject.org/fedora-toolbox:44
distrobox enter gg-dev -- sudo dnf install -y webkit2gtk4.1-devel openssl-devel curl wget file \
  libappindicator-gtk3-devel librsvg2-devel libxdo-devel gcc gcc-c++ make
distrobox enter gg-dev -- bash -c 'export CARGO_HOME=$HOME/.cargo-gg RUSTUP_HOME=$HOME/.rustup-gg; \
  curl -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal'
```

## Integración continua (GitHub Actions)

- **CI** (`.github/workflows/ci.yml`, en cada push y pull request, Ubuntu):
  - `checks`: `cargo fmt --check`, `cargo clippy -D warnings`, `cargo test`, `tsc --noEmit` y `pnpm build`.
  - `e2e`: compila la API y el frontend, instala Chromium de Playwright y corre `e2e/`. Si falla, sube el reporte como artefacto `playwright-report`.
- **Instalador de Windows** (`.github/workflows/build-windows.yml`):
  - Manual (**Run workflow**): compila `.exe` (NSIS) y `.msi` y los deja como artefacto.
  - Tag `v*` (igual a la versión de `tauri.conf.json`): crea un **borrador** de release con los instaladores; con las claves del actualizador configuradas, también los `.sig` y `latest.json`.
  - Firma de código de Windows y actualizador son opcionales y se activan con secrets/variables del repositorio. Ver [docs/INSTALADOR_WINDOWS.md](docs/INSTALADOR_WINDOWS.md).

La versión se mantiene igual en `package.json`, `src-tauri/Cargo.toml` y `src-tauri/tauri.conf.json`.
