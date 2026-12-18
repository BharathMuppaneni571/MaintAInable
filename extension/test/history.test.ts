import { test } from "node:test";
import assert from "node:assert/strict";
import { addSnapshot, healthChange, parseSnapshots, type Snapshot } from "../src/history.ts";

const snap = (at: string, health: number, head = "abc"): Snapshot => ({ at, health, hot: 0, critical: 0, functions: 1, sloc: 1, head });

test("runs on the same commit and day replace each other", () => {
  let list = addSnapshot([], snap("2026-12-01T09:00:00Z", 70));
  list = addSnapshot(list, snap("2026-12-01T10:00:00Z", 71));
  assert.equal(list.length, 1);
  assert.equal(list[0].health, 71);
  list = addSnapshot(list, snap("2026-12-01T11:00:00Z", 72, "def"));
  list = addSnapshot(list, snap("2026-12-02T09:00:00Z", 73, "def"));
  assert.deepEqual(list.map((s) => s.health), [71, 72, 73]);
});

test("keeps only the newest snapshots", () => {
  let list: Snapshot[] = [];
  for (let d = 1; d <= 9; d++) list = addSnapshot(list, snap(`2026-12-0${d}T09:00:00Z`, d), 5);
  assert.deepEqual(list.map((s) => s.health), [5, 6, 7, 8, 9]);
});

test("change against a week ago, or the first run when history is shorter", () => {
  const list = [snap("2026-12-01T09:00:00Z", 60), snap("2026-12-05T09:00:00Z", 64), snap("2026-12-10T09:00:00Z", 70)];
  assert.deepEqual(healthChange(list, 7), { change: 10, since: "2026-12-01T09:00:00Z" });
  assert.deepEqual(healthChange(list, 3), { change: 6, since: "2026-12-05T09:00:00Z" });
  assert.deepEqual(healthChange(list.slice(1), 30), { change: 6, since: "2026-12-05T09:00:00Z" });
  assert.equal(healthChange(list.slice(0, 1), 7), undefined);
});

test("bad files read as empty", () => {
  assert.deepEqual(parseSnapshots("nope"), []);
  assert.deepEqual(parseSnapshots('[{"at":"x","health":5},{"bad":1}]').length, 1);
});
