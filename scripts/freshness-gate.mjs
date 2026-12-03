#!/usr/bin/env node
// corpus-freshness gate — data/site.json must be younger than two refresh cycles.
//
// refresh.yml died on a 401 every Monday from 2026-08-17 (site#283), and for weeks
// nothing objected: the site kept building, passing every gate, signing and
// deploying 2026-08-10 data, because nothing took the corpus's age as an input
// (site#284). This does. fetch.mjs stamps `generatedAt` on every ingest and every
// successful refresh commits it, so its age is how long the refresh has been
// failing. The budget is two cycles plus a day: one missed (or late) run passes,
// two missed runs fail.
//
// The cycle is read from refresh.yml's own cron, not restated here, so moving the
// schedule moves the budget with it.
//
// Runs in `prebuild` (local builds, and the PR jobs that `npm run build`) and as
// the first step of deploy.yml, whose nix build never runs npm's prebuild.
// Unblock it by refreshing, never by editing the stamp: the stamp is the signal.

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const DAY = 86_400_000;

/** Days between runs of a 5-field cron, for the shapes a refresh schedule uses. */
export function cadenceDays(cron) {
  const f = String(cron).trim().split(/\s+/);
  if (f.length !== 5) throw new Error(`not a 5-field cron: "${cron}"`);
  const [min, hour, dom, month, dow] = f;
  const one = /^\d+$/;
  if (one.test(min) && one.test(hour) && month === "*") {
    if (dom === "*" && dow === "*") return 1; // daily
    if (dom === "*" && one.test(dow)) return 7; // weekly, one weekday
    if (one.test(dom) && dow === "*") return 31; // monthly: the longest month
  }
  throw new Error(`cannot read a cadence from cron "${cron}": teach cadenceDays() this shape`);
}

/** The first `- cron:` entry of a workflow's schedule. */
export function scheduleCron(workflowYaml) {
  const m = workflowYaml.match(/^\s*-\s*cron:\s*["']([^"']+)["']/m);
  if (!m) throw new Error("no `- cron:` schedule in the workflow");
  return m[1];
}

/** The corpus's age against a budget of two refresh cycles plus a day. */
export function freshness({ generatedAt, cron, now }) {
  const at = Date.parse(generatedAt);
  if (Number.isNaN(at)) throw new Error(`generatedAt is not a date: ${JSON.stringify(generatedAt)}`);
  const cycleDays = cadenceDays(cron);
  const budgetDays = 2 * cycleDays + 1;
  const ageDays = (now - at) / DAY;
  return { ok: ageDays <= budgetDays, ageDays, cycleDays, budgetDays, dueBy: new Date(at + cycleDays * DAY) };
}

async function main() {
  const site = JSON.parse(await readFile("data/site.json", "utf8"));
  const cron = scheduleCron(await readFile(".github/workflows/refresh.yml", "utf8"));
  const r = freshness({ generatedAt: site.generatedAt, cron, now: Date.now() });
  const day = (d) => d.toISOString().slice(0, 10);
  const age = `${r.ageDays.toFixed(1)} days ago`;
  const budget = `${r.budgetDays}-day budget (two ${r.cycleDays}-day refresh cycles + 1)`;
  if (r.ok) {
    console.log(`✓ corpus-freshness: data/site.json ingested ${day(new Date(site.generatedAt))}, ${age}, within the ${budget}.`);
    return;
  }
  const runs = process.env.GITHUB_REPOSITORY
    ? `${process.env.GITHUB_SERVER_URL || "https://github.com"}/${process.env.GITHUB_REPOSITORY}/actions/workflows/refresh.yml`
    : "gh run list --workflow refresh.yml";
  const msg =
    `data/site.json was ingested ${day(new Date(site.generatedAt))}, ${age}: over the ${budget}. ` +
    `The scheduled refresh due by ${day(r.dueBy)} never landed. Its runs: ${runs}`;
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=stale corpus::${msg}`);
  console.error(
    `✗ corpus-freshness: ${msg}\n\n` +
      "  Fix the refresh, then run it: gh workflow run refresh.yml (or refresh locally per\n" +
      "  SYSTEM.md). Don't hand-edit generatedAt: its age is the only signal that the\n" +
      "  refresh stopped.\n",
  );
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
