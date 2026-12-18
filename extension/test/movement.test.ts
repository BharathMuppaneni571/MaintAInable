import assert from "node:assert/strict";
import { test } from "node:test";
import { explain, explainMarkdown } from "../src/explain.ts";
import { keptLines } from "../src/focus.ts";
import { ReportIndex } from "../src/model.ts";
import { deltaText, improved, mergeDeltas, movement } from "../src/movement.ts";
import type { FunctionReport, Report } from "../src/report.ts";

function fn(id: string, risk: number, cognitive: number, extra: Partial<FunctionReport> = {}): FunctionReport {
  return {
    id,
    name: id,
    qualifiedName: id,
    range: { startLine: 0, startChar: 0, endLine: 20, endChar: 0 },
    metrics: { cyclomatic: 3, cognitive, nesting: 2, sloc: 18, params: 2 },
    risk,
    band: risk >= 80 ? "critical" : risk >= 60 ? "hot" : risk >= 30 ? "warm" : "cool",
    complexity: 0,
    reasons: [],
    increments: [],
    ...extra,
  };
}

function report(fns: FunctionReport[], at = "2026-12-17T00:00:00Z"): Report {
  return {
    schema: 1,
    maintainableVersion: "0",
    root: "/r",
    generatedAt: at,
    git: { available: false, windowDays: 90, commitsScanned: 0, shallow: false, functionChurn: "none" },
    summary: { health: 80, files: 1, functions: fns.length, sloc: 10, hot: 0, critical: 0, skipped: 0, bands: { cool: 0, warm: 0, hot: 0, critical: 0 } },
    folders: [],
    files: [{ path: "a.ts", lang: "typescript", sloc: 10, risk: 0, band: "cool", functions: fns }],
    skipped: [],
    errors: [],
  };
}

test("movement finds what moved and chains moves back to the first", () => {
  const a = new ReportIndex(report([fn("f", 72, 26), fn("g", 10, 1)]));
  const b = new ReportIndex(report([fn("f", 50, 14), fn("g", 10, 1)], "t2"));
  const c = new ReportIndex(report([fn("f", 30, 9), fn("g", 10, 1)], "t3"));
  const first = mergeDeltas(new Map(), movement(a, b), b);
  assert.deepEqual([...first.keys()], ["f"]);
  const second = mergeDeltas(first, movement(b, c), c);
  const d = second.get("f")!;
  assert.equal(d.riskBefore, 72);
  assert.equal(d.riskAfter, 30);
  assert.equal(deltaText(d), "risk 72 → 30, cognitive 26 → 9");
  assert.ok(improved(d));
  // Back where it started: nothing to show. Gone: dropped.
  const back = new ReportIndex(report([fn("f", 72, 26)], "t4"));
  assert.equal(mergeDeltas(second, movement(c, back), back).size, 0);
  const gone = new ReportIndex(report([fn("g", 10, 1)], "t5"));
  assert.equal(mergeDeltas(second, movement(c, gone), gone).size, 0);
});

test("explain says what the numbers mean in plain words", () => {
  const busy = fn("parse", 82, 31, {
    metrics: { cyclomatic: 14, cognitive: 31, nesting: 5, sloc: 90, params: 1 },
    churn: { commits: 6, estimated: false },
    increments: [{ line: 3, points: 5, reason: "if", nesting: 4 }],
  });
  const text = explain(busy).join("\n");
  assert.match(text, /`parse` is 90 lines of code and takes 1 parameter\. It is very hard to follow/);
  assert.match(text, /5 levels deep/);
  assert.match(text, /14 paths/);
  assert.match(text, /line 4 \(\+5 if \(nested 4\)\)/);
  assert.match(text, /6 recent commits/);
  assert.match(text, /return early/);
  assert.match(explain(fn("tiny", 2, 0)).join("\n"), /reads straight through[\s\S]*Nothing needs to change/);
  assert.match(explainMarkdown("a.ts", busy), /^# parse\n\na\.ts, lines 1 to 21 · risk 82 of 100/);
});

test("focus keeps first lines and complexity lines", () => {
  const kept = keptLines([
    { id: "f", qualifiedName: "f", kind: "complexity", line: 4, startChar: 0, endLine: 30, message: "", reasons: [], spots: [{ line: 9, text: "" }, { line: 12, text: "" }] },
  ]);
  assert.deepEqual([...kept].sort((a, b) => a - b), [4, 9, 12]);
});
