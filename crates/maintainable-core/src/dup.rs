//! Near-duplicate detection by winnowing (Schleimer, Wilkerson and Aiken 2003,
//! the method behind MOSS). Each function's tokens are normalized (identifiers
//! and literals become placeholders), hashed in runs of `K` tokens, and a
//! minimum hash is kept from every window of `W` runs. Two functions are
//! similar when they share many fingerprints.

use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};

/// Tokens per hashed run.
pub const K: usize = 8;
/// Runs per winnowing window.
pub const W: usize = 4;
/// Functions shorter than this are skipped: too small to be meaningful copies.
pub const MIN_TOKENS: usize = 30;

pub fn fingerprints(tokens: &[u64]) -> Vec<u64> {
    if tokens.len() < MIN_TOKENS {
        return Vec::new();
    }
    let grams: Vec<u64> = tokens
        .windows(K)
        .map(|w| {
            let mut h = std::collections::hash_map::DefaultHasher::new();
            w.hash(&mut h);
            h.finish()
        })
        .collect();
    let mut picked: Vec<u64> = Vec::new();
    let mut last_pos = usize::MAX;
    for (start, win) in grams.windows(W).enumerate() {
        // rightmost minimum, as in the paper
        let (off, &min) = win
            .iter()
            .enumerate()
            .rev()
            .min_by_key(|(_, v)| **v)
            .expect("window is never empty");
        let pos = start + off;
        if pos != last_pos {
            picked.push(min);
            last_pos = pos;
        }
    }
    picked.sort_unstable();
    picked.dedup();
    picked
}

/// Shared fingerprints divided by the smaller function's fingerprints.
pub fn similarity(a: &[u64], b: &[u64]) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let (small, big) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    let big: HashSet<&u64> = big.iter().collect();
    let shared = small.iter().filter(|f| big.contains(f)).count();
    shared as f64 / small.len() as f64
}

/// Inverted index from fingerprint to the functions that contain it.
pub struct Index<'a> {
    prints: Vec<&'a [u64]>,
    by_print: HashMap<u64, Vec<usize>>,
}

impl<'a> Index<'a> {
    pub fn new(prints: Vec<&'a [u64]>) -> Self {
        let mut by_print: HashMap<u64, Vec<usize>> = HashMap::new();
        for (i, p) in prints.iter().enumerate() {
            for f in p.iter() {
                by_print.entry(*f).or_default().push(i);
            }
        }
        Index { prints, by_print }
    }

    /// Most similar other entry to `query` (excluding `exclude`), if any.
    pub fn best_match(&self, query: &[u64], exclude: usize) -> Option<(usize, f64)> {
        if query.is_empty() {
            return None;
        }
        let mut counts: HashMap<usize, usize> = HashMap::new();
        for f in query {
            if let Some(list) = self.by_print.get(f) {
                for &i in list {
                    if i != exclude {
                        *counts.entry(i).or_default() += 1;
                    }
                }
            }
        }
        counts
            .into_iter()
            .map(|(i, shared)| {
                let denom = query.len().min(self.prints[i].len()).max(1);
                (i, shared as f64 / denom as f64)
            })
            .max_by(|a, b| a.1.total_cmp(&b.1).then(b.0.cmp(&a.0)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn toks(n: usize, seed: u64) -> Vec<u64> {
        (0..n as u64).map(|i| (i * 31 + seed) % 17).collect()
    }

    #[test]
    fn identical_streams_are_fully_similar() {
        let a = fingerprints(&toks(80, 3));
        assert!(!a.is_empty());
        assert_eq!(similarity(&a, &a), 1.0);
    }

    #[test]
    fn short_functions_are_skipped() {
        assert!(fingerprints(&toks(MIN_TOKENS - 1, 1)).is_empty());
    }

    #[test]
    fn index_finds_best_other_match() {
        let a = fingerprints(&toks(80, 3));
        let mut b_t = toks(80, 3);
        b_t.extend(toks(10, 9));
        let b = fingerprints(&b_t);
        let c = fingerprints(&(0..80u64).map(|i| i * 7919 % 1000).collect::<Vec<_>>());
        let idx = Index::new(vec![&a, &b, &c]);
        let (best, sim) = idx.best_match(&a, 0).unwrap();
        assert_eq!(best, 1);
        assert!(sim > 0.9);
    }
}
