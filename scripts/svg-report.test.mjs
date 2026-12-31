// node --test scripts/svg-report.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { report, literalIn } from "./svg-report.mjs";

const fx = (d) => fileURLToPath(new URL(`./fixtures/svg-report/${d}`, import.meta.url));

test("literalIn: tokens and keywords pass, colors are literal", () => {
  for (const v of ["currentColor", "none", "var(--ink)", "context-stroke", "url(#g)"]) assert.equal(literalIn(v), null, v);
  assert.equal(literalIn("#16221C"), "#16221c");
  assert.equal(literalIn("rgb(1,2,3)"), "rgb()");
  assert.equal(literalIn("red"), "red");
  assert.equal(literalIn("var(--x, #fff)"), "#fff");
});

test("bad fixture: every raw usage and literal paint is listed", () => {
  const r = report(fx("bad"));
  const hows = r.files.flatMap((f) => f.usages.map((u) => u.how)).sort();
  assert.deepEqual(hows, ["<img src=*.svg>", "<object data=*.svg>", "background-image: url(*.svg)", "inline <svg>", "served .svg"]);
  assert.equal(r.counts.isolated, 3);
  assert.equal(r.counts.literalPaint, 3); // fill="#16221C", style stroke: red, <style> fill: rgb()
  assert.equal(r.counts.varAttr, 1); // fill="var(--ink)"
});

test("good fixture: inline currentColor, <use> and a mask bind; nothing literal", () => {
  const r = report(fx("good"));
  const all = r.files.flatMap((f) => f.usages);
  assert.ok(all.every((u) => u.binds === true), JSON.stringify(all.map((u) => [u.how, u.binds])));
  assert.equal(r.counts.isolated, 0);
  assert.equal(r.counts.literalPaint, 0);
  assert.equal(r.counts.varAttr, 0);
});
