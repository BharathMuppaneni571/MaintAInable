import { test } from "node:test";
import assert from "node:assert/strict";
import { PLATFORMS, ReportIndex, analyzeArgs, bandOf, missingBinaryMessage, parseProgress, relativePath, statusBarText } from "../src/model.ts";
import type { Report } from "../src/report.ts";

const fn = (id: string, risk: number, start: number, end: number, name = id) => ({
  id,
  name,
  qualifiedName: name,
  range: { startLine: start, startChar: 0, endLine: end, endChar: 1 },
  metrics: { cyclomatic: 1, cognitive: 0, nesting: 0, sloc: end - start + 1, params: 0 },
  risk,
  band: bandOf(risk),
  complexity: 0.1,
  reasons: [],
  increments: [],
});

const report: Report = {
  schema: 1,
  maintainableVersion: "0.0.1",
  root: "/p",
  generatedAt: "2026-12-17T00:00:00Z",
  git: { available: true, windowDays: 90, commitsScanned: 3, shallow: false, functionChurn: "blame" },
  summary: { health: 72, files: 1, functions: 3, sloc: 30, hot: 1, critical: 0, skipped: 0, bands: { cool: 1, warm: 1, hot: 1, critical: 0 } },
  folders: [],
  files: [{ path: "src/a.ts", lang: "typescript", sloc: 30, risk: 70, band: "hot", functions: [fn("outer", 70, 0, 20), fn("inner", 40, 5, 8), fn("tiny", 10, 22, 24)] }],
  skipped: [],
  errors: [],
  changes: { base: "HEAD", summary: { refactor: 2, review: 1, pass: 0, files: 1 }, functions: [] },
};

test("bands", () => {
  assert.equal(bandOf(29), "cool");
  assert.equal(bandOf(30), "warm");
  assert.equal(bandOf(60), "hot");
  assert.equal(bandOf(80), "critical");
});

test("innermost function at a line", () => {
  const idx = new ReportIndex(report);
  assert.equal(idx.functionAt("src/a.ts", 6)?.id, "inner");
  assert.equal(idx.functionAt("src/a.ts", 2)?.id, "outer");
  assert.equal(idx.functionAt("src/a.ts", 21), undefined);
  assert.equal(idx.functionAt("src/b.ts", 2), undefined);
});

test("hotspots are riskiest first", () => {
  const idx = new ReportIndex(report);
  assert.deepEqual(idx.hotspots(5, 30).map((h) => h.fn.id), ["outer", "inner"]);
});

test("relative paths", () => {
  assert.equal(relativePath("/p", "/p/src/a.ts"), "src/a.ts");
  assert.equal(relativePath("/p/", "/p/src/a.ts"), "src/a.ts");
  assert.equal(relativePath("/p", "/pq/a.ts"), undefined);
  assert.equal(relativePath("C:\\Work\\p", "c:\\work\\p\\src\\a.ts"), "src/a.ts");
});

test("status bar text", () => {
  assert.equal(statusBarText(report), "Health 72 · 2 to refactor");
  assert.equal(statusBarText({ ...report, changes: undefined }), "Health 72");
  assert.equal(statusBarText(report, 3), "Health 72 (+3) · 2 to refactor");
  assert.equal(statusBarText(report, -2), "Health 72 (-2) · 2 to refactor");
});

test("analyzer arguments", () => {
  const a = analyzeArgs({ root: "/p", compareTo: " main ", historyDays: 30, cacheDir: "/c" });
  assert.deepEqual(a.slice(-2), ["--base", "main"]);
  assert.ok(a.includes("--changes"));
  assert.ok(!analyzeArgs({ root: "/p", compareTo: "", historyDays: 30, cacheDir: "/c" }).includes("--base"));
});

test("progress lines", () => {
  assert.equal(parseProgress('{"type":"phase","name":"reading git history"}')?.message, "Reading git history");
  assert.deepEqual(parseProgress('{"type":"files","done":5,"total":10}'), { message: "Measuring 5 of 10 files", done: 5, total: 10 });
  assert.equal(parseProgress("warning: something"), undefined);
});

test("says plainly when no analyzer came with the install", () => {
  assert.match(missingBinaryMessage("linux", "arm64"), /analyzer for linux-arm64 is missing from this install/);
  assert.match(missingBinaryMessage("freebsd", "x64"), /doesn't include an analyzer for freebsd-x64 yet/);
  assert.equal(PLATFORMS.length, 6);
});
