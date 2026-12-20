#!/usr/bin/env node
// check-copy-coverage — every visible string on the home page is catalogued copy.
//
// Every text run a reader meets on dist/index.html — the <title>, the description/og/twitter
// meta, alt and aria-label text, and every body text node — must be found in
// data/audit/catalog.json (built by audit-catalog.mjs from the content contracts). The
// catalog is the one record of what the page says, so text that is not in it is text no
// review or signature ever saw. Fix a gap by emitting the contract field that carries the
// text from audit-catalog.mjs (or moving the text into a contract), never by exempting it.
//
// copy-gate.mjs checks a different thing: that every visible WORD traces to some atom.
// This checks that every visible RUN is a catalogued string, so the catalog is complete.
//
//   node build.mjs && node audit-catalog.mjs && node scripts/check-copy-coverage.mjs [dist]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { decode, visibleRuns } from "./visible-runs.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = process.argv[2] || join(root, "dist");
const html = readFileSync(join(dist, "index.html"), "utf8");

// Decorative glyphs (arrows + the text-presentation selector) carry no copy.
const norm = (s) => decode(s)
  .replace(/[↗↘→←↓↑︎️]/g, " ")
  .replace(/\s+/g, " ")
  .replace(/ +([,.;:!?)\]])/g, "$1")
  .replace(/([([]) +/g, "$1")
  .trim()
  .toLowerCase();

const catalog = JSON.parse(readFileSync(join(root, "data", "audit", "catalog.json"), "utf8"));
const known = Object.values(catalog).map((t) => norm(String(t.value ?? ""))).join("\n");

const runs = visibleRuns(html);

const gaps = [];
let counted = 0;
for (const [where, raw] of runs) {
  // Build stamps are not copy: a commit SHA (hex with a digit) is dropped, and a run with
  // no letters left (the masthead's build year, punctuation between tags) carries no words.
  const text = decode(raw).replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g, " ");
  if (!/[a-z]/i.test(norm(text))) continue;
  counted++;
  // A run is covered when each of its pieces is found in a catalogued string. Pieces are
  // sentences, and the " — " / " · " joins build.mjs puts between catalogued atoms
  // ("name — role" in <title>, "org · role" in the timeline, "name · org" in the footer).
  const pieces = text.split(/\n\s*\n|\.\s+(?=[A-Z])|\s+[—·]\s+/).map((p) => norm(p).replace(/\.$/, "")).filter((p) => /[a-z0-9]/.test(p));
  if (!pieces.every((p) => known.includes(p))) gaps.push(`  ${where}: ${JSON.stringify(decode(raw).replace(/\s+/g, " ").trim())}`);
}
const pct = counted ? Math.floor((100 * (counted - gaps.length)) / counted) : 100;
if (gaps.length) {
  console.error(`✗ check-copy-coverage: ${gaps.length} of ${counted} visible text run(s) on index.html are not in data/audit/catalog.json (${pct}% covered):\n${gaps.join("\n")}\n  Emit the contract field that carries each from audit-catalog.mjs, then rerun it.`);
  process.exit(1);
}
console.log(`✓ check-copy-coverage — all ${counted} visible text runs on index.html are catalogued (100%)`);
