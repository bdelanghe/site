#!/usr/bin/env node
// derivation-check: an advisory warning, never a gate. It lists raw values that
// bypass a brand token group.
//
// The rule (~/.lobby/ops/decisions/DESIGN-nested-derivation-2026-12-20.md, rules 1, 2 and 4):
// every value names its derivation, and this site sits above the token layer. A size,
// a face or a radius typed here by hand is a value with no derivation. A flag is fixed
// at the lowest layer that owns the value: use the brand token, or ask brand for one.
// Never fix a flag by typing a different literal here.
//
// What this check does NOT own, so it does not repeat:
//   - Color. scripts/check-css.mjs (css-token-purity) already fails the build on any
//     literal color. This check skips every color property.
//   - Whether a token is proven or blessed. That is the colors-lean and type-lean
//     manifest check.
//   - Groups brand has no tokens for yet: space, line-height, font-weight and
//     letter-spacing. Those values are counted and reported as unowned, and are not
//     flagged as findings. When brand adds a group, add it to GROUPS below.
//
// It scans CSS files and, in HTML files, inline style="" attributes and <style>
// blocks. It always exits 0, except 64 on a usage error.
//
// Usage: node scripts/derivation-check.mjs [--github] [--json] <file-or-dir>...
//   e.g. node scripts/derivation-check.mjs styles.css dist
// Exported: scanCss(text, file) and scanHtml(text, file) return findings.

import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// property -> the brand token group that owns its value
export const GROUPS = [
  { re: /^font-size$/, group: "text", prefix: "--bs-text-" },
  { re: /^font-family$/, group: "font", prefix: "--bs-font-" },
  { re: /^border(-(top|bottom|start|end)-(left|right|start|end))?-radius$/, group: "radius", prefix: "--bs-radius-" },
];
// properties with no brand group yet: counted, not flagged
export const UNOWNED = [
  { re: /^(margin|padding|gap|row-gap|column-gap)(-(top|right|bottom|left|block|inline)(-(start|end))?)?$/, group: "space" },
  { re: /^line-height$/, group: "line-height" },
  { re: /^font-weight$/, group: "font-weight" },
  { re: /^letter-spacing$/, group: "letter-spacing" },
];
// shorthands that can carry a size or a face; only flagged if they hold a literal size or family
const FONT_SHORTHAND = /^font$/;
const KEYWORDS = /^(inherit|initial|unset|revert|revert-layer)$/i;

// Comments, strings and url() become spaces of the same shape, so line numbers hold
// and a ':' inside them is never read as a declaration.
const blank = (m) => m.replace(/[^\n]/g, " ");
const stripComments = (t) =>
  t.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/url\([^)]*\)/gi, blank);
const lineAt = (t, i) => t.slice(0, i).split("\n").length;

// One level of site-local custom properties: --x: var(--bs-...) counts as a token.
const localDefs = (css) => {
  const defs = new Map();
  for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g)) if (!m[1].startsWith("--bs-")) defs.set(m[1], m[2].trim());
  return defs;
};

const usesToken = (value, defs) => {
  if (/var\(\s*--bs-/.test(value)) return true;
  for (const m of value.matchAll(/var\(\s*(--[\w-]+)/g)) {
    const d = defs.get(m[1]);
    if (d && /var\(\s*--bs-/.test(d)) return true;
  }
  return false;
};

const isRaw = (value, defs) => {
  const v = value.replace(/!important/i, "").trim();
  if (!v || KEYWORDS.test(v)) return false;
  return !usesToken(v, defs);
};

// Declarations: a ':' whose value ends at ';' or '}' (a selector pseudo runs into '{').
function* declarations(css) {
  const re = /([a-zA-Z-]+)\s*:\s*([^;{}]*?)\s*(?=[;}])/g;
  for (const m of css.matchAll(re)) {
    yield { prop: m[1].toLowerCase(), value: m[2], index: m.index };
  }
}

export function scanCss(text, file, defs = null, lineOffset = 0) {
  const css = stripComments(text);
  defs ??= localDefs(css);
  const findings = [];
  const unowned = {};
  for (const { prop, value, index } of declarations(css)) {
    if (prop.startsWith("--")) continue;
    const line = lineAt(css, index) + lineOffset;
    const g = GROUPS.find((x) => x.re.test(prop));
    if (g) {
      if (isRaw(value, defs)) findings.push({ rule: "raw-value", group: g.group, prefix: g.prefix, prop, value: value.trim(), file, line });
      continue;
    }
    if (FONT_SHORTHAND.test(prop)) {
      if (isRaw(value, defs)) findings.push({ rule: "raw-value", group: "text", prefix: "--bs-text- and --bs-font-", prop, value: value.trim(), file, line });
      continue;
    }
    const u = UNOWNED.find((x) => x.re.test(prop));
    if (u && isRaw(value, defs) && !/^0(px)?$|^auto$/.test(value.trim())) unowned[u.group] = (unowned[u.group] ?? 0) + 1;
  }
  return { findings, unowned };
}

export function scanHtml(text, file, defs = new Map()) {
  const findings = [];
  const unowned = {};
  const merge = (r) => {
    findings.push(...r.findings);
    for (const [k, n] of Object.entries(r.unowned)) unowned[k] = (unowned[k] ?? 0) + n;
  };
  for (const m of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi))
    merge(scanCss(m[1], file, defs, lineAt(text, m.index) - 1));
  for (const m of text.matchAll(/\sstyle\s*=\s*("([^"]*)"|'([^']*)')/gi))
    merge(scanCss(`x{${m[2] ?? m[3]};}`, file, defs, lineAt(text, m.index) - 1));
  return { findings, unowned };
}

// A file named on the command line is scanned whether CSS or HTML. Inside a directory
// (a build output) only HTML is: the CSS there is either a copy of a source file
// already named, or brand's own stylesheet, which is brand's layer and not this site's.
async function* walk(p, top = true) {
  const s = await stat(p);
  if (s.isDirectory()) {
    for (const e of (await readdir(p)).sort()) if (e !== "node_modules" && !e.startsWith(".")) yield* walk(join(p, e), false);
  } else if (top ? /\.(css|html?)$/i.test(p) : /\.html?$/i.test(p)) yield p;
}

const fix = (f) =>
  `use a ${f.prefix}* token; if none fits, ask brand for one, never a new literal here`;

async function main(argv) {
  const github = argv.includes("--github");
  const json = argv.includes("--json");
  const paths = argv.filter((a) => !a.startsWith("--"));
  if (!paths.length) {
    console.error("usage: derivation-check.mjs [--github] [--json] <file-or-dir>...");
    return 64;
  }
  // site-local custom properties from every CSS file, so an HTML style can resolve them
  const files = [];
  for (const p of paths) for await (const f of walk(p)) files.push(f);
  const defs = new Map();
  for (const f of files.filter((x) => /\.css$/i.test(x))) for (const [k, v] of localDefs(stripComments(await readFile(f, "utf8")))) defs.set(k, v);

  const findings = [];
  const unowned = {};
  for (const f of files) {
    const text = await readFile(f, "utf8");
    const rel = relative(process.cwd(), f);
    const r = /\.css$/i.test(f) ? scanCss(text, rel, defs) : scanHtml(text, rel, defs);
    findings.push(...r.findings);
    for (const [k, n] of Object.entries(r.unowned)) unowned[k] = (unowned[k] ?? 0) + n;
  }
  // one finding per (prop, value, file, line)
  const seen = new Set();
  const uniq = findings.filter((f) => {
    const k = `${f.prop}|${f.value}|${f.file}|${f.line}`;
    return seen.has(k) ? false : seen.add(k);
  });

  if (json) {
    console.log(JSON.stringify({ findings: uniq, unowned }, null, 2));
    return 0;
  }
  for (const f of uniq) {
    const msg = `raw-value <- ${f.group} -> ${fix(f)} (${f.prop}: ${f.value})`;
    if (github) console.log(`::warning file=${f.file},line=${f.line},title=derivation: raw ${f.group} value::${msg}`);
    else console.log(`${f.file}:${f.line}  ${msg}`);
  }
  const un = Object.entries(unowned).map(([k, n]) => `${k} ${n}`).join(", ");
  console.log(`derivation-check: ${uniq.length} raw value(s) bypass a brand token group (advisory; never blocks).`);
  if (un) console.log(`Unowned, not flagged (brand has no token group yet): ${un}.`);
  console.log("Color is css-token-purity's (check-css.mjs); proven-or-blessed is the colors-lean/type-lean manifest check.");
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
