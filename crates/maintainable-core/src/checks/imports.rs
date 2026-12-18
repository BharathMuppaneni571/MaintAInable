//! Made-up imports: packages that aren't in the project's manifest or
//! installed, and relative imports of files that don't exist. AI assistants
//! sometimes invent a plausible package name; this catches it before it runs.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;

use super::{File, Text, issue, owner};
use crate::report::{Issue, IssueKind, Severity};

pub(super) static JS_FROM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"^\s*(?:import|export)\b[^'"]*?\bfrom\s+['"]([^'"]+)['"]|^\s*\}?\s*from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]"#).unwrap());
pub(super) static JS_CALL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"\b(?:require|import)\(\s*['"]([^'"]+)['"]\s*\)"#).unwrap());
static PY_IMPORT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)|^\s*from\s+([\w.]+)\s+import\b").unwrap());
static TS_PATH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""([^"]+)"\s*:\s*\["#).unwrap());
static TS_BASE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""baseUrl"\s*:\s*"([^"]+)""#).unwrap());
static ALIAS_KEY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"['"`]([@\w./-]+)['"`]\s*:|(?:^|[{,\s])([A-Za-z_$][\w$]*)\s*:"#).unwrap());
static RS_USE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:use\s+(?:::)?([a-z_][a-z0-9_]*)::|extern\s+crate\s+([a-z_][a-z0-9_]*))").unwrap());
static RS_ITEM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b(?:mod|fn|struct|enum|trait|type|const|static|union|macro_rules!)\s+([A-Za-z_][A-Za-z0-9_]*)").unwrap());
static GO_IMPORT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"^\s*(?:import\s+)?(?:[\w.]+\s+)?"([^"]+)"\s*$"#).unwrap());
static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z0-9_.\-]+").unwrap());

const NODE_BUILTINS: &[&str] = &[
    "assert", "async_hooks", "buffer", "child_process", "cluster", "console", "constants", "crypto", "dgram", "diagnostics_channel", "dns", "domain",
    "events", "fs", "http", "http2", "https", "inspector", "module", "net", "os", "path", "perf_hooks", "process", "punycode", "querystring",
    "readline", "repl", "stream", "string_decoder", "sys", "timers", "tls", "trace_events", "tty", "url", "util", "v8", "vm", "wasi",
    "worker_threads", "zlib", "test", "sqlite",
];

const PY_STDLIB: &str = "__future__ _thread abc aifc argparse array ast asynchat asyncio asyncore atexit audioop base64 bdb binascii bisect builtins bz2 \
calendar cgi cgitb chunk cmath cmd code codecs codeop collections colorsys compileall concurrent configparser contextlib contextvars copy copyreg \
cProfile crypt csv ctypes curses dataclasses datetime dbm decimal difflib dis distutils doctest email encodings ensurepip enum errno faulthandler \
fcntl filecmp fileinput fnmatch fractions ftplib functools gc getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib \
imaplib imghdr imp importlib inspect io ipaddress itertools json keyword lib2to3 linecache locale logging lzma mailbox mailcap marshal math mimetypes \
mmap modulefinder msilib msvcrt multiprocessing netrc nis nntplib numbers operator optparse os ossaudiodev pathlib pdb pickle pickletools pipes \
pkgutil platform plistlib poplib posix posixpath pprint profile pstats pty pwd py_compile pyclbr pydoc queue quopri random re readline reprlib \
resource rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site smtpd smtplib sndhdr socket socketserver spwd sqlite3 \
ssl stat statistics string stringprep struct subprocess sunau symtable sys sysconfig syslog tabnanny tarfile telnetlib tempfile termios textwrap \
threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle turtledemo types typing typing_extensions unicodedata \
unittest urllib uu uuid venv warnings wave weakref webbrowser winreg winsound wsgiref xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo ntpath nt";

/// Import names that differ from the package name you install.
const PY_ALIASES: &[(&str, &str)] = &[
    ("yaml", "pyyaml"), ("pil", "pillow"), ("cv2", "opencv_python"), ("sklearn", "scikit_learn"), ("bs4", "beautifulsoup4"),
    ("dateutil", "python_dateutil"), ("jwt", "pyjwt"), ("dotenv", "python_dotenv"), ("attr", "attrs"), ("serial", "pyserial"),
    ("crypto", "pycryptodome"), ("openssl", "pyopenssl"), ("docx", "python_docx"), ("magic", "python_magic"), ("git", "gitpython"),
    ("jose", "python_jose"), ("multipart", "python_multipart"), ("google", "google"), ("skimage", "scikit_image"), ("fitz", "pymupdf"),
    ("mysqldb", "mysqlclient"), ("psycopg2", "psycopg2_binary"), ("telegram", "python_telegram_bot"), ("slugify", "python_slugify"),
];

const JS_EXTS: &[&str] = &["", ".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".json", ".vue", ".svelte", ".css", ".scss"];

fn norm_py(name: &str) -> String {
    name.to_ascii_lowercase().replace(['-', '.'], "_")
}

/// What one directory and its ancestors declare, worked out once per directory.
#[derive(Default, Clone)]
struct Declared {
    /// Package names from manifests between the file and the project root.
    names: HashSet<String>,
    /// Whether any manifest was found; with none, nothing can be called made up.
    any: bool,
    /// Directories with a node_modules folder, nearest first.
    node_modules: Vec<PathBuf>,
    /// tsconfig path aliases and baseUrl directories.
    aliases: Vec<String>,
    base_dirs: Vec<PathBuf>,
}

pub struct Context<'a> {
    root: &'a Path,
    cache: HashMap<(PathBuf, &'static str), Declared>,
    /// Python module names in the project: file stems and folder names.
    py_local: HashSet<String>,
    /// Rust names defined anywhere in the project, and crate names.
    rs_local: HashSet<String>,
    /// Workspace package names (npm workspaces, Cargo workspaces).
    workspace: HashSet<String>,
}

/// A path alias covers the name itself and paths under it; an alias that
/// ends in `/` (from `"@app/*"`) covers anything starting with it.
fn alias_matches(alias: &str, spec: &str) -> bool {
    if alias.is_empty() {
        return false;
    }
    if alias.ends_with('/') || alias == "#" {
        return spec.starts_with(alias);
    }
    spec == alias || spec.strip_prefix(alias).is_some_and(|rest| rest.starts_with('/'))
}

impl<'a> Context<'a> {
    pub fn new(root: &'a Path, files: &[File]) -> Self {
        let mut py_local = HashSet::new();
        let mut rs_local = HashSet::new();
        for f in files {
            let segs: Vec<&str> = f.rel.split('/').collect();
            for (i, seg) in segs.iter().enumerate() {
                let stem = if i + 1 == segs.len() { seg.rsplit_once('.').map_or(*seg, |p| p.0) } else { seg };
                match f.lang {
                    "python" => drop(py_local.insert(norm_py(stem))),
                    "rust" => drop(rs_local.insert(stem.replace('-', "_"))),
                    _ => {}
                }
            }
            if f.lang == "rust" {
                let text = String::from_utf8_lossy(f.content);
                for c in RS_ITEM.captures_iter(&text) {
                    rs_local.insert(c[1].to_string());
                }
            }
        }
        Context { root, cache: HashMap::new(), py_local, rs_local, workspace: HashSet::new() }
    }

    fn declared(&mut self, dir: &Path, lang: &'static str) -> Declared {
        let key = (dir.to_path_buf(), lang);
        if let Some(d) = self.cache.get(&key) {
            return d.clone();
        }
        let mut d = match dir.parent().filter(|_| dir != self.root && dir.starts_with(self.root)) {
            Some(parent) => self.declared(parent, lang),
            None => Declared::default(),
        };
        match lang {
            "js" => {
                if let Ok(text) = std::fs::read_to_string(dir.join("package.json")) {
                    d.any = true;
                    if let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) {
                        for field in ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] {
                            if let Some(obj) = json.get(field).and_then(|v| v.as_object()) {
                                d.names.extend(obj.keys().cloned());
                            }
                        }
                        if let Some(name) = json.get("name").and_then(|v| v.as_str()) {
                            self.workspace.insert(name.to_string());
                            d.names.insert(name.to_string());
                        }
                        // Subpath imports ("#internal") and self-references are resolved by Node.
                        if json.get("imports").is_some() {
                            d.aliases.push("#".into());
                        }
                    }
                }
                if dir.join("node_modules").is_dir() {
                    d.node_modules.insert(0, dir.join("node_modules"));
                }
                // Bundler aliases (vite, webpack, rollup, babel): any quoted
                // module name or key in an alias block counts as declared.
                if let Ok(entries) = std::fs::read_dir(dir) {
                    for e in entries.flatten() {
                        let n = e.file_name().to_string_lossy().to_string();
                        let bundler = ["vite.config", "webpack.config", "rollup.config", "babel.config", ".babelrc", "vitest.config", "jest.config", "esbuild"].iter().any(|b| n.starts_with(b));
                        if !bundler {
                            continue;
                        }
                        let Ok(text) = std::fs::read_to_string(e.path()) else { continue };
                        let mut at = 0;
                        while let Some(found) = text[at..].find("alias") {
                            let start = at + found;
                            let block = &text[start..text.len().min(start + 4000)];
                            let end = block.find("}").map_or(block.len(), |e| e + 1);
                            for c in ALIAS_KEY.captures_iter(&block[..end]) {
                                if let Some(m) = c.get(1).or_else(|| c.get(2)) {
                                    d.aliases.push(m.as_str().to_string());
                                }
                            }
                            at = start + 5;
                        }
                    }
                }
                for name in ["tsconfig.json", "jsconfig.json"] {
                    let Ok(text) = std::fs::read_to_string(dir.join(name)) else { continue };
                    d.any = true;
                    // tsconfig allows comments, so read the two keys loosely.
                    if let Some(at) = text.find("\"paths\"") {
                        let block = &text[at..];
                        let end = block.find('}').unwrap_or(block.len());
                        for cap in TS_PATH.captures_iter(&block[..end]) {
                            d.aliases.push(cap[1].trim_end_matches('*').to_string());
                        }
                    }
                    if let Some(c) = TS_BASE.captures(&text) {
                        d.base_dirs.push(dir.join(&c[1]));
                    }
                }
            }
            "python" => {
                for name in ["requirements.txt", "requirements-dev.txt", "dev-requirements.txt", "pyproject.toml", "setup.py", "setup.cfg", "Pipfile", "environment.yml"] {
                    if let Ok(text) = std::fs::read_to_string(dir.join(name)) {
                        d.any = true;
                        d.names.extend(WORD.find_iter(&text).map(|m| norm_py(m.as_str())));
                    }
                }
                if let Ok(entries) = std::fs::read_dir(dir) {
                    for e in entries.flatten() {
                        let n = e.file_name().to_string_lossy().to_string();
                        if n.starts_with("requirements") && n.ends_with(".txt") {
                            if let Ok(text) = std::fs::read_to_string(e.path()) {
                                d.any = true;
                                d.names.extend(WORD.find_iter(&text).map(|m| norm_py(m.as_str())));
                            }
                        }
                    }
                }
            }
            "rust" => {
                if let Ok(text) = std::fs::read_to_string(dir.join("Cargo.toml")) {
                    d.any = true;
                    d.names.extend(WORD.find_iter(&text).map(|m| m.as_str().replace('-', "_")));
                }
            }
            "go" => {
                if let Ok(text) = std::fs::read_to_string(dir.join("go.mod")) {
                    d.any = true;
                    for line in text.lines() {
                        let t = line.trim().trim_start_matches("module ").trim_start_matches("require ").trim_start_matches("replace ");
                        if let Some(path) = t.split_whitespace().next().filter(|p| p.contains('/') || p.contains('.')) {
                            d.names.insert(path.trim_matches('"').to_string());
                        }
                    }
                }
            }
            _ => {}
        }
        self.cache.insert(key, d.clone());
        d
    }

    pub fn check(&mut self, file: &File, text: &Text, out: &mut Vec<Issue>) {
        let dir = self.root.join(file.rel).parent().map(Path::to_path_buf).unwrap_or_else(|| self.root.to_path_buf());
        let mut in_go_block = false;
        for (i, line) in text.lines.iter().enumerate() {
            if text.is_comment(file.lang, i) {
                continue;
            }
            let problem = match file.lang {
                "javascript" | "typescript" | "tsx" => self.js_line(&dir, line),
                "python" => self.py_line(&dir, line, i, text),
                "rust" => self.rs_line(&dir, line),
                "go" => {
                    let t = line.trim();
                    if t.starts_with("import (") {
                        in_go_block = true;
                        None
                    } else if in_go_block && t == ")" {
                        in_go_block = false;
                        None
                    } else if in_go_block || t.starts_with("import \"") || (t.starts_with("import ") && t.contains('"')) {
                        self.go_line(&dir, line)
                    } else {
                        None
                    }
                }
                _ => None,
            };
            if let Some(message) = problem {
                let mut found = issue(IssueKind::Imports, Severity::Warning, file.rel, i, message);
                found.function = owner(file, i).map(str::to_string);
                out.push(found);
            }
        }
    }

    fn js_line(&mut self, dir: &Path, line: &str) -> Option<String> {
        let spec = JS_FROM
            .captures(line)
            .and_then(|c| c.get(1).or(c.get(2)).or(c.get(3)))
            .or_else(|| JS_CALL.captures(line).and_then(|c| c.get(1)))?
            .as_str();
        let spec = spec.split(['?', '!']).next().unwrap_or(spec);
        if spec.is_empty() || spec.contains(':') || spec.starts_with('/') || spec.starts_with('$') || spec.starts_with('~') {
            return None;
        }
        if spec.starts_with('.') {
            if resolve_relative(&dir.join(spec)) {
                return None;
            }
            return Some(format!("Imports `{spec}`, but there is no such file."));
        }
        let package = package_name(spec);
        if NODE_BUILTINS.contains(&package.as_str()) || NODE_BUILTINS.contains(&spec) {
            return None;
        }
        let d = self.declared(dir, "js");
        if !d.any || d.aliases.iter().any(|a| alias_matches(a, spec)) || spec.starts_with("@/") || spec.starts_with('#') {
            return None;
        }
        let types = format!("@types/{}", package.trim_start_matches('@').replace('/', "__"));
        if d.names.contains(&package) || d.names.contains(&types) || self.workspace.contains(&package) {
            return None;
        }
        if d.node_modules.iter().any(|nm| nm.join(&package).exists()) || d.base_dirs.iter().any(|b| resolve_relative(&b.join(spec))) {
            return None;
        }
        Some(format!("Imports `{package}`, which isn't in package.json or installed. It may be a made-up package name."))
    }

    fn py_line(&mut self, dir: &Path, line: &str, i: usize, text: &Text) -> Option<String> {
        let c = PY_IMPORT.captures(line)?;
        // Optional imports inside try: are allowed to fail.
        let prev = (0..i).rev().map(|j| text.lines[j].trim()).find(|l| !l.is_empty()).unwrap_or("");
        if prev == "try:" || line.starts_with(char::is_whitespace) && prev.starts_with("if ") {
            return None;
        }
        let modules: Vec<&str> = match (c.get(1), c.get(2)) {
            (Some(list), _) => list.as_str().split(',').map(|s| s.trim()).collect(),
            (_, Some(m)) => vec![m.as_str()],
            _ => return None,
        };
        let d = self.declared(dir, "python");
        for m in modules {
            if m.starts_with('.') {
                continue;
            }
            let top = m.split('.').next().unwrap_or(m);
            let n = norm_py(top);
            if PY_STDLIB.split_whitespace().any(|s| s == top) || self.py_local.contains(&n) || !d.any {
                continue;
            }
            let alias = PY_ALIASES.iter().find(|(a, _)| *a == n).map(|(_, p)| *p);
            if d.names.contains(&n) || alias.is_some_and(|a| d.names.contains(a)) || d.names.iter().any(|x| x.starts_with(&format!("{n}_"))) {
                continue;
            }
            return Some(format!("Imports `{top}`, which isn't in the project's requirements. It may be a made-up package name."));
        }
        None
    }

    fn rs_line(&mut self, dir: &Path, line: &str) -> Option<String> {
        let c = RS_USE.captures(line)?;
        let name = c.get(1).or(c.get(2))?.as_str();
        if matches!(name, "crate" | "self" | "super" | "std" | "core" | "alloc" | "proc_macro" | "test") || self.rs_local.contains(name) {
            return None;
        }
        let d = self.declared(dir, "rust");
        if !d.any || d.names.contains(name) {
            return None;
        }
        Some(format!("Uses the crate `{name}`, which isn't in Cargo.toml. It may be a made-up crate name."))
    }

    fn go_line(&mut self, dir: &Path, line: &str) -> Option<String> {
        let path = GO_IMPORT.captures(line)?.get(1)?.as_str();
        let first = path.split('/').next().unwrap_or(path);
        if !first.contains('.') {
            return None; // standard library
        }
        let d = self.declared(dir, "go");
        if !d.any || d.names.iter().any(|m| path == m || path.starts_with(&format!("{m}/"))) {
            return None;
        }
        Some(format!("Imports `{path}`, which isn't in go.mod. It may be a made-up module path."))
    }
}

/// `@scope/name/sub` → `@scope/name`, `name/sub` → `name`.
fn package_name(spec: &str) -> String {
    let mut parts = spec.split('/');
    let first = parts.next().unwrap_or("");
    if first.starts_with('@') {
        format!("{first}/{}", parts.next().unwrap_or(""))
    } else {
        first.to_string()
    }
}

fn resolve_relative(base: &Path) -> bool {
    let s = base.to_string_lossy().to_string();
    if JS_EXTS.iter().any(|e| Path::new(&format!("{s}{e}")).is_file()) {
        return true;
    }
    if JS_EXTS.iter().skip(1).any(|e| base.join(format!("index{e}")).is_file()) || base.join("package.json").is_file() {
        return true;
    }
    // TypeScript ESM: `./x.js` is written for `./x.ts`.
    for (from, tos) in [(".js", &[".ts", ".tsx"][..]), (".jsx", &[".tsx"]), (".mjs", &[".mts"]), (".cjs", &[".cts"])] {
        if let Some(stem) = s.strip_suffix(from) {
            if tos.iter().any(|t| Path::new(&format!("{stem}{t}")).is_file()) {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Checks, FileSettings, Preset};

    fn file<'a>(rel: &'a str, lang: &'static str, src: &'a str) -> File<'a> {
        File { rel, lang, content: src.as_bytes(), functions: &[], ids: &[], settings: FileSettings { preset: Preset::Balanced, checks: Checks::default() } }
    }

    #[test]
    fn js_packages_and_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("package.json"), r#"{"name":"app","dependencies":{"react":"18"},"devDependencies":{"@types/vscode":"1"}}"#).unwrap();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/util.ts"), "").unwrap();
        let src = "import React from 'react';\nimport { x } from './util.js';\nimport * as vscode from 'vscode';\nimport fs from 'node:fs';\nimport path from 'path';\nimport leftPadd from 'left-padd';\nimport y from './nope';\nconst z = require('lodash/fp');\n";
        let f = file("src/a.ts", "typescript", src);
        let mut ctx = Context::new(root, std::slice::from_ref(&f));
        let mut out = Vec::new();
        ctx.check(&f, &Text::new(src), &mut out);
        let got: Vec<(u32, &str)> = out.iter().map(|i| (i.line, i.message.as_str())).collect();
        assert_eq!(got.len(), 3, "{got:#?}");
        assert!(got[0].1.contains("`left-padd`"));
        assert!(got[1].1.contains("`./nope`"));
        assert!(got[2].1.contains("`lodash`"));
    }

    #[test]
    fn python_rust_go() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("requirements.txt"), "requests>=2\nPyYAML==6\n").unwrap();
        std::fs::write(root.join("Cargo.toml"), "[dependencies]\nserde-json = \"1\"\n").unwrap();
        std::fs::write(root.join("go.mod"), "module example.com/app\nrequire github.com/pkg/errors v0.9.1\n").unwrap();
        let py = "import os, json\nimport requests\nimport yaml\nfrom helpers import x\nimport fancyhttp\ntry:\n    import ujson\nexcept ImportError:\n    pass\n";
        let rs = "use std::io;\nuse serde_json::Value;\nuse crate::x;\nuse tokio_magic::run;\n";
        let go = "import (\n\t\"fmt\"\n\t\"github.com/pkg/errors\"\n\t\"example.com/app/internal\"\n\t\"github.com/made/up\"\n)\n";
        let files = [file("app.py", "python", py), file("helpers.py", "python", ""), file("src/main.rs", "rust", rs), file("main.go", "go", go)];
        let mut ctx = Context::new(root, &files);
        let mut out = Vec::new();
        for f in &files {
            ctx.check(f, &Text::new(std::str::from_utf8(f.content).unwrap()), &mut out);
        }
        let got: Vec<String> = out.iter().map(|i| format!("{}:{}", i.path, i.line)).collect();
        assert_eq!(got, vec!["app.py:4", "src/main.rs:3", "main.go:4"], "{out:#?}");
    }
}
