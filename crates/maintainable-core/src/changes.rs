//! Changes mode: a verdict for every function that is new or edited since a
//! base commit. This is the "is this AI-written code fit to keep?" check.
//!
//! New code is judged on fixed limits, since it has no history yet, plus two
//! signals from the rest of the project: near-copies of existing functions,
//! and complexity that ranks among the project's worst.

use std::collections::HashMap;

use crate::churn::GitHistory;
use crate::config::Preset;
use crate::dup;
use crate::extract::{self, ExtractedFunction, FileExtract};
use crate::lang::LangSpec;
use crate::report::{ChangeStatus, ChangeSummary, ChangedFunction, Changes, DriftedCopy, Metrics, SimilarTo, Verdict};

/// The limits new code is judged on. Refactor when a `refactor_*` limit is
/// exceeded; review when a `review_*` value is reached.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Limits {
    pub refactor_cognitive: u32,
    pub refactor_nesting: u32,
    pub refactor_sloc: u32,
    pub refactor_params: u32,
    pub refactor_similarity: f64,
    pub review_cognitive: u32,
    pub review_nesting: u32,
    pub review_sloc: u32,
    pub review_params: u32,
    pub review_similarity: f64,
}

impl Limits {
    pub const BALANCED: Limits = Limits {
        refactor_cognitive: 25,
        refactor_nesting: 4,
        refactor_sloc: 80,
        refactor_params: 6,
        refactor_similarity: 0.85,
        review_cognitive: 15,
        review_nesting: 4,
        review_sloc: 50,
        review_params: 5,
        review_similarity: 0.70,
    };
    pub const RELAXED: Limits = Limits {
        refactor_cognitive: 35,
        refactor_nesting: 5,
        refactor_sloc: 120,
        refactor_params: 8,
        refactor_similarity: 0.92,
        review_cognitive: 20,
        review_nesting: 5,
        review_sloc: 80,
        review_params: 7,
        review_similarity: 0.80,
    };
    pub const STRICT: Limits = Limits {
        refactor_cognitive: 15,
        refactor_nesting: 3,
        refactor_sloc: 50,
        refactor_params: 5,
        refactor_similarity: 0.75,
        review_cognitive: 10,
        review_nesting: 3,
        review_sloc: 30,
        review_params: 4,
        review_similarity: 0.60,
    };

    pub fn of(preset: Preset) -> Limits {
        match preset {
            Preset::Relaxed => Limits::RELAXED,
            Preset::Balanced => Limits::BALANCED,
            Preset::Strict => Limits::STRICT,
        }
    }
}

impl Default for Limits {
    fn default() -> Self {
        Limits::BALANCED
    }
}

// The balanced limits, kept for callers that print them.
pub const REFACTOR_COGNITIVE: u32 = Limits::BALANCED.refactor_cognitive;
pub const REVIEW_SIMILARITY: f64 = Limits::BALANCED.review_similarity;
/// Copies shorter than this are ignored, and a copy only asks for a refactor
/// from `SIMILAR_REFACTOR_SLOC` lines up.
pub const SIMILAR_MIN_SLOC: u32 = 6;
pub const SIMILAR_REFACTOR_SLOC: u32 = 10;
/// "Got much more complex": cognitive up by more than half, to at least this.
pub const REVIEW_GROWTH_MIN: u32 = 5;
/// Project rank only counts once there is a project to rank against.
pub const RANK_MIN_FUNCTIONS: usize = 20;

/// Signals about one new or changed function.
#[derive(Debug, Clone, Default)]
pub struct Signals<'a> {
    pub metrics: Metrics,
    pub before: Option<Metrics>,
    /// Best near-copy elsewhere in the project: (similarity, where).
    pub similar: Option<(f64, &'a str)>,
    /// Percentile of this function's complexity score in the project, when
    /// the project is big enough to rank against.
    pub complexity_pct: Option<f64>,
    /// The file's own top-level code, which is mostly declarations: its
    /// length and parameter count say nothing about maintainability.
    pub top_level: bool,
    pub limits: Limits,
}

fn was(before: Option<&Metrics>, f: impl Fn(&Metrics) -> u32) -> String {
    match before {
        Some(b) => format!(" (was {})", f(b)),
        None => String::new(),
    }
}

/// Verdict and the reasons for it, most serious first.
///
/// A function that was already over a limit before this change, and got no
/// worse, is asked for a review rather than a refactor: the change didn't
/// cause the problem, and a small fix shouldn't have to pay for it.
pub fn verdict(s: &Signals) -> (Verdict, Vec<String>) {
    let m = &s.metrics;
    let b = s.before.as_ref();
    let l = &s.limits;
    let mut r = Reasons { before: b, limits: *l, ..Default::default() };
    r.limit(m.cognitive, l.review_cognitive, l.refactor_cognitive, |x| x.cognitive, |over| {
        let near = if over { "over" } else { "close to" };
        format!("Cognitive complexity {}{}, {near} the limit of {}", m.cognitive, was(b, |b| b.cognitive), l.refactor_cognitive)
    });
    r.limit(m.nesting, l.review_nesting, l.refactor_nesting, |x| x.nesting, |_| {
        format!("Nested {} levels deep{}", m.nesting, was(b, |b| b.nesting))
    });
    // Top-level code is mostly declarations: its length and parameter count
    // say nothing about maintainability.
    if !s.top_level {
        r.limit(m.sloc, l.review_sloc, l.refactor_sloc, |x| x.sloc, |_| format!("{} lines long{}", m.sloc, was(b, |b| b.sloc)));
        r.limit(m.params, l.review_params, l.refactor_params, |x| x.params, |_| format!("{} parameters", m.params));
    }
    r.copy(s.similar, m.sloc);
    r.growth(m);
    r.rank(s.complexity_pct);
    r.finish()
}

#[derive(Default)]
struct Reasons<'a> {
    before: Option<&'a Metrics>,
    limits: Limits,
    refactor: Vec<String>,
    review: Vec<String>,
    /// Refactor reasons this change caused, as opposed to inherited ones.
    caused: usize,
}

impl Reasons<'_> {
    /// Refactor above `refactor_over`, review from `review_from`.
    fn limit(&mut self, now: u32, review_from: u32, refactor_over: u32, get: fn(&Metrics) -> u32, text: impl Fn(bool) -> String) {
        if now > refactor_over {
            // Over the limit before this change too, and not over by more now.
            let inherited = self.before.is_some_and(|b| get(b) > refactor_over && now <= get(b));
            self.caused += usize::from(!inherited);
            self.refactor.push(text(true));
        } else if now >= review_from {
            self.review.push(text(false));
        }
    }

    /// A few lines alike is a coincidence of shape, not a copy worth merging.
    fn copy(&mut self, similar: Option<(f64, &str)>, sloc: u32) {
        let Some((sim, place)) = similar.filter(|_| sloc >= SIMILAR_MIN_SLOC) else { return };
        let reason = format!("{}% the same as {place}", (sim * 100.0).round() as u32);
        if sim >= self.limits.refactor_similarity && sloc >= SIMILAR_REFACTOR_SLOC {
            self.caused += 1;
            self.refactor.push(reason);
        } else if sim >= self.limits.review_similarity {
            self.review.push(reason);
        }
    }

    fn growth(&mut self, m: &Metrics) {
        let Some(before) = self.before else { return };
        let grew = m.cognitive as f64 - before.cognitive as f64;
        if m.cognitive >= REVIEW_GROWTH_MIN && grew / (before.cognitive.max(1) as f64) > 0.5 {
            self.review.push(format!("Cognitive complexity rose from {} to {}", before.cognitive, m.cognitive));
        }
    }

    fn rank(&mut self, complexity_pct: Option<f64>) {
        match complexity_pct {
            Some(p) if p >= 0.9 && self.refactor.is_empty() => {
                let share = ((1.0 - p) * 100.0).ceil().max(1.0) as u32;
                self.review.push(format!("Among the most complex {share}% of functions in this project"));
            }
            _ => {}
        }
    }

    fn finish(self) -> (Verdict, Vec<String>) {
        let Reasons { mut refactor, review, caused, .. } = self;
        if refactor.is_empty() && review.is_empty() {
            return (Verdict::Pass, Vec::new());
        }
        if refactor.is_empty() {
            return (Verdict::Review, review);
        }
        let verdict = if caused == 0 {
            refactor.insert(0, "Already over the limit before this change, and no worse".to_string());
            Verdict::Review
        } else {
            Verdict::Refactor
        };
        refactor.extend(review);
        (verdict, refactor)
    }
}

/// One analyzed file as changes mode needs it.
pub struct CurrentFile<'a> {
    pub rel: &'a str,
    pub lang: &'static LangSpec,
    pub content: &'a [u8],
    pub extract: &'a FileExtract,
    /// Report ids of `extract.functions`, in the same order.
    pub ids: &'a [String],
    /// Complexity score percentile of each function, in the same order.
    pub complexity_pct: &'a [Option<f64>],
    /// The preset that applies to this file.
    pub preset: Preset,
}

/// Text of a function's lines, without carriage returns, for comparing
/// versions regardless of line-ending settings.
fn function_text(content: &[u8], f: &ExtractedFunction) -> Vec<u8> {
    let mut out = Vec::new();
    for (i, line) in content.split(|&b| b == b'\n').enumerate() {
        let i = i as u32;
        if i < f.range.start_line {
            continue;
        }
        if i > f.range.end_line {
            break;
        }
        out.extend(line.iter().filter(|&&b| b != b'\r'));
        out.push(b'\n');
    }
    out
}

/// `qualified_name` plus how many earlier functions in the file share it.
fn keyed(functions: &[ExtractedFunction]) -> Vec<(String, usize)> {
    let mut seen: HashMap<&str, usize> = HashMap::new();
    functions
        .iter()
        .map(|f| {
            let n = seen.entry(f.qualified_name.as_str()).or_default();
            let k = (f.qualified_name.clone(), *n);
            *n += 1;
            k
        })
        .collect()
}

fn is_top_level(f: &ExtractedFunction) -> bool {
    f.qualified_name == extract::TOP_LEVEL
}

/// What changes mode found, with what the outcome measures need from it.
#[derive(Debug)]
pub struct Computed {
    pub changes: Changes,
    /// Near-copies before the change whose twin stayed the same.
    pub drifted: Vec<DriftedCopy>,
    /// Paths that differ from the base, new files included.
    pub changed_files: Vec<String>,
}

/// A changed function that was a near-copy of `twin` before the change.
struct Drift {
    /// Index in the list of changed functions.
    at: usize,
    /// Its place, and its twin's, in the near-copy index.
    me: usize,
    twin: usize,
    before: f64,
}

/// The near-copy a changed function had before the change, if any.
fn twin_before(index: &dup::Index, now: &ExtractedFunction, prev: &ExtractedFunction, me: usize, limit: f64) -> Option<(usize, f64)> {
    if is_top_level(now) || now.metrics.sloc < SIMILAR_MIN_SLOC {
        return None;
    }
    index.best_match(&prev.fingerprints, me).filter(|m| m.1 >= limit)
}

/// Copies that drifted: the twin from before the change didn't change too.
fn drifted_copies(drift: &[Drift], owners: &[(usize, usize)], prints: &[&[u64]], files: &[CurrentFile], out: &[ChangedFunction]) -> Vec<DriftedCopy> {
    let changed: std::collections::HashSet<&str> = out.iter().map(|c| c.id.as_str()).collect();
    let mut found: Vec<DriftedCopy> = drift
        .iter()
        .filter_map(|d| {
            let (tfi, ti) = owners[d.twin];
            let other = &files[tfi];
            if changed.contains(other.ids[ti].as_str()) {
                return None;
            }
            let c = &out[d.at];
            Some(DriftedCopy {
                id: c.id.clone(),
                path: c.path.clone(),
                name: c.qualified_name.clone(),
                twin_id: other.ids[ti].clone(),
                twin_path: other.rel.to_string(),
                twin_name: other.extract.functions[ti].qualified_name.clone(),
                before: (d.before * 100.0).round() / 100.0,
                now: (dup::similarity(prints[d.me], prints[d.twin]) * 100.0).round() / 100.0,
            })
        })
        .collect();
    found.sort_by(|a, b| a.now.total_cmp(&b.now).then(a.path.cmp(&b.path)));
    found
}

/// Lines with something other than spaces on them.
fn lines_with_code(text: &[u8]) -> u32 {
    text.split(|&b| b == b'\n').filter(|l| l.iter().any(|b| !b.is_ascii_whitespace())).count() as u32
}

/// Lines added plus lines deleted between two texts.
fn lines_changed(old: &[u8], new: &[u8]) -> u32 {
    let (old, new) = (String::from_utf8_lossy(old), String::from_utf8_lossy(new));
    similar::TextDiff::from_lines(old.as_ref(), new.as_ref())
        .ops()
        .iter()
        .filter(|op| !matches!(op, similar::DiffOp::Equal { .. }))
        .map(|op| (op.old_range().len() + op.new_range().len()) as u32)
        .sum()
}

pub fn compute(git: &GitHistory, base_spec: Option<&str>, files: &[CurrentFile]) -> anyhow::Result<Computed> {
    let base = git.resolve_base(base_spec)?;
    let base_label = base_spec.unwrap_or("HEAD").to_string();

    // Index every function in the project for near-copy checks. Top-level
    // code is a file's glue (imports, test suites full of callbacks): it
    // takes part in no copy check, because it holds whole functions that
    // would match themselves and every file shaped like it.
    let mut owners: Vec<(usize, usize)> = Vec::new();
    let mut prints: Vec<&[u64]> = Vec::new();
    for (fi, file) in files.iter().enumerate() {
        for (i, f) in file.extract.functions.iter().enumerate() {
            owners.push((fi, i));
            prints.push(if is_top_level(f) { &[] } else { &f.fingerprints });
        }
    }
    let index = dup::Index::new(prints.clone());
    let position: HashMap<(usize, usize), usize> = owners.iter().enumerate().map(|(k, v)| (*v, k)).collect();

    let mut out = Vec::new();
    let mut files_touched = 0u32;
    let mut changed_files = Vec::new();
    let mut drift: Vec<Drift> = Vec::new();
    for (fi, file) in files.iter().enumerate() {
        let old = match base {
            Some(b) => git.blob_at(b, file.rel),
            None => None,
        };
        if let Some((old_id, _)) = &old {
            if git.blob_id(file.content).as_ref() == Some(old_id) {
                continue; // byte-for-byte unchanged
            }
        }
        changed_files.push(file.rel.to_string());
        let before: Option<(FileExtract, &[u8])> = match &old {
            Some((_, data)) => Some((extract::extract(file.lang, data)?, data.as_slice())),
            None => None,
        };
        let before_by_key: HashMap<(String, usize), &ExtractedFunction> = match &before {
            Some((ex, _)) => keyed(&ex.functions).into_iter().zip(ex.functions.iter()).collect(),
            None => HashMap::new(),
        };

        let mut any = false;
        for (i, (f, key)) in file.extract.functions.iter().zip(keyed(&file.extract.functions)).enumerate() {
            let now_text = function_text(file.content, f);
            let me = position[&(fi, i)];
            let (status, prev, changed_lines) = match (&before, before_by_key.get(&key)) {
                (Some((_, old_src)), Some(prev)) => {
                    let old_text = function_text(old_src, prev);
                    if now_text == old_text {
                        continue;
                    }
                    if let Some((twin, sim)) = twin_before(&index, f, prev, me, Limits::of(file.preset).review_similarity) {
                        drift.push(Drift { at: out.len(), me, twin, before: sim });
                    }
                    (ChangeStatus::Changed, Some(prev.metrics), lines_changed(&old_text, &now_text))
                }
                _ => (ChangeStatus::New, None, lines_with_code(&now_text)),
            };
            any = true;
            let similar = index.best_match(prints[me], me).map(|(j, sim)| {
                let (ofi, oi) = owners[j];
                let other = &files[ofi];
                let of = &other.extract.functions[oi];
                (sim, other.ids[oi].clone(), other.rel.to_string(), of.qualified_name.clone())
            });
            let place = similar.as_ref().map(|(_, _, path, name)| format!("{name} in {path}"));
            let signals = Signals {
                metrics: f.metrics,
                before: prev,
                similar: similar.as_ref().zip(place.as_deref()).map(|(s, p)| (s.0, p)),
                complexity_pct: file.complexity_pct.get(i).copied().flatten(),
                top_level: is_top_level(f),
                limits: Limits::of(file.preset),
            };
            let (v, reasons) = verdict(&signals);
            out.push(ChangedFunction {
                id: file.ids[i].clone(),
                path: file.rel.to_string(),
                name: f.name.clone(),
                qualified_name: f.qualified_name.clone(),
                range: f.range,
                status,
                verdict: v,
                reasons,
                metrics: f.metrics,
                before: prev,
                similar_to: similar
                    .filter(|s| s.0 >= Limits::of(file.preset).review_similarity)
                    .map(|(sim, id, path, name)| SimilarTo { id, path, name, similarity: (sim * 100.0).round() / 100.0 }),
                increments: f.increments.clone(),
                ignored: crate::checks::ignore_reason(file.content, f.range.start_line),
                changed_lines,
                review_seconds: crate::insights::review_seconds(changed_lines, &f.metrics, prev.as_ref()),
            });
        }
        if any {
            files_touched += 1;
        }
    }

    let drifted = drifted_copies(&drift, &owners, &prints, files, &out);

    // Worst first, then by place in the code.
    let rank = |v: Verdict| match v {
        Verdict::Refactor => 0,
        Verdict::Review => 1,
        Verdict::Pass => 2,
    };
    out.sort_by(|a, b| {
        rank(a.verdict)
            .cmp(&rank(b.verdict))
            .then(b.metrics.cognitive.cmp(&a.metrics.cognitive))
            .then(a.path.cmp(&b.path))
            .then(a.range.start_line.cmp(&b.range.start_line))
    });
    let mut summary = ChangeSummary { files: files_touched, ..Default::default() };
    // A function with a `maintainable-ignore` comment still shows, but doesn't count.
    for f in out.iter().filter(|f| f.ignored.is_none()) {
        match f.verdict {
            Verdict::Refactor => summary.refactor += 1,
            Verdict::Review => summary.review += 1,
            Verdict::Pass => summary.pass += 1,
        }
    }
    Ok(Computed {
        changes: Changes { base: base_label, base_commit: base.map(GitHistory::short_id), summary, functions: out },
        drifted,
        changed_files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(cog: u32, nest: u32, sloc: u32, params: u32) -> Metrics {
        Metrics { cognitive: cog, cyclomatic: 1, nesting: nest, sloc, params }
    }

    #[test]
    fn verdict_table() {
        let cases: Vec<(Signals, Verdict)> = vec![
            (Signals { metrics: m(3, 1, 10, 2), ..Default::default() }, Verdict::Pass),
            (Signals { metrics: m(26, 2, 10, 2), ..Default::default() }, Verdict::Refactor),
            (Signals { metrics: m(25, 2, 10, 2), ..Default::default() }, Verdict::Review),
            (Signals { metrics: m(14, 2, 10, 2), ..Default::default() }, Verdict::Pass),
            (Signals { metrics: m(3, 5, 10, 2), ..Default::default() }, Verdict::Refactor),
            (Signals { metrics: m(3, 4, 10, 2), ..Default::default() }, Verdict::Review),
            (Signals { metrics: m(3, 1, 81, 2), ..Default::default() }, Verdict::Refactor),
            (Signals { metrics: m(3, 1, 50, 2), ..Default::default() }, Verdict::Review),
            (Signals { metrics: m(3, 1, 10, 7), ..Default::default() }, Verdict::Refactor),
            (Signals { metrics: m(3, 1, 10, 5), ..Default::default() }, Verdict::Review),
            (Signals { metrics: m(3, 1, 10, 2), similar: Some((0.9, "f in a.ts")), ..Default::default() }, Verdict::Refactor),
            (Signals { metrics: m(3, 1, 10, 2), similar: Some((0.75, "f in a.ts")), ..Default::default() }, Verdict::Review),
            (Signals { metrics: m(3, 1, 10, 2), similar: Some((0.5, "f in a.ts")), ..Default::default() }, Verdict::Pass),
            (Signals { metrics: m(9, 1, 10, 2), before: Some(m(4, 1, 8, 2)), ..Default::default() }, Verdict::Review),
            (Signals { metrics: m(6, 1, 10, 2), before: Some(m(5, 1, 8, 2)), ..Default::default() }, Verdict::Pass),
            // growth from 0 to 4 is too small to matter
            (Signals { metrics: m(4, 1, 10, 2), before: Some(m(0, 1, 8, 2)), ..Default::default() }, Verdict::Pass),
            (Signals { metrics: m(8, 1, 10, 2), complexity_pct: Some(0.95), ..Default::default() }, Verdict::Review),
            (Signals { metrics: m(8, 1, 10, 2), complexity_pct: Some(0.5), ..Default::default() }, Verdict::Pass),
            (Signals { metrics: m(2, 1, 120, 0), top_level: true, ..Default::default() }, Verdict::Pass),
            (Signals { metrics: m(30, 1, 120, 0), top_level: true, ..Default::default() }, Verdict::Refactor),
            // tiny copies are a coincidence of shape
            (Signals { metrics: m(1, 0, 5, 1), similar: Some((1.0, "g in a.ts")), ..Default::default() }, Verdict::Pass),
            // short copies only ask for a look
            (Signals { metrics: m(1, 0, 8, 1), similar: Some((0.95, "g in a.ts")), ..Default::default() }, Verdict::Review),
            // already over the limit and no worse: a look, not a refactor
            (Signals { metrics: m(30, 1, 10, 2), before: Some(m(30, 1, 9, 2)), ..Default::default() }, Verdict::Review),
            (Signals { metrics: m(29, 6, 90, 2), before: Some(m(31, 6, 95, 2)), ..Default::default() }, Verdict::Review),
            // worse than before, or newly over
            (Signals { metrics: m(31, 1, 10, 2), before: Some(m(30, 1, 10, 2)), ..Default::default() }, Verdict::Refactor),
            (Signals { metrics: m(30, 1, 10, 2), before: Some(m(20, 1, 10, 2)), ..Default::default() }, Verdict::Refactor),
            (Signals { metrics: m(30, 1, 85, 2), before: Some(m(30, 1, 70, 2)), ..Default::default() }, Verdict::Refactor),
        ];
        for (i, (s, want)) in cases.iter().enumerate() {
            let (got, reasons) = verdict(s);
            assert_eq!(got, *want, "case {i}: {reasons:?}");
            assert_eq!(reasons.is_empty(), got == Verdict::Pass, "case {i}");
        }
    }

    #[test]
    fn reasons_mention_the_old_value() {
        let (_, r) = verdict(&Signals { metrics: m(30, 1, 10, 2), before: Some(m(12, 1, 10, 2)), ..Default::default() });
        assert_eq!(r[0], "Cognitive complexity 30 (was 12), over the limit of 25");
        assert_eq!(r[1], "Cognitive complexity rose from 12 to 30");
    }
}
