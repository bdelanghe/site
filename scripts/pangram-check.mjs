#!/usr/bin/env node
// pangram-check — fail closed unless Pangram scans every public post as human-written.
//
//   node scripts/pangram-check.mjs --list              print what would be scanned; no key, no network
//   node scripts/pangram-check.mjs                     scan posts/*.md and drafts/*/draft.md
//   node scripts/pangram-check.mjs posts/a.md b.md     scan only these files (CI passes the changed ones)
//
// Key: PANGRAM_API_KEY (op://Fleet/pangram-api/credential). Threshold: PANGRAM_MAX_AI,
// the largest share of AI-generated plus AI-assisted text allowed, default 0.05.
//
// Fails closed. A missing key, an HTTP error, a timeout, a STAGE_FAILED task, a result
// without the score fields, or a score over the threshold all exit non-zero. Nothing here
// ever treats "could not scan" as "passed". See docs/pangram-gate.md.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const API = "https://text.external-api.pangram.com";
export const KEY_PATH = "op://Fleet/pangram-api/credential";
export const DEFAULT_MAX_AI = 0.05;

/** The body of a markdown file without its leading `---` frontmatter block. */
export function stripFrontmatter(src) {
  const m = src.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  return (m ? src.slice(m[0].length) : src).trim();
}

/** Every file the gate covers by default: posts/*.md and drafts/<slug>/draft.md. */
export async function defaultTargets(root) {
  const out = [];
  for (const f of await readdir(join(root, "posts")).catch(() => [])) {
    if (f.endsWith(".md")) out.push(join("posts", f));
  }
  for (const d of await readdir(join(root, "drafts")).catch(() => [])) {
    const p = join("drafts", d, "draft.md");
    if (await readFile(join(root, p)).then(() => true, () => false)) out.push(p);
  }
  return out.sort();
}

/** Decide one Pangram result. Anything missing a score is a failure, never a pass. */
export function verdict(result, maxAi = DEFAULT_MAX_AI) {
  const ai = Number(result?.fraction_ai);
  const assisted = Number(result?.fraction_ai_assisted);
  if (!Number.isFinite(ai) || !Number.isFinite(assisted)) {
    return { ok: false, share: null, reason: "result has no fraction_ai / fraction_ai_assisted" };
  }
  const share = ai + assisted;
  return share > maxAi
    ? { ok: false, share, reason: `AI share ${pct(share)} is over the ${pct(maxAi)} limit` }
    : { ok: true, share, reason: `AI share ${pct(share)}` };
}

const pct = (x) => `${(x * 100).toFixed(1)}%`;

/** Submit text to Pangram and poll until the task finishes. Throws on any failure. */
export async function scan(text, { key, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 2000, timeoutMs = 120000 } = {}) {
  const headers = { "x-api-key": key, "content-type": "application/json" };
  const sent = await fetchImpl(`${API}/task`, {
    method: "POST",
    headers,
    body: JSON.stringify({ text, model: "default", public_dashboard_link: false }),
  });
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

export async function main(argv = process.argv.slice(2), env = process.env, opts = {}) {
  const list = argv.includes("--list");
  const files = argv.filter((a) => !a.startsWith("--"));
  const root = opts.root ?? process.cwd();
  const targets = files.length ? files : await defaultTargets(root);
  if (list) {
    for (const t of targets) console.log(t);
    return 0;
  }
  if (!targets.length) {
    console.log("pangram-check: no posts or drafts to scan");
    return 0;
  }
  const key = env.PANGRAM_API_KEY;
  if (!key) {
    console.error(`pangram-check: PANGRAM_API_KEY is not set, so nothing can be scanned and nothing may publish.\nThe key lives at ${KEY_PATH}; CI reads it from the PANGRAM_API_KEY repo secret.`);
    return 2;
  }
  const maxAi = env.PANGRAM_MAX_AI === undefined ? DEFAULT_MAX_AI : Number(env.PANGRAM_MAX_AI);
  if (!Number.isFinite(maxAi) || maxAi < 0 || maxAi > 1) {
    console.error(`pangram-check: PANGRAM_MAX_AI must be a number from 0 to 1, got "${env.PANGRAM_MAX_AI}"`);
    return 2;
  }
  let failed = 0;
  for (const t of targets) {
    try {
      const text = stripFrontmatter(await readFile(join(root, t), "utf8"));
      if (!text) throw new Error("no text after frontmatter");
      const v = verdict(await scan(text, { key, ...opts.scan }), maxAi);
      console.log(`${v.ok ? "ok  " : "FAIL"} ${t}: ${v.reason}`);
      if (!v.ok) failed++;
    } catch (e) {
      console.error(`FAIL ${t}: ${e.message}`);
      failed++;
    }
  }
  if (failed) console.error(`pangram-check: ${failed} of ${targets.length} failed`);
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(await main());
}
