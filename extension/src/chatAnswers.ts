// What @maintainable says in the chat. /health, /changes and /why answer
// from the local report with no language model. Pure, so it runs in plain
// Node tests; chat.ts wires it to VS Code's chat.

import type { ReportIndex } from "./model.ts";
import type { FunctionReport } from "./report.ts";

export function healthAnswer(index: ReportIndex): string {
  const s = index.report.summary;
  const lines = [`**Health ${s.health} of 100** across ${s.files} files and ${s.functions} functions. ${s.critical} critical, ${s.hot} hot.`];
  const top = index.hotspots(5);
  if (top.length) {
    lines.push("", "The riskiest functions:");
    for (const { file, fn } of top) lines.push(`- \`${fn.qualifiedName}\` in ${file.path}:${fn.range.startLine + 1}, risk ${fn.risk}`);
  }
  return lines.join("\n");
}

export function changesAnswer(index: ReportIndex): string {
  const c = index.report.changes;
  if (!c) return "There's no verdict on changes yet. Analyze the project in a git repository first.";
  const lines = [`Against ${c.base}: **${c.summary.refactor} Refactor, ${c.summary.review} Review, ${c.summary.pass} Pass.**`];
  for (const f of c.functions.filter((f) => f.verdict !== "pass")) {
    lines.push(`- ${f.verdict === "refactor" ? "Refactor" : "Review"}: \`${f.qualifiedName}\` in ${f.path}:${f.range.startLine + 1}. ${f.reasons.join("; ")}`);
  }
  return lines.join("\n");
}

/** Functions whose name matches the question, best match first. */
export function findFunction(index: ReportIndex, query: string): { path: string; fn: FunctionReport } | undefined {
  const q = query.trim().replace(/[`()]/g, "").toLowerCase();
  if (!q) return undefined;
  let best: { path: string; fn: FunctionReport; score: number } | undefined;
  for (const { file, fn } of index.functions.values()) {
    const name = fn.qualifiedName.toLowerCase();
    const score = name === q || fn.name.toLowerCase() === q ? 3 : name.endsWith(q) ? 2 : name.includes(q) ? 1 : 0;
    if (score && (!best || score > best.score || (score === best.score && fn.risk > best.fn.risk))) best = { path: file.path, fn, score };
  }
  return best;
}

export function whyAnswer(index: ReportIndex, query: string): string {
  const hit = findFunction(index, query);
  if (!hit) return `I couldn't find a function named "${query.trim()}" in the last report.`;
  const { fn, path } = hit;
  const m = fn.metrics;
  const lines = [
    `\`${fn.qualifiedName}\` in ${path}:${fn.range.startLine + 1} has **risk ${fn.risk} of 100**.`,
    "",
    `Cognitive complexity ${m.cognitive}, nesting ${m.nesting}, ${m.sloc} lines, ${m.params} parameters.`,
  ];
  if (fn.reasons.length) lines.push("", ...fn.reasons.map((r) => `- ${r}`));
  const top = [...fn.increments].sort((a, b) => b.points - a.points).slice(0, 3);
  if (top.length) lines.push("", "Most of the complexity comes from:", ...top.map((i) => `- line ${i.line + 1}: +${i.points} ${i.reason}`));
  if (fn.split) lines.push("", `A good first step: move lines ${fn.split.startLine + 1} to ${fn.split.endLine + 1} (the \`${fn.split.label}\` block) into a function of its own.`);
  return lines.join("\n");
}

/** What goes to the chat model with a free-form question: a short summary of the report, no code. */
export function modelContext(index: ReportIndex): string {
  return [
    "You are answering a question about a codebase's maintainability. Use only these facts from MaintAInable's local report; say so when they don't cover the question.",
    "",
    healthAnswer(index),
    "",
    changesAnswer(index),
  ].join("\n");
}
