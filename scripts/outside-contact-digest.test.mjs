// node --test scripts/outside-contact-digest.test.mjs
//
// Every test runs on fixtures through an injected fetch that throws on any URL it
// does not know, so nothing here can reach Cloudflare, GitHub or webmention.io.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { collect, render } from "./outside-contact-digest.mjs";

const SCRIPT = fileURLToPath(new URL("./outside-contact-digest.mjs", import.meta.url));
const NOW = Date.parse("2026-12-10T12:00:00Z");
const ENV = {
  CF_API_TOKEN: "fixture-cf",
  CF_ACCOUNT_ID: "acct",
  CF_WEB_ANALYTICS_SITE_TAG: "site",
  GITHUB_TOKEN: "fixture-gh",
};

const cfBody = {
  data: {
    viewer: {
      accounts: [{
        total: [{ count: 120, sum: { visits: 80 } }],
        referrers: [
          { count: 90, dimensions: { refererHost: "" } },
          { count: 12, dimensions: { refererHost: "news.ycombinator.com" } },
          { count: 5, dimensions: { refererHost: "robertdelanghe.dev" } },
          { count: 3, dimensions: { refererHost: "google.com" } },
        ],
      }],
    },
  },
};

const repo = (nameWithOwner, stars = [], forks = []) => ({
  nameWithOwner,
  stargazerCount: stars.length + 4,
  forkCount: forks.length,
  stargazers: { edges: stars.map(([login, starredAt]) => ({ starredAt, node: { login } })) },
  forks: { nodes: forks.map(([login, createdAt]) => ({ createdAt, owner: { login } })) },
});

const ghGraphql = {
  data: {
    organization: {
      repositories: {
        nodes: [
          repo("bounded-systems/kit", [["alice", "2026-12-08T00:00:00Z"], ["old", "2026-11-01T00:00:00Z"]]),
          repo("bounded-systems/private-ish"),
        ],
      },
    },
    extra0: repo("bdelanghe/site", [["bdelanghe", "2026-12-09T00:00:00Z"]], [["bob", "2026-11-20T00:00:00Z"]]),
  },
};

const traffic = {
  "bounded-systems/kit": {
    views: { views: [{ timestamp: "2026-11-30T00:00:00Z", count: 50 }, { timestamp: "2026-12-04T00:00:00Z", count: 7 }] },
    clones: { clones: [{ timestamp: "2026-12-05T00:00:00Z", count: 2 }] },
    "popular/referrers": [{ referrer: "github.com", count: 9 }, { referrer: "lobste.rs", count: 4 }],
  },
  "bdelanghe/site": {
    views: { views: [{ timestamp: "2026-12-09T00:00:00Z", count: 3 }] },
    clones: { clones: [] },
    "popular/referrers": [{ referrer: "news.ycombinator.com", count: 1 }],
  },
};

function fixtureFetch({ cf = cfBody, gql = ghGraphql, wm } = {}) {
  const calls = [];
  const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    const u = new URL(url);
    if (u.href === "https://api.cloudflare.com/client/v4/graphql") return json(cf);
    if (u.href === "https://api.github.com/graphql") return json(gql);
    const m = u.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/traffic\/(.+)$/);
    if (u.host === "api.github.com" && m) {
      const t = traffic[m[1]];
      return t ? json(t[m[2]]) : json({ message: "Must have push access" }, 403);
    }
    if (u.host === "webmention.io" && wm) return json(wm);
    throw new Error(`unexpected network call in test: ${url}`);
  };
  return { fetch, calls };
}

test("verdict comes first: referrers from both sources, deduped, plus an outside star", async () => {
  const { fetch } = fixtureFetch();
  const d = await collect({ env: ENV, fetch, now: NOW });
  const text = render(d);
  const [first] = text.split("\n");
  // news.ycombinator.com (both), google.com, lobste.rs; alice's star; bob's fork is too old.
  assert.equal(first, "Outside contact this week: yes — 3 external referrers, 1 new star");
  assert.deepEqual(d.signals, { externalReferrers: 3, newStars: 1, newForks: 0, webmentions: 0 });
  assert.match(text, /Site: 120 reads, 80 visits\. Referrers: news\.ycombinator\.com 12, google\.com 3\./);
  assert.match(text, /GitHub: 10 views, 2 clones across 3 repos;/);
  assert.match(text, /New stars: alice on bounded-systems\/kit\./);
  assert.match(text, /Traffic unreadable on 1 repo\./);
  assert.match(text, /webmention\.io: not set up \(WEBMENTION_IO_TOKEN unset\)\./);
  assert.ok(!/\|/.test(text), "plain text, no tables");
});

test("own stars, own hosts and github.com navigation are not outside contact", async () => {
  const { fetch } = fixtureFetch();
  const d = await collect({ env: ENV, fetch, now: NOW });
  assert.ok(!d.sources.github.newStars.some((s) => s.login === "bdelanghe"));
  assert.ok(!d.sources.cloudflare.referrers.some((r) => r.host === "robertdelanghe.dev"));
  assert.ok(!d.sources.github.referrers.some((r) => r.host === "github.com"));
});

test("cloudflare query is scoped to the site tag and the 7-day window", async () => {
  const { fetch, calls } = fixtureFetch();
  await collect({ env: ENV, fetch, now: NOW });
  const cf = calls.find((c) => c.url.includes("cloudflare"));
  const { variables } = JSON.parse(cf.init.body);
  assert.equal(cf.init.headers.authorization, "Bearer fixture-cf");
  assert.deepEqual(variables, {
    accountTag: "acct",
    filter: { siteTag: "site", datetime_geq: "2026-12-03T12:00:00.000Z", datetime_lt: "2026-12-10T12:00:00.000Z" },
  });
});

test("GitHub calls are read-only: one GraphQL query, then GETs", async () => {
  const { fetch, calls } = fixtureFetch();
  await collect({ env: ENV, fetch, now: NOW });
  const gh = calls.filter((c) => c.url.startsWith("https://api.github.com"));
  const posts = gh.filter((c) => c.init.method === "POST");
  assert.equal(posts.length, 1);
  assert.match(JSON.parse(posts[0].init.body).query, /^query /);
  assert.ok(gh.filter((c) => c !== posts[0]).every((c) => !c.init.method));
});

test("no credentials: every source skipped with one line, no network, verdict unknown", async () => {
  const { fetch, calls } = fixtureFetch();
  const d = await collect({ env: {}, fetch, now: NOW });
  assert.equal(calls.length, 0);
  assert.equal(render(d), [
    "Outside contact this week: unknown — no source could be read",
    "Window: 2026-12-03 to 2026-12-10.",
    "Cloudflare Web Analytics: skipped — CF_API_TOKEN, CF_ACCOUNT_ID, CF_WEB_ANALYTICS_SITE_TAG unset.",
    "GitHub: skipped — GITHUB_TOKEN unset.",
    "webmention.io: not set up (WEBMENTION_IO_TOKEN unset).",
  ].join("\n"));
});

test("a quiet week says no, and names the source it could not read", async () => {
  const quietCf = { data: { viewer: { accounts: [{ total: [{ count: 4, sum: { visits: 2 } }], referrers: [] }] } } };
  const quietGh = { data: { organization: { repositories: { nodes: [] } }, extra0: repo("bdelanghe/site") } };
  const { fetch } = fixtureFetch({ cf: quietCf, gql: quietGh });
  const saved = traffic["bdelanghe/site"]["popular/referrers"];
  traffic["bdelanghe/site"]["popular/referrers"] = [];
  try {
    const d = await collect({ env: ENV, fetch, now: NOW });
    assert.equal(d.contact, false);
    assert.equal(render(d).split("\n")[0], "Outside contact this week: no — 1 of 3 sources not read");
  } finally {
    traffic["bdelanghe/site"]["popular/referrers"] = saved;
  }
});

test("webmention.io, once set up, counts outside mentions received in the window", async () => {
  const wm = {
    children: [
      { "wm-received": "2026-12-06T00:00:00Z", "wm-property": "in-reply-to", url: "https://someone.example/reply" },
      { "wm-received": "2026-11-01T00:00:00Z", "wm-property": "like-of", url: "https://old.example/like" },
      { "wm-received": "2026-12-07T00:00:00Z", "wm-property": "mention-of", url: "https://robertdelanghe.dev/self" },
    ],
  };
  const { fetch, calls } = fixtureFetch({ wm });
  const d = await collect({ env: { ...ENV, WEBMENTION_IO_TOKEN: "fixture-wm" }, fetch, now: NOW });
  assert.equal(d.signals.webmentions, 1);
  assert.match(render(d), /webmention\.io: 1 mention: https:\/\/someone\.example\/reply\./);
  const u = new URL(calls.find((c) => c.url.includes("webmention.io")).url);
  assert.equal(u.searchParams.get("since"), "2026-12-03T12:00:00.000Z");
});

test("a failing source is reported in its line, and the others still run", async () => {
  const { fetch } = fixtureFetch({ cf: { errors: [{ message: "not authorized" }] } });
  const d = await collect({ env: ENV, fetch, now: NOW });
  assert.deepEqual(d.sources.cloudflare, { status: "failed", reason: "Cloudflare GraphQL: not authorized" });
  assert.equal(d.sources.github.status, "ok");
  assert.match(render(d), /Cloudflare Web Analytics: failed — Cloudflare GraphQL: not authorized\./);
});

test("CLI with no credentials prints the digest and --json the same as JSON, offline", () => {
  const env = { PATH: process.env.PATH };
  const text = spawnSync(process.execPath, [SCRIPT], { env, encoding: "utf8" });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^Outside contact this week: unknown/);
  const json = spawnSync(process.execPath, [SCRIPT, "--json"], { env, encoding: "utf8" });
  assert.equal(json.status, 0, json.stderr);
  const d = JSON.parse(json.stdout);
  assert.equal(d.contact, false);
  assert.deepEqual(Object.values(d.sources).map((s) => s.status), ["skipped", "skipped", "skipped"]);
});
