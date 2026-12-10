#!/usr/bin/env node
// outside-contact digest — did anything reach an unaffiliated human this week? (site#56)
//
// The one KPI is an outside human reacting. This reads the last 7 days from up to
// three sources and prints one short plain-text digest, verdict first:
//
//   Outside contact this week: yes — 3 external referrers, 1 new star
//
// `--json` prints the same digest as JSON. Every source is optional: when its
// credential is absent it is skipped with one line saying which variable is unset.
// All calls are read-only. Exit status is 1 only when a configured source failed.
//
// This is the generator only. It has no schedule here on purpose: recurring work
// runs on the fleet, which calls `node scripts/outside-contact-digest.mjs`.
//
// Environment:
//   CF_API_TOKEN                Cloudflare API token with Account Analytics: Read.
//   CF_ACCOUNT_ID               Cloudflare account id owning the Web Analytics site.
//   CF_WEB_ANALYTICS_SITE_TAG   Web Analytics site tag for robertdelanghe.dev.
//   GITHUB_TOKEN                GitHub token that can read traffic (push access) on
//                               the bounded-systems repos and bdelanghe/site.
//   WEBMENTION_IO_TOKEN         webmention.io API token (account not set up yet).
//   OUTSIDE_CONTACT_SELF_LOGINS Comma-separated GitHub logins that are not outside
//                               contact (default: bdelanghe).
//   OUTSIDE_CONTACT_SELF_HOSTS  Comma-separated referrer hosts that are not outside
//                               contact (default: robertdelanghe.dev, its www, localhost).
//
// Network access is injected (`collect({ env, fetch, now })`), so the tests run on
// fixtures and never reach the network.

import { pathToFileURL } from "node:url";

const DAY = 86_400_000;
const WINDOW_DAYS = 7;
const GITHUB_ORG = "bounded-systems";
const EXTRA_REPOS = [["bdelanghe", "site"]];
const CF_GRAPHQL = "https://api.cloudflare.com/client/v4/graphql";
const GH_API = "https://api.github.com";
const WEBMENTION_API = "https://webmention.io/api/mentions.jf2";

const list = (s, fallback) =>
  (s ?? fallback).split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

class Skip extends Error {}

async function getJson(fetch, url, init = {}) {
  const res = await fetch(url, init);
  if (!res.ok) {
    const err = new Error(`${init.method ?? "GET"} ${new URL(url).pathname} returned ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// --- Cloudflare Web Analytics -------------------------------------------------

const CF_QUERY = `query Digest($accountTag: string!, $filter: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      total: rumPageloadEventsAdaptiveGroups(limit: 1, filter: $filter) {
        count
        sum { visits }
      }
      referrers: rumPageloadEventsAdaptiveGroups(limit: 25, filter: $filter, orderBy: [count_DESC]) {
        count
        dimensions { refererHost }
      }
    }
  }
}`;

export async function cloudflare({ env, fetch, since, until, selfHosts }) {
  const missing = ["CF_API_TOKEN", "CF_ACCOUNT_ID", "CF_WEB_ANALYTICS_SITE_TAG"].filter((k) => !env[k]);
  if (missing.length) throw new Skip(`${missing.join(", ")} unset`);
  const body = await getJson(fetch, CF_GRAPHQL, {
    method: "POST",
    headers: { authorization: `Bearer ${env.CF_API_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({
      query: CF_QUERY,
      variables: {
        accountTag: env.CF_ACCOUNT_ID,
        filter: {
          siteTag: env.CF_WEB_ANALYTICS_SITE_TAG,
          datetime_geq: since.toISOString(),
          datetime_lt: until.toISOString(),
        },
      },
    }),
  });
  if (body.errors?.length) throw new Error(`Cloudflare GraphQL: ${body.errors[0].message}`);
  const account = body.data?.viewer?.accounts?.[0];
  if (!account) throw new Error("Cloudflare GraphQL: no account in response");
  const total = account.total?.[0];
  const referrers = (account.referrers ?? [])
    .map((r) => ({ host: (r.dimensions?.refererHost ?? "").toLowerCase(), count: r.count }))
    .filter((r) => r.host && !selfHosts.includes(r.host));
  return { reads: total?.count ?? 0, visits: total?.sum?.visits ?? 0, referrers };
}

// --- GitHub ---------------------------------------------------------------------

const REPO_FIELDS = `nameWithOwner stargazerCount forkCount
  stargazers(last: 100) { edges { starredAt node { login } } }
  forks(first: 100, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { createdAt owner { login } } }`;

const GH_QUERY = `query Digest($org: String!) {
  organization(login: $org) {
    repositories(first: 100, privacy: PUBLIC, isArchived: false) { nodes { ${REPO_FIELDS} } }
  }
  ${EXTRA_REPOS.map(([o, n], i) => `extra${i}: repository(owner: "${o}", name: "${n}") { ${REPO_FIELDS} }`).join("\n  ")}
}`;

export async function github({ env, fetch, since, selfLogins, selfHosts }) {
  if (!env.GITHUB_TOKEN) throw new Skip("GITHUB_TOKEN unset");
  const headers = {
    authorization: `Bearer ${env.GITHUB_TOKEN}`,
    accept: "application/vnd.github+json",
    "user-agent": "outside-contact-digest",
  };
  const gql = await getJson(fetch, `${GH_API}/graphql`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ query: GH_QUERY, variables: { org: GITHUB_ORG } }),
  });
  if (gql.errors?.length) throw new Error(`GitHub GraphQL: ${gql.errors[0].message}`);
  const repos = [
    ...(gql.data?.organization?.repositories?.nodes ?? []),
    ...EXTRA_REPOS.map((_, i) => gql.data?.[`extra${i}`]).filter(Boolean),
  ];

  const outside = (login) => login && !selfLogins.includes(login.toLowerCase());
  const recent = (iso) => Date.parse(iso) >= since.getTime();
  const newStars = [];
  const newForks = [];
  for (const r of repos) {
    for (const e of r.stargazers?.edges ?? []) {
      if (recent(e.starredAt) && outside(e.node?.login)) newStars.push({ repo: r.nameWithOwner, login: e.node.login });
    }
    for (const f of r.forks?.nodes ?? []) {
      if (recent(f.createdAt) && outside(f.owner?.login)) newForks.push({ repo: r.nameWithOwner, login: f.owner.login });
    }
  }

  // Traffic is REST-only and needs push access; a repo without it is counted, not fatal.
  let views = 0;
  let clones = 0;
  let noTraffic = 0;
  const refs = new Map();
  const sinceDay = Date.parse(since.toISOString().slice(0, 10));
  const inWindow = (list) => (list ?? []).filter((d) => Date.parse(d.timestamp) >= sinceDay);
  for (const r of repos) {
    const base = `${GH_API}/repos/${r.nameWithOwner}/traffic`;
    try {
      const [v, c, rf] = await Promise.all([
        getJson(fetch, `${base}/views`, { headers }),
        getJson(fetch, `${base}/clones`, { headers }),
        getJson(fetch, `${base}/popular/referrers`, { headers }),
      ]);
      views += inWindow(v.views).reduce((n, d) => n + d.count, 0);
      clones += inWindow(c.clones).reduce((n, d) => n + d.count, 0);
      for (const x of rf ?? []) {
        const host = String(x.referrer ?? "").toLowerCase();
        // github.com is navigation inside GitHub, not an outside channel.
        if (!host || host === "github.com" || selfHosts.includes(host)) continue;
        refs.set(host, (refs.get(host) ?? 0) + x.count);
      }
    } catch (err) {
      if (err.status === 403 || err.status === 404) noTraffic++;
      else throw err;
    }
  }
  const referrers = [...refs].map(([host, count]) => ({ host, count })).sort((a, b) => b.count - a.count);
  const stars = repos.reduce((n, r) => n + (r.stargazerCount ?? 0), 0);
  const forks = repos.reduce((n, r) => n + (r.forkCount ?? 0), 0);
  return { repos: repos.length, views, clones, stars, forks, newStars, newForks, referrers, noTraffic };
}

// --- webmention.io ------------------------------------------------------------

export async function webmention({ env, fetch, since, selfHosts }) {
  if (!env.WEBMENTION_IO_TOKEN) throw new Skip("not set up (WEBMENTION_IO_TOKEN unset)");
  const url = new URL(WEBMENTION_API);
  url.searchParams.set("token", env.WEBMENTION_IO_TOKEN);
  url.searchParams.set("since", since.toISOString());
  url.searchParams.set("per-page", "100");
  const body = await getJson(fetch, url.toString());
  const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ""; } };
  const mentions = (body.children ?? [])
    .filter((m) => Date.parse(m["wm-received"]) >= since.getTime())
    .filter((m) => !selfHosts.includes(hostOf(m.url ?? m["wm-source"])))
    .map((m) => ({ type: m["wm-property"] ?? "mention", source: m.url ?? m["wm-source"] }));
  return { mentions };
}

// --- digest -------------------------------------------------------------------

const SOURCES = { cloudflare, github, webmention };

export async function collect({ env = {}, fetch, now = Date.now() } = {}) {
  const until = new Date(now);
  const since = new Date(now - WINDOW_DAYS * DAY);
  const ctx = {
    env,
    fetch,
    since,
    until,
    selfLogins: list(env.OUTSIDE_CONTACT_SELF_LOGINS, "bdelanghe"),
    selfHosts: list(env.OUTSIDE_CONTACT_SELF_HOSTS, "robertdelanghe.dev,www.robertdelanghe.dev,localhost"),
  };
  const sources = {};
  for (const [name, fn] of Object.entries(SOURCES)) {
    try {
      sources[name] = { status: "ok", ...(await fn(ctx)) };
    } catch (err) {
      sources[name] = err instanceof Skip
        ? { status: "skipped", reason: err.message }
        : { status: "failed", reason: err.message };
    }
  }

  const cf = sources.cloudflare.status === "ok" ? sources.cloudflare : null;
  const gh = sources.github.status === "ok" ? sources.github : null;
  const wm = sources.webmention.status === "ok" ? sources.webmention : null;
  const externalReferrers = new Set([...(cf?.referrers ?? []), ...(gh?.referrers ?? [])].map((r) => r.host)).size;
  const signals = {
    externalReferrers,
    newStars: gh?.newStars.length ?? 0,
    newForks: gh?.newForks.length ?? 0,
    webmentions: wm?.mentions.length ?? 0,
  };
  const contact = Object.values(signals).some((n) => n > 0);
  const unread = Object.values(sources).filter((s) => s.status !== "ok").length;
  return {
    window: { since: since.toISOString(), until: until.toISOString() },
    contact,
    signals,
    unreadSources: unread,
    sources,
  };
}

export function verdictLine(d) {
  if (d.contact) {
    const s = d.signals;
    const parts = [
      s.externalReferrers && plural(s.externalReferrers, "external referrer"),
      s.newStars && plural(s.newStars, "new star"),
      s.newForks && plural(s.newForks, "new fork"),
      s.webmentions && plural(s.webmentions, "webmention"),
    ].filter(Boolean);
    return `Outside contact this week: yes — ${parts.join(", ")}`;
  }
  const total = Object.keys(d.sources).length;
  if (d.unreadSources === total) return "Outside contact this week: unknown — no source could be read";
  return d.unreadSources
    ? `Outside contact this week: no — ${d.unreadSources} of ${total} sources not read`
    : "Outside contact this week: no";
}

const hosts = (refs) => refs.slice(0, 5).map((r) => `${r.host} ${r.count}`).join(", ");

export function render(d) {
  const lines = [verdictLine(d), `Window: ${d.window.since.slice(0, 10)} to ${d.window.until.slice(0, 10)}.`];
  const { cloudflare: cf, github: gh, webmention: wm } = d.sources;

  if (cf.status === "ok") {
    let l = `Site: ${plural(cf.reads, "read")}, ${plural(cf.visits, "visit")}.`;
    l += cf.referrers.length ? ` Referrers: ${hosts(cf.referrers)}.` : " No external referrers.";
    lines.push(l);
  } else lines.push(`Cloudflare Web Analytics: ${cf.status} — ${cf.reason}.`);

  if (gh.status === "ok") {
    let l = `GitHub: ${plural(gh.views, "view")}, ${plural(gh.clones, "clone")} across ${plural(gh.repos, "repo")}; ${gh.stars} stars, ${gh.forks} forks total.`;
    if (gh.newStars.length) l += ` New stars: ${gh.newStars.map((s) => `${s.login} on ${s.repo}`).join(", ")}.`;
    if (gh.newForks.length) l += ` New forks: ${gh.newForks.map((s) => `${s.login} of ${s.repo}`).join(", ")}.`;
    if (gh.referrers.length) l += ` Referrers (14 days): ${hosts(gh.referrers)}.`;
    if (gh.noTraffic) l += ` Traffic unreadable on ${plural(gh.noTraffic, "repo")}.`;
    lines.push(l);
  } else lines.push(`GitHub: ${gh.status} — ${gh.reason}.`);

  if (wm.status === "ok") {
    lines.push(wm.mentions.length
      ? `webmention.io: ${plural(wm.mentions.length, "mention")}: ${wm.mentions.slice(0, 5).map((m) => m.source).join(", ")}.`
      : "webmention.io: no mentions.");
  } else lines.push(`webmention.io: ${wm.reason}.`);

  return lines.join("\n");
}

async function main(argv) {
  const digest = await collect({ env: process.env, fetch: globalThis.fetch });
  process.stdout.write(argv.includes("--json") ? `${JSON.stringify(digest, null, 2)}\n` : `${render(digest)}\n`);
  return Object.values(digest.sources).some((s) => s.status === "failed") ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2));
}
