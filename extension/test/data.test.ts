import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChangedFunction, FileReport, FunctionReport, Report } from "../src/report.ts";
import { breadcrumbs, changedPaths, fileTree, filterRows, functionRows, headline, healthTone, lastChange, linePoints, metricLevel, relativeTime, sortRows, verdictRows } from "../webview/data.ts";

function fn(id: string, risk: number, cognitive = 1): FunctionReport {
  return {
    id,
    name: id,
    qualifiedName: id,
    range: { startLine: 0, startChar: 0, endLine: 3, endChar: 0 },
    metrics: { cyclomatic: 1, cognitive, nesting: 0, sloc: 4, params: 0 },
    risk,
    band: risk >= 80 ? "critical" : risk >= 60 ? "hot" : risk >= 30 ? "warm" : "cool",
    complexity: 0.1,
    reasons: [],
    increments: [],
  };
}

function file(path: string, sloc: number, fns: FunctionReport[]): FileReport {
  return { path, lang: "typescript", sloc, risk: Math.max(0, ...fns.map((f) => f.risk)), band: "cool", functions: fns };
}

const report = {
  files: [
    file("src/main/java/a/A.java", 10, [fn("a", 85, 30)]),
    file("src/main/java/a/B.java", 20, [fn("b", 20)]),
    file("web/x.ts", 5, [fn("x", 45, 8), fn("(top level)", 0)]),
  ],
} as unknown as Report;

test("folders with one child folder merge into one box", () => {
  const tree = fileTree(report.files);
  assert.deepEqual(
    tree.children!.map((c) => c.name),
    ["src/main/java/a", "web"],
  );
  assert.equal(tree.children![0].children!.length, 2);
});

test("zooming keeps only files under the folder", () => {
  const tree = fileTree(report.files, "web");
  assert.equal(tree.name, "web");
  assert.deepEqual(tree.children!.map((c) => c.path), ["web/x.ts"]);
});

test("breadcrumbs start at the project", () => {
  assert.deepEqual(breadcrumbs("src/a").map((c) => c.path), ["", "src", "src/a"]);
});

test("rows skip top-level code, sort and filter", () => {
  const rows = functionRows(report);
  assert.equal(rows.length, 3);
  assert.deepEqual(sortRows(rows, "risk", true).map((r) => r.id), ["a", "x", "b"]);
  assert.deepEqual(sortRows(rows, "name", false).map((r) => r.id), ["a", "b", "x"]);
  assert.deepEqual(filterRows(rows, "web/", new Set(["cool", "warm", "hot", "critical"])).map((r) => r.id), ["x"]);
  assert.deepEqual(filterRows(rows, "", new Set(["critical"])).map((r) => r.id), ["a"]);
});

test("metric levels follow the verdict limits", () => {
  assert.equal(metricLevel("cognitive", 14), "ok");
  assert.equal(metricLevel("cognitive", 15), "review");
  assert.equal(metricLevel("cognitive", 26), "refactor");
  assert.equal(metricLevel("nesting", 4), "review");
  assert.equal(metricLevel("nesting", 5), "refactor");
  assert.equal(metricLevel("params", 7), "refactor");
});

test("health tones and relative times", () => {
  assert.equal(healthTone(70), "good");
  assert.equal(healthTone(40), "fair");
  assert.equal(healthTone(39), "poor");
  const now = Date.parse("2026-12-17T12:00:00Z");
  assert.equal(relativeTime("2026-12-17T11:59:50Z", now), "just now");
  assert.equal(relativeTime("2026-12-17T11:50:00Z", now), "10 min ago");
  assert.equal(relativeTime("2026-12-17T09:00:00Z", now), "3 h ago");
});

function change(id: string, verdict: ChangedFunction["verdict"], metrics: Partial<ChangedFunction["metrics"]>, before?: Partial<ChangedFunction["metrics"]>): ChangedFunction {
  const base = { cyclomatic: 1, cognitive: 1, nesting: 0, sloc: 4, params: 0 };
  return {
    id,
    path: id.split("#")[0],
    name: id,
    qualifiedName: id,
    range: { startLine: 0, startChar: 0, endLine: 3, endChar: 0 },
    status: before ? "changed" : "new",
    verdict,
    reasons: [],
    metrics: { ...base, ...metrics },
    before: before && { ...base, ...before },
    increments: [],
  };
}

function withChanges(fns: ChangedFunction[], summary = { critical: 0, hot: 0, health: 72 }): Report {
  const count = (v: string) => fns.filter((f) => f.verdict === v).length;
  return {
    ...report,
    summary,
    changes: { base: "HEAD", summary: { refactor: count("refactor"), review: count("review"), pass: count("pass"), files: 1 }, functions: fns },
  } as unknown as Report;
}

test("the headline puts changed code first, then critical code, then the all-clear", () => {
  const flagged = withChanges([change("a.ts#f#0", "refactor", {}), change("a.ts#g#0", "pass", {})]);
  assert.equal(headline(flagged), "1 changed function needs a look. Health 72.");
  assert.equal(headline(withChanges([change("a.ts#f#0", "pass", {}), change("b.ts#g#0", "pass", {})])), "All 2 changed functions pass. Health 72.");
  assert.equal(headline(withChanges([], { critical: 3, hot: 1, health: 40 })), "3 functions are critical. Health 40.");
  assert.equal(headline(withChanges([], { critical: 0, hot: 0, health: 90 }), [{ health: 85 }, { health: 90 }]), "Nothing needs a look right now. Health 90, up 5.");
});

test("the last change needs two analyses", () => {
  assert.equal(lastChange([]), undefined);
  assert.equal(lastChange([{ health: 70 }]), undefined);
  assert.equal(lastChange([{ health: 70 }, { health: 66 }]), -4);
});

test("changed paths come from the changed functions", () => {
  const r = withChanges([change("a.ts#f#0", "pass", {}), change("a.ts#g#0", "review", {}), change("b.ts#h#0", "pass", {})]);
  assert.deepEqual([...changedPaths(r)].sort(), ["a.ts", "b.ts"]);
  assert.equal(changedPaths(report).size, 0);
});

test("verdict rows show only the measures the verdict is about", () => {
  const rows = verdictRows(change("a.ts#f#0", "refactor", { cognitive: 27, sloc: 30 }, { cognitive: 9, sloc: 20 }), "balanced");
  // Cognitive is over the refactor mark, lines grew but stay fine, the rest are unchanged and fine.
  assert.deepEqual(
    rows.map((r) => [r.label, r.before, r.now, r.review, r.refactor, r.level]),
    [
      [rows[0].label, 9, 27, 15, 25, "refactor"],
      [rows[1].label, 20, 30, 50, 80, "ok"],
    ],
  );
  const strict = verdictRows(change("a.ts#f#0", "review", { cognitive: 12 }), "strict");
  assert.equal(strict.length, 1);
  assert.equal(strict[0].level, "review");
});

test("line points span the chart and put the highest value at the top", () => {
  const pts = linePoints([2, 6, 4], 100, 40, 4);
  assert.deepEqual(pts.map((p) => p.x), [4, 50, 96]);
  assert.equal(pts[1].y, 4);
  assert.equal(pts[0].y, 36);
  assert.equal(pts[2].y, 20);
  assert.deepEqual(linePoints([], 100, 40), []);
  assert.deepEqual(linePoints([5], 100, 40, 4), [{ x: 4, y: 36 }]);
});
