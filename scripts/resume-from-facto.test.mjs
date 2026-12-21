import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { render, exportSnapshot, snapshotProps, SNAPSHOT, PROFILE } from "./resume-from-facto.mjs";
import { publicMeta } from "./resume-publish-meta.mjs";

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
  legacy.work[2].highlights[0] += " (edited)";
  const { errors } = render(snapshot, legacy);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^work\.2\.highlights\.0: committed text is not the withheld text/);
});

test("deleting withheld text is refused", () => {
  const legacy = clone();
  delete legacy.basics.headline;
  const { errors } = render(snapshot, legacy);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^basics\.headline: withheld text is missing/);
});

test("a hand edit to a fact does not survive generation", () => {
  const legacy = clone();
  legacy.work[0].startDate = "2019-01";
  const { text, errors } = render(snapshot, legacy);
  assert.deepEqual(errors, []);
  assert.equal(text, committed);
});

test("an added highlight is refused, and does not survive generation", () => {
  const legacy = clone();
  legacy.work[0].highlights.push("added by hand");
  const { text, errors } = render(snapshot, legacy);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^work\.0\.highlights\.\d+: facto has no slot for this text/);
  assert.equal(text, committed);
});

test("a slot deleted in facto fails instead of dropping the text silently", () => {
  const snap = structuredClone(snapshot);
  const gone = "https://idem.is/copy/robertdelanghe.dev/resume/basics.summary";
  snap.vertices = snap.vertices.filter((v) => v.iri !== gone);
  snap.edges = snap.edges.filter(([s, , d]) => s !== gone && d !== gone);
  const { errors } = render(snap, clone());
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^basics\.summary: facto has no slot for this text/);
});

test("an unknown argument errors out and leaves data/profile.json alone", () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("./resume-from-facto.mjs", import.meta.url)), "--chek"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown argument: --chek/);
  assert.equal(readFileSync(PROFILE, "utf8"), committed);
});

test("export carries only signed words and only what the résumé reaches", async () => {
  const P = "https://idem.is/person/x", DOC = "https://idem.is/doc/robertdelanghe.dev/resume.json";
  const v = (iri, labels, props) => ({ id: iri, labels, props: { iri, ...props } });
  const vertices = [
    v(DOC, ["Entity", "Document"], { canonical: "c" }),
    v(P, ["Entity", "Person"], { name: "N", email: "cv@example.test" }),
    v("https://idem.is/person/other", ["Entity", "Person"], { name: "Other", email: "private@example.test" }),
    v("https://idem.is/account/other", ["Entity", "Account"], { url: "u", email: "acct@example.test" }),
    v("https://idem.is/copy/r/draft", ["CopyString"], { page: "robertdelanghe.dev/resume", kind: "prose", value: "agent draft", authorKind: "agent" }),
    v("https://idem.is/copy/r/signed", ["CopyString"], { page: "robertdelanghe.dev/resume", kind: "prose", value: "his words", authorKind: "bobby", signedBy: "b", sigRef: "s" }),
    v("https://idem.is/copy/home/src", ["CopyString"], { page: "robertdelanghe.dev", kind: "prose", value: "home draft", authorKind: "agent" }),
  ];
  const edges = { about: [[DOC, P], ["https://idem.is/copy/r/draft", P], ["https://idem.is/copy/r/signed", P]],
    alsoKnownAs: [["https://idem.is/person/other", "https://idem.is/account/other"]],
    derivedFrom: [["https://idem.is/copy/r/draft", "https://idem.is/copy/home/src"]] };
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const ok = (body) => ({ ok: true, json: async () => body });
    if (url.includes("/vertices")) return ok({ items: vertices, next_cursor: null });
    const label = /\[r:(\w+)\]/.exec(init.body)[1];
    const skip = Number(/SKIP (\d+)/.exec(init.body)[1]);
    return ok({ rows: skip ? [] : (edges[label] ?? []).map(([s, d]) => ({ s, d })), truncated: false });
  };
  try {
    const snap = await exportSnapshot("http://facto.test");
    const by = new Map(snap.vertices.map((x) => [x.iri, x.props]));
    assert.ok(!by.has("https://idem.is/person/other"), "an unreachable Person is not exported");
    assert.ok(!by.has("https://idem.is/account/other"), "an unreachable Account is not exported");
    assert.ok(!("value" in by.get("https://idem.is/copy/r/draft")), "an unsigned résumé draft is not exported");
    assert.ok(!("value" in by.get("https://idem.is/copy/home/src")), "an unsigned derivedFrom source is not exported");
    assert.equal(by.get("https://idem.is/copy/r/signed").value, "his words");
    assert.equal(by.get(P).email, "cv@example.test");
    assert.ok(!/agent draft|home draft|private@|acct@/.test(JSON.stringify(snap)), "no draft text or other email anywhere in the snapshot");
  } finally {
    globalThis.fetch = real;
  }
});

test("a slot derivedFrom a home string renders that string once Bobby signs it", () => {
  const signed = structuredClone(snapshot);
  const slotIri = "https://idem.is/copy/robertdelanghe.dev/resume/basics.headline";
  const source = signed.edges
    .filter(([s, l]) => s === slotIri && l === "derivedFrom")
    .map(([, , d]) => signed.vertices.find((v) => v.iri === d && v.labels.includes("CopyString")))
    .find(Boolean);
  assert.ok(source, "basics.headline is derivedFrom a CopyString carried in the snapshot");
  Object.assign(source.props, { authorKind: "bobby", signedBy: "test", sigRef: "test", value: "SIGNED ONCE" });
  const { resume, withheld, errors } = render(signed, clone());
  assert.deepEqual(errors, []);
  assert.equal(resume.basics.headline, "SIGNED ONCE");
  assert.ok(!withheld.includes("basics.headline"));
});

test("an unsigned derivedFrom source keeps the slot withheld", () => {
  const { resume, withheld } = render(snapshot, clone());
  assert.ok(withheld.includes("basics.headline"));
  assert.equal(resume.basics.headline, clone().basics.headline);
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

test("meta._source is refused at the publish boundary, and the generated profile carries none", () => {
  const { resume } = render(snapshot, clone());
  // The committed, generated profile publishes cleanly.
  assert.deepEqual(Object.keys(publicMeta(resume.meta, "t")).filter((k) => k.startsWith("_")), []);
  assert.doesNotThrow(() => publicMeta(clone().meta, "t"));
  // Re-adding it, by hand or by a generator regression, fails the build.
  assert.throws(() => publicMeta({ ...clone().meta, _source: "notes" }, "t"), /internal notes \(_source\)/);
  assert.throws(() => publicMeta({ ...clone().meta, _worklog: "w" }, "t"), /_worklog/);
});

test("an Account withheld in facto never reaches profile.json (the only source of /resume.json and resume.vc.json)", async () => {
  // build.mjs publishes /resume.json as profile.json (basics.profiles unchanged), gen-identity
  // builds resume.vc.json from that file, and gen-api reads basics.profiles from it: the
  // generated profile is the one place a profile can enter.
  // Render: an Account whose facto props carry the flag, passed through the export's own prop
  // filter (snapshotProps), is dropped. Every flag value but an explicit false holds it.
  for (const flag of [true, "true", 1, null, "no"]) {
    const snap = structuredClone(snapshot);
    const acct = snap.vertices.find((v) => v.labels.includes("Account"));
    acct.props = snapshotProps({ labels: acct.labels, props: { ...acct.props, withheld: flag } });
    assert.equal(acct.props.withheld, flag);
    const { resume, text } = render(snap, clone());
    assert.ok(!resume.basics.profiles.some((p) => p.url === acct.props.url), `withheld: ${JSON.stringify(flag)}`);
    assert.ok(!text.includes(acct.props.url));
  }
  {
    // Only an explicit false releases it.
    const snap = structuredClone(snapshot);
    const acct = snap.vertices.find((v) => v.labels.includes("Account"));
    acct.props = snapshotProps({ labels: acct.labels, props: { ...acct.props, withheld: false } });
    assert.ok(render(snap, clone()).resume.basics.profiles.some((p) => p.url === acct.props.url));
  }
  // Export: a held Account never enters the committed snapshot at all.
  const DOC = "https://idem.is/doc/robertdelanghe.dev/resume.json", P = "https://idem.is/person/x";
  const v = (iri, labels, props) => ({ id: iri, labels, props: { iri, ...props } });
  const vertices = [
    v(DOC, ["Entity", "Document"], {}), v(P, ["Entity", "Person"], { name: "N" }),
    v("https://idem.is/account/shown", ["Account"], { url: "https://shown.test" }),
    v("https://idem.is/account/held", ["Account"], { url: "https://held.test", withheld: true }),
  ];
  const edges = { about: [[DOC, P]], alsoKnownAs: [[P, "https://idem.is/account/shown"], [P, "https://idem.is/account/held"]] };
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const ok = (body) => ({ ok: true, json: async () => body });
    if (url.includes("/vertices")) return ok({ items: vertices, next_cursor: null });
    const label = /\[r:(\w+)\]/.exec(init.body)[1];
    const skip = Number(/SKIP (\d+)/.exec(init.body)[1]);
    return ok({ rows: skip ? [] : (edges[label] ?? []).map(([s, d]) => ({ s, d })), truncated: false });
  };
  try {
    const exported = JSON.stringify(await exportSnapshot("http://facto.test"));
    assert.ok(exported.includes("https://shown.test"));
    assert.ok(!exported.includes("held.test"));
  } finally {
    globalThis.fetch = real;
  }
});
