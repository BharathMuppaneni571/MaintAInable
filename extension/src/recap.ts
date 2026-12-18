// The weekly recap: how the project moved over the last seven days, as a
// Markdown page. Made from the analysis history kept on this computer.
// Pure, so it runs in plain Node tests.

import { type Snapshot, healthChange } from "./history.ts";
import type { Report } from "./report.ts";

/** Each function's risk and cognitive complexity on one day. */
export interface Marks {
  at: string;
  fns: Record<string, [risk: number, cognitive: number]>;
}

/** Days of marks to keep: enough to compare with a week ago. */
export const KEEP_DAYS = 14;
const DAY = 86_400_000;

export function marksOf(report: Report): Marks {
  const fns: Marks["fns"] = {};
  for (const f of report.files) for (const fn of f.functions) if (fn.qualifiedName !== "(top level)") fns[fn.id] = [fn.risk, fn.metrics.cognitive];
  return { at: report.generatedAt, fns };
}

/** One set of marks per day: a later run the same day replaces the earlier one. */
export function addMarks(list: readonly Marks[], m: Marks, keep = KEEP_DAYS): Marks[] {
  const out = list.filter((x) => x.at.slice(0, 10) !== m.at.slice(0, 10));
  out.push(m);
  return out.sort((a, b) => a.at.localeCompare(b.at)).slice(-keep);
}

export function parseMarks(text: string): Marks[] {
  try {
    const raw: unknown = JSON.parse(text);
    return Array.isArray(raw) ? raw.filter((m): m is Marks => typeof m?.at === "string" && typeof m?.fns === "object" && m.fns !== null) : [];
  } catch {
    return [];
  }
}

/** The newest marks at least `days` before `now`, or the oldest there are. */
function weekAgo(list: readonly Marks[], now: number, days = 7): Marks | undefined {
  const cutoff = now - days * DAY;
  const old = list.filter((m) => Date.parse(m.at) <= cutoff);
  return old.at(-1) ?? list[0];
}

interface Move {
  name: string;
  path: string;
  before: number;
  after: number;
}

function moves(report: Report, then: Marks): { better: Move[]; worse: Move[] } {
  const better: Move[] = [];
  const worse: Move[] = [];
  for (const f of report.files) {
    for (const fn of f.functions) {
      const was = then.fns[fn.id];
      if (!was || was[0] === fn.risk) continue;
      const m = { name: fn.qualifiedName, path: f.path, before: was[0], after: fn.risk };
      (fn.risk < was[0] ? better : worse).push(m);
    }
  }
  better.sort((a, b) => b.before - b.after - (a.before - a.after));
  worse.sort((a, b) => b.after - b.before - (a.after - a.before));
  return { better, worse };
}

function date(iso: string): string {
  return iso.slice(0, 10);
}

const TOP = 5;

export function recap(report: Report, history: readonly Snapshot[], marks: readonly Marks[], name: string, now = Date.now()): string {
  const out = [`# MaintAInable weekly recap: ${name}`, ""];
  const then = weekAgo(marks, now);
  const short = !then || Date.parse(then.at) > now - 7 * DAY;
  const since = then ? date(then.at) : undefined;
  out.push(since ? `From ${since} to ${date(report.generatedAt)}${short ? " (less than a week of history so far)" : ""}.` : "This is the first analysis, so there is nothing to compare with yet.", "");

  out.push("## Health", "");
  const h = healthChange(history, 7);
  const word = !h || h.change === 0 ? "no change" : h.change > 0 ? `up ${h.change}` : `down ${-h.change}`;
  out.push(`- Health is **${report.summary.health}** of 100, ${word} since ${h ? date(h.since) : "the first run"}.`);
  const old = h && history.find((s) => s.at === h.since);
  if (old) {
    out.push(`- Hot functions: ${old.hot} then, ${report.summary.hot} now. Critical: ${old.critical} then, ${report.summary.critical} now.`);
    out.push(`- Functions: ${old.functions} then, ${report.summary.functions} now.`);
  }
  out.push("");

  if (then) {
    const { better, worse } = moves(report, then);
    const list = (title: string, items: Move[]) => {
      out.push(`## ${title}`, "");
      if (!items.length) out.push("None.", "");
      for (const m of items.slice(0, TOP)) out.push(`- \`${m.name}\` in ${m.path}: risk ${m.before} → ${m.after}`);
      if (items.length > TOP) out.push(`- and ${items.length - TOP} more`);
      if (items.length) out.push("");
    };
    list(`Got easier to maintain (${better.length})`, better);
    list(`Got harder to maintain (${worse.length})`, worse);
  }

  const c = report.changes?.summary;
  if (c) {
    out.push("## Work in progress", "", `Against ${report.changes?.base}: ${c.refactor} Refactor, ${c.review} Review, ${c.pass} Pass.`, "");
  }

  const ins = report.insights;
  if (ins?.rewrite || ins?.assisted) {
    out.push("## Outcomes", "");
    if (ins.rewrite) out.push(`- Rewrite rate: ${Math.round(ins.rewrite.rate * 100)}% of new lines were rewritten within ${ins.rewrite.days} days.`);
    if (ins.assisted) out.push(`- Commits marked as AI-assisted: ${ins.assisted.ai.commits}. Unmarked (unknown, not necessarily by a person): ${ins.assisted.unmarked.commits}.`);
    out.push("");
  }
  out.push("---", "", "_Made on this computer from your analysis history. Nothing was sent anywhere._", "");
  return out.join("\n");
}
