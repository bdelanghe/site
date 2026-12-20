#!/usr/bin/env node
// Delivery budget: the bytes a page needs before the browser can draw anything.
//
// Each limit is derived, not copied from a score:
//   * WINDOW. A new connection starts with an initial congestion window of 10
//     segments (RFC 6928; QUIC's is about the same, RFC 9002 section 7.2). At a 1460-byte
//     MSS that is 14,600 bytes. Anything the first paint needs beyond that waits one
//     more round trip, which is 150 ms on the reference link (slow 4G).
//   * Sizes are gzip -6, the one coding every client accepts. The edge's zstd came out
//     6% larger than gzip -6 on the home page (measured 2026-12-20), so each limit
//     keeps 10% headroom.
//   * HEADERS. The response headers share the window. The home page's were 1,627 B
//     on 2026-12-20 (the CSP is most of it), so 2,048 B is set aside.
//   * CRITICAL_BYTES. The document head plus every render-blocking stylesheet has to
//     fit in what is left of one window: the browser cannot paint before it has both.
//   * DOCUMENT_BYTES. The whole document has to arrive within two more round trips
//     after the first one. Slow start doubles the window each round trip, so that is
//     1 + 2 = 3 windows. On the reference link that keeps the last byte inside the
//     ~1 s flow limit (4 round trips to the first byte, 2 more for the rest).
//   * No render-blocking <script src>. A script in <head> without async, defer or
//     type=module stops the parser for a full fetch, which costs at least one round trip
//     before first paint.
//   * Render-blocking assets are fingerprinted and immutable. On a repeat visit the
//     critical path should cost zero round trips beyond the document itself; an asset
//     on max-age=0 costs one revalidation round trip on every navigation.
//
// Usage: node scripts/check-delivery-budget.mjs [dist]
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";

const dist = process.argv[2] || "dist";
const WINDOW = 10 * 1460;
const HEADROOM = 1.1;
const HEADERS = 2048;
const CRITICAL_BYTES = Math.floor((WINDOW - HEADERS) / HEADROOM);
const DOCUMENT_BYTES = Math.floor((3 * WINDOW) / HEADROOM);
const FINGERPRINT = /\.[0-9a-f]{8,}\.(css|js|woff2)$/;

const gz = (buf) => gzipSync(buf, { level: 6 }).length;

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
    if (/\b(async|defer)\b/i.test(tag) || /type\s*=\s*["']?module/i.test(tag)) continue;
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
    if (!FINGERPRINT.test(path)) problems.push(`render-blocking ${path} is not fingerprinted`);
    else if (!cacheControl(path).some((v) => /immutable/.test(v))) problems.push(`render-blocking ${path} has no immutable Cache-Control rule`);
  }
  if (critical > CRITICAL_BYTES) problems.push(`critical bytes ${critical} > ${CRITICAL_BYTES} (one initial window, less headroom)`);

  rows.push(`${problems.length ? "✗" : "✓"} ${page}: ${critical} B critical, ${doc} B document (${blocking.length} blocking stylesheet${blocking.length === 1 ? "" : "s"})`);
  for (const p of problems) rows.push(`    ${p}`);
  if (problems.length) failures++;
}

console.log(rows.join("\n"));
if (failures) {
  console.error(`\n✗ delivery budget: ${failures} page(s) over. See the header of scripts/check-delivery-budget.mjs for where each limit comes from.`);
  process.exit(1);
}
console.log(`\n✓ delivery budget: every page's head and blocking CSS fit in ${CRITICAL_BYTES} B, and every document in ${DOCUMENT_BYTES} B.`);
