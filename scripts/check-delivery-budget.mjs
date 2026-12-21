#!/usr/bin/env node
// Delivery budget: the bytes a page needs before the browser can draw anything.
//
// The limits are not set here. They are read from aya's manifest, vendored at
// vendor/aya/Delivery/evidence.json and pinned by sha256 in vendor/aya/provenance.json.
// There each limit is a token derived from its inputs and proven in Lean
// (Delivery/Budgets.lean). Each input is a pinned choice, blessed by the one aya bless
// intent, pending: no input is blessed yet, and the check lists them on every run.
//   * D-crit. The document head plus every render-blocking stylesheet, in the coding
//     M-coding names, fits the first flight (D-window = N-iw x N-mss) after the response
//     headers (M-headers), over the coding headroom (M-headroom).
//   * D-doc. The whole document, in the same coding, fits the first three windows under
//     slow start after the response headers, over the same headroom.
// A vendored manifest that does not match its pin, or a token with an open claim, fails
// the check closed. To re-vendor: copy Delivery/evidence.json from aya at a commit and
// write that commit and the file's sha256 into vendor/aya/provenance.json.
//
// Two rules are checked here as well:
//   * No render-blocking <script src>. A script in <head> without async, defer or
//     type=module stops the parser for a full fetch, which costs at least one round trip
//     before first paint (D-rtt).
//   * Render-blocking assets are fingerprinted and immutable (D-repeat). An asset on
//     max-age=0 costs one revalidation round trip on every navigation. The fingerprint's
//     form is owned by scripts/fingerprint.mjs, which build.mjs names assets with.
//
// Usage: node scripts/check-delivery-budget.mjs [dist]
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { FINGERPRINTED } from "./fingerprint.mjs";

const dist = process.argv[2] || "dist";
const aya = join(dirname(fileURLToPath(import.meta.url)), "..", "vendor", "aya");
const provenance = JSON.parse(await readFile(join(aya, "provenance.json"), "utf8"));
const manifestFile = "Delivery/evidence.json";
const manifestBytes = await readFile(join(aya, manifestFile));
const manifestSha = createHash("sha256").update(manifestBytes).digest("hex");
if (manifestSha !== provenance.files[manifestFile]) {
  console.error(`✗ vendor/aya/${manifestFile}: sha256 ${manifestSha} does not match the pin ${provenance.files[manifestFile]}`);
  process.exit(1);
}
const manifest = JSON.parse(manifestBytes.toString("utf8"));
function token(name) {
  const t = manifest.tokens.find((x) => x.name === name);
  if (!t) { console.error(`✗ aya manifest has no token ${name}`); process.exit(1); }
  if (!Array.isArray(t.open)) { console.error(`✗ aya token ${name} has no open list, so its proof status is unknown`); process.exit(1); }
  if (t.open.length) { console.error(`✗ aya token ${name} is not proven: ${t.open.join("; ")}`); process.exit(1); }
  if (!Number.isInteger(t.value)) { console.error(`✗ aya token ${name}: value is not a whole number of bytes`); process.exit(1); }
  return t.value;
}
function choice(subject) {
  const c = manifest.choices.find((x) => x.subject === subject);
  if (!c) { console.error(`✗ aya manifest has no choice ${subject}`); process.exit(1); }
  return c.value;
}
const CRITICAL_BYTES = token("D-crit");
const DOCUMENT_BYTES = token("D-doc");
const coding = choice("delivery/M-coding");
if (coding.codec !== "gzip" || !Number.isInteger(coding.level)) {
  console.error(`✗ aya choice delivery/M-coding is ${JSON.stringify(coding)}; this check measures gzip only`);
  process.exit(1);
}
// The `open` list tracks proof claims only. Blessing is a separate status: list the
// inputs the two limits rest on that have no blessing in the vendored manifest yet.
const blessed = new Set((manifest.blessings || []).map((b) => b.subject));
const pending = [...new Set(["D-crit", "D-doc"].flatMap((n) => manifest.tokens.find((t) => t.name === n).inputs))]
  .filter((s) => !blessed.has(s));

const gz = (buf) => gzipSync(buf, { level: coding.level }).length;

async function htmlFiles(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const abs = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await htmlFiles(abs)));
    else if (e.name.endsWith(".html")) out.push(abs);
  }
  return out;
}

// Cloudflare _headers: a path line, then indented "Name: value" lines.
const headerRules = [];
if (existsSync(join(dist, "_headers"))) {
  let cur = null;
  for (const line of (await readFile(join(dist, "_headers"), "utf8")).split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) { cur = { path: line.trim(), headers: {} }; headerRules.push(cur); continue; }
    const m = line.trim().match(/^([^:]+):\s*(.*)$/);
    if (cur && m) cur.headers[m[1].toLowerCase()] = m[2];
  }
}
const ruleMatches = (pattern, path) =>
  new RegExp("^" + pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(path);
const cacheControl = (path) =>
  headerRules.filter((r) => r.headers["cache-control"] && ruleMatches(r.path, path)).map((r) => r.headers["cache-control"]);

const attr = (tag, name) => (tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i")) || [])
  .slice(2).find((v) => v !== undefined);

let failures = 0;
const rows = [];
for (const file of (await htmlFiles(dist)).sort()) {
  const html = await readFile(file);
  const text = html.toString("utf8");
  const headEnd = text.search(/<\/head>/i);
  const head = headEnd < 0 ? text : text.slice(0, headEnd);
  const page = "/" + relative(dist, file);
  const problems = [];
  const blocking = [];

  for (const tag of head.match(/<link\b[^>]*>/gi) || []) {
    if (!/\brel\s*=\s*["']?stylesheet/i.test(tag)) continue;
    const media = attr(tag, "media");
    if (media && /^(print|not all)$/i.test(media.trim())) continue;
    blocking.push(attr(tag, "href"));
  }
  for (const tag of head.match(/<script\b[^>]*>/gi) || []) {
    const src = attr(tag, "src");
    if (!src) continue;
    // Attribute names only: drop quoted values so a src such as /js/async-loader.js
    // does not read as the async attribute.
    const names = tag.replace(/=\s*("[^"]*"|'[^']*'|[^\s>]+)/g, "=");
    if (/\s(async|defer)(?=[\s=/>])/i.test(names) || /^module$/i.test((attr(tag, "type") || "").trim())) continue;
    problems.push(`render-blocking script ${src}`);
  }

  const doc = gz(html);
  if (doc > DOCUMENT_BYTES) problems.push(`document ${doc} B > ${DOCUMENT_BYTES} B (three windows)`);
  let critical = gz(Buffer.from(headEnd < 0 ? text : text.slice(0, headEnd + 7)));
  for (const href of blocking) {
    if (!href || /^(https?:)?\/\//.test(href)) { problems.push(`render-blocking stylesheet from another origin: ${href}`); continue; }
    const path = href.startsWith("/") ? href : "/" + relative(dist, join(file, "..", href));
    const abs = join(dist, path);
    if (!existsSync(abs)) { problems.push(`render-blocking stylesheet missing from dist: ${path}`); continue; }
    critical += gz(await readFile(abs));
    if (!FINGERPRINTED.test(path)) problems.push(`render-blocking ${path} is not fingerprinted`);
    else if (!cacheControl(path).some((v) => /immutable/.test(v))) problems.push(`render-blocking ${path} has no immutable Cache-Control rule`);
  }
  if (critical > CRITICAL_BYTES) problems.push(`critical bytes ${critical} > ${CRITICAL_BYTES} (one initial window, less headroom)`);

  rows.push(`${problems.length ? "✗" : "✓"} ${page}: ${critical} B critical, ${doc} B document (${blocking.length} blocking stylesheet${blocking.length === 1 ? "" : "s"})`);
  for (const p of problems) rows.push(`    ${p}`);
  if (problems.length) failures++;
}

console.log(rows.join("\n"));
if (pending.length) console.log(`\n! inputs not yet blessed (blessed by the aya bless intent, pending): ${pending.join(", ")}`);
if (failures) {
  console.error(`\n✗ delivery budget: ${failures} page(s) over. See the header of scripts/check-delivery-budget.mjs for where each limit comes from.`);
  process.exit(1);
}
console.log(`\n✓ delivery budget: every page's head and blocking CSS fit in ${CRITICAL_BYTES} B, and every document in ${DOCUMENT_BYTES} B.`);
