#!/usr/bin/env node
// Ingest the GitHub corpus, run meta-analysis, curate, and emit data/site.json
// (the contract in contract/site.schema.json). Has network — runs in CI/locally,
// NOT inside the hermetic nix build. Needs GITHUB_TOKEN in the environment.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!TOKEN) { console.error("✗ set GITHUB_TOKEN"); process.exit(1); }
// Everything the site renders from the corpus is public: highlights, languages,
// topics, the per-owner split and the interest graph. TOKEN reads all of it (in
// CI, the workflow's own github.token, which cannot expire under the job). The
// only private data is a COUNT, private repos in the /provenance totals, and it
// needs a token with an identity. A fine-grained PAT is scoped to ONE resource
// owner, hence two, each used for its one call and nothing else:
//   GH_CORPUS_TOKEN  resource owner bdelanghe        → /user/repos (own private)
//   GH_ORG_TOKEN     resource owner bounded-systems  → /orgs/…/repos (org private)
// Both optional. Missing, expired or revoked, that call falls back to the public
// listing and the refresh still lands (site#283). Locally, with neither set, a
// `gh auth token` in GITHUB_TOKEN is itself a user token and gets full counts.
const USER_TOKEN = process.env.GH_CORPUS_TOKEN || TOKEN;
const ORG_TOKEN = process.env.GH_ORG_TOKEN || TOKEN;

const OWNER = "bdelanghe";
const ORGS = ["bounded-systems"];
// Curated, hand-picked projects shown first (must be public). Edit to taste.
const PINS = [
  "bounded-systems/prx",
  "bounded-systems/guest-room",
  "bounded-systems/claude-box",
  "bounded-systems/door-kit",
  "bounded-systems/ocap-provenance",
  "bounded-systems/string-audit",
];
// Honesty override for a highlight's description. The corpus uses the repo's own
// GitHub description as the single source, but a repo blurb can carry an absolute
// claim the site's own honesty gate (string-audit overclaim rule) rightly blocks —
// e.g. prx's "every privileged effect is verified". Scope it here so a refresh can't
// drag the overclaim back onto the site. Keep this empty unless the gate flags a pin;
// the honest end-state is to fix the claim in the repo description too.
const DESCRIPTIONS = {
  "bounded-systems/prx": "The agent-run work-unit CLI: capability-scoped agents whose privileged effects are verified against a signed owner, driving a work unit through one signed pipeline to a merged PR.",
};
const MAX_HIGHLIGHTS = 12;
// Interest graph: how many starred repos to render as cards on /interests (the
// full count still shows as a figure). Top-starred first — a readable slice, not
// the whole firehose.
const INTEREST_ITEMS = 30;
// Selected Work is an editorial set: exactly the pinned repos, in pin order.
// Tag-based auto-include was dropped — the strongest repos are under-tagged, so
// tags surfaced filler and missed gems. "Real" is the floor; "interesting and
// on-thesis" is the bar. Breadth still lives in the corpus stats.

async function ghAll(path, { auth = true, token = TOKEN } = {}) {
  const out = [];
  for (let page = 1; ; page++) {
    const res = await fetch(`https://api.github.com${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`, {
      headers: { ...(auth ? { Authorization: `Bearer ${token}` } : {}), Accept: "application/vnd.github+json", "User-Agent": "robertdelanghe.dev-fetch" },
    });
    if (!res.ok) throw Object.assign(new Error(`${path} → ${res.status} ${await res.text()}`), { status: res.status });
    const batch = await res.json();
    out.push(...batch);
    if (batch.length < 100) return out;
  }
}

// The private-count calls are the only ones a credential can refuse. 403: the
// token has no user identity (an Actions installation token: "Resource not
// accessible by integration"), or the org's token policy refused it (bounded-
// systems rejects fine-grained PATs with lifetime > 366 days). 401: the token is
// dead. GH_CORPUS_TOKEN went bad in 2026-08 and, because only 403 fell back,
// every weekly refresh died on it and froze the corpus (site#283). Either way
// the public listing still answers, so take it and drop the private counts
// rather than guess them, as an Actions warning the run summary shows.
const refused = (e) => e.status === 401 || e.status === 403;
const warn = (msg) => console.warn(process.env.GITHUB_ACTIONS ? `::warning title=corpus refresh::${msg}` : `⚠ ${msg}`);
const ownRepos = await ghAll("/user/repos?affiliation=owner", { token: USER_TOKEN }).catch((e) => {
  if (!refused(e)) throw e;
  warn(`/user/repos → ${e.status}: GH_CORPUS_TOKEN missing or refused. Public listing only; own private repos drop out of the counts.`);
  return ghAll(`/users/${OWNER}/repos?type=owner`);
});
// The public slice of an org needs no particular credential, so fall back to the
// job's own TOKEN. Unauthenticated calls share the runner IP's rate limit and
// failed the 2026-12-07 refresh; they are only the last resort now.
const orgRepos = (await Promise.all(ORGS.map((o) =>
  ghAll(`/orgs/${o}/repos`, { token: ORG_TOKEN }).catch((e) => {
    if (!refused(e)) throw e;
    warn(`/orgs/${o}/repos → ${e.status}: org token refused. Public listing only; ${o} private repos drop out of the counts.`);
    const path = `/orgs/${o}/repos?type=public`;
    return ghAll(path).catch((again) => {
      if (!refused(again)) throw again;
      return ghAll(path, { auth: false });
    });
  })))).flat();
const raw = [
  ...ownRepos,
  ...orgRepos,
];
// de-dupe by full_name
const byName = new Map(raw.map((r) => [r.full_name, r]));
// Hard owner allowlist: the corpus is OWNER + ORGS, nothing else. Employer or
// third-party repos (e.g. pushd) must never enter the stats, whatever a broad
// token happens to see — affiliation/org query params are trusted-by-default,
// this line isn't.
const ALLOWED = new Set([OWNER.toLowerCase(), ...ORGS.map((o) => o.toLowerCase())]);
const repos = [...byName.values()].filter((r) => ALLOWED.has(r.full_name.split("/")[0].toLowerCase()));

const sources = repos.filter((r) => !r.fork);
const publicSources = sources.filter((r) => !r.private);
const topicsOf = (r) => (Array.isArray(r.topics) ? r.topics : []);

const tally = (arr) =>
  Object.entries(arr.reduce((m, x) => ((m[x] = (m[x] || 0) + 1), m), {}))
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

// Public sources only: the homepage "Public record" section renders these as
// receipt-links to the live GitHub queries that reproduce them, so every count
// must be independently verifiable — private repos can't be receipts.
const languages = tally(publicSources.map((r) => r.language || "other"));
const topics = tally(publicSources.flatMap(topicsOf));
// Split the public record by owner (personal vs. the org). Same public-source
// basis as the languages/topics bars, so each owner's count reproduces at its
// own `user:<owner>` search — the receipt a visitor sees (forks hidden).
const byOwner = tally(publicSources.map((r) => r.full_name.split("/")[0]));

const stats = {
  repos: repos.length,
  public: repos.filter((r) => !r.private).length,
  private: repos.filter((r) => r.private).length,
  sources: sources.length,
  publicSources: publicSources.length,
  forks: repos.filter((r) => r.fork).length,
  tagged: publicSources.filter((r) => topicsOf(r).length > 0).length,
  languages,
  topics,
  byOwner,
};

// Curate: public, non-fork, non-archived, non-meta, with a description.
const isMeta = (r) => r.name === ".github" || r.full_name === "bdelanghe/bdelanghe";
const eligible = repos.filter((r) => !r.private && !r.fork && !r.archived && !isMeta(r) && r.description);
const pinRank = new Map(PINS.map((n, i) => [n, i]));
const curated = eligible
  .filter((r) => pinRank.has(r.full_name))
  .sort((a, b) => {
    const pa = pinRank.has(a.full_name), pb = pinRank.has(b.full_name);
    if (pa && pb) return pinRank.get(a.full_name) - pinRank.get(b.full_name);
    if (pa !== pb) return pa ? -1 : 1;
    if (b.stargazers_count !== a.stargazers_count) return b.stargazers_count - a.stargazers_count;
    return new Date(b.pushed_at) - new Date(a.pushed_at);
  })
  .slice(0, MAX_HIGHLIGHTS)
  .map((r) => ({
    name: r.name,
    fullName: r.full_name,
    url: r.html_url,
    description: DESCRIPTIONS[r.full_name] ?? r.description,
    language: r.language || null,
    stars: r.stargazers_count,
    pinned: pinRank.has(r.full_name),
    topics: topicsOf(r),
  }));

// Interest graph — the projects I star, NOT my authored work. Same shape as the
// corpus so /interests renders the identical record→filter interface over it.
// Best-effort: a failure here must not sink the whole refresh, so degrade to no
// interests block (the page falls back to its pending state) rather than throw.
let interests = null;
try {
  const starred = await ghAll(`/users/${OWNER}/starred`);
  const starRepos = starred.filter((r) => r && !r.private);
  const starItems = [...starRepos]
    .sort((a, b) => (b.stargazers_count || 0) - (a.stargazers_count || 0))
    .slice(0, INTEREST_ITEMS)
    .map((r) => ({
      name: r.name,
      fullName: r.full_name,
      url: r.html_url,
      description: r.description || "",
      language: r.language || null,
      stars: r.stargazers_count || 0,
      topics: topicsOf(r),
    }));
  interests = {
    count: starRepos.length,
    shown: starItems.length,
    languages: tally(starRepos.map((r) => r.language || "other")),
    topics: tally(starRepos.flatMap(topicsOf)),
    items: starItems,
  };
  console.log(`✓ interests — ${starRepos.length} starred, top ${starItems.length} shown, ${interests.languages.length} languages`);
} catch (e) {
  console.warn(`⚠ starred fetch failed (${String(e.message).slice(0, 80)}) — /interests will show the pending state`);
}

const site = {
  generatedAt: new Date().toISOString(),
  owner: { login: OWNER, name: "Robert DeLanghe" },
  stats,
  highlights: curated,
  ...(interests ? { interests } : {}),
};

// Lightweight contract check (the schema is the spec; this guards the essentials).
for (const k of ["generatedAt", "owner", "stats", "highlights"]) if (!(k in site)) throw new Error(`contract: missing ${k}`);
if (!site.highlights.length) throw new Error("contract: no highlights");

await mkdir(join(here, "data"), { recursive: true });
await writeFile(join(here, "data", "site.json"), JSON.stringify(site, null, 2) + "\n");
console.log(`✓ data/site.json — ${stats.repos} repos (${stats.public} public), ${curated.length} highlights, ${languages.length} languages`);

// Maintenance signal: public, non-fork, non-archived, non-meta repos still missing
// topics or a description. Drift made visible so it can be fixed, not silently rot.
const hygiene = publicSources.filter((r) => !r.archived && !isMeta(r));
const noTopics = hygiene.filter((r) => topicsOf(r).length === 0).map((r) => r.full_name);
const noDesc = hygiene.filter((r) => !r.description).map((r) => r.full_name);
if (noTopics.length) console.warn(`⚠ untagged (${noTopics.length}): ${noTopics.join(", ")}`);
if (noDesc.length) console.warn(`⚠ no description (${noDesc.length}): ${noDesc.join(", ")}`);
