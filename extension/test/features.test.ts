import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ReportIndex } from "../src/model.ts";
import type { ChangedFunction, Report } from "../src/report.ts";
import { editSummary, editSummaryText } from "../src/edits.ts";
import { commitCheck, commitCheckTitle, parseStaged } from "../src/commitCheck.ts";
import { addMarks, marksOf, parseMarks, recap } from "../src/recap.ts";
import { changesAnswer, findFunction, healthAnswer, modelContext, whyAnswer } from "../src/chatAnswers.ts";
import type { Snapshot } from "../src/history.ts";

const sample = JSON.parse(readFileSync(new URL("../media/sample-report.json", import.meta.url), "utf8")) as Report;

function withChanges(changes: Partial<ChangedFunction>[]): Report {
  const base = sample.changes!.functions[0];
  return { ...sample, changes: { ...sample.changes!, functions: changes.map((c, i) => ({ ...base, id: `f${i}`, path: "src/x.ts", ...c })) } };
}

test("edit summary: a big edit at once gets one line, small edits none", () => {
  const before = new ReportIndex(withChanges([{ verdict: "pass", changedLines: 2 }]));
  const after = new ReportIndex(
    withChanges([
      { verdict: "refactor", changedLines: 30 },
      { verdict: "review", changedLines: 12 },
      { verdict: "review", changedLines: 5 },
      { verdict: "pass", changedLines: 4 },
    ]),
  );
  const s = editSummary(before, after)!;
  assert.equal(editSummaryText(s), "That edit changed 4 functions: 1 Refactor, 2 Review.");
  assert.equal(s.worst?.id, "f0");
  assert.equal(editSummary(after, after), undefined, "nothing new landed");
  assert.equal(editSummary(undefined, after), undefined, "no earlier report to compare with");
});

test("commit check: verdicts only for staged files", () => {
  const r = withChanges([{ verdict: "refactor" }, { verdict: "review", path: "src/y.ts" }, { verdict: "pass" }]);
  const c = commitCheck(r, parseStaged("src/x.ts\0README.md\0"))!;
  assert.equal(c.refactor.length, 1);
  assert.equal(c.review.length, 0);
  assert.equal(commitCheckTitle(c), "1 Refactor in staged files");
  assert.equal(commitCheckTitle(commitCheck(r, [])), "Nothing staged");
  assert.equal(commitCheckTitle(commitCheck(r, ["src/z.ts"])), "No functions changed in staged files");
  assert.equal(commitCheckTitle(undefined), "Analyze the project to check staged changes");
});

test("weekly recap: health and functions against a week ago", () => {
  const now = Date.parse(sample.generatedAt);
  const old = marksOf(sample);
  const [first] = Object.keys(old.fns);
  old.fns[first] = [old.fns[first][0] + 20, old.fns[first][1]];
  old.at = new Date(now - 8 * 86_400_000).toISOString();
  const marks = addMarks(addMarks([], old), marksOf(sample));
  assert.equal(marks.length, 2);
  assert.deepEqual(parseMarks(JSON.stringify(marks)).length, 2);
  const history: Snapshot[] = [
    { at: old.at, health: sample.summary.health - 3, hot: 1, critical: 0, functions: 10, sloc: 100 },
    { at: sample.generatedAt, health: sample.summary.health, hot: sample.summary.hot, critical: sample.summary.critical, functions: sample.summary.functions, sloc: sample.summary.sloc },
  ];
  const text = recap(sample, history, marks, "shop", now);
  assert.match(text, /^# MaintAInable weekly recap: shop/);
  assert.match(text, new RegExp(`Health is \\*\\*${sample.summary.health}\\*\\* of 100, up 3 since`));
  assert.match(text, /## Got easier to maintain \(1\)/);
  assert.match(text, /Nothing was sent anywhere/);
  assert.doesNotMatch(text, /less than a week/);
});

test("chat answers come from the local report", () => {
  const index = new ReportIndex(sample);
  assert.match(healthAnswer(index), /^\*\*Health \d+ of 100\*\*/);
  assert.match(changesAnswer(index), /Refactor, \d+ Review/);
  const hit = findFunction(index, "discountFor")!;
  assert.equal(hit.fn.name, "discountFor");
  assert.match(whyAnswer(index, "discountFor"), /A good first step: move lines/);
  assert.match(whyAnswer(index, "noSuchThing"), /couldn't find/);
  assert.doesNotMatch(modelContext(index), /function \w+\(/, "no code goes to the model");
});
