import { test } from "node:test";
import assert from "node:assert/strict";
import { NOT_PAUSED, isPaused, pauseDescription, pausedEverywhere, tidy } from "../src/pausing.ts";

const clock = (ms: number) => `T${ms}`;

test("nothing is paused by default", () => {
  assert.equal(isPaused(NOT_PAUSED, 0), false);
  assert.equal(isPaused(NOT_PAUSED, 0, "/a.ts"), false);
  assert.equal(pauseDescription(NOT_PAUSED, 0, clock), undefined);
});

test("the setting pauses everything until resumed", () => {
  const s = { setting: true, files: [] };
  assert.equal(pausedEverywhere(s, 0), true);
  assert.equal(isPaused(s, 0, "/a.ts"), true);
  assert.equal(pauseDescription(s, 0, clock), "Paused until you resume it.");
});

test("a timed pause ends on its own", () => {
  const s = { setting: false, until: 100, files: [] };
  assert.equal(isPaused(s, 99), true);
  assert.equal(pauseDescription(s, 99, clock), "Paused until T100.");
  assert.equal(isPaused(s, 100), false);
  assert.equal(tidy(s, 100).until, undefined);
  assert.equal(tidy(s, 99).until, 100);
});

test("a paused file stays paused alone", () => {
  const s = { setting: false, files: ["/p/a.ts", "C:\\P\\b.ts"] };
  assert.equal(pausedEverywhere(s, 0), false);
  assert.equal(isPaused(s, 0), false);
  assert.equal(isPaused(s, 0, "/p/a.ts"), true);
  assert.equal(isPaused(s, 0, "/p/c.ts"), false);
  assert.equal(isPaused(s, 0, "c:\\p\\B.ts"), true, "Windows paths ignore case");
  assert.equal(pauseDescription(s, 0, clock), "Paused for 2 files.");
});
