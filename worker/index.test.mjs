// The Worker is a pure (Request, env) → Response, so it tests offline.
//
// The ASSETS stub is a FIXTURE, not the built tree. An earlier version read
// dist/api/v1/* and passed locally only because a full `npm run build` had been
// run; brand-checks.yml runs plain `node build.mjs`, which does not invoke
// gen-api.mjs, so four cases failed there. A test that depends on which build
// step happened to run is testing the ambient state, not the Worker.
//
// The one case that must touch a real file is the byte-identical fall-through,
// and it reads dist/index.html — which plain `node build.mjs` does produce.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import worker from "./index.js";

const DIST = new URL("../dist/", import.meta.url).pathname;

// Exactly the artifacts the routes resolve to, with just enough shape for the
// assertions below. Keyed by the path the Worker asks ASSETS for.
const FIXTURES = {
  "/api/v1/posts.json": '{"count":1,"items":[{"slug":"hi","title":"Hi"}]}',
  "/api/v1/posts/hi.json": '{"slug":"hi","title":"Hi"}',
  "/api/v1/conformance.json": '{"results":[],"summary":{"met":1}}',
  "/api/v1/conformance/index.json": '{"summary":{"met":22},"areas":[]}',
  "/api/v1/conformance/areas/accessibility.json": '{"area":"accessibility","results":[]}',
  "/api/v1/corpus.json": '{"interests":{"topics":[]}}',
  "/api/v1/corpus/index.json": '{"topics":{"count":745}}',
  "/api/v1/corpus/topics.json": '{"count":745,"items":[]}',
  "/api/v1/profile.json": '{"name":"Robert DeLanghe"}',
};

const env = {
  ASSETS: {
    async fetch(req) {
      const p = new URL(req.url).pathname;
      if (p in FIXTURES) return new Response(FIXTURES[p], { status: 200 });
      // Anything else is a real asset read — the fall-through path.
      try {
        return new Response(await readFile(join(DIST, p)), { status: 200 });
      } catch {
        return new Response("not found", { status: 404 });
      }
    },
  },
};

const rpc = async (msg) => {
  const res = await worker.fetch(
    new Request("https://robertdelanghe.dev/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(msg),
    }),
    env,
  );
  return { status: res.status, body: res.status === 202 ? null : await res.json() };
};

test("initialize advertises the protocol and warns that this surface does not verify", async () => {
  const { body } = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(body.result.protocolVersion, "2025-06-18");
  assert.equal(body.result.serverInfo.name, "robertdelanghe.dev");
  assert.match(body.result.instructions, /does NOT verify/);
});

test("tools/list is one tool per subject, not one per drill-down", async () => {
  const { body } = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(
    body.result.tools.map((t) => t.name).sort(),
    ["get_conformance", "get_corpus", "get_post", "list_posts"],
  );
});

test("get_conformance defaults to the index and unfolds on request", async () => {
  const idx = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_conformance", arguments: {} } });
  assert.equal(idx.body.result._meta.verification.path, "api/v1/conformance/index.json");
  assert.ok("summary" in JSON.parse(idx.body.result.content[0].text));

  const area = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_conformance", arguments: { area: "accessibility" } } });
  assert.equal(JSON.parse(area.body.result.content[0].text).area, "accessibility");

  const full = await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "get_conformance", arguments: { full: true } } });
  assert.equal(full.body.result._meta.verification.path, "api/v1/conformance.json");
});

test("get_corpus defaults to the index and unfolds one list at a time", async () => {
  const idx = await rpc({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "get_corpus", arguments: {} } });
  assert.equal(idx.body.result._meta.verification.path, "api/v1/corpus/index.json");
  const topics = await rpc({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "get_corpus", arguments: { list: "topics" } } });
  assert.equal(JSON.parse(topics.body.result.content[0].text).count, 745);
});

test("every result carries verified:false and a real digest of the bytes returned", async () => {
  const { body } = await rpc({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "list_posts", arguments: {} } });
  const v = body.result._meta.verification;
  assert.equal(v.verified, false, "a hosted surface must not claim it verified itself");
  assert.match(v.sha256, /^[0-9a-f]{64}$/);
  // the digest is of the bytes actually handed back, not of something else
  const { createHash } = await import("node:crypto");
  assert.equal(createHash("sha256").update(body.result.content[0].text).digest("hex"), v.sha256);
  assert.equal(v.manifest, "https://robertdelanghe.dev/site.sha256");
});

test("an unknown tool and an unknown method are JSON-RPC errors, not crashes", async () => {
  const t = await rpc({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "rm_rf", arguments: {} } });
  assert.equal(t.body.error.code, -32602);
  const m = await rpc({ jsonrpc: "2.0", id: 10, method: "tools/destroy" });
  assert.equal(m.body.error.code, -32601);
});

test("a notification gets 202 and no body", async () => {
  const { status, body } = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(status, 202);
  assert.equal(body, null);
});

test("resources/read serves a catalogued artifact and refuses anything else", async () => {
  const ok = await rpc({ jsonrpc: "2.0", id: 11, method: "resources/read", params: { uri: "site://profile" } });
  assert.equal(ok.body.result.contents[0].uri, "site://profile");
  const no = await rpc({ jsonrpc: "2.0", id: 12, method: "resources/read", params: { uri: "site://../../etc/passwd" } });
  assert.equal(no.body.error.code, -32602);
});

test("everything that is not /mcp falls through to ASSETS untouched", async () => {
  const res = await worker.fetch(new Request("https://robertdelanghe.dev/index.html"), env);
  const served = await res.text();
  const onDisk = await readFile(join(DIST, "index.html"), "utf8");
  assert.equal(served, onDisk, "the Worker must not rewrite a single byte of an asset");
});

test("GET /mcp is 405, since a stateless server has no stream to open", async () => {
  const res = await worker.fetch(new Request("https://robertdelanghe.dev/mcp"), env);
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("allow"), "POST");
});

// --- /clax/token: the reporter-token mint for the Clax feedback overlay -------------------
// A throwaway Ed25519 key stands in for the queue grant; the instance is a fetch stub that
// checks the "clax-ed25519 v2" signature the Worker produced.
async function claxGrant() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const b64u = (b) => Buffer.from(b).toString("base64url");
  return {
    publicKey,
    env: {
      CLAX_INSTANCE: "https://clax.example.test",
      CLAX_QUEUE: "01QUEUE",
      CLAX_QUEUE_TOKEN: "cxq_test_token",
      CLAX_QUEUE_KEY: b64u(await crypto.subtle.exportKey("pkcs8", privateKey)),
    },
  };
}
const mint = (e, init = {}) =>
  worker.fetch(new Request("https://robertdelanghe.dev/clax/token", { method: "POST", body: JSON.stringify({ public_key: "pk" }), ...init }), e);

test("/clax/token is a 404 until the grant is in the environment", async () => {
  assert.equal((await mint(env)).status, 404);
});

test("/clax/token refuses non-POST and a body with no public_key", async () => {
  const { env: e } = await claxGrant();
  const get = await worker.fetch(new Request("https://robertdelanghe.dev/clax/token"), e);
  assert.equal(get.status, 405);
  const bad = await mint(e, { body: "{}" });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: "invalid_key" });
});

test("/clax/token mints through the instance with a verifiable v2 signature", async () => {
  const { env: e, publicKey } = await claxGrant();
  const realFetch = globalThis.fetch;
  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return new Response(JSON.stringify({ token: "rt_1", expires_at: 99 }), { status: 200 });
  };
  try {
    const res = await mint(e);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), { token: "rt_1", expires_at: 99 });
  } finally { globalThis.fetch = realFetch; }

  assert.equal(seen.url, "https://clax.example.test/api/queues/01QUEUE/reporter-tokens");
  assert.equal(seen.init.headers.authorization, "Clax-Queue cxq_test_token");
  assert.deepEqual(JSON.parse(seen.init.body), { reporter_id: "robertdelanghe.dev", origin: "https://robertdelanghe.dev", public_key: "pk" });
  const { t, n, s } = Object.fromEntries(seen.init.headers["clax-signature"].split(", ").map((p) => p.split(/=(.*)/s).slice(0, 2)));
  const sha = async (x) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x))).toString("hex");
  const canonical = ["clax-ed25519 v2", "POST", "/api/queues/01QUEUE/reporter-tokens", "clax.example.test", t, n,
    await sha(seen.init.body), await sha("cxq_test_token"), await sha("-\n-\n-\n-\n-\n")].join("\n");
  assert.ok(await crypto.subtle.verify("Ed25519", publicKey, Buffer.from(s, "base64url"), new TextEncoder().encode(canonical)));
});

test("/clax/token passes limit_reached through and hides every other upstream failure", async () => {
  const { env: e } = await claxGrant();
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ error: "limit_reached" }), { status: 429 });
    const limited = await mint(e);
    assert.equal(limited.status, 429);
    assert.deepEqual(await limited.json(), { error: "limit_reached" });
    globalThis.fetch = async () => new Response("boom", { status: 500 });
    const failed = await mint(e);
    assert.equal(failed.status, 503);
    assert.deepEqual(await failed.json(), { error: "feedback_unavailable" });
  } finally { globalThis.fetch = realFetch; }
});
