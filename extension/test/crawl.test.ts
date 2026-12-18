import { test } from "node:test";
import assert from "node:assert/strict";
import { FRAME_MS, LIFT_FRAMES, POP_FRAMES, SNIFF_FRAMES, motionReduced, phaseAfter, planCrawl } from "../src/crawl.ts";

test("a found line pops, lifts back down, then settles; an unfound one stays hidden", () => {
  assert.equal(phaseAfter(undefined), "hidden");
  assert.equal(phaseAfter(0), "pop");
  assert.equal(phaseAfter(POP_FRAMES), "lift");
  assert.equal(phaseAfter(POP_FRAMES + LIFT_FRAMES), "settled");
});

test("the creature visits every target in order, sniffs, and leaves past the bottom", () => {
  const plan = planCrawl(10, 50, [{ y: 40, x: 6 }, { y: 20, x: 4 }], 2000);
  const a = plan.arrivals.get(20)!;
  const b = plan.arrivals.get(40)!;
  assert.ok(a > 0 && b > a, "top target first");
  for (const at of [a, b]) {
    assert.equal(plan.poses[at].line, at === a ? 20 : 40);
    assert.equal(plan.poses[at + SNIFF_FRAMES - 1].line, plan.poses[at].line, "stays put while sniffing");
  }
  assert.ok(plan.poses.at(-1)!.line > 50, "walks off the bottom");
  const frames = plan.poses.length;
  assert.ok(frames >= 2000 / FRAME_MS && frames <= 2000 / FRAME_MS + 2 * SNIFF_FRAMES + 6, `${frames} frames`);
});

test("poses stay on the grid the decorations use", () => {
  for (const p of planCrawl(0, 30, [{ y: 12, x: 8 }], 1000).poses) {
    assert.ok([0, 0.25, 0.5, 0.75].includes(p.frac));
    assert.equal(p.deg % 15, 0);
    assert.ok(p.deg >= 0 && p.deg < 360 && p.x >= 0);
  }
});

test("motion follows workbench.reduceMotion, with auto read from screen reader mode", () => {
  assert.equal(motionReduced("on", "off"), true);
  assert.equal(motionReduced("off", "on"), false);
  assert.equal(motionReduced("auto", "on"), true);
  assert.equal(motionReduced("auto", "auto"), false);
  assert.equal(motionReduced(undefined, undefined), false);
});
