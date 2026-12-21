// Pins which posts publish and which social cards ship to dist/ (site#359): a card
// for an unpublished post must not ship, or it names the post in the signed site.sha256.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isPublished, publishedCards } from "./posts.mjs";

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
