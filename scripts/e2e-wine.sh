#!/usr/bin/env bash
# Corre las pruebas E2E contra la API compilada para Windows ejecutándose en Wine.
# Comprueba el backend real de Windows (rutas, SQLite, sockets, red local) sin una PC.
#   scripts/e2e-wine.sh            # compila api_server.exe y corre todo
#   scripts/e2e-wine.sh 05-fase6   # solo algunas pruebas (argumentos de Playwright)
# Requiere wine en el sistema y el target x86_64-pc-windows-gnu (ver docs/PORTABLE_WINDOWS.md).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
exe="$root/src-tauri/target/x86_64-pc-windows-gnu/release/examples/api_server.exe"
# Fuera del proyecto: el prefijo enlaza "/" (unidad Z:) y el vigilante de Vite se colgaría.
export WINEPREFIX="${WINEPREFIX:-$HOME/.cache/tcg-store-manager-wine}"
export WINEDEBUG="${WINEDEBUG:--all}"

scripts/gg.sh cargo build --quiet --release --manifest-path src-tauri/Cargo.toml \
  --target x86_64-pc-windows-gnu --example api_server
pnpm build >/dev/null
[[ -d "$WINEPREFIX" ]] || wineboot -i >/dev/null 2>&1

# Playwright agrega la carpeta de datos (ruta Unix) como último argumento.
runner="$root/scripts/.wine-api-run.sh"
cat >"$runner" <<RUN
#!/usr/bin/env bash
set -e
mkdir -p "\$1"
export GG_LAN_ENABLE=1 GG_LAN_PORT=7780 GG_STATIC_DIR="\$(winepath -w "$root/dist")"
exec wine "$exe" "\$(winepath -w "\$1")"
RUN
chmod +x "$runner"
E2E_API_CMD="\"$runner\"" pnpm --dir e2e exec playwright test "$@"
