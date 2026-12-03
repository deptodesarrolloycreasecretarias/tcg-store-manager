//! Emparejamiento de peso máximo / costo mínimo en grafos generales.
//!
//! Port fiel de `mwmatching.py` de Joris van Rantwijk (algoritmo de Edmonds
//! "blossom" con variables duales, O(n³)), la misma base que usa
//! `networkx.max_weight_matching`. Diferencias con el original:
//!
//! - Todo es entero (`i64`): no hay problemas de redondeo. El original admite
//!   pesos enteros siempre que la holgura de las aristas S-S sea par; aquí los
//!   pesos se **duplican** internamente para garantizarlo con holgura de sobra.
//! - `blossomLeaves` es iterativo (misma secuencia que el generador recursivo).
//! - Los índices negativos de Python (`lista[j]` con `j < 0`) se emulan con
//!   `rem_euclid`.
//!
//! Sobre esta base, [`min_cost_perfect_matching`] convierte costos en pesos
//! (`peso = K − costo`) y pide cardinalidad máxima, de modo que el resultado es
//! el emparejamiento **perfecto** de menor costo total.

/// Centinela para "sin valor" (el `-1` del original).
const NONE: usize = usize::MAX;

/// Diferencia máxima admitida entre el mayor y el menor costo (o peso).
/// Con pesos duplicados y variables duales acotadas por el peso máximo, las
/// sumas intermedias quedan muy por debajo de `i64::MAX`.
pub const MAX_COST_SPREAD: i64 = 1 << 58;

/// Emparejamiento perfecto de costo mínimo en un grafo general.
///
/// `n` nodos (par); `cost(i, j)` = `None` si la arista está prohibida. Solo se
/// consulta con `i < j` (el costo se asume simétrico). Los costos pueden ser
/// negativos, pero la diferencia entre el mayor y el menor debe ser como mucho
/// [`MAX_COST_SPREAD`] (precondición del programador, no entrada del usuario).
///
/// Devuelve `mate[i] = j` o `None` si no existe emparejamiento perfecto.
pub fn min_cost_perfect_matching(
    n: usize,
    cost: impl Fn(usize, usize) -> Option<i64>,
) -> Option<Vec<usize>> {
    if n % 2 == 1 {
        return None;
    }
    if n == 0 {
        return Some(Vec::new());
    }
    let mut edges: Vec<(usize, usize, i64)> = Vec::with_capacity(n * (n - 1) / 2);
    for i in 0..n {
        for j in (i + 1)..n {
            if let Some(c) = cost(i, j) {
                edges.push((i, j, c));
            }
        }
    }
    let max_c = edges.iter().map(|e| e.2).max()?;
    let min_c = edges.iter().map(|e| e.2).min()?;
    assert!(
        i128::from(max_c) - i128::from(min_c) <= i128::from(MAX_COST_SPREAD),
        "costos fuera de rango para el emparejamiento"
    );
    // peso = K − costo con K = max + 1: todos los pesos ≥ 1. Como se pide
    // cardinalidad máxima, K constante no altera cuál perfecto es el óptimo.
    for e in &mut edges {
        e.2 = max_c - e.2 + 1;
    }
    let mate = max_weight_matching(n, &edges, true);
    let mut out = Vec::with_capacity(n);
    for m in mate {
        out.push(m?);
    }
    Some(out)
}

/// Emparejamiento de peso máximo (Edmonds / Van Rantwijk).
///
/// `edges` = `(i, j, peso)` con `i != j < n`, sin aristas repetidas. Si
/// `max_cardinality`, busca el de mayor peso entre los de cardinalidad máxima.
/// Devuelve `mate[v] = Some(w)` o `None` si `v` queda libre.
pub fn max_weight_matching(
    n: usize,
    edges: &[(usize, usize, i64)],
    max_cardinality: bool,
) -> Vec<Option<usize>> {
    if edges.is_empty() || n == 0 {
        return vec![None; n];
    }
    let max_w = edges.iter().map(|e| e.2).max().unwrap_or(0).max(0);
    let min_w = edges.iter().map(|e| e.2).min().unwrap_or(0).min(0);
    assert!(
        i128::from(max_w) - i128::from(min_w) <= i128::from(MAX_COST_SPREAD),
        "pesos fuera de rango para el emparejamiento"
    );
    // Pesos duplicados: todas las holguras y duales quedan pares.
    let edges: Vec<(usize, usize, i64)> = edges
        .iter()
        .map(|&(i, j, w)| {
            assert!(i < n && j < n && i != j, "arista inválida");
            (i, j, 2 * w)
        })
        .collect();
    let mut st = State::new(n, &edges, max_cardinality);
    st.solve();
    st.mate
        .iter()
        .map(|&p| {
            if p == NONE {
                None
            } else {
                Some(st.endpoint[p])
            }
        })
        .collect()
}

/// Estado del algoritmo; los nombres siguen al original para facilitar la
/// comparación línea por línea.
struct State<'a> {
    n: usize,
    edges: &'a [(usize, usize, i64)],
    max_cardinality: bool,
    /// `endpoint[p]` = vértice en el extremo `p` (arista `p / 2`).
    endpoint: Vec<usize>,
    /// Extremos remotos de las aristas incidentes a cada vértice.
    neighbend: Vec<Vec<usize>>,
    /// `mate[v]` = extremo remoto de la arista emparejada, o `NONE`.
    mate: Vec<usize>,
    /// 0 = sin etiqueta, 1 = S, 2 = T (5 = marca temporal; −1 = blossom libre).
    label: Vec<i8>,
    labelend: Vec<usize>,
    inblossom: Vec<usize>,
    blossomparent: Vec<usize>,
    blossomchilds: Vec<Vec<usize>>,
    blossombase: Vec<usize>,
    blossomendps: Vec<Vec<usize>>,
    bestedge: Vec<usize>,
    blossombestedges: Vec<Option<Vec<usize>>>,
    unusedblossoms: Vec<usize>,
    dualvar: Vec<i64>,
    allowedge: Vec<bool>,
    queue: Vec<usize>,
}

/// Índice estilo Python (negativos cuentan desde el final).
#[inline]
fn py(j: isize, len: usize) -> usize {
    j.rem_euclid(len as isize) as usize
}

impl<'a> State<'a> {
    fn new(n: usize, edges: &'a [(usize, usize, i64)], max_cardinality: bool) -> Self {
        let nedge = edges.len();
        let max_w = edges.iter().map(|e| e.2).max().unwrap_or(0).max(0);
        let mut endpoint = Vec::with_capacity(2 * nedge);
        for &(i, j, _) in edges {
            endpoint.push(i);
            endpoint.push(j);
        }
        let mut neighbend = vec![Vec::new(); n];
        for (k, &(i, j, _)) in edges.iter().enumerate() {
            neighbend[i].push(2 * k + 1);
            neighbend[j].push(2 * k);
        }
        let mut blossombase: Vec<usize> = (0..n).collect();
        blossombase.extend(std::iter::repeat_n(NONE, n));
        let mut dualvar = vec![max_w; n];
        dualvar.extend(std::iter::repeat_n(0, n));
        Self {
            n,
            edges,
            max_cardinality,
            endpoint,
            neighbend,
            mate: vec![NONE; n],
            label: vec![0; 2 * n],
            labelend: vec![NONE; 2 * n],
            inblossom: (0..n).collect(),
            blossomparent: vec![NONE; 2 * n],
            blossomchilds: vec![Vec::new(); 2 * n],
            blossombase,
            blossomendps: vec![Vec::new(); 2 * n],
            bestedge: vec![NONE; 2 * n],
            blossombestedges: vec![None; 2 * n],
            unusedblossoms: (n..2 * n).collect(),
            dualvar,
            allowedge: vec![false; nedge],
            queue: Vec::new(),
        }
    }

    /// Holgura de la arista `k` (no negativa en todo momento).
    #[inline]
    fn slack(&self, k: usize) -> i64 {
        let (i, j, w) = self.edges[k];
        self.dualvar[i] + self.dualvar[j] - 2 * w
    }

    /// Vértices (hojas) contenidos en el blossom `b`, en el mismo orden que el
    /// generador recursivo del original.
    fn leaves(&self, b: usize) -> Vec<usize> {
        let mut out = Vec::new();
        let mut stack = vec![b];
        while let Some(t) = stack.pop() {
            if t < self.n {
                out.push(t);
            } else {
                stack.extend(self.blossomchilds[t].iter().rev().copied());
            }
        }
        out
    }

    /// Etiqueta el vértice `w` (y su blossom) con `t` llegando por el extremo `p`.
    fn assign_label(&mut self, w: usize, t: i8, p: usize) {
        let b = self.inblossom[w];
        debug_assert!(self.label[w] == 0 && self.label[b] == 0);
        self.label[w] = t;
        self.label[b] = t;
        self.labelend[w] = p;
        self.labelend[b] = p;
        self.bestedge[w] = NONE;
        self.bestedge[b] = NONE;
        if t == 1 {
            // b pasa a S: sus vértices entran a la cola.
            let lv = self.leaves(b);
            self.queue.extend(lv);
        } else if t == 2 {
            // b pasa a T: su pareja (base) recibe S.
            let base = self.blossombase[b];
            let mb = self.mate[base];
            debug_assert!(mb != NONE);
            self.assign_label(self.endpoint[mb], 1, mb ^ 1);
        }
    }

    /// Rastrea desde `v` y `w` hacia la raíz; devuelve la base del nuevo
    /// blossom o `NONE` si se encontró un camino aumentante.
    fn scan_blossom(&mut self, v: usize, w: usize) -> usize {
        let mut path = Vec::new();
        let mut base = NONE;
        let (mut v, mut w) = (v, w);
        while v != NONE || w != NONE {
            let mut b = self.inblossom[v];
            if self.label[b] & 4 != 0 {
                base = self.blossombase[b];
                break;
            }
            debug_assert!(self.label[b] == 1);
            path.push(b);
            self.label[b] = 5;
            if self.labelend[b] == NONE {
                // Llegamos a la raíz.
                v = NONE;
            } else {
                v = self.endpoint[self.labelend[b]];
                b = self.inblossom[v];
                debug_assert!(self.label[b] == 2);
                v = self.endpoint[self.labelend[b]];
            }
            if w != NONE {
                std::mem::swap(&mut v, &mut w);
            }
        }
        for b in path {
            self.label[b] = 1;
        }
        base
    }

    /// Crea un blossom con base `base` cerrado por la arista `k`.
    fn add_blossom(&mut self, base: usize, k: usize) {
        let (mut v, mut w, _) = self.edges[k];
        let bb = self.inblossom[base];
        let mut bv = self.inblossom[v];
        let mut bw = self.inblossom[w];
        let b = self
            .unusedblossoms
            .pop()
            .expect("siempre hay blossoms libres");
        self.blossombase[b] = base;
        self.blossomparent[b] = NONE;
        self.blossomparent[bb] = b;
        let mut path = Vec::new();
        let mut endps = Vec::new();
        while bv != bb {
            self.blossomparent[bv] = b;
            path.push(bv);
            endps.push(self.labelend[bv]);
            v = self.endpoint[self.labelend[bv]];
            bv = self.inblossom[v];
        }
        path.push(bb);
        path.reverse();
        endps.reverse();
        endps.push(2 * k);
        while bw != bb {
            self.blossomparent[bw] = b;
            path.push(bw);
            endps.push(self.labelend[bw] ^ 1);
            w = self.endpoint[self.labelend[bw]];
            bw = self.inblossom[w];
        }
        debug_assert!(self.label[bb] == 1);
        self.label[b] = 1;
        self.labelend[b] = self.labelend[bb];
        self.dualvar[b] = 0;
        self.blossomchilds[b] = path.clone();
        self.blossomendps[b] = endps;
        for lv in self.leaves(b) {
            if self.label[self.inblossom[lv]] == 2 {
                // Un vértice T dentro del nuevo blossom S: a la cola.
                self.queue.push(lv);
            }
            self.inblossom[lv] = b;
        }
        // Mejores aristas del nuevo blossom hacia cada blossom S vecino.
        let mut bestedgeto = vec![NONE; 2 * self.n];
        for &bv in &path {
            let nblists: Vec<Vec<usize>> = match self.blossombestedges[bv].take() {
                None => self
                    .leaves(bv)
                    .into_iter()
                    .map(|lv| self.neighbend[lv].iter().map(|p| p / 2).collect())
                    .collect(),
                Some(l) => vec![l],
            };
            for nblist in nblists {
                for k in nblist {
                    let (i, j, _) = self.edges[k];
                    let j = if self.inblossom[j] == b { i } else { j };
                    let bj = self.inblossom[j];
                    if bj != b
                        && self.label[bj] == 1
                        && (bestedgeto[bj] == NONE || self.slack(k) < self.slack(bestedgeto[bj]))
                    {
                        bestedgeto[bj] = k;
                    }
                }
            }
            self.blossombestedges[bv] = None;
            self.bestedge[bv] = NONE;
        }
        let list: Vec<usize> = bestedgeto.into_iter().filter(|&k| k != NONE).collect();
        self.bestedge[b] = NONE;
        for &k in &list {
            if self.bestedge[b] == NONE || self.slack(k) < self.slack(self.bestedge[b]) {
                self.bestedge[b] = k;
            }
        }
        self.blossombestedges[b] = Some(list);
    }

    /// Deshace el blossom `b` (al final de una etapa o por delta tipo 4).
    fn expand_blossom(&mut self, b: usize, endstage: bool) {
        let childs = self.blossomchilds[b].clone();
        for &s in &childs {
            self.blossomparent[s] = NONE;
            if s < self.n {
                self.inblossom[s] = s;
            } else if endstage && self.dualvar[s] == 0 {
                self.expand_blossom(s, endstage);
            } else {
                for lv in self.leaves(s) {
                    self.inblossom[lv] = s;
                }
            }
        }
        if !endstage && self.label[b] == 2 {
            // Reetiquetar los sub-blossoms en el camino desde la entrada hasta la base.
            let len = childs.len();
            let endps = self.blossomendps[b].clone();
            let entrychild = self.inblossom[self.endpoint[self.labelend[b] ^ 1]];
            let mut j = childs
                .iter()
                .position(|&c| c == entrychild)
                .expect("hijo de entrada") as isize;
            let (jstep, endptrick): (isize, usize) = if j & 1 == 1 {
                j -= len as isize;
                (1, 0)
            } else {
                (-1, 1)
            };
            let et = endptrick as isize;
            let mut p = self.labelend[b];
            while j != 0 {
                // Reetiquetar el sub-blossom T.
                self.label[self.endpoint[p ^ 1]] = 0;
                self.label[self.endpoint[endps[py(j - et, len)] ^ endptrick ^ 1]] = 0;
                self.assign_label(self.endpoint[p ^ 1], 2, p);
                // Avanzar al siguiente sub-blossom S.
                self.allowedge[endps[py(j - et, len)] / 2] = true;
                j += jstep;
                p = endps[py(j - et, len)] ^ endptrick;
                // Avanzar al siguiente sub-blossom T.
                self.allowedge[p / 2] = true;
                j += jstep;
            }
            // La base T se reetiqueta sin pasar a su pareja.
            let bv = childs[py(j, len)];
            let ep = self.endpoint[p ^ 1];
            self.label[ep] = 2;
            self.label[bv] = 2;
            self.labelend[ep] = p;
            self.labelend[bv] = p;
            self.bestedge[bv] = NONE;
            j += jstep;
            while childs[py(j, len)] != entrychild {
                let bv = childs[py(j, len)];
                if self.label[bv] == 1 {
                    // Ya etiquetado S por otra vía.
                    j += jstep;
                    continue;
                }
                let found = self.leaves(bv).into_iter().find(|&lv| self.label[lv] != 0);
                if let Some(lv) = found {
                    debug_assert!(self.label[lv] == 2 && self.inblossom[lv] == bv);
                    self.label[lv] = 0;
                    let m = self.mate[self.blossombase[bv]];
                    self.label[self.endpoint[m]] = 0;
                    let le = self.labelend[lv];
                    self.assign_label(lv, 2, le);
                }
                j += jstep;
            }
        }
        self.label[b] = -1;
        self.labelend[b] = NONE;
        self.blossomchilds[b].clear();
        self.blossomendps[b].clear();
        self.blossombase[b] = NONE;
        self.blossombestedges[b] = None;
        self.bestedge[b] = NONE;
        self.unusedblossoms.push(b);
    }

    /// Intercambia aristas emparejadas/libres dentro de `b` para que `v` sea su base.
    fn augment_blossom(&mut self, b: usize, v: usize) {
        let mut t = v;
        while self.blossomparent[t] != b {
            t = self.blossomparent[t];
        }
        if t >= self.n {
            self.augment_blossom(t, v);
        }
        let childs = self.blossomchilds[b].clone();
        let endps = self.blossomendps[b].clone();
        let len = childs.len();
        let i = childs.iter().position(|&c| c == t).expect("hijo");
        let mut j = i as isize;
        let (jstep, endptrick): (isize, usize) = if i & 1 == 1 {
            j -= len as isize;
            (1, 0)
        } else {
            (-1, 1)
        };
        let et = endptrick as isize;
        while j != 0 {
            j += jstep;
            let t = childs[py(j, len)];
            let p = endps[py(j - et, len)] ^ endptrick;
            if t >= self.n {
                self.augment_blossom(t, self.endpoint[p]);
            }
            j += jstep;
            let t = childs[py(j, len)];
            if t >= self.n {
                self.augment_blossom(t, self.endpoint[p ^ 1]);
            }
            self.mate[self.endpoint[p]] = p ^ 1;
            self.mate[self.endpoint[p ^ 1]] = p;
        }
        self.blossomchilds[b].rotate_left(i);
        self.blossomendps[b].rotate_left(i);
        self.blossombase[b] = self.blossombase[self.blossomchilds[b][0]];
        debug_assert!(self.blossombase[b] == v);
    }

    /// Aumenta el emparejamiento por el camino que pasa por la arista `k`.
    fn augment_matching(&mut self, k: usize) {
        let (v, w, _) = self.edges[k];
        for (s0, p0) in [(v, 2 * k + 1), (w, 2 * k)] {
            let (mut s, mut p) = (s0, p0);
            loop {
                let bs = self.inblossom[s];
                debug_assert!(self.label[bs] == 1);
                if bs >= self.n {
                    self.augment_blossom(bs, s);
                }
                self.mate[s] = p;
                if self.labelend[bs] == NONE {
                    break;
                }
                let t = self.endpoint[self.labelend[bs]];
                let bt = self.inblossom[t];
                debug_assert!(self.label[bt] == 2);
                s = self.endpoint[self.labelend[bt]];
                let j = self.endpoint[self.labelend[bt] ^ 1];
                debug_assert!(self.blossombase[bt] == t);
                if bt >= self.n {
                    self.augment_blossom(bt, j);
                }
                self.mate[j] = self.labelend[bt];
                p = self.labelend[bt] ^ 1;
            }
        }
    }

    fn solve(&mut self) {
        let n = self.n;
        for _stage in 0..n {
            self.label.iter_mut().for_each(|x| *x = 0);
            self.bestedge.iter_mut().for_each(|x| *x = NONE);
            for x in &mut self.blossombestedges[n..] {
                *x = None;
            }
            self.allowedge.iter_mut().for_each(|x| *x = false);
            self.queue.clear();
            for v in 0..n {
                if self.mate[v] == NONE && self.label[self.inblossom[v]] == 0 {
                    self.assign_label(v, 1, NONE);
                }
            }
            let mut augmented = false;
            loop {
                while !augmented {
                    let Some(v) = self.queue.pop() else { break };
                    debug_assert!(self.label[self.inblossom[v]] == 1);
                    let nb = self.neighbend[v].clone();
                    for p in nb {
                        let k = p / 2;
                        let w = self.endpoint[p];
                        if self.inblossom[v] == self.inblossom[w] {
                            continue;
                        }
                        let mut kslack = 0;
                        if !self.allowedge[k] {
                            kslack = self.slack(k);
                            if kslack <= 0 {
                                self.allowedge[k] = true;
                            }
                        }
                        if self.allowedge[k] {
                            if self.label[self.inblossom[w]] == 0 {
                                self.assign_label(w, 2, p ^ 1);
                            } else if self.label[self.inblossom[w]] == 1 {
                                let base = self.scan_blossom(v, w);
                                if base != NONE {
                                    self.add_blossom(base, k);
                                } else {
                                    self.augment_matching(k);
                                    augmented = true;
                                    break;
                                }
                            } else if self.label[w] == 0 {
                                debug_assert!(self.label[self.inblossom[w]] == 2);
                                self.label[w] = 2;
                                self.labelend[w] = p ^ 1;
                            }
                        } else if self.label[self.inblossom[w]] == 1 {
                            let b = self.inblossom[v];
                            if self.bestedge[b] == NONE || kslack < self.slack(self.bestedge[b]) {
                                self.bestedge[b] = k;
                            }
                        } else if self.label[w] == 0
                            && (self.bestedge[w] == NONE || kslack < self.slack(self.bestedge[w]))
                        {
                            self.bestedge[w] = k;
                        }
                    }
                }
                if augmented {
                    break;
                }
                // Cambio de duales: elegir el menor delta.
                let mut deltatype = -1i32;
                let mut delta = 0i64;
                let mut deltaedge = NONE;
                let mut deltablossom = NONE;
                if !self.max_cardinality {
                    deltatype = 1;
                    delta = *self.dualvar[..n].iter().min().unwrap_or(&0);
                }
                for v in 0..n {
                    if self.label[self.inblossom[v]] == 0 && self.bestedge[v] != NONE {
                        let d = self.slack(self.bestedge[v]);
                        if deltatype == -1 || d < delta {
                            delta = d;
                            deltatype = 2;
                            deltaedge = self.bestedge[v];
                        }
                    }
                }
                for b in 0..2 * n {
                    if self.blossomparent[b] == NONE
                        && self.label[b] == 1
                        && self.bestedge[b] != NONE
                    {
                        let kslack = self.slack(self.bestedge[b]);
                        debug_assert!(kslack % 2 == 0);
                        let d = kslack / 2;
                        if deltatype == -1 || d < delta {
                            delta = d;
                            deltatype = 3;
                            deltaedge = self.bestedge[b];
                        }
                    }
                }
                for b in n..2 * n {
                    if self.blossombase[b] != NONE
                        && self.blossomparent[b] == NONE
                        && self.label[b] == 2
                        && (deltatype == -1 || self.dualvar[b] < delta)
                    {
                        delta = self.dualvar[b];
                        deltatype = 4;
                        deltablossom = b;
                    }
                }
                if deltatype == -1 {
                    // Sin más mejoras posibles (solo con cardinalidad máxima).
                    debug_assert!(self.max_cardinality);
                    deltatype = 1;
                    delta = (*self.dualvar[..n].iter().min().unwrap_or(&0)).max(0);
                }
                for v in 0..n {
                    match self.label[self.inblossom[v]] {
                        1 => self.dualvar[v] -= delta,
                        2 => self.dualvar[v] += delta,
                        _ => {}
                    }
                }
                for b in n..2 * n {
                    if self.blossombase[b] != NONE && self.blossomparent[b] == NONE {
                        match self.label[b] {
                            1 => self.dualvar[b] += delta,
                            2 => self.dualvar[b] -= delta,
                            _ => {}
                        }
                    }
                }
                match deltatype {
                    1 => break,
                    2 => {
                        self.allowedge[deltaedge] = true;
                        let (i, j, _) = self.edges[deltaedge];
                        let i = if self.label[self.inblossom[i]] == 0 {
                            j
                        } else {
                            i
                        };
                        self.queue.push(i);
                    }
                    3 => {
                        self.allowedge[deltaedge] = true;
                        let (i, _, _) = self.edges[deltaedge];
                        self.queue.push(i);
                    }
                    _ => self.expand_blossom(deltablossom, false),
                }
            }
            if !augmented {
                break;
            }
            // Fin de etapa: expandir blossoms S con dual 0.
            for b in n..2 * n {
                if self.blossomparent[b] == NONE
                    && self.blossombase[b] != NONE
                    && self.label[b] == 1
                    && self.dualvar[b] == 0
                {
                    self.expand_blossom(b, true);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    /// Mínimo costo de un emparejamiento perfecto por DP sobre subconjuntos.
    fn brute_min_cost(n: usize, c: &[Vec<Option<i64>>]) -> Option<i64> {
        let full = (1usize << n) - 1;
        let mut dp: Vec<Option<i64>> = vec![None; 1 << n];
        dp[0] = Some(0);
        for mask in 1..=full {
            if mask.count_ones() % 2 == 1 {
                continue;
            }
            let i = mask.trailing_zeros() as usize;
            let rest = mask & !(1 << i);
            let mut best: Option<i64> = None;
            for j in (i + 1)..n {
                if rest & (1 << j) != 0
                    && let (Some(cij), Some(sub)) = (c[i][j], dp[rest & !(1 << j)])
                {
                    let v = cij + sub;
                    best = Some(best.map_or(v, |b: i64| b.min(v)));
                }
            }
            dp[mask] = best;
        }
        dp[full]
    }

    /// Máximo peso (sin exigir cardinalidad) por DP: cada vértice libre o emparejado.
    fn brute_max_weight(n: usize, c: &[Vec<Option<i64>>]) -> i64 {
        let full = (1usize << n) - 1;
        let mut dp = vec![0i64; 1 << n];
        for mask in 1..=full {
            let i = mask.trailing_zeros() as usize;
            let rest = mask & !(1 << i);
            let mut best = dp[rest];
            for j in (i + 1)..n {
                if rest & (1 << j) != 0
                    && let Some(w) = c[i][j]
                {
                    best = best.max(w + dp[rest & !(1 << j)]);
                }
            }
            dp[mask] = best;
        }
        dp[full]
    }

    fn check_mate(mate: &[usize], c: &[Vec<Option<i64>>]) -> i64 {
        let mut total = 0;
        for (i, &j) in mate.iter().enumerate() {
            assert_ne!(i, j);
            assert_eq!(mate[j], i, "emparejamiento no simétrico");
            if i < j {
                total += c[i][j].expect("arista prohibida usada");
            }
        }
        total
    }

    fn graph() -> impl Strategy<Value = (usize, Vec<Vec<Option<i64>>>)> {
        (0usize..=6, -50i64..50, 1i64..=1000, 0u8..=3).prop_flat_map(|(half, lo, span, dens)| {
            let n = half * 2;
            proptest::collection::vec(
                proptest::option::weighted(0.95 - 0.2 * f64::from(dens), lo..lo + span),
                n * n,
            )
            .prop_map(move |flat| {
                let mut c = vec![vec![None; n]; n];
                for i in 0..n {
                    for j in (i + 1)..n {
                        c[i][j] = flat[i * n + j];
                        c[j][i] = flat[i * n + j];
                    }
                }
                (n, c)
            })
        })
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(2500))]
        #[test]
        fn coincide_con_fuerza_bruta((n, c) in graph()) {
            let got = min_cost_perfect_matching(n, |i, j| c[i][j]);
            let want = brute_min_cost(n, &c);
            match (got, want) {
                (None, None) => {}
                (Some(m), Some(w)) => prop_assert_eq!(check_mate(&m, &c), w),
                (g, w) => prop_assert!(false, "existencia distinta: {:?} vs {:?}", g, w),
            }
        }

        #[test]
        fn peso_maximo_sin_cardinalidad(
            (n0, c) in graph(),
            extra in 0usize..=1,
        ) {
            // También nodos impares (se ignora el último si extra = 1).
            let n = n0.saturating_sub(extra);
            let mut edges = Vec::new();
            for (i, row) in c.iter().enumerate().take(n) {
                for (j, w) in row.iter().enumerate().take(n).skip(i + 1) {
                    if let Some(w) = *w { edges.push((i, j, w)); }
                }
            }
            let mate = max_weight_matching(n, &edges, false);
            let mut total = 0;
            for (i, m) in mate.iter().enumerate() {
                if let Some(j) = *m {
                    prop_assert_eq!(mate[j], Some(i));
                    if i < j { total += c[i][j].unwrap(); }
                }
            }
            prop_assert_eq!(total, brute_max_weight(n, &c));
        }
    }

    #[test]
    fn casos_basicos() {
        assert_eq!(min_cost_perfect_matching(0, |_, _| Some(0)), Some(vec![]));
        assert_eq!(min_cost_perfect_matching(3, |_, _| Some(0)), None);
        assert_eq!(
            min_cost_perfect_matching(2, |_, _| Some(5)),
            Some(vec![1, 0])
        );
        assert_eq!(min_cost_perfect_matching(2, |_, _| None), None);
        // 0-1 caro, 0-2 y 1-3 baratos.
        let c = |i: usize, j: usize| {
            Some(if (i, j) == (0, 2) || (i, j) == (1, 3) {
                1
            } else {
                10
            })
        };
        assert_eq!(min_cost_perfect_matching(4, c), Some(vec![2, 3, 0, 1]));
    }

    #[test]
    fn grafos_medianos_contra_dp() {
        // 12-16 nodos con DP (rápido) para cubrir blossoms anidados más grandes.
        use rand::{Rng, SeedableRng};
        let mut rng = rand_chacha::ChaCha8Rng::seed_from_u64(7);
        for case in 0..60 {
            let n = 12 + 2 * (case % 3);
            let mut c = vec![vec![None; n]; n];
            for i in 0..n {
                for j in (i + 1)..n {
                    let v = if rng.gen_bool(0.7) {
                        Some(rng.gen_range(0..20))
                    } else {
                        None
                    };
                    c[i][j] = v;
                    c[j][i] = v;
                }
            }
            let got = min_cost_perfect_matching(n, |i, j| c[i][j]);
            let want = brute_min_cost(n, &c);
            assert_eq!(got.map(|m| check_mate(&m, &c)), want, "caso {case}");
        }
    }

    #[test]
    fn costos_grandes_sin_desbordar() {
        let n = 14;
        let c = |i: usize, j: usize| {
            Some(((i * 31 + j * 17) % 7) as i64 * (1i64 << 55) + (i * j) as i64)
        };
        let m = min_cost_perfect_matching(n, c).expect("perfecto");
        let cc: Vec<Vec<Option<i64>>> = (0..n)
            .map(|i| {
                (0..n)
                    .map(|j| if i == j { None } else { c(i.min(j), i.max(j)) })
                    .collect()
            })
            .collect();
        assert_eq!(Some(check_mate(&m, &cc)), brute_min_cost(n, &cc));
    }

    #[test]
    fn rendimiento_130_nodos() {
        use rand::{Rng, SeedableRng};
        let n = 130;
        let mut rng = rand_chacha::ChaCha8Rng::seed_from_u64(1);
        let c: Vec<Vec<i64>> = (0..n)
            .map(|_| {
                (0..n)
                    .map(|_| rng.gen_range(0..1_000_000_000_000))
                    .collect()
            })
            .collect();
        let t = std::time::Instant::now();
        let m = min_cost_perfect_matching(n, |i, j| Some(c[i][j])).expect("perfecto");
        let el = t.elapsed();
        assert!(m.iter().enumerate().all(|(i, &j)| m[j] == i));
        // Holgado para modo debug; en release es < 100 ms.
        assert!(el.as_secs_f64() < 2.0, "tardó {el:?}");
    }
}
