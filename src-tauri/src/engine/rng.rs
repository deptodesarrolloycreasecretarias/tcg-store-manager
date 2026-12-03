//! Aleatoriedad reproducible: cada torneo guarda una semilla y cada decisión
//! aleatoria deriva un generador de (semilla, ronda, propósito). Así, repetir
//! el cálculo con el mismo estado produce exactamente el mismo resultado.

use rand::SeedableRng;
use rand_chacha::ChaCha8Rng;

/// Propósitos distintos para que no compartan secuencia.
#[derive(Debug, Clone, Copy)]
#[repr(u64)]
pub enum Purpose {
    SwissPairing = 1,
    RandomSeeding = 2,
    TieBreak = 3,
    RoundRobin = 4,
}

/// Generador determinista para una ronda y un propósito.
pub fn rng_for(seed: u64, round: u32, purpose: Purpose) -> ChaCha8Rng {
    // SplitMix64 para mezclar bien las tres entradas.
    let mut z = seed
        ^ (u64::from(round)).wrapping_mul(0x9E37_79B9_7F4A_7C15)
        ^ (purpose as u64).wrapping_mul(0xD1B5_4A32_D192_ED03);
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^= z >> 31;
    ChaCha8Rng::seed_from_u64(z)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::Rng;

    #[test]
    fn reproducible_y_distinto_por_ronda() {
        let a: u64 = rng_for(42, 1, Purpose::SwissPairing).r#gen();
        let b: u64 = rng_for(42, 1, Purpose::SwissPairing).r#gen();
        let c: u64 = rng_for(42, 2, Purpose::SwissPairing).r#gen();
        let d: u64 = rng_for(42, 1, Purpose::TieBreak).r#gen();
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_ne!(a, d);
    }
}
