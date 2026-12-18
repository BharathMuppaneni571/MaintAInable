import { test } from "node:test";
import assert from "node:assert/strict";
import { aboutMinutes, assistedTile, knowledgeLabel, readingLabel, rewriteTone, tiles } from "../src/insights.ts";
import { partnersOf } from "../src/coupling.ts";
import type { Insights } from "../src/report.ts";

const group = { commits: 0, linesAdded: 0, functions: 0, refactor: 0, madeUpImports: 0 };

test("times read as rough minutes", () => {
  assert.equal(aboutMinutes(20), "under a minute");
  assert.equal(aboutMinutes(150), "about 3 min");
  assert.equal(aboutMinutes(3600), "about 1 h");
  assert.equal(aboutMinutes(5400), "about 1 h 30 min");
  assert.equal(readingLabel(240), "about 4 min to read (estimate)");
  assert.equal(readingLabel(undefined), undefined);
});

test("knowledge is counts only", () => {
  assert.equal(knowledgeLabel({ authors: 1, lastChangedDays: 12 }), "1 person in two years, last 12 days ago.");
  assert.equal(knowledgeLabel({ authors: 3, lastChangedDays: 0 }), "3 people in two years, last today.");
  assert.equal(knowledgeLabel({ authors: 0, lastChangedDays: 900 }), "nobody in the last two years.");
});

test("rewrite rate tones", () => {
  assert.equal(rewriteTone(0.05), "good");
  assert.equal(rewriteTone(0.2), "warn");
  assert.equal(rewriteTone(0.4), "bad");
});

test("unmarked commits are never called human", () => {
  const none = assistedTile({ assistants: [], ai: group, unmarked: { ...group, commits: 6 } })!;
  assert.equal(none.value, "None");
  const some = assistedTile({
    assistants: ["Claude"],
    ai: { ...group, commits: 2, functions: 4, refactor: 1, rewrite: { lines: 40, rewritten: 20, rate: 0.5, days: 14 } },
    unmarked: { ...group, commits: 8, functions: 10, refactor: 1, rewrite: { lines: 100, rewritten: 10, rate: 0.1, days: 14 } },
  })!;
  assert.match(some.detail, /unknown, not necessarily human/);
  assert.doesNotMatch(some.detail, /written by (a )?(person|human)/i);
  assert.equal(some.tone, "warn");
  assert.equal(assistedTile({ assistants: [], ai: group, unmarked: group }), undefined);
});

test("tiles show only the measures that are there, and estimates say so", () => {
  assert.deepEqual(tiles(undefined), []);
  const insights: Insights = {
    rewrite: { lines: 100, rewritten: 12, rate: 0.12, days: 14 },
    tests: { changed: 4, testChanged: 1, testUnchanged: 1, noTest: 2 },
    review: { minutes: 12, lines: 80, top: [] },
    cost: { total: 0, top: [] },
    hiddenCoupling: 2,
    drifted: [],
  };
  const got = tiles(insights);
  assert.deepEqual(
    got.map((t) => t.id),
    ["rewrite", "tests", "review", "hidden"],
  );
  assert.equal(got.find((t) => t.id === "tests")!.value, "3 of 4");
  assert.equal(got.find((t) => t.id === "tests")!.tone, "bad");
  assert.equal(got.find((t) => t.id === "review")!.estimate, true);
  for (const t of got) assert.doesNotMatch(t.detail + t.label, /[A-Z][a-z]+ [A-Z][a-z]+ (wrote|owns)/);
});

test("hidden coupling travels with the partner", () => {
  const coupling = [
    { a: "a.ts", b: "b.ts", shared: 5, degree: 70, hidden: true },
    { a: "a.ts", b: "c.ts", shared: 3, degree: 60 },
  ];
  assert.deepEqual(partnersOf(coupling, "a.ts"), [
    { path: "b.ts", shared: 5, degree: 70, hidden: true },
    { path: "c.ts", shared: 3, degree: 60 },
  ]);
});
