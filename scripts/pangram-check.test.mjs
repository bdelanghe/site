import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripFrontmatter, verdict, scan, main, defaultTargets } from "./pangram-check.mjs";

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const noSleep = async () => {};

/** A fetch stub that answers POST /task then plays back the given poll bodies. */
function stub(polls, { postStatus = 200 } = {}) {
  const calls = [];
  const queue = [...polls];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    if (init.method === "POST") return postStatus === 200 ? json({ task_id: "t1" }) : json({}, postStatus);
    const next = queue.length > 1 ? queue.shift() : queue[0];
    return typeof next === "number" ? json({}, next) : json(next);
  };
  return { fetchImpl, calls };
}

const done = (ai, assisted) => ({ stage: "STAGE_SUCCESS", fraction_ai: ai, fraction_ai_assisted: assisted });

test("stripFrontmatter drops the leading block only", () => {
  assert.equal(stripFrontmatter("---\ntitle: x\n---\nHello\n"), "Hello");
  assert.equal(stripFrontmatter("no frontmatter"), "no frontmatter");
});

test("verdict passes under the limit and fails over it", () => {
  assert.equal(verdict(done(0, 0)).ok, true);
  assert.equal(verdict(done(0.02, 0.02)).ok, true);
  assert.equal(verdict(done(0.04, 0.02)).ok, false);
  assert.equal(verdict(done(0.1, 0), 0.2).ok, true);
});

test("verdict fails closed when the scores are missing", () => {
  assert.equal(verdict({}).ok, false);
  assert.equal(verdict({ fraction_ai: 0 }).ok, false);
  assert.equal(verdict(null).ok, false);
});

test("scan polls until STAGE_SUCCESS and sends the key", async () => {
  const { fetchImpl, calls } = stub([{ stage: "STAGE_RUNNING" }, done(0, 0)]);
  const r = await scan("text", { key: "k", fetchImpl, sleep: noSleep });
  assert.equal(r.stage, "STAGE_SUCCESS");
  assert.equal(calls[0].init.headers["x-api-key"], "k");
  assert.equal(JSON.parse(calls[0].init.body).public_dashboard_link, false);
  assert.equal(calls.length, 3);
});

test("scan throws on STAGE_FAILED, HTTP errors and timeout", async () => {
  await assert.rejects(scan("t", { key: "k", ...stub([{ stage: "STAGE_FAILED" }]), sleep: noSleep }), /failed/);
  await assert.rejects(scan("t", { key: "k", ...stub([], { postStatus: 401 }), sleep: noSleep }), /HTTP 401/);
  await assert.rejects(scan("t", { key: "k", ...stub([500]), sleep: noSleep }), /HTTP 500/);
  await assert.rejects(
    scan("t", { key: "k", ...stub([{ stage: "STAGE_RUNNING" }]), sleep: noSleep, pollMs: 10, timeoutMs: 30 }),
    /did not finish/,
  );
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "pangram-"));
  await mkdir(join(root, "posts"));
  await mkdir(join(root, "drafts", "d1"), { recursive: true });
  await writeFile(join(root, "posts", "a.md"), "---\ntitle: A\n---\nBody of a.\n");
  await writeFile(join(root, "drafts", "d1", "draft.md"), "---\ntitle: D\n---\nBody of d.\n");
  return root;
}

test("defaultTargets finds posts and drafts, tolerating missing dirs", async () => {
  const root = await fixture();
  assert.deepEqual(await defaultTargets(root), ["drafts/d1/draft.md", "posts/a.md"]);
  assert.deepEqual(await defaultTargets(await mkdtemp(join(tmpdir(), "empty-"))), []);
});

test("main exits 2 with no key, and --list needs none", async () => {
  const root = await fixture();
  assert.equal(await main([], {}, { root }), 2);
  assert.equal(await main(["--list"], {}, { root }), 0);
});

test("main exits 2 on a bad threshold", async () => {
  const root = await fixture();
  assert.equal(await main([], { PANGRAM_API_KEY: "k", PANGRAM_MAX_AI: "lots" }, { root }), 2);
});

test("main passes clean text and fails AI text", async () => {
  const root = await fixture();
  const env = { PANGRAM_API_KEY: "k" };
  const scanOpts = (d) => ({ ...stub([d]), sleep: noSleep });
  assert.equal(await main(["posts/a.md"], env, { root, scan: scanOpts(done(0, 0)) }), 0);
  assert.equal(await main(["posts/a.md"], env, { root, scan: scanOpts(done(0.9, 0.1)) }), 1);
  assert.equal(await main(["posts/a.md"], env, { root, scan: scanOpts({ stage: "STAGE_FAILED" }) }), 1);
  assert.equal(await main(["posts/missing.md"], env, { root, scan: scanOpts(done(0, 0)) }), 1);
});
