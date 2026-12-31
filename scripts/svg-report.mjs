#!/usr/bin/env node
// svg-report — report-only: every SVG usage in dist/ and every literal paint in it.
// The migration list for baobab's Graphic primitive. When Graphic lands, the site uses it
// and this becomes a gate: "no SVG outside Graphic".
//
//   node scripts/svg-report.mjs [dir=dist] [--json]
//
// How an SVG is embedded decides whether it can see the design system:
//   inline <svg>, <use href="sprite.svg#id">   inherit currentColor and var(--…)   ok to bind
//   <img src=*.svg>, <object data=*.svg>,
//   background-image: url(*.svg)               isolated: no page tokens, no currentColor
//   mask-image: url(*.svg)                     ok as a single-color mask under background-color: var(--…)
// Paint it reports as literal: a hex, rgb()/hsl()/… or named color in fill, stroke, stop-color,
// flood-color, lighting-color or color, whether as a presentation attribute, in style="", or in an
// SVG <style>. Also reported: a presentation attribute that names var(--…), which browsers do
// not resolve reliably (write paint as a CSS rule instead).
// Exit is always 0. It writes no file.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, extname } from "node:path";
import { fileURLToPath } from "node:url";

const PAINT = ["fill", "stroke", "stop-color", "flood-color", "lighting-color", "color"];
const OK_WORDS = new Set(["none", "currentcolor", "transparent", "inherit", "initial", "unset", "revert", "context-fill", "context-stroke"]);
// CSS named colors (CSS Color 4), so a word like "black" is caught without a browser
const NAMED = new Set("aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(" "));

// a paint value is literal when, with var(--x) (no fallback) removed, it still names a color
export const literalIn = (value) => {
  const v = String(value).replace(/var\(\s*--[\w-]+\s*\)/g, "").trim().toLowerCase();
  if (!v) return null;
  const fn = v.match(/#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/);
  if (fn) return fn[0].replace(/\($/, "()");
  const word = v.match(/[a-z]+/g)?.find((w) => !OK_WORDS.has(w) && NAMED.has(w));
  return word || null;
};

const attrs = (tag) => { const out = {}; for (const m of tag.matchAll(/([:\w-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1].toLowerCase()] = m[3] ?? m[4]; return out; };
const lineOf = (text, i) => text.slice(0, i).split("\n").length;

// literal paint inside one SVG's markup (inline or a served file)
export const paintFindings = (svg, offset = 0, whole = svg) => {
  const out = [];
  for (const m of svg.matchAll(/<([a-zA-Z][\w:-]*)\b[^>]*>/g)) {
    const a = attrs(m[0]), line = lineOf(whole, offset + m.index);
    for (const p of PAINT) {
      if (a[p] === undefined) continue;
      const lit = literalIn(a[p]);
      if (lit) out.push({ kind: "literal paint", where: `<${m[1]} ${p}="${a[p]}">`, literal: lit, line });
      else if (/var\(/.test(a[p])) out.push({ kind: "var() in presentation attribute", where: `<${m[1]} ${p}="${a[p]}">`, line });
    }
    if (a.style) for (const d of a.style.split(";")) {
      const [k, ...rest] = d.split(":"); const prop = k?.trim().toLowerCase();
      if (!PAINT.includes(prop)) continue;
      const lit = literalIn(rest.join(":"));
      if (lit) out.push({ kind: "literal paint", where: `<${m[1]} style="${prop}:${rest.join(":").trim()}">`, literal: lit, line });
    }
  }
  for (const m of svg.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g))
    for (const d of m[1].matchAll(/([\w-]+)\s*:\s*([^;}]+)/g)) {
      if (!PAINT.includes(d[1].toLowerCase())) continue;
      const lit = literalIn(d[2]);
      if (lit) out.push({ kind: "literal paint", where: `<style> ${d[1]}: ${d[2].trim()}`, literal: lit, line: lineOf(whole, offset + m.index) });
    }
  return out;
};

// every SVG usage in one HTML or CSS text
export const scanText = (text, ext) => {
  const usages = [];
  if (ext === ".html") {
    for (const m of text.matchAll(/<svg\b[\s\S]*?<\/svg>/g)) {
      const open = m[0].match(/<svg\b[^>]*>/)[0];
      usages.push({ how: "inline <svg>", binds: true, where: open.slice(0, 120), line: lineOf(text, m.index), paint: paintFindings(m[0], m.index, text) });
    }
    for (const m of text.matchAll(/<use\b[^>]*>/g)) usages.push({ how: "<use>", binds: true, where: m[0].slice(0, 120), line: lineOf(text, m.index), paint: [] });
    for (const m of text.matchAll(/<img\b[^>]*>/g)) { const a = attrs(m[0]); if (/\.svg(\?|#|$)/i.test(a.src || "")) usages.push({ how: "<img src=*.svg>", binds: false, where: a.src, line: lineOf(text, m.index), paint: [] }); }
    for (const m of text.matchAll(/<object\b[^>]*>/g)) { const a = attrs(m[0]); if (/\.svg(\?|#|$)/i.test(a.data || "")) usages.push({ how: "<object data=*.svg>", binds: false, where: a.data, line: lineOf(text, m.index), paint: [] }); }
  }
  // CSS: in .css files and in HTML <style> and style=""
  for (const m of text.matchAll(/([\w-]+)\s*:\s*[^;{}"]*url\(\s*['"]?([^'")]+\.svg[^'")]*)['"]?\s*\)/gi)) {
    const prop = m[1].toLowerCase(), mask = /^(-webkit-)?mask(-image)?$/.test(prop);
    usages.push({ how: `${prop}: url(*.svg)`, binds: mask, where: m[2], line: lineOf(text, m.index), paint: [], ...(mask ? { note: "single-color mask: bind with background-color: var(--…)" } : {}) });
  }
  return usages;
};

const walk = (dir) => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

export const report = (dir) => {
  const files = [];
  for (const f of walk(dir)) {
    const ext = extname(f).toLowerCase();
    if (![".html", ".css", ".svg"].includes(ext)) continue;
    const text = readFileSync(f, "utf8");
    const usages = ext === ".svg" ? [{ how: "served .svg", binds: null, where: relative(dir, f), line: 1, paint: paintFindings(text) }] : scanText(text, ext);
    if (usages.length) files.push({ file: relative(dir, f), usages });
  }
  const all = files.flatMap((f) => f.usages);
  return {
    files,
    counts: {
      usages: all.length,
      inline: all.filter((u) => u.how === "inline <svg>").length,
      use: all.filter((u) => u.how === "<use>").length,
      isolated: all.filter((u) => u.binds === false).length,
      served: all.filter((u) => u.how === "served .svg").length,
      literalPaint: all.reduce((n, u) => n + u.paint.filter((p) => p.kind === "literal paint").length, 0),
      varAttr: all.reduce((n, u) => n + u.paint.filter((p) => p.kind !== "literal paint").length, 0),
    },
  };
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dir = args.find((a) => !a.startsWith("--")) || "dist";
  const r = report(dir);
  if (args.includes("--json")) console.log(JSON.stringify(r, null, 1));
  else {
    for (const f of r.files) for (const u of f.usages) {
      const tag = u.binds === false ? "isolated" : u.binds ? "binds" : "file";
      console.log(`${f.file}:${u.line}  ${u.how}  [${tag}]  ${u.where}${u.note ? `  (${u.note})` : ""}`);
      for (const p of u.paint) console.log(`  ${f.file}:${p.line}  ${p.kind}${p.literal ? ` ${p.literal}` : ""}  ${p.where}`);
    }
    const c = r.counts;
    console.log(`svg-report (report only): ${c.usages} usages (${c.inline} inline, ${c.use} <use>, ${c.isolated} isolated, ${c.served} served files) · ${c.literalPaint} literal paint · ${c.varAttr} var() in presentation attributes`);
  }
}
