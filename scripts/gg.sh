#!/usr/bin/env bash
# Ejecuta un comando dentro del contenedor de desarrollo (distrobox "gg-dev")
# con Rust configurado. Ejemplos:
#   scripts/gg.sh cargo check --manifest-path src-tauri/Cargo.toml
#   scripts/gg.sh pnpm tauri dev
#
# Sin distrobox (CI, Windows con Git Bash, otra distro) o con GG_NO_DISTROBOX=1,
# el comando se ejecuta directamente en la raíz del proyecto con el Rust del sistema.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "${GG_NO_DISTROBOX:-}" == "1" ]] || ! command -v distrobox >/dev/null 2>&1; then
  exec "$@"
fi
# printf %q conserva las comillas de cada argumento (la ruta del proyecto
# tiene espacios: "GG Store").
cmd=$(printf '%q ' "$@")
dir=$(printf '%q' "$PWD")
exec distrobox enter gg-dev -- bash -lc "export CARGO_HOME=\$HOME/.cargo-gg RUSTUP_HOME=\$HOME/.rustup-gg; export PATH=\$CARGO_HOME/bin:\$PATH; cd $dir && exec $cmd"
