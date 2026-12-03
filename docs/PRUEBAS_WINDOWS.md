# Pruebas en una PC real con Windows

Lista de verificación para antes de entregar una versión a la tienda. Hazla en Windows 10 y, si se puede, también en Windows 11, con una instalación nueva. Marca cada casilla y anota cualquier detalle raro (con captura de pantalla si es posible).

**Qué necesitas**

- Una PC con Windows conectada al Wi-Fi o al cable de la tienda (o una red parecida).
- Al menos un celular conectado al **mismo Wi-Fi** y, si la hay, la TV o una laptop con navegador.
- Los instaladores de la versión a probar (artefacto de **Actions** o borrador del release; ver [INSTALADOR_WINDOWS.md](INSTALADOR_WINDOWS.md)).
- Para la prueba de actualización: un release publicado de **1.0.0 con el actualizador activado** y una versión de prueba posterior (por ejemplo `1.0.1`).

## 1. Instalación

- [ ] Descarga el `.exe` y ábrelo. Si aparece **SmartScreen** («Windows protegió su PC»): comprueba que el archivo viene del repositorio oficial y elige **Más información → Ejecutar de todas formas**. Anota si el instalador aparece como firmado (editor conocido) o no.
- [ ] El asistente está en español y se instala sin pedir permisos de administrador (instalación por usuario).
- [ ] Al terminar, TCG Store Manager aparece en el menú Inicio y abre sin errores.
- [ ] En **Configuración → Acerca de**, la versión de la app y la del servidor son las esperadas (p. ej. `v1.0.0`).
- [ ] La carpeta `%APPDATA%\com.tcgstoremanager.app\` existe y contiene `tcg-store-manager.db`.
- [ ] (Opcional) Repite la instalación con el `.msi` en otra PC o usuario de prueba.

## 2. Primer uso

- [ ] El asistente inicial pide nombre de la tienda, nombre del administrador y PIN (4 a 8 dígitos).
- [ ] Al terminar entra directo a **Inicio**.
- [ ] Cierra sesión y vuelve a entrar eligiendo tu nombre y escribiendo el PIN.
- [ ] Un PIN incorrecto muestra error; varios seguidos bloquean al usuario por un rato.
- [ ] En **Configuración → Usuarios**, crea un usuario **Staff** y uno **Pantalla**; entra con cada uno y revisa que el Staff no vea Configuración y que Pantalla solo vea las pantallas públicas.
- [ ] Crea un cliente, recárgale créditos y haz un cobro rápido con un producto del catálogo.
- [ ] Cierra la app por completo, vuelve a abrirla y confirma que los datos siguen ahí.

## 3. Torneo y ventanas de TV

- [ ] Crea un torneo (por ejemplo Suizo + Top cut), inscribe al menos 6 clientes e inícialo.
- [ ] Desde el torneo, abre **Pantalla TV: ¿Dónde me toca?**: se abre una **ventana aparte**. Arrástrala a un segundo monitor o TV (o ponla en pantalla completa con F11) y comprueba que se ve bien.
- [ ] Captura un resultado en la ventana principal: la ventana de TV se actualiza sola en unos segundos.
- [ ] Abre también las vistas de reloj, clasificación y bracket, y la **Pantalla TV** del ranking.
- [ ] Imprime las hojas de resultados o los emparejamientos de una ronda (puede ser a PDF).
- [ ] Termina el torneo, revisa los premios en créditos y los puntos del ranking.

## 4. Archivos CSV y PNG

- [ ] En **Créditos → Reportes**, descarga el CSV y ábrelo en Excel: acentos y ñ se ven bien, las columnas e importes son correctos.
- [ ] En los **Resultados** de un torneo, exporta la imagen del podio: se guarda un PNG que abre correctamente.
- [ ] En **Ranking**, exporta la imagen del ranking.
- [ ] En **Estadísticas → Metajuego**, exporta la gráfica como PNG.

## 5. Respaldos y restauración

- [ ] En **Configuración → Respaldos**, crea un respaldo manual: aparece en la lista con fecha y tamaño.
- [ ] Haz un cambio de prueba (por ejemplo, un cliente nuevo llamado «PRUEBA»).
- [ ] Restaura el respaldo: la app se recarga y el cliente «PRUEBA» ya no existe.
- [ ] Cambia la carpeta de respaldos a otra ruta (p. ej. `D:\Respaldos` o una memoria USB), crea un respaldo y comprueba que el archivo aparece ahí.
- [ ] Cierra la app, adelanta un día o espera 24 horas y ábrela: se crea un respaldo automático.
- [ ] Desinstala y reinstala la misma versión: se conservan usuarios, clientes y torneos.

## 6. Modo red (celulares, tabletas y TV por Wi-Fi)

- [ ] En **Configuración → Red**, activa **Abrir en la red local**.
- [ ] Aparece el aviso del **Firewall de Windows**: marca **solo «Redes privadas»**, deja sin marcar «Redes públicas» y pulsa **Permitir acceso**.
- [ ] Si la red Wi-Fi de la PC está como **pública**, cámbiala a **privada** (Configuración → Red e Internet → Wi-Fi → tu red → Tipo de perfil de red → Privada) y vuelve a probar.
- [ ] La pantalla muestra la dirección (p. ej. `http://192.168.1.50:7780`) y los **códigos QR**. Imprime la hoja de QR.
- [ ] Con un **celular en el mismo Wi-Fi**, escanea el QR del **portal del jugador**: abre la página sin instalar nada.
- [ ] Con un celular, escanea el QR de **staff**, entra con el usuario Staff y su PIN, y registra un cobro: se ve en la PC principal.
- [ ] En **Dispositivos conectados** aparece el celular; ciérrale la sesión desde la PC y comprueba que el celular vuelve a pedir el PIN.
- [ ] En la **TV** (navegador de la TV, Chromecast o laptop conectada), abre el QR o la dirección de **Pantalla / TV**, entra con el usuario Pantalla y elige un torneo o el ranking. Déjala abierta unos minutos: se actualiza sola.
- [ ] Un celular conectado a **datos móviles** (no al Wi-Fi) **no** debe poder abrir la dirección.
- [ ] Apaga la red local desde Configuración → Red: los celulares pierden la conexión.

## 7. Autorreporte de resultados

- [ ] En un torneo en curso, activa **Los jugadores pueden reportar resultados**.
- [ ] Desde el portal del jugador en dos celulares, cada jugador busca su nombre y ve su mesa y su rival.
- [ ] Un jugador reporta el resultado y lo confirma: en la PC aparece en **reportes pendientes**.
- [ ] Aplica un reporte y rechaza otro; el celular muestra el estado correcto.
- [ ] Con la opción desactivada, el portal ya no permite reportar.

## 8. Actualización automática (desde 1.0.0)

Requiere que la 1.0.0 instalada se haya compilado con el actualizador activado.

- [ ] Con la **1.0.0** instalada y con datos de prueba, publica en GitHub el release de prueba (p. ej. `v1.0.1`) con notas en la descripción.
- [ ] Abre TCG Store Manager como **administrador**: a los pocos segundos aparece el aviso «Nueva versión disponible».
- [ ] En **Configuración → Acerca de → Buscar actualizaciones** se ven la versión nueva y sus notas.
- [ ] Pulsa **Respaldar, instalar y reiniciar**: se ve el progreso (respaldo → descarga → instalación) y la app se cierra y vuelve a abrir sola.
- [ ] **Acerca de** muestra la versión nueva y todos los datos siguen ahí.
- [ ] En **Configuración → Respaldos** existe un respaldo creado justo antes de actualizar.
- [ ] Con un usuario **Staff** no aparece el aviso de actualización.
- [ ] Sin internet, «Buscar actualizaciones» muestra un error claro y la app sigue funcionando.
- [ ] Entrando como administrador desde un celular por la red local, **Acerca de** dice «Las actualizaciones automáticas no están configuradas en esta versión» (solo se actualiza desde la PC principal).

## 9. Punto de venta con lector e impresora

- [ ] Con el lector de código de barras conectado, en **Vender** escanear un producto registrado: entra al ticket (sin dar clic antes en el buscador).
- [ ] Escanear un código desconocido: aparece «Código … no registrado» y **Dar de alta** funciona.
- [ ] En **Inventario → Productos**, capturar un código con el lector en «Código de barras».
- [ ] En **Inventario → Entradas**, escanear 3 veces el mismo producto: la línea queda en 3.
- [ ] **Imprimir ticket** en la impresora de tickets (80 mm): sale completo y legible, sin hojas en blanco extra.
- [ ] **Imprimir corte** de caja en la misma impresora.
- [ ] Vender desde otra PC o tableta en la red local (Staff) y ver la venta en la PC principal.

## Resultado

| Windows | Versión probada | Fecha | Quién probó | ¿Todo bien? | Notas |
|---|---|---|---|---|---|
| 10 |  |  |  |  |  |
| 11 |  |  |  |  |  |
