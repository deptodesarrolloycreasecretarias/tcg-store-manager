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

**Estado: versión 1.0.1.**

- Manual de uso para la tienda: [docs/MANUAL.md](docs/MANUAL.md)
- Instaladores y portables de Windows y Linux, releases y actualizador: [docs/RELEASES.md](docs/RELEASES.md)
- Versión portable (zip sin instalar) y pruebas del backend de Windows en Wine: [docs/PORTABLE_WINDOWS.md](docs/PORTABLE_WINDOWS.md)
- Lista de pruebas en una PC real con Windows: [docs/PRUEBAS_WINDOWS.md](docs/PRUEBAS_WINDOWS.md)
- Propuesta funcional: [PROPUESTA.md](PROPUESTA.md)
- Arquitectura y contrato de API: [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md)

## Stack
Tauri 2 · Rust (axum + sqlx + SQLite) · React 19 + TypeScript + MUI 7

## Desarrollo

### Requisitos

- **Rust** estable ([rustup](https://rustup.rs)), **Node.js 22** y **pnpm** (`corepack enable` toma la versión de `package.json`).
- Librerías de sistema de Tauri ([guía oficial](https://v2.tauri.app/start/prerequisites/)):

```bash
# Debian / Ubuntu / Mint
sudo apt install libwebkit2gtk-4.1-dev librsvg2-dev libayatana-appindicator3-dev libxdo-dev \
  build-essential libssl-dev pkg-config curl wget file
# Fedora
sudo dnf install webkit2gtk4.1-devel openssl-devel librsvg2-devel libappindicator-gtk3-devel \
  libxdo-devel gcc gcc-c++ make curl wget file
# Arch / Manjaro
sudo pacman -S --needed webkit2gtk-4.1 base-devel openssl librsvg libappindicator-gtk3 xdotool curl wget file
```

En **Windows** basta con Rust (MSVC), Node y pnpm: WebView2 ya viene en Windows 10/11. En **macOS**, Xcode Command Line Tools.

### Comandos

```bash
pnpm install                                   # dependencias del frontend
pnpm tauri dev                                 # app completa en modo desarrollo
cargo test --manifest-path src-tauri/Cargo.toml
VITE_MOCK_API=1 pnpm dev                       # solo frontend, con API simulada
scripts/test-all.sh                            # TODAS las pruebas (Rust, tipos, build y E2E)
pnpm tauri build                               # instaladores para el sistema actual
```

Las pruebas E2E (`e2e/`) levantan la API real con una base nueva y recorren la app en Chromium.
Reporte HTML de la última corrida: `pnpm --dir e2e exec playwright show-report`.
La primera vez: `pnpm --dir e2e install --ignore-workspace` y `pnpm --dir e2e exec playwright install chromium`
(o define `PW_CHROMIUM` con la ruta de un Chromium ya instalado).

### Distros inmutables (Bazzite, Silverblue…) con distrobox (opcional)

Los scripts usan `scripts/gg.sh`, que ejecuta el comando directo **salvo** que exista un contenedor distrobox llamado `gg-dev` (u otro nombre en `GG_DISTROBOX`); en ese caso lo corre dentro. `GG_NO_DISTROBOX=1` lo desactiva. Para crear el contenedor:

```bash
distrobox create --name gg-dev --image registry.fedoraproject.org/fedora-toolbox:44
distrobox enter gg-dev -- sudo dnf install -y webkit2gtk4.1-devel openssl-devel curl wget file \
  libappindicator-gtk3-devel librsvg2-devel libxdo-devel gcc gcc-c++ make
distrobox enter gg-dev -- bash -c 'export CARGO_HOME=$HOME/.cargo-gg RUSTUP_HOME=$HOME/.rustup-gg; \
  curl -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal'
```

Luego usa `scripts/gg.sh pnpm tauri dev`, `scripts/gg.sh cargo test …`, etc. (Node y pnpm pueden quedarse en el host).

## Integración continua (GitHub Actions)

- **CI** (`.github/workflows/ci.yml`, en cada push y pull request, Ubuntu):
  - `checks`: `cargo fmt --check`, `cargo clippy -D warnings`, `cargo test`, `tsc --noEmit` y `pnpm build`.
  - `e2e`: compila la API y el frontend, instala Chromium de Playwright y corre `e2e/`. Si falla, sube el reporte como artefacto `playwright-report`.
- **Release** (`.github/workflows/release.yml`), Windows y Linux en paralelo:
  - Manual (**Run workflow**): compila todo y lo deja como artefactos.
  - Tag `v*` (igual a la versión de `tauri.conf.json`): crea un **borrador** de release con el instalador `.exe` y `.msi` + zip portable de Windows, y `.deb`, `.rpm` y AppImage (portable) de Linux; con las claves del actualizador, también los `.sig` y `latest.json`.
  - Firma de código de Windows y actualizador son opcionales y se activan con secrets/variables del repositorio. Ver [docs/RELEASES.md](docs/RELEASES.md).

La versión se mantiene igual en `package.json`, `src-tauri/Cargo.toml` y `src-tauri/tauri.conf.json`.

## Licencia

© 2026 elery2711. TCG Store Manager es software libre: puedes usarlo, estudiarlo, modificarlo y redistribuirlo bajo los términos de la **Licencia Pública General de GNU, versión 3** ([GPL-3.0](LICENSE)). Si distribuyes una versión modificada, debe publicarse con su código fuente y bajo la misma licencia. Se ofrece **sin ninguna garantía**.
