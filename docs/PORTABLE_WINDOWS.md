# Versión portable para Windows

Un `.zip` que se descomprime y se usa sin instalar. Útil para probar en cualquier PC o llevar la tienda en una memoria USB.

## Modo portable
Si junto al ejecutable existe una carpeta `datos` (o un archivo `portable.txt`), la app guarda **ahí** la base de datos, los respaldos y el perfil de WebView2, en lugar de `%APPDATA%\com.tcgstoremanager.app`. El zip ya trae la carpeta `datos` vacía. Instrucciones para la tienda: [LEEME_PORTABLE.txt](LEEME_PORTABLE.txt) (va en el zip como `LEEME.txt`).

Diferencias con el instalador: no instala WebView2 (viene en Windows 10/11 actualizados), no crea accesos directos y no se actualiza sola.

## Generarla desde Linux
Los releases oficiales generan el zip portable en GitHub (ver [RELEASES.md](RELEASES.md)). Para generarlo localmente desde Linux, una vez:
```bash
# Fedora (en Debian/Ubuntu: sudo apt install gcc-mingw-w64-x86-64)
sudo dnf install -y mingw64-gcc mingw64-winpthreads-static
rustup target add x86_64-pc-windows-gnu
```
Luego:
```bash
scripts/build-portable.sh   # → src-tauri/target/portable/TCG-Store-Manager-<versión>-portable-win64.zip
```
Se compila con mingw (`x86_64-pc-windows-gnu`), por eso el zip incluye `WebView2Loader.dll`; el resto de DLLs que usa son del sistema.

## Probar el backend de Windows con Wine
```bash
scripts/e2e-wine.sh        # compila api_server.exe, lo corre en Wine y pasa todas las pruebas E2E
```
Usa un prefijo de Wine propio en `~/.cache/tcg-store-manager-wine` (fuera del proyecto: el prefijo enlaza `/` y el vigilante de archivos de Vite se colgaría). Comprueba el código de Windows real: rutas, SQLite, sockets, red local, respaldos.

La **ventana** necesita el runtime de WebView2, que no viene en Wine y cuyo soporte en Wine es inestable; la prueba definitiva de la interfaz es en Windows ([PRUEBAS_WINDOWS.md](PRUEBAS_WINDOWS.md)).
