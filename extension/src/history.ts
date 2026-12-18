// Health over time: one small snapshot per full analysis, kept on this
// computer in the extension's storage folder. Nothing leaves the machine.

import type { Report } from "./report.ts";

export interface Snapshot {
  /** ISO time of the analysis. */
  at: string;
  health: number;
  hot: number;
  critical: number;
  functions: number;
  sloc: number;
  /** Short commit id at the time, when the project is a git repository. */
  head?: string;
}

/** How many snapshots to keep per project. */
export const KEEP = 365;

export function snapshotOf(report: Report): Snapshot {
  const s = report.summary;
  return { at: report.generatedAt, health: s.health, hot: s.hot, critical: s.critical, functions: s.functions, sloc: s.sloc, head: report.git.head };
}

/**
 * Add a snapshot. Runs on the same commit within the same day replace each
 * other, so saving a file twenty times doesn't fill the chart with dots.
 */
export function addSnapshot(list: readonly Snapshot[], snap: Snapshot, keep = KEEP): Snapshot[] {
  const last = list.at(-1);
  const sameDay = last && last.at.slice(0, 10) === snap.at.slice(0, 10);
  const base = last && sameDay && last.head === snap.head ? list.slice(0, -1) : list.slice();
  base.push(snap);
  return base.slice(-keep);
}

/** Parse stored snapshots, dropping anything malformed. */
export function parseSnapshots(text: string): Snapshot[] {
  try {
    const raw: unknown = JSON.parse(text);
    if (!Array.isArray(raw)) return [];
    return raw.filter((s): s is Snapshot => typeof s === "object" && s !== null && typeof s.at === "string" && typeof s.health === "number");
  } catch {
    return [];
  }
}

/** Change in health against the latest snapshot at least `days` older than the newest one. */
export function healthChange(list: readonly Snapshot[], days: number): { change: number; since: string } | undefined {
  const newest = list.at(-1);
  if (!newest) return undefined;
  const cutoff = Date.parse(newest.at) - days * 86_400_000;
  for (let i = list.length - 2; i >= 0; i--) {
    if (Date.parse(list[i].at) <= cutoff) return { change: newest.health - list[i].health, since: list[i].at };
  }
  const first = list[0];
  return list.length > 1 ? { change: newest.health - first.health, since: first.at } : undefined;
}
