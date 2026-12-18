// "Explain this function": a plain-language summary built only from the
// analyzer's numbers. Nothing leaves the machine; anything AI-written goes
// through the user's own AI chat instead.

import { hotSpots } from "./findings.ts";
import type { ChangedFunction, FunctionReport } from "./report.ts";

function readability(cognitive: number): string {
  if (cognitive === 0) return "It has no branches or loops, so it reads straight through.";
  if (cognitive < 5) return "It is easy to follow.";
  if (cognitive < 15) return "It takes some thought to follow, but it is within the usual limits.";
  if (cognitive <= 25) return "It is hard to follow: a reader has to keep several conditions in their head at once.";
  return "It is very hard to follow: there are many branches and conditions to keep track of.";
}

function lineWord(n: number): string {
  return n === 1 ? "1 line" : `${n} lines`;
}

/** Sentences, each one a short paragraph. */
export function explain(fn: FunctionReport, change?: ChangedFunction): string[] {
  const m = fn.metrics;
  const out: string[] = [];
  const params = m.params === 0 ? "takes no parameters" : m.params === 1 ? "takes 1 parameter" : `takes ${m.params} parameters`;
  out.push(`\`${fn.qualifiedName}\` is ${lineWord(m.sloc)} of code and ${params}. ${readability(m.cognitive)}`);
  if (m.nesting >= 3) out.push(`Its code goes ${m.nesting} levels deep at the deepest point, so the innermost lines depend on several outer conditions.`);
  if (m.cyclomatic >= 10) out.push(`There are ${m.cyclomatic} paths through it, so testing every case takes about that many tests.`);
  const spots = hotSpots(fn, 3);
  if (spots.length && m.cognitive >= 5) {
    out.push(`Most of the effort to read it comes from ${spots.map((s) => `line ${s.line + 1} (${s.text})`).join(", ")}.`);
  }
  if (fn.churn && fn.churn.commits >= 3) {
    out.push(`It changed in ${fn.churn.commits} recent commits${fn.churn.estimated ? " (estimated from its file)" : ""}, so people edit it often. Code that is both complex and often edited is where bugs tend to appear.`);
  }
  if (change) {
    const what = change.status === "new" ? "It is new" : "It changed";
    if (change.verdict === "pass") out.push(`${what} since the comparison point and is within every limit for new code.`);
    else out.push(`${what} since the comparison point and is marked ${change.verdict === "refactor" ? "Refactor" : "Review"}: ${change.reasons.join("; ")}.`);
    if (change.similarTo) out.push(`It is ${Math.round(change.similarTo.similarity * 100)}% the same as \`${change.similarTo.name}\` in ${change.similarTo.path}.`);
  }
  out.push(advice(fn));
  return out;
}

function advice(fn: FunctionReport): string {
  const m = fn.metrics;
  if (m.nesting > 4) return "To improve it, return early from the outer conditions so the main path is not buried inside them.";
  if (m.cognitive > 15) return "To improve it, move the most involved branches into small, well-named helper functions.";
  if (m.sloc > 80) return "To improve it, split it into steps, each in its own function.";
  if (m.params > 6) return "To improve it, group related parameters into one object.";
  if (fn.risk >= 60) return "It is risky mostly because it changes often; keep its tests up to date.";
  return "Nothing needs to change right now.";
}

/** The explanation as Markdown, for a preview tab. */
export function explainMarkdown(path: string, fn: FunctionReport, change?: ChangedFunction): string {
  const m = fn.metrics;
  return [
    `# ${fn.qualifiedName}`,
    "",
    `${path}, lines ${fn.range.startLine + 1} to ${fn.range.endLine + 1} · risk ${fn.risk} of 100`,
    "",
    ...explain(fn, change).flatMap((s) => [s, ""]),
    "| Cognitive | Paths | Nesting | Lines | Params |",
    "|:-:|:-:|:-:|:-:|:-:|",
    `| ${m.cognitive} | ${m.cyclomatic} | ${m.nesting} | ${m.sloc} | ${m.params} |`,
    "",
    "_Written by MaintAInable from the numbers above, on your computer. Nothing was sent anywhere._",
    "",
  ].join("\n");
}
