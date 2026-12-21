#!/usr/bin/env node
// pangram-check — fail closed unless Pangram scans every public post as human-written.
//
//   node scripts/pangram-check.mjs --list              print what would be scanned; no key, no network
//   node scripts/pangram-check.mjs                     scan every posts/*.md (the prose that ships)
//   node scripts/pangram-check.mjs posts/a.md          scan only these posts; anything outside posts/ is skipped, never sent
//   node scripts/pangram-check.mjs --verify [posts…]   no key, no network: check the committed verdicts (CI)
//   node scripts/pangram-check.mjs --text-file f --json   judge one plain text (or - for stdin); JSON out; never in CI
//
// Only published prose is sent to Pangram, an outside service; drafts and canonical sources are not.
//
// Key: PANGRAM_API_KEY if set, else the stdout of PANGRAM_KEY_CMD (default `pangram-api-key`,
// the phobos wrapper that reads op://Fleet/pangram-api/credential through the read-only
// service account). The key is never printed.
//
// A text fails when fraction_ai + fraction_ai_assisted is over PANGRAM_MAX_AI (default 0.05),
// or when Pangram classes any segment as AI (num_ai_segments > 0).
//
// Fails closed. A missing key, an HTTP error, a timeout, a STAGE_FAILED task, a result
// without the score fields, a score over the threshold, or a spend cap hit all exit non-zero.
// Nothing here ever treats "could not scan" as "passed".
//
// Library use (the microcopy signing flow calls this):
//   import { checkText, createGate } from "./pangram-check.mjs";
//   const v = await checkText(text);   // { ok, share, aiSegments, reason, cached, cost }
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, normalize, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const API = "https://text.external-api.pangram.com";
export const KEY_PATH = "op://Fleet/pangram-api/credential";
export const DEFAULT_KEY_CMD = "pangram-api-key";
export const DEFAULT_MAX_AI = 0.05;
export const MODEL = "pangram-4";
export const USD_PER_100_WORDS = 0.05;
export const DEFAULT_MAX_SPEND = 1;
export const DEFAULT_MAX_MONTH = 5;
/** Local score cache (gitignored): scores for passes and failures, keyed by prose hash, never text. */
export const DEFAULT_CACHE = ".cache/pangram-results.json";
/**
 * The verdict record: committed, public. A pass marker per prose hash and nothing else: no scores,
 * and never a failure. A local post scan writes it; CI --verify reads it.
 */
export const DEFAULT_RECORD = "data/pangram-verdicts.json";
export const DEFAULT_LEDGER = ".cache/pangram-ledger.json";

export const wordCount = (text) => (text.match(/\S+/g) ?? []).length;
/** Estimated realtime cost of scanning this text, in USD. */
export const cost = (text) => (wordCount(text) / 100) * USD_PER_100_WORDS;
/** Normalize prose so whitespace-only edits do not cost a rescan. */
export const normalizeText = (text) => text.replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
/** Cache key: the same prose under the same model is never paid for twice. */
export const hashText = (text) => createHash("sha256").update(`${MODEL}\n${normalizeText(text)}`).digest("hex");
const month = (now = new Date()) => now.toISOString().slice(0, 7);
const usd = (x) => `$${x.toFixed(2)}`;
const pct = (x) => `${(x * 100).toFixed(1)}%`;

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** The body of a markdown file without its leading `---` frontmatter block. */
export function stripFrontmatter(src) {
  const m = src.match(FRONTMATTER);
  return (m ? src.slice(m[0].length) : src).trim();
}

/** Top-level `key: value` pairs of the frontmatter, as lower-cased trimmed strings. */
export function frontmatter(src) {
  const m = src.match(FRONTMATTER);
  const out = {};
  for (const line of m ? m[1].split(/\r?\n/) : []) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (kv) out[kv[1].toLowerCase()] = kv[2].replace(/^["']|["']$/g, "").trim();
  }
  return out;
}

/**
 * The prose a reader sees: no code, comments, images, quotes, nav or footer, and link
 * text without its URL. Quoted and code text is not the author's prose, so it is not scanned.
 */
export function extractProse(body) {
  return normalizeText(
    body
      .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(nav|footer|script|style)\b[\s\S]*?<\/\1>/gi, "")
      .replace(/^\s*!\[[^\]]*\]\([^)]*\)\s*$/gm, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/^\s*>.*$/gm, "")
      .replace(/`[^`\n]*`/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, ""),
  );
}

/**
 * Why a file is not scanned, or null when it is. Only prose that ships goes to Pangram (an
 * outside service): every posts/*.md, which build.mjs publishes whatever its name or
 * frontmatter (index and listing pages are generated, never read from posts/), so no post is
 * ever skipped. Anything else, unpublished drafts included, is never sent.
 */
export function skipReason(path, _fm) {
  const parts = normalize(path).split("/");
  if (parts.length === 2 && parts[0] === "posts" && parts[1].endsWith(".md")) return null;
  return "not a published post (only posts/*.md is sent to Pangram)";
}

/** Every file the gate covers by default: posts/*.md, the prose that ships. */
export async function defaultTargets(root) {
  const out = [];
  for (const f of await readdir(join(root, "posts")).catch(() => [])) {
    if (f.endsWith(".md")) out.push(join("posts", f));
  }
  return out.sort();
}

/** Decide one Pangram result. Anything missing a score is a failure, never a pass. */
export function verdict(result, maxAi = DEFAULT_MAX_AI) {
  // Strict: only real numbers in range count. Number(null), Number("") and Number(false) are 0,
  // so coercion would turn a missing score into a pass.
  const fraction = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
  const ai = result?.fraction_ai;
  const assisted = result?.fraction_ai_assisted;
  const aiSegments = result?.num_ai_segments;
  if (!fraction(ai) || !fraction(assisted) || !(Number.isInteger(aiSegments) && aiSegments >= 0)) {
    return { ok: false, share: null, aiSegments: null, reason: "result lacks a valid fraction_ai, fraction_ai_assisted (0..1) or num_ai_segments (integer >= 0)" };
  }
  const share = ai + assisted;
  if (share > maxAi) return { ok: false, share, aiSegments, reason: `AI share ${pct(share)} is over the ${pct(maxAi)} limit` };
  if (aiSegments > 0) return { ok: false, share, aiSegments, reason: `${aiSegments} segment(s) classed AI (AI share ${pct(share)})` };
  return { ok: true, share, aiSegments, reason: `AI share ${pct(share)}` };
}

/** Submit text to Pangram and poll until the task finishes. Throws on any failure. */
export async function scan(text, { key, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 2000, timeoutMs = 120000 } = {}) {
  const headers = { "x-api-key": key, "content-type": "application/json" };
  const sent = await fetchImpl(`${API}/task`, {
    method: "POST",
    headers,
    body: JSON.stringify({ text, model: MODEL, public_dashboard_link: false }),
  });
  if (sent.status === 402) throw new Error("Pangram says insufficient API credits (HTTP 402); add credits at https://www.pangram.com/apikey");
  if (!sent.ok) throw new Error(`POST /task returned HTTP ${sent.status}`);
  const { task_id: id } = await sent.json();
  if (!id) throw new Error("POST /task returned no task_id");
  for (let waited = 0; waited <= timeoutMs; waited += pollMs) {
    const res = await fetchImpl(`${API}/task/${encodeURIComponent(id)}`, { headers });
    if (!res.ok) throw new Error(`GET /task/${id} returned HTTP ${res.status}`);
    const body = await res.json();
    if (body.stage === "STAGE_SUCCESS") return body;
    if (body.stage === "STAGE_FAILED") throw new Error(`Pangram task failed: ${body.headline || "no reason given"}`);
    await sleep(pollMs);
  }
  throw new Error(`Pangram task ${id} did not finish within ${timeoutMs / 1000}s`);
}

/** The API key: PANGRAM_API_KEY, else the stdout of PANGRAM_KEY_CMD. Null when neither yields one. */
export async function resolveKey(env = process.env, { run = execFileText } = {}) {
  if (env.PANGRAM_API_KEY) return env.PANGRAM_API_KEY;
  const cmd = env.PANGRAM_KEY_CMD ?? DEFAULT_KEY_CMD;
  if (!cmd) return null;
  const out = await run(cmd).catch(() => "");
  return out.trim() || null;
}

const execFileText = (cmd) =>
  new Promise((resolve, reject) =>
    execFile(cmd, [], { timeout: 30000, maxBuffer: 64 * 1024 }, (err, stdout) => (err ? reject(new Error(`${cmd} failed`)) : resolve(stdout))),
  );

const readJson = (path) => readFile(path, "utf8").then((s) => JSON.parse(s), () => ({}));

/**
 * A gate with a result cache and a spend ledger. check(text) scans unseen prose,
 * reuses cached scores, and enforces the per-run and per-month caps before paying.
 * Call save() once at the end to persist the cache and ledger.
 */
export async function createGate({
  key,
  cachePath = DEFAULT_CACHE,
  ledgerPath = DEFAULT_LEDGER,
  recordPath = null,
  maxAi = DEFAULT_MAX_AI,
  maxSpend = DEFAULT_MAX_SPEND,
  maxMonth = DEFAULT_MAX_MONTH,
  scanOpts = {},
  now = () => new Date(),
} = {}) {
  const cache = await readJson(cachePath);
  const ledger = await readJson(ledgerPath);
  // The public record gets a pass marker only, and only when the verdict passed.
  const record = recordPath ? await readJson(recordPath) : null;
  const mark = (h, v) => {
    if (record && v.ok) record[h] = { pass: true, model: MODEL, max_ai: maxAi, checked: now().toISOString().slice(0, 10) };
    return v;
  };
  let spent = 0;
  return {
    get spent() {
      return spent;
    },
    monthSpent: () => Number(ledger[month(now())] ?? 0),
    async check(text) {
      const prose = normalizeText(text);
      if (!prose) return { ok: false, share: null, aiSegments: null, reason: "no prose to scan", cached: false, cost: 0 };
      const h = hashText(prose);
      const scores = (r) => ({ fraction_ai: r.fraction_ai, fraction_ai_assisted: r.fraction_ai_assisted, num_ai_segments: Number(r.num_ai_segments ?? 0) });
      if (cache[h]) return mark(h, { ...verdict(cache[h], maxAi), ...scores(cache[h]), key: h, cached: true, cost: 0 });
      if (!key) throw new Error(`no Pangram key: set PANGRAM_API_KEY or PANGRAM_KEY_CMD (key at ${KEY_PATH})`);
      const price = cost(prose);
      if (spent + price > maxSpend) {
        throw new Error(`spend cap: scanning would bring this run to ${usd(spent + price)}, over the ${usd(maxSpend)} cap (PANGRAM_MAX_SPEND)`);
      }
      const m = month(now());
      const monthSpent = Number(ledger[m] ?? 0);
      if (monthSpent + price > maxMonth) {
        throw new Error(`monthly cap: scanning would bring ${m} to ${usd(monthSpent + price)}, over the ${usd(maxMonth)} cap (PANGRAM_MAX_MONTH)`);
      }
      // Count the spend before the call: a scan that fails after the POST may still be billed.
      spent += price;
      ledger[m] = Number((monthSpent + price).toFixed(4));
      const result = await scan(prose, { key, ...scanOpts });
      const v = verdict(result, maxAi);
      // Keep only the score fields: the cache never holds the text.
      if (v.share !== null) cache[h] = { ...scores(result), model: MODEL, checked: now().toISOString().slice(0, 10) };
      return mark(h, { ...v, ...(v.share !== null ? scores(result) : {}), key: h, cached: false, cost: price });
    },
    async save() {
      const stores = [[cachePath, cache], [ledgerPath, ledger]];
      if (record) stores.push([recordPath, record]);
      for (const [p, data] of stores) {
        await mkdir(dirname(p), { recursive: true });
        await writeFile(p, JSON.stringify(data, null, 1));
      }
    },
  };
}

/** One-shot check of a piece of text. Fails closed: errors come back as ok:false, never thrown. */
export async function checkText(text, opts = {}) {
  const env = opts.env ?? process.env;
  try {
    const gate = await createGate({ ...opts, key: opts.key ?? (await resolveKey(env)) });
    const v = await gate.check(text);
    await gate.save();
    return v;
  } catch (e) {
    return { ok: false, share: null, aiSegments: null, reason: e.message, cached: false, cost: 0 };
  }
}

/**
 * The prose a file is judged on: always its own. A canonical: source is never read or sent;
 * a crosspost with the same prose hashes the same and reuses the recorded verdict.
 */
async function proseFor(_root, _path, src, _fm) {
  return { prose: extractProse(stripFrontmatter(src)), via: null };
}

function numberEnv(env, name, fallback, max = Infinity) {
  if (env[name] === undefined) return fallback;
  const n = Number(env[name]);
  if (!Number.isFinite(n) || n < 0 || n > max) throw new Error(`${name} must be a number from 0 to ${max}, got "${env[name]}"`);
  return n;
}

/**
 * `--text-file <path|-> [--json]`: judge one plain text (no markdown stripping). With --json, prints
 * {sha256, words, fraction_ai, fraction_ai_assisted, num_ai_segments, pass, reason, cached, cost},
 * where sha256 is of the text exactly as read. Exit 0 pass, 1 fail, 2 no key, bad input or any error.
 */
async function textFileMode(argv, env, opts) {
  const path = argv[argv.indexOf("--text-file") + 1];
  const asJson = argv.includes("--json");
  const root = opts.root ?? process.cwd();
  const emit = (o, code) => {
    if (asJson) console.log(JSON.stringify(o));
    else console[code ? "error" : "log"](`${o.pass ? "ok  " : "FAIL"} ${path}: ${o.reason}`);
    return code;
  };
  if (!path || path.startsWith("--")) return emit({ pass: false, reason: "--text-file needs a path or -" }, 2);
  const text = await (path === "-" ? readStdin() : readFile(resolve(root, path), "utf8")).catch(() => null);
  if (text === null) return emit({ pass: false, reason: `cannot read ${path}` }, 2);
  const base = { sha256: createHash("sha256").update(text).digest("hex"), words: wordCount(text) };
  let gate;
  try {
    const key = await (opts.resolveKey ?? resolveKey)(env);
    gate = await createGate({
      key,
      cachePath: resolve(root, env.PANGRAM_CACHE ?? DEFAULT_CACHE),
      ledgerPath: resolve(root, env.PANGRAM_LEDGER ?? DEFAULT_LEDGER),
      maxAi: numberEnv(env, "PANGRAM_MAX_AI", DEFAULT_MAX_AI, 1),
      maxSpend: numberEnv(env, "PANGRAM_MAX_SPEND", DEFAULT_MAX_SPEND),
      maxMonth: numberEnv(env, "PANGRAM_MAX_MONTH", DEFAULT_MAX_MONTH),
      scanOpts: opts.scan,
      now: opts.now,
    });
    const v = await gate.check(text);
    await gate.save();
    const { fraction_ai = null, fraction_ai_assisted = null, num_ai_segments = null } = v;
    const out = { ...base, fraction_ai, fraction_ai_assisted, num_ai_segments, pass: v.ok, reason: v.reason, cached: v.cached, cost: v.cost };
    return emit(out, v.ok ? 0 : v.share === null ? 2 : 1);
  } catch (e) {
    await gate?.save().catch(() => {});
    return emit({ ...base, fraction_ai: null, fraction_ai_assisted: null, num_ai_segments: null, pass: false, reason: e.message }, 2);
  }
}

const readStdin = async () => {
  let s = "";
  for await (const chunk of process.stdin) s += chunk;
  return s;
};

/**
 * `--verify`: no key, no network. Every planned file's prose must already have a passing verdict
 * in the committed verdict record (PANGRAM_RECORD, default data/pangram-verdicts.json): a pass marker
 * for its hash, from this model, at a threshold no looser than today's. A local scan writes it. CI runs
 * this, so the key never leaves the machine that scans.
 */
async function verifyMode(root, plan, env, failed, total) {
  let maxAi;
  try {
    maxAi = numberEnv(env, "PANGRAM_MAX_AI", DEFAULT_MAX_AI, 1);
  } catch (e) {
    console.error(`pangram-check: ${e.message}`);
    return 2;
  }
  const recordName = env.PANGRAM_RECORD ?? DEFAULT_RECORD;
  const record = await readJson(resolve(root, recordName));
  for (const { t, src, fm } of plan) {
    const { prose } = await proseFor(root, t, src, fm);
    const entry = prose ? record[hashText(prose)] : null;
    const valid = entry?.pass === true && entry.model === MODEL && typeof entry.max_ai === "number" && entry.max_ai <= maxAi;
    if (!valid) {
      console.error(`FAIL ${t}: no passing Pangram record for this exact prose; scan it locally (npm run check:pangram -- ${t}) and commit ${recordName}`);
      failed++;
      continue;
    }
    console.log(`ok   ${t}: recorded pass${entry.checked ? ` of ${entry.checked}` : ""}`);
  }
  if (failed) console.error(`pangram-check: ${failed} of ${total} failed verification`);
  return failed ? 1 : 0;
}

export async function main(argv = process.argv.slice(2), env = process.env, opts = {}) {
  if (argv.includes("--text-file")) return textFileMode(argv, env, opts);
  const list = argv.includes("--list");
  const files = argv.filter((a) => !a.startsWith("--"));
  const root = opts.root ?? process.cwd();
  const targets = files.length ? files : await defaultTargets(root);
  const plan = [];
  let failed = 0;
  for (const t of targets) {
    const src = await readFile(join(root, t), "utf8").catch(() => null);
    if (src === null) {
      console.error(`FAIL ${t}: cannot read file`);
      failed++;
      continue;
    }
    const fm = frontmatter(src);
    const skip = skipReason(t, fm);
    if (skip) console.log(`skip ${t}: ${skip}`);
    else plan.push({ t, src, fm });
  }
  if (list) {
    for (const { t } of plan) console.log(t);
    return 0;
  }
  if (!plan.length) {
    console.log("pangram-check: no posts to scan");
    return failed ? 1 : 0;
  }
  if (argv.includes("--verify")) return verifyMode(root, plan, env, failed, targets.length);
  let maxAi, maxSpend, maxMonth;
  try {
    maxAi = numberEnv(env, "PANGRAM_MAX_AI", DEFAULT_MAX_AI, 1);
    maxSpend = numberEnv(env, "PANGRAM_MAX_SPEND", DEFAULT_MAX_SPEND);
    maxMonth = numberEnv(env, "PANGRAM_MAX_MONTH", DEFAULT_MAX_MONTH);
  } catch (e) {
    console.error(`pangram-check: ${e.message}`);
    return 2;
  }
  const key = await (opts.resolveKey ?? resolveKey)(env);
  if (!key) {
    console.error(
      `pangram-check: no Pangram key, so nothing can be scanned and nothing may publish.\n` +
        `Set PANGRAM_API_KEY, or put the phobos wrapper \`${env.PANGRAM_KEY_CMD ?? DEFAULT_KEY_CMD}\` (reads ${KEY_PATH}) on PATH.`,
    );
    return 2;
  }
  const gate = await createGate({
    key,
    // resolve, not join: absolute paths work too.
    cachePath: resolve(root, env.PANGRAM_CACHE ?? DEFAULT_CACHE),
    ledgerPath: resolve(root, env.PANGRAM_LEDGER ?? DEFAULT_LEDGER),
    // Post scans also write pass markers to the committed record; scores stay in the local cache.
    recordPath: resolve(root, env.PANGRAM_RECORD ?? DEFAULT_RECORD),
    maxAi,
    maxSpend,
    maxMonth,
    scanOpts: opts.scan,
    now: opts.now,
  });
  for (const { t, src, fm } of plan) {
    try {
      const { prose, via } = await proseFor(root, t, src, fm);
      if (!prose) throw new Error("no prose after frontmatter, code and quotes are removed");
      const v = await gate.check(prose);
      const note = `${wordCount(prose)} words, ${v.cached ? "cached, $0.00" : usd(v.cost)}${via ? `, canonical ${via}` : ""}`;
      console.log(`${v.ok ? "ok  " : "FAIL"} ${t}: ${v.reason} (${note})`);
      if (!v.ok) failed++;
    } catch (e) {
      console.error(`FAIL ${t}: ${e.message}`);
      failed++;
    }
  }
  await gate.save().catch((e) => console.error(`pangram-check: could not save cache: ${e.message}`));
  console.log(`pangram-check: run cost ${usd(gate.spent)} of ${usd(maxSpend)} cap; month ${usd(gate.monthSpent())} of ${usd(maxMonth)}`);
  if (failed) console.error(`pangram-check: ${failed} of ${targets.length} failed`);
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(await main());
}
