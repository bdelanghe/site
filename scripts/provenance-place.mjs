#!/usr/bin/env node
// provenance-place — give every graph node its coordinates on the rendered page, and
// flag what was rendered without one. The "did" concern applied to a page:
//   page Entity  generatedBy  build Activity,  which  used  the node Entities placed on it.
//
//   PROVENANCE_TAG=1 node build.mjs          # dist-prov/, atoms carry data-src (provenance-tag.mjs)
//   node scripts/provenance-place.mjs --graph copy-graph.json [--evidence evidence.json]
//        [--pages /,/resume,/blog] [--out report.json] [--annotations annotations.jsonld] [--overlay dir] [--check]
//   report.json holds counts; annotations.jsonld holds every placement and flag (provenance-annotations.mjs)
//
// Placement: for each page, a headless browser records, per atom, its node id (or none),
// its DOM path and its bounding box. An atom is
//   text  — a visible text run, grouped by the nearest data-src element (or its parent)
//   attr  — <title>, meta description/og/twitter, alt, aria-label (data-src-attr)
//   style — a computed color / background-color / border-color / font-family / font-size
//           on an element that shows text, resolved to the brand token (--bs-*) whose
//           value it equals; a token whose hex is in the colors model (evidence.json) is PROVEN.
// Classes:
//   used          a graph node placed at >= 1 coordinate
//   unused        a graph node in this page's scope placed nowhere
//   duplicated    one node at >= 2 coordinates, or two nodes with one meaning
//                 (derivedFrom / closeMatch between placed nodes, or near-identical text)
//   noProvenance  a visible atom with no node id, or one whose id the graph does not hold
// --check: exit 1 on any noProvenance atom; duplicated warns; unused is listed.
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const dist = arg("dist", join(root, "dist-prov"));
const pages = arg("pages", "/,/resume,/blog").split(",");
const graphPath = arg("graph");
const evidencePath = arg("evidence");
const outPath = arg("out", join(root, "provenance-report.json"));
const annoPath = arg("annotations", join(dirname(outPath), "annotations.jsonld"));
const overlayDir = arg("overlay");
const CHECK = process.argv.includes("--check");
const SITE = "robertdelanghe.dev";

if (!existsSync(join(dist, "index.html")) || !readFileSync(join(dist, "index.html"), "utf8").includes("data-src")) {
  console.error(`✗ ${dist} is not a tagged build. Run: PROVENANCE_TAG=1 node build.mjs`);
  process.exit(2);
}

// ---- the graph: facto `copy` export ({vertices:[{id,labels,props}], edges:[{src,label,dst}]}) ----
const graph = graphPath ? JSON.parse(readFileSync(graphPath, "utf8")) : { vertices: [], edges: [] };
const nodes = new Map(graph.vertices.map((v) => [v.id, v]));
const inScope = (v) => v.labels.includes("CopyString") && String(v.props.page || "").startsWith(SITE);
const pageOf = (v) => (v.props.page === `${SITE}/resume` ? "/resume" : v.props.page === SITE ? "/" : null);
const norm = (s) => String(s ?? "").normalize("NFKC").replace(/[↗↘→←↓↑︎️]/g, " ").replace(/\s+/g, " ").replace(/ +([,.;:!?)\]])/g, "$1").trim().replace(/^[·—–|,\s]+|[·—–|,\s]+$/g, "").toLowerCase();
const byValue = new Map(); // normalized value -> [node ids], for atoms resolved by value
for (const v of graph.vertices) {
  const val = v.props.value ?? (v.labels.includes("Organization") || v.labels.includes("Person") ? v.props.name : null);
  if (!val) continue;
  const k = norm(val);
  byValue.set(k, [...(byValue.get(k) || []), v.id]);
}
// repo sources that are not (yet) graph nodes: a value found only here is sourced but ungraphed
const catalog = JSON.parse(readFileSync(join(root, "data", "audit", "catalog.json"), "utf8"));
const catalogByValue = new Map();
for (const [k, t] of Object.entries(catalog)) { const n = norm(String(t.value ?? "").replace(/<[^>]+>/g, "")); if (n) catalogByValue.set(n, [...(catalogByValue.get(n) || []), k]); }
const about = new Map();
for (const e of graph.edges) if (e.label === "about") about.set(e.src, new Set([...(about.get(e.src) || []), e.dst]));
// two nodes about disjoint non-person entities (three positions that share a title) are not one meaning
const distinctSubjects = (a, b) => {
  const A = [...(about.get(a) || [])].filter((x) => !x.startsWith("person:")), B = [...(about.get(b) || [])].filter((x) => !x.startsWith("person:"));
  return A.length && B.length && !A.some((x) => B.includes(x));
};
const sameMeaningEdges = graph.edges.filter((e) => e.label === "derivedFrom" || e.label === "closeMatch" || e.label === "alsoKnownAs")
  .filter((e) => nodes.has(e.src) && nodes.has(e.dst) && inScope(nodes.get(e.src)) && inScope(nodes.get(e.dst)));

// ---- design tokens: brand tokens.css, and the colors model's proven set ----
const evidence = evidencePath ? JSON.parse(readFileSync(evidencePath, "utf8")) : { tokens: [] };
// colors model status by hex: PROVEN (no open obligation) beats an exception that awaits a blessing
const modelHex = new Map();
for (const t of evidence.tokens.filter((t) => typeof t.hex === "string")) {
  const k = t.hex.toUpperCase(), st = (t.open || []).length ? `exception:${t.name}` : `proven:${t.name}`;
  if (!modelHex.has(k) || st.startsWith("proven")) modelHex.set(k, st);
}

// ---- serve the tagged build ----
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json", ".webp": "image/webp", ".jpg": "image/jpeg" };
const server = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const cands = p.endsWith("/") ? [join(dist, p, "index.html")] : [join(dist, p), join(dist, `${p}.html`), join(dist, p, "index.html")];
  const f = cands.find((c) => c.startsWith(dist) && existsSync(c) && statSync(c).isFile());
  if (!f) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": TYPES[extname(f)] || "application/octet-stream" });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const { chromium } = await import("playwright");
const browser = await chromium.launch({ channel: process.env.PROV_CHANNEL || (process.env.CI ? undefined : "chrome") });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });

// Runs in the page: collect atoms with DOM path + box.
const collect = () => {
  const path = (el) => {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
      const i = e.parentElement ? [...e.parentElement.children].filter((c) => c.tagName === e.tagName).indexOf(e) + 1 : 1;
      parts.unshift(`${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}:nth-of-type(${i})`);
    }
    return parts.join(" > ");
  };
  const box = (r) => ({ x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) });
  const visible = (el) => { const s = getComputedStyle(el); return s.visibility !== "hidden" && s.display !== "none" && +s.opacity !== 0; };
  const atoms = [];
  // text: group visible runs by the nearest data-src element, else by parent element
  const groups = new Map();
  // offsets count every text node under body, in tree order: that is document.body.textContent,
  // which TextPositionSelector and TextQuoteSelector index into
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const bodyText = document.body.textContent;
  let off = 0;
  for (let t; (t = walker.nextNode());) {
    const start = off; off += t.nodeValue.length;
    const txt = t.nodeValue.replace(/\s+/g, " ").trim();
    if (!/[\p{L}\p{N}]/u.test(txt)) continue; // glyphs and separators carry no copy
    const p = t.parentElement;
    if (!p || p.closest("script,style,noscript,template,svg,pre,[hidden],[aria-hidden=true]")) continue;
    if (!visible(p)) continue;
    const range = document.createRange(); range.selectNodeContents(t);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length) continue;
    // nearest ancestor with data-src that wholly owns this run (an outer span of a nested mark wins only if no inner)
    const owner = p.closest("[data-src]");
    const key = owner || p;
    const g = groups.get(key) || { el: key, src: owner ? owner.getAttribute("data-src") : null, text: [], rects: [], start, end: off };
    // first and last text node of the group, trimmed to the visible run
    const lead = t.nodeValue.length - t.nodeValue.trimStart().length, trail = t.nodeValue.length - t.nodeValue.trimEnd().length;
    if (!g.text.length) g.start = start + lead;
    g.end = off - trail;
    g.text.push(txt); g.rects.push(...rects);
    groups.set(key, g);
  }
  const quote = (s, e) => ({ exact: bodyText.slice(s, e), prefix: bodyText.slice(Math.max(0, s - 32), s), suffix: bodyText.slice(e, e + 32) });
  for (const g of groups.values()) {
    const xs = g.rects.map((r) => r.left), ys = g.rects.map((r) => r.top), xe = g.rects.map((r) => r.right), ye = g.rects.map((r) => r.bottom);
    atoms.push({ kind: "text", src: g.src, text: g.text.join(" "), dom: path(g.el), pos: { start: g.start, end: g.end }, quote: quote(g.start, g.end),
      box: box({ left: Math.min(...xs), top: Math.min(...ys), width: Math.max(...xe) - Math.min(...xs), height: Math.max(...ye) - Math.min(...ys) }) });
  }
  // attr: head metadata (page-level, no box) and alt/aria-label/title on visible elements
  const attrSrc = (el, name) => {
    const m = (el.getAttribute("data-src-attr") || "").split(" ").map((x) => x.split("=")).find(([a]) => a === name);
    return m ? m.slice(1).join("=") : (name === "text" ? el.getAttribute("data-src") : null);
  };
  const title = document.querySelector("title");
  if (title) atoms.push({ kind: "attr", attr: "title", src: title.getAttribute("data-src"), text: title.textContent.trim(), dom: "head > title", box: null });
  for (const m of document.querySelectorAll("meta[name],meta[property]")) {
    const n = m.getAttribute("name") || m.getAttribute("property");
    if (!/^(description|og:title|og:description|og:image:alt|twitter:title|twitter:description|twitter:image:alt)$/i.test(n)) continue;
    atoms.push({ kind: "attr", attr: `meta ${n}`, src: attrSrc(m, "content"), text: m.getAttribute("content"), dom: `head > meta[${m.hasAttribute("name") ? "name" : "property"}="${n}"]`, box: null });
  }
  for (const el of document.body.querySelectorAll("[alt],[aria-label],[title]")) {
    if (el.closest("svg")) continue;
    for (const a of ["alt", "aria-label", "title"]) {
      const v = el.getAttribute(a); if (!v || !/[\p{L}\p{N}]/u.test(v)) continue;
      const r = el.getBoundingClientRect();
      atoms.push({ kind: "attr", attr: a, src: attrSrc(el, a), text: v, dom: path(el), box: r.width && r.height ? box(r) : null });
    }
  }
  // style: resolve computed values to --bs-* tokens by probing each token's computed form
  const rootStyle = getComputedStyle(document.documentElement);
  const tokenNames = [];
  for (const sheet of document.styleSheets) {
    let rules; try { rules = sheet.cssRules; } catch { continue; }
    const scan = (rs) => { for (const r of rs) { if (r.style) for (const p of r.style) if (p.startsWith("--bs-")) tokenNames.push(p); if (r.cssRules) scan(r.cssRules); } };
    scan(rules);
  }
  const probe = document.createElement("div"); probe.style.cssText = "position:absolute;visibility:hidden;border:0 solid"; document.body.appendChild(probe);
  const tokenFor = { color: new Map(), "font-family": new Map(), "font-size": new Map() };
  const raw = {}, sameValue = {};
  for (const t of new Set(tokenNames)) {
    raw[t] = rootStyle.getPropertyValue(t).trim();
    probe.style.color = ""; probe.style.fontFamily = ""; probe.style.fontSize = "";
    probe.style.color = `var(${t})`; const c = getComputedStyle(probe).color;
    if (/^--bs-(color|grade)-/.test(t) && c && /^rgb/.test(c)) { if (!tokenFor.color.has(c)) tokenFor.color.set(c, t); (sameValue[c] ||= []).push(t); }
    probe.style.fontFamily = `var(${t})`; if (/^--bs-font-/.test(t)) tokenFor["font-family"].set(getComputedStyle(probe).fontFamily, t);
    probe.style.fontSize = `var(${t})`; if (/^--bs-text-/.test(t)) tokenFor["font-size"].set(getComputedStyle(probe).fontSize, t);
  }
  probe.remove();
  const seen = new Set();
  for (const g of groups.values()) {
    const el = g.el.nodeType === 1 ? g.el : g.el.parentElement;
    const s = getComputedStyle(el);
    const props = [["color", s.color, "color"], ["font-family", s.fontFamily, "font-family"], ["font-size", s.fontSize, "font-size"]];
    // background: the nearest ancestor that paints one
    for (let e = el; e; e = e.parentElement) { const b = getComputedStyle(e).backgroundColor; if (b && b !== "rgba(0, 0, 0, 0)" && b !== "transparent") { props.push(["background-color", b, "color"]); break; } }
    for (const [prop, value, space] of props) {
      const k = `${path(el)}|${prop}`; if (seen.has(k)) continue; seen.add(k);
      const tok = tokenFor[space].get(value) || null;
      const r = el.getBoundingClientRect();
      atoms.push({ kind: "style", prop, value, src: tok ? `token:${tok.slice(2)}` : null, tokenRaw: tok ? raw[tok] : null, dom: path(el), box: box(r) });
    }
  }
  const declared = [...new Set(tokenNames)].map((t) => ({ id: `token:${t.slice(2)}`, raw: raw[t] }));
  const tokenTwins = Object.values(sameValue).filter((l) => l.length > 1).map((l) => l.map((t) => `token:${t.slice(2)}`));
  return { atoms, declared, tokenTwins, size: { w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight } };
};

// near-duplicate: trigram Jaccard on normalized text
const grams = (s) => { const n = norm(s); const g = new Set(); for (let i = 0; i < n.length - 2; i++) g.add(n.slice(i, i + 3)); return g; };
const jaccard = (a, b) => { let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i || 1); };

const commit = (() => { try { return execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(); } catch { return "unknown"; } })();
const activity = `activity:build/${SITE}/${commit.slice(0, 12)}`;
const report = { schema: "provenance-placement/v0", site: SITE, commit, activity, graph: graphPath ? { path: graphPath, vertices: graph.vertices.length, edges: graph.edges.length } : null, pages: {} };
if (overlayDir) mkdirSync(overlayDir, { recursive: true });

for (const pg of pages) {
  const page = await ctx.newPage();
  await page.goto(base + pg, { waitUntil: "networkidle" });
  const { atoms, declared, tokenTwins, size } = await page.evaluate(collect);
  if (overlayDir) await page.screenshot({ path: join(overlayDir, `${pg === "/" ? "home" : pg.slice(1).replace(/\//g, "-")}.png`), fullPage: true });
  await page.close();

  // resolve + classify each atom
  for (const a of atoms) {
    if (a.kind === "style") {
      if (a.src) {
        const hex = a.tokenRaw && /^#[0-9a-f]{6}$/i.test(a.tokenRaw) ? a.tokenRaw.toUpperCase() : null;
        a.method = "token"; a.class = "used";
        a.tokenStatus = hex ? (modelHex.get(hex) || "not in colors model") : "not a color (no model yet)";
      } else { a.class = "noProvenance"; a.reason = "computed value equals no --bs-* token"; }
      continue;
    }
    if (a.src) {
      a.method = "emit";
      if (nodes.has(a.src)) {
        // the node must hold what the page shows: an empty slot or a different value is
        // a claim of provenance the graph does not back
        const held = norm(String(nodes.get(a.src).props.value ?? nodes.get(a.src).props.name ?? "").replace(/<[^>]+>/g, ""));
        const shown = norm(a.text);
        if (a.kind === "text" && !held) { a.class = "noProvenance"; a.withheld = true; a.reason = "withheld slot (by design): the graph holds '' until Bobby signs the words, so the rendered text is not in the graph"; continue; }
        if (a.kind === "text" && held !== shown && !shown.includes(held) && jaccard(grams(held), grams(shown)) < 0.9) { a.class = "noProvenance"; a.reason = "value drift: rendered text differs from the node value"; a.held = held.slice(0, 120); continue; }
        a.class = "used"; continue;
      }
      a.dangling = a.src; // the build named a node the graph does not hold; try the value
    }
    const k = norm(a.text);
    const hit = byValue.get(k);
    if (a.dangling && !hit) { a.class = "noProvenance"; a.reason = "tagged id is not a node in the graph (dangling)"; continue; }
    if (hit) { a.method = a.dangling ? "emit-dangling→resolve" : "resolve"; a.candidates = hit; a.src = hit[0]; a.class = "used"; if (hit.length > 1) a.ambiguous = true; continue; }
    const cat = catalogByValue.get(k);
    a.class = "noProvenance";
    a.reason = cat ? `in repo catalog (${cat.join(", ")}) but no graph node` : "no source found";
    if (cat) a.catalog = cat;
  }

  // classes over nodes
  const placements = new Map();
  for (const a of atoms) if (a.class === "used") { const l = placements.get(a.src) || []; l.push(a); placements.set(a.src, l); }
  const used = [...placements.keys()];
  const placedAny = new Set(atoms.filter((a) => a.src && nodes.has(a.src)).map((a) => a.src)); // a slot placed with text the graph lacks is not "unused"
  const scopeNodes = graph.vertices.filter((v) => inScope(v) && pageOf(v) === pg).map((v) => v.id);
  const usedTokens = new Set(atoms.filter((a) => a.kind === "style" && a.src).map((a) => a.src));
  const unused = {
    // an empty slot is withheld text (by design: '' until Bobby signs the words), expected to be unplaced
    graph: scopeNodes.filter((id) => !placedAny.has(id)).map((id) => ({ id, value: nodes.get(id).props.value || "", kind: nodes.get(id).props.kind, ...(nodes.get(id).props.value ? {} : { expected: "withheld slot" }) })),
    tokens: declared.filter((t) => !usedTokens.has(t.id)).map((t) => t.id),
  };
  const duplicated = [];
  for (const [id, l] of placements) {
    const textual = l.filter((a) => a.kind !== "style");
    const coords = textual.filter((a) => a.box);
    if (coords.length > 1) duplicated.push({ type: "one node, several coordinates", ids: [id], count: coords.length, at: coords.map((a) => a.dom) });
  }
  for (const ids of tokenTwins) if (ids.some((id) => usedTokens.has(id))) duplicated.push({ type: "two tokens, one value", ids });
  const placedText = new Set(atoms.filter((a) => a.kind !== "style" && a.class === "used").map((a) => a.src));
  for (const e of sameMeaningEdges) if (placedText.has(e.src) && placedText.has(e.dst)) duplicated.push({ type: `two nodes, one meaning (${e.label})`, ids: [e.src, e.dst] });
  for (const a of atoms) if (a.ambiguous && !a.candidates.every((x, i) => a.candidates.slice(i + 1).every((y) => distinctSubjects(x, y)))) duplicated.push({ type: "two nodes, one meaning (same value)", ids: a.candidates, text: a.text.slice(0, 80), at: [a.dom] });
  const texts = atoms.filter((a) => a.kind === "text" && norm(a.text).length >= 24);
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
    const A = texts[i], B = texts[j];
    if (A.src && A.src === B.src) continue;
    if (A.src && B.src && distinctSubjects(A.src, B.src)) continue;
    const sim = jaccard(grams(A.text), grams(B.text));
    if (sim >= 0.85) duplicated.push({ type: `near-duplicate text (trigram ${sim.toFixed(2)})`, ids: [A.src, B.src], text: [A.text.slice(0, 80), B.text.slice(0, 80)], at: [A.dom, B.dom] });
  }
  const noProv = atoms.filter((a) => a.class === "noProvenance");
  const pageEntity = `page:${SITE}${pg}`;
  report.pages[pg] = {
    entity: pageEntity, size,
    counts: {
      atoms: atoms.length,
      used: used.length, usedNodes: used.filter((id) => !id.startsWith("token:")).length, usedTokens: usedTokens.size,
      unused: unused.graph.filter((u) => !u.expected).length, unusedWithheld: unused.graph.filter((u) => u.expected).length, unusedTokens: unused.tokens.length,
      duplicated: duplicated.length,
      noProvenance: noProv.length, withheld: noProv.filter((a) => a.withheld).length,
      noProvenanceByKind: Object.fromEntries(["text", "attr", "style"].map((k) => [k, noProv.filter((a) => a.kind === k).length])),
      noProvenanceByReason: noProv.reduce((m, a) => ((m[a.reason] = (m[a.reason] || 0) + 1), m), {}),
      byMethod: atoms.reduce((m, a) => (a.method && (m[a.method] = (m[a.method] || 0) + 1), m), {}),
    },
    did: [
      { s: pageEntity, p: "generatedBy", o: activity },
      ...[...placements.keys()].sort().map((id) => ({ s: activity, p: "used", o: id })),
    ],
    statement: `Entity ${pageEntity} was generatedBy Activity ${activity} (build of ${SITE} at ${commit.slice(0, 12)}), which used ${used.length} Entities placed on the page; ${noProv.length} visible atoms have no provenance.`,
    unused, duplicated, atoms,
  };
}
await browser.close(); server.close();

const placedAnywhere = new Set(Object.values(report.pages).flatMap((r) => r.atoms.filter((a) => a.src).map((a) => a.src)));
report.unusedAcrossPages = graph.vertices.filter((v) => inScope(v) && !placedAnywhere.has(v.id)).map((v) => ({ id: v.id, kind: v.props.kind, empty: !v.props.value }));
// annotations.jsonld: every placement and flag as a W3C Web Annotation; report.json keeps the counts
const { placementAnnotations, annotationPage, collection } = await import("./provenance-annotations.mjs");
const collId = `https://${SITE}/provenance/annotations.jsonld`;
const annoPages = pages.map((pg) => annotationPage(`${collId}#page${pg}`, placementAnnotations({ report, pg, origin: `https://${SITE}`, viewport: { width: 1280, height: 900 } })));
writeFileSync(annoPath, JSON.stringify(collection({ id: collId, label: `Placements on ${SITE} at ${commit.slice(0, 12)}`, pages: annoPages }), null, 1) + "\n");
const slim = { ...report, annotations: annoPath, pages: Object.fromEntries(Object.entries(report.pages).map(([pg, r]) => [pg, { entity: r.entity, size: r.size, counts: { ...r.counts, annotations: annoPages[pages.indexOf(pg)].items.length }, statement: r.statement, unused: r.unused, duplicated: r.duplicated.length }])) };
writeFileSync(outPath, JSON.stringify(slim, null, 1) + "\n");
let failed = false;
for (const [pg, r] of Object.entries(report.pages)) {
  const c = r.counts;
  console.log(`${pg.padEnd(8)} used ${c.used} (${c.usedNodes} nodes, ${c.usedTokens} tokens) · unused ${c.unused} (+${c.unusedWithheld} withheld slots, expected; +${c.unusedTokens} tokens) · duplicated ${c.duplicated} · no provenance ${c.noProvenance} (text ${c.noProvenanceByKind.text}, attr ${c.noProvenanceByKind.attr}, style ${c.noProvenanceByKind.style})`);
  if (c.noProvenance) failed = true;
}
console.log(`unused across ${pages.join(" ")}: ${report.unusedAcrossPages.length} of ${graph.vertices.filter(inScope).length} in-scope graph nodes (${report.unusedAcrossPages.filter((u) => u.empty).length} are empty slots)`);
console.log(`report: ${outPath}`);
if (overlayDir) {
  const { renderOverlay } = await import("./provenance-overlay.mjs");
  writeFileSync(join(overlayDir, "index.html"), renderOverlay(report));
  console.log(`overlay: ${join(overlayDir, "index.html")}`);
}
if (CHECK && failed) { console.error("✗ provenance: visible atoms without a node id (see noProvenance in the report)"); process.exit(1); }
