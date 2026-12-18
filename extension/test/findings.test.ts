import { test } from "node:test";
import assert from "node:assert/strict";
import { findings, fixPrompt, hotSpots, inlineMessage, loudnessOf } from "../src/findings.ts";
import { ReportIndex, bandOf } from "../src/model.ts";
import type { ChangedFunction, FunctionReport, Report } from "../src/report.ts";

const fn = (id: string, cognitive: number, start: number, end: number): FunctionReport => ({
  id,
  name: id,
  qualifiedName: id,
  range: { startLine: start, startChar: 2, endLine: end, endChar: 1 },
  metrics: { cyclomatic: 4, cognitive, nesting: 2, sloc: end - start + 1, params: 1 },
  risk: 50,
  band: bandOf(50),
  complexity: 0.5,
  reasons: [],
  increments: [
    { line: start + 2, points: 1, reason: "if" },
    { line: start + 4, points: 3, reason: "if", nesting: 2 },
    { line: start + 4, points: 1, reason: "&& sequence" },
    { line: end + 5, points: 9, reason: "outside" },
  ],
});

const changed = (id: string, verdict: ChangedFunction["verdict"], start: number, extra: Partial<ChangedFunction> = {}): ChangedFunction => ({
  id,
  path: "src/a.ts",
  name: id,
  qualifiedName: id,
  range: { startLine: start, startChar: 0, endLine: start + 9, endChar: 1 },
  status: "new",
  verdict,
  reasons: verdict === "pass" ? [] : ["Cognitive complexity 30, over the limit of 25"],
  metrics: { cyclomatic: 1, cognitive: 30, nesting: 1, sloc: 10, params: 0 },
  increments: [],
  ...extra,
});

const report: Report = {
  schema: 1,
  maintainableVersion: "0.0.1",
  root: "/p",
  generatedAt: "2026-12-17T00:00:00Z",
  git: { available: true, windowDays: 90, commitsScanned: 3, shallow: false, functionChurn: "blame" },
  summary: { health: 72, files: 1, functions: 4, sloc: 80, hot: 0, critical: 0, skipped: 0, bands: { cool: 0, warm: 4, hot: 0, critical: 0 } },
  folders: [],
  files: [{ path: "src/a.ts", lang: "typescript", sloc: 80, risk: 50, band: "warm", functions: [fn("busy", 20, 0, 10), fn("calm", 3, 12, 20), fn("fresh", 40, 22, 31), fn("ok", 40, 40, 49)] }],
  skipped: [],
  errors: [],
  changes: {
    base: "HEAD",
    summary: { refactor: 1, review: 0, pass: 1, files: 1 },
    functions: [changed("fresh", "refactor", 22, { similarTo: { id: "busy", path: "src/a.ts", name: "busy", similarity: 0.9 } }), changed("ok", "pass", 40)],
  },
};

test("hot spots: most points first, one line each, nested functions left out", () => {
  assert.deepEqual(hotSpots(fn("f", 5, 0, 10)), [
    { line: 4, text: "+3 if (nested 2), +1 && sequence" },
    { line: 2, text: "+1 if" },
  ]);
});

test("findings: verdicts for changes, the complexity limit for the rest", () => {
  const all = findings(new ReportIndex(report), 15, "all").get("src/a.ts") ?? [];
  assert.deepEqual(
    all.map((f) => [f.id, f.kind]),
    [
      ["busy", "complexity"],
      ["fresh", "refactor"],
    ],
  );
  assert.equal(all[0].message, "busy: cognitive complexity 20 (limit 15), cyclomatic 4, 11 lines of code");
  assert.equal(all[1].message, "fresh: needs a refactor. Cognitive complexity 30, over the limit of 25");
  assert.deepEqual(all[1].copyOf, { path: "src/a.ts", line: 0, name: "busy" });

  const changesOnly = findings(new ReportIndex(report), 15, "changes").get("src/a.ts") ?? [];
  assert.deepEqual(
    changesOnly.map((f) => f.id),
    ["fresh"],
  );
  assert.equal(findings(new ReportIndex(report), 15, "off").size, 0);
  assert.equal(findings(new ReportIndex(report), 50, "all").get("src/a.ts")?.length, 1);
});

test("fix prompt names the function, the reasons and the lines, 1-based", () => {
  const [busy] = findings(new ReportIndex(report), 15, "all").get("src/a.ts") ?? [];
  const prompt = fixPrompt("src/a.ts", busy);
  assert.match(prompt, /^Refactor `busy` in src\/a.ts \(lines 1 to 11\)/);
  assert.match(prompt, /- Cognitive complexity 20, over the limit of 15/);
  assert.match(prompt, /- line 5: \+3 if \(nested 2\), \+1 && sequence/);
  assert.match(prompt, /Keep the behaviour exactly the same/);
});

test("fix prompt suggests where to split when the report has a split", () => {
  const [busy] = findings(new ReportIndex(report), 15, "all").get("src/a.ts") ?? [];
  const prompt = fixPrompt("src/a.ts", { ...busy, split: { startLine: 3, endLine: 8, label: "for", moved: 12, extracted: 8, left: 8 } });
  assert.match(prompt, /- A good first step: move lines 4 to 9 \(the `for` block\) into a well-named helper\. It holds 12 of the complexity points\./);
});

test("end-of-line text and severity for the editor", () => {
  assert.equal(inlineMessage("refactor", "Walker.walk: Refactor. Cognitive complexity 31"), "Refactor. Cognitive complexity 31");
  assert.equal(inlineMessage("security", "Secrets: a key in the code"), "Secrets: a key in the code");
  assert.equal(inlineMessage("review", `f: ${"x".repeat(200)}`).length, 90);
  assert.equal(loudnessOf("refactor", true), "refactor");
  assert.equal(loudnessOf("complexity", true), "review");
  assert.equal(loudnessOf("security", true), "review");
  assert.equal(loudnessOf("untested", false), "note");
});

test("top findings: refactors, then reviews, then the rest, top to bottom", async () => {
  const { topFindings } = await import("../src/findings.ts");
  const f = (id: string, kind: "refactor" | "review" | "complexity", line: number) => ({ id, kind, line }) as unknown as Parameters<typeof topFindings>[0][number];
  const picked = topFindings([f("c", "complexity", 1), f("r2", "review", 9), f("x", "refactor", 30), f("r1", "review", 5)]);
  assert.deepEqual(
    picked.map((p) => p.id),
    ["x", "r1", "r2"],
  );
});
