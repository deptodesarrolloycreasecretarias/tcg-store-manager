# GG Store: propuesta de aplicación

**Fecha:** 24-nov-2026 · **Versión:** 3 (decisiones finales del dueño incorporadas)

## 1. Objetivo

Una aplicación de escritorio **instalable (Tauri)** para administrar una tienda de cartas con **varios juegos**. Debe cubrir:

1. Clientes y sus datos.
2. **Créditos** internos de la tienda, con historial de en qué se gastan (descripción y cantidad). **1 crédito = 1 unidad de la moneda de la tienda** (configurable; por defecto, peso mexicano); se pueden usar para pagar ventas e inscripciones, aunque el medio de pago principal es el efectivo.
3. **Puntos de torneo por mes**, con el top mensual de cualquier mes.
4. **Torneos** en varios formatos: suizo fiel a las reglas oficiales, eliminación directa, doble eliminación y todos contra todos.
5. **Una PC principal** que funciona como servidor, a la que otros dispositivos de la tienda se conectan como **clientes** por la red local.

Prioridades: fácil de instalar y administrar, interfaz vistosa y reglas configurables por tienda, porque son torneos locales y pequeños.

---

## 2. Decisiones tomadas

| Tema | Decisión |
|---|---|
| Juegos | Varios. Vienen **precargados Digimon, Pokémon y Yu-Gi-Oh**, cada uno con sus reglas oficiales. Se pueden agregar más desde la app |
| Formatos | Suizo, Suizo + Top cut, eliminación directa, doble eliminación, todos contra todos |
| Equipos | **Una PC principal con Windows** y conexión opcional de clientes por red local |
| Tecnología | **Tauri 2, con la API en Rust** (axum + sqlx) |
| Reglas | Fieles al oficial (cálculo de desempates, BYE, emparejamiento), pero **los empates siempre están permitidos**. El tiempo por ronda, el "mejor de X" y qué pasa al agotarse el tiempo los decide la tienda |
| Empates finales | Si dos jugadores siguen igualados después de todos los desempates, **comparten lugar** (1-2-2-4), tanto en torneos como en el top mensual |
| Créditos | 1 crédito = 1 unidad de la moneda configurada (MXN por defecto). Medio de pago opcional (el principal es el efectivo) |
| Ranking | Tabla de puntos por mes y top de cualquier mes, **general y por juego** |
| Migración | No se migran datos de *Digimon Local App* |

---

## 3. Módulos

### 3.1 Clientes
- Datos: nombre, apodo, teléfono, correo, cumpleaños (opcional), notas y foto o avatar.
- **IDs oficiales por juego** (Bandai TCG+, Pokémon Player ID, Konami ID, etc.).
- Búsqueda rápida por nombre, apodo o teléfono.
- **Ficha del cliente:** saldo de créditos, historial de movimientos, torneos jugados, puntos por mes, estadísticas (victorias, derrotas y empates por juego) e historial contra cada rival.
- Los clientes no se borran: se desactivan, para conservar el historial.
- Al inscribir a alguien nuevo en un torneo, se puede dar de alta en un paso con solo apodo y teléfono.

### 3.2 Créditos (libro de movimientos)
El saldo **se calcula** sumando los movimientos. Nunca se edita a mano.

| Tipo | Signo | Ejemplo |
|---|---|---|
| `RECARGA` | + | "Recarga de créditos" |
| `COMPRA` | − | "Booster box BT-20" |
| `INSCRIPCION` | − | Cobro automático al inscribirse en un torneo |
| `PREMIO` | + | Premio automático por posición en un torneo |
| `AJUSTE` | ± | Corrección manual; el motivo es obligatorio |
| `REVERSO` | ± | Anula un movimiento anterior (nada se borra) |

Funciones:
- **Cobro rápido:** buscar al cliente, elegir productos del catálogo (o escribir descripción y cantidad) y confirmar. Se puede cobrar varios productos en una sola operación.
- **Catálogo de productos** opcional, con precio en créditos y categoría. Sirve para sugerir descripción y cantidad.
- Saldo negativo: no permitido por defecto (configurable).
- **Reportes:** movimientos por rango de fechas, créditos emitidos frente a consumidos, productos más canjeados y clientes con más saldo. Exportables a CSV.
- Cada movimiento registra qué usuario lo hizo y desde qué dispositivo (auditoría).

### 3.3 Puntos y ranking mensual
- **Tabla de puntos configurable:** una tabla general que usan todos los juegos, y cualquier juego puede tener la suya. Ejemplo:

  | Concepto | Puntos |
  |---|---|
  | Participar | 1 |
  | Cada victoria | 1 |
  | Cada empate | 0.5 |
  | 1.º lugar | 10 |
  | 2.º lugar | 7 |
  | 3.º-4.º | 5 |
  | 5.º-8.º | 3 |
  | Multiplicador por tipo de torneo | ×1 normal, ×2 especial |

- Los puntos se asignan **automáticamente al cerrar el torneo**, con la fecha del torneo.
- La tabla se guarda **versionada**: si la cambias en marzo, los puntos de febrero no se recalculan.
- Ajustes manuales con motivo (bonos o sanciones).
- **Top mensual**, en dos vistas:
  - **General:** suma los puntos de todos los juegos del mes.
  - **Por juego:** solo los puntos de Digimon, de Pokémon, de Yu-Gi-Oh, etc.
- Se elige mes, año y vista. Muestra posición, cliente, puntos, torneos jugados y victorias.
- **Empate de puntos = mismo lugar** (ranking 1-2-2-4): si dos clientes tienen los mismos puntos, comparten la posición y el siguiente lugar se salta.
- También se puede consultar un **rango de meses** (trimestre o año) y el historial mensual de un cliente.
- **Modo pantalla:** el top del mes en pantalla completa para la TV de la tienda, y exportable como imagen para redes sociales.

### 3.4 Torneos
Se detalla en la sección 4.

### 3.5 Administración
- Usuarios con rol y PIN: **Administrador** (todo), **Staff** (cobrar, inscribir y llevar torneos; sin ajustes ni configuración) y **Pantalla** (solo lectura).
- **Respaldo automático diario** (se conservan los últimos N), respaldo y restauración manual, y opción de guardar los respaldos en otra carpeta (USB o una carpeta sincronizada en la nube).
- Configuración de la tienda: nombre, logo, colores del tema, juegos y tablas de puntos.
- Registro de actividad: quién hizo qué y cuándo.
- Actualizaciones automáticas de la app.

---

## 4. Torneos

### 4.1 Formatos

| Formato | Uso típico | Puntos clave |
|---|---|---|
| **Suizo** | Torneo semanal | Sin revanchas, cruces por puntaje, desempates oficiales |
| **Suizo + Top cut** | Torneo especial | Top 4/8/16 (o el número que elijas) en eliminación directa, sembrado por posición (1v8, 4v5, 2v7, 3v6) |
| **Eliminación directa** | Torneos rápidos, pocas personas | Siembra aleatoria o por ranking del mes. Si el número de jugadores no es potencia de 2, los mejores sembrados reciben BYE |
| **Doble eliminación** | Eventos con pocas personas que quieren jugar más | Bracket de ganadores y de perdedores. Gran final con *reset* opcional |
| **Todos contra todos** (*round robin*) | Ligas pequeñas, 3-8 jugadores | Calendario por el método del círculo. Desempates: puntos, enfrentamiento directo, desempates del juego |

La arquitectura deja espacio para formatos futuros, como una **liga de varias semanas** que acumula resultados de varios torneos.

### 4.2 Configuración por torneo (la decide la tienda)
- **Juego:** carga las reglas por defecto de ese juego.
- **Mejor de:** 1, 3 o 5 juegos, con un valor para el suizo y otro para el Top cut.
- **Tiempo por ronda**, o sin tiempo.
- **Resultado al agotarse el tiempo:** empate, derrota doble o que lo decida el organizador.
- **Puntos por resultado:** victoria 3, empate 1 y derrota 0 por defecto, todos editables.
- **Número de rondas:** sugerido automáticamente y editable.
- **Inscripción:** costo en créditos (cobro automático), cupo máximo y si se permite inscripción tardía.
- **Premios en créditos** por posición (se abonan al cerrar).
- **Desempates:** preset según el juego o personalizado.
- **Lista de mazo:** opcional (texto libre o nombre del arquetipo), para estadísticas de metajuego local.

### 4.3 Reglas oficiales del suizo que se implementan

Validadas con las reglas oficiales de Bandai (Digimon CS 25-26 World Final) y las Magic Tournament Rules (Apéndice C).

**Emparejamiento**
- Ronda 1 aleatoria.
- En las rondas siguientes se agrupa por puntos y se empareja **aleatoriamente dentro de cada grupo**. Si un grupo queda impar, un jugador baja al siguiente grupo (*pair-down*), empezando por el grupo de arriba.
- **Nunca hay revanchas.** Si en un torneo muy pequeño una revancha es matemáticamente inevitable, la app lo avisa y pide confirmación.
- El emparejamiento se resuelve con un algoritmo de **costo mínimo** (*weighted matching*): busca el emparejamiento global con la menor diferencia de puntos posible y sin revanchas, en lugar de ir pareja por pareja.
- Los jugadores retirados (drop) no se emparejan.

**BYE**
- Solo hay BYE si el número de jugadores activos es impar.
- Lo recibe el jugador **de menor puntaje que no haya tenido BYE**, siempre que el resto del emparejamiento quede válido. La asignación del BYE forma parte del mismo cálculo.
- El BYE cuenta como **victoria** (puntos de victoria y, en partidas al mejor de 3, 2-0 en juegos).
- El BYE **no cuenta como oponente** al calcular los desempates.

**Rondas sugeridas** (editables; la tabla coincide con la oficial de Konami)

| Jugadores | Rondas suizo | Top cut sugerido |
|---|---|---|
| 4-8 | 3 | — |
| 9-16 | 4 | Top 4 |
| 17-32 | 5 | Top 4 / Top 8 |
| 33-64 | 6 | Top 8 |
| 65-128 | 7 | Top 8 |

**Desempates disponibles**

| Desempate | Definición |
|---|---|
| **MW%** | Puntos ÷ (puntos de victoria × rondas jugadas). Tiene un piso configurable |
| **OMW%** | Promedio del MW% de cada oponente (sin BYE). Cada MW% respeta el piso |
| **OOMW%** | Promedio del OMW% de cada oponente |
| **GW%** | Juegos ganados ÷ juegos jugados (empate = ½). Solo con partidas al mejor de 3 o más. Tiene piso |
| **OGW%** | Promedio del GW% de cada oponente |
| **Enfrentamiento directo** | Solo si todos los empatados jugaron entre sí |
| **Suma de cuadrados de las rondas perdidas** | Exclusivo de Konami. Perder en la ronda 2 suma 4 y en la 7 suma 49; **gana el número más alto**, porque perder tarde indica un camino más difícil |

**Presets de los juegos precargados**

| Juego | Puntos oficiales | Orden de desempate | Piso / tope del MW% | BYE |
|---|---|---|---|---|
| **Digimon** (Bandai) | V 3 · D 0 | Puntos → OMW% → OOMW% → enfrentamiento directo (lo agrega la app en lugar del sorteo oficial; solo si todos los empatados jugaron entre sí) | 33% (el documento de Bandai no lo define: se usa el estándar) | Cuenta como victoria; no cuenta en los desempates |
| **Pokémon** | V 3 · E 1 · D 0 | Puntos → OMW% → OOMW% → enfrentamiento directo (solo si son exactamente 2 empatados y jugaron entre sí) | Mínimo 25%, máximo 100%. Si el oponente se retiró, su máximo es 75% | Cuenta como victoria, pero **no cuenta como ronda jugada** ni como oponente |
| **Yu-Gi-Oh** (Konami) | V 3 · D 0 | Puntos → OMW% → OOMW% → suma de cuadrados de las rondas perdidas (el oficial los junta en un número `AABBBCCCDDD`, con porcentajes redondeados a una décima) | Sin piso oficial | Cuenta como victoria |

Otros presets disponibles para juegos que agregue la tienda: **Bandai** (One Piece, Dragon Ball, Gundam…, igual que Digimon), **Magic** (Puntos → OMW% → GW% → OGW%, piso 33%) y **Personalizado**.

**Empates permitidos en todos los juegos.** Aunque Digimon y Yu-Gi-Oh oficialmente puntúan 3/0, la tienda puede habilitar el empate (1 punto por defecto). El MW% ya lo contempla: vale los puntos de empate, como en Pokémon y Magic, así que el cálculo de desempates sigue siendo el oficial.

**Si siguen igualados después de todos los desempates, comparten lugar.** El oficial sortea (Bandai), ordena por ID (Konami) o juega una partida extra; aquí ambos quedan en la misma posición (1-2-2-4). Si el empate afecta el corte a Top 8, la app avisa para que el organizador decida (partida extra o sorteo).

**Retiro (drop)**
- Un jugador se puede retirar entre rondas, o durante una ronda: en ese caso su partida en curso se da por perdida, como indica Bandai.
- El retirado deja de emparejarse, pero **sigue contando** en los desempates de quienes jugaron contra él.
- Aparece en la tabla final marcado como retirado.

**Inscripción tardía** (opcional)
- El jugador entra con derrotas en las rondas que no jugó, y esas rondas no cuentan como oponentes.

### 4.4 Funciones de torneo adicionales
- **Mesas numeradas** y asignación de mesa. Opción de mesa fija para un jugador (accesibilidad).
- **Temporizador** de ronda en pantalla completa, con alarma y aviso de los últimos 5 minutos. Se puede pausar o agregar tiempo.
- **Pantalla de cruces** ordenada por apodo ("¿dónde me toca?") para la TV o el celular.
- **Hojas de resultados** imprimibles por mesa.
- **Captura rápida de resultados:** un clic por mesa (J1, J2, empate o derrota doble), más el marcador en juegos si es al mejor de 3.
- **Reporte por los jugadores** (opcional): desde su celular, con un código de mesa; el staff confirma. Conserva el flujo de reporte y confirmación de tu app actual.
- **Penalizaciones:** advertencia, pérdida de juego, pérdida de partida y descalificación, con nota. Las pérdidas afectan el resultado automáticamente.
- **Deshacer ronda**, **corregir un resultado** de una ronda anterior (recalcula todo) y **reabrir torneo**.
- **Posiciones compartidas** cuando no se puede desempatar.
- **Plantillas de torneo:** por ejemplo, "Digimon semanal" guarda toda la configuración.
- **Calendario** de próximos torneos e inscripción previa.
- **Resultados exportables** como imagen para redes sociales y como CSV.
- **Estadísticas de metajuego local**, si se registran mazos o arquetipos.

### 4.5 Flujo de un torneo
1. Crear desde una plantilla o desde cero.
2. Inscribir jugadores, con cobro automático en créditos y advertencia si no les alcanza.
3. Iniciar: rondas sugeridas y ronda 1 aleatoria con mesas.
4. Por ronda: cruces en pantalla, temporizador, captura de resultados, drops, penalizaciones y siguiente ronda.
5. Al terminar el suizo: tabla con desempates y, si aplica, bracket del Top cut.
6. Cerrar el torneo: posiciones finales, **puntos del mes** y **premios en créditos** automáticos.

### 4.6 Calidad del motor
Los motores de torneo serán un **módulo independiente con pruebas automatizadas**. Las pruebas cubrirán:
- Ninguna revancha.
- Nunca dos BYE para el mismo jugador.
- Desempates comparados contra ejemplos calculados a mano.
- Brackets correctos con cualquier número de jugadores.
- Miles de torneos simulados de 3 a 128 jugadores, con drops y empates.

Los puntos y desempates se **calculan a partir de las partidas** y no se guardan acumulados. Así, deshacer o corregir un resultado nunca descuadra nada (hoy *Digimon Local App* suma y resta a mano).

---

## 5. Arquitectura: una PC principal con clientes en red

```
┌──────────────── PC principal (app Tauri) ────────────────┐
│  Ventana de la app (React)  ──►  API local (Rust/axum)   │
│                                    │                     │
│                                SQLite (1 archivo)        │
│                                    │                     │
│          Servidor de red local (opcional, puerto 7777)   │
└────────────────────────────────────┬─────────────────────┘
                 Wi-Fi de la tienda  │  (sin internet)
      ┌──────────────────────┬───────┴──────────┬──────────────────┐
  Laptop o tablet staff   TV / pantalla      Celulares jugadores
  (navegador + PIN)       (solo lectura)     (cruces, timer, reporte)
```

- La PC principal ejecuta la app de escritorio. Toda la lógica y la base de datos viven ahí.
- **Modo servidor:** un interruptor en la configuración activa el servidor en la red local y muestra un **código QR** con la dirección.
- Los **clientes no instalan nada**: abren la dirección en el navegador. Ven la misma interfaz, limitada según el rol:
  - **Staff** (con PIN): cobrar, inscribir y capturar resultados desde otra laptop o tablet.
  - **Pantalla** (sin PIN): cruces, temporizador, posiciones y top del mes.
  - **Jugador** (sin cuenta): ver sus cruces y mesa y, si está habilitado, reportar su resultado con el código de mesa.
- **Tiempo real:** los cambios aparecen al instante en todos los dispositivos (WebSocket).
- **Seguridad:** solo red local, PIN por usuario, el servidor se apaga con un clic, y los dispositivos conectados se pueden ver y desconectar.
- Si la PC principal está apagada, los clientes no funcionan. Es lo esperado con una sola PC.

### Tecnología

| Pieza | Elección | Motivo |
|---|---|---|
| App de escritorio | **Tauri 2** | Instalador ligero para **Windows** (`.exe` con NSIS o `.msi`), con actualizador integrado. Usa WebView2, que ya viene en Windows 10 y 11 |
| Interfaz | **React + TypeScript + MUI** | La conoces de tu app actual. Una sola interfaz sirve a la ventana de escritorio y a los clientes del navegador |
| Lógica y API | **Rust (axum + sqlx)** dentro de Tauri | Con clientes en red, la lógica tiene que vivir en un servidor central. Rust queda en un solo proceso, sin dependencias extra y con un instalador pequeño |
| Base de datos | **SQLite** | Un archivo: respaldar es copiarlo |
| Tiempo real | WebSocket (axum) | Cruces, temporizador y resultados en vivo |

**Notas para Windows**
- La primera vez que se activa el modo servidor, Windows pide permiso en el firewall. La app explica qué aceptar: solo "redes privadas".
- Sin un certificado de firma de código, Windows SmartScreen muestra "aplicación no reconocida" al instalar. Se puede usar sin firma (clic en "Ejecutar de todas formas") o comprar un certificado más adelante.
- La base de datos y los respaldos se guardan en `%APPDATA%\GG Store\`. Desde la app se puede elegir otra carpeta para los respaldos.
- El desarrollo puede hacerse en Linux, y los instaladores de Windows se compilan con GitHub Actions o en una PC con Windows.

---

## 6. Modelo de datos (resumen)

```
clientes(id, nombre, apodo, telefono, email, cumpleanos, notas, foto, activo, creado_en)
clientes_ids_oficiales(cliente_id, juego_id, id_oficial)

productos(id, nombre, categoria, precio_creditos, activo)
movimientos_credito(id, cliente_id, tipo, cantidad, descripcion, producto_id?, torneo_id?,
                    reverso_de?, usuario_id, dispositivo, fecha)

juegos(id, nombre, preset_desempate, puntos_victoria, puntos_empate, permite_empate,
       piso_mw, tope_mw, logo, color)          -- precargados: Digimon, Pokémon, Yu-Gi-Oh
tablas_puntos(id, juego_id?, vigente_desde, reglas_json)        -- versionadas
puntos_ranking(id, cliente_id, juego_id, torneo_id?, puntos, concepto, fecha)
    -- top mensual = SUM(puntos) por cliente en el mes; general = todos los juegos,
    -- por juego = filtrado por juego_id. Mismos puntos = misma posición (1-2-2-4)

plantillas_torneo(id, nombre, juego_id, config_json)
torneos(id, juego_id, nombre, fecha, formato, estado, config_json, semilla_aleatoria)
inscripciones(id, torneo_id, cliente_id, mazo?, ronda_ingreso, retirado_en_ronda?,
              posicion_final?)
fases(id, torneo_id, tipo[SUIZO|TOP|ELIM|DOBLE_ELIM|ROUND_ROBIN], orden)
rondas(id, fase_id, numero, estado, inicio, fin, tiempo_pausado)
partidas(id, ronda_id, mesa, jugador1_id, jugador2_id?, resultado
         [J1|J2|EMPATE|DOBLE_DERROTA|BYE|PENDIENTE], juegos_j1, juegos_j2, juegos_empate,
         reportado_por?, confirmado_por?, siguiente_partida_id?)     -- enlace de bracket
penalizaciones(id, torneo_id, cliente_id, ronda_id?, tipo, nota, usuario_id)

usuarios(id, nombre, rol[ADMIN|STAFF|PANTALLA], pin_hash, activo)
actividad(id, usuario_id, dispositivo, accion, detalle_json, fecha)
```

---

## 7. Fases

| Fase | Contenido | Resultado |
|---|---|---|
| **1. Base** | Tauri + React + API Rust + SQLite, tema visual, usuarios y PIN, respaldos | App instalable |
| **2. Clientes y créditos** | Clientes, cobro rápido, catálogo, reportes | **Ya útil en la tienda** |
| **3. Motor de torneos** | Suizo (emparejamiento, BYE, drops, desempates y presets), eliminación directa, doble eliminación, todos contra todos y Top cut, con pruebas automatizadas | Motores validados |
| **4. Torneos (interfaz)** | Plantillas, inscripción con cobro, mesas, temporizador, resultados, penalizaciones, brackets visuales, cierre con premios | Torneos completos |
| **5. Ranking mensual** | Tablas de puntos versionadas, asignación automática, top de cualquier mes, modo pantalla, exportar imagen | Puntos de torneo |
| **6. Modo red** | Servidor LAN, QR, roles de cliente, tiempo real, reporte de resultados por jugadores | Clientes conectados |
| **7. Pulido** | Estadísticas de metajuego, calendario, actualizador automático, instaladores firmados | Versión 1.0 |

---

## 8. Pendientes por definir

1. **Valores de la tabla de puntos mensual.** Se puede arrancar con la tabla de ejemplo de la sección 3.3 y ajustarla desde la app.
2. **Nombre, logo y colores** de la tienda para el tema visual (se puede arrancar con uno provisional).

Todo lo demás está decidido: se puede empezar con la fase 1.

---

### Fuentes
- [Reglas oficiales Digimon CS 25-26 World Final (Bandai)](https://digimoncard.com/event/pdf/cs25-26_world-final_rule.pdf): 3/0, derrota doble por tiempo, OMW% → OOMW% → aleatorio, Top 8 al mejor de 3.
- [Digimon Card Game – General Rules (Bandai)](https://en.digimoncard.com/rule/pdf/general_rule.pdf): procedimiento de retiro.
- [Reglas Season 1 Final (Bandai HK)](https://hk.digimoncard.com/pdf/season1-final_rule.pdf)
- [MTR Apéndice C: desempates (Magic Judges)](https://blogs.magicjudges.org/rules/mtr-appendix-c/): piso del 33%, BYE excluido de los desempates, orden OMW% → GW% → OGW%.
- [MTG Wiki – Tiebreaker](https://mtg.wiki/page/Tiebreaker)
- [Play! Pokémon Tournament Rules Handbook (2025-01-01)](https://media.pocketmonsters.net/pdf/play-pokemon-tournament-rules-handbook-en-2025-01-01.pdf): puntos 3/1/0, Op Win % con mínimo 25%, máximo 100% (75% si el oponente se retiró), BYE fuera de los desempates, enfrentamiento directo, emparejamiento por grupos con *pair-down* y un solo BYE por jugador. Es una copia alojada por un tercero; el original está en [play.pokemon.com](https://play.pokemon.com/en-us/resources/documents/play-pokemon-tournament-rules-handbook).
- [Yu-Gi-Oh! TCG Tournament Policy v2.5 (Konami KDE-US)](https://img.yugioh-card.com/en/downloads/penalty_guide/YGOTCG_Tournament_Policy_v_2_5.pdf): puntos 3/0, desempate `AABBBCCCDDD`, tabla de rondas y Top cut.
