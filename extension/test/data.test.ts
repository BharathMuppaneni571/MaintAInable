import assert from "node:assert/strict";
import { test } from "node:test";
import type { FileReport, FunctionReport, Report } from "../src/report.ts";
import { breadcrumbs, fileTree, filterRows, functionRows, healthTone, metricLevel, relativeTime, sortRows } from "../webview/data.ts";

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
