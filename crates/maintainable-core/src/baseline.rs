//! Baselines and budgets, so a team can adopt the check on old code.
//!
//! A baseline records where every function and finding stands today. A check
//! against it fails only on problems that are new since then: a function that
//! got a worse verdict than it had, or a finding that wasn't there. Budgets cap
//! the new problems allowed under one folder, such as "no new Refactor in
//! src/payments".

use std::collections::{HashMap, HashSet};

use globset::{Glob, GlobMatcher};
use serde::{Deserialize, Serialize};

use crate::changes::Limits;
use crate::extract::TOP_LEVEL;
use crate::report::{ChangedFunction, Issue, Metrics, Report, Severity, Verdict};

/// Written into every baseline file, so a check can tell it from a report.
pub const KIND: &str = "maintainable-baseline";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Baseline {
    pub kind: String,
    pub version: u32,
    /// The commit the baseline was taken at, when there was one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    pub health: u32,
    /// Functions that were over a limit, by id, with the verdict their size earned.
    pub functions: HashMap<String, Verdict>,
    /// Findings from the extra checks, keyed without line numbers so moving code doesn't make them new.
    pub issues: HashSet<String>,
}

/// A cap on new problems under one folder, from `[[budget]]` in `.maintainable.toml`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct Budget {
    /// Folder or glob, relative to the project root.
    pub path: String,
    /// Most new Refactor verdicts allowed. Unset means no limit.
    #[serde(default)]
    pub refactor: Option<u32>,
    #[serde(default)]
    pub review: Option<u32>,
    /// Most new warnings from the extra checks.
    #[serde(default)]
    pub warnings: Option<u32>,
}

/// Where a function stands against fixed limits, without a base to compare to.
pub fn standing(m: &Metrics, l: &Limits) -> Verdict {
    if m.cognitive > l.refactor_cognitive || m.nesting > l.refactor_nesting || m.sloc > l.refactor_sloc || m.params > l.refactor_params {
        Verdict::Refactor
    } else if m.cognitive >= l.review_cognitive || m.nesting >= l.review_nesting || m.sloc >= l.review_sloc || m.params >= l.review_params {
        Verdict::Review
    } else {
        Verdict::Pass
    }
}

pub fn issue_key(i: &Issue) -> String {
    format!("{:?}|{}|{}", i.kind, i.path, i.message)
}

/// Takes a baseline from a report. `limits` gives the limits for a file's path.
pub fn take(report: &Report, limits: impl Fn(&str) -> Limits) -> Baseline {
    let mut functions = HashMap::new();
    for file in &report.files {
        let l = limits(&file.path);
        for f in file.functions.iter().filter(|f| f.qualified_name != TOP_LEVEL) {
            let v = standing(&f.metrics, &l);
            if v != Verdict::Pass {
                functions.insert(f.id.clone(), v);
            }
        }
    }
    Baseline {
        kind: KIND.to_string(),
        version: 1,
        commit: report.git.head.clone(),
        health: report.summary.health,
        functions,
        issues: report.issues.iter().map(issue_key).collect(),
    }
}

/// The problems in a report's changes that a baseline doesn't already have.
#[derive(Debug, Default)]
pub struct New<'a> {
    pub refactor: Vec<&'a ChangedFunction>,
    pub review: Vec<&'a ChangedFunction>,
    pub warnings: Vec<&'a Issue>,
    /// Problems left out because the baseline already had them.
    pub known: u32,
}

impl<'a> New<'a> {
    /// Splits the changes and findings into new ones and ones the baseline knew.
    pub fn find(report: &'a Report, issues: &[&'a Issue], baseline: Option<&Baseline>) -> New<'a> {
        let mut out = New::default();
        let Some(changes) = &report.changes else { return out };
        for c in &changes.functions {
            if c.verdict == Verdict::Pass {
                continue;
            }
            let had = baseline.and_then(|b| b.functions.get(&c.id)).copied().unwrap_or(Verdict::Pass);
            if baseline.is_some() && c.verdict <= had {
                out.known += 1;
            } else if c.verdict == Verdict::Refactor {
                out.refactor.push(c);
            } else {
                out.review.push(c);
            }
        }
        for i in issues.iter().copied().filter(|i| i.severity == Severity::Warning) {
            if baseline.is_some_and(|b| b.issues.contains(&issue_key(i))) {
                out.known += 1;
            } else {
                out.warnings.push(i);
            }
        }
        out
    }

    /// One line for each budget the new problems go over.
    pub fn over_budgets(&self, budgets: &[Budget]) -> anyhow::Result<Vec<String>> {
        let mut out = Vec::new();
        for b in budgets {
            let m = matcher(&b.path)?;
            let count = |paths: &mut dyn Iterator<Item = &str>| paths.filter(|p| m.is_match(p)).count() as u32;
            let checks = [
                ("Refactor", b.refactor, count(&mut self.refactor.iter().map(|c| c.path.as_str()))),
                ("Review", b.review, count(&mut self.review.iter().map(|c| c.path.as_str()))),
                ("warning", b.warnings, count(&mut self.warnings.iter().map(|i| i.path.as_str()))),
            ];
            for (what, limit, n) in checks {
                if let Some(limit) = limit.filter(|&l| n > l) {
                    out.push(format!("{n} new {what} in {} (budget {limit})", b.path));
                }
            }
        }
        Ok(out)
    }
}

fn matcher(path: &str) -> anyhow::Result<GlobMatcher> {
    // "src/payments" means the folder and everything in it, as folder rules do.
    let pattern = if path.contains('*') { path.to_string() } else { format!("{}/**", path.trim_end_matches('/')) };
    Ok(Glob::new(&pattern).map_err(|e| anyhow::anyhow!("bad budget path {path:?}: {e}"))?.compile_matcher())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::report::IssueKind;

    fn m(cognitive: u32, sloc: u32) -> Metrics {
        Metrics { cyclomatic: 1, cognitive, nesting: 1, sloc, params: 1 }
    }

    #[test]
    fn standing_follows_the_limits() {
        let l = Limits::BALANCED;
        assert_eq!(standing(&m(3, 10), &l), Verdict::Pass);
        assert_eq!(standing(&m(15, 10), &l), Verdict::Review);
        assert_eq!(standing(&m(26, 10), &l), Verdict::Refactor);
        assert_eq!(standing(&m(3, 81), &l), Verdict::Refactor);
    }

    #[test]
    fn budgets_count_only_their_folder() {
        let changed = |path: &str, verdict| ChangedFunction {
            id: format!("{path}#f#0"),
            path: path.into(),
            name: "f".into(),
            qualified_name: "f".into(),
            range: Default::default(),
            status: crate::report::ChangeStatus::Changed,
            verdict,
            reasons: vec![],
            metrics: m(30, 10),
            before: None,
            similar_to: None,
            increments: vec![],
            ignored: None,
            changed_lines: 0,
            review_seconds: 0,
        };
        let a = changed("src/payments/pay.ts", Verdict::Refactor);
        let b = changed("src/ui/view.ts", Verdict::Refactor);
        let warn = Issue { kind: IssueKind::Security, severity: Severity::Warning, path: "src/payments/key.ts".into(), line: 3, message: "Key in code".into(), function: None };
        let new = New { refactor: vec![&a, &b], review: vec![], warnings: vec![&warn], known: 0 };
        let budgets = [Budget { path: "src/payments".into(), refactor: Some(0), review: None, warnings: Some(1) }, Budget { path: "src/ui/*".into(), refactor: Some(1), ..Default::default() }];
        assert_eq!(new.over_budgets(&budgets).unwrap(), vec!["1 new Refactor in src/payments (budget 0)"]);
    }
}
