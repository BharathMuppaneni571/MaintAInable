// Pure helpers over a report: no vscode imports, so they run in plain Node tests.

import type { Band, ChangedFunction, FileReport, FunctionReport, Issue, Range, Report, Verdict } from "./report.ts";

export function bandOf(risk: number): Band {
  if (risk >= 80) return "critical";
  if (risk >= 60) return "hot";
  if (risk >= 30) return "warm";
  return "cool";
}

/** Quick lookups by file path and function id. */
export class ReportIndex {
  readonly files = new Map<string, FileReport>();
  readonly functions = new Map<string, { file: FileReport; fn: FunctionReport }>();
  readonly changesByPath = new Map<string, ChangedFunction[]>();
  readonly issuesByPath = new Map<string, Issue[]>();
  readonly report: Report;

  constructor(report: Report) {
    this.report = report;
    for (const file of report.files) {
      this.files.set(file.path, file);
      for (const fn of file.functions) this.functions.set(fn.id, { file, fn });
    }
    for (const c of report.changes?.functions ?? []) {
      const list = this.changesByPath.get(c.path) ?? [];
      list.push(c);
      this.changesByPath.set(c.path, list);
    }
    for (const i of report.issues ?? []) {
      const list = this.issuesByPath.get(i.path) ?? [];
      list.push(i);
      this.issuesByPath.set(i.path, list);
    }
  }

  /** Riskiest functions first. */
  hotspots(limit: number, minRisk = 60): { file: FileReport; fn: FunctionReport }[] {
    return [...this.functions.values()]
      .filter((e) => e.fn.risk >= minRisk)
      .sort((a, b) => b.fn.risk - a.fn.risk || a.fn.id.localeCompare(b.fn.id))
      .slice(0, limit);
  }

  /** The innermost function in `path` that contains `line`. */
  functionAt(path: string, line: number): FunctionReport | undefined {
    const file = this.files.get(path);
    if (!file) return undefined;
    let best: FunctionReport | undefined;
    for (const fn of file.functions) {
      if (fn.qualifiedName === "(top level)") continue;
      if (line < fn.range.startLine || line > fn.range.endLine) continue;
      if (!best || fn.range.endLine - fn.range.startLine < best.range.endLine - best.range.startLine) best = fn;
    }
    return best;
  }

  changeFor(path: string, id: string): ChangedFunction | undefined {
    return this.changesByPath.get(path)?.find((c) => c.id === id);
  }
}

/** `/`-separated path of `abs` relative to `root`, or undefined when outside it. */
export function relativePath(root: string, abs: string): string | undefined {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const r = norm(root);
  const a = norm(abs);
  const caseless = /^[a-zA-Z]:\//.test(r); // Windows drive paths compare case-insensitively
  const prefix = r + "/";
  if (caseless ? a.toLowerCase().startsWith(prefix.toLowerCase()) : a.startsWith(prefix)) {
    return a.slice(prefix.length);
  }
  return undefined;
}

export function verdictLabel(v: Verdict): string {
  return v === "refactor" ? "Refactor" : v === "review" ? "Review" : "Pass";
}

/** `change` is how far health moved since the previous scan in this session. */
export function statusBarText(report: Report, change = 0): string {
  const parts = [`Health ${report.summary.health}${change ? ` (${change > 0 ? "+" : ""}${change})` : ""}`];
  const c = report.changes?.summary;
  if (c) {
    if (c.refactor > 0) parts.push(`${c.refactor} to refactor`);
    else if (c.review > 0) parts.push(`${c.review} to review`);
  }
  return parts.join(" · ");
}

export function plural(n: number, one: string, many = one + "s"): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** One-line metric summary, e.g. "cognitive 18 · nesting 4 · 42 lines". */
export function metricLine(m: { cognitive: number; nesting: number; sloc: number; cyclomatic: number }): string {
  return `cognitive ${m.cognitive} · branches ${m.cyclomatic} · nesting ${m.nesting} · ${plural(m.sloc, "line")}`;
}

/** Arguments for an analysis run. */
export function analyzeArgs(opts: { root: string; compareTo: string; historyDays: number; cacheDir: string; preset?: string }): string[] {
  const args = ["analyze", opts.root, "--json", "-", "--progress", "json", "--changes", "--window", String(opts.historyDays), "--cache-dir", opts.cacheDir];
  if (opts.compareTo.trim()) args.push("--base", opts.compareTo.trim());
  if (opts.preset === "relaxed" || opts.preset === "balanced" || opts.preset === "strict") args.push("--preset", opts.preset);
  return args;
}

/** Parse one progress line from the analyzer's stderr, or undefined if it isn't one. */
export function parseProgress(line: string): { message: string; increment?: number; done?: number; total?: number } | undefined {
  try {
    const p = JSON.parse(line) as { type: string; name?: string; done?: number; total?: number };
    if (p.type === "phase" && p.name) return { message: p.name[0].toUpperCase() + p.name.slice(1) };
    if (p.type === "files" && p.total) return { message: `Measuring ${p.done} of ${p.total} files`, done: p.done, total: p.total };
  } catch {
    // not a progress line
  }
  return undefined;
}

/** Platforms that get their own package, each with the analyzer inside. */
export const PLATFORMS = ["win32-x64", "win32-arm64", "darwin-x64", "darwin-arm64", "linux-x64", "linux-arm64"] as const;

/** What to tell the user when no analyzer came with this install. */
export function missingBinaryMessage(platform: string, arch: string): string {
  const target = `${platform}-${arch}`;
  return (PLATFORMS as readonly string[]).includes(target)
    ? `The MaintAInable analyzer for ${target} is missing from this install. Reinstall the extension, or set maintainable.binaryPath to a maintainable binary.`
    : `MaintAInable doesn't include an analyzer for ${target} yet. Build one with \`cargo build --release\` from the repository and set maintainable.binaryPath to it.`;
}

const SPARK = "▁▂▃▄▅▆▇█";

/** A text sparkline of the last `width` values, scaled between their own low and high. */
export function sparkline(values: readonly number[], width = 12): string {
  const recent = values.slice(-width);
  if (recent.length < 2) return "";
  const low = Math.min(...recent);
  const span = Math.max(...recent) - low;
  return recent.map((v) => SPARK[span === 0 ? 3 : Math.round(((v - low) / span) * (SPARK.length - 1))]).join("");
}

export interface NextUp {
  id: string;
  path: string;
  name: string;
  range: Range;
  /** Why it comes first, in a few words. */
  why: string;
  kind: "refactor" | "review" | "risk";
}

/**
 * The one function to fix next: new or changed code that needs a refactor,
 * then one that needs a review, then the riskiest critical code. Ignored
 * functions and top-level code never come up.
 */
export function nextUp(index: ReportIndex): NextUp | undefined {
  const changes = (index.report.changes?.functions ?? []).filter((c) => !c.ignored && c.qualifiedName !== "(top level)");
  for (const verdict of ["refactor", "review"] as const) {
    const c = changes.find((x) => x.verdict === verdict);
    if (c) return { id: c.id, path: c.path, name: c.qualifiedName, range: c.range, why: c.reasons[0] ?? verdictLabel(verdict), kind: verdict };
  }
  const hot = index.hotspots(50, 80).find((h) => !h.fn.ignored && h.fn.qualifiedName !== "(top level)");
  if (!hot) return undefined;
  return { id: hot.fn.id, path: hot.file.path, name: hot.fn.qualifiedName, range: hot.fn.range, why: hot.fn.reasons[0] ?? `risk ${hot.fn.risk}`, kind: "risk" };
}
