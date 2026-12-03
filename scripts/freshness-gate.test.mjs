// node --test scripts/freshness-gate.test.mjs
//
// The gate's verdict depends on the clock, so the logic is tested with `now`
// supplied, against the real incident and the budget's edges, and the CLI is run
// against fixture trees (never the repo's own data/site.json, whose age changes
// every day and would make this test pass or fail by calendar).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cadenceDays, freshness, scheduleCron } from "./freshness-gate.mjs";

const DAY = 86_400_000;
const WEEKLY = "17 8 * * 1";
const SCRIPT = fileURLToPath(new URL("./freshness-gate.mjs", import.meta.url));
const REFRESH_YML = new URL("../.github/workflows/refresh.yml", import.meta.url);

test("the budget comes from refresh.yml's own schedule: weekly, so 15 days", async () => {
  const cron = scheduleCron(await readFile(REFRESH_YML, "utf8"));
  assert.equal(cadenceDays(cron), 7);
  assert.equal(freshness({ generatedAt: new Date(0).toISOString(), cron, now: 0 }).budgetDays, 15);
});

test("cadenceDays reads daily, weekly and monthly crons", () => {
  assert.equal(cadenceDays("0 3 * * *"), 1);
  assert.equal(cadenceDays(WEEKLY), 7);
  assert.equal(cadenceDays("0 3 1 * *"), 31);
});

test("cadenceDays refuses a schedule it cannot measure rather than guessing", () => {
  assert.throws(() => cadenceDays("*/15 * * * *"), /teach cadenceDays/);
  assert.throws(() => cadenceDays("0 3 * * 1-5"), /teach cadenceDays/);
  assert.throws(() => cadenceDays("0 3 * *"), /5-field/);
});

test("the 2026-08 incident fails: a 2026-08-10 corpus built and deployed on 2026-08-27", () => {
  const r = freshness({ generatedAt: "2026-08-10T08:50:18.064Z", cron: WEEKLY, now: Date.parse("2026-08-27T12:00:00Z") });
  assert.equal(r.ok, false);
  assert.ok(r.ageDays > 17 && r.ageDays < 18);
  assert.equal(r.dueBy.toISOString().slice(0, 10), "2026-08-17");
});

test("one missed weekly refresh is tolerated, two are not", () => {
  const at = Date.parse("2026-08-10T08:50:00Z");
  const generatedAt = new Date(at).toISOString();
  const ok = (now) => freshness({ generatedAt, cron: WEEKLY, now }).ok;
  assert.equal(ok(at + 0.5 * DAY), true); // just refreshed
  assert.equal(ok(at + 14 * DAY + 30 * 60_000), true); // one run missed, the next one late
  assert.equal(ok(at + 15 * DAY), true); // the edge of the budget
  assert.equal(ok(at + 15 * DAY + 60_000), false); // two runs missed
});

test("a corpus without a usable generatedAt is an error, not a pass", () => {
  assert.throws(() => freshness({ generatedAt: undefined, cron: WEEKLY, now: Date.now() }), /not a date/);
  assert.throws(() => freshness({ generatedAt: "last week", cron: WEEKLY, now: Date.now() }), /not a date/);
});

// The CLI, end to end, against a fixture tree carrying the real refresh.yml.
async function runGate(generatedAt) {
  const dir = await mkdtemp(join(tmpdir(), "freshness-"));
  await mkdir(join(dir, "data"));
  await mkdir(join(dir, ".github/workflows"), { recursive: true });
  await writeFile(join(dir, "data/site.json"), JSON.stringify({ generatedAt }));
  await writeFile(join(dir, ".github/workflows/refresh.yml"), await readFile(REFRESH_YML, "utf8"));
  // Without GITHUB_ACTIONS, so the deliberate failure below is not annotated
  // onto the CI run as a real stale-corpus error.
  const { GITHUB_ACTIONS: _ga, ...env } = process.env;
  return spawnSync(process.execPath, [SCRIPT], { cwd: dir, env, encoding: "utf8" });
}

test("CLI: a corpus ingested an hour ago passes", async () => {
  const r = await runGate(new Date(Date.now() - 3_600_000).toISOString());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /✓ corpus-freshness/);
});

test("CLI: a corpus three weeks old fails and names the refresh that never landed", async () => {
  const r = await runGate(new Date(Date.now() - 21 * DAY).toISOString());
  assert.equal(r.status, 1);
  assert.match(r.stderr, /✗ corpus-freshness: .* over the 15-day budget/);
  assert.match(r.stderr, /The scheduled refresh due by \d{4}-\d{2}-\d{2} never landed/);
});
