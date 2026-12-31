// Pins which posts publish and which social cards ship to dist/ (site#359): a card
// for an unpublished post must not ship, or it names the post in the signed site.sha256.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPublished, publishedCards, publishedPostStems, loadPosts } from "./posts.mjs";

test("publishedPostStems: lists only dev or untargeted posts, so cards.yml skips drafts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "posts-"));
  try {
    const fm = (t) => `---\ntitle: T\ndate: 2026-01-01\n${t ? `target: ${t}\n` : ""}---\nbody\n`;
    await writeFile(join(dir, "live.md"), fm("dev"));
    await writeFile(join(dir, "plain.md"), fm());
    await writeFile(join(dir, "gone.md"), fm("draft"));
    await writeFile(join(dir, "other.md"), fm("bounded-tools"));
    await writeFile(join(dir, "notes.txt"), "not a post");
    assert.deepEqual(await publishedPostStems(dir), ["live", "plain"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("publishedPostStems: a missing directory lists nothing", async () => {
  assert.deepEqual(await publishedPostStems(join(tmpdir(), "no-such-posts-dir-359")), []);
});

const post = (slug, target) => ({ slug, meta: target === undefined ? {} : { target } });

test("isPublished: dev and untargeted publish; draft and bounded-tools do not", () => {
  assert.equal(isPublished(post("a")), true);
  assert.equal(isPublished(post("a", "dev")), true);
  assert.equal(isPublished(post("a", "draft")), false);
  assert.equal(isPublished(post("a", "bounded-tools")), false);
});

test("publishedCards: site.png plus cards of published posts only; never home.png", () => {
  const files = ["home.png", "site.png", "live.png", "gone.png", "other.png", "notes.txt"];
  const posts = [post("live", "dev"), post("gone", "draft"), post("other", "bounded-tools")];
  assert.deepEqual(publishedCards(files, posts), ["site.png", "live.png"]);
});

test("publishedCards: with no published posts only site.png ships", () => {
  const files = ["agent-authored-code-drift.png", "home.png", "site.png", "resume-pipeline-google-docs-incident.png"];
  const posts = [post("agent-authored-code-drift", "draft"), post("resume-pipeline-google-docs-incident", "draft")];
  assert.deepEqual(publishedCards(files, posts), ["site.png"]);
});

test("publishedCards: a published post with no card adds nothing", () => {
  assert.deepEqual(publishedCards(["site.png"], [post("new", "dev")]), ["site.png"]);
});

// site#399's successor: a draft holding a token the token bag lacks (brand#23 withheld
// {{thesis}}, run 50706453463) must not fail the build; the same post, once targeted for
// publishing, must still throw, which exits build.mjs 1.
const postWith = (target) => {
  const dir = mkdtempSync(join(tmpdir(), "posts-"));
  writeFileSync(join(dir, "p.md"), `---\ntitle: T\ntype: post\ndate: 2026-01-01\ntarget: ${target}\n---\nSee {{thesis}} and {{proof.prx}}.\n`);
  return dir;
};

test("loadPosts: a draft with an unknown token loads, unresolved", async () => {
  const [p] = await loadPosts(postWith("draft"), { proof: { prx: "x" } });
  assert.equal(p.meta.target, "draft");
  assert.equal(isPublished(p), false);
});

test("loadPosts: the same post with a non-draft target still throws on the unknown token", async () => {
  for (const target of ["dev", "bounded-tools"]) {
    await assert.rejects(loadPosts(postWith(target), { proof: { prx: "x" } }), /posts\/p\.md: unknown or non-scalar token \{\{thesis\}\}/, target);
  }
});

test("build.mjs exits 1 when a non-draft post holds an unknown token, and builds when it is a draft", { timeout: 300_000 }, async () => {
  const { spawnSync } = await import("node:child_process");
  const { cpSync, rmSync, symlinkSync } = await import("node:fs");
  const here = new URL(".", import.meta.url).pathname;
  const scratch = mkdtempSync(join(tmpdir(), "build-"));
  cpSync(here, scratch, { recursive: true, filter: (src) => !/\/(\.git|dist|node_modules|result|\.direnv)$/.test(src) });
  symlinkSync(join(here, "node_modules"), join(scratch, "node_modules"));
  const post = join(scratch, "posts", "zz-unknown-token.md");
  const write = (target) => writeFileSync(post, `---\ntitle: T\ntype: post\ndate: 2026-01-01\ndescription: d\ntarget: ${target}\n---\nSee {{no.such.token}}.\n`);
  const build = () => spawnSync(process.execPath, ["build.mjs"], { cwd: scratch, encoding: "utf8" });
  try {
    write("draft");
    const ok = build();
    assert.equal(ok.status, 0, ok.stderr);
    write("dev");
    const bad = build();
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /posts\/zz-unknown-token\.md: unknown or non-scalar token \{\{no\.such\.token\}\}/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
