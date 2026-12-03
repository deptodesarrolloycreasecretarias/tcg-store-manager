# Instaladores y versiones portables (Windows y Linux)

Cada versión publicada en **Releases** trae:

| Sistema | Archivo (termina en) | Para qué |
|---|---|---|
| Windows 10/11 | `…_x64-setup.exe` | **Instalador recomendado** (con actualización automática) |
| Windows | `…_x64_*.msi` | Instalador MSI (distribución administrada; se actualiza a mano) |
| Windows | `TCG-Store-Manager-X.Y.Z-portable-win64.zip` | **Portable**: se descomprime y se usa sin instalar ([PORTABLE_WINDOWS.md](PORTABLE_WINDOWS.md)) |
| Linux | `…_amd64.deb` | Debian, Ubuntu, Linux Mint, Pop!_OS… |
| Linux | `…x86_64.rpm` | Fedora, openSUSE, RHEL… |
| Linux | `…_amd64.AppImage` | **Portable** para casi cualquier distro (con actualización automática) |

## Para el dueño de la tienda: Windows

La app se puede instalar en Windows 10 u 11 con el instalador **NSIS (`.exe`)** o **MSI (`.msi`)**. Para una instalación normal, usa el `.exe`; el `.msi` sirve también para distribución administrada. Descarga siempre el archivo de una corrida o release del repositorio oficial.

1. Abre el archivo descargado y sigue el asistente. El instalador incluye el bootstrapper de **WebView2**: si Windows no lo tiene, puede necesitar internet para descargar ese componente.
2. Si el instalador no está firmado, Windows SmartScreen puede mostrar «Windows protegió su PC». Después de confirmar que el archivo viene del repositorio de TCG Store Manager, elige **Más información → Ejecutar de todas formas**. Si no reconoces el origen, no continúes.
3. Al activar el modo servidor, Windows puede pedir permiso en el firewall. Permite el acceso **solo en redes privadas** de confianza; deja sin marcar las redes públicas.

Los datos quedan en `%APPDATA%\com.tcgstoremanager.app\`: la base `tcg-store-manager.db` y, de forma predeterminada, la carpeta `backups\`. La ubicación de respaldos puede cambiarse desde la configuración de la app. Desinstalar y reinstalar normalmente conserva esa carpeta; aun así, guarda un respaldo antes de probar una reinstalación.

## Para el dueño de la tienda: Linux

- **Debian/Ubuntu/Mint:** `sudo apt install ./<archivo>.deb`. **Fedora/openSUSE:** `sudo dnf install ./<archivo>.rpm`. La app aparece en el menú de aplicaciones.
- **AppImage (portable):** dale permiso de ejecución (`chmod +x <archivo>.AppImage` o clic derecho → Propiedades → Permitir ejecutar) y ábrela. Para que guarde todo junto a ella (por ejemplo en una memoria USB), crea una carpeta `datos` al lado del archivo `.AppImage`.
- Sin modo portable, los datos quedan en `~/.local/share/com.tcgstoremanager.app/`.
- Para el modo red, si la distro tiene firewall activo, permite el puerto de la red local (7780 por defecto), por ejemplo `sudo ufw allow 7780/tcp` o `sudo firewall-cmd --add-port=7780/tcp --permanent && sudo firewall-cmd --reload`.

## Generar los paquetes en GitHub

1. Sube el repositorio a GitHub con `package.json`, `pnpm-lock.yaml`, `src-tauri/` y `.github/workflows/`. En **Actions**, habilita las acciones del repositorio si GitHub lo solicita.
2. **Compilación de prueba:** entra a **Actions → Release (Windows y Linux) → Run workflow**. Cuando termine, en **Artifacts** de esa corrida están `tcg-store-manager-windows` (`.exe`, `.msi` y zip portable) y `tcg-store-manager-linux` (`.deb`, `.rpm` y AppImage), con sus `.sig` si el actualizador está activado. No se crea ningún release.
3. **Versión publicable:**
   1. Sube la versión en los tres archivos: `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` y `package.json` (por ejemplo `1.0.1`).
   2. Crea y sube el tag con el mismo número: `git tag v1.0.1` y `git push origin v1.0.1`. Si el tag no coincide con la versión de `tauri.conf.json`, la corrida falla a propósito.
   3. La corrida crea un **borrador** de release llamado `TCG Store Manager v1.0.1` con todos los archivos de la tabla de arriba (y, con el actualizador activado, los `.sig` y `latest.json`). Windows y Linux se compilan en paralelo (unos 15–20 minutos).
   4. En **Releases**, abre el borrador, escribe las novedades en la descripción (es el texto que verá la tienda al actualizar), revisa los archivos y pulsa **Publish release**.

Cada compilación (Windows y Linux) ejecuta antes las pruebas de Rust y la revisión de tipos de TypeScript. Las pruebas E2E corren en el workflow **CI** (Ubuntu) en cada push. La compilación real requiere un runner de Windows y acceso a las dependencias de GitHub.

## Firma de código opcional

La firma de código ayuda a identificar al editor del instalador; no elimina de inmediato todos los avisos de SmartScreen. Para usarla:

1. Obtén de una autoridad certificadora un certificado **de firma de código para Windows**, emitido para el titular que distribuirá TCG Store Manager, y expórtalo como `.pfx` con clave privada y contraseña. Consulta con el proveedor sus condiciones de emisión y exportación.
2. Convierte el PFX a base64 en tu equipo, por ejemplo con PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes('C:\ruta\certificado.pfx'))`. Copia el resultado completo.
3. En GitHub, abre **Settings → Secrets and variables → Actions → New repository secret**. Crea `WINDOWS_CERTIFICATE` con el base64 y `WINDOWS_CERTIFICATE_PASSWORD` con la contraseña del PFX. No subas el PFX ni la contraseña al repositorio.
4. Corre de nuevo el workflow. Si están ambos secrets, importa el certificado al almacén del usuario del runner, toma su huella digital y firma los instaladores con marca de tiempo. Si faltan, genera instaladores sin firma. Si los valores están presentes pero son inválidos, la compilación falla para no publicar un archivo que se esperaba firmado.

Este certificado es independiente de las claves del actualizador de Tauri.

## Actualizador automático

Con el actualizador activado, TCG Store Manager avisa al administrador cuando hay una versión nueva y la instala con un clic desde **Configuración → Acerca de → Buscar actualizaciones**. Antes de instalar crea un respaldo de la base de datos; después la app se cierra, se instala la versión nueva y vuelve a abrir.

Cómo funciona: cada versión publicada lleva una **firma** hecha con tu clave privada. La app trae dentro la **clave pública** y solo instala archivos firmados con la pareja correcta. La app consulta `https://github.com/<usuario>/<repo>/releases/latest/download/latest.json`, que apunta siempre al último release **publicado** (los borradores y prereleases no cuentan).

Mientras no hagas estos pasos, todo funciona igual, pero en **Acerca de** aparece «Las actualizaciones automáticas no están configuradas en esta versión».

### Activarlo paso a paso (una sola vez)

1. **Genera el par de claves** en tu computadora, dentro de la carpeta del proyecto:

   ```bash
   pnpm tauri signer generate -w ~/.tauri/tcg-store-manager.key
   ```

   En Windows (PowerShell) usa `-w $HOME\.tauri\tcg-store-manager.key`. Te pedirá una **contraseña**: elige una y anótala (puedes dejarla vacía, pero no se recomienda). Se crean dos archivos:
   - `tcg-store-manager.key` — la **clave privada**. Secreta: nunca la subas al repositorio ni la compartas.
   - `tcg-store-manager.key.pub` — la **clave pública**. Puede ser pública.

2. **Guarda la clave privada como secret** en GitHub: **Settings → Secrets and variables → Actions → pestaña Secrets → New repository secret**.
   - Nombre: `TAURI_SIGNING_PRIVATE_KEY`. Valor: todo el contenido del archivo `tcg-store-manager.key` (ábrelo con un editor de texto y cópialo completo).

3. **Guarda la contraseña como secret**: otro secret llamado `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` con la contraseña del paso 1. Si la dejaste vacía, no hace falta crearlo.

4. **Guarda la clave pública como variable** (no secret): misma pantalla, **pestaña Variables → New repository variable**.
   - Nombre: `TAURI_UPDATER_PUBKEY`. Valor: todo el contenido de `tcg-store-manager.key.pub`.

   Con la CLI de GitHub, los pasos 2 a 4 equivalen a:

   ```bash
   gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/tcg-store-manager.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD      # pega la contraseña
   gh variable set TAURI_UPDATER_PUBKEY < ~/.tauri/tcg-store-manager.key.pub
   ```

5. **Compila y publica una versión** con un tag (sección anterior). En el registro de la corrida, el paso «Preparar configuración del build» debe decir `Actualizador: activado`. El borrador del release debe incluir `latest.json` y un `.sig` por instalador.

6. **Publica el borrador** (Publish release). Desde ese momento, las copias instaladas con una versión que ya traía el actualizador encontrarán la nueva.

### Importante

- **Haz una copia de seguridad de `tcg-store-manager.key` y de su contraseña** (por ejemplo en un gestor de contraseñas y en una memoria USB guardada aparte). **Si pierdes la clave privada, las copias instaladas ya no podrán actualizarse solas**: habría que generar claves nuevas y reinstalar la app a mano en cada PC. Si alguien la roba, podría firmar actualizaciones falsas: en ese caso, genera claves nuevas y reinstala.
- La **primera** versión con actualizador se instala a mano; a partir de ella, las siguientes llegan solas. Una versión compilada sin las claves no puede actualizarse automáticamente.
- El repositorio debe ser **público** (o los archivos del release deben poder descargarse sin iniciar sesión); si no, la app no puede leer `latest.json`.
- Las claves del actualizador **no tienen nada que ver** con el certificado de firma de código de Windows: son independientes y puedes usar una sin la otra.
- `latest.json` apunta, en Windows, al instalador `.exe` (NSIS) y, en Linux, a la AppImage. Si la tienda instaló con el `.msi`, el `.deb` o el `.rpm`, actualiza a mano con el paquete nuevo; el zip portable de Windows tampoco se actualiza solo.
- Prueba cada versión antes de publicarla: instala la anterior en una PC de prueba, publica la nueva y comprueba la actualización (ver [PRUEBAS_WINDOWS.md](PRUEBAS_WINDOWS.md)).

## Lista de verificación manual

La lista completa para probar en una PC real con Windows (instalación, red con celulares, respaldos y actualización) está en [PRUEBAS_WINDOWS.md](PRUEBAS_WINDOWS.md).
