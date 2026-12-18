// Which lines Focus mode keeps bright. Pure, for tests.

import type { Finding } from "./findings.ts";

/** A flagged function's first line, every line that adds to its complexity, and its near-copy marker. */
export function keptLines(list: Finding[]): Set<number> {
  const keep = new Set<number>();
  for (const f of list) {
    keep.add(f.line);
    for (const s of f.spots) keep.add(s.line);
  }
  return keep;
}
