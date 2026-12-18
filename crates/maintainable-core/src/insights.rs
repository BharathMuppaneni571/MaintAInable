//! Outcome measures: what happened to code after it was written, and what
//! the current changes will cost to read and review. Everything here reads
//! files and git history on this computer only.
//!
//! People are only ever counted, never named or ranked.

use std::collections::{HashMap, HashSet};

use rayon::prelude::*;

use crate::changes::Limits;
use crate::checks::{is_test_path, words_at};
use crate::churn::{self, GitHistory};
use crate::extract::{ExtractedFunction, TOP_LEVEL};
use crate::report::*;

/// Most functions listed for complexity cost and review time.
const TOP: usize = 10;
/// Knowledge spread looks back this far.
pub const KNOWLEDGE_DAYS: u32 = 730;
/// A risky function nobody has changed for this long counts as untouched.
pub const UNTOUCHED_DAYS: u32 = 180;
/// Knowledge spread reads blame for at most this many files, riskiest first.
const KNOWLEDGE_FILES: usize = 40;

/// Estimated seconds to read and understand a function: 4 per line of code,
/// 15 per point of cognitive complexity, 20 per level of nesting past two,
/// 15 per unclear short name, 10 per unexplained number, and 10 per
/// parameter past three. A rough guide for comparing functions, not a timer.
pub fn reading_seconds(f: &ExtractedFunction) -> u32 {
    let m = &f.metrics;
    m.sloc * 4 + m.cognitive * 15 + m.nesting.saturating_sub(2) * 20 + f.short_names * 15 + f.magic_numbers * 10 + m.params.saturating_sub(3) * 10
}

/// Estimated seconds to review one changed function: 20 to find the place,
/// 6 per changed line, and 20 per point of cognitive complexity added.
pub fn review_seconds(changed_lines: u32, now: &Metrics, before: Option<&Metrics>) -> u32 {
    let added = now.cognitive.saturating_sub(before.map_or(0, |b| b.cognitive));
    20 + changed_lines * 6 + added * 20
}

fn minutes(seconds: u32) -> u32 {
    seconds.div_ceil(60)
}

/// Review time for the changes, and the functions that take most of it.
pub fn review(changes: &Changes) -> Option<ReviewTime> {
    let counted: Vec<&ChangedFunction> = changes.functions.iter().filter(|f| f.ignored.is_none()).collect();
    if counted.is_empty() {
        return None;
    }
    let total: u32 = counted.iter().map(|f| f.review_seconds).sum();
    let mut top: Vec<&ChangedFunction> = counted.iter().copied().filter(|f| f.qualified_name != TOP_LEVEL).collect();
    top.sort_by(|a, b| b.review_seconds.cmp(&a.review_seconds).then(a.id.cmp(&b.id)));
    Some(ReviewTime {
        minutes: minutes(total),
        lines: counted.iter().map(|f| f.changed_lines).sum(),
        top: top
            .into_iter()
            .take(TOP)
            .map(|f| ReviewItem { id: f.id.clone(), path: f.path.clone(), name: f.qualified_name.clone(), minutes: minutes(f.review_seconds) })
            .collect(),
    })
}

/// Cognitive complexity times commits, from blame only (an estimate from the
/// file's commits would charge every function for its neighbours' changes).
pub fn cost(files: &[FileReport]) -> Option<ComplexityCost> {
    let mut items: Vec<CostItem> = files
        .iter()
        .flat_map(|file| file.functions.iter().map(move |f| (file, f)))
        .filter(|(_, f)| f.qualified_name != TOP_LEVEL && f.metrics.cognitive > 0)
        .filter_map(|(file, f)| {
            let c = f.churn.as_ref().filter(|c| !c.estimated && c.commits > 0)?;
            Some(CostItem {
                id: f.id.clone(),
                path: file.path.clone(),
                name: f.qualified_name.clone(),
                cognitive: f.metrics.cognitive,
                commits: c.commits,
                cost: f.metrics.cognitive * c.commits,
            })
        })
        .collect();
    if items.is_empty() {
        return None;
    }
    let total = items.iter().map(|i| i.cost).sum();
    items.sort_by(|a, b| b.cost.cmp(&a.cost).then(a.id.cmp(&b.id)));
    items.truncate(TOP);
    Some(ComplexityCost { total, top: items })
}

/// The part of a file that is tests: all of a test file, or a Rust file's
/// code after `#[cfg(test)]`.
fn test_part<'a>(rel: &str, text: &'a str) -> Option<&'a str> {
    if is_test_path(rel) {
        return Some(text);
    }
    if rel.ends_with(".rs") {
        return text.find("#[cfg(test)]").map(|at| &text[at..]);
    }
    None
}

/// Changed functions, by whether a test that mentions them changed in the same range.
pub fn tests(changes: &Changes, texts: &[(&str, &str)], changed_files: &[String]) -> Option<TestFollow> {
    let changed: HashSet<&str> = changed_files.iter().map(String::as_str).collect();
    let mut all = HashSet::new();
    let mut fresh = HashSet::new();
    for (rel, text) in texts {
        let Some(part) = test_part(rel, text) else { continue };
        for (_, w) in words_at(part) {
            all.insert(w);
            if changed.contains(rel) {
                fresh.insert(w);
            }
        }
    }
    let mut out = TestFollow::default();
    for f in &changes.functions {
        if f.qualified_name == TOP_LEVEL || f.name.is_empty() || f.ignored.is_some() || is_test_path(&f.path) {
            continue;
        }
        out.changed += 1;
        if fresh.contains(f.name.as_str()) {
            out.test_changed += 1;
        } else if all.contains(f.name.as_str()) {
            out.test_unchanged += 1;
        } else {
            out.no_test += 1;
        }
    }
    (out.changed > 0).then_some(out)
}

/// The word a file is known by in other files: its name without the
/// extension, or its folder's name for `index.ts`, `mod.rs` and the like.
fn known_as(rel: &str) -> Option<&str> {
    let mut parts = rel.rsplit('/');
    let name = parts.next()?;
    let stem = name.split('.').next().unwrap_or(name);
    if matches!(stem, "index" | "mod" | "main" | "lib" | "__init__" | "init" | "") {
        return parts.next();
    }
    Some(stem)
}

fn mentions(text: &str, word: &str) -> bool {
    let ident = |c: char| c.is_alphanumeric() || c == '_';
    text.match_indices(word).any(|(at, _)| !text[..at].chars().next_back().is_some_and(ident) && !text[at + word.len()..].chars().next().is_some_and(ident))
}

fn folder(rel: &str) -> &str {
    rel.rsplit_once('/').map_or("", |p| p.0)
}

/// Mark coupled pairs where neither file's text names the other: they change
/// together for a reason the code doesn't show. Tests next to their code,
/// files with the same name (`a.h` and `a.c`) and Go files in one package
/// are left out, since the link there is expected.
pub fn mark_hidden(coupling: &mut [Coupling], texts: &HashMap<&str, &str>) -> u32 {
    let mut hidden = 0;
    for c in coupling.iter_mut() {
        let (Some(ta), Some(tb)) = (texts.get(c.a.as_str()), texts.get(c.b.as_str())) else { continue };
        let (Some(ka), Some(kb)) = (known_as(&c.a), known_as(&c.b)) else { continue };
        let go_package = c.a.ends_with(".go") && c.b.ends_with(".go") && folder(&c.a) == folder(&c.b);
        if is_test_path(&c.a) || is_test_path(&c.b) || ka == kb || go_package {
            continue;
        }
        c.hidden = !mentions(ta, kb) && !mentions(tb, ka);
        hidden += c.hidden as u32;
    }
    hidden
}

/// One file's blame, for telling which commits wrote which functions.
pub struct Blamed<'a> {
    pub rel: &'a str,
    /// Commit index per HEAD line (see `GitHistory::blame_lines`).
    pub blame: &'a [Option<u32>],
    /// Current line to HEAD line, when the file has edits since HEAD.
    pub map: Option<&'a [Option<usize>]>,
}

impl Blamed<'_> {
    fn commit_at(&self, line: u32) -> Option<u32> {
        let head = match self.map {
            Some(m) => m.get(line as usize).copied().flatten()?,
            None => line as usize,
        };
        self.blame.get(head).copied().flatten()
    }
}

fn over_refactor(m: &Metrics, l: &Limits) -> bool {
    m.cognitive > l.refactor_cognitive || m.nesting > l.refactor_nesting || m.sloc > l.refactor_sloc || m.params > l.refactor_params
}

/// Commits that name an AI assistant next to every other commit. A function
/// belongs to a group when most of its lines written in the window came
/// from it.
pub fn assisted(git: &GitHistory, files: &[FileReport], blamed: &[Blamed], issues: &[Issue], limits: impl Fn(&str) -> Limits) -> Assisted {
    let ai = |commit: u32| git.commit(commit).is_some_and(|c| c.assistant.is_some());
    let mut out = count_commits(git);
    for l in git.lives() {
        group(&mut out, ai(l.commit)).lines_added += 1;
    }
    out.ai.rewrite = git.rewrite_rate(|l| ai(l.commit));
    out.unmarked.rewrite = git.rewrite_rate(|l| !ai(l.commit));

    let by_path: HashMap<&str, &FileReport> = files.iter().map(|f| (f.path.as_str(), f)).collect();
    for b in blamed {
        let Some(file) = by_path.get(b.rel) else { continue };
        let lim = limits(b.rel);
        for f in file.functions.iter().filter(|f| f.qualified_name != TOP_LEVEL) {
            if let Some(from_ai) = mostly_ai(b, f.range, ai) {
                let g = group(&mut out, from_ai);
                g.functions += 1;
                g.refactor += over_refactor(&f.metrics, &lim) as u32;
            }
        }
    }
    let blame_of: HashMap<&str, &Blamed> = blamed.iter().map(|b| (b.rel, b)).collect();
    for i in issues.iter().filter(|i| i.kind == IssueKind::Imports) {
        if let Some(c) = blame_of.get(i.path.as_str()).and_then(|b| b.commit_at(i.line)) {
            group(&mut out, ai(c)).made_up_imports += 1;
        }
    }
    out
}

fn group(out: &mut Assisted, ai: bool) -> &mut CommitGroup {
    if ai {
        &mut out.ai
    } else {
        &mut out.unmarked
    }
}

/// Commits per group, and the assistants named, most common first.
fn count_commits(git: &GitHistory) -> Assisted {
    let mut out = Assisted::default();
    let mut names: HashMap<&str, u32> = HashMap::new();
    for c in git.commits() {
        group(&mut out, c.assistant.is_some()).commits += 1;
        if let Some(name) = c.assistant {
            *names.entry(name).or_default() += 1;
        }
    }
    let mut names: Vec<(&str, u32)> = names.into_iter().collect();
    names.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    out.assistants = names.into_iter().map(|(n, _)| n.to_string()).collect();
    out
}

/// Whether most of the lines in `range` written in the window came from
/// AI-assisted commits; `None` when fewer than three were written in it.
fn mostly_ai(b: &Blamed, range: Range, ai: impl Fn(u32) -> bool) -> Option<bool> {
    let (mut from_ai, mut other) = (0u32, 0u32);
    for c in (range.start_line..=range.end_line).filter_map(|line| b.commit_at(line)) {
        if ai(c) {
            from_ai += 1;
        } else {
            other += 1;
        }
    }
    (from_ai + other >= 3).then_some(from_ai > other)
}

fn is_risky(f: &FunctionReport) -> bool {
    f.qualified_name != TOP_LEVEL && matches!(f.band, Band::Hot | Band::Critical)
}

/// How many people changed each risky function in the last two years, and
/// when it last changed. Fills `knowledge` on those functions.
pub fn knowledge(git: &GitHistory, files: &mut [FileReport], contents: &HashMap<&str, &[u8]>) -> Option<KnowledgeSpread> {
    let mut out = KnowledgeSpread { untouched_days: UNTOUCHED_DAYS, ..Default::default() };
    out.risky = files.iter().flat_map(|f| &f.functions).filter(|f| is_risky(f)).count() as u32;
    if out.risky == 0 {
        return None;
    }
    let worst = |f: &FileReport| f.functions.iter().filter(|f| is_risky(f)).map(|f| f.risk).max();
    let mut order: Vec<usize> = (0..files.len()).filter(|&i| worst(&files[i]).is_some()).collect();
    order.sort_by(|&a, &b| worst(&files[b]).cmp(&worst(&files[a])).then(files[a].path.cmp(&files[b].path)));
    order.truncate(KNOWLEDGE_FILES);
    let shared: &[FileReport] = files;
    let found: Vec<(usize, Vec<(usize, Knowledge)>)> = order
        .par_iter()
        .filter_map(|&fi| Some((fi, file_knowledge(git, &shared[fi], contents.get(shared[fi].path.as_str())?)?)))
        .collect();
    for (fi, got) in found {
        for (k, kn) in got {
            out.checked += 1;
            out.one_author += (kn.authors == 1) as u32;
            out.untouched += (kn.last_changed_days >= UNTOUCHED_DAYS) as u32;
            files[fi].functions[k].knowledge = Some(kn);
        }
    }
    Some(out)
}

/// Knowledge of each risky function in one file, by its index there.
fn file_knowledge(git: &GitHistory, file: &FileReport, content: &[u8]) -> Option<Vec<(usize, Knowledge)>> {
    let (lines, _) = git.line_authors(&file.path, KNOWLEDGE_DAYS)?;
    let map = git
        .head_blob(&file.path)
        .filter(|h| h.as_slice() != content)
        .map(|h| churn::map_lines(&String::from_utf8_lossy(&h), &String::from_utf8_lossy(content)));
    let head = git.head_time();
    let since = head - KNOWLEDGE_DAYS as i64 * 86_400;
    let blamed = |line: u32| -> Option<(u32, i64)> {
        let head_line = match &map {
            Some(m) => m.get(line as usize).copied().flatten()?,
            None => line as usize,
        };
        lines.get(head_line).copied().flatten()
    };
    let mut got = Vec::new();
    for (k, f) in file.functions.iter().enumerate().filter(|(_, f)| is_risky(f)) {
        let seen: Vec<(u32, i64)> = (f.range.start_line..=f.range.end_line).filter_map(blamed).collect();
        let Some(last) = seen.iter().map(|s| s.1).max() else { continue };
        let authors: HashSet<u32> = seen.iter().filter(|s| s.1 >= since).map(|s| s.0).collect();
        got.push((k, Knowledge { authors: authors.len() as u32, last_changed_days: ((head - last).max(0) / 86_400) as u32 }));
    }
    Some(got)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn func(cognitive: u32, sloc: u32) -> ExtractedFunction {
        ExtractedFunction {
            name: "f".into(),
            qualified_name: "f".into(),
            range: Range::default(),
            metrics: Metrics { cyclomatic: 1, cognitive, nesting: 3, sloc, params: 5 },
            increments: vec![],
            fingerprints: vec![],
            short_names: 2,
            magic_numbers: 3,
            split: None,
            long_conditions: vec![],
            empty_catches: vec![],
        }
    }

    #[test]
    fn estimates_reading_and_review_time() {
        // 10*4 + 4*15 + 1*20 + 2*15 + 3*10 + 2*10
        assert_eq!(reading_seconds(&func(4, 10)), 200);
        let now = Metrics { cognitive: 9, ..Default::default() };
        let before = Metrics { cognitive: 4, ..Default::default() };
        assert_eq!(review_seconds(10, &now, Some(&before)), 20 + 60 + 100);
        assert_eq!(review_seconds(10, &before, Some(&now)), 80);
        assert_eq!(minutes(61), 2);
    }

    #[test]
    fn finds_hidden_coupling() {
        let pair = |a: &str, b: &str| Coupling { a: a.into(), b: b.into(), shared: 4, degree: 80, hidden: false };
        let mut pairs = vec![
            pair("src/a.ts", "src/b.ts"),
            pair("src/api.ts", "src/ui/form.ts"),
            pair("src/c.ts", "src/c.test.ts"),
            pair("pkg/x.go", "pkg/y.go"),
            pair("src/store/index.ts", "src/cart.ts"),
        ];
        let mut texts: HashMap<&str, &str> = [
            ("src/a.ts", "import { b } from './b';"),
            ("src/b.ts", "export const b = 1;"),
            ("src/api.ts", "export function save() {}"),
            ("src/ui/form.ts", "fetch('/api/save')"),
            ("src/c.ts", "x"),
            ("src/c.test.ts", "y"),
            ("pkg/x.go", "package pkg"),
            ("pkg/y.go", "package pkg"),
            ("src/store/index.ts", "export {}"),
            ("src/cart.ts", "import { s } from './store';"),
        ]
        .into_iter()
        .collect();
        // `fetch('/api/save')` names the api file, so nothing is hidden yet.
        assert_eq!(mark_hidden(&mut pairs, &texts), 0);
        texts.insert("src/ui/form.ts", "submit()");
        assert_eq!(mark_hidden(&mut pairs, &texts), 1);
        assert!(pairs[1].hidden);
        assert!(!pairs[0].hidden && !pairs[2].hidden && !pairs[3].hidden && !pairs[4].hidden);
    }

    fn changed(name: &str, path: &str, seconds: u32) -> ChangedFunction {
        ChangedFunction {
            id: format!("{path}#{name}#0"),
            path: path.into(),
            name: name.into(),
            qualified_name: name.into(),
            range: Range::default(),
            status: ChangeStatus::Changed,
            verdict: Verdict::Pass,
            reasons: vec![],
            metrics: Metrics::default(),
            before: None,
            similar_to: None,
            increments: vec![],
            ignored: None,
            changed_lines: 3,
            review_seconds: seconds,
        }
    }

    #[test]
    fn follows_tests_and_review() {
        let changes = Changes {
            base: "HEAD".into(),
            base_commit: None,
            summary: ChangeSummary::default(),
            functions: vec![changed("total", "src/cart.ts", 100), changed("tax", "src/cart.ts", 50), changed("ship", "src/cart.ts", 40), changed("total", "test/cart.test.ts", 30)],
        };
        let texts = [("src/cart.ts", "function total(){} function tax(){}"), ("test/cart.test.ts", "total()"), ("test/old.test.ts", "tax()")];
        let t = tests(&changes, &texts, &["src/cart.ts".into(), "test/cart.test.ts".into()]).unwrap();
        assert_eq!((t.changed, t.test_changed, t.test_unchanged, t.no_test), (3, 1, 1, 1));
        let r = review(&changes).unwrap();
        assert_eq!(r.minutes, 4);
        assert_eq!(r.lines, 12);
        assert_eq!(r.top[0].name, "total");
    }
}
