#!/usr/bin/env bash
# Genera la versión portable para Windows (x64) desde Linux con mingw:
#   src-tauri/target/portable/TCG-Store-Manager-<versión>-portable-win64.zip
# Contenido: "TCG Store Manager.exe", WebView2Loader.dll, datos/ (activa el modo portable) y LEEME.txt.
# Requiere el target x86_64-pc-windows-gnu y mingw64-gcc (ver docs/PORTABLE_WINDOWS.md).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
version=$(node -p "require('./package.json').version")
rel="src-tauri/target/x86_64-pc-windows-gnu/release"
name="TCG-Store-Manager-$version-portable-win64"
out="src-tauri/target/portable"

scripts/gg.sh pnpm tauri build --target x86_64-pc-windows-gnu --no-bundle

rm -rf "$out/$name" "$out/$name.zip"
mkdir -p "$out/$name/datos"
cp "$rel/tcg-store-manager.exe" "$out/$name/TCG Store Manager.exe"
cp "$rel/WebView2Loader.dll" "$out/$name/"
cp docs/LEEME_PORTABLE.txt "$out/$name/LEEME.txt"
sed -i 's/$/\r/' "$out/$name/LEEME.txt"   # saltos de línea de Windows para el Bloc de notas
(cd "$out" && rm -f "$name.zip" && python3 -m zipfile -c "$name.zip" "$name")
echo "Listo: $out/$name.zip"
