#!/usr/bin/env node
// provenance-colors — every color a page paints, traced to an aya token, as Web Annotations.
//
//   node scripts/provenance-colors.mjs --evidence aya/evidence.json --origin https://robertdelanghe.dev
//        [--pages /,/resume,/blog] [--dist dir] [--modes light,dark,more,forced] [--out dir] [--check]
//
// Runtime pass: getComputedStyle on every element and its ::before, ::after, ::marker, ::selection
// and ::placeholder, for every color property (and the colors inside box-shadow, text-shadow and
// gradients). Each value is resolved to sRGB + alpha and matched by hex against aya's evidence.json.
//   allowed   transparent (alpha 0); a token hex at alpha 1. currentColor is already resolved.
//   miss      anything else; the annotation names the nearest token and its ΔE (OKLab, 0..1).
//             A token hex at partial alpha is a miss unless that alpha is itself a token.
// CSSOM pass: declarations that write a literal color instead of var(--…); a custom property that
// defines a token with a literal is a definition, and is a miss only if its hex is not in aya.
// Modes: light, dark (prefers-color-scheme), more (prefers-contrast: more), forced (forced-colors:
// active). Under forced, the only allowed values are the CSS system colors as that mode resolves them.
// img, canvas, video and url() backgrounds are recorded as "unchecked": pixels are not read.
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join, extname } from "node:path";
import { annotationPage, collection, iri } from "./provenance-annotations.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const evidence = JSON.parse(readFileSync(arg("evidence"), "utf8"));
const origin = arg("origin").replace(/\/$/, "");
const site = new URL(origin).host;
const pages = arg("pages", "/").split(",");
const dist = arg("dist");
const modes = arg("modes", "light,dark,more,forced").split(",");
const outDir = arg("out", ".");
const CHECK = process.argv.includes("--check");
mkdirSync(outDir, { recursive: true });

// ---- aya tokens by hex, and alpha tokens (a token whose value is a bare alpha) ----
const tokens = evidence.tokens.filter((t) => typeof t.hex === "string").map((t) => ({ name: t.name, hex: t.hex.toUpperCase(), proven: !(t.open || []).length }));
const byHex = new Map(); for (const t of tokens) if (!byHex.has(t.hex) || t.proven) byHex.set(t.hex, t);
const alphaTokens = new Set(evidence.tokens.filter((t) => typeof t.alpha === "number").map((t) => t.alpha));

// OKLab, for ΔE to the nearest token
const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const oklab = ([r, g, b]) => {
  const [R, G, B] = [r, g, b].map(lin);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};
const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const tokenLab = tokens.map((t) => ({ ...t, lab: oklab(rgbOf(t.hex)) }));
const nearest = (hex, pool = tokenLab) => {
  const L = oklab(rgbOf(hex)); let best = null;
  for (const t of pool) { const d = Math.hypot(L[0] - t.lab[0], L[1] - t.lab[1], L[2] - t.lab[2]); if (!best || d < best.d) best = { name: t.name, hex: t.hex, d }; }
  return best;
};

// ---- serve a local build if asked, else read the live origin ----
let base = origin, server;
if (dist) {
  const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json", ".webp": "image/webp", ".jpg": "image/jpeg" };
  server = createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const cands = p.endsWith("/") ? [join(dist, p, "index.html")] : [join(dist, p), join(dist, `${p}.html`), join(dist, p, "index.html")];
    const f = cands.find((c) => c.startsWith(dist) && existsSync(c) && statSync(c).isFile());
    if (!f) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": TYPES[extname(f)] || "application/octet-stream" }); res.end(readFileSync(f));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
}

const FORCED_PAINT = new Set(["text-decoration-color", "text-emphasis-color"]);
const MEDIA = {
  light: [{ name: "prefers-color-scheme", value: "light" }],
  dark: [{ name: "prefers-color-scheme", value: "dark" }],
  more: [{ name: "prefers-contrast", value: "more" }],
  forced: [{ name: "forced-colors", value: "active" }],
};

// ---- runs in the page ----
const collect = () => {
  const cv = document.createElement("canvas").getContext("2d");
  // any CSS color (rgb, color(srgb), oklch, lab, color-mix…) -> {hex, a} in sRGB via the canvas
  const resolve = (v) => {
    cv.fillStyle = "#010203"; cv.fillStyle = v; const f = cv.fillStyle;
    if (f === "#010203" && !/^#010203$/i.test(v)) return null;
    if (f.startsWith("#")) return { hex: f.toUpperCase(), a: 1 };
    const m = f.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
    if (!m) return null;
    return { hex: "#" + [m[1], m[2], m[3]].map((x) => Math.round(+x).toString(16).padStart(2, "0")).join("").toUpperCase(), a: m[4] === undefined ? 1 : +m[4] };
  };
  // the colors inside a shadow or gradient list
  const COLOR_FN = /(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\([^()]*(?:\([^()]*\)[^()]*)*\)|#[0-9a-f]{3,8}\b/gi;
  const colorsIn = (v) => (v && v !== "none" ? v.match(COLOR_FN) || [] : []);
  const PROPS = ["color", "background-color", "border-top-color", "border-right-color", "border-bottom-color", "border-left-color", "outline-color",
    "text-decoration-color", "caret-color", "accent-color", "column-rule-color", "fill", "stroke", "stop-color", "flood-color", "lighting-color",
    "text-emphasis-color", "-webkit-text-stroke-color", "-webkit-text-fill-color"];
  const LISTS = ["box-shadow", "text-shadow", "background-image", "border-image-source", "mask-image"];
  const path = (el) => {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
      const i = e.parentElement ? [...e.parentElement.children].filter((c) => c.tagName === e.tagName).indexOf(e) + 1 : 1;
      parts.unshift(`${e.tagName.toLowerCase()}:nth-of-type(${i})`);
    }
    return parts.join(" > ") || "html";
  };
  const box = (el) => { const r = el.getBoundingClientRect(); return r.width && r.height ? { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) } : null; };
  // system colors, as this mode resolves them
  const SYS = ["AccentColor", "AccentColorText", "ActiveText", "ButtonBorder", "ButtonFace", "ButtonText", "Canvas", "CanvasText", "Field", "FieldText", "GrayText", "Highlight", "HighlightText", "LinkText", "Mark", "MarkText", "SelectedItem", "SelectedItemText", "VisitedText"];
  const probe = document.createElement("span"); document.body.appendChild(probe);
  const system = {};
  for (const k of SYS) { probe.style.color = k; const r = resolve(getComputedStyle(probe).color); if (r) (system[r.hex] ||= []).push(k); }
  probe.remove();

  const seen = [];
  const add = (el, pseudo, prop, raw) => { const r = resolve(raw); if (r) seen.push({ dom: path(el), pseudo, prop, raw, ...r, box: box(el) }); };
  const unchecked = [];
  for (const el of [document.documentElement, ...document.querySelectorAll("body, body *")]) {
    if (el.closest("script,style,noscript,template,head,svg title,svg desc,svg metadata,defs")) continue;
    const s = getComputedStyle(el);
    if (s.display === "none") continue;
    const pseudos = [null, "::selection"];
    if (getComputedStyle(el, "::before").content !== "none") pseudos.push("::before");
    if (getComputedStyle(el, "::after").content !== "none") pseudos.push("::after");
    if (s.display === "list-item") pseudos.push("::marker");
    if ((el.tagName === "INPUT" || el.tagName === "TEXTAREA") && el.placeholder) pseudos.push("::placeholder");
    for (const ps of pseudos) {
      const cs = ps ? getComputedStyle(el, ps) : s;
      for (const p of PROPS) {
        const v = cs.getPropertyValue(p); if (!v || v === "none") continue;
        // a border or outline that paints nothing carries no color claim
        if (/^border-(top|right|bottom|left)-color$/.test(p) && cs.getPropertyValue(p.replace("-color", "-style")) === "none") continue;
        if (p === "outline-color" && cs.outlineStyle === "none") continue;
        if ((p === "text-decoration-color") && cs.textDecorationLine === "none") continue;
        if ((p === "column-rule-color") && cs.columnRuleStyle === "none") continue;
        if ((p === "fill" || p === "stroke") && !(el instanceof SVGElement)) continue;
        // these paint only on the element that uses them; elsewhere they are an unused initial value
        if (p === "stop-color" && el.tagName.toLowerCase() !== "stop") continue;
        if (p === "flood-color" && !/^fe(flood|dropshadow)$/i.test(el.tagName)) continue;
        if (p === "lighting-color" && !/^fe(diffuse|specular)lighting$/i.test(el.tagName)) continue;
        if (p === "accent-color" && v === "auto") continue;
        if (p === "caret-color" && !el.isContentEditable && !/^(INPUT|TEXTAREA)$/.test(el.tagName)) continue;
        if (p === "-webkit-text-fill-color" && v === cs.color) continue;
        if (p === "-webkit-text-stroke-color" && parseFloat(cs.webkitTextStrokeWidth || "0") === 0) continue;
        if (p === "text-emphasis-color" && cs.textEmphasisStyle === "none") continue;
        if (/^url\(/.test(v)) continue;
        add(el, ps, p, v);
      }
      for (const p of LISTS) for (const c of colorsIn(cs.getPropertyValue(p))) add(el, ps, p, c);
      if (!ps && /url\(/.test(s.backgroundImage)) unchecked.push({ dom: path(el), what: "background-image url()", box: box(el) });
    }
    if (/^(IMG|CANVAS|VIDEO|PICTURE|IFRAME|OBJECT|EMBED)$/.test(el.tagName) || (el.tagName === "INPUT" && el.type === "image")) unchecked.push({ dom: path(el), what: el.tagName.toLowerCase(), box: box(el) });
  }

  // CSSOM: literal colors in declarations
  const literal = [];
  const KEYWORDS = new Set(["transparent", "currentcolor", "inherit", "initial", "unset", "revert", "revert-layer", "none", "auto"]);
  const named = (v) => (v.match(/(?<![-\w(])[a-z]+(?![-\w(])/gi) || []).filter((w) => !KEYWORDS.has(w.toLowerCase()) && CSS.supports("color", w) && !SYS.some((k) => k.toLowerCase() === w.toLowerCase()));
  const stripVars = (v) => { let s = v, prev; do { prev = s; s = s.replace(/var\(\s*--[\w-]+\s*(?:,[^()]*(?:\([^()]*\)[^()]*)*)?\)/g, (m) => (m.includes(",") ? m : "")); } while (s !== prev); return s; };
  const declared = new Set();
  const scan = (style, where) => {
    for (const p of style) {
      declared.add(p);
      const v = style.getPropertyValue(p); if (!v) continue;
      const lits = [...colorsIn(stripVars(v)), ...named(stripVars(v))];
      if (lits.length) literal.push({ where, prop: p, value: v.trim().slice(0, 160), literals: lits, definition: p.startsWith("--") });
    }
  };
  const sheetsUnchecked = [];
  const walk = (rules, where) => { for (const r of rules) { if (r.style) scan(r.style, `${where} ${r.selectorText || r.cssText.split("{")[0].trim()}`.trim()); if (r.cssRules) walk(r.cssRules, r.conditionText ? `@${r.constructor.name.replace(/^CSS|Rule$/g, "").toLowerCase()} ${r.conditionText}` : where); } };
  for (const sh of document.styleSheets) { try { walk(sh.cssRules, sh.href ? new URL(sh.href).pathname : "<style>"); } catch { sheetsUnchecked.push(sh.href); } }
  for (const el of document.querySelectorAll("[style]")) scan(el.style, `${path(el)}[style]`);
  const media = { "prefers-color-scheme: dark": matchMedia("(prefers-color-scheme: dark)").matches, "prefers-contrast: more": matchMedia("(prefers-contrast: more)").matches, "forced-colors: active": matchMedia("(forced-colors: active)").matches };
  return { seen, unchecked, literal, sheetsUnchecked, system, declared: [...declared], media, size: { w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight } };
};

const { chromium } = await import("playwright");
const browser = await chromium.launch({ channel: process.env.PROV_CHANNEL || (process.env.CI ? undefined : "chrome") });
const activity = `activity:color-pass/${site}/${new Date().toISOString().slice(0, 10)}`;
const generator = { id: iri(activity), type: "prov:Activity" };
const summary = { schema: "provenance-colors/v0", site, origin, base, evidence: { tokens: tokens.length, hexes: byHex.size }, modes: {}, pages };
const annoPages = [];

for (const mode of modes) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const m = summary.modes[mode] = { checked: 0, misses: 0, distinctMissValues: 0, literal: 0, literalDefinitionsOff: 0, unchecked: 0, byProp: {}, top: [] };
  const missValues = new Map(), literalSeen = new Set();
  for (const pg of pages) {
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia", { features: MEDIA[mode] });
    await page.goto(base + pg, { waitUntil: "networkidle" });
    const r = await page.evaluate(collect);
    await page.close();
    const source = `${origin}${pg}`;
    const state = { type: "HttpRequestState", value: `viewport=1280x900; ${MEDIA[mode].map((f) => `${f.name}: ${f.value}`).join("; ")}` };
    const items = [];
    let n = 0;
    const target = (dom, pseudo, bx) => ({ type: "SpecificResource", source, state, selector: [
      { type: "CssSelector", value: dom, ...(pseudo ? { refinedBy: { type: "CssSelector", value: pseudo } } : {}) },
      ...(bx ? [{ type: "FragmentSelector", conformsTo: "http://www.w3.org/TR/media-frags/", value: `xywh=pixel:${bx.x},${bx.y},${bx.w},${bx.h}` }] : []),
    ] });
    const flag = (cls, text, tgt, extra = {}) => items.push({ id: `${source}#color-${mode}-${++n}`, type: "Annotation", motivation: "assessing",
      body: { type: "TextualBody", purpose: "classifying", value: `${cls}: ${text}`, format: "text/plain", "rdfs:label": cls }, target: tgt, generator, ...extra });
    const sysHex = r.system;
    const declared = new Set(r.declared);
    m.mediaApplied = MEDIA[mode].every((f) => r.media[`${f.name}: ${f.value}`] ?? (f.value === "light" ? !r.media["prefers-color-scheme: dark"] : false));
    // these default to currentcolor; under forced-colors getComputedStyle resolves that against the
    // author color, but they paint the forced one. Only an author declaration makes them a claim.
    const CURRENT = { "-webkit-text-fill-color": ["-webkit-text-fill-color"], "text-decoration-color": ["text-decoration-color", "text-decoration"], "text-emphasis-color": ["text-emphasis-color", "text-emphasis"], "-webkit-text-stroke-color": ["-webkit-text-stroke-color", "-webkit-text-stroke"] };
    for (const c of r.seen) {
      m.checked++;
      if (c.a === 0) continue; // transparent
      if (mode === "forced" && CURRENT[c.prop] && !CURRENT[c.prop].some((p) => declared.has(p))) continue;
      // Chrome paints the forced color for text-decoration-color while getComputedStyle still reports
      // the author value (probed 2026-12-20: author red underline painted LinkText). SVG fill is not
      // forced and paints the author value, so it stays a claim.
      if (mode === "forced" && FORCED_PAINT.has(c.prop)) continue;
      let ok, why;
      // forced-colors keeps the author alpha of background-color (css-color-adjust §3.1)
      if (mode === "forced") { ok = c.hex in sysHex && (c.a === 1 || c.prop === "background-color"); why = ok ? null : (c.hex in sysHex ? `system color ${sysHex[c.hex][0]} at alpha ${c.a}` : "not a system color under forced-colors"); }
      else if (byHex.has(c.hex)) { ok = c.a === 1 || alphaTokens.has(c.a); why = ok ? null : `alpha ${c.a} over token ${byHex.get(c.hex).name}; the alpha is not a token`; }
      else { ok = false; why = "not an aya token"; }
      if (ok) continue;
      m.misses++; m.byProp[c.prop] = (m.byProp[c.prop] || 0) + 1;
      const k = `${c.hex}/${c.a}`; missValues.set(k, (missValues.get(k) || 0) + 1);
      const near = mode === "forced" ? null : nearest(c.hex);
      const text = `${c.prop}${c.pseudo ? ` (${c.pseudo})` : ""} = ${c.hex}${c.a < 1 ? ` @${c.a}` : ""} (${c.raw.slice(0, 60)}): ${why}` + (near ? `; nearest token ${near.name} ${near.hex}, ΔE_OK ${near.d.toFixed(4)}` : `; allowed: ${Object.entries(sysHex).map(([h, k]) => `${k.join("/")} ${h}`).join(", ")}`);
      flag("color-miss", text, target(c.dom, c.pseudo, c.box), near ? { "kata:nearest": { id: iri(`token:aya/${near.name}`), hex: near.hex, deltaE_OK: +near.d.toFixed(4) } } : {});
    }
    for (const l of r.literal) {
      const lk = `${l.where}|${l.prop}|${l.value}`; if (literalSeen.has(lk)) continue; literalSeen.add(lk);
      // a custom property is a token definition: off only if its literal is not an aya hex
      if (l.definition) {
        const off = l.literals.filter((x) => { const h = x.startsWith("#") && x.length === 7 ? x.toUpperCase() : null; return !h || !byHex.has(h); });
        if (!off.length) continue;
        m.literalDefinitionsOff++;
      } else m.literal++;
      flag(l.definition ? "literal-color-definition" : "literal-color", `${l.where} { ${l.prop}: ${l.value} } writes ${l.literals.join(", ")} instead of var(--…)`,
        { type: "SpecificResource", source, state, selector: [{ type: "CssSelector", value: "html" }] }, { "kata:cssom": { rule: l.where, prop: l.prop } });
    }
    for (const u of r.unchecked) { m.unchecked++; flag("unchecked", `${u.what}: pixels are not read by the color pass`, target(u.dom, null, u.box)); }
    for (const h of r.sheetsUnchecked) flag("unchecked", `stylesheet ${h}: cross-origin, its rules were not read`, { type: "SpecificResource", source, state, selector: [{ type: "CssSelector", value: "html" }] });
    annoPages.push(annotationPage(`https://${site}/provenance/colors.jsonld#${mode}${pg}`, items));
  }
  m.distinctMissValues = missValues.size;
  m.top = [...missValues.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => {
    const [hex, a] = k.split("/"); const near = mode === "forced" ? null : nearest(hex);
    return { value: hex, alpha: +a, count: n, ...(near ? { nearest: near.name, deltaE_OK: +near.d.toFixed(4) } : {}) };
  });
  await ctx.close();
}
await browser.close(); server?.close();

const collId = `https://${site}/provenance/colors.jsonld`;
writeFileSync(join(outDir, `colors-${site}.jsonld`), JSON.stringify(collection({ id: collId, label: `Color pass on ${site}`, pages: annoPages }), null, 1) + "\n");
writeFileSync(join(outDir, `colors-${site}.json`), JSON.stringify(summary, null, 1) + "\n");
for (const [mode, m] of Object.entries(summary.modes))
  console.log(`${site} ${mode.padEnd(6)} ${m.mediaApplied ? "" : "(MEDIA NOT APPLIED) "}checked ${m.checked} · misses ${m.misses} (${m.distinctMissValues} values) · literal ${m.literal} (+${m.literalDefinitionsOff} off-palette definitions) · unchecked ${m.unchecked}`);
if (CHECK && Object.values(summary.modes).some((m) => m.misses)) process.exit(1);
