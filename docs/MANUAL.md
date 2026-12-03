# Manual de TCG Store Manager

Guía para el dueño y el staff de la tienda. Explica cómo usar la app día a día, sin tecnicismos.

**Contenido**

1. [Primer arranque](#1-primer-arranque)
2. [Usuarios y roles](#2-usuarios-y-roles)
3. [La pantalla de Inicio](#3-la-pantalla-de-inicio)
4. [Clientes](#4-clientes)
5. [Ventas, caja e inventario](#5-ventas-caja-e-inventario)
6. [Torneos de principio a fin](#6-torneos-de-principio-a-fin)
7. [Ranking y tablas de puntos](#7-ranking-y-tablas-de-puntos)
8. [Estadísticas y calendario](#8-estadísticas-y-calendario)
9. [Modo red: celulares, QR, TV y jugadores](#9-modo-red-celulares-qr-tv-y-jugadores)
10. [Respaldos](#10-respaldos)
11. [Actualizaciones](#11-actualizaciones)
12. [Preguntas frecuentes](#12-preguntas-frecuentes)

---

## 1. Primer arranque

La primera vez que abres TCG Store Manager aparece un asistente de tres pasos:

1. **¿Cómo se llama la tienda?** — El nombre aparece en la barra lateral, en el inicio de sesión y en las pantallas de TV.
2. **¿Quién administra?** — Tu nombre. Esta cuenta será la de **Administrador**: puede configurar todo y crear más usuarios.
3. **Crea tu PIN** — De 4 a 8 dígitos. Lo usarás cada vez que entres. No lo compartas.

Al terminar entras directo a **Inicio**. Después conviene revisar **Configuración**:

- **Tienda:** nombre, **ciudad** (sale en las imágenes del podio y del ranking), **logo** (PNG con fondo transparente; si no subes uno se usa el de TCG Store Manager), colores de la marca (se ven en vivo en toda la app), **moneda** (peso mexicano por defecto; 1 crédito vale 1 unidad de esa moneda y cambia el símbolo, los botones de cobro y el conteo de la caja) y si se permite **saldo negativo** (cobrar aunque al cliente no le alcance; queda a deber).
- **Juegos:** los juegos de cartas que maneja la tienda y sus reglas (por ejemplo, si se permiten empates).
- **Usuarios:** crea una cuenta para cada persona del staff (ver la siguiente sección).
- **Puntos:** cuántos puntos de ranking da cada torneo.
- **Respaldos:** confirma que el respaldo automático está activado.

### Entrar y salir

Al abrir la app aparece **«¿Quién va a atender hoy?»**: toca tu nombre y escribe tu PIN. Si alguien se equivoca de PIN varias veces seguidas, ese usuario queda bloqueado unos minutos por seguridad. Para cerrar sesión, pulsa **Salir** en la barra superior; hazlo siempre que dejes la PC sola.

## 2. Usuarios y roles

En **Configuración → Usuarios** (solo el Administrador) puedes crear, editar y desactivar cuentas. Hay tres roles:

| Rol | Qué puede hacer |
|---|---|
| **Administrador** | Todo, incluida la Configuración, los reportes de créditos, revertir operaciones y ajustar puntos del ranking. |
| **Staff** | Atiende la tienda: ventas, caja, entradas de mercancía, clientes, recargas, inscripciones y torneos. No ve Configuración, costos ni ganancias, y no cancela ventas. |
| **Pantalla** | Solo muestra las pantallas públicas (rondas, reloj, clasificación, ranking). Úsala para la TV. |

- Para cambiar el PIN de alguien, edítalo y escribe un **PIN nuevo**; si lo dejas vacío, se conserva el actual.
- Un usuario **desactivado** ya no aparece al iniciar sesión, pero su historial se conserva. No puedes desactivar tu propia cuenta.
- Todo lo importante queda en **Configuración → Actividad** (bitácora): inicios de sesión, PIN incorrectos, cambios de configuración, respaldos, etc.

## 3. La pantalla de Inicio

Es el resumen del día:

- **Accesos rápidos:** **Vender** (punto de venta), **Recargar** (agregar créditos: 50, 100, 200, 500 u otro monto), **Nuevo cliente** y **Buscar cliente**.
- **Buscar cliente desde cualquier pantalla:** presiona **Ctrl + K** y escribe nombre, apodo o teléfono.
- **Ventas de hoy:** total vendido, cuánto en efectivo y cuánto con créditos, y si la caja está abierta.
- **Números de hoy:** recargado, consumido, operaciones y clientes nuevos.
- **Estado de los respaldos:** en verde «Datos protegidos»; en amarillo si el último respaldo está atrasado o si todavía no hay ninguno.
- **Juegos activos** y torneos del día.

## 4. Clientes

En **Clientes** está la lista de jugadores registrados. Puedes buscar por nombre, apodo, teléfono, correo o ID oficial, y ordenar por nombre, mayor saldo o actividad reciente.

- **Registrar cliente:** con el botón o, si buscas un nombre que no existe, con «Registrar "…"». Basta con nombre y apodo; el teléfono y el correo son opcionales.
- **Ficha del cliente** (clic en su nombre):
  - Saldo de créditos, total recargado, total consumido, última actividad y fecha de alta.
  - **IDs oficiales** de cada juego (por ejemplo, su ID de Konami o Bandai).
  - **Foto** (opcional) para reconocerlo fácilmente.
  - **Historial de movimientos** con filtros y sus **Compras** en la tienda.
  - **Ranking del cliente:** sus puntos por mes, mejor posición y meses en 1.er lugar.
- **Desactivar cliente:** deja de aparecer en búsquedas y no puede recargar ni comprar, pero su historial se conserva. Se puede **reactivar** cuando quieras.

## 5. Ventas, caja e inventario

### 5.1 Vender

En **Vender** está el punto de venta. Funciona con el mouse, con la pantalla táctil, con el teclado y con un **lector de código de barras** (USB o Bluetooth; se conecta y listo, no necesita configuración).

1. **Agrega artículos:**
   - **Escanea** el código de barras: el producto entra al ticket. Escanear otra vez suma una unidad.
   - O escribe el nombre en **Buscar producto** y presiona **Enter**, o toca el producto en la rejilla.
   - **Cartas sueltas y artículos sin código:** botón **Artículo libre / carta suelta** (tecla **F2**). Escribe la descripción y el precio, por ejemplo «Charizard ex — $450». En los reportes se agrupan como «Cartas sueltas» (puedes elegir otra categoría).
   - Si escaneas un código que no existe, el Administrador puede **Darlo de alta** ahí mismo; el Staff puede **Venderlo como artículo libre**.
2. **Ajusta el ticket:** botones + y − para unidades, el lápiz para **cambiar el precio** solo en esta venta y **Descuento** para toda la venta.
3. **Cliente:** por defecto es **Público general** (sin registro). Para usar sus créditos, elige al cliente; verás su saldo.
4. **Forma de pago:**
   - **Todo en efectivo**, **Todo en créditos** o **Mixto** (por ejemplo 100 cr + $20). Con cliente, la app propone usar sus créditos hasta donde alcancen y el resto en efectivo.
   - Escribe lo **Recibido** o toca $50, $100, $200, $500 o **Exacto**: la app muestra el **cambio**.
   - Al público general solo se le cobra en efectivo.
5. **Cobrar** (tecla **F12** o **Ctrl + Enter**). Aparecen el folio, el cambio y el saldo que le queda al cliente. Puedes **Imprimir ticket** (impresora de tickets de 80 mm) y empezar otra con **Nueva venta** (**Enter**).

Si el sistema dice que no hay existencias pero tienes el producto en la mano, la app pregunta si quieres **Vender de todos modos**; luego corrige el inventario.

### 5.2 Historial de ventas

En **Vender → Ventas** están las ventas del día (el Administrador puede ver otros días), con búsqueda por folio o cliente. Al abrir una venta puedes reimprimir el ticket. Solo el **Administrador** puede **Cancelar venta** (con el motivo): se regresan las existencias, los créditos que usó el cliente y, si pagó en efectivo, se registra la salida de ese dinero en la caja.

### 5.3 Caja

En **Vender → Caja**:

1. **Abrir caja** al empezar el turno con el **Fondo inicial** (el efectivo con el que empiezas).
2. Durante el turno entran solos a la caja: las ventas en efectivo, las inscripciones a torneos pagadas en efectivo y las recargas de créditos cobradas en efectivo. Las devoluciones (inscripción quitada, torneo cancelado, venta cancelada) salen solas.
3. Registra a mano los **Ingresos** (por ejemplo, cambio que traes), **Retiros** (dinero que sacas de la caja) y **Gastos** (por ejemplo, garrafón de agua).
4. **Cerrar caja:** cuenta el efectivo (puedes contar por billetes y monedas) y escribe el **Efectivo contado**. La app muestra lo **esperado** y la **diferencia** (sobrante o faltante). Puedes **Imprimir corte**.

Si vendes con la caja cerrada, la venta se registra igual, pero ese efectivo no entra a ningún corte: la app te avisa y te ofrece **Abrir caja**.

### 5.4 Inventario

En **Inventario**:

- **Productos:** nombre, categoría, juego, precio, **códigos de barras** (puedes capturarlos con el lector; un producto puede tener varios), **existencia mínima** para avisar cuando queden pocos y, solo para el Administrador, el **costo** para ver la ganancia. Activa **Controlar stock** en los productos que quieras contar. El filtro **Existencias bajas** muestra lo que hay que resurtir.
- **Entradas:** cuando llegue mercancía, escanea cada pieza en **Escanear código** (cada escaneo suma una unidad) y presiona **Registrar entrada**. El Administrador puede anotar el costo.
- **Movimientos:** el historial de cada producto (entradas, ventas, cancelaciones y ajustes), con quién lo hizo.
- **Ajustar existencia** (Administrador): corrige el stock después de contar, con el motivo (merma, conteo físico, etc.).
- **Resumen** (Administrador): piezas en inventario y su valor a costo y a precio de venta.

### 5.5 Créditos

Los **créditos** son el saldo que el cliente tiene en la tienda (1 crédito vale 1 unidad de la moneda de la tienda; por defecto, 1 peso mexicano). Se usan para pagar ventas e inscripciones. En **Créditos**:

- **Recarga:** busca al cliente y toca un monto (50, 100, 200, 500) u **Otro monto**. Deja activado **Cobrada en efectivo** si te pagó en efectivo (entra a la caja); desactívalo si es una cortesía o promoción.
- **Diario:** todas las operaciones de créditos del día (o del rango que elijas), con filtros. Si hubo un error, el **Administrador** puede **Revertir** la operación indicando el motivo: se crea un movimiento contrario y el saldo se corrige. Nada se borra. Las compras hechas desde **Vender** no se revierten aquí: se cancela la venta. Si reviertes una recarga que se cobró en efectivo y devolviste el dinero, registra un **Retiro** en la caja.
- **Reportes** (Administrador): créditos recargados y consumidos, créditos en circulación y clientes con saldo, con descarga en **CSV**.

### 5.6 Reportes de ventas (solo Administrador)

En **Estadísticas → Ventas**: ventas por día, por categoría y por producto, cuánto fue en efectivo y en créditos, cancelaciones y la **ganancia** (de los productos que tienen costo). Se puede **Exportar CSV** para Excel.

## 6. Torneos de principio a fin

En **Torneos** verás tres listas: **En curso**, **Próximos** y finalizados.

### 6.1 Crear el torneo

Pulsa **Nuevo torneo** (o empieza desde una **Plantilla**). Elige el **juego** y el **formato**; lo demás se propone solo y lo puedes cambiar:

| Formato | Cuándo usarlo |
|---|---|
| **Suizo** | Todos juegan todas las rondas contra rivales con puntaje parecido. Gana el mejor récord. |
| **Suizo + Top cut** | Rondas de suizo y después los mejores pasan a eliminación directa. El clásico de torneo de tienda. |
| **Eliminación directa** | Quien pierde queda fuera. Rápido, para pocos jugadores. Opcional: partido por el 3.er lugar. |
| **Doble eliminación** | Hay que perder dos veces para quedar fuera. Opcional: reset de la gran final. |
| **Todos contra todos** | Cada jugador enfrenta una vez a todos. Para grupos pequeños. |

Otros datos del formulario:

- **Fecha y hora**, **Mejor de** (1 o 3 juegos) y **Minutos por ronda**.
- **Rondas:** en automático se calculan al iniciar según los inscritos. El **Top cut** también puede ser automático.
- **Inscripción:** costo en pesos, cupo máximo, registro de mazo (no registrar, arquetipo o lista completa) e inscripción tardía hasta cierta ronda.
- **Ranking:** si el torneo cuenta para el ranking y su **multiplicador** (2 = puntos dobles). Abajo se muestra qué tabla de puntos se usará.
- **Premios en créditos** por lugar (del lugar X al lugar Y, tantos créditos cada uno).
- **Guardar como plantilla** para repetir el mismo torneo cada semana con un clic.

### 6.2 Inscripciones

En la pestaña **Inscripciones** del torneo:

1. Busca al cliente y presiona **Enter** (o **Registrar un cliente nuevo** si no existe).
2. Si el torneo cuesta, elige cómo paga: **Efectivo** (viene elegido), **Crédito** (se descuenta de su saldo en la tienda) o **Cortesía** (no paga). Arriba de la lista ves cuánto se juntó en efectivo.
3. Si el torneo pide mazo, escríbelo (la app sugiere los nombres ya usados).

Puedes asignar una **mesa fija** (por ejemplo, para alguien en silla de ruedas), **Quitar inscripción** antes de empezar (si pagó con crédito se le devuelve solo; si pagó en efectivo, la app te recuerda devolverle el dinero) o **Retirar** a un jugador ya iniciado (deja de emparejarse, pero sus resultados se conservan).

### 6.3 Jugar las rondas

1. Pulsa **Iniciar torneo**. Se genera la primera ronda.
2. En la pestaña **Ronda** verás las mesas. Para capturar un resultado, haz clic en la mesa y usa los botones (**Gana J1**, **Empate**, **Gana J2**, **Doble derrota**) o el teclado. «Solo pendientes» filtra lo que falta.
3. **Imprimir** saca los emparejamientos para pegar en la pared o las hojas de resultado para cada mesa.
4. El **reloj** de la ronda se controla desde la misma pantalla (pausa, tiempo extra, alarma con sonido).
5. Cuando todas las mesas tengan resultado, pulsa **Siguiente ronda**.
6. ¿Te equivocaste? Haz clic en una mesa ya capturada para **corregir**. Si hace falta, **Deshacer la ronda** borra la última ronda emparejada.
7. **Clasificación** muestra la tabla en vivo (puntos, % de victorias de rivales, etc.). **Penalizaciones** registra amonestaciones con una nota.

En **Suizo + Top cut**, al terminar las rondas pulsa **Iniciar Top**; las partidas siguen en la pestaña **Bracket**, donde haces clic en la partida resaltada para dar el resultado.

### 6.4 Terminar

Pulsa **Finalizar torneo → Finalizar y pagar premios**. Se calculan las posiciones finales, se pagan los premios en créditos y se asignan los puntos del ranking. En **Resultados** puedes **exportar la imagen del podio** (PNG) para redes sociales.

- **Reabrir torneo:** revierte premios y posiciones y lo vuelve a poner en curso (por si hubo un error).
- **Cancelar torneo:** devuelve las inscripciones pagadas con crédito y los premios pagados; las pagadas en efectivo se registran como salida de la caja (entrega el dinero a cada jugador). No se puede deshacer.

## 7. Ranking y tablas de puntos

### Ranking

En **Ranking** ves los puntos del mes: **General** (todos los juegos) o **por juego**. Puedes ver también el trimestre, el año o un rango de meses. Los mismos puntos = la misma posición (los empates se permiten).

- **Exportar imagen** para publicar el top del mes.
- **Pantalla TV** abre el ranking en grande, ideal para la TV de la tienda.
- **Ajustar puntos** (Administrador): sumar o restar puntos a un cliente con un motivo (por ejemplo, un torneo especial). Queda en el historial del cliente y se puede borrar.

### Tablas de puntos

En **Configuración → Puntos** defines cuántos puntos da cada torneo al finalizar:

- **Por participar**, **por victoria**, **por empate** y **por posición** (1.º, 2.º, 3.º…), con un **mínimo de jugadores** para dar puntos por posición.
- Puede haber una tabla **General** y tablas propias de cada juego. Cada tabla tiene una fecha **Vigente desde**: para cambiar las reglas, crea una **nueva versión** con la fecha en que empieza a valer.
- Cambiar una tabla **no recalcula** los torneos pasados. Si de verdad lo necesitas, usa **Recalcular mes**: vuelve a calcular todos los torneos finalizados de ese mes con la tabla vigente en su fecha (los ajustes manuales se conservan).
- Una tabla que ya se usó no se puede editar ni borrar (para no cambiar resultados viejos sin querer).

## 8. Estadísticas y calendario

- **Estadísticas** (menú lateral, Staff y Administrador):
  - **Metajuego:** qué mazos se juegan más en cada juego, su porcentaje de victorias, quién gana torneos y cómo les va a unos contra otros. La gráfica se puede exportar como PNG.
  - **Asistencia:** torneos y jugadores por mes, qué días de la semana va más gente, jugadores nuevos y los más constantes.
- **Calendario** (en Torneos): los torneos del mes en una cuadrícula, con el color de cada juego. Clic en un día vacío para crear un torneo ese día; clic en un torneo para abrirlo. Al crear un torneo puedes marcar **Repetir cada semana hasta…** para programar varias semanas de una vez.
- Los jugadores ven los **Próximos torneos** en su portal y en la TV.

## 9. Modo red: celulares, QR, TV y jugadores

TCG Store Manager puede abrirse en los celulares, tabletas y la TV de la tienda **sin instalar nada**, mientras estén conectados al **mismo Wi-Fi** que la PC principal.

### Encenderlo

1. En la PC principal: **Configuración → Red → Abrir en la red local**.
2. La primera vez, Windows pregunta por el **Firewall**: marca **solo «Redes privadas»** y pulsa **Permitir acceso**. No marques «Redes públicas».
3. Si los celulares no logran entrar, revisa que la red Wi-Fi de la PC esté como **Privada** (Configuración de Windows → Red e Internet → Wi-Fi → tu red → Tipo de perfil de red → Privada).

### Los códigos QR

En la misma pantalla aparecen tres códigos QR. Pulsa **Imprimir hoja de QR** y pégala en el mostrador:

- **Staff:** el personal entra desde su celular con su usuario y PIN (para cobrar o capturar resultados desde las mesas).
- **Pantalla / TV:** cruces, reloj, clasificación y ranking.
- **Jugador:** el portal del jugador.

Los jugadores primero se conectan al Wi-Fi de la tienda y luego escanean el código con la cámara del celular.

### La TV

- **Con la TV conectada a la PC** (cable HDMI o segundo monitor): desde el torneo usa los botones **Pantalla TV** (¿Dónde me toca?, reloj, clasificación, bracket) o, en Ranking, **Pantalla TV**. Se abre una ventana aparte: arrástrala a la TV y ponla en pantalla completa (F11).
- **TV con navegador o laptop en el Wi-Fi:** abre la dirección del QR **Pantalla / TV**, entra con el usuario **Pantalla** y elige el torneo o el ranking. **Rotar vistas** alterna sola entre cruces, reloj y clasificación.
- Las pantallas se actualizan solas; no hace falta recargar.

### Portal del jugador

Desde su celular, cada jugador elige el torneo y escribe su nombre. Ve **su mesa, su rival, el tiempo de la ronda, sus resultados y la clasificación**. Si el organizador activa **Los jugadores pueden reportar resultados** en el torneo, el jugador también puede reportar el resultado de su mesa; el reporte llega a la PC como **pendiente** y el staff lo **aplica** o lo **rechaza**.

### Dispositivos conectados

**Configuración → Red → Dispositivos conectados** muestra qué celulares tienen una sesión de staff abierta. Si ves uno que no reconoces, pulsa **Desconectar**. Al apagar la red local se cierran todas las sesiones de la red.

## 10. Respaldos

Un respaldo es una copia completa de todos los datos (clientes, créditos, torneos, ranking, configuración).

- **Automático:** si está activado, la app crea un respaldo al abrirse cuando el último tiene más de 24 horas. Se conservan los últimos N automáticos (tú eliges cuántos); los más viejos se borran solos.
- **Manual:** **Configuración → Respaldos → Crear respaldo**. Hazlo antes de algo delicado (reabrir un torneo, recalcular un mes, etc.).
- **Carpeta:** por defecto se guardan en la carpeta de datos de la app (`%APPDATA%\com.tcgstoremanager.app\backups`). **Recomendación:** cámbiala a otra unidad, una memoria USB o una carpeta que se sincronice con la nube (OneDrive, Google Drive), para no perderlo todo si falla el disco.
- **Restaurar:** en la lista de respaldos, elige uno y **Restaurar**. Los datos vuelven a como estaban en ese momento y la app se recarga. Todo lo que se hizo después de ese respaldo se pierde, así que úsalo con cuidado.
- En **Inicio** verás si los respaldos están al día.

## 11. Actualizaciones

Cuando hay una versión nueva de TCG Store Manager:

1. Al abrir la app con una cuenta de **Administrador** aparece el aviso **«Nueva versión disponible»**. Pulsa **Ver**, o entra a **Configuración → Acerca de → Buscar actualizaciones**.
2. Lee las novedades y pulsa **Respaldar, instalar y reiniciar**.
3. La app crea un respaldo, descarga la versión nueva (verás el progreso), se cierra y vuelve a abrir sola. Tus datos se conservan.

Recomendaciones: actualiza cuando no haya un torneo en curso y con buena conexión a internet. Si aparece «Las actualizaciones automáticas no están configuradas en esta versión», pide al encargado técnico el instalador nuevo y ejecútalo encima: los datos se conservan.

## 12. Preguntas frecuentes

**Olvidé mi PIN.**
Otro Administrador puede ponerte un PIN nuevo desde Configuración → Usuarios. Si eres el único administrador y lo olvidaste, contacta al encargado técnico.

**El cliente dice que le cobraron dos veces.**
Revisa su ficha (pestañas de movimientos y **Compras**), el **Diario** o **Vender → Ventas**. Si una venta está duplicada, un Administrador puede **Cancelarla**; una recarga duplicada se **Revierte** desde el Diario.

**Me equivoqué en un resultado del torneo.**
Haz clic en la mesa ya capturada y corrige. Si ya emparejaste la siguiente ronda, la app avisa; puedes **Deshacer la ronda** para volver a emparejar. Si el torneo ya terminó, usa **Reabrir torneo**.

**Un jugador se fue a la mitad del torneo.**
En Inscripciones, pulsa **Retirar**. Ya no se empareja y conserva sus resultados.

**Los celulares no abren la página.**
Revisa que: (1) la red local esté encendida en Configuración → Red; (2) el celular esté en el **mismo Wi-Fi** que la PC (no con datos móviles); (3) el Firewall permita TCG Store Manager en **redes privadas**; (4) la red de la PC sea **Privada** en Windows. Algunas redes de invitados aíslan a los dispositivos entre sí: usa la red principal de la tienda.

**La TV dejó de actualizarse.**
Recarga la página en la TV. Si sigue igual, revisa que la PC principal esté encendida y con TCG Store Manager abierto.

**¿Se pierden los datos si desinstalo?**
Normalmente no: los datos quedan en `%APPDATA%\com.tcgstoremanager.app\`. Aun así, crea un respaldo antes de desinstalar o cambiar de PC.

**¿Cómo paso TCG Store Manager a otra PC?**
Crea un respaldo y cópialo a una memoria USB. Instala TCG Store Manager en la PC nueva, completa el asistente, ve a Configuración → Respaldos, cambia la carpeta a la de la USB y restaura el respaldo.

**Windows dice «Windows protegió su PC» al instalar.**
Pasa con instaladores sin firma digital. Si el archivo viene del sitio oficial de TCG Store Manager, elige **Más información → Ejecutar de todas formas**.

**¿Los puntos del ranking se reinician cada mes?**
Sí: el ranking es mensual. En Ranking puedes ver también el trimestre o el año sumando meses.
