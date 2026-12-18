// The verdict limits for each preset, mirroring the analyzer's `Limits`
// (crates/maintainable-core/src/changes.rs). A value at or over the review
// mark needs a review; one over the refactor mark needs a refactor. Pure,
// so it runs in tests.

import type { Preset } from "./report.ts";

export type Measure = "cognitive" | "nesting" | "sloc" | "params";

export interface Limit {
  review: number;
  refactor: number;
}

export const PRESET_LIMITS: Record<Preset, Record<Measure, Limit>> = {
  balanced: { cognitive: { review: 15, refactor: 25 }, nesting: { review: 4, refactor: 4 }, sloc: { review: 50, refactor: 80 }, params: { review: 5, refactor: 6 } },
  relaxed: { cognitive: { review: 20, refactor: 35 }, nesting: { review: 5, refactor: 5 }, sloc: { review: 80, refactor: 120 }, params: { review: 7, refactor: 8 } },
  strict: { cognitive: { review: 10, refactor: 15 }, nesting: { review: 3, refactor: 3 }, sloc: { review: 30, refactor: 50 }, params: { review: 4, refactor: 5 } },
};

export const MEASURES: { key: Measure; label: string }[] = [
  { key: "cognitive", label: "Cognitive" },
  { key: "nesting", label: "Nesting" },
  { key: "sloc", label: "Lines" },
  { key: "params", label: "Params" },
];

export function limitsFor(preset: Preset | undefined): Record<Measure, Limit> {
  return PRESET_LIMITS[preset ?? "balanced"];
}

export type Level = "ok" | "review" | "refactor";

export function levelOf(value: number, limit: Limit): Level {
  if (value > limit.refactor) return "refactor";
  return value >= limit.review ? "review" : "ok";
}

/**
 * A text bar for `value` against the refactor mark: ten cells fill up to the
 * mark, so a full bar means "at the limit". Over the limit shows a marker.
 */
export function meter(value: number, limit: number, cells = 10): string {
  const filled = Math.max(0, Math.min(cells, Math.round((value / Math.max(1, limit)) * cells)));
  return "▰".repeat(filled) + "▱".repeat(cells - filled) + (value > limit ? " ▲" : "");
}
