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
  /** Estimated seconds to read and understand the function. */
  readingSeconds?: number;
  /** How many people changed it in the last two years. Counts only. */
  knowledge?: Knowledge;
  /** The block worth moving into a function of its own, from the syntax tree. */
  split?: Split;
}

/** A block to move into its own function. Lines are 0-based and inclusive. */
export interface Split {
  startLine: number;
  endLine: number;
  /** What the block is: "for", "if", "catch" and so on. */
  label: string;
  /** Complexity points inside the block now. */
  moved: number;
  /** About what the new function would score. */
  extracted: number;
  /** About what would stay. */
  left: number;
}

/** How many people changed a function lately. Nobody is named. */
export interface Knowledge {
  authors: number;
  lastChangedDays: number;
}

/** Lines written in the window that were changed or deleted again soon after. */
export interface RewriteRate {
  lines: number;
  rewritten: number;
  /** 0 to 1. */
  rate: number;
  /** How soon counts as a rewrite. */
  days: number;
}

/** Median days a line lives before it is changed or deleted. */
export interface HalfLife {
  days: number;
  /** False when over half the lines are still alive, so `days` is a lower bound. */
  reached: boolean;
  lines: number;
}

export interface FileReport {
  path: string;
  lang: string;
  sloc: number;
  risk: number;
  band: Band;
  churn?: { commits: number; added: number; deleted: number; authors: number; rewrite?: RewriteRate; halfLife?: HalfLife };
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
  /** Lines added or changed in it since the base. */
  changedLines?: number;
  /** Estimated seconds to review the change. */
  reviewSeconds?: number;
}

export type Preset = "relaxed" | "balanced" | "strict";
export type IssueKind = "imports" | "security" | "untested" | "comments" | "dead-code" | "dependencies" | "errors" | "unfinished" | "design";

/** A finding from the checks beside maintainability. */
/** Two files that keep changing in the same commits. */
export interface Coupling {
  a: string;
  b: string;
  /** Commits in the history window that changed both. */
  shared: number;
  /** Share of the less-changed file's commits that also changed the other, 0 to 100. */
  degree: number;
  /** Neither file imports or names the other, so nothing in the code explains the link. */
  hidden?: boolean;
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

/** Numbers for one group of commits. */
export interface CommitGroup {
  commits: number;
  linesAdded: number;
  rewrite?: RewriteRate;
  /** Functions whose recent lines mostly came from this group. */
  functions: number;
  /** Of those, how many are over a refactor limit. */
  refactor: number;
  madeUpImports: number;
}

/** Commits that name an AI assistant next to all other commits. */
export interface Assisted {
  assistants: string[];
  ai: CommitGroup;
  /** Commits that name no assistant. Unknown, not "written by a person". */
  unmarked: CommitGroup;
}

/** A near-copy that changed while its twin did not. */
export interface DriftedCopy {
  id: string;
  path: string;
  name: string;
  twinId: string;
  twinPath: string;
  twinName: string;
  /** Similarity before the change and now, 0 to 1. */
  before: number;
  now: number;
}

export interface TestFollow {
  changed: number;
  testChanged: number;
  testUnchanged: number;
  noTest: number;
}

export interface CostItem {
  id: string;
  path: string;
  name: string;
  cognitive: number;
  commits: number;
  cost: number;
}

export interface ReviewItem {
  id: string;
  path: string;
  name: string;
  minutes: number;
}

/** Outcome measures: what happened to code after it was written. */
export interface Insights {
  rewrite?: RewriteRate;
  halfLife?: HalfLife;
  assisted?: Assisted;
  drifted?: DriftedCopy[];
  hiddenCoupling?: number;
  tests?: TestFollow;
  cost?: { total: number; top: CostItem[] };
  review?: { minutes: number; lines: number; top: ReviewItem[] };
  /** Counts only; nobody is named. */
  knowledge?: { risky: number; checked: number; oneAuthor: number; untouched: number; untouchedDays: number };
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
  /** Present from analyzer 1.1.0 on, when git history is available. */
  insights?: Insights;
}

export const SUPPORTED_SCHEMA = 1;
