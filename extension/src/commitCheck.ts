// What the Source Control view shows: the verdicts for functions in the
// staged files, before a commit. Pure, so it runs in plain Node tests;
// scm.ts turns it into a tree view.

import type { ChangedFunction, Report } from "./report.ts";

export interface CommitCheck {
  staged: number;
  refactor: ChangedFunction[];
  review: ChangedFunction[];
  pass: number;
}

/** The changed functions in `staged` (paths relative to the project root). */
export function commitCheck(report: Report | undefined, staged: readonly string[]): CommitCheck | undefined {
  const changes = report?.changes;
  if (!changes) return undefined;
  const set = new Set(staged);
  const fns = changes.functions.filter((c) => set.has(c.path) && !c.ignored);
  return {
    staged: staged.length,
    refactor: fns.filter((c) => c.verdict === "refactor"),
    review: fns.filter((c) => c.verdict === "review"),
    pass: fns.filter((c) => c.verdict === "pass").length,
  };
}

/** The view's headline: "2 Refactor, 1 Review in staged files". */
export function commitCheckTitle(c: CommitCheck | undefined): string {
  if (!c) return "Analyze the project to check staged changes";
  if (c.staged === 0) return "Nothing staged";
  if (!c.refactor.length && !c.review.length) return c.pass ? `Staged changes pass (${c.pass} ${c.pass === 1 ? "function" : "functions"})` : "No functions changed in staged files";
  const parts = [c.refactor.length && `${c.refactor.length} Refactor`, c.review.length && `${c.review.length} Review`].filter(Boolean);
  return `${parts.join(", ")} in staged files`;
}

/** Paths from `git diff --cached --name-only -z`. */
export function parseStaged(out: string): string[] {
  return out.split("\0").filter(Boolean);
}
