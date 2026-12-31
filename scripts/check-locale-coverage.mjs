#!/usr/bin/env node
// check-locale-coverage: is each page really in the locale?
//
// Japanese is the first locale because an untranslated string is easy to see there: it
// stays in roman characters, or it is the English text unchanged. This check reads a
// locale preview build (SITE_LOCALE=ja SITE_LOCALE_PREVIEW=1 node build.mjs → dist-ja/)
// next to the English build (dist/), page by page, and sorts every visible text run
// (scripts/visible-runs.mjs, the same runs check-copy-coverage reads) into:
//
//   translated : no roman letters left
//   entity     : its roman words are all names that are never translated: the entity
//                strings (people, companies, titles, places, projects, languages) from
//                the contracts and the overlay's `entities`, plus brand names
//   unchanged  : identical to a run on the English page: the leak this check is for
//   roman      : roman words that are neither an entity nor on the English page (partly
//                translated, or English the en page does not show verbatim)
//
// It warns and exits 0, so CI shows the gap without failing. --strict exits 1 on any
// unchanged or roman run, for when a locale is meant to be complete. --json FILE writes
// the per-page counts and every leak.
//
//   node scripts/check-locale-coverage.mjs [--locale ja] [--strict] [--json FILE] [en-dist] [locale-dist]
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { decode, visibleRuns } from "./visible-runs.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); if (i < 0) return dflt; const v = args[i + 1]; args.splice(i, 2); return v; };
const strict = args.includes("--strict");
if (strict) args.splice(args.indexOf("--strict"), 1);
const locale = opt("--locale", "ja");
const jsonOut = opt("--json", null);
const enDist = args[0] || join(root, "dist");
const locDist = args[1] || join(root, `dist-${locale}`);
const gh = !!process.env.GITHUB_ACTIONS;

// Pages: every top-level HTML page both builds have, plus the blog posts.
const pagesIn = (d) => {
  const out = readdirSync(d).filter((f) => f.endsWith(".html"));
  if (existsSync(join(d, "blog"))) for (const f of readdirSync(join(d, "blog")).filter((f) => f.endsWith(".html"))) out.push(`blog/${f}`);
  return out;
};
const pages = pagesIn(locDist).filter((p) => existsSync(join(enDist, p))).sort();

// ---- the entity allowlist: strings that are names, never translated ----------------
const json = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {});
const profile = json(join(root, "data", "profile.json"));
const site = json(join(root, "data", "site.json"));
const report = json(join(locDist, "locale-report.json"));
const BRANDS = ["Bounded Systems", "bounded.tools", "robertdelanghe.dev", "GitHub", "LinkedIn", "Markdown", "JSON", "RSS", "PDF"];
const entityStrings = new Set([...BRANDS, ...(report.entities || [])]);
const add = (v) => { if (typeof v === "string" && v.trim()) entityStrings.add(v.trim()); };
const b = profile.basics || {};
add(b.name); add(b.label); add(b.email); add(b.url);
for (const k of ["city", "region", "countryCode"]) add(b.location?.[k]);
for (const p of b.profiles || []) { add(p.network); add(p.username); }
for (const w of profile.work || []) { add(w.name); add(w.position); add(w.location); }
for (const e of profile.education || []) { add(e.institution); add(e.area); add(e.studyType); }
for (const p of profile.projects || []) add(p.name);
for (const r of site.highlights || []) { add(r.name); add(r.fullName); add(r.language); }
add(site.owner?.login); add(site.owner?.name);
for (const l of site.stats?.languages || []) add(typeof l === "string" ? l : l.name);
// Longest first, so "Bounded Systems" is removed before "Systems" could be.
const entities = [...entityStrings].sort((x, y) => y.length - x.length);
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const entityRe = entities.length ? new RegExp(entities.map(reEsc).join("|"), "g") : null;

// ---- classify -------------------------------------------------------------------------
const ROMAN = /[A-Za-zÀ-ɏ]{2,}/; // a roman word (single letters are list marks, units)
// The locale's own script: a run counts as translated only when it has some.
const SCRIPTS = { ja: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u };
const TARGET = SCRIPTS[locale] || /[^\p{Script=Latin}\P{L}]/u;
const norm = (s) => decode(s).replace(/[↗↘→←↓↑︎️]/g, " ").replace(/\s+/g, " ").trim();
const scrub = (s) => s
  .replace(/https?:\/\/\S+/g, " ")
  .replace(/\S+@\S+\.\w+/g, " ")
  .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,64}\b/g, " ") // commit shas, digests
  .replace(/\bsha256:\S*/g, " ");

const results = [];
let anyLeak = 0;
for (const page of pages) {
  const enRuns = new Set(visibleRuns(readFileSync(join(enDist, page), "utf8")).map(([, t]) => norm(t)).filter(Boolean));
  const counts = { runs: 0, translated: 0, entity: 0, unchanged: 0, roman: 0 };
  const leaks = [];
  for (const [where, raw] of visibleRuns(readFileSync(join(locDist, page), "utf8"))) {
    const text = norm(raw);
    if (!/\p{L}/u.test(scrub(text))) continue; // no words: numbers, punctuation, stamps
    counts.runs++;
    const left = scrub(entityRe ? text.replace(entityRe, " ") : text);
    let kind;
    if (!ROMAN.test(scrub(text))) {
      if (!TARGET.test(text)) { counts.runs--; continue; } // a lone letter or symbol: no words either way
      kind = "translated";
    }
    else if (!ROMAN.test(left)) kind = "entity";
    else if (enRuns.has(text)) kind = "unchanged";
    else kind = "roman";
    counts[kind]++;
    if (kind === "unchanged" || kind === "roman") leaks.push({ kind, where, text: text.length > 120 ? `${text.slice(0, 117)}…` : text });
  }
  anyLeak += leaks.length;
  results.push({ page, ...counts, leaks });
}

// ---- report ---------------------------------------------------------------------------
const pct = (r) => (r.runs ? Math.floor((100 * (r.translated + r.entity)) / r.runs) : 100);
console.log(`check-locale-coverage (${locale}): ${locDist} against ${enDist}`);
for (const r of results) {
  console.log(`  ${r.page.padEnd(28)} ${String(pct(r)).padStart(3)}% in ${locale} · ${r.runs} runs: ${r.translated} translated, ${r.entity} entity, ${r.unchanged} unchanged, ${r.roman} roman`);
}
if (report.used) console.log(`  overlay: ${report.overlay || "(none: no COPY_LOCALE_FILE)"} · ${report.used.length} atoms used, ${report.missing.length} missing, ${report.stale.length} stale`);
for (const r of results) {
  for (const l of r.leaks.slice(0, 15)) {
    const line = `${r.page}: ${l.kind} (${l.where}): ${JSON.stringify(l.text)}`;
    console.log(gh ? `::warning title=${locale} leak::${line}` : `  ⚠ ${line}`);
  }
  if (r.leaks.length > 15) console.log(`  … ${r.leaks.length - 15} more on ${r.page}`);
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ locale, enDist, locDist, pages: results }, null, 2) + "\n");
if (anyLeak && strict) {
  console.error(`✗ check-locale-coverage: ${anyLeak} run(s) not in ${locale}`);
  process.exit(1);
}
console.log(anyLeak ? `⚠ ${anyLeak} run(s) not in ${locale} (warning only; --strict fails on them)` : `✓ every visible run is in ${locale} or an entity`);
