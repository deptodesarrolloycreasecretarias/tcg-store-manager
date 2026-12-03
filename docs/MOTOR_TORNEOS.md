# TCG Store Manager: motor de torneos (fase 3)

Módulo Rust **puro**, en `src-tauri/src/engine/`: sin BD, sin HTTP, sin reloj. La fase 4 lo conectará a la BD y a la interfaz.

**Tipos compartidos:** `engine/types.rs` es la fuente de verdad de los tipos (`Player`, `Match`, `Round`, `MatchResult`, `ScoringConfig`, `TiebreakConfig` y sus presets, `StandingRow`, `EngineWarning`, `EngineError`). **Nadie los cambia sin coordinar.** Si un agente necesita un tipo nuevo, lo define en su propio archivo; si necesita cambiar uno compartido, lo reporta.

**Aleatoriedad:** solo con `engine::rng::rng_for(seed, round, Purpose)`. Prohibido usar `thread_rng` u otras fuentes no deterministas. Con el mismo estado y la misma semilla, el resultado debe ser idéntico.

Las reglas se basan en las fuentes de [PROPUESTA.md](../PROPUESTA.md) (sección 4.3): Bandai CS 25-26, Play! Pokémon Handbook 2025, Konami KDE-US v2.5 y MTR Apéndice C.

---

## A. Suizo, desempates y todos contra todos (agente A)

Archivos: `engine/matching.rs`, `engine/standings.rs`, `engine/swiss.rs`, `engine/round_robin.rs`.

### A.1 `standings.rs`

```rust
/// Clasificación a partir de las rondas jugadas. Ignora las partidas `Pending`.
pub fn compute_standings(
    players: &[Player],
    rounds: &[Round],
    scoring: &ScoringConfig,
    tiebreak: &TiebreakConfig,
) -> EngineResult<Standings>;

/// Detecta empates totales que cruzan el corte (`TieAtCut`).
pub fn tie_at_cut(standings: &Standings, cut: usize) -> Option<EngineWarning>;
```

**Por jugador:**
- `points` = victorias × win + empates × draw + derrotas × loss + BYE × win.
- `DoubleLoss` cuenta como derrota para ambos.
- **Rondas anteriores a `joined_round`:** cuentan como derrota y ronda jugada, sin oponente.

**MW%** según `mw_mode`:
- `MatchPoints` (MTG, Bandai, Konami): `points / (win × rounds_played)`. El BYE cuenta como victoria y como ronda.
- `PokemonWins`: `(wins + 0.5 × draws) / rounds_played_sin_bye`. El BYE no cuenta en el numerador ni en el denominador. Un jugador cuyas únicas rondas fueron BYE tiene 0, y luego se aplica el piso.
- Si `rounds_played` es 0, el MW% es 0 (antes del piso).

**MW% de un oponente** (para OMW%): se toma su MW% y se acota con `mw_floor` y `mw_cap`. Si el oponente se retiró y existe `dropped_mw_cap`, se usa `min(cap, dropped_mw_cap)`.

**Desempates:**
- **OMW%:** promedio del MW% acotado de **cada partida** contra un oponente (si se enfrentaron dos veces, cuenta dos veces). Se excluyen los BYE y las rondas sin oponente. Sin oponentes: 0.
- **OOMW%:** promedio del OMW% de cada oponente, con el mismo criterio. Sin piso adicional.
- **GW%:** `(juegos ganados + ⅓ × juegos empatados) / juegos jugados` (MTR: 3 puntos por juego ganado, 1 por empatado).
  - Solo cuenta partidas con `GameScore`.
  - El BYE cuenta como 2-0 si **alguna** partida del torneo tiene `GameScore`; si ninguna lo tiene, `gw = None`.
  - Se acota con el mismo `mw_floor` al usarse como oponente (OGW%).
- **OGW%:** promedio del GW% acotado de los oponentes.
- **LossRoundSquares (Konami):** suma de `r²` de cada ronda `r` perdida (incluida `DoubleLoss`). **Mayor es mejor.**
- **`round_to_tenth_percent` (Konami):** redondea OMW% y OOMW% a 0.001 (una décima de punto porcentual) antes de comparar.
- **HeadToHead:**
  - `ExactlyTwo`: solo con 2 empatados exactos que jugaron entre sí con resultado no empate; gana quien ganó.
  - `AllPlayedEachOther`: solo si todos los pares del grupo jugaron. Se ordena por puntos directos (1 victoria, ½ empate); quienes quedan iguales siguen empatados.

**Orden:** puntos ↓ y luego `tiebreak.order` en orden. Al comparar flotantes se usa una tolerancia de `1e-9`.

**Posiciones compartidas:** si dos jugadores siguen iguales en **todo**, comparten `rank` (1, 2, 2, 4). Dentro del empate se ordenan por nombre (solo para mostrar) y luego por id.

### A.2 `matching.rs`

```rust
/// Emparejamiento perfecto de costo mínimo en un grafo general.
/// `n` nodos (par); `cost(i, j)` = None si la arista está prohibida.
/// Devuelve `mate[i] = j` o None si no existe emparejamiento perfecto.
pub fn min_cost_perfect_matching(n: usize, cost: impl Fn(usize, usize) -> Option<i64>) -> Option<Vec<usize>>;
```

- Implementar el **algoritmo de Edmonds (blossom) de peso máximo**. Se recomienda portar la implementación clásica de Van Rantwijk ("mwmatching"), O(n³). Se convierte costo en peso con `peso = K − costo`, con K suficientemente grande, para forzar la cardinalidad máxima.
- Debe manejar sin problema 130 nodos en menos de 100 ms en modo release.
- **Pruebas:** comparar contra fuerza bruta en grafos aleatorios de hasta 10 nodos (al menos 2 000 casos con proptest).

### A.3 `swiss.rs`

```rust
pub struct SwissConfig { pub scoring: ScoringConfig, pub tiebreak: TiebreakConfig, pub seed: u64 }

pub struct PairingOutcome { pub round: Round, pub warnings: Vec<EngineWarning> }

/// Rondas sugeridas (tabla de Konami): 4-8 → 3, 9-16 → 4, 17-32 → 5,
/// 33-64 → 6, 65-128 → 7, 129-226 → 8, más → ceil(log2 n). Con 2-3 → 2 (mínimo útil).
pub fn suggested_rounds(players: usize) -> u32;
/// Top cut sugerido: <9 → 0, 9-16 → 4, 17-32 → 8 (o 4), 33+ → 8.
pub fn suggested_top_cut(players: usize) -> u32;

/// Genera la siguiente ronda (número = rounds.len() + 1).
/// Error `PendingMatches` si la última ronda tiene partidas Pending.
pub fn pair_next_round(players: &[Player], rounds: &[Round], cfg: &SwissConfig) -> EngineResult<PairingOutcome>;
```

**Reglas de emparejamiento:**
1. **Jugadores activos:** `player.is_active_in(n)`. Se necesitan al menos 2.
2. **Ronda 1:** aleatoria (barajar con `rng_for(seed, 1, SwissPairing)`). Si son impares, el BYE va a un jugador al azar (el último tras barajar).
3. **Rondas siguientes:** se resuelve con `min_cost_perfect_matching`. Si son impares, se agrega un nodo "BYE".
   - **Revancha:** costo prohibitivo (p. ej. 10¹²). Si el emparejamiento solo es posible con revanchas, se permite la que tenga menor costo y se emite `ForcedRematch`.
   - **Diferencia de puntos:** costo `(Δpuntos)² × 1000`, para minimizar los *pair-downs*.
   - **BYE a quien ya tuvo uno:** costo 10¹⁰, y si es inevitable, `RepeatedBye`.
   - **Elección del BYE:** costo `puntos_del_jugador × 1000 + pequeño` (prefiere al de menor puntaje).
   - **Aleatoriedad dentro del grupo:** ruido entero `0..100` con `rng_for(seed, n, SwissPairing)`, menor que cualquier diferencia de puntos para no alterar los grupos.
4. **Mesas:**
   - Ordenar las partidas por la suma de puntos ↓ y luego por el mejor puntaje individual ↓. La mesa 1 es la de mayor puntaje.
   - Las partidas BYE van al final con `table = 0`.
   - Respetar `fixed_table` si no choca con otra fija; si choca, emitir `FixedTableIgnored`.
   - En cada partida, `p1` es el de más puntos (si empatan, se decide con la semilla).
5. **Resultado inicial:** las partidas BYE salen con `result = Bye` y las demás con `Pending`.
6. Los jugadores retirados o aún no inscritos no aparecen.

**Validaciones:** ids duplicados, partidas que mencionan jugadores desconocidos, `Bye` con `p2 = Some` o `p2 = None` sin `Bye` → `InvalidState`.

### A.4 `round_robin.rs`

```rust
/// Calendario completo, método del círculo. n impar → un BYE por ronda.
/// Rondas = n−1 (par) o n (impar). Orden de jugadores barajado con la semilla.
pub fn schedule(players: &[Player], seed: u64) -> EngineResult<Vec<Round>>;
```

- Cada par se enfrenta exactamente una vez y cada jugador tiene a lo más un BYE.
- Mesas numeradas 1..k en cada ronda.
- La clasificación usa `compute_standings` con el `TiebreakConfig` elegido. El preset recomendado para todos contra todos es `[HeadToHead(AllPlayedEachOther), Gw, Omw]`; documentarlo como constante `ROUND_ROBIN_TIEBREAK`.

### A.5 Pruebas obligatorias del agente A

Van en `src-tauri/tests/engine_swiss.rs`, más pruebas unitarias.

- **Ejemplos calculados a mano** para cada preset:
  - **Pokémon:** el ejemplo del handbook (1/5 = 25 %, 3/5 = 60 %, 5/5 = 100 %), un oponente retirado con tope de 75 % y el BYE fuera del cálculo.
  - **Magic:** el ejemplo del MTR (un jugador 1-3 con piso de 0.33) y GW% con marcadores 2-1 y 2-0.
  - **Konami:** el ejemplo `18726677053` (derrotas en las rondas 2 y 7 → 53) y el redondeo a décimas.
  - **Bandai:** OMW% y OOMW% con piso de 33 %.
- **Posiciones compartidas** 1-2-2-4. HeadToHead `ExactlyTwo` frente a `AllPlayedEachOther`, incluido un ciclo de 3 que debe quedar empatado.
- **Proptest:** miles de torneos simulados de 3 a 128 jugadores, con resultados aleatorios (empates, derrotas dobles), retiros e inscripciones tardías.
  - En cada ronda, cada jugador activo aparece exactamente una vez.
  - **Sin revanchas** mientras exista un emparejamiento sin revanchas. Verificarlo con fuerza bruta para n ≤ 10 y, para n mayores, comprobar que no hay `ForcedRematch` si rondas < n/2.
  - **BYE:** nadie recibe 2 BYE si había alternativa, y el BYE va a un jugador del grupo de menor puntaje posible.
  - Para n ≤ 10, el costo total (suma de Δpuntos²) es igual al óptimo por fuerza bruta.
  - Determinismo: misma semilla → mismas rondas.
- **Todos contra todos:** cada par exactamente una vez para n = 2..16.
- **Rendimiento:** 128 jugadores × 7 rondas en menos de 1 s en modo debug.

---

## B. Eliminación directa, doble eliminación y Top cut (agente B)

Archivos: `engine/elimination.rs`, `engine/top_cut.rs`. Los tipos de bracket se definen en `elimination.rs`.

### B.1 Modelo de bracket

```rust
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BracketSide { Winners, Losers, GrandFinal, GrandFinalReset, ThirdPlace }

#[serde(tag = "kind", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Slot {
    Seed { seed: u32 },              // jugador sembrado (1-based)
    WinnerOf { match_id: u32 },
    LoserOf { match_id: u32 },
    Bye,                             // hueco vacío (avanza el otro)
}

#[serde(rename_all = "camelCase")]
pub struct BracketMatch {
    pub id: u32,                     // único, 1-based, orden de juego sugerido
    pub side: BracketSide,
    pub round: u32,                  // 1-based dentro de su lado
    pub position: u32,               // 0-based dentro de la ronda (para dibujar)
    pub slot1: Slot, pub slot2: Slot,
    pub p1: Option<PlayerId>, pub p2: Option<PlayerId>, // resueltos cuando se conocen
    pub result: MatchResult,         // solo Pending, P1Win, P2Win o Bye (avance automático)
    pub games: Option<GameScore>,
    pub label: String,               // "Cuartos de final", "Semifinal", "Final", "Ronda 1 de perdedores"…
}

#[serde(rename_all = "camelCase")]
pub struct Bracket {
    pub format: EliminationFormat,   // Single | Double
    pub seeds: Vec<PlayerId>,        // seeds[0] = siembra 1
    pub matches: Vec<BracketMatch>,
    pub third_place_match: bool,
    pub grand_final_reset: bool,
}
```

### B.2 API

```rust
pub enum SeedingMode { Given, Random }   // Given: Player.seed y luego orden de la lista; Random: rng(seed, 0, RandomSeeding)

pub struct EliminationOptions { pub third_place_match: bool, pub grand_final_reset: bool, pub seed: u64, pub seeding: SeedingMode }

pub fn single_elimination(players: &[Player], opts: &EliminationOptions) -> EngineResult<Bracket>;
pub fn double_elimination(players: &[Player], opts: &EliminationOptions) -> EngineResult<Bracket>;

/// Registra un resultado (P1Win/P2Win; los empates no se permiten → InvalidResult),
/// propaga ganadores y perdedores y resuelve los BYE automáticos en cadena.
/// Corregir un resultado ya propagado se permite solo si las partidas siguientes
/// afectadas siguen Pending; si no, InvalidState.
pub fn report(bracket: &mut Bracket, match_id: u32, result: MatchResult, games: Option<GameScore>) -> EngineResult<()>;

/// Partidas listas para jugarse (ambos jugadores conocidos y Pending).
pub fn playable(bracket: &Bracket) -> Vec<&BracketMatch>;

pub fn is_complete(bracket: &Bracket) -> bool;

/// Posiciones finales con empates por ronda de eliminación:
/// single: 1, 2, 3 (con partido por el 3.º) o 3-3, 5-5-5-5, 9…;
/// double: 1, 2, 3, 4, 5-5, 7-7, 9-9-9-9, 13…
/// Los jugadores aún vivos quedan con rank = None.
pub fn placements(bracket: &Bracket) -> Vec<(PlayerId, Option<u32>)>;
```

**Reglas:**
- **Tamaño:** el bracket es la siguiente potencia de 2 (N). Los huecos son BYE y van a los **mejores sembrados**.
- **Orden de siembra estándar:** 1v8, 4v5, 2v7, 3v6 para 8 y la generalización recursiva para cualquier N, de modo que 1 y 2 solo puedan verse en la final.
- **BYE:** una partida con un `Bye` se resuelve sola al conocerse el otro jugador (`result = Bye`). En doble eliminación, el "perdedor" de una partida BYE es un `Bye` que se propaga al bracket de perdedores sin generar partidas jugables vacías.
- **Doble eliminación:**
  - Formato estándar con un bracket de perdedores de 2·log2(N) − 2 rondas.
  - Los perdedores de la ronda r del bracket de ganadores caen cruzados, para evitar revanchas tempranas: en rondas pares del bracket de perdedores se invierte el orden.
  - Gran final: ganador del bracket de ganadores contra el de perdedores. Si `grand_final_reset` y gana el del bracket de perdedores, se juega `GrandFinalReset`.
- **Mínimos:** 2 jugadores (single) y 3 (double); con menos, `NotEnoughPlayers`.

### B.3 `top_cut.rs`

```rust
/// Toma los primeros `cut` de la clasificación del suizo como siembras 1..cut
/// (con `Player.seed` asignado). Si un empate total cruza el corte devuelve
/// Ok((sembrados, Some(EngineWarning::TieAtCut))) y el organizador decide.
/// `cut` debe ser 2, 4, 8, 16 o 32 y ≤ número de jugadores no retirados.
pub fn seeds_from_standings(standings: &Standings, players: &[Player], cut: usize)
    -> EngineResult<(Vec<Player>, Option<EngineWarning>)>;
```

- Los jugadores retirados no entran al corte: se toman los siguientes.
- Para detectar el empate en el corte, comparar los `rank` del puesto `cut` y del `cut+1` (entre no retirados).

### B.4 Pruebas obligatorias del agente B

Van en `src-tauri/tests/engine_elimination.rs`.

- Orden de siembra para N = 2, 4, 8, 16, 32 (1v8, 4v5, 2v7, 3v6…).
- BYE para N = 3, 5, 6, 7, 9 y 13: los mejores sembrados avanzan solos y no hay partidas jugables con un hueco vacío.
- **Proptest:** para 2..64 jugadores, simular resultados aleatorios hasta completar el bracket.
  - **Single:** exactamente n−1 partidas reales, un campeón y posiciones correctas.
  - **Double:** cada jugador menos el campeón pierde exactamente 2 veces; partidas reales = 2n−2 o 2n−1 con reset; nadie juega después de su segunda derrota.
  - Ningún jugador aparece en dos partidas `playable` a la vez.
- Corrección de un resultado: permitida antes de que se juegue la siguiente partida, rechazada después.
- Partido por el 3.er lugar y reset de la gran final.
- `seeds_from_standings`: retirados excluidos y aviso `TieAtCut`.
- Serialización JSON de ida y vuelta de un `Bracket`.

---

## Comunes
- Código y comentarios en español. Mensajes de `EngineError` en español.
- Nada de `unwrap()` en código de producción para entradas del usuario: devolver `EngineError`.
- `cargo clippy --all-targets -- -D warnings` y `cargo fmt` limpios.
- Compilar y probar con `scripts/gg.sh cargo test --manifest-path src-tauri/Cargo.toml`.

---

## Decisiones de implementación (fase 3)

### Suizo (`swiss.rs`)
- **Costos del emparejamiento:** con los valores literales del contrato, el ruido acumulado podía alterar los grupos de puntos y un BYE lineal podía terminar en el líder. Por eso los costos usan **prioridades lexicográficas estrictas**, en este orden:
  1. revanchas (multiplicadas por las veces que ya jugaron);
  2. segundo BYE;
  3. grupo de puntos del jugador que recibe el BYE;
  4. Σ(Δpuntos/mcd)²;
  5. ruido aleatorio.

  Las escalas se calculan a partir del estado (en i128) para que un nivel nunca alcance al de arriba. Con 128 jugadores × 7 rondas, el costo máximo por arista ronda 1e11.
- **`PendingMatches`** se lanza si **cualquier** ronda tiene partidas pendientes.
- **Validaciones:** rondas fuera de secuencia, un jugador dos veces en la misma ronda o contra sí mismo → `InvalidState`.
- **Mesas fijas:** pueden ser mayores que el número de partidas (son mesas físicas). Si dos chocan, gana la partida mejor ubicada.
- **Rondas y corte sugeridos:**
  - `suggested_rounds` sigue la tabla completa de Konami (129-256 → 8, con tope de 12).
  - `suggested_top_cut` con 17-32 jugadores sugiere Top 8 (Konami sugiere 4; queda editable).

### Clasificación (`standings.rs`)
- **GW%:** un juego empatado vale ⅓ (MTR).
- **`row.mw`:** es el MW% ya acotado (con piso y topes), el mismo valor que cuenta cuando ese jugador es oponente de otro. El `gw` propio va sin piso; el OGW% sí lo aplica.
- **`wins`** no incluye los BYE (esos van en `byes`).
- **Konami:** OMW% y OOMW% se guardan redondeados. El OOMW% se calcula a partir de los OMW% sin redondear.
- **Enfrentamiento directo:** si dos jugadores se enfrentaron varias veces, se suman los resultados.

### Eliminación (`elimination.rs`)
- **Ids:** van en orden topológico (una partida solo depende de ids menores). En single, "Tercer lugar" va justo antes de la "Final".
- **BYE:** se propagan al construir el bracket. Nunca hay partidas vacías: las que quedarían con dos huecos se eliminan y se renumera.
- **Reset de la gran final:** si gana el campeón de ganadores, el reset queda con `result = Bye`, lo que significa "no se jugó".
- **Correcciones:** se permiten si ninguna partida que dependa de esa (directa o indirectamente) tiene ya un resultado jugado.
- **Marcador (`games`):** debe coincidir con el ganador.
- **Etiqueta extra:** "Final de ganadores" en doble eliminación.
- **Posiciones con BYE:** 1 + los jugadores que terminan por encima. Las partidas resueltas por BYE no eliminan a nadie.

### Pruebas
- `tests/engine_swiss.rs`: 35 pruebas, más `suizo_exhaustivo` (`#[ignore]`, 5 000 torneos de 3-128 jugadores; 18 s en release).
- `tests/engine_elimination.rs`: 15 pruebas, con 800 brackets simulados.
- `tests/engine_pipeline.rs`: suizo de 24 jugadores → Top 8 → campeón, con los 4 presets.
- Para correr la suite completa: `scripts/test-all.sh --full`.
