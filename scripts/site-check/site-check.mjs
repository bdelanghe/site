#!/usr/bin/env node
// site-check: accessibility + design check over every page of a site, in a real Chrome.
//
//   node site-check.mjs <site-origin-or-sitemap-url> [...] [--json out.json] [--md out.md]
//   SITE_CHECK_PAGES=/,/resume node site-check.mjs http://127.0.0.1:8080   (explicit pages, local only)
//
// Fails closed: an empty sitemap, a colour outside sRGB, a missing or mismatched pin, or (when
// CI is set) a missing Impeccable engine or any local-only override (SITE_CHECK_PAGES,
// SITE_CHECK_SKIP, SITE_CHECK_MODULES, SITE_CHECK_CHANNEL) stops the run with exit 2. Text over a
// background image cannot be scored by APCA; it is listed as unscored, never passed silently. Pins live in code (lib.mjs), not in env.
//
// Pages come from the site's sitemap.xml (sitemap indexes followed), so every page is
// scanned, not just the home page. Each page gets these checks; every finding is a flag
// and the run exits 1 when any flag is raised (Bobby 2026-12-20: fix every flag, even
// suspected false positives; no ignore lists, no loosened rules).
//
//   axe          axe-core, tags wcag2a wcag2aa wcag21a wcag21aa wcag22a wcag22aa best-practice,
//                EVERY impact (minor included). Covers WCAG contrast, target size (2.5.8),
//                landmarks, alt text, heading order, lang, names.
//   lighthouse   Lighthouse accessibility category; any score below 1 flags its failing audits.
//   apca         APCA Lc of each text run against its painted background; |Lc| below the
//                bar flags. Bar 60 is aya's choice; apca.mjs is aya's file, pinned (lib.mjs).
//   focus        Tab through the page; a focused control whose outline, box-shadow, colour,
//                background and underline all match its unfocused state flags (2.4.7/2.4.11).
//   motion       Under prefers-reduced-motion: reduce, any running animation or smooth
//                scrolling flags (2.3.3).
//   reflow       At a 320 CSS px viewport (400% zoom of 1280), page-level horizontal scroll
//                flags, naming the widest element not inside its own scroller (1.4.10).
//   type-scale   A rendered font size that is not one of the page's --*text-* tokens flags.
//   spacing      A margin/padding/gap that is not one of the page's --*space-* tokens flags
//                (skipped, and reported once, when the page defines no space tokens).
//   measure      A multi-line paragraph averaging more than 80 characters a line flags (1.4.8).
//   straggler    A multi-line paragraph or heading whose last line is one word flags.
//   cls          Cumulative layout shift during load above 0.1 flags.
//   impeccable   Impeccable `detect` (sha256-pinned engine) on the page, IMPECCABLE_BIN names the binary;
//                its sha256 must match lib.mjs for this platform. Required when CI is set.
//
// Pinning: the npm tools come from this directory's package-lock.json (sha512 per tarball);
// that lockfile's own sha256 is pinned below and checked before anything runs. apca.mjs
// and the Impeccable engine are pinned by sha256 too. Chrome is the installed one.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, existsSync, mkdtempSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { APCA_SHA256, IMPECCABLE_SHA256, assertNoCiOverrides, sitemapLocs, requirePages, parseSrgb, compositeBg } from "./lib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LOCK_SHA256 = "55ef1859e6afd5b1474340ad265d5242b99277663fba6dc328f059e75e9414fe";
const APCA_BAR = 60; // aya choice "apca (bar 60)"
const MEASURE_MAX = 80; // WCAG 1.4.8: no more than 80 characters a line
const CLS_MAX = 0.1; // Web Vitals "good" ceiling
const IMPECCABLE = { bin: process.env.IMPECCABLE_BIN, sha256: IMPECCABLE_SHA256[`${process.platform}-${process.arch}`] };

try { assertNoCiOverrides(process.env); } catch (e) { console.error(`site-check: ${e.message}`); process.exit(2); }
if (process.env.CI && !IMPECCABLE.bin) { console.error("site-check: IMPECCABLE_BIN is required when CI is set"); process.exit(2); }
const sha256 = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const die = (m) => { console.error(`site-check: ${m}`); process.exit(2); };

const MODULES = process.env.SITE_CHECK_MODULES || HERE;
const lock = join(MODULES, "package-lock.json");
if (!existsSync(lock)) die(`no lockfile at ${lock}`);
if (sha256(lock) !== LOCK_SHA256) die(`lockfile sha256 ${sha256(lock)} is not the pinned ${LOCK_SHA256}`);
const apcaPath = join(HERE, "apca.mjs");
if (sha256(apcaPath) !== APCA_SHA256) die(`apca.mjs sha256 does not match the pinned ${APCA_SHA256}`);
if (IMPECCABLE.bin && (!IMPECCABLE.sha256 || sha256(IMPECCABLE.bin) !== IMPECCABLE.sha256)) die(`impeccable engine sha256 is not the pinned ${IMPECCABLE.sha256 || "(no pin for this platform)"}; refusing to run`);
const require = createRequire(join(MODULES, "package.json"));
const { chromium } = require("playwright-core");
const AXE_SOURCE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const { apcaLc } = await import(pathToFileURL(apcaPath).href);

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i < 0 ? null : args.splice(i, 2)[1]; };
const jsonOut = opt("--json"), mdOut = opt("--md"), serveDir = opt("--serve");
const skip = new Set((process.env.SITE_CHECK_SKIP || "").split(",").filter(Boolean)); // local runs only; refused when CI is set
if (!args.length && !serveDir) die("usage: site-check.mjs <origin-or-sitemap> [...] | --serve <dist> [--json f] [--md f]");

async function pagesOf(target) {
  if (process.env.SITE_CHECK_PAGES) return process.env.SITE_CHECK_PAGES.split(",").map((p) => new URL(p, target).href);
  const start = target.endsWith(".xml") ? target : new URL("/sitemap.xml", target).href;
  const seen = new Set(), out = [];
  const visit = async (u) => {
    if (seen.has(u)) return; seen.add(u);
    const r = await fetch(u); if (!r.ok) die(`sitemap ${u}: HTTP ${r.status}`);
    const { index, locs } = sitemapLocs(await r.text());
    if (index) for (const l of locs) await visit(l); else out.push(...locs);
  };
  await visit(start);
  try { requirePages(out, start); } catch (e) { die(e.message); }
  // A sitemap names the public origin; when scanning a local build, keep the path, use our origin.
  const origin = new URL(target).origin;
  return [...new Set(out.map((l) => { const u = new URL(l); return origin + u.pathname + u.search; }))];
}

// ── in-page measurements (run inside the browser) ────────────────────────────
function measure({ measureMax }) {
  const px = (v) => parseFloat(v) || 0;
  const visible = (el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && +s.opacity !== 0; };
  const desc = (el) => { let d = el.tagName.toLowerCase(); if (el.id) d += "#" + el.id; else if (el.classList.length) d += "." + [...el.classList].slice(0, 2).join("."); const t = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 50); return t ? `${d} "${t}"` : d; };
  const rootStyle = getComputedStyle(document.documentElement);
  const tokens = (re) => { const vals = new Map(); for (const sheet of document.styleSheets) { let rules; try { rules = sheet.cssRules; } catch { continue; } const walk = (rs) => { for (const r of rs) { if (r.cssRules) walk(r.cssRules); if (!r.style) continue; for (const n of r.style) if (n.startsWith("--") && re.test(n)) vals.set(n, rootStyle.getPropertyValue(n).trim()); } }; walk(rules); } return vals; };
  const probe = document.createElement("div"); probe.style.cssText = "position:absolute;visibility:hidden"; document.body.appendChild(probe);
  const resolvePx = (prop, v) => { probe.style[prop] = v; const out = px(getComputedStyle(probe)[prop]); probe.style[prop] = ""; return out; };
  const textTokens = tokens(/^--([a-z]+-)?(text|font-size|fs)-/);
  const spaceTokens = tokens(/^--([a-z]+-)?(space|spacing)-/);
  const sizeSet = [...textTokens].map(([n, v]) => [n, resolvePx("fontSize", v)]).filter(([, v]) => v > 0);
  const spaceSet = [...spaceTokens].map(([n, v]) => [n, resolvePx("width", v)]);
  probe.remove();
  const onScale = (v, set) => set.some(([, t]) => Math.abs(t - v) < 0.5);
  const out = { typeScale: [], spacing: [], measure: [], straggler: [], apcaRuns: [], noSpaceTokens: spaceSet.length === 0, textTokens: sizeSet.length };

  const all = [...document.body.querySelectorAll("*")].filter(visible);
  const seenSize = new Map(), seenSpace = new Map();
  for (const el of all) {
    const s = getComputedStyle(el);
    const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (ownText) {
      const fs = px(s.fontSize);
      if (sizeSet.length && !onScale(fs, sizeSet)) { const k = fs.toFixed(2); if (!seenSize.has(k)) seenSize.set(k, desc(el)); }
      out.apcaRuns.push({ el: desc(el), color: s.color, bg: (() => { // background layers, element outward; composited in Node (lib.mjs compositeBg)
        const layers = [];
        for (let e = el; e; e = e.parentElement) { const st = getComputedStyle(e); if (st.backgroundImage !== "none") return "image"; layers.push(st.backgroundColor); }
        return layers;
      })(), size: fs, weight: s.fontWeight });
    }
    if (spaceSet.length) for (const p of ["marginTop", "marginRight", "marginBottom", "marginLeft", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "rowGap", "columnGap"]) {
      const v = px(s[p]); if (!v || s[p] === "normal") continue; if (p.startsWith("margin")) { const cv = el.computedStyleMap().get(p.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())); if (cv && String(cv) === "auto") continue; } // auto margins resolve to leftover space, not a spacing choice
      if (!onScale(Math.abs(v), spaceSet)) { const k = `${p.replace(/Top|Right|Bottom|Left/, "")} ${Math.abs(v).toFixed(2)}`; if (!seenSpace.has(k)) seenSpace.set(k, desc(el)); }
    }
  }
  out.typeScale = [...seenSize].map(([v, el]) => `${v}px not a text token, e.g. ${el}`);
  out.spacing = [...seenSpace].map(([v, el]) => `${v}px not a space token, e.g. ${el}`);

  const lines = (el) => { // word boxes grouped into lines
    const words = []; const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n; (n = tw.nextNode());) { const re = /\S+/g; let m; while ((m = re.exec(n.textContent))) { const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length); const b = r.getClientRects()[0]; if (b && b.width) words.push({ w: m[0], top: Math.round(b.top), len: m[0].length }); } }
    const ls = []; for (const w of words) { const l = ls.find((x) => Math.abs(x.top - w.top) < 3); if (l) { l.words.push(w); } else ls.push({ top: w.top, words: [w] }); }
    return ls.sort((a, b) => a.top - b.top);
  };
  for (const el of all.filter((e) => e.matches("p, li, dd, blockquote, figcaption, h1, h2, h3, h4, h5, h6"))) {
    if ([...el.querySelectorAll("*")].some((c) => !/^inline/.test(getComputedStyle(c).display) || getComputedStyle(c).display === "inline-flex")) continue; // prose runs only
    if (getComputedStyle(el).display !== "block" && getComputedStyle(el).display !== "list-item") continue;
    const ls = lines(el); if (ls.length < 2) continue;
    const chars = (el.textContent || "").replace(/\s+/g, " ").trim().length;
    if (!el.matches("h1,h2,h3,h4,h5,h6") && chars / ls.length > measureMax) out.measure.push(`${(chars / ls.length).toFixed(0)} chars/line over ${ls.length} lines: ${desc(el)}`);
    const last = ls[ls.length - 1];
    if (last.words.length === 1 && last.words[0].len > 0) out.straggler.push(`last line is one word "${last.words[0].w}": ${desc(el)}`);
  }
  return out;
}

function focusState() {
  const el = document.activeElement; if (!el || el === document.body) return null;
  const s = getComputedStyle(el);
  const d = el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + ` "${(el.textContent || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
  return { d, key: [s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0 ? s.outlineStyle + s.outlineWidth + s.outlineColor : "none", s.boxShadow, s.color, s.backgroundColor, s.textDecorationLine, s.borderColor].join("|") };
}

const unscoredBy = new Map(); // url -> runs APCA could not score (text over a background image)
async function checkPage(browser, url) {
  const flags = [];
  const add = (check, msg) => flags.push({ check, msg });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: true }); // axe is injected
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.__cls = 0; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true }); } catch {} });
  const resp = await page.goto(url, { waitUntil: "networkidle" });
  if (!resp || resp.status() >= 400) { add("http", `HTTP ${resp && resp.status()}`); await ctx.close(); return flags; }
  await page.waitForTimeout(800);

  if (!skip.has("cls")) { const cls = await page.evaluate(() => window.__cls); if (cls > CLS_MAX) add("cls", `cumulative layout shift ${cls.toFixed(3)} > ${CLS_MAX}`); }

  if (!skip.has("axe")) {
    await page.addScriptTag({ content: AXE_SOURCE });
    const res = await page.evaluate(() => window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa", "best-practice"] }, resultTypes: ["violations"] }));
    for (const v of res.violations) add("axe", `${v.id} (${v.impact}) ${v.help}: ${v.nodes.slice(0, 4).map((n) => n.target.join(" ")).join(", ")}${v.nodes.length > 4 ? ` +${v.nodes.length - 4}` : ""}`);
  }

  const m = await page.evaluate(measure, { measureMax: MEASURE_MAX });
  if (!skip.has("type-scale")) { if (!m.textTokens) add("type-scale", "page defines no --*text-* tokens"); for (const x of m.typeScale) add("type-scale", x); }
  if (!skip.has("spacing")) { if (m.noSpaceTokens) add("spacing", "page defines no --*space-* tokens, so spacing rhythm cannot be checked"); for (const x of m.spacing) add("spacing", x); }
  if (!skip.has("measure")) for (const x of m.measure) add("measure", x);
  if (!skip.has("straggler")) for (const x of m.straggler) add("straggler", x);
  if (!skip.has("apca")) {
    const seen = new Set();
    for (const r of m.apcaRuns) {
      if (r.bg === "image") { // APCA needs a flat background: list the run as unscored, never pass it silently
        const u = unscoredBy.get(url) || []; if (!u.some((x) => x.color === r.color)) u.push({ check: "apca", color: r.color, el: r.el, why: "text over a background image" }); unscoredBy.set(url, u); continue;
      }
      let fg, bg;
      try { bg = compositeBg(r.bg); fg = parseSrgb(r.color); }
      catch (e) { const k = e.message; if (!seen.has(k)) { seen.add(k); add("apca", `cannot score, ${e.message}, e.g. ${r.el}`); } continue; }
      if (fg[3] < 1) { for (let i = 0; i < 3; i++) fg[i] = fg[i] * fg[3] + bg[i] * (1 - fg[3]); }
      const lc = Math.abs(apcaLc(fg.slice(0, 3), bg));
      const bgName = `rgb(${bg.map((v) => Math.round(v)).join(", ")})`;
      const k = `${r.color}|${bgName}`; if (lc < APCA_BAR && !seen.has(k)) { seen.add(k); add("apca", `Lc ${lc.toFixed(1)} < ${APCA_BAR}: ${r.color} on ${bgName}, e.g. ${r.el}`); }
    }
  }

  if (!skip.has("focus")) {
    const before = new Map();
    const count = await page.evaluate(() => document.querySelectorAll("a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex='-1'])").length);
    await page.evaluate(() => { document.activeElement && document.activeElement.blur(); window.scrollTo(0, 0); });
    const seen = new Set();
    for (let i = 0; i < Math.min(count + 2, 250); i++) {
      // unfocused baseline for whatever Tab is about to land on is taken after the move by blurring
      await page.keyboard.press("Tab");
      const f = await page.evaluate(focusState); if (!f || seen.has(f.d)) continue; seen.add(f.d);
      const base = await page.evaluate(() => { const el = document.activeElement; el.blur(); const s = getComputedStyle(el); const k = [s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0 ? s.outlineStyle + s.outlineWidth + s.outlineColor : "none", s.boxShadow, s.color, s.backgroundColor, s.textDecorationLine, s.borderColor].join("|"); el.focus({ focusVisible: true }); return k; });
      before.set(f.d, base);
      if (base === f.key) add("focus", `no visible focus change: ${f.d}`);
    }
  }

  if (!skip.has("motion")) {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload({ waitUntil: "networkidle" }); await page.waitForTimeout(500);
    await page.mouse.wheel(0, 1200); await page.waitForTimeout(400);
    const mo = await page.evaluate(() => {
      const r = [];
      for (const a of document.getAnimations()) { const t = a.effect && a.effect.getTiming(); if (a.playState === "running" && t && (t.iterations === Infinity || Number(t.duration) > 0)) { const el = a.effect.target; r.push(`running ${a.animationName || a.transitionProperty || "animation"} on ${el ? el.tagName.toLowerCase() + (el.className ? "." + String(el.className).split(" ")[0] : "") : "?"}`); } }
      if (getComputedStyle(document.documentElement).scrollBehavior === "smooth") r.push("html scroll-behavior: smooth");
      return [...new Set(r)];
    });
    for (const x of mo) add("motion", `under reduced motion: ${x}`);
  }

  if (!skip.has("reflow")) {
    await page.setViewportSize({ width: 320, height: 640 }); await page.waitForTimeout(300);
    const rf = await page.evaluate(() => {
      const w = document.documentElement.clientWidth, sw = document.documentElement.scrollWidth;
      if (sw <= w + 1) return null;
      const inScroller = (el) => { for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) { const o = getComputedStyle(e).overflowX; if (o === "auto" || o === "scroll" || o === "hidden" || o === "clip") return true; } return false; };
      const wide = [...document.body.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > w + 1 && !inScroller(e)).sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right).slice(0, 3).map((e) => `${e.tagName.toLowerCase()}${e.className ? "." + String(e.className).split(" ")[0] : ""} to ${Math.round(e.getBoundingClientRect().right)}px`);
      return `page scrolls sideways at 320px (scrollWidth ${sw}): ${wide.join(", ")}`;
    });
    if (rf) add("reflow", rf);
  }
  await ctx.close();

  if (!skip.has("lighthouse")) {
    const lh = (await import(pathToFileURL(require.resolve("lighthouse")).href)).default;
    const port = Number(new URL(browser.__cdp).port);
    const r = await lh(url, { port, onlyCategories: ["accessibility"], output: "json", logLevel: "error" });
    const cat = r.lhr.categories.accessibility;
    console.error(`site-check: lighthouse accessibility ${Math.round(cat.score * 100)} ${url}`);
    if (cat.score < 1) for (const ref of cat.auditRefs) { const a = r.lhr.audits[ref.id]; if (ref.weight > 0 && a.score !== null && a.score < 1) add("lighthouse", `${a.id}: ${a.title} (score ${Math.round(cat.score * 100)})`); }
  }

  if (IMPECCABLE.bin && !skip.has("impeccable")) {
    const home = mkdtempSync(join(tmpdir(), "impeccable-"));
    let raw = "[]";
    // Async on purpose: --serve answers from this process, so a sync child would block the server it fetches.
    try { raw = (await promisify(execFile)(IMPECCABLE.bin, ["detect", "--json", url], { env: { ...process.env, HOME: home, IMPECCABLE_HOME: join(home, ".impeccable"), DO_NOT_TRACK: "1" }, encoding: "utf8", maxBuffer: 64 << 20 })).stdout; }
    catch (e) { if (e.code === 2) raw = e.stdout; else add("impeccable", `detect failed (exit ${e.code}): ${String(e.stderr || "").trim().slice(0, 200)}`); }
    for (const x of JSON.parse(raw || "[]")) add("impeccable", `${x.antipattern || x.rule || x.id} ${x.severity || ""}: ${String(x.snippet || x.description || "").replace(/\n/g, " ").slice(0, 140)}`);
  }
  return flags;
}

// --serve <dist>: serve a built site on 127.0.0.1 (clean URLs: /x -> x.html or x/index.html) and scan it.
if (serveDir) {
  const { createServer } = await import("node:http");
  const { extname, resolve, sep } = await import("node:path");
  const root = resolve(serveDir);
  const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".xml": "application/xml", ".txt": "text/plain", ".ico": "image/x-icon", ".pdf": "application/pdf" };
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const tries = [path, path + ".html", join(path, "index.html")].map((p) => resolve(root, "." + p));
    const file = tries.find((f) => (f === root || f.startsWith(root + sep)) && existsSync(f) && !f.endsWith(sep) && (() => { try { return readFileSync(f) && true; } catch { return false; } })());
    if (!file) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream" }); res.end(readFileSync(file));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  args.unshift(`http://127.0.0.1:${server.address().port}/`);
  process.on("exit", () => server.close());
}

// One Chrome with a fixed debugging port, so Lighthouse can drive the same browser.
const cdpPort = 9300 + Math.floor(Math.random() * 500);
const browser = await chromium.launch({ channel: process.env.SITE_CHECK_CHANNEL || "chrome", args: [`--remote-debugging-port=${cdpPort}`] });
browser.__cdp = `http://127.0.0.1:${cdpPort}`;
const report = { at: new Date().toISOString(), lockSha256: LOCK_SHA256, apcaSha256: APCA_SHA256, impeccableSha256: IMPECCABLE.bin ? IMPECCABLE.sha256 : null, sites: [] };
let total = 0, unscoredTotal = 0;
for (const target of args) {
  const pages = await pagesOf(target);
  const site = { target, pages: [] };
  for (const url of pages) {
    let flags;
    try { flags = await checkPage(browser, url); } catch (e) { flags = [{ check: "error", msg: String(e.message || e).split("\n")[0] }]; }
    const unscored = unscoredBy.get(url) || [];
    total += flags.length; unscoredTotal += unscored.length; site.pages.push({ url, flags, unscored });
    console.error(`site-check: ${url} ${flags.length ? flags.length + " flag(s)" : "clean"}`);
  }
  report.sites.push(site);
}
await browser.close();
report.flags = total; report.unscored = unscoredTotal;
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 1));
const md = [`# Site check ${report.at}`, "", `Flags: ${total}. Unscored: ${unscoredTotal} (text over a background image; APCA cannot score it). Pins: lockfile ${LOCK_SHA256}, apca ${APCA_SHA256}${report.impeccableSha256 ? `, impeccable ${report.impeccableSha256}` : ""}.`, ""];
for (const s of report.sites) { md.push(`## ${s.target}`, ""); for (const p of s.pages) { md.push(`### ${p.url}`); if (!p.flags.length) md.push("- clean"); for (const f of p.flags) md.push(`- \`${f.check}\` ${f.msg}`); for (const u of p.unscored) md.push(`- unscored \`${u.check}\` ${u.color} ${u.why}, e.g. ${u.el}`); md.push(""); } }
if (mdOut) writeFileSync(mdOut, md.join("\n")); else console.log(md.join("\n"));
process.exit(total ? 1 : 0); // exit also closes the --serve server
