// node --test scripts/websub-ping.test.mjs
//
// Feeds → ping bodies, with fixtures shaped like build.mjs's output. Pure functions
// only: nothing here touches the network, and the CLI is run in dry mode against a
// fixture dist/ so no request is ever built against a real hub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { feedHubs, feedLinks, pingRequests } from "./websub-ping.mjs";

const SITE = "https://example.test";
const HUB = "https://hub.example.test/";
const SCRIPT = fileURLToPath(new URL("./websub-ping.mjs", import.meta.url));

const HOME = `<!doctype html><head>
  <link rel="stylesheet" href="/styles.css">
  <link rel="alternate" type="application/atom+xml" title="Writing" href="/feed.xml">
  <link rel="alternate" type="application/feed+json" title="Writing" href="/feed.json">
  <link rel="alternate" type="text/markdown" href="/index.md">
</head>`;
const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <link href="${SITE}/feed.xml" rel="self"/>
  <link href="${HUB}" rel="hub"/>
  <link href="${SITE}/blog"/>
</feed>`;
const JSONFEED = JSON.stringify({ version: "https://jsonfeed.org/version/1.1", feed_url: `${SITE}/feed.json`, hubs: [{ type: "WebSub", url: HUB }] });

test("feedLinks: only feed-typed alternates, resolved against the page", () => {
  assert.deepEqual(feedLinks(HOME, `${SITE}/`), [`${SITE}/feed.xml`, `${SITE}/feed.json`]);
});

test("feedHubs: Atom rel=hub and rel=self", () => {
  assert.deepEqual(feedHubs(ATOM, `${SITE}/x`), { topic: `${SITE}/feed.xml`, hubs: [HUB] });
});

test("feedHubs: JSON Feed hubs[] and feed_url", () => {
  assert.deepEqual(feedHubs(JSONFEED, `${SITE}/x`), { topic: `${SITE}/feed.json`, hubs: [HUB] });
});

test("feedHubs: a feed with no hub yields no hubs; topic falls back to its URL", () => {
  assert.deepEqual(feedHubs(`<feed><link href="${SITE}/blog"/></feed>`, `${SITE}/f.xml`), { topic: `${SITE}/f.xml`, hubs: [] });
});

test("pingRequests: one form body per feed, hub.mode=publish and hub.url=<topic>", () => {
  const reqs = pingRequests([feedHubs(ATOM, ""), feedHubs(JSONFEED, "")]);
  assert.deepEqual(reqs, [
    { hub: HUB, topic: `${SITE}/feed.xml`, body: "hub.mode=publish&hub.url=https%3A%2F%2Fexample.test%2Ffeed.xml" },
    { hub: HUB, topic: `${SITE}/feed.json`, body: "hub.mode=publish&hub.url=https%3A%2F%2Fexample.test%2Ffeed.json" },
  ]);
  assert.equal(new URLSearchParams(reqs[0].body).get("hub.url"), `${SITE}/feed.xml`);
});

test("pingRequests: the same (hub, topic) is pinged once", () => {
  const f = feedHubs(ATOM, "");
  assert.equal(pingRequests([f, f]).length, 1);
});

async function fixtureDist(feed) {
  const dir = await mkdtemp(join(tmpdir(), "websub-"));
  await writeFile(join(dir, "index.html"), HOME);
  await writeFile(join(dir, "feed.xml"), feed);
  await writeFile(join(dir, "feed.json"), JSONFEED);
  return dir;
}

test("CLI dry run (the default) prints the pings and sends nothing", async () => {
  const r = spawnSync(process.execPath, [SCRIPT, "--site", SITE, "--dist", await fixtureDist(ATOM)], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /dry: POST https:\/\/hub\.example\.test\/ {2}hub\.mode=publish&hub\.url=https%3A%2F%2Fexample\.test%2Ffeed\.xml/);
  assert.match(r.stdout, /2 ping\(s\) not sent/);
});

test("CLI dry run fails when no advertised feed declares a hub", async () => {
  const dir = await fixtureDist(`<feed/>`);
  await writeFile(join(dir, "feed.json"), "{}");
  const r = spawnSync(process.execPath, [SCRIPT, "--site", SITE, "--dist", dir], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /declares a WebSub hub/);
});

test("CLI --apply is warn-only: a failure exits 0 with a warning", async () => {
  const dir = await fixtureDist(`<feed/>`);
  await writeFile(join(dir, "feed.json"), "{}");
  const r = spawnSync(process.execPath, [SCRIPT, "--site", SITE, "--dist", dir, "--apply"], { encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "true" } });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /::warning title=websub ping::/);
});
