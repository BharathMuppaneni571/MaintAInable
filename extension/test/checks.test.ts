import { test } from "node:test";
import assert from "node:assert/strict";
import { CHECKS, enabledChecks, ignoreComment, issueCounts, visibleIssues, withEnabledIssues } from "../src/checks.ts";
import { ReportIndex, analyzeArgs } from "../src/model.ts";
import type { Issue, Report } from "../src/report.ts";

const issue = (kind: Issue["kind"], path: string, line: number, severity: Issue["severity"] = "warning"): Issue => ({ kind, severity, path, line, message: `${kind} at ${line}` });

const report: Report = {
  schema: 1,
  maintainableVersion: "0.0.1",
  root: "/p",
  generatedAt: "2026-12-17T00:00:00Z",
  git: { available: false, windowDays: 90, commitsScanned: 0, shallow: false, functionChurn: "none" },
  summary: { health: 90, files: 1, functions: 0, sloc: 10, hot: 0, critical: 0, skipped: 0, bands: { cool: 0, warm: 0, hot: 0, critical: 0 } },
  folders: [],
  files: [{ path: "src/a.ts", lang: "typescript", sloc: 10, risk: 0, band: "cool", functions: [] }],
  skipped: [],
  errors: [],
  issues: [issue("dead-code", "src/a.ts", 9, "info"), issue("security", "src/a.ts", 3), issue("imports", "src/a.ts", 9), issue("dependencies", "package.json", 4, "info")],
};

test("every check has a distinct setting", () => {
  assert.equal(new Set(CHECKS.map((c) => c.setting)).size, CHECKS.length);
});

test("checks are on unless switched off", () => {
  const on = enabledChecks((s) => (s === "security" ? false : undefined));
  assert.equal(on.has("security"), false);
  assert.equal(on.has("imports"), true);
  assert.equal(on.size, CHECKS.length - 1);
});

test("visible issues follow the settings and sort warnings first on a line", () => {
  const index = new ReportIndex(report);
  const all = visibleIssues(index, enabledChecks(() => true));
  assert.deepEqual(all.get("src/a.ts")!.map((i) => `${i.kind}@${i.line}`), ["security@3", "imports@9", "dead-code@9"]);
  const some = visibleIssues(index, new Set(["dependencies"]));
  assert.equal(some.has("src/a.ts"), false);
  assert.equal(some.get("package.json")!.length, 1);
});

test("counts by kind keep the CHECKS order", () => {
  const counts = issueCounts(report.issues!);
  assert.deepEqual(counts.map((c) => [c.info.kind, c.warnings, c.notes]), [
    ["security", 1, 0],
    ["imports", 1, 0],
    ["dead-code", 0, 1],
    ["dependencies", 0, 1],
  ]);
});

test("ignore comments use the file's comment style", () => {
  assert.equal(ignoreComment("python", "    ", "generated"), "    # maintainable-ignore: generated\n");
  assert.equal(ignoreComment("typescript", "\t"), "\t// maintainable-ignore: reason\n");
  assert.equal(ignoreComment("ruby", "  "), "  # maintainable-ignore: reason\n");
});

test("the dashboard gets only switched-on issues", () => {
  const r = withEnabledIssues(report, new Set(["security"]));
  assert.deepEqual(r.issues!.map((i) => i.kind), ["security"]);
  assert.equal(report.issues!.length, 4);
});

test("a chosen preset reaches the command line", () => {
  const base = { root: "/p", compareTo: "", historyDays: 90, cacheDir: "/c" };
  assert.ok(analyzeArgs({ ...base, preset: "strict" }).join(" ").includes("--preset strict"));
  assert.ok(!analyzeArgs({ ...base, preset: "fromConfig" }).includes("--preset"));
});

test("every check has a setting, and the analyzer's kinds all have a check", async () => {
  const { readFileSync } = await import("node:fs");
  const settings = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).contributes.configuration.properties;
  for (const c of CHECKS) assert.equal(settings[`maintainable.checks.${c.setting}`]?.type, "boolean", c.setting);
  const rust = readFileSync(new URL("../../crates/maintainable-core/src/report.rs", import.meta.url), "utf8");
  const variants = rust.match(/pub enum IssueKind \{([^}]*)\}/)![1].match(/\w+/g)!;
  const kebab = variants.map((v) => v.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase());
  assert.deepEqual(CHECKS.map((c) => c.kind).sort(), kebab.sort());
});
