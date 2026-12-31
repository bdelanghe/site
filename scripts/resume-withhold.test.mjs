// meta.withheld.except: a signed string is released one entry at a time, bound to its
// sha256 and a sigRef. Anything else stays withheld. Fixtures are placeholders, not copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  RESUME_WITHHELD_DEFAULT, PRESENTATION_WITHHELD_DEFAULT, withheldKeys, withholdPresentation, keysAt, isWithheldPath,
} from "./resume-withhold.mjs";

const h = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const doc = (except) => ({
  basics: { name: "N", headline: "H", summary: "S" },
  work: [{ name: "A", highlights: ["a1"] }, { name: "B", highlights: ["b1", "b2"] }],
  projects: [{ name: "P", description: "D" }],
  meta: { withheld: { except } },
});
const sig = "chitin:intent/test";

test("no except: the whole class stays withheld", () => {
  const k = withheldKeys(doc([]));
  assert.ok(k.basics.includes("summary"));
  assert.ok(keysAt(k, "work", 0).includes("highlights"));
  assert.ok(keysAt(k, "work", 1).includes("highlights"));
});

test("a matching entry releases only its path", () => {
  const d = doc([]);
  d.meta.withheld.except = [
    { path: "basics.summary", sha256: h("S"), sigRef: sig },
    { path: "work[1].highlights", sha256: h(["b1", "b2"]), sigRef: sig },
  ];
  const k = withheldKeys(d);
  assert.ok(!k.basics.includes("summary"));
  assert.ok(k.basics.includes("headline"));
  assert.ok(!keysAt(k, "work", 1).includes("highlights"));
  assert.ok(keysAt(k, "work", 0).includes("highlights"));
  assert.ok(keysAt(k, "work", 1).includes("summary"));
  assert.equal(isWithheldPath(d, "$.work[1].highlights[0]"), false);
  assert.equal(isWithheldPath(d, "$.work[0].highlights[0]"), true);
  assert.equal(isWithheldPath(d, "$.basics.summary"), false);
  assert.equal(isWithheldPath(d, "$.basics.headline"), true);
});

test("an edited value is withheld again", () => {
  const d = doc([{ path: "work[1].highlights", sha256: h(["b1", "b2"]), sigRef: sig }]);
  d.work[1].highlights[0] = "b1 edited";
  assert.ok(keysAt(withheldKeys(d), "work", 1).includes("highlights"));
});

test("a reorder that moves another entry to the index is withheld", () => {
  const d = doc([{ path: "work[1].highlights", sha256: h(["b1", "b2"]), sigRef: sig }]);
  d.work.reverse();
  const k = withheldKeys(d);
  assert.ok(keysAt(k, "work", 0).includes("highlights"));
  assert.ok(keysAt(k, "work", 1).includes("highlights"));
});

test("an entry without a sigRef throws", () => {
  assert.throws(() => withheldKeys(doc([{ path: "basics.summary", sha256: h("S") }])), /unsupported entry/);
  assert.throws(() => withheldKeys(doc([{ path: "basics.summary", sha256: h("S"), sigRef: "" }])), /unsupported entry/);
});

test("a malformed path throws", () => {
  assert.throws(() => withheldKeys(doc([{ path: "work[].highlights", sha256: h("x"), sigRef: sig }])), /unsupported entry/);
});

test("no marker: the default lists apply", () => {
  assert.deepEqual(withheldKeys({}).basics, ["headline", "summary"]);
  assert.equal(withholdPresentation({ deck: "D" }).deck, undefined);
});

test("an explicit empty list withholds nothing", () => {
  const { basics, work, projects } = withheldKeys({ meta: { withheld: { fields: [] } } });
  assert.deepEqual({ basics, work, projects }, { basics: [], work: [], projects: [] });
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
