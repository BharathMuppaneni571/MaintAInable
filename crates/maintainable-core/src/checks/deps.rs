//! New dependencies: packages added to a manifest since the base commit,
//! with their licence and size read from what is already installed on this
//! computer. Nothing is looked up online.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use super::{File, issue};
use crate::churn::GitHistory;
use crate::report::{Issue, IssueKind, Severity};

const MANIFESTS: &[&str] = &["package.json", "Cargo.toml", "requirements.txt", "pyproject.toml", "go.mod"];

/// Above this, a new dependency is worth a second look for its size alone.
const LARGE: u64 = 5 * 1024 * 1024;

/// Dependency names declared in a manifest's text.
pub(crate) fn declared(kind: &str, text: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    match kind {
        "package.json" => {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(text) {
                for section in ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] {
                    if let Some(map) = v.get(section).and_then(|s| s.as_object()) {
                        out.extend(map.keys().cloned());
                    }
                }
            }
        }
        "Cargo.toml" => {
            if let Ok(v) = text.parse::<toml::Table>() {
                let mut tables: Vec<&toml::Table> = Vec::new();
                for section in ["dependencies", "dev-dependencies", "build-dependencies"] {
                    tables.extend(v.get(section).and_then(|t| t.as_table()));
                }
                tables.extend(v.get("workspace").and_then(|w| w.get("dependencies")).and_then(|t| t.as_table()));
                if let Some(targets) = v.get("target").and_then(|t| t.as_table()) {
                    for t in targets.values() {
                        for section in ["dependencies", "dev-dependencies", "build-dependencies"] {
                            tables.extend(t.get(section).and_then(|t| t.as_table()));
                        }
                    }
                }
                for t in tables {
                    for (name, spec) in t {
                        // Path and workspace dependencies are the project's own crates.
                        let local = spec.as_table().is_some_and(|s| s.contains_key("path") || s.get("workspace").and_then(|w| w.as_bool()) == Some(true));
                        if !local {
                            let real = spec.as_table().and_then(|s| s.get("package")).and_then(|p| p.as_str()).unwrap_or(name);
                            out.insert(real.to_string());
                        }
                    }
                }
            }
        }
        "requirements.txt" => {
            for line in text.lines() {
                let l = line.split('#').next().unwrap_or("").trim();
                if l.is_empty() || l.starts_with('-') || l.contains("://") {
                    continue;
                }
                if let Some(name) = python_name(l) {
                    out.insert(name);
                }
            }
        }
        "pyproject.toml" => {
            if let Ok(v) = text.parse::<toml::Table>() {
                let project = v.get("project");
                let mut lists: Vec<&toml::Value> = project.and_then(|p| p.get("dependencies")).into_iter().collect();
                if let Some(opt) = project.and_then(|p| p.get("optional-dependencies")).and_then(|o| o.as_table()) {
                    lists.extend(opt.values());
                }
                for list in lists {
                    for item in list.as_array().into_iter().flatten() {
                        out.extend(item.as_str().and_then(python_name));
                    }
                }
                if let Some(poetry) = v.get("tool").and_then(|t| t.get("poetry")).and_then(|p| p.get("dependencies")).and_then(|d| d.as_table()) {
                    out.extend(poetry.keys().filter(|k| *k != "python").map(|k| k.to_ascii_lowercase()));
                }
            }
        }
        "go.mod" => {
            let mut block = false;
            for line in text.lines() {
                let l = line.split("//").next().unwrap_or("").trim();
                if l.starts_with("require (") {
                    block = true;
                } else if block && l == ")" {
                    block = false;
                } else if block || l.starts_with("require ") {
                    let l = l.trim_start_matches("require ").trim();
                    if let Some(m) = l.split_whitespace().next().filter(|m| m.contains('.')) {
                        out.insert(m.to_string());
                    }
                }
            }
        }
        _ => {}
    }
    out
}

fn python_name(spec: &str) -> Option<String> {
    let end = spec.find(|c: char| !(c.is_alphanumeric() || c == '-' || c == '_' || c == '.')).unwrap_or(spec.len());
    let name = spec[..end].trim();
    (!name.is_empty()).then(|| name.to_ascii_lowercase().replace('_', "-"))
}

/// What we could learn about an installed package without going online.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Facts {
    pub license: Option<String>,
    pub bytes: Option<u64>,
}

fn dir_size(dir: &Path) -> u64 {
    let mut total = 0;
    let mut stack = vec![dir.to_path_buf()];
    let mut seen = 0;
    while let Some(d) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else { continue };
        for e in entries.flatten() {
            seen += 1;
            if seen > 50_000 {
                return total;
            }
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_dir() {
                stack.push(e.path());
            } else {
                total += meta.len();
            }
        }
    }
    total
}

/// A licence name from the text of a LICENSE file.
fn license_from_text(text: &str) -> Option<String> {
    let t = text.to_ascii_uppercase();
    let name = if t.contains("GNU AFFERO GENERAL PUBLIC") {
        "AGPL"
    } else if t.contains("GNU LESSER GENERAL PUBLIC") {
        "LGPL"
    } else if t.contains("GNU GENERAL PUBLIC") {
        "GPL"
    } else if t.contains("MOZILLA PUBLIC LICENSE") {
        "MPL-2.0"
    } else if t.contains("APACHE LICENSE") {
        "Apache-2.0"
    } else if t.contains("PERMISSION IS HEREBY GRANTED, FREE OF CHARGE") {
        "MIT"
    } else if t.contains("REDISTRIBUTION AND USE IN SOURCE AND BINARY FORMS") {
        "BSD"
    } else if t.contains("PERMISSION TO USE, COPY, MODIFY, AND/OR DISTRIBUTE") {
        "ISC"
    } else if t.contains("THIS IS FREE AND UNENCUMBERED SOFTWARE") {
        "Unlicense"
    } else {
        return None;
    };
    Some(name.to_string())
}

fn license_file(dir: &Path) -> Option<String> {
    let entries = std::fs::read_dir(dir).ok()?;
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_ascii_uppercase();
        if name.starts_with("LICENSE") || name.starts_with("LICENCE") || name.starts_with("COPYING") {
            if let Some(l) = std::fs::read_to_string(e.path()).ok().and_then(|t| license_from_text(&t)) {
                return Some(l);
            }
        }
    }
    None
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from)
}

/// The installed copy with the highest version, among `prefix`-named folders.
fn newest_dir(parent: &Path, prefix: &str) -> Option<PathBuf> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(parent)
        .ok()?
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().strip_prefix(prefix).is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit())))
        .map(|e| e.path())
        .collect();
    found.sort();
    found.pop()
}

fn facts(kind: &str, manifest_dir: &Path, root: &Path, name: &str) -> Facts {
    match kind {
        "package.json" => {
            // node_modules next to the manifest, or higher up in a workspace.
            let dir = manifest_dir.ancestors().take_while(|d| d.starts_with(root)).map(|d| d.join("node_modules").join(name)).find(|d| d.is_dir());
            let Some(dir) = dir else { return Facts::default() };
            let license = std::fs::read_to_string(dir.join("package.json")).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()).and_then(|v| {
                let l = v.get("license")?;
                l.as_str().map(str::to_string).or_else(|| l.get("type").and_then(|t| t.as_str()).map(str::to_string))
            });
            Facts { license: license.or_else(|| license_file(&dir)), bytes: Some(dir_size(&dir)) }
        }
        "Cargo.toml" => {
            let cargo = std::env::var_os("CARGO_HOME").map(PathBuf::from).or_else(|| home().map(|h| h.join(".cargo")));
            let src = cargo.map(|c| c.join("registry").join("src"));
            let dir = src.and_then(|s| std::fs::read_dir(s).ok()).into_iter().flatten().flatten().find_map(|reg| newest_dir(&reg.path(), &format!("{name}-")));
            let Some(dir) = dir else { return Facts::default() };
            let license = std::fs::read_to_string(dir.join("Cargo.toml"))
                .ok()
                .and_then(|t| t.parse::<toml::Table>().ok())
                .and_then(|t| t.get("package")?.get("license")?.as_str().map(str::to_string));
            Facts { license: license.or_else(|| license_file(&dir)), bytes: Some(dir_size(&dir)) }
        }
        "requirements.txt" | "pyproject.toml" => {
            let norm = name.replace('-', "_").to_ascii_lowercase();
            for venv in [".venv", "venv", "env"] {
                let lib = root.join(venv).join("lib");
                let Ok(pythons) = std::fs::read_dir(&lib) else { continue };
                for py in pythons.flatten() {
                    let site = py.path().join("site-packages");
                    let Ok(entries) = std::fs::read_dir(&site) else { continue };
                    for e in entries.flatten() {
                        let f = e.file_name().to_string_lossy().to_ascii_lowercase();
                        if f.ends_with(".dist-info") && f.starts_with(&format!("{norm}-")) {
                            let meta = std::fs::read_to_string(e.path().join("METADATA")).unwrap_or_default();
                            let license = meta
                                .lines()
                                .find_map(|l| l.strip_prefix("License-Expression: ").or_else(|| l.strip_prefix("License: ")))
                                .map(str::trim)
                                .filter(|l| !l.is_empty() && l.len() < 60 && *l != "UNKNOWN")
                                .map(str::to_string)
                                .or_else(|| meta.lines().find_map(|l| l.strip_prefix("Classifier: License :: OSI Approved :: ")).map(str::to_string));
                            let pkg = site.join(&norm);
                            return Facts { license, bytes: pkg.is_dir().then(|| dir_size(&pkg)) };
                        }
                    }
                }
            }
            Facts::default()
        }
        "go.mod" => {
            let gopath = std::env::var_os("GOPATH").map(PathBuf::from).or_else(|| home().map(|h| h.join("go")));
            let Some(parent) = gopath.map(|g| g.join("pkg").join("mod").join(name)) else { return Facts::default() };
            let (dir_parent, leaf) = (parent.parent().map(Path::to_path_buf), parent.file_name().map(|f| f.to_string_lossy().into_owned()));
            let dir = dir_parent.zip(leaf).and_then(|(p, l)| {
                let mut v: Vec<PathBuf> = std::fs::read_dir(&p).ok()?.flatten().filter(|e| e.file_name().to_string_lossy().starts_with(&format!("{l}@"))).map(|e| e.path()).collect();
                v.sort();
                v.pop()
            });
            let Some(dir) = dir else { return Facts::default() };
            Facts { license: license_file(&dir), bytes: Some(dir_size(&dir)) }
        }
        _ => Facts::default(),
    }
}

fn is_copyleft(license: &str) -> bool {
    let l = license.to_ascii_uppercase();
    ["GPL", "AGPL", "LGPL", "SSPL", "EUPL", "CC-BY-SA", "OSL", "CPAL"].iter().any(|c| l.contains(c)) && !l.contains(" OR MIT") && !l.contains("MIT OR") && !l.contains("APACHE-2.0 OR") && !l.contains("OR APACHE")
}

fn human(bytes: u64) -> String {
    if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{} KB", bytes.div_ceil(1024))
    }
}

/// The line (0-based) where `name` is declared in the manifest.
fn line_of(text: &str, name: &str) -> usize {
    let quoted = format!("\"{name}\"");
    text.lines()
        .position(|l| {
            let t = l.trim_start();
            t.contains(&quoted) || t.starts_with(&format!("{name} ")) || t.starts_with(&format!("{name}=")) || t.to_ascii_lowercase().starts_with(&name.to_ascii_lowercase()) || t.starts_with(&format!("require {name}"))
        })
        .unwrap_or(0)
}

/// Manifests in the folders of analyzed files and above, up to the root.
fn manifests(root: &Path, files: &[File]) -> BTreeMap<String, &'static str> {
    let mut dirs = BTreeSet::new();
    dirs.insert(String::new());
    for f in files {
        let mut d = f.rel;
        while let Some((parent, _)) = d.rsplit_once('/') {
            if !dirs.insert(parent.to_string()) {
                break;
            }
            d = parent;
        }
    }
    let mut out = BTreeMap::new();
    for d in dirs {
        for m in MANIFESTS {
            let rel = if d.is_empty() { m.to_string() } else { format!("{d}/{m}") };
            if root.join(&rel).is_file() {
                out.insert(rel, *m);
            }
        }
    }
    out
}

pub fn check(root: &Path, git: &GitHistory, base: Option<gix::ObjectId>, files: &[File]) -> Vec<Issue> {
    let Some(base) = base else { return Vec::new() };
    let mut out = Vec::new();
    for (rel, kind) in manifests(root, files) {
        let Ok(now) = std::fs::read_to_string(root.join(&rel)) else { continue };
        // A brand-new manifest is a new project, not a new dependency.
        let Some((_, before)) = git.blob_at(base, &rel) else { continue };
        let before = String::from_utf8_lossy(&before);
        let old = declared(kind, &before);
        let dir = root.join(&rel).parent().map(Path::to_path_buf).unwrap_or_else(|| root.to_path_buf());
        for name in declared(kind, &now).difference(&old) {
            let f = facts(kind, &dir, root, name);
            let size = f.bytes.map(human);
            let (severity, message) = match (&f.license, &size) {
                (Some(l), _) if is_copyleft(l) => (Severity::Warning, format!("New dependency `{name}` uses the {l} licence, which can require you to share your own code. Check it fits this project.")),
                (Some(l), Some(s)) if f.bytes.unwrap_or(0) > LARGE => (Severity::Warning, format!("New dependency `{name}` ({l}) takes {s} installed. Check a smaller one wouldn't do.")),
                (Some(l), Some(s)) => (Severity::Info, format!("New dependency `{name}`: {l} licence, {s} installed.")),
                (Some(l), None) => (Severity::Info, format!("New dependency `{name}`: {l} licence.")),
                (None, Some(s)) => (Severity::Info, format!("New dependency `{name}` ({s} installed). Its licence isn't stated, so check it before you ship.")),
                (None, None) => (Severity::Info, format!("New dependency `{name}`. It isn't installed yet, so its licence and size couldn't be checked offline.")),
            };
            out.push(issue(IssueKind::Dependencies, severity, &rel, line_of(&now, name), message));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_manifests() {
        let pkg = r#"{"name":"x","dependencies":{"react":"^18"},"devDependencies":{"vitest":"1"}}"#;
        assert_eq!(declared("package.json", pkg).into_iter().collect::<Vec<_>>(), ["react", "vitest"]);
        let cargo = "[package]\nname='x'\n[dependencies]\nserde = '1'\nme = { path = '../me' }\nrenamed = { package = 'real', version = '1' }\n[target.'cfg(unix)'.dependencies]\nlibc = '0.2'\n";
        assert_eq!(declared("Cargo.toml", cargo).into_iter().collect::<Vec<_>>(), ["libc", "real", "serde"]);
        let req = "# hi\nrequests>=2\nDjango_Rest==3 ; python_version>'3'\n-r other.txt\n";
        assert_eq!(declared("requirements.txt", req).into_iter().collect::<Vec<_>>(), ["django-rest", "requests"]);
        let py = "[project]\ndependencies = ['httpx>=0.27', 'rich']\n[project.optional-dependencies]\ndev = ['pytest']\n";
        assert_eq!(declared("pyproject.toml", py).into_iter().collect::<Vec<_>>(), ["httpx", "pytest", "rich"]);
        let gomod = "module a.b/c\n\nrequire (\n\tgithub.com/x/y v1.0.0\n\tgolang.org/x/text v0.3.0 // indirect\n)\nrequire example.com/z v2.0.0\n";
        assert_eq!(declared("go.mod", gomod).into_iter().collect::<Vec<_>>(), ["example.com/z", "github.com/x/y", "golang.org/x/text"]);
    }

    #[test]
    fn licences_and_sizes() {
        assert_eq!(license_from_text("Permission is hereby granted, free of charge, to any person").as_deref(), Some("MIT"));
        assert_eq!(license_from_text("GNU GENERAL PUBLIC LICENSE Version 3").as_deref(), Some("GPL"));
        assert!(is_copyleft("GPL-3.0-only"));
        assert!(!is_copyleft("MIT OR Apache-2.0"));
        assert!(!is_copyleft("LGPL-2.1 OR MIT"));
        assert_eq!(human(1500), "2 KB");
        assert_eq!(human(6 * 1024 * 1024), "6.0 MB");
        let dir = tempfile::tempdir().unwrap();
        let nm = dir.path().join("node_modules/left-pad");
        std::fs::create_dir_all(&nm).unwrap();
        std::fs::write(nm.join("package.json"), r#"{"license":"WTFPL"}"#).unwrap();
        let f = facts("package.json", dir.path(), dir.path(), "left-pad");
        assert_eq!(f.license.as_deref(), Some("WTFPL"));
        assert!(f.bytes.unwrap() > 0);
    }
}
