// Files that usually change together, from the analyzer's git history.
// Pure, so the dashboard and the tests share it.

import type { Coupling } from "./report.ts";

export interface Partner {
  path: string;
  shared: number;
  degree: number;
  /** Nothing in the code links the two files. */
  hidden?: boolean;
}

/** Files that usually change with `path`, most shared commits first. */
export function partnersOf(coupling: readonly Coupling[] | undefined, path: string, limit = 5): Partner[] {
  const out: Partner[] = [];
  for (const c of coupling ?? []) {
    const other = c.a === path ? c.b : c.b === path ? c.a : undefined;
    if (other !== undefined) out.push({ path: other, shared: c.shared, degree: c.degree, ...(c.hidden ? { hidden: true } : {}) });
  }
  return out.sort((x, y) => y.shared - x.shared || y.degree - x.degree || x.path.localeCompare(y.path)).slice(0, limit);
}

/**
 * Files that usually change with the ones in this change but aren't in it:
 * worth a look before merging. Only strong pairs count (at least half of the
 * less-changed file's commits).
 */
export function missingPartners(coupling: readonly Coupling[] | undefined, changed: Iterable<string>, limit = 5): { path: string; with: string; shared: number; degree: number }[] {
  const set = new Set(changed);
  const best = new Map<string, { path: string; with: string; shared: number; degree: number }>();
  for (const c of coupling ?? []) {
    if (c.degree < 50) continue;
    for (const [inside, outside] of [
      [c.a, c.b],
      [c.b, c.a],
    ]) {
      if (!set.has(inside) || set.has(outside)) continue;
      const prev = best.get(outside);
      if (!prev || c.shared > prev.shared) best.set(outside, { path: outside, with: inside, shared: c.shared, degree: c.degree });
    }
  }
  return [...best.values()].sort((x, y) => y.shared - x.shared || x.path.localeCompare(y.path)).slice(0, limit);
}
