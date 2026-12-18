//! The extra checks, beside maintainability: made-up imports, security
//! slips, untested changes, comments that no longer match, dead code, new
//! dependencies, swallowed errors, unfinished code and design problems. Each can be turned off in `.maintainable.toml` or per
//! folder. Everything here reads files on this computer only.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use crate::churn::GitHistory;
use crate::config::FileSettings;
use crate::extract::{ExtractedFunction, TOP_LEVEL};
use crate::report::{ChangedFunction, Issue, IssueKind, Severity};

mod comments;
mod dead;
mod deps;
mod design;
mod errors;
mod imports;
mod security;
mod unfinished;
mod untested;

/// One analyzed file, as the checks see it.
pub struct File<'a> {
    pub rel: &'a str,
    pub lang: &'static str,
    pub content: &'a [u8],
    pub functions: &'a [ExtractedFunction],
    /// Report ids of `functions`, in the same order.
    pub ids: &'a [String],
    pub settings: FileSettings,
}

pub struct Input<'a> {
    pub root: &'a Path,
    pub files: &'a [File<'a>],
    /// New and changed functions, when changes were checked.
    pub changed: Option<&'a [ChangedFunction]>,
    /// History and base commit, for new dependencies.
    pub git: Option<(&'a GitHistory, Option<gix::ObjectId>)>,
}

/// A file's text split into lines, with comment lines marked.
pub(crate) struct Text<'a> {
    pub lines: Vec<&'a str>,
}

impl<'a> Text<'a> {
    pub fn new(content: &'a str) -> Self {
        Text { lines: content.lines().collect() }
    }

    pub fn is_comment(&self, lang: &str, i: usize) -> bool {
        is_comment_line(lang, self.lines.get(i).copied().unwrap_or(""))
    }
}

pub(crate) fn is_comment_line(lang: &str, line: &str) -> bool {
    let t = line.trim_start();
    if lang == "python" || lang == "ruby" {
        return t.starts_with('#');
    }
    if lang == "php" && t.starts_with('#') && !t.starts_with("#[") {
        return true;
    }
    t.starts_with("//") || t.starts_with("/*") || t.starts_with("* ") || t == "*" || t.starts_with("*/")
}

/// Test files, by the usual naming conventions.
pub(crate) fn is_test_path(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    lower.split('/').any(|seg| matches!(seg, "test" | "tests" | "__tests__" | "spec" | "specs" | "testing" | "e2e"))
        || name.contains(".test.")
        || name.contains(".spec.")
        || name.ends_with("_test.go")
        || name.ends_with("_test.py")
        || name.starts_with("test_")
        || name.ends_with("test.java")
        || name.ends_with("tests.cs")
        || name.ends_with("test.cs")
}

/// Lines (0-based) where a `maintainable-ignore` comment switches checks off,
/// and whether the whole file is ignored.
pub(crate) struct Ignores {
    lines: HashSet<usize>,
    file: bool,
}

pub const IGNORE: &str = "maintainable-ignore";

impl Ignores {
    pub fn new(text: &Text) -> Self {
        let mut lines = HashSet::new();
        let mut file = false;
        for (i, l) in text.lines.iter().enumerate() {
            if let Some(at) = l.find(IGNORE) {
                if l[at + IGNORE.len()..].starts_with("-file") {
                    file = true;
                }
                // The comment's own line and the line below it.
                lines.insert(i);
                lines.insert(i + 1);
            }
        }
        Ignores { lines, file }
    }

    pub fn covers(&self, line: usize) -> bool {
        self.file || self.lines.contains(&line)
    }
}

/// The reason given in a `maintainable-ignore: reason` comment on `line` or
/// the line above it, for a function's verdict.
pub fn ignore_reason(content: &[u8], line: u32) -> Option<String> {
    let text = String::from_utf8_lossy(content);
    let lines: Vec<&str> = text.lines().collect();
    let start = line as usize;
    let mut candidates = vec![start];
    // Skip decorators and attributes between the comment and the function.
    let mut i = start;
    while i > 0 {
        i -= 1;
        candidates.push(i);
        let t = lines.get(i).map(|l| l.trim_start()).unwrap_or("");
        if !(t.starts_with('@') || t.starts_with("#[")) {
            break;
        }
    }
    for c in candidates {
        let l = lines.get(c)?;
        if let Some(at) = l.find(IGNORE) {
            let rest = l[at + IGNORE.len()..].trim_start_matches("-file");
            let reason = rest.trim_start_matches(':').trim().trim_end_matches("*/").trim_end_matches("-->").trim();
            return Some(if reason.is_empty() { "no reason given".to_string() } else { reason.to_string() });
        }
    }
    None
}

pub(crate) fn is_function(f: &ExtractedFunction) -> bool {
    f.qualified_name != TOP_LEVEL
}

/// Every identifier in every file, with how often it appears. Used to tell
/// whether a function is called anywhere and whether a test mentions it.
pub(crate) struct Words<'a> {
    pub all: HashMap<&'a str, u32>,
    pub in_tests: HashSet<&'a str>,
}

/// Each identifier in `text` with its byte offset.
pub(crate) fn words_at(text: &str) -> impl Iterator<Item = (usize, &str)> {
    let mut start: Option<usize> = None;
    let mut out = Vec::new();
    for (i, c) in text.char_indices().chain(std::iter::once((text.len(), ' '))) {
        let word = c.is_alphanumeric() || c == '_' || c == '$';
        match (word, start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                if !text.as_bytes()[s].is_ascii_digit() {
                    out.push((s, &text[s..i]));
                }
                start = None;
            }
            _ => {}
        }
    }
    out.into_iter()
}

impl<'a> Words<'a> {
    pub fn new(texts: &[(&File<'a>, &'a str)]) -> Self {
        let mut all: HashMap<&str, u32> = HashMap::new();
        let mut in_tests = HashSet::new();
        for (f, text) in texts {
            let test_file = is_test_path(f.rel);
            // Rust keeps unit tests in the same file, after #[cfg(test)].
            let test_from = if f.lang == "rust" { text.find("#[cfg(test)]") } else { None };
            for (at, w) in words_at(text) {
                *all.entry(w).or_default() += 1;
                if test_file || test_from.is_some_and(|t| at > t) {
                    in_tests.insert(w);
                }
            }
        }
        Words { all, in_tests }
    }
}

/// Run every check that is switched on, and drop findings on ignored lines.
pub fn run(input: &Input) -> Vec<Issue> {
    let texts: Vec<String> = input.files.iter().map(|f| String::from_utf8_lossy(f.content).into_owned()).collect();
    let refs: Vec<(&File, &str)> = input.files.iter().zip(&texts).map(|(f, t)| (f, t.as_str())).collect();
    let words = Words::new(&refs);
    let changed_by_path: HashMap<&str, Vec<&ChangedFunction>> = input.changed.unwrap_or(&[]).iter().fold(HashMap::new(), |mut m, c| {
        m.entry(c.path.as_str()).or_default().push(c);
        m
    });
    let coverage = untested::Coverage::load(input.root);
    let mut imports_ctx = imports::Context::new(input.root, input.files);

    let mut out = Vec::new();
    for (file, text) in &refs {
        let lines = Text::new(text);
        let ignores = Ignores::new(&lines);
        let checks = file.settings.checks;
        let changed = changed_by_path.get(file.rel).map(Vec::as_slice).unwrap_or(&[]);
        let mut found = Vec::new();
        if checks.security {
            security::check(file, &lines, &mut found);
        }
        if checks.imports {
            imports_ctx.check(file, &lines, &mut found);
        }
        if checks.comments {
            comments::check(file, &lines, &mut found);
        }
        if checks.dead_code {
            dead::check(file, &lines, &words, changed, &mut found);
        }
        if checks.untested && input.changed.is_some() {
            untested::check(file, &words, changed, coverage.as_ref(), &mut found);
        }
        if checks.errors {
            errors::check(file, &lines, &mut found);
        }
        if checks.unfinished {
            unfinished::check(file, &lines, changed, &mut found);
        }
        if checks.design {
            design::check(file, &lines, &mut found);
        }
        out.extend(found.into_iter().filter(|i: &Issue| !ignores.covers(i.line as usize)));
    }
    if input.files.iter().any(|f| f.settings.checks.design) {
        let ignored: HashMap<&str, Ignores> = refs.iter().map(|(f, t)| (f.rel, Ignores::new(&Text::new(t)))).collect();
        let on = |rel: &str| input.files.iter().find(|f| f.rel == rel).is_some_and(|f| f.settings.checks.design);
        out.extend(design::import_loops(&refs).into_iter().filter(|i| on(&i.path) && !ignored.get(i.path.as_str()).is_some_and(|g| g.covers(i.line as usize))));
    }
    if let Some((git, base)) = input.git {
        let enabled = |rel: &str| input.files.iter().find(|f| f.rel.starts_with(rel.rsplit_once('/').map_or("", |p| p.0))).is_none_or(|f| f.settings.checks.dependencies);
        if input.files.iter().any(|f| f.settings.checks.dependencies) {
            out.extend(deps::check(input.root, git, base, input.files).into_iter().filter(|i| enabled(&i.path)));
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path).then(a.line.cmp(&b.line)).then(a.kind.cmp(&b.kind)));
    out.dedup();
    out
}

pub(crate) fn issue(kind: IssueKind, severity: Severity, path: &str, line: usize, message: String) -> Issue {
    Issue { kind, severity, path: path.to_string(), line: line as u32, message, function: None }
}

/// The innermost function holding `line`, for linking an issue to it.
pub(crate) fn owner<'a>(file: &'a File, line: usize) -> Option<&'a str> {
    let line = line as u32;
    file.functions
        .iter()
        .zip(file.ids)
        .filter(|(f, _)| is_function(f) && f.range.start_line <= line && line <= f.range.end_line)
        .min_by_key(|(f, _)| f.range.end_line - f.range.start_line)
        .map(|(_, id)| id.as_str())
}

