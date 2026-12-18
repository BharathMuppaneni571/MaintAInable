// Before and after: how a function's numbers moved between two reports.
// Pure, so it runs in plain Node tests.

import type { ReportIndex } from "./model.ts";
import type { Verdict } from "./report.ts";

export interface Delta {
  id: string;
  qualifiedName: string;
  path: string;
  riskBefore: number;
  riskAfter: number;
  cognitiveBefore: number;
  cognitiveAfter: number;
  verdictBefore?: Verdict;
  verdictAfter?: Verdict;
  /** Report time of the newer side, so callers can tell old moves from new ones. */
  at: string;
}

/**
 * Functions whose risk or cognitive complexity changed between `prev` and
 * `next`. Only files in both reports are compared, so a function that moved
 * file or was renamed simply has no delta.
 */
export function movement(prev: ReportIndex, next: ReportIndex): Delta[] {
  const out: Delta[] = [];
  for (const [id, { file, fn }] of next.functions) {
    const old = prev.functions.get(id)?.fn;
    if (!old || fn.qualifiedName === "(top level)") continue;
    const verdictBefore = prev.changeFor(file.path, id)?.verdict;
    const verdictAfter = next.changeFor(file.path, id)?.verdict;
    if (old.risk === fn.risk && old.metrics.cognitive === fn.metrics.cognitive && verdictBefore === verdictAfter) continue;
    out.push({
      id,
      qualifiedName: fn.qualifiedName,
      path: file.path,
      riskBefore: old.risk,
      riskAfter: fn.risk,
      cognitiveBefore: old.metrics.cognitive,
      cognitiveAfter: fn.metrics.cognitive,
      verdictBefore,
      verdictAfter,
      at: next.report.generatedAt,
    });
  }
  return out;
}

/** Keep the newest move per function, and drop functions that no longer exist. */
export function mergeDeltas(current: Map<string, Delta>, moves: Delta[], next: ReportIndex): Map<string, Delta> {
  const out = new Map<string, Delta>();
  for (const [id, d] of current) if (next.functions.has(id)) out.set(id, d);
  for (const d of moves) {
    // Chain moves so "before" is the number before the first edit this session.
    const earlier = out.get(d.id);
    out.set(d.id, earlier ? { ...d, riskBefore: earlier.riskBefore, cognitiveBefore: earlier.cognitiveBefore, verdictBefore: earlier.verdictBefore } : d);
  }
  // A function back where it started has nothing to show.
  for (const [id, d] of out) {
    if (d.riskBefore === d.riskAfter && d.cognitiveBefore === d.cognitiveAfter && d.verdictBefore === d.verdictAfter) out.delete(id);
  }
  return out;
}

/** "risk 72 → 30, cognitive 26 → 9, now Pass" */
export function deltaText(d: Delta): string {
  const parts: string[] = [];
  if (d.riskBefore !== d.riskAfter) parts.push(`risk ${d.riskBefore} → ${d.riskAfter}`);
  if (d.cognitiveBefore !== d.cognitiveAfter) parts.push(`cognitive ${d.cognitiveBefore} → ${d.cognitiveAfter}`);
  if (d.verdictAfter && d.verdictAfter !== d.verdictBefore) parts.push(`now ${d.verdictAfter === "pass" ? "Pass" : d.verdictAfter === "review" ? "Review" : "Refactor"}`);
  return parts.join(", ");
}

/** True when the function got easier to maintain. */
export function improved(d: Delta): boolean {
  return d.riskAfter < d.riskBefore || d.cognitiveAfter < d.cognitiveBefore;
}
