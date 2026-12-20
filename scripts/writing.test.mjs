// Tests for the writing workflow scripts: draft-check (margin notes) and crosspost (payloads).
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkText, links } from "./draft-check.mjs";
import { stripTwinHeader, absolutize, devtoTags, payloads } from "./crosspost.mjs";

const fm = "---\ntitle: T\ndate: 2026-12-20\ndescription: D\n---\n";

test("a clean draft gets no notes", () => {
  assert.deepEqual(checkText(fm + "Plain words about approvals.\n"), []);
});

test("writing prompts left in the draft are blockers", () => {
  const n = checkText(fm + "TODO(you): what happened first?\n");
  assert.equal(n.length, 1);
  assert.equal(n[0].kind, "prompt");
  assert.equal(n[0].line, 6);
  assert.ok(n[0].blocker);
});

test("private infrastructure shapes are flagged", () => {
  const kinds = (s) => checkText(fm + s).map((n) => n.kind);
  assert.deepEqual(kinds("see host.tail1234.ts.net"), ["private"]);
  assert.deepEqual(kinds("at 100.101.2.3"), ["private"]);
  assert.deepEqual(kinds("in /Users/someone/notes"), ["private"]);
  assert.deepEqual(kinds("ref op://vault/item/field"), ["private"]);
  assert.deepEqual(kinds("10.0.0.1 and 100.200.1.1 are fine"), []);
});

test("Anthropic and OpenAI key shapes are flagged", () => {
  const kinds = (s) => checkText(fm + s).map((n) => n.kind);
  // Assembled at run time so no key-shaped literal sits in the repo for scanners to trip on.
  const body = "x".repeat(24);
  for (const prefix of ["ant-api03", "ant-admin01", "proj", "svcacct"]) {
    assert.deepEqual(kinds(`key: ${["sk", prefix, body].join("-")}`), ["private"], prefix);
  }
  assert.deepEqual(kinds("a task-proj-plan is fine"), []);
});

test("local denylist terms are flagged, case-insensitively, comments ignored", () => {
  const n = checkText(fm + "the Secretname tool\n", ["# comment", "secretname", ""]);
  assert.deepEqual(n.map((x) => x.kind), ["denylist"]);
  assert.equal(checkText(fm + "the # comment here\n", ["# comment"]).length, 0);
});

test("frontmatter: missing fields and long descriptions", () => {
  assert.ok(checkText("no frontmatter\n").some((n) => n.kind === "frontmatter" && n.blocker));
  const long = "---\ntitle: T\ndate: 2026-12-20\ndescription: " + "x".repeat(161) + "\n---\n";
  const n = checkText(long);
  assert.equal(n.length, 1);
  assert.equal(n[0].blocker, false);
});

test("frontmatter checks can be turned off for research notes", () => {
  assert.deepEqual(checkText("# Notes\n", [], { frontmatter: false }), []);
});

test("links are found with their line numbers and trailing punctuation trimmed", () => {
  assert.deepEqual(links("a\nsee https://example.com/x.\n"), [{ line: 2, url: "https://example.com/x" }]);
});

const twin = "# Title\n\n> Summary\n\n2026-12-20 · Robert DeLanghe · a, b\n\nFirst paragraph with [a link](/blog/other).\n";

test("crosspost strips the twin header and absolutizes root links", () => {
  assert.equal(stripTwinHeader(twin), "First paragraph with [a link](/blog/other).");
  assert.equal(absolutize("[x](/blog/y) [z](https://a.b/)"), "[x](https://robertdelanghe.dev/blog/y) [z](https://a.b/)");
});

test("dev.to tags are at most four, lowercase alphanumeric", () => {
  assert.deepEqual(devtoTags(["capability-security", "agent-infra", "Nix", "a", "b"]), ["capabilitysecurity", "agentinfra", "nix", "a"]);
});

test("payloads are canonical to the site and create drafts only", () => {
  const p = payloads({ slug: "s", meta: { title: "T", description: "D", tags: ["x"] }, twin });
  assert.equal(p.devto.article.canonical_url, "https://robertdelanghe.dev/blog/s");
  assert.equal(p.devto.article.published, false);
  assert.equal(p.hashnode.variables.input.originalArticleURL, "https://robertdelanghe.dev/blog/s");
  assert.match(p.hashnode.query, /createDraft/);
  assert.match(p.devto.article.body_markdown, /Originally published at/);
});
