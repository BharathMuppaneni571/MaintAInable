// The analyzer's JSON report (schema 1). Mirrors crates/maintainable-core/src/report.rs.
// Lines are 0-based and columns are UTF-16 code units, like vscode.Position.

export interface Range {
  startLine: number;
  startChar: number;
  endLine: number;
  endChar: number;
}

export interface Metrics {
  cyclomatic: number;
  cognitive: number;
  nesting: number;
  sloc: number;
  params: number;
}

export interface Increment {
  line: number;
  points: number;
  reason: string;
  nesting?: number;
}

export type Band = "cool" | "warm" | "hot" | "critical";
export type Verdict = "pass" | "review" | "refactor";

export interface FunctionReport {
  id: string;
  name: string;
  qualifiedName: string;
  range: Range;
  metrics: Metrics;
  churn?: { commits: number; estimated: boolean };
  risk: number;
  band: Band;
  complexity: number;
  reasons: string[];
  increments: Increment[];
  /** The reason from a `maintainable-ignore` comment above the function. */
  ignored?: string;
}

export interface FileReport {
  path: string;
  lang: string;
  sloc: number;
  risk: number;
  band: Band;
  churn?: { commits: number; added: number; deleted: number; authors: number };
  functions: FunctionReport[];
}

export interface ChangedFunction {
  id: string;
  path: string;
  name: string;
  qualifiedName: string;
  range: Range;
  status: "new" | "changed";
  verdict: Verdict;
  reasons: string[];
  metrics: Metrics;
  before?: Metrics;
  similarTo?: { id: string; path: string; name: string; similarity: number };
  increments: Increment[];
  ignored?: string;
}

export type Preset = "relaxed" | "balanced" | "strict";
export type IssueKind = "imports" | "security" | "untested" | "comments" | "dead-code" | "dependencies";

/** A finding from the checks beside maintainability. */
/** Two files that keep changing in the same commits. */
export interface Coupling {
  a: string;
  b: string;
  /** Commits in the history window that changed both. */
  shared: number;
  /** Share of the less-changed file's commits that also changed the other, 0 to 100. */
  degree: number;
}

export interface Issue {
  kind: IssueKind;
  severity: "warning" | "info";
  path: string;
  line: number;
  message: string;
  /** Id of the function it sits in, if any. */
  function?: string;
}

export interface Changes {
  base: string;
  baseCommit?: string;
  summary: { refactor: number; review: number; pass: number; files: number };
  functions: ChangedFunction[];
}

/** One function's measures at one commit, from `maintainable history`. */
export interface HistoryPoint {
  commit: string;
  at: string;
  subject: string;
  cognitive: number;
  nesting: number;
  sloc: number;
}

export interface Report {
  schema: number;
  maintainableVersion: string;
  root: string;
  generatedAt: string;
  git: {
    available: boolean;
    head?: string;
    windowDays: number;
    commitsScanned: number;
    shallow: boolean;
    functionChurn: string;
    note?: string;
  };
  summary: {
    health: number;
    files: number;
    functions: number;
    sloc: number;
    hot: number;
    critical: number;
    skipped: number;
    bands: Record<Band, number>;
  };
  folders: { path: string; risk: number; sloc: number; files: number }[];
  files: FileReport[];
  skipped: { path: string; reason: string }[];
  errors: { path: string; message: string }[];
  changes?: Changes;
  /** Present from analyzer 0.0.2 on. */
  issues?: Issue[];
  coupling?: Coupling[];
  preset?: Preset;
}

export const SUPPORTED_SCHEMA = 1;
