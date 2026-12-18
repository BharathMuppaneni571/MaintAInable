// A short note after a big edit lands at once, the way an AI agent writes
// code: how many functions it touched and how they fared. Pure, so it runs
// in plain Node tests.

import type { ReportIndex } from "./model.ts";
import type { ChangedFunction } from "./report.ts";

export interface EditSummary {
  functions: number;
  refactor: number;
  review: number;
  /** The worst function the edit touched, to open first. */
  worst?: ChangedFunction;
}

/** Fewer functions than this in one go reads as ordinary typing, not an agent's edit. */
export const MIN_FUNCTIONS = 3;

/**
 * The functions whose change grew or appeared between two reports. Returns
 * undefined when fewer than `min` were touched, or there is no earlier report.
 */
export function editSummary(prev: ReportIndex | undefined, next: ReportIndex, min = MIN_FUNCTIONS): EditSummary | undefined {
  if (!prev || !next.report.changes) return undefined;
  const touched = (next.report.changes.functions ?? []).filter((c) => {
    const before = prev.changeFor(c.path, c.id);
    return !before || (before.changedLines ?? 0) !== (c.changedLines ?? 0) || before.verdict !== c.verdict;
  });
  if (touched.length < min) return undefined;
  const rank = { refactor: 2, review: 1, pass: 0 } as const;
  const worst = touched.reduce<ChangedFunction | undefined>((w, c) => (!w || rank[c.verdict] > rank[w.verdict] ? c : w), undefined);
  return {
    functions: touched.length,
    refactor: touched.filter((c) => c.verdict === "refactor").length,
    review: touched.filter((c) => c.verdict === "review").length,
    worst: worst && worst.verdict !== "pass" ? worst : undefined,
  };
}

/** "That edit changed 6 functions: 1 Refactor, 2 Review." */
export function editSummaryText(s: EditSummary): string {
  const counts = [s.refactor && `${s.refactor} Refactor`, s.review && `${s.review} Review`].filter(Boolean);
  const verdict = counts.length ? counts.join(", ") : "all pass";
  return `That edit changed ${s.functions} functions: ${verdict}.`;
}
