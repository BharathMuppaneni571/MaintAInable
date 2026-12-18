// The checks beside maintainability: names, what each finds, and which
// ones the user has switched on. Pure, so it runs in plain Node tests.

import type { ReportIndex } from "./model.ts";
import type { Issue, IssueKind, Report } from "./report.ts";

export interface CheckInfo {
  kind: IssueKind;
  /** Short name, as the Problems panel and sidebar show it. */
  label: string;
  /** Setting key under `maintainable.checks`. */
  setting: string;
  icon: string;
  about: string;
}

export const CHECKS: CheckInfo[] = [
  { kind: "security", label: "Security", setting: "security", icon: "shield", about: "Keys or passwords in the code, eval, turned-off certificate checks, SQL built from strings." },
  { kind: "imports", label: "Made-up import", setting: "imports", icon: "package", about: "Imports of packages that aren't declared or installed, and local files that don't exist." },
  { kind: "errors", label: "Swallowed error", setting: "errors", icon: "debug-disconnect", about: "Catch and except blocks, and promise catches, that drop the error, so a failure goes unnoticed." },
  { kind: "unfinished", label: "Unfinished code", setting: "unfinished", icon: "debug-pause", about: "Placeholder comments standing in for missing code, stubs that only say they aren't implemented, and TODOs left in new code." },
  { kind: "dead-code", label: "Dead code", setting: "deadCode", icon: "trash", about: "Private functions nothing calls, lines after a return, and leftover breakpoints or debug output." },
  { kind: "comments", label: "Comment drift", setting: "comments", icon: "comment-discussion", about: "Doc comments that list parameters the function doesn't have, or miss ones it does." },
  { kind: "untested", label: "Untested", setting: "untested", icon: "beaker", about: "New or changed functions that no test mentions, or that a coverage report shows never ran." },
  { kind: "dependencies", label: "New dependency", setting: "dependencies", icon: "library", about: "Packages added since the comparison point, with the licence and size of the installed copy." },
  { kind: "design", label: "Design", setting: "design", icon: "symbol-structure", about: "Conditions that join too many checks, classes and files that have grown too big, and files that import each other in a loop." },
];

export function checkInfo(kind: IssueKind): CheckInfo {
  return CHECKS.find((c) => c.kind === kind) ?? { kind, label: kind, setting: kind, icon: "info", about: "" };
}

/** Which checks are on: `get` reads `maintainable.checks.<setting>`. */
export function enabledChecks(get: (setting: string) => boolean | undefined): Set<IssueKind> {
  return new Set(CHECKS.filter((c) => get(c.setting) !== false).map((c) => c.kind));
}

/** Issues to show, by path, warnings first then by line. */
export function visibleIssues(index: ReportIndex, enabled: ReadonlySet<IssueKind>): Map<string, Issue[]> {
  const out = new Map<string, Issue[]>();
  for (const [path, list] of index.issuesByPath) {
    const shown = list.filter((i) => enabled.has(i.kind));
    if (shown.length) out.set(path, shown.sort((a, b) => a.line - b.line || (a.severity === b.severity ? 0 : a.severity === "warning" ? -1 : 1)));
  }
  return out;
}

/** Counts by kind, in CHECKS order, for the sidebar and dashboard. */
export function issueCounts(issues: Iterable<Issue>): { info: CheckInfo; warnings: number; notes: number }[] {
  const counts = new Map<IssueKind, { warnings: number; notes: number }>();
  for (const i of issues) {
    const c = counts.get(i.kind) ?? { warnings: 0, notes: 0 };
    if (i.severity === "warning") c.warnings++;
    else c.notes++;
    counts.set(i.kind, c);
  }
  return CHECKS.filter((c) => counts.has(c.kind)).map((info) => ({ info, ...counts.get(info.kind)! }));
}

/** The comment that switches checks off for the next line, in the file's language. */
export function ignoreComment(lang: string, indent: string, reason = "reason"): string {
  const text = `maintainable-ignore: ${reason}`;
  return lang === "python" || lang === "ruby" ? `${indent}# ${text}\n` : `${indent}// ${text}\n`;
}

/** The report with only the issues from checks that are switched on, for the dashboard. */
export function withEnabledIssues(report: Report, enabled: ReadonlySet<IssueKind>): Report {
  if (!report.issues) return report;
  return { ...report, issues: report.issues.filter((i) => enabled.has(i.kind)) };
}
