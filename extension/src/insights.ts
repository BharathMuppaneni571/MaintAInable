// Outcome measures from the analyzer, turned into short lines for the
// dashboard. Pure, so the dashboard and the tests share it. Every number here
// was worked out on this computer from git history and the code.

import type { Assisted, CommitGroup, Insights, RewriteRate } from "./report.ts";

export type Tone = "good" | "warn" | "bad" | "neutral";

/** One tile in the Outcomes panel. */
export interface Tile {
  id: "rewrite" | "halfLife" | "assisted" | "tests" | "review" | "cost" | "knowledge" | "drifted" | "hidden";
  label: string;
  value: string;
  detail: string;
  tone: Tone;
  /** Shown as "estimate" on screen. */
  estimate?: boolean;
}

export function percent(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "about 3 min" for a reading or review time in seconds. Under a minute reads "under a minute". */
export function aboutMinutes(seconds: number): string {
  if (seconds < 60) return "under a minute";
  const min = Math.round(seconds / 60);
  if (min < 60) return `about ${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `about ${h} h ${m} min` : `about ${h} h`;
}

/** Tone for a rewrite rate: under 15% is usual, over 30% means code often had to be redone. */
export function rewriteTone(rate: number): Tone {
  return rate >= 0.3 ? "bad" : rate >= 0.15 ? "warn" : "good";
}

function rewriteTile(r: RewriteRate): Tile {
  return {
    id: "rewrite",
    label: "Rewritten soon after",
    value: percent(r.rate),
    detail: `${r.rewritten} of ${r.lines} new lines were changed or deleted within ${r.days} days.`,
    tone: rewriteTone(r.rate),
  };
}

function groupRate(g: CommitGroup): string {
  return g.rewrite ? `${percent(g.rewrite.rate)} rewritten` : "too few lines to tell";
}

/**
 * AI-marked commits next to the rest. The rest are "unmarked": nothing says
 * who or what wrote them, so they are never called human.
 */
export function assistedTile(a: Assisted): Tile | undefined {
  if (a.ai.commits === 0) {
    if (a.unmarked.commits === 0) return undefined;
    return {
      id: "assisted",
      label: "AI-marked commits",
      value: "None",
      detail: `No commit names an AI assistant, so there is nothing to compare. ${plural(a.unmarked.commits, "commit")} are unmarked.`,
      tone: "neutral",
    };
  }
  const worse = a.ai.rewrite && a.unmarked.rewrite && a.ai.rewrite.rate > a.unmarked.rewrite.rate + 0.05;
  const names = a.assistants.length ? ` (${a.assistants.join(", ")})` : "";
  return {
    id: "assisted",
    label: "AI-marked commits",
    value: plural(a.ai.commits, "commit"),
    detail: `AI-marked${names}: ${groupRate(a.ai)}, ${a.ai.refactor} of ${a.ai.functions} functions over a limit. Unmarked (unknown, not necessarily human): ${groupRate(a.unmarked)}, ${a.unmarked.refactor} of ${a.unmarked.functions}.`,
    tone: worse ? "warn" : "neutral",
  };
}

function halfLifeTile(h: NonNullable<Insights["halfLife"]>): Tile {
  return {
    id: "halfLife",
    label: "Line half-life",
    value: `${h.reached ? "" : "over "}${plural(h.days, "day")}`,
    detail: h.reached ? `Half of ${h.lines} tracked lines were changed or deleted within ${plural(h.days, "day")}.` : `Over half of ${h.lines} tracked lines are still as written.`,
    tone: "neutral",
  };
}

function testsTile(t: NonNullable<Insights["tests"]>): Tile | undefined {
  if (t.changed === 0) return undefined;
  const missed = t.testUnchanged + t.noTest;
  return {
    id: "tests",
    label: "Changed without a test",
    value: `${missed} of ${t.changed}`,
    detail: `${t.testChanged} changed with their test. ${t.testUnchanged} have a test that wasn't touched, ${t.noTest} have none.`,
    tone: missed === 0 ? "good" : missed * 2 > t.changed ? "bad" : "warn",
  };
}

function reviewTile(r: NonNullable<Insights["review"]>): Tile | undefined {
  if (r.minutes === 0) return undefined;
  return {
    id: "review",
    label: "Review time",
    value: aboutMinutes(r.minutes * 60),
    detail: `For ${plural(r.lines, "changed line")}, going by size and added complexity.`,
    tone: r.minutes > 60 ? "warn" : "neutral",
    estimate: true,
  };
}

function costTile(c: NonNullable<Insights["cost"]>): Tile | undefined {
  if (c.total === 0) return undefined;
  return {
    id: "cost",
    label: "Complexity cost",
    value: c.total.toLocaleString("en-US"),
    detail: "Cognitive complexity times commits, so complex code that keeps changing costs most.",
    tone: "neutral",
  };
}

function knowledgeTile(k: NonNullable<Insights["knowledge"]>): Tile | undefined {
  if (k.checked === 0) return undefined;
  const untouched = k.untouched ? `, and ${k.untouched} nobody changed in ${k.untouchedDays} days` : "";
  return {
    id: "knowledge",
    label: "Known by one person",
    value: `${k.oneAuthor} of ${k.checked}`,
    detail: `Risky functions only one person changed in two years${untouched}. Counts only; nobody is named.`,
    tone: k.oneAuthor * 2 > k.checked ? "warn" : "neutral",
  };
}

function driftedTile(d: NonNullable<Insights["drifted"]>): Tile | undefined {
  if (d.length === 0) return undefined;
  return { id: "drifted", label: "Copies that drifted", value: String(d.length), detail: "Near-copies where one changed and its twin didn't. A fix may be missing from the twin.", tone: "warn" };
}

function hiddenTile(n: number): Tile | undefined {
  if (n === 0) return undefined;
  return { id: "hidden", label: "Hidden coupling", value: String(n), detail: "File pairs that keep changing together though neither imports or names the other.", tone: "warn" };
}

/** Builds each tile only when its measure is there, in the order they show. */
const BUILDERS: ((i: Insights) => Tile | undefined)[] = [
  (i) => i.rewrite && rewriteTile(i.rewrite),
  (i) => i.halfLife && halfLifeTile(i.halfLife),
  (i) => i.assisted && assistedTile(i.assisted),
  (i) => i.tests && testsTile(i.tests),
  (i) => i.review && reviewTile(i.review),
  (i) => i.cost && costTile(i.cost),
  (i) => i.knowledge && knowledgeTile(i.knowledge),
  (i) => i.drifted && driftedTile(i.drifted),
  (i) => hiddenTile(i.hiddenCoupling ?? 0),
];

export function tiles(insights: Insights | undefined): Tile[] {
  if (!insights) return [];
  return BUILDERS.map((b) => b(insights)).filter((t): t is Tile => t !== undefined);
}

/** "about 2 min to read (estimate)" for one function. */
export function readingLabel(seconds: number | undefined): string | undefined {
  if (!seconds) return undefined;
  return `${aboutMinutes(seconds)} to read (estimate)`;
}

/** "1 person in two years, last 12 days ago." Counts only; nobody is named. */
export function knowledgeLabel(k: { authors: number; lastChangedDays: number } | undefined): string | undefined {
  if (!k) return undefined;
  if (k.authors === 0) return "nobody in the last two years.";
  const who = k.authors === 1 ? "1 person" : `${k.authors} people`;
  const when = k.lastChangedDays === 0 ? "today" : k.lastChangedDays === 1 ? "yesterday" : `${k.lastChangedDays} days ago`;
  return `${who} in two years, last ${when}.`;
}
