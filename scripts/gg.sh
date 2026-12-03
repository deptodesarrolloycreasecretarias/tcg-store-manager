#!/usr/bin/env bash
# Ejecuta un comando de desarrollo en la raíz del proyecto, por ejemplo:
#   scripts/gg.sh cargo test --manifest-path src-tauri/Cargo.toml
#   scripts/gg.sh pnpm tauri dev
#
# En una distro normal (Ubuntu, Fedora, Arch…), en CI o en Windows con Git Bash,
# el comando se ejecuta directamente con el Rust del sistema.
#
# Opcional, para distros inmutables (Bazzite, Silverblue…): si existe un
# contenedor distrobox llamado como $GG_DISTROBOX (por defecto "gg-dev"), el
# comando se ejecuta dentro de él. GG_NO_DISTROBOX=1 lo desactiva.
set -euo pipefail
cd "$(dirname "$0")/.."
box="${GG_DISTROBOX:-gg-dev}"
if [[ "${GG_NO_DISTROBOX:-}" == "1" ]] || ! command -v distrobox >/dev/null 2>&1 ||
  ! distrobox list --no-color 2>/dev/null | awk -F'|' 'NR > 1 { gsub(/ /, "", $2); print $2 }' | grep -qx "$box"; then
  exec "$@"
fi
# printf %q conserva las comillas de cada argumento (rutas con espacios).
cmd=$(printf '%q ' "$@")
dir=$(printf '%q' "$PWD")
# Rust del contenedor en carpetas propias para no mezclarlo con el del host.
exec distrobox enter "$box" -- bash -lc "export CARGO_HOME=\$HOME/.cargo-gg RUSTUP_HOME=\$HOME/.rustup-gg; export PATH=\$CARGO_HOME/bin:\$PATH; cd $dir && exec $cmd"
