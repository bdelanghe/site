#!/usr/bin/env node
// websub-ping — tell the WebSub hub that the feeds changed (site#54).
//
//   node scripts/websub-ping.mjs                 dry run against production: print the pings
//   node scripts/websub-ping.mjs --dist dist     dry run against a local build, offline
//   node scripts/websub-ping.mjs --apply         POST the pings (deploy.yml, after promote)
//
// Nothing here names a hub or a feed. The feeds are the ones the home page advertises
// (<link rel="alternate"> of a feed type), and each feed's hub and topic are the ones
// that feed declares (Atom rel=hub / rel=self, JSON Feed hubs[] / feed_url). So the
// ping always targets exactly what build.mjs published, with no second copy to drift.
//
// Dry is the default: it reads the feeds and prints each POST, and exits 1 if no feed
// declares a hub. --apply sends them, and is warn-only: the site is already released
// when it runs, so a hub that is down or a feed that will not load is a ::warning, never
// a failed deploy.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const FEED_TYPES = ["application/atom+xml", "application/rss+xml", "application/feed+json", "application/json+feed"];

const attrs = (tag) => Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1].toLowerCase(), m[2]]));
const rels = (a) => (a.rel || "").toLowerCase().split(/\s+/);

/** Absolute URLs of the feeds an HTML page advertises with <link rel="alternate">. */
export function feedLinks(html, base) {
  const out = [];
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(tag);
    if (rels(a).includes("alternate") && FEED_TYPES.includes((a.type || "").toLowerCase()) && a.href) {
      const url = new URL(a.href, base).href;
      if (!out.includes(url)) out.push(url);
    }
  }
  return out;
}

/** The hubs and topic (self URL) a feed declares. JSON Feed or Atom/RSS. */
export function feedHubs(text, url) {
  const t = text.trimStart();
  if (t.startsWith("{")) {
    const f = JSON.parse(t);
    return { topic: f.feed_url || url, hubs: (f.hubs || []).map((h) => h.url).filter(Boolean) };
  }
  let topic = url;
  const hubs = [];
  for (const [tag] of t.matchAll(/<(?:atom:)?link\b[^>]*>/gi)) {
    const a = attrs(tag);
    if (!a.href) continue;
    if (rels(a).includes("hub")) hubs.push(a.href);
    if (rels(a).includes("self")) topic = a.href;
  }
  return { topic, hubs };
}

/** One publish ping per (hub, topic): a form POST with hub.mode=publish, hub.url=<topic>. */
export function pingRequests(feeds) {
  const seen = new Set();
  const out = [];
  for (const { topic, hubs } of feeds) {
    for (const hub of hubs) {
      const key = `${hub} ${topic}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ hub, topic, body: new URLSearchParams({ "hub.mode": "publish", "hub.url": topic }).toString() });
    }
  }
  return out;
}

function parseArgs(argv) {
  const o = { apply: false, site: "https://robertdelanghe.dev", dist: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--apply") o.apply = true;
    else if (argv[i] === "--site") o.site = argv[++i];
    else if (argv[i] === "--dist") o.dist = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const gha = !!process.env.GITHUB_ACTIONS;
  const warn = (m) => console.log(gha ? `::warning title=websub ping::${m}` : `⚠ ${m}`);
  // Production over HTTP, or a local build: map a site URL to dist/<path>(/index.html).
  const read = async (url) => {
    if (!o.dist) {
      const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(`GET ${url} → ${r.status}`);
      return r.text();
    }
    const p = new URL(url).pathname;
    return readFile(join(o.dist, p.endsWith("/") ? `${p}index.html` : p), "utf8");
  };

  const home = new URL("/", o.site).href;
  const feeds = [];
  for (const url of feedLinks(await read(home), home)) feeds.push(feedHubs(await read(url), url));
  const pings = pingRequests(feeds);
  if (!pings.length) throw new Error(`no feed advertised by ${home} declares a WebSub hub`);

  let failed = 0;
  for (const p of pings) {
    if (!o.apply) {
      console.log(`dry: POST ${p.hub}  ${p.body}`);
      continue;
    }
    try {
      const r = await fetch(p.hub, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: p.body,
        signal: AbortSignal.timeout(30_000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      console.log(`✓ pinged ${p.hub} for ${p.topic} (${r.status})`);
    } catch (e) {
      failed++;
      warn(`hub ${p.hub} did not accept the ping for ${p.topic}: ${e.message}`);
    }
  }
  if (!o.apply) console.log(`${pings.length} ping(s) not sent; pass --apply to send them.`);
  else if (failed) warn(`${failed} of ${pings.length} ping(s) failed; subscribers fall back to polling.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apply = process.argv.includes("--apply");
  try {
    await main();
  } catch (e) {
    // --apply runs after release: never fail the deploy over a ping. Dry is a check.
    if (apply) console.log(`${process.env.GITHUB_ACTIONS ? "::warning title=websub ping::" : "⚠ "}${e.message}`);
    else { console.error(`✗ websub-ping: ${e.message}`); process.exit(1); }
  }
}
