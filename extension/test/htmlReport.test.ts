import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { escapeHtml, renderHtmlReport } from "../src/htmlReport.ts";
import type { Report } from "../src/report.ts";

const fn = (id: string, risk: number) => ({
  id,
  name: id,
  qualifiedName: id,
  range: { startLine: 4, startChar: 0, endLine: 9, endChar: 1 },
  metrics: { cyclomatic: 3, cognitive: 12, nesting: 2, sloc: 6, params: 1 },
  risk,
  band: risk >= 80 ? ("critical" as const) : ("hot" as const),
  complexity: 0.5,
  reasons: ["Deep nesting <4 levels>"],
  increments: [],
});

const report: Report = {
  schema: 1,
  maintainableVersion: "0.0.1",
  root: "/work/<my app>",
  generatedAt: "2026-12-17T00:00:00Z",
  git: { available: true, windowDays: 90, commitsScanned: 12, shallow: false, functionChurn: "blame" },
  summary: { health: 64, files: 1, functions: 2, sloc: 30, hot: 1, critical: 1, skipped: 0, bands: { cool: 0, warm: 0, hot: 1, critical: 1 } },
  folders: [],
  files: [{ path: "src/a.ts", lang: "typescript", sloc: 30, risk: 85, band: "critical", functions: [fn("parse<T>", 85), fn("walk", 70)] }],
  skipped: [],
  errors: [],
  issues: [{ kind: "security", severity: "warning", path: "src/a.ts", line: 2, message: "A key `<script>alert(1)</script>` is in the code." }],
  coupling: [{ a: "src/a.ts", b: "src/b.ts", shared: 4, degree: 80 }],
};

test("escapes everything that came from the code", () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  const html = renderHtmlReport(report);
  assert.ok(!html.includes("<script"), "no scripts, even from report text");
  assert.ok(html.includes("parse&lt;T&gt;"));
  assert.ok(html.includes("&lt;my app&gt;"));
});

test("works offline: nothing loads from anywhere", () => {
  const html = renderHtmlReport(report, [
    { at: "2026-12-01T00:00:00Z", health: 60, hot: 1, critical: 1, functions: 2, sloc: 30 },
    { at: "2026-12-17T00:00:00Z", health: 64, hot: 1, critical: 1, functions: 2, sloc: 30 },
  ]);
  assert.ok(!/(src|href)=["']?https?:/i.test(html));
  assert.ok(!/@import|url\(/i.test(html));
  assert.ok(html.includes("default-src 'none'"));
  for (const heading of ["Risk across functions", "Health over time", "Riskiest functions", "Riskiest files", "Other checks", "Files that change together"]) assert.ok(html.includes(`<h2>${heading}</h2>`), heading);
});

test("leaves out the chart until there are two points", () => {
  assert.ok(!renderHtmlReport(report).includes("Health over time"));
});

test("renders a real analyzer report", { skip: !process.env.MAINTAINABLE_REPORT && "set MAINTAINABLE_REPORT to a report file" }, () => {
  const real = JSON.parse(readFileSync(process.env.MAINTAINABLE_REPORT!, "utf8")) as Report;
  assert.ok(renderHtmlReport(real).length > 1000);
});
