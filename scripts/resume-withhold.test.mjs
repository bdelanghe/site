import assert from "node:assert/strict";
import test from "node:test";
import {
  RESUME_WITHHELD_DEFAULT, PRESENTATION_WITHHELD_DEFAULT, withheldKeys, withholdPresentation,
} from "./resume-withhold.mjs";

test("no marker: the default lists apply", () => {
  assert.deepEqual(withheldKeys({}).basics, ["headline", "summary"]);
  assert.equal(withholdPresentation({ deck: "D" }).deck, undefined);
});

test("an explicit empty list withholds nothing", () => {
  assert.deepEqual(withheldKeys({ meta: { withheld: { fields: [] } } }), { basics: [], work: [], projects: [] });
});

test("fields present but not an array is refused", () => {
  for (const fields of ["", "basics.summary", { a: 1 }, 0]) {
    assert.throws(() => withheldKeys({ meta: { withheld: { fields } } }), /must be an array/);
    assert.throws(() => withholdPresentation({ meta: { withheld: { fields } } }), /must be an array/);
  }
});

test("a list path without [] is refused", () => {
  assert.throws(() => withheldKeys({ meta: { withheld: { fields: ["work.summary"] } } }), /unsupported path/);
});

test("the default lists are frozen", () => {
  assert.ok(Object.isFrozen(RESUME_WITHHELD_DEFAULT));
  assert.ok(Object.isFrozen(PRESENTATION_WITHHELD_DEFAULT));
});
