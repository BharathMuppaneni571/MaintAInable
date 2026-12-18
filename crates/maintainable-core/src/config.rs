//! `.maintainable.toml`: optional per-project settings.
//!
//! Every key is optional. Unknown keys are an error, so a typo does not
//! silently do nothing.

use std::path::Path;

use globset::{Glob, GlobMatcher};
use serde::{Deserialize, Serialize};

pub const FILE_NAME: &str = ".maintainable.toml";

/// How strict the verdict for new code is.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Preset {
    Relaxed,
    #[default]
    Balanced,
    Strict,
}

impl Preset {
    pub fn parse(s: &str) -> Option<Preset> {
        match s.to_ascii_lowercase().as_str() {
            "relaxed" => Some(Preset::Relaxed),
            "balanced" => Some(Preset::Balanced),
            "strict" => Some(Preset::Strict),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Preset::Relaxed => "relaxed",
            Preset::Balanced => "balanced",
            Preset::Strict => "strict",
        }
    }
}

/// The extra checks, each of which can be turned off.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "kebab-case")]
pub struct Checks {
    pub imports: bool,
    pub security: bool,
    pub untested: bool,
    pub comments: bool,
    pub dead_code: bool,
    pub dependencies: bool,
    pub errors: bool,
    pub unfinished: bool,
    pub design: bool,
}

impl Default for Checks {
    fn default() -> Self {
        Checks { imports: true, security: true, untested: true, comments: true, dead_code: true, dependencies: true, errors: true, unfinished: true, design: true }
    }
}

/// Checks a folder rule turns on or off; unset ones keep the project setting.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "kebab-case")]
pub struct ChecksOverride {
    pub imports: Option<bool>,
    pub security: Option<bool>,
    pub untested: Option<bool>,
    pub comments: Option<bool>,
    pub dead_code: Option<bool>,
    pub dependencies: Option<bool>,
    pub errors: Option<bool>,
    pub unfinished: Option<bool>,
    pub design: Option<bool>,
}

impl ChecksOverride {
    fn apply(&self, c: &mut Checks) {
        let set = |dst: &mut bool, v: Option<bool>| {
            if let Some(v) = v {
                *dst = v;
            }
        };
        set(&mut c.imports, self.imports);
        set(&mut c.security, self.security);
        set(&mut c.untested, self.untested);
        set(&mut c.comments, self.comments);
        set(&mut c.dead_code, self.dead_code);
        set(&mut c.dependencies, self.dependencies);
        set(&mut c.errors, self.errors);
        set(&mut c.unfinished, self.unfinished);
        set(&mut c.design, self.design);
    }
}

/// Different settings for the files under one folder, like `legacy/**`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct FolderRule {
    /// Glob, relative to the project root.
    pub path: String,
    #[serde(default)]
    pub preset: Option<Preset>,
    #[serde(default)]
    pub checks: ChecksOverride,
}

/// The settings that apply to one file, after folder rules.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileSettings {
    pub preset: Preset,
    pub checks: Checks,
}

/// Folder rules compiled once; later rules win.
pub struct Rules {
    base: FileSettings,
    rules: Vec<(GlobMatcher, FolderRule)>,
}

impl Rules {
    pub fn new(config: &Config, preset: Option<Preset>) -> anyhow::Result<Rules> {
        let mut rules = Vec::new();
        for r in &config.folder {
            // "src/legacy" means the folder and everything in it.
            let pattern = if r.path.contains('*') { r.path.clone() } else { format!("{}/**", r.path.trim_end_matches('/')) };
            let glob = Glob::new(&pattern).map_err(|e| anyhow::anyhow!("bad folder path {:?}: {e}", r.path))?;
            rules.push((glob.compile_matcher(), r.clone()));
        }
        Ok(Rules { base: FileSettings { preset: preset.unwrap_or(config.preset), checks: config.checks }, rules })
    }

    pub fn for_file(&self, rel: &str) -> FileSettings {
        let mut s = self.base;
        for (m, r) in &self.rules {
            if m.is_match(rel) {
                if let Some(p) = r.preset {
                    s.preset = p;
                }
                r.checks.apply(&mut s.checks);
            }
        }
        s
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "kebab-case")]
pub struct Config {
    /// Extra glob patterns to leave out, on top of .gitignore and the defaults.
    pub exclude: Vec<String>,
    /// When set, only files matching one of these globs are analyzed.
    pub include: Vec<String>,
    /// Days of git history that count as churn.
    pub window_days: u32,
    /// Files larger than this are skipped.
    pub max_file_kb: u64,
    /// Most files that get per-function blame; the rest use file churn.
    pub blame_limit: usize,
    /// How strict the verdict for new code is.
    pub preset: Preset,
    /// The extra checks to run.
    pub checks: Checks,
    /// Different settings for some folders.
    pub folder: Vec<FolderRule>,
    /// Caps on new problems per folder, for `maintainable check`.
    pub budget: Vec<crate::baseline::Budget>,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            exclude: Vec::new(),
            include: Vec::new(),
            window_days: 90,
            max_file_kb: 1024,
            blame_limit: 1000,
            preset: Preset::Balanced,
            checks: Checks::default(),
            folder: Vec::new(),
            budget: Vec::new(),
        }
    }
}

impl Config {
    /// Load `.maintainable.toml` from `root`, or the defaults when it is absent.
    pub fn load(root: &Path) -> anyhow::Result<Config> {
        let path = root.join(FILE_NAME);
        match std::fs::read_to_string(&path) {
            Ok(text) => Config::parse(&text).map_err(|e| anyhow::anyhow!("{}: {e}", path.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
            Err(e) => Err(anyhow::anyhow!("{}: {e}", path.display())),
        }
    }

    pub fn parse(text: &str) -> Result<Config, toml::de::Error> {
        toml::from_str(text)
    }

    /// Stable hash of the settings that change per-file results, for the cache key.
    pub fn file_hash(&self) -> String {
        // Only exclude/include change which files are read; none of the
        // settings change per-file metrics today, so the hash is constant.
        // Kept as a hook so a future per-file option invalidates the cache.
        blake3::hash(b"file-settings-v1").to_hex()[..16].to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_file_gives_defaults() {
        assert_eq!(Config::parse("").unwrap(), Config::default());
    }

    #[test]
    fn reads_keys() {
        let c = Config::parse("exclude = [\"gen/**\"]\nwindow-days = 30\n").unwrap();
        assert_eq!(c.exclude, vec!["gen/**"]);
        assert_eq!(c.window_days, 30);
        assert_eq!(c.max_file_kb, 1024);
    }

    #[test]
    fn folder_rules_override_the_project() {
        let c = Config::parse(
            "preset = \"strict\"\n[checks]\ndead-code = false\n\n[[folder]]\npath = \"legacy\"\npreset = \"relaxed\"\nchecks = { security = false }\n",
        )
        .unwrap();
        let rules = Rules::new(&c, None).unwrap();
        let top = rules.for_file("src/a.ts");
        assert_eq!(top.preset, Preset::Strict);
        assert!(!top.checks.dead_code && top.checks.security);
        let old = rules.for_file("legacy/x/b.ts");
        assert_eq!(old.preset, Preset::Relaxed);
        assert!(!old.checks.security && !old.checks.dead_code);
        // A command-line preset replaces the file's, but folder rules still win.
        let cli = Rules::new(&c, Some(Preset::Balanced)).unwrap();
        assert_eq!(cli.for_file("src/a.ts").preset, Preset::Balanced);
        assert_eq!(cli.for_file("legacy/b.ts").preset, Preset::Relaxed);
    }

    #[test]
    fn rejects_typos() {
        assert!(Config::parse("windowdays = 30").is_err());
    }
}
