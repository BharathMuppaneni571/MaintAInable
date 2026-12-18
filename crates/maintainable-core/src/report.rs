//! The JSON report: the contract between the analyzer and the extension.
//!
//! Units are pinned down: paths are relative to `root` and always use `/`,
//! lines are 0-based, and columns are UTF-16 code units (what VS Code's
//! `Position` expects).

use serde::{Deserialize, Serialize};

pub const SCHEMA: u32 = 1;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Range {
    pub start_line: u32,
    pub start_char: u32,
    pub end_line: u32,
    pub end_char: u32,
}

impl Range {
    pub fn overlaps_lines(&self, start: u32, end: u32) -> bool {
        self.start_line <= end && start <= self.end_line
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub cyclomatic: u32,
    pub cognitive: u32,
    pub nesting: u32,
    pub sloc: u32,
    pub params: u32,
}

/// One cognitive-complexity point (or several, with nesting) and where it came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Increment {
    pub line: u32,
    pub points: u32,
    pub reason: String,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub nesting: u32,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Band {
    Cool,
    Warm,
    Hot,
    Critical,
}

impl Band {
    pub fn of(risk: u32) -> Band {
        match risk {
            0..=29 => Band::Cool,
            30..=59 => Band::Warm,
            60..=79 => Band::Hot,
            _ => Band::Critical,
        }
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            Band::Cool => "cool",
            Band::Warm => "warm",
            Band::Hot => "hot",
            Band::Critical => "critical",
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitInfo {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    pub window_days: u32,
    pub commits_scanned: u32,
    pub shallow: bool,
    /// "blame" when function churn came from blame, "none" without git.
    pub function_churn: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub health: u32,
    pub files: u32,
    pub functions: u32,
    pub sloc: u32,
    pub hot: u32,
    pub critical: u32,
    pub skipped: u32,
    pub bands: BandCounts,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BandCounts {
    pub cool: u32,
    pub warm: u32,
    pub hot: u32,
    pub critical: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderReport {
    pub path: String,
    pub risk: u32,
    pub sloc: u32,
    pub files: u32,
}

/// Two files that keep changing in the same commits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Coupling {
    pub a: String,
    pub b: String,
    /// Commits in the history window that changed both.
    pub shared: u32,
    /// Share of the less-changed file's commits that also changed the other, 0 to 100.
    pub degree: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChurn {
    pub commits: u32,
    pub added: u32,
    pub deleted: u32,
    pub authors: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FunctionChurn {
    pub commits: u32,
    pub estimated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FunctionReport {
    pub id: String,
    pub name: String,
    pub qualified_name: String,
    pub range: Range,
    pub metrics: Metrics,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub churn: Option<FunctionChurn>,
    pub risk: u32,
    pub band: Band,
    /// Complexity score C, 0..1 (section 6).
    pub complexity: f64,
    pub reasons: Vec<String>,
    pub increments: Vec<Increment>,
    /// The reason from a `maintainable-ignore` comment above the function.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ignored: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileReport {
    pub path: String,
    pub lang: String,
    pub sloc: u32,
    pub risk: u32,
    pub band: Band,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub churn: Option<FileChurn>,
    pub functions: Vec<FunctionReport>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Skipped {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileError {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Pass,
    Review,
    Refactor,
}

impl Verdict {
    pub fn as_str(&self) -> &'static str {
        match self {
            Verdict::Pass => "pass",
            Verdict::Review => "review",
            Verdict::Refactor => "refactor",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeStatus {
    New,
    Changed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimilarTo {
    pub id: String,
    pub path: String,
    pub name: String,
    pub similarity: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFunction {
    pub id: String,
    pub path: String,
    pub name: String,
    pub qualified_name: String,
    pub range: Range,
    pub status: ChangeStatus,
    pub verdict: Verdict,
    pub reasons: Vec<String>,
    pub metrics: Metrics,
    /// Metrics before this change (changed functions only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<Metrics>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub similar_to: Option<SimilarTo>,
    pub increments: Vec<Increment>,
    /// The reason from a `maintainable-ignore` comment above the function.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ignored: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeSummary {
    pub refactor: u32,
    pub review: u32,
    pub pass: u32,
    pub files: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    /// What the code is compared with: "HEAD" for uncommitted work, or a branch.
    pub base: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_commit: Option<String>,
    pub summary: ChangeSummary,
    pub functions: Vec<ChangedFunction>,
}

/// What kind of problem an extra check found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum IssueKind {
    Imports,
    Security,
    Untested,
    Comments,
    DeadCode,
    Dependencies,
}

impl IssueKind {
    pub fn label(&self) -> &'static str {
        match self {
            IssueKind::Imports => "Made-up import",
            IssueKind::Security => "Security",
            IssueKind::Untested => "Untested",
            IssueKind::Comments => "Comment drift",
            IssueKind::DeadCode => "Dead code",
            IssueKind::Dependencies => "New dependency",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Warning,
    Info,
}

/// One finding from an extra check, on one line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub kind: IssueKind,
    pub severity: Severity,
    pub path: String,
    /// 0-based.
    pub line: u32,
    pub message: String,
    /// Id of the function it is about, when there is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub function: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub schema: u32,
    pub maintainable_version: String,
    pub root: String,
    pub generated_at: String,
    pub git: GitInfo,
    pub summary: Summary,
    pub folders: Vec<FolderReport>,
    pub files: Vec<FileReport>,
    pub skipped: Vec<Skipped>,
    pub errors: Vec<FileError>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changes: Option<Changes>,
    /// Findings from the extra checks: imports, security, tests, comments, dead code, dependencies.
    #[serde(default)]
    pub issues: Vec<Issue>,
    /// The project's preset: relaxed, balanced or strict.
    #[serde(default)]
    pub preset: crate::config::Preset,
    /// Files that usually change together, from git history.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub coupling: Vec<Coupling>,
}
