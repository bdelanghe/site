import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { render, SNAPSHOT, PROFILE } from "./resume-from-facto.mjs";

const snapshot = JSON.parse(readFileSync(SNAPSHOT, "utf8"));
const committed = readFileSync(PROFILE, "utf8");
const clone = () => JSON.parse(committed);

test("the committed profile is byte-identical to what the snapshot generates", () => {
  const { text, errors } = render(snapshot, clone());
  assert.deepEqual(errors, []);
  assert.equal(text, committed);
});

test("a hand edit to withheld text is refused", () => {
  const legacy = clone();
  legacy.work[1].highlights[0] += " (edited)";
  const { errors } = render(snapshot, legacy);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^work\.1\.highlights\.0: committed text is not the withheld text/);
});

test("deleting withheld text is refused", () => {
  const legacy = clone();
  delete legacy.basics.summary;
  const { errors } = render(snapshot, legacy);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^basics\.summary: withheld text is missing/);
});

test("a hand edit to a fact does not survive generation", () => {
  const legacy = clone();
  legacy.work[0].startDate = "2019-01";
  const { text, errors } = render(snapshot, legacy);
  assert.deepEqual(errors, []);
  assert.equal(text, committed);
});

test("an added highlight does not survive generation", () => {
  const legacy = clone();
  legacy.work[0].highlights.push("added by hand");
  const { text } = render(snapshot, legacy);
  assert.equal(text, committed);
});

test("a snapshot slot signed by Bobby renders its value and leaves the withheld set", () => {
  const signed = structuredClone(snapshot);
  const slot = signed.vertices.find((v) => v.iri.endsWith("/resume/basics.summary"));
  Object.assign(slot.props, { authorKind: "bobby", signedBy: "test", sigRef: "test", value: "SIGNED" });
  const { resume, withheld, errors } = render(signed, clone());
  assert.deepEqual(errors, []);
  assert.equal(resume.basics.summary, "SIGNED");
  assert.ok(!withheld.includes("basics.summary"));
  assert.deepEqual(resume.meta.withheld.fields, ["basics.headline", "work[].summary", "work[].highlights", "projects[].description"]);
});
