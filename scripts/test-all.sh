#!/usr/bin/env bash
# Batería completa de pruebas automatizadas de TCG Store Manager.
#   scripts/test-all.sh            todo
#   scripts/test-all.sh --no-e2e   sin pruebas de navegador
#   scripts/test-all.sh --full     todo + simulación exhaustiva del suizo (release, ~4 min)
set -uo pipefail
cd "$(dirname "$0")/.."
fail=0
run() { echo -e "\n\033[1;36m▶ $1\033[0m"; shift; if "$@"; then echo -e "\033[1;32m✔ ok\033[0m"; else echo -e "\033[1;31m✘ falló\033[0m"; fail=1; fi; }

run "Rust: formato"        scripts/gg.sh cargo fmt --manifest-path src-tauri/Cargo.toml --check
run "Rust: clippy"         scripts/gg.sh cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
run "Rust: tests"          scripts/gg.sh cargo test --manifest-path src-tauri/Cargo.toml
run "Frontend: tipos"      pnpm exec tsc --noEmit
run "Frontend: build"      pnpm build
run "Frontend: sin mock en el build" bash -c '! grep -rl "mock-empty\|VITE_MOCK_API" dist/assets'
if [[ "${1:-}" == "--full" ]]; then
  run "Motor: suizo exhaustivo (5000 torneos)" scripts/gg.sh cargo test --release --manifest-path src-tauri/Cargo.toml --test engine_swiss -- --ignored
fi
if [[ "${1:-}" != "--no-e2e" ]]; then
  [[ -d e2e/node_modules ]] || pnpm --dir e2e install --ignore-workspace
  run "E2E (navegador + API real)" pnpm --dir e2e exec playwright test
fi
echo
if [[ $fail == 0 ]]; then echo -e "\033[1;32mTODAS LAS PRUEBAS PASARON\033[0m"; else echo -e "\033[1;31mHAY PRUEBAS FALLIDAS\033[0m"; fi
exit $fail
