import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  stripFrontmatter,
  frontmatter,
  extractProse,
  skipReason,
  verdict,
  scan,
  main,
  defaultTargets,
  resolveKey,
  createGate,
  checkText,
  hashText,
} from "./pangram-check.mjs";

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

const done = (ai, assisted, segs = 0) => ({ stage: "STAGE_SUCCESS", fraction_ai: ai, fraction_ai_assisted: assisted, num_ai_segments: segs });
const tmp = () => mkdtemp(join(tmpdir(), "pangram-"));

test("stripFrontmatter drops the leading block only", () => {
  assert.equal(stripFrontmatter("---\ntitle: x\n---\nHello\n"), "Hello");
  assert.equal(stripFrontmatter("no frontmatter"), "no frontmatter");
});

test("frontmatter reads top-level keys", () => {
  assert.deepEqual(frontmatter('---\ntitle: "A b"\nstatus: ready\n---\nx'), { title: "A b", status: "ready" });
  assert.deepEqual(frontmatter("none"), {});
});

test("extractProse keeps prose and link text, drops code, quotes, images, comments, nav", () => {
  const body = [
    "Intro with [a link](https://x.y) and `code`.",
    "```js",
    "const secret = 1;",
    "```",
    "> quoted words",
    "![alt](img.png)",
    "<!-- note -->",
    "<nav>Home | Posts</nav>",
    "Closing line.",
  ].join("\n");
  assert.equal(extractProse(body), "Intro with a link and .\n\n\n\n\n\nClosing line.".replace(/\n{3,}/g, "\n\n"));
});

test("skipReason: every posts/*.md is scanned whatever its name or frontmatter; nothing else is sent", () => {
  // build.mjs publishes every posts/*.md, so none may be skipped (review fix 3).
  for (const [p, fm] of [["posts/index.md", {}], ["posts/a.md", { type: "listing" }], ["posts/a.md", { type: "index" }], ["posts/a.md", { status: "wip" }], ["posts/a.md", { status: "draft" }], ["posts/a.md", {}]]) {
    assert.equal(skipReason(p, fm), null, `${p} ${JSON.stringify(fm)}`);
  }
  // Unpublished drafts and anything outside posts/ never go to Pangram.
  assert.match(skipReason("drafts/d/draft.md", { status: "ready" }), /not a published post/);
  assert.match(skipReason("drafts/d/draft.md", {}), /not a published post/);
  assert.match(skipReason("pages/about.md", {}), /not a published post/);
  assert.match(skipReason("posts/sub/a.md", {}), /not a published post/);
});

test("verdict passes under the limit and fails over it", () => {
  assert.equal(verdict(done(0, 0)).ok, true);
  assert.equal(verdict(done(0.02, 0.02)).ok, true);
  assert.equal(verdict(done(0.04, 0.02)).ok, false);
  assert.equal(verdict(done(0.1, 0), 0.2).ok, true);
});

test("verdict fails when any segment is classed AI, even under the share limit", () => {
  const v = verdict(done(0.01, 0, 1));
  assert.equal(v.ok, false);
  assert.match(v.reason, /1 segment/);
});

test("verdict fails closed when the scores are missing", () => {
  assert.equal(verdict({}).ok, false);
  assert.equal(verdict({ fraction_ai: 0 }).ok, false);
  assert.equal(verdict(null).ok, false);
});

test("verdict rejects anything that is not a real number in range (no coercion to 0)", () => {
  // Number(null), Number("") and Number(false) are 0; each of these must fail (review fix 2).
  const ok = { fraction_ai: 0, fraction_ai_assisted: 0, num_ai_segments: 0 };
  assert.equal(verdict(ok).ok, true);
  for (const bad of [null, "", "0", false, -0.1, 1.5, NaN, Infinity, undefined]) {
    assert.equal(verdict({ ...ok, fraction_ai: bad }).ok, false, `fraction_ai ${String(bad)}`);
    assert.equal(verdict({ ...ok, fraction_ai_assisted: bad }).ok, false, `fraction_ai_assisted ${String(bad)}`);
  }
  for (const bad of [null, "", "0", false, -1, 0.5, NaN, undefined]) {
    assert.equal(verdict({ ...ok, num_ai_segments: bad }).ok, false, `num_ai_segments ${String(bad)}`);
  }
  const { num_ai_segments: _, ...noSegments } = ok;
  assert.equal(verdict(noSegments).ok, false, "a missing num_ai_segments is not 0");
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
  await assert.rejects(scan("t", { key: "k", ...stub([], { postStatus: 402 }), sleep: noSleep }), /credits/);
  await assert.rejects(scan("t", { key: "k", ...stub([500]), sleep: noSleep }), /HTTP 500/);
  await assert.rejects(
    scan("t", { key: "k", ...stub([{ stage: "STAGE_RUNNING" }]), sleep: noSleep, pollMs: 10, timeoutMs: 30 }),
    /did not finish/,
  );
});

test("resolveKey prefers PANGRAM_API_KEY, else runs PANGRAM_KEY_CMD, else null", async () => {
  const run = async (cmd) => (cmd === "wrap" ? "from-cmd\n" : Promise.reject(new Error("no")));
  assert.equal(await resolveKey({ PANGRAM_API_KEY: "env" }, { run }), "env");
  assert.equal(await resolveKey({ PANGRAM_KEY_CMD: "wrap" }, { run }), "from-cmd");
  assert.equal(await resolveKey({ PANGRAM_KEY_CMD: "missing" }, { run }), null);
  assert.equal(await resolveKey({ PANGRAM_KEY_CMD: "" }, { run }), null);
});

test("hashText ignores whitespace-only differences", () => {
  assert.equal(hashText("a  b\n\n\n\nc "), hashText("a b\n\nc"));
  assert.notEqual(hashText("a b"), hashText("a c"));
});

test("createGate caches scores (never text) and reuses them for free", async () => {
  const dir = await tmp();
  const opts = { key: "k", cachePath: join(dir, "c.json"), ledgerPath: join(dir, "l.json") };
  const s = stub([done(0, 0)]);
  const g = await createGate({ ...opts, scanOpts: { ...s, sleep: noSleep } });
  const first = await g.check("Some human words here.");
  assert.equal(first.ok, true);
  assert.equal(first.cached, false);
  await g.save();
  const cacheText = await readFile(opts.cachePath, "utf8");
  assert.doesNotMatch(cacheText, /human words/);
  const g2 = await createGate({ ...opts, key: null, scanOpts: { fetchImpl: () => assert.fail("no network on a cache hit") } });
  const again = await g2.check("Some  human words here.");
  assert.equal(again.cached, true);
  assert.equal(again.ok, true);
});

test("createGate enforces the per-run and monthly caps before paying", async () => {
  const dir = await tmp();
  const text = Array(200).fill("word").join(" "); // 200 words = $0.10
  const fetchImpl = () => assert.fail("cap must stop the call");
  const run = await createGate({ key: "k", cachePath: join(dir, "c1.json"), ledgerPath: join(dir, "l1.json"), maxSpend: 0.05, scanOpts: { fetchImpl } });
  await assert.rejects(run.check(text), /spend cap/);
  const ledgerPath = join(dir, "l2.json");
  const now = () => new Date("2026-12-20T00:00:00Z");
  await writeFile(ledgerPath, JSON.stringify({ "2026-12": 4.95 }));
  const mon = await createGate({ key: "k", cachePath: join(dir, "c2.json"), ledgerPath, now, scanOpts: { fetchImpl } });
  await assert.rejects(mon.check(text), /monthly cap/);
  await writeFile(ledgerPath, JSON.stringify({ "2026-11": 4.95 }));
  const s = stub([done(0, 0)]);
  const next = await createGate({ key: "k", cachePath: join(dir, "c3.json"), ledgerPath, now, scanOpts: { ...s, sleep: noSleep } });
  assert.equal((await next.check(text)).ok, true);
  await next.save();
  assert.equal(JSON.parse(await readFile(ledgerPath, "utf8"))["2026-12"], 0.1);
});

test("checkText fails closed instead of throwing", async () => {
  const dir = await tmp();
  const paths = { cachePath: join(dir, "c.json"), ledgerPath: join(dir, "l.json") };
  const noKey = await checkText("hello", { ...paths, env: { PANGRAM_KEY_CMD: "" } });
  assert.equal(noKey.ok, false);
  assert.match(noKey.reason, /no Pangram key/);
  const bad = await checkText("hello", { ...paths, key: "k", scanOpts: { ...stub([{ stage: "STAGE_FAILED" }]), sleep: noSleep } });
  assert.equal(bad.ok, false);
  const good = await checkText("hello", { ...paths, key: "k", scanOpts: { ...stub([done(0, 0)]), sleep: noSleep } });
  assert.deepEqual([good.ok, good.cached], [true, false]);
});

async function fixture() {
  const root = await tmp();
  await mkdir(join(root, "posts"));
  await mkdir(join(root, "drafts", "d1"), { recursive: true });
  await mkdir(join(root, "drafts", "d2"), { recursive: true });
  await writeFile(join(root, "posts", "a.md"), "---\ntitle: A\n---\nBody of a.\n");
  await writeFile(join(root, "posts", "index.md"), "---\ntitle: Index\n---\nList.\n");
  await writeFile(join(root, "posts", "copy.md"), "---\ntitle: Copy\ncanonical: posts/a.md\n---\nBody of a, lightly edited.\n");
  await writeFile(join(root, "drafts", "d1", "draft.md"), "---\ntitle: D\n---\nBody of d.\n");
  await writeFile(join(root, "drafts", "d2", "draft.md"), "---\ntitle: E\nstatus: ready\n---\nBody of e.\n");
  return root;
}

const env = (root, extra = {}) => ({ PANGRAM_API_KEY: "k", PANGRAM_CACHE: join(root, `c-${Math.random()}.json`), PANGRAM_RECORD: join(root, `r-${Math.random()}.json`), PANGRAM_LEDGER: join(root, "l.json"), ...extra });

test("defaultTargets finds every post and no drafts, tolerating missing dirs", async () => {
  const root = await fixture();
  assert.deepEqual(await defaultTargets(root), ["posts/a.md", "posts/copy.md", "posts/index.md"]);
  assert.deepEqual(await defaultTargets(await tmp()), []);
});

test("main --list includes posts/index.md, skips every draft, and needs no key", async () => {
  const root = await fixture();
  const lines = [];
  const log = console.log;
  console.log = (l) => lines.push(l);
  try {
    assert.equal(await main(["--list", "posts/a.md", "posts/index.md", "drafts/d2/draft.md"], {}, { root }), 0);
  } finally {
    console.log = log;
  }
  const listed = lines.filter((l) => !l.startsWith("skip "));
  assert.deepEqual(listed, ["posts/a.md", "posts/index.md"]);
});

test("main exits 2 with no key", async () => {
  const root = await fixture();
  assert.equal(await main([], { PANGRAM_KEY_CMD: "" }, { root }), 2);
});

test("main exits 2 on a bad threshold or cap", async () => {
  const root = await fixture();
  assert.equal(await main([], env(root, { PANGRAM_MAX_AI: "lots" }), { root }), 2);
  assert.equal(await main([], env(root, { PANGRAM_MAX_MONTH: "-1" }), { root }), 2);
});

test("main passes clean text and fails AI text", async () => {
  const root = await fixture();
  const scanOpts = (d) => ({ ...stub([d]), sleep: noSleep });
  assert.equal(await main(["posts/a.md"], env(root), { root, scan: scanOpts(done(0, 0)) }), 0);
  assert.equal(await main(["posts/a.md"], env(root), { root, scan: scanOpts(done(0.9, 0.1)) }), 1);
  assert.equal(await main(["posts/a.md"], env(root), { root, scan: scanOpts(done(0.01, 0, 2)) }), 1);
  assert.equal(await main(["posts/a.md"], env(root), { root, scan: scanOpts({ stage: "STAGE_FAILED" }) }), 1);
  assert.equal(await main(["posts/missing.md"], env(root), { root, scan: scanOpts(done(0, 0)) }), 1);
});

test("main scans a post's own prose and never reads or sends its canonical: source", async () => {
  const root = await fixture();
  const e = env(root);
  assert.equal(await main(["posts/a.md"], e, { root, scan: { ...stub([done(0, 0)]), sleep: noSleep } }), 0);
  // copy.md names posts/a.md as canonical but has its own, different prose: it must be scanned itself.
  const s = stub([done(0, 0)]);
  assert.equal(await main(["posts/copy.md"], e, { root, scan: { ...s, sleep: noSleep } }), 0);
  const sent = JSON.stringify(s.calls);
  assert.match(sent, /lightly edited/);
  assert.doesNotMatch(sent, /Body of a\.\\n|Body of a\."/);
});

async function capture(fn) {
  const lines = [];
  const [log, err] = [console.log, console.error];
  console.log = console.error = (l) => lines.push(l);
  try {
    return { code: await fn(), lines };
  } finally {
    [console.log, console.error] = [log, err];
  }
}

test("--text-file --json reports scores, sha256 and pass, with 0/1/2 exits", async () => {
  const root = await tmp();
  await writeFile(join(root, "t.txt"), "Plain microcopy string.");
  const run = (d, extra = {}) =>
    capture(() => main(["--text-file", "t.txt", "--json"], env(root, extra), { root, scan: { ...stub([d]), sleep: noSleep } }));
  const pass = await run(done(0.01, 0));
  assert.equal(pass.code, 0);
  const o = JSON.parse(pass.lines[0]);
  assert.equal(o.pass, true);
  assert.equal(o.sha256, createHash("sha256").update("Plain microcopy string.").digest("hex"));
  assert.deepEqual([o.words, o.fraction_ai, o.fraction_ai_assisted, o.num_ai_segments], [3, 0.01, 0, 0]);
  const fail = await run(done(0.01, 0, 1), { PANGRAM_CACHE: join(root, "c2.json") });
  assert.equal(fail.code, 1);
  assert.equal(JSON.parse(fail.lines[0]).pass, false);
  const broken = await run({ stage: "STAGE_FAILED" }, { PANGRAM_CACHE: join(root, "c3.json") });
  assert.equal(broken.code, 2);
  const noKey = await capture(() => main(["--text-file", "t.txt", "--json"], { PANGRAM_KEY_CMD: "", PANGRAM_CACHE: join(root, "c4.json"), PANGRAM_LEDGER: join(root, "l4.json") }, { root }));
  assert.equal(noKey.code, 2);
  assert.match(JSON.parse(noKey.lines[0]).reason, /no Pangram key/);
  const capped = await run(done(0, 0), { PANGRAM_CACHE: join(root, "c5.json"), PANGRAM_MAX_SPEND: "0" });
  assert.equal(capped.code, 2);
  assert.match(JSON.parse(capped.lines[0]).reason, /spend cap/);
});

test("importing the module starts no scan", async () => {
  const mod = await import("./pangram-check.mjs?side-effect-check");
  assert.equal(typeof mod.checkText, "function");
});

test("the committed record holds pass markers only: no scores, never a failure", async () => {
  const root = await fixture();
  await writeFile(join(root, "posts", "b.md"), "---\ntitle: B\n---\nBody of b.\n");
  const e = env(root);
  // a passes, b fails (one AI segment); both are scanned in one run.
  const code = await main(["posts/a.md", "posts/b.md"], e, { root, scan: { ...stub([done(0, 0), done(0.01, 0, 1)]), sleep: noSleep } });
  assert.equal(code, 1);
  const rec = JSON.parse(await readFile(e.PANGRAM_RECORD, "utf8"));
  assert.deepEqual(Object.keys(rec), [hashText("Body of a.")], "only the pass is recorded");
  const [entry] = Object.values(rec);
  assert.deepEqual(Object.keys(entry).sort(), ["checked", "max_ai", "model", "pass"]);
  assert.equal(entry.pass, true);
  assert.doesNotMatch(JSON.stringify(rec), /fraction_ai|num_ai_segments|assisted/);
  // Scores for both stay in the local cache only.
  const cache = JSON.parse(await readFile(e.PANGRAM_CACHE, "utf8"));
  assert.equal(Object.keys(cache).length, 2);
  // A cached pass still writes its marker to a fresh record, for free.
  const e2 = { ...e, PANGRAM_RECORD: join(root, "r-fresh.json") };
  assert.equal(await main(["posts/a.md"], e2, { root, scan: { fetchImpl: () => assert.fail("cached") } }), 0);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(e2.PANGRAM_RECORD, "utf8"))), [hashText("Body of a.")]);
});

test("--verify needs no key: passes on a recorded pass, fails on missing, stale or invalid markers", async () => {
  const root = await fixture();
  const e = env(root);
  // A local scan records the pass marker.
  assert.equal(await main(["posts/a.md"], e, { root, scan: { ...stub([done(0, 0)]), sleep: noSleep } }), 0);
  const rec = JSON.parse(await readFile(e.PANGRAM_RECORD, "utf8"));
  const [entry] = Object.values(rec);
  assert.equal(entry.model, "pangram-4");
  assert.match(entry.checked, /^\d{4}-\d{2}-\d{2}$/);
  const ci = { PANGRAM_RECORD: e.PANGRAM_RECORD, PANGRAM_KEY_CMD: "" };
  const noNet = { resolveKey: () => assert.fail("verify must not look for a key"), scan: { fetchImpl: () => assert.fail("verify must not call Pangram") } };
  assert.equal(await main(["--verify", "posts/a.md"], ci, { root, ...noNet }), 0);
  // Never scanned: fails.
  assert.equal(await main(["--verify", "posts/index.md"], ci, { root, ...noNet }), 1);
  // Prose edited after the scan: the hash no longer matches, so it fails.
  await writeFile(join(root, "posts", "a.md"), "---\ntitle: A\n---\nBody of a, edited after the scan.\n");
  assert.equal(await main(["--verify", "posts/a.md"], ci, { root, ...noNet }), 1);
  // Invalid markers fail: not pass:true, another model, a looser threshold, or scores instead of a marker.
  const h = hashText("Body of a, edited after the scan.");
  const good = { pass: true, model: "pangram-4", max_ai: 0.05, checked: "2026-12-20" };
  for (const bad of [{ ...good, pass: "true" }, { ...good, pass: false }, { ...good, model: "pangram-3" }, { ...good, max_ai: 0.5 }, { fraction_ai: 0, fraction_ai_assisted: 0, num_ai_segments: 0 }]) {
    await writeFile(e.PANGRAM_RECORD, JSON.stringify({ [h]: bad }));
    assert.equal(await main(["--verify", "posts/a.md"], ci, { root, ...noNet }), 1, JSON.stringify(bad));
  }
  await writeFile(e.PANGRAM_RECORD, JSON.stringify({ [h]: good }));
  assert.equal(await main(["--verify", "posts/a.md"], ci, { root, ...noNet }), 0);
});

test("pangram.yml lists renamed posts and odd file names exactly (review fixes 1 and 4)", async () => {
  const { execFileSync } = await import("node:child_process");
  const wf = await readFile(new URL("../.github/workflows/pangram.yml", import.meta.url), "utf8");
  assert.doesNotMatch(wf, /SC2086/, "no unquoted, glob-expanding file list");
  const block = wf.match(/# list:begin\n([\s\S]*?)\n\s*# list:end/);
  assert.ok(block, "the workflow marks its file-list block");
  const line = block[1].split("\n").map((l) => l.trim()).join("\n");
  assert.match(line, /mapfile -d ''/);
  assert.doesNotMatch(line, /<\(/, "no process substitution: its exit status is invisible to set -e");
  const root = await tmp();
  const git = (...a) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
  git("init", "-q");
  await mkdir(join(root, "posts"));
  await writeFile(join(root, "posts", "old.md"), "Body.\n");
  await writeFile(join(root, "posts", "gone.md"), "Gone.\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  git("mv", "posts/old.md", "posts/new.md");
  await writeFile(join(root, "posts", "new.md"), "Body, edited after the rename.\n");
  await writeFile(join(root, "posts", "[o]ld.md"), "Glob-shaped name.\n");
  await writeFile(join(root, "posts", "with space.md"), "Spaced.\n");
  git("rm", "-q", "posts/gone.md");
  git("add", "-A");
  git("commit", "-qm", "head");
  const script = `set -euo pipefail\n${line.trim()}\nprintf '%s\\n' "\${files[@]}"`;
  const out = execFileSync("bash", ["-c", script], { cwd: root, env: { ...process.env, BASE_SHA: base }, encoding: "utf8" });
  assert.deepEqual(out.trim().split("\n").sort(), ["posts/[o]ld.md", "posts/new.md", "posts/with space.md"]);
  // A failed git diff (an unreachable BASE_SHA) must fail the step, not read as "no posts changed".
  const failing = `set -euo pipefail\n${line}\necho reached-after-list`;
  let threw = null;
  try {
    execFileSync("bash", ["-c", failing], { cwd: root, env: { ...process.env, BASE_SHA: "0".repeat(40) }, encoding: "utf8", stdio: "pipe" });
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, "the list block must exit non-zero when git diff fails");
  assert.doesNotMatch(String(threw.stdout), /reached-after-list/);
});
