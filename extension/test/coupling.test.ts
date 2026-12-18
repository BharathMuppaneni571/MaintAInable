import { test } from "node:test";
import assert from "node:assert/strict";
import { missingPartners, partnersOf } from "../src/coupling.ts";

const coupling = [
  { a: "src/a.ts", b: "src/b.ts", shared: 9, degree: 80 },
  { a: "src/a.ts", b: "src/c.ts", shared: 4, degree: 30 },
  { a: "src/b.ts", b: "src/d.ts", shared: 5, degree: 60 },
];

test("partners of a file, from either side of the pair", () => {
  assert.deepEqual(partnersOf(coupling, "src/b.ts").map((p) => p.path), ["src/a.ts", "src/d.ts"]);
  assert.deepEqual(partnersOf(coupling, "src/c.ts"), [{ path: "src/a.ts", shared: 4, degree: 30 }]);
  assert.deepEqual(partnersOf(undefined, "src/a.ts"), []);
  assert.equal(partnersOf(coupling, "src/a.ts", 1).length, 1);
});

test("strong partners left out of a change", () => {
  // a changed: b usually goes with it (80%), c only sometimes (30%), so only b.
  assert.deepEqual(missingPartners(coupling, ["src/a.ts"]), [{ path: "src/b.ts", with: "src/a.ts", shared: 9, degree: 80 }]);
  // a and b changed: d goes with b.
  assert.deepEqual(missingPartners(coupling, ["src/a.ts", "src/b.ts"]).map((m) => m.path), ["src/d.ts"]);
  assert.deepEqual(missingPartners(coupling, ["src/x.ts"]), []);
});
