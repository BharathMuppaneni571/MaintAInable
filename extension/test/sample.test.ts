import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Report } from "../src/report.ts";
import { SUPPORTED_SCHEMA } from "../src/report.ts";
import { headline } from "../webview/data.ts";

// The sample the dashboard shows before a first analysis ships in the package.
const sample = JSON.parse(readFileSync(new URL("../media/sample-report.json", import.meta.url), "utf8")) as Report;

test("the sample report is a made-up project with each verdict in it", () => {
  assert.equal(sample.schema, SUPPORTED_SCHEMA);
  assert.equal(sample.root, "sample-shop");
  assert.ok(sample.files.length >= 3);
  const verdicts = new Set(sample.changes?.functions.map((c) => c.verdict));
  assert.deepEqual([...verdicts].sort(), ["pass", "refactor", "review"]);
  assert.match(headline(sample), /changed functions? needs? a look\./);
});

test("the sample holds no paths from the machine that made it", () => {
  const text = JSON.stringify(sample);
  assert.doesNotMatch(text, /\/home\/|\/tmp\/|\/Users\/|[A-Z]:\\\\/);
});

test("the sample shows outcome measures, with an AI-marked group to compare", () => {
  const i = sample.insights;
  assert.ok(i, "insights");
  assert.ok(i.rewrite && i.rewrite.lines > 0);
  assert.deepEqual(i.assisted?.assistants, ["Copilot"]);
  assert.ok((i.assisted?.ai.commits ?? 0) > 0 && (i.assisted?.unmarked.commits ?? 0) > 0);
  assert.ok(i.cost && i.cost.top.length > 0);
});
