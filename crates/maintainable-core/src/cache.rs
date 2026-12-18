//! Per-file extraction cache, so re-analysis after a save only re-parses
//! what changed.
//!
//! One JSON file holds every entry. A file's entry is reused only when its
//! key matches: a hash of its content, the analyzer version, the grammar
//! versions and the per-file settings. Anything else is a miss, and a cache
//! that can't be read is treated as empty.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::extract::FileExtract;

const FILE_NAME: &str = "extract-cache-v1.json";
/// Changes whenever the extract gains fields, so old entries miss even
/// though the version number stays the same.
const FORMAT: &str = "extract-3";

#[derive(Debug, Default, Serialize, Deserialize)]
struct Stored {
    entries: HashMap<String, Entry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Entry {
    key: String,
    extract: FileExtract,
}

#[derive(Debug, Default)]
pub struct Cache {
    path: Option<PathBuf>,
    old: HashMap<String, Entry>,
    new: HashMap<String, Entry>,
    pub hits: usize,
}

/// Cache key for one file's content.
pub fn key(lang: &str, settings_hash: &str, content: &[u8]) -> String {
    let mut h = blake3::Hasher::new();
    for part in [crate::VERSION, FORMAT, crate::lang::GRAMMAR_SET, settings_hash, lang] {
        h.update(part.as_bytes());
        h.update(&[0]);
    }
    h.update(content);
    h.finalize().to_hex()[..32].to_string()
}

impl Cache {
    /// No cache at all: every lookup misses and nothing is written.
    pub fn disabled() -> Cache {
        Cache::default()
    }

    pub fn open(dir: &Path) -> Cache {
        let path = dir.join(FILE_NAME);
        let old = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Stored>(&b).ok())
            .map(|s| s.entries)
            .unwrap_or_default();
        Cache { path: Some(path), old, new: HashMap::new(), hits: 0 }
    }

    pub fn get(&self, rel: &str, key: &str) -> Option<&FileExtract> {
        self.old.get(rel).filter(|e| e.key == key).map(|e| &e.extract)
    }

    pub fn put(&mut self, rel: String, key: String, extract: FileExtract) {
        self.new.insert(rel, Entry { key, extract });
    }

    /// Write the entries from this run (files that are gone drop out).
    pub fn save(self) -> anyhow::Result<()> {
        let Some(path) = self.path else { return Ok(()) };
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension(format!("tmp{}", std::process::id()));
        std::fs::write(&tmp, serde_json::to_vec(&Stored { entries: self.new })?)?;
        std::fs::rename(&tmp, &path)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> FileExtract {
        crate::extract::extract(&crate::lang::PYTHON, b"def f(x):\n    return x\n").unwrap()
    }

    #[test]
    fn round_trip_and_invalidation() {
        let dir = tempfile::tempdir().unwrap();
        let k = key("python", "s", b"def f(x):\n    return x\n");
        let mut c = Cache::open(dir.path());
        assert!(c.get("a.py", &k).is_none());
        c.put("a.py".into(), k.clone(), sample());
        c.save().unwrap();

        let c = Cache::open(dir.path());
        assert_eq!(c.get("a.py", &k).unwrap().functions[0].name, "f");
        assert!(c.get("a.py", &key("python", "s", b"changed")).is_none());
        assert!(c.get("a.py", &key("python", "other-settings", b"def f(x):\n    return x\n")).is_none());
    }

    #[test]
    fn corrupt_cache_is_empty() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(FILE_NAME), b"{not json").unwrap();
        assert!(Cache::open(dir.path()).get("a.py", "k").is_none());
    }
}
