// Pins which posts publish and which social cards ship to dist/ (site#359): a card
// for an unpublished post must not ship, or it names the post in the signed site.sha256.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPublished, publishedCards, publishedPostStems } from "./posts.mjs";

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

test("publishedCards: home.png plus cards of published posts only", () => {
  const files = ["home.png", "live.png", "gone.png", "other.png", "notes.txt"];
  const posts = [post("live", "dev"), post("gone", "draft"), post("other", "bounded-tools")];
  assert.deepEqual(publishedCards(files, posts), ["home.png", "live.png"]);
});

test("publishedCards: with no published posts only home.png ships", () => {
  const files = ["agent-authored-code-drift.png", "home.png", "resume-pipeline-google-docs-incident.png"];
  const posts = [post("agent-authored-code-drift", "draft"), post("resume-pipeline-google-docs-incident", "draft")];
  assert.deepEqual(publishedCards(files, posts), ["home.png"]);
});

test("publishedCards: a published post with no card adds nothing", () => {
  assert.deepEqual(publishedCards(["home.png"], [post("new", "dev")]), ["home.png"]);
});
