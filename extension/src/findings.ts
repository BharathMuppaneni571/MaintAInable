// What goes in the Problems panel: one finding per function that needs a
// look, with the reasons and the lines that add to its complexity.
// Pure, so it runs in plain Node tests; problems.ts turns findings into
// vscode diagnostics.

import type { ReportIndex } from "./model.ts";
import type { ChangedFunction, FunctionReport, Increment, Split } from "./report.ts";

export type ProblemsMode = "all" | "changes" | "off";
export type FindingKind = "refactor" | "review" | "complexity";

export interface Spot {
  line: number;
  text: string;
}

export interface Finding {
  id: string;
  qualifiedName: string;
  kind: FindingKind;
  /** First line of the function, where the finding is underlined. */
  line: number;
  startChar: number;
  endLine: number;
  message: string;
  /** What's wrong, one reason per line. */
  reasons: string[];
  /** Lines that add the most complexity, most points first. */
  spots: Spot[];
  /** The near-copy, when the function repeats another one. */
  copyOf?: { path: string; line: number; name: string };
  /** The block worth moving into its own function. */
  split?: Split;
}

const MAX_SPOTS = 10;

export function incrementText(inc: Increment): string {
  return `+${inc.points} ${inc.reason}${inc.nesting ? ` (nested ${inc.nesting})` : ""}`;
}

/** Lines inside `fn` that add complexity points, most points first. */
export function hotSpots(fn: { range: { startLine: number; endLine: number }; increments: Increment[] }, limit = MAX_SPOTS): Spot[] {
  const perLine = new Map<number, { points: number; texts: string[] }>();
  for (const inc of fn.increments) {
    if (inc.line < fn.range.startLine || inc.line > fn.range.endLine) continue; // a nested function's
    const entry = perLine.get(inc.line) ?? { points: 0, texts: [] };
    entry.points += inc.points;
    entry.texts.push(incrementText(inc));
    perLine.set(inc.line, entry);
  }
  return [...perLine]
    .sort(([la, a], [lb, b]) => b.points - a.points || la - lb)
    .slice(0, limit)
    .map(([line, e]) => ({ line, text: e.texts.join(", ") }));
}

function verdictFinding(index: ReportIndex, c: ChangedFunction): Finding {
  const label = c.verdict === "refactor" ? "needs a refactor" : "worth a review";
  const target = c.similarTo && index.functions.get(c.similarTo.id);
  return {
    id: c.id,
    qualifiedName: c.qualifiedName,
    kind: c.verdict === "refactor" ? "refactor" : "review",
    line: c.range.startLine,
    startChar: c.range.startChar,
    endLine: c.range.endLine,
    message: `${c.qualifiedName}: ${label}. ${c.reasons.join("; ")}`,
    reasons: c.reasons,
    spots: hotSpots(c),
    copyOf: c.similarTo && {
      path: c.similarTo.path,
      line: target ? target.fn.range.startLine : 0,
      name: c.similarTo.name,
    },
    split: index.functions.get(c.id)?.fn.split,
  };
}

function complexityFinding(fn: FunctionReport, max: number): Finding {
  const { cognitive, cyclomatic, sloc } = fn.metrics;
  return {
    id: fn.id,
    qualifiedName: fn.qualifiedName,
    kind: "complexity",
    line: fn.range.startLine,
    startChar: fn.range.startChar,
    endLine: fn.range.endLine,
    message: `${fn.qualifiedName}: cognitive complexity ${cognitive} (limit ${max}), cyclomatic ${cyclomatic}, ${sloc} lines of code`,
    reasons: [`Cognitive complexity ${cognitive}, ${cognitive > max ? "over" : "against"} the limit of ${max}`, `Cyclomatic complexity ${cyclomatic}`, `${sloc} lines of code`, ...fn.reasons],
    spots: hotSpots(fn),
    split: fn.split,
  };
}

/** Findings by file path. Changed functions get their verdict; others are flagged over `maxCognitive`. */
export function findings(index: ReportIndex, maxCognitive: number, mode: ProblemsMode): Map<string, Finding[]> {
  const out = new Map<string, Finding[]>();
  if (mode === "off") return out;
  for (const [path, file] of index.files) {
    const list: Finding[] = [];
    const judged = new Set<string>();
    for (const c of index.changesByPath.get(path) ?? []) {
      judged.add(c.id);
      if (c.verdict !== "pass" && !c.ignored) list.push(verdictFinding(index, c));
    }
    if (mode === "all") {
      for (const fn of file.functions) {
        if (!judged.has(fn.id) && !fn.ignored && fn.metrics.cognitive > maxCognitive) list.push(complexityFinding(fn, maxCognitive));
      }
    }
    if (list.length)
      out.set(
        path,
        list.sort((a, b) => a.line - b.line),
      );
  }
  return out;
}

/** The finding for one function, whether or not it is over a limit: for "copy a fix prompt" from the dashboard. */
export function findingFor(index: ReportIndex, path: string, id: string, maxCognitive: number): Finding | undefined {
  const change = index.changeFor(path, id);
  if (change && change.verdict !== "pass") return verdictFinding(index, change);
  const entry = index.functions.get(id);
  return entry && complexityFinding(entry.fn, maxCognitive);
}

/** A prompt to paste into an AI assistant to fix the finding. Lines are 1-based, as editors show them. */
export function fixPrompt(path: string, f: Finding): string {
  const lines = [
    `Refactor \`${f.qualifiedName}\` in ${path} (lines ${f.line + 1} to ${f.endLine + 1}) so it is easier to maintain.`,
    "",
    "MaintAInable flagged it:",
    ...f.reasons.map((r) => `- ${r}`),
  ];
  if (f.copyOf) lines.push(`- It repeats \`${f.copyOf.name}\` in ${f.copyOf.path} (line ${f.copyOf.line + 1}). Reuse that code instead of copying it.`);
  if (f.split) {
    const s = f.split;
    lines.push(`- A good first step: move lines ${s.startLine + 1} to ${s.endLine + 1} (the \`${s.label}\` block) into a well-named helper. It holds ${s.moved} of the complexity points.`);
  }
  if (f.spots.length) {
    lines.push("", "Where the complexity comes from:");
    for (const s of f.spots) lines.push(`- line ${s.line + 1}: ${s.text}`);
  }
  lines.push(
    "",
    "Keep the behaviour exactly the same. Aim for cognitive complexity under 15, nesting under 4 levels and under 50 lines per function:",
    "extract well-named helpers, return early instead of nesting, and replace long if/else chains with lookups where it reads better.",
  );
  return lines.join("\n");
}

/** How loud a line is in the editor: its background and its end-of-line text. */
export type Loudness = "refactor" | "review" | "note" | "spot";

const FINDING_KINDS: ReadonlySet<string> = new Set<FindingKind>(["refactor", "review", "complexity"]);
const INLINE_MAX = 90;

/**
 * The end-of-line text for a problem, as the editor shows it beside the code.
 * A function's own name is dropped, since the text sits on that function's line.
 */
export function inlineMessage(code: string, message: string): string {
  const text = FINDING_KINDS.has(code) ? message.slice(message.indexOf(": ") + 2) : message;
  return text.length > INLINE_MAX ? `${text.slice(0, INLINE_MAX - 1)}…` : text;
}

/** Severity in the editor, from a problem's code and whether the check calls it a warning. */
export function loudnessOf(code: string, warning: boolean): Exclude<Loudness, "spot"> {
  if (code === "refactor") return "refactor";
  return code === "review" || code === "complexity" || warning ? "review" : "note";
}

const KIND_RANK: Record<FindingKind, number> = { refactor: 0, review: 1, complexity: 2 };

/** The `n` findings to fix first in a file: refactors, then reviews, then the rest, top to bottom. */
export function topFindings(list: readonly Finding[], n = 3): Finding[] {
  return [...list].sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.line - b.line).slice(0, n);
}
