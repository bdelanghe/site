#!/usr/bin/env node
// Render the site from data/site.json (the contract) into dist/. Pure: no network,
// no GitHub — a deterministic function of site.json + the brand. Safe in `nix build`.
import { rm, mkdir, cp, access, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { validateSchema } from "./vendor/conformance-kit/lib/schema-validate.mjs";
import { reprDigest, securityTxt, securityTxtExpires, webManifest } from "./vendor/conformance-kit/emitters/index.mjs";
import { buildConformanceReport, renderConformanceReport } from "./vendor/conformance-kit/gates/conformance-report.mjs";
import { evaluateAiReadability } from "./vendor/conformance-kit/gates/ai-readability-gate.mjs";
import { loadPosts, isPublished, publishedCards } from "./posts.mjs";
import { checkCss } from "./scripts/check-css.mjs";
import { withheldKeys, withhold, withholdPresentation } from "./scripts/resume-withhold.mjs";
import { fmtDate, fmtRange } from "./scripts/fmt-date.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, "dist");
const exists = async (p) => { try { await access(p); return true; } catch { return false; } };
// `nix build` materializes the flake-pinned brand source directly at brand/
// (see flake.nix); everywhere else (npm run build, npm run dev, CI) it's the
// @bdelanghe/brand npm dependency. Prefer brand/ when it's actually
// populated so the same build.mjs works in both without an env-detection flag.
const brand = (await exists(join(root, "brand", "tokens", "tokens.css")))
  ? join(root, "brand")
  : join(root, "node_modules", "@bdelanghe", "brand");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// A handful of data/copy.json atoms carry inline emphasis markup or an HTML entity
// (see that file's own "_source" note) — fine for the HTML templates that emit them
// as-is, but a Markdown twin needs Markdown, not leaked "<strong>"/"&middot;" — a
// reader (human or the AI-readability llms.txt audience these twins exist for) would
// see the raw tag/entity as literal text. Converts the specific, small vocabulary
// these atoms actually use (a/strong/em + entities) to Markdown equivalents rather
// than stripping — an <a> becomes a real [text](href) link, not lost context.
const MD_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", middot: "·", rarr: "→", larr: "←", darr: "↓", uarr: "↑", eacute: "é", mdash: "—", ndash: "–" };
const mdFromHtml = (s) => String(s)
  .replace(/<a\s+href="([^"]+)"[^>]*>(.*?)<\/a>/g, "[$2]($1)")
  .replace(/<strong>(.*?)<\/strong>/g, "**$1**")
  .replace(/<em>(.*?)<\/em>/g, "_$1_")
  .replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return MD_ENTITIES[e] ?? m;
  });

// Boundary guard: a template that reads a field the data doesn't have interpolates
// the literal string "undefined" into the page (e.g. a work-shaped mapper run over an
// education record). Fail the build instead of shipping it. Matches only complete
// interpolation leaks — a value rendered as a whole text node, an attribute value, or
// after a "·" separator — so prose like "undefined behavior" never trips it.
const UNDEFINED_LEAK = /(?:>\s*undefined\s*<)|(?:="undefined")|(?:·\s*undefined\s*<)/;
const writeHtml = async (file, content) => {
  const m = content.match(UNDEFINED_LEAK);
  if (m) {
    console.error(`✗ ${file}: a missing field rendered as "undefined" (${JSON.stringify(m[0])}). A template read a field name the data doesn't have.`);
    process.exit(1);
  }
  await writeFile(join(dist, file), content);
};

if (!(await exists(join(brand, "tokens", "tokens.css")))) {
  console.error("✗ brand/ and node_modules/@bdelanghe/brand are both missing. Run: npm install (or nix build, which materializes brand/ itself).");
  process.exit(1);
}
// css-token-purity gate: styles.css must speak only in brand tokens (no literal
// color, every var(--bs-*) real). The visual counterpart to the copy gate — a raw
// color can't ship, the way an untokenized string can't. See docs/css-token-purity.md.
{
  const { ok, violations, vocabSize } = await checkCss({ root, brand });
  if (!ok) {
    console.error(`✗ css-token-purity: ${violations.length} violation(s) in styles.css — every color must be a brand token (docs/css-token-purity.md):`);
    for (const v of violations) console.error(`    styles.css:${v.line}  ${v.kind}: ${v.detail}`);
    process.exit(1);
  }
  console.log(`✓ css-token-purity: 0 raw colors, all var(--bs-*) ∈ vocabulary (${vocabSize} tokens)`);
}
// Static analysis: validate both contracts against their JSON Schemas (not just
// key-presence). Invalid content can't produce a build — invalid states made
// unrepresentable at the boundary.
const loadJson = async (p) => JSON.parse(await readFile(p, "utf8"));
const validateContract = async (name, schemaName = name) => {
  const data = await loadJson(join(root, "data", `${name}.json`));
  const schema = await loadJson(join(root, "contract", `${schemaName}.schema.json`));
  const errors = validateSchema(schema, data);
  if (errors.length) {
    console.error(`✗ ${name}.json violates contract/${schemaName}.schema.json:`);
    for (const e of errors) console.error(`    ${e}`);
    process.exit(1);
  }
  return data;
};
const site = await validateContract("site");
// The canonical résumé doc (profile) is a JSON Resume document; the homepage
// render-context doc (presentation) decorates it with hero-only fields (banner,
// intro, seeking, nav links, the decorative place line) and never redefines a
// canonical field. profile is validated against the JSON Resume schema. Shallow-merge
// (presentation last — it decorates) so the homepage templates read one `profile`
// object (merged below from the withheld aliases); /resume + /resume.json read
// canonical (JSON Resume) fields only.
const canonical = await validateContract("profile", "jsonresume");
// Validated as authored, then withheld: the deck and case-study prose stay in the file
// and out of every render (scripts/resume-withhold.mjs).
const presentation = withholdPresentation(await validateContract("presentation"));

// atomic-copy — the verbal token layer (counterpart to the brand design tokens; see
// docs/atomic-copy.md). data/copy.json holds the site's static UI chrome (eyebrows,
// section headings, figure labels, fixed prose connectors, button labels) as addressable
// copy atoms keyed by a stable dotted id. copy(id) resolves an atom and THROWS on an
// unknown id — exactly like posts.mjs interpolate({{token}}) — so a template can't
// reference copy that isn't sourced, the verbal analogue of an undefined CSS variable.
// Content that derives from the contracts (profile/presentation/site) is NOT duplicated
// here; scripts/copy-gate.mjs proves every visible word on the homepage + résumé traces
// to an atom.
const copyAtoms = await validateContract("copy");
const copy = (id) => {
  if (!Object.prototype.hasOwnProperty.call(copyAtoms, id) || id === "_source") {
    throw new Error(`copy: unknown atom id "${id}" — every user-facing string must be a copy atom in data/copy.json`);
  }
  return copyAtoms[id];
};

// Résumé prose is withheld until Bobby's own words exist, on every surface: /, /index.md,
// /llms.txt, /api/v1/profile.json, /resume, /resume.md, /resume.json and /resume.pdf
// (printed from /resume) render facts only. Names, orgs, positions, dates, places, links,
// education and keyword lists stay. The withhold is applied here, where the aliases are
// made, so no renderer below can reach a withheld field (scripts/resume-withhold.mjs).
const RESUME_PROSE = withheldKeys(canonical);

// JSON Resume field aliases — keep the templates readable (basics.* / work / etc.).
const basics = withhold(canonical.basics ?? {}, RESUME_PROSE.basics);
const name = basics.name, role = basics.label, headline = basics.headline, summary = basics.summary, email = basics.email;
const work = (canonical.work ?? []).map((w) => withhold(w, RESUME_PROSE.work));

// Contact: a plain mailto link, rendered server-side (site#289). The address used to
// ship obfuscated as `cv [at] robertdelanghe [dot] dev` and was re-formed into a link
// by an inline script, while the JSON-LD on the same pages carried
// "mailto:cv@robertdelanghe.dev" in plaintext. So a harvester parsing the record got
// the address, and the readers this site is built for got the obfuscated string: a
// visitor with JS off had text to retype, and an agent reading the Markdown twin got
// "[at]". It is a role address published on a résumé, so every surface that shows it
// now shows the same real address, and the page, its twin and its record agree.
const mailLink = ({ cls = "" } = {}) =>
  email ? `<a${cls ? ` class="${cls}"` : ""} href="mailto:${esc(email)}">${esc(email)}</a>` : "";
// On-load freshness probe for the /provenance seal: "are we the latest build?" in
// two honest senses — your view vs the live deploy (signed baked-in commit vs a
// fresh /provenance.json; same origin, a cache-freshness check not trust), and the
// deploy vs source (vs the live tip of main via the GitHub API, an authority the
// page doesn't run). JS-only; the signed stamp is the no-JS truth; silent on error.
// Written with string concatenation (no backticks / ${}) so this template literal
// doesn't interpolate it.
const FRESHNESS_SCRIPT = `<script>(async()=>{
  var card=document.querySelector(".prov-seal__card"); if(!card) return;
  var el=document.createElement("p");
  el.id="build-freshness"; el.className="prov-seal__note";
  var short=function(s){return String(s||"").slice(0,7);};
  var ago=function(iso){var ms=Date.now()-Date.parse(iso); if(!isFinite(ms))return ""; return ms<36e5?Math.round(ms/6e4)+"m":ms<864e5?Math.round(ms/36e5)+"h":Math.round(ms/864e5)+"d";};
  var show=function(t){el.textContent=t; card.appendChild(el);};
  try{
    var prov=await (await fetch("/provenance.json",{cache:"no-store"})).json();
    var deploy=(prov&&prov.builder&&prov.builder.commit)||"";
    var repo=(prov&&prov.builder&&prov.builder.repository)||"bdelanghe/site";
    var b=document.querySelector("[data-build-commit]");
    var baked=b?b.getAttribute("data-build-commit"):"";
    if(baked&&deploy&&baked!==deploy){show("↻ a newer build is live ("+short(deploy)+") — reload to update your view"); return;}
    var bits=["commit "+short(deploy)];
    if(prov&&prov.builtAt){var a=ago(prov.builtAt); if(a)bits.push("built "+a+" ago");}
    try{
      var res=await fetch("https://api.github.com/repos/"+repo+"/commits/main",{headers:{Accept:"application/vnd.github.sha"}});
      if(res.ok){var head=(await res.text()).trim(); if(/^[0-9a-f]{40}$/.test(head))bits.push(head===deploy?"matches main":"main is at "+short(head));}
    }catch(e){}
    show("✓ this build · "+bits.join(" · "));
  }catch(e){}
})();</script>`;
const education = canonical.education ?? [];
const skills = canonical.skills ?? [];          // grouped: [{ name, keywords }]
const projects = (canonical.projects ?? []).map((p) => withhold(p, RESUME_PROSE.projects));

// The homepage templates' one `profile` object, merged from the withheld résumé view, so
// a template that reads profile.basics/work/projects can't reach withheld prose.
const profile = { ...canonical, basics, work, projects, ...presentation };
const googleDocsUrl = canonical.meta?.googleDocs?.publishedUrl ?? null;
// knowsAbout has no dedicated skills list to draw from — it's the same claim → evidence
// rule as `proof` above: pull terms from the work/project entries that actually earned them.
const knowsAbout = [...new Set([
  ...work.flatMap((w) => w.keywords ?? []),
  ...projects.flatMap((p) => p.keywords ?? []),
])];
const social = basics.profiles ?? [];           // [{ network, username, url }]
// What a visitor can click: a profile marked `"listed": false` still backs the
// proofs (rel=me, sameAs, /.well-known/ojigi) but is not shown as a link, for an
// address that does not serve a page yet (the ipso card at ego.ipso.is/<id>).
const listed = social.filter((s) => s.listed !== false);
// The homepage opens with ONE positioning statement: the headline is the statement,
// `deck` is its single supporting line. basics.summary stays canonical résumé copy and
// is deliberately NOT repeated here — four restatements of the same thesis in the first
// screen read as generated, however reasonable each one is on its own.
const deck = presentation.deck ?? "";
// The dossier: authored case studies, the unit of professional value on this page. A
// repository is evidence INSIDE an entry, never an entry — the full repository index
// is /archive.
const caseStudies = presentation.caseStudies ?? [];
// City line for the masthead's right column, from the canonical location (not a slug).
const cityLine = [basics.location?.city, basics.location?.region].filter(Boolean).join(", ");
// Claim → evidence: the homepage proof line, token bag, and JSON-LD all derive from
// the canonical projects[] — one source for prx/guest-room/… instead of a duplicate list.
const proof = projects.map((p) => ({ label: p.name, href: p.url }));

// fmtDate / fmtRange (scripts/fmt-date.mjs) render JSON Resume's ISO dates as the page reads.

// Canonical token bag: brand content strings + profile slugs. Posts transclude
// facts from this ({{thesis}}, {{proof.prx}}, {{email}}) instead of re-typing them;
// an unknown token fails the build, so a claim can't cite a fact that isn't here.
const sval = (x) => (x && typeof x === "object" && "$value" in x ? x.$value : x);
const strings = (await exists(join(brand, "content", "strings.json"))) ? await loadJson(join(brand, "content", "strings.json")) : {};
const tokens = {
  org: sval(strings.name), tagline: sval(strings.tagline), thesis: sval(strings.thesis), brandDesc: sval(strings.description),
  name, role, headline,
  email, // posts transclude {{email}} into prose: the same address the pages show

  proof: Object.fromEntries(proof.map((p) => [p.label, p.href])),
  repo: Object.fromEntries((site.highlights || []).map((h) => [h.name, h.url])),
};
const postSchema = await loadJson(join(root, "contract", "posts.schema.json"));
const allPosts = await loadPosts(join(root, "posts"), tokens);
for (const p of allPosts) {
  const errs = validateSchema(postSchema, p.meta);
  if (errs.length) {
    console.error(`✗ posts/${p.slug}.md frontmatter violates contract/posts.schema.json:`);
    for (const e of errs) console.error(`    ${e}`);
    process.exit(1);
  }
}
// Route by target: this site is robertdelanghe.dev — render only 'dev' posts (or
// untargeted). A 'bounded-tools' draft that lands here is validated but not published.
const posts = allPosts.filter(isPublished);
for (const p of allPosts) if (!isPublished(p)) console.log(`· skipping ${p.slug} (target=${p.meta.target})`);

// Standalone pages from pages/*.md: same markdown subset and token bag as posts, but each
// at its own fixed path (contract/pages.schema.json), outside /blog and the feeds. For
// pages another service links to by URL, e.g. an app's about page and privacy policy.
const pageSchema = await loadJson(join(root, "contract", "pages.schema.json"));
const pages = (await loadPosts(join(root, "pages"), tokens)).sort((a, b) => (a.meta.path < b.meta.path ? -1 : 1));
for (const p of pages) {
  const errs = validateSchema(pageSchema, p.meta);
  if (errs.length) {
    console.error(`✗ pages/${p.slug}.md frontmatter violates contract/pages.schema.json:`);
    for (const e of errs) console.error(`    ${e}`);
    process.exit(1);
  }
}
const pagePaths = new Set(pages.map((p) => p.meta.path));
for (const p of pages) {
  if (p.meta.parent && !pagePaths.has(p.meta.parent)) {
    console.error(`✗ pages/${p.slug}.md: parent ${p.meta.parent} is not a page`);
    process.exit(1);
  }
}
if (pagePaths.size !== pages.length) { console.error("✗ pages/: two pages share a path"); process.exit(1); }
const pageByPath = Object.fromEntries(pages.map((p) => [p.meta.path, p]));

const linksHtml = profile.links
  .map((l) => l.href.startsWith("mailto:")
    ? mailLink({})
    : `<a href="${esc(l.href)}">${esc(l.label)}</a>`)
  .join("\n        ");


// Colophon — "built with": the upstream tools that produce + validate this site,
// each a real build input or gate (see /provenance for the full signed chain), linked
// upstream. Its own page now (/toolchain) rather than a homepage section, linked from
// /provenance and listed in llms.txt and the sitemap.
const colophonListHtml = profile.colophon?.length
  ? `<ul class="colophon__list">
        ${profile.colophon.map((c) => `<li><a href="${esc(c.href)}"><span class="colophon__name">${esc(c.name)}</span>${c.role ? `<span class="colophon__role">${esc(c.role)}</span>` : ""}</a></li>`).join("\n        ")}
      </ul>`
  : "";

// What this site OFFERS a machine, as opposed to what BUILT it — the colophon list
// above is the latter, so these are a separate section rather than more entries in
// it. llms.txt names the same three from the same atoms (one definition, two
// surfaces); this puts them in the HTML link graph too, which is where the
// reachability gate and any crawler that does not read llms.txt will find them.
const MACHINE_SURFACES = [
  ["llms.machine.api.label", "/api/v1/openapi.json", "llms.machine.api"],
  ["llms.machine.mcp.label", "/mcp", "llms.machine.mcp"],
  ["llms.machine.verified.label", "https://www.npmjs.com/package/@bounded-systems/site-mcp", "llms.machine.verified"],
];
const machineListHtml = `<ul class="colophon__list">
        ${
  MACHINE_SURFACES.map(([label, href, atom]) =>
    `<li><a href="${esc(href)}"><span class="colophon__name">${esc(copy(label))}</span><span class="colophon__role">${esc(copy(atom))}</span></a></li>`
  ).join("\n        ")
}
      </ul>`;

// ---- complete <head> meta (SEO + social + agent), one source -------------------
const SITE = basics.url || "https://robertdelanghe.dev";
const OG_IMAGE = `${SITE}/brand/lockup/lockup-accent-1200.png`;
// One source for the install/chrome colors: the <head> theme-color and the web app
// manifest read the same literals (accent fill + paper surface — the brand tokens the
// page already paints with: --bs-color-accent / --bs-color-paper) so they can't drift.
const THEME_COLOR = "#943D2A";   // --bs-color-accent
const BG_COLOR = "#FFFFFF";      // --bs-color-card (styles.css paints the body white)
// RFC 9530 representation digest (`sha-256=:<base64>:`), per canonical doc, over the
// bytes build.mjs itself writes (self-contained; not the later site.sha256) —
// reprDigest is imported from the conformance kit's emitters.
// Build provenance: the commit this artifact was built from (Cloudflare/GitHub CI env).
// The footer SHA links to /provenance — the report of what produced + validated this build.
const COMMIT = process.env.CF_PAGES_COMMIT_SHA || process.env.WORKERS_CI_COMMIT_SHA || process.env.GITHUB_SHA || "";
// Fingerprint CSS so it can be cached immutably: the URL changes when the content
// changes, so there's nothing stale to serve. Covers the site's own stylesheet and
// the always-loaded brand CSS (the render-blocking weight); brand is pinned via
// flake.lock, so a bump changes content → new hash → new URL. The fonts that CSS
// loads are fingerprinted the same way (site#287); see bFontFiles below.
// styles.css is heavily commented — the comments explain WHY a rule exists (which
// reader modes cull, which token collision produced a bug), and they belong in the
// source. They do not belong in the bytes a phone downloads on a slow connection: they
// were 30% of the stylesheet (10,874 of 36,004 bytes). Stripped on the way out, so the
// source stays documented and the artifact stays small.
//
// String-aware rather than a bare /\*...\*/ regex: a `content:` value may legitimately
// contain the comment-open sequence, and eating from there to the next close would
// silently delete rules. Same reasoning as scripts/check-css.mjs's scanner, which reads
// the SOURCE — so token purity is still checked against every comment written here.
const stripCssComments = (css) => {
  let out = "", i = 0;
  while (i < css.length) {
    const c = css[i];
    if (c === '"' || c === "'") {            // copy string literals verbatim
      const q = c; out += c; i++;
      while (i < css.length && css[i] !== q) { if (css[i] === "\\") { out += css[i++]; } out += css[i++]; }
      out += css[i++]; continue;
    }
    if (c === "/" && css[i + 1] === "*") {   // drop the comment, keep a separator
      i += 2;
      while (i < css.length && !(css[i] === "*" && css[i + 1] === "/")) i++;
      i += 2; continue;
    }
    out += c; i++;
  }
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{2,}/g, "\n").trim() + "\n";
};
// CSP: a style ATTRIBUTE cannot be hashed — covering one needs 'unsafe-hashes', which
// re-opens the hole the policy exists to close. So every data-driven width in the build is
// a CLASS, and the classes are these: a static 0-100 set, appended to the fingerprinted
// stylesheet. Static because the set cannot depend on the data (the stylesheet is
// fingerprinted before the pages that pick a width are rendered). ~2.5KB raw, and it
// gzips to almost nothing — it is 101 near-identical rules. See docs/csp.md.
const widthUtilities = Array.from({ length: 101 }, (_, i) => `.w-${i}{width:${i}%}`).join("");
const stylesCss = stripCssComments(await readFile(join(root, "styles.css"), "utf8")) + widthUtilities;
const stylesHref = `/styles.${createHash("sha256").update(stylesCss).digest("hex").slice(0, 12)}.css`;

// rewrite: optional (text) => text applied before hashing, so the hash covers the
// bytes actually served.
const fpBrand = async (rel, rewrite) => { // rel under brand/, e.g. "css/fonts.css"
  const raw = await readFile(join(brand, rel));
  const buf = rewrite ? Buffer.from(rewrite(raw.toString("utf8"))) : raw;
  const hash = createHash("sha256").update(buf).digest("hex").slice(0, 12);
  const i = rel.lastIndexOf(".");
  const fpRel = `${rel.slice(0, i)}.${hash}${rel.slice(i)}`;
  return { rel, fpRel, href: `/brand/${fpRel}`, buf };
};
// Fonts (site#287): they were the one asset class with no cache policy, because their
// names were stable, and `immutable` on a stable name would keep a brand font revision
// from reaching a warm client for a year. So each woff2 is fingerprinted like the CSS,
// and fonts.css's ./fonts/ url()s are rewritten to those names BEFORE fonts.css is
// hashed. A font revision then changes the font's URL and the stylesheet's URL
// together, which is what makes both safe to cache immutably.
const bFontFiles = new Map(await Promise.all(
  (await readdir(join(brand, "css", "fonts"))).filter((n) => n.endsWith(".woff2")).sort()
    .map(async (n) => [n, await fpBrand(`css/fonts/${n}`)])));
const fontFile = (n) => {
  if (!bFontFiles.has(n)) throw new Error(`build: brand css/fonts/ has no ${n}`);
  return bFontFiles.get(n);
};
const bFonts = await fpBrand("css/fonts.css", (css) =>
  css.replace(/\.\/fonts\/([^'")\s]+\.woff2)/g, (_, n) => `./fonts/${basename(fontFile(n).fpRel)}`));
const bTokens = await fpBrand("tokens/tokens.css");
const bBase = await fpBrand("css/base.css");

const head = ({ title, description, path = "/", appCss = true, ogTitle, ogType = "website", ogImage = OG_IMAGE, mdAlt }) => {
  const url = SITE + path, t = esc(title), d = esc(description), ot = esc(ogTitle ?? title), img = ogImage.startsWith("http") ? ogImage : SITE + ogImage;
  return `<meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${t}</title>
  <meta name="description" content="${d}">
  <link rel="canonical" href="${url}">
  <meta name="theme-color" content="${THEME_COLOR}">
  <link rel="icon" type="image/png" href="/brand/favicon-32.png">
  <link rel="icon" type="image/svg+xml" href="/brand/mark/mark-accent.svg">
  <link rel="manifest" href="/site.webmanifest">
  <meta property="og:type" content="${ogType}">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${ot}">
  <meta property="og:description" content="${d}">
  <meta property="og:image" content="${img}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:type" content="image/png">
  <meta property="og:image:alt" content="${ot}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${ot}">
  <meta name="twitter:description" content="${d}">
  <meta name="twitter:image" content="${img}">
  <meta name="twitter:image:alt" content="${ot}">
  <link rel="alternate" type="application/atom+xml" title="Robert DeLanghe — Writing" href="/feed.xml">
  <link rel="alternate" type="application/feed+json" title="Robert DeLanghe — Writing" href="/feed.json">${mdAlt ? `
  <link rel="alternate" type="text/markdown" href="${mdAlt}">` : ""}${social.map((s) => `
  <link rel="me" href="${esc(s.url)}">`).join("")}
  <link rel="preload" as="font" type="font/woff2" href="${fontFile("ibm-plex-sans-600.woff2").href}" crossorigin>
  <link rel="stylesheet" href="${bFonts.href}">
  <link rel="stylesheet" href="${bTokens.href}">${appCss ? `
  <link rel="stylesheet" href="${bBase.href}">
  <link rel="stylesheet" href="${stylesHref}">` : ""}`;
};
// One source for identity: basics.profiles → sameAs (JSON-LD), rel=me (head), footer (listed only).
const socialHtml = listed.map((s) => `<a rel="me" href="${esc(s.url)}">${esc(s.network)}</a>`).join(" &middot; ");
// The record has to be a LOSSLESS FOLD of what the page shows. It used to be a
// stub: seven employers, every date, and the degree itself all rendered on
// /resume and appeared nowhere in the record, so `alumniOf: [{name}]` was a
// name and nothing else — the reason /resume read as a first-class object and
// behaved like a placeholder. scripts/fold-load.mjs measures exactly this, by
// checking each rendered fact is recoverable from the record.
//
// Dates and role names attach through the schema.org ROLE pattern: a Role node
// carries the dates and repeats the property that points at the real value, so
// `worksFor` still resolves to an Organization for a consumer that ignores Role.
const personLd = (description) => `<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org", "@type": "Person",
  name, url: SITE, jobTitle: role, description,
  email: email ? `mailto:${email}` : undefined,
  address: basics.location
    ? {
      "@type": "PostalAddress",
      addressLocality: basics.location.city,
      addressRegion: basics.location.region,
      addressCountry: basics.location.countryCode,
    }
    : undefined,
  knowsAbout: knowsAbout.length ? knowsAbout : undefined,
  worksFor: work.map((w) => ({
    "@type": "OrganizationRole",
    worksFor: { "@type": "Organization", name: w.name, url: w.url },
    roleName: w.position,
    startDate: w.startDate,
    endDate: w.endDate,
    // The résumé line reads "New York · Hybrid" — one string covering place and
    // arrangement, which is what the page shows and so what the record carries.
    location: w.location,
  })),
  alumniOf: education.map((e) => ({
    "@type": "OrganizationRole",
    alumniOf: { "@type": "CollegeOrUniversity", name: e.institution, url: e.url },
    startDate: e.startDate,
    endDate: e.endDate,
  })),
  hasCredential: education.map((e) => ({
    "@type": "EducationalOccupationalCredential",
    name: [e.studyType, e.area].filter(Boolean).join(", "),
    credentialCategory: e.studyType,
    about: e.area,
    recognizedBy: { "@type": "CollegeOrUniversity", name: e.institution, url: e.url },
  })),
  // claim → evidence: each hero claim points at the project repo that backs it.
  subjectOf: projects.map((p) => ({
    "@type": "CreativeWork",
    name: p.name,
    url: p.url,
    dateCreated: p.startDate,
    keywords: p.keywords?.length ? p.keywords.join(", ") : undefined,
    sourceOrganization: p.entity ? { "@type": "Organization", name: p.entity } : undefined,
    creator: p.roles?.length
      ? {
        "@type": "Role",
        creator: { "@type": "Person", name, url: SITE },
        roleName: p.roles.join(", "),
      }
      : undefined,
  })),
  sameAs: social.map((s) => s.url),
}).replace(/</g, "\\u003c")}</script>`;
const jsonLd = personLd(headline ?? role);

// generic: link a name to its url if present (work orgs, education institutions, projects)
const linkName = (nm, url) => (url ? `<a href="${esc(url)}">${esc(nm)}</a>` : esc(nm));
// The homepage record is a TRAJECTORY, not the résumé. Only the two most recent roles
// carry their summary prose; older entries are org · role · dates. Seven full summaries
// was ~280 words — the densest block on the page — restating in the reader's third
// scroll what /resume, /resume.md and /resume.json already hold in full. Nothing is
// lost: the nav links the résumé, and every word still ships there and in the JSON.
const SUMMARIES_SHOWN = 2;
// BLOCK elements, not spans. Reader renders the DOM with the CLASSES STRIPPED and its
// own stylesheet applied, so every line break this layout got from CSS is gone there —
// `.entry` being a grid, and `.entry__what { display: block }`, buy nothing once the
// class is removed. Only an element's DEFAULT display survives, so an entry built from
// adjacent spans collapsed into one run-on line:
//   "Aug 2026 – presentEmpathic · Founding EngineerInfrastructure for operating…"
// <p> and <div> render as separate lines in Reader with no CSS at all, and the grid
// treats them exactly as it treated the spans. entry__role stays inline because it
// genuinely belongs on the org's line, after the "·".
const entry = (w, i) =>
  `<li class="entry"><p class="entry__when">${esc(fmtRange(w.startDate, w.endDate))}</p><div class="entry__body">` +
  `<p class="entry__org">${linkName(w.name, w.url)}${w.position ? ` · <span class="entry__role">${esc(w.position)}</span>` : ""}</p>` +
  `${w.summary && i < SUMMARIES_SHOWN ? `<p class="entry__what">${esc(w.summary)}</p>` : ""}</div></li>`;
// Education uses JSON Resume field names (institution / studyType / area) and has no
// summary — it can't share the work-shaped entry() mapper above (name/position/summary),
// or those fields render as "undefined". Mirrors /resume's rEdu: institution · degree.
const eduEntry = (e) => { // (index unused: education never carries summary prose)
  const degree = [e.studyType, e.area].filter(Boolean).join(", ");
  return `<li class="entry"><p class="entry__when">${esc(fmtRange(e.startDate, e.endDate))}</p><div class="entry__body">` +
    `<p class="entry__org">${linkName(e.institution, e.url)}${degree ? ` · <span class="entry__role">${esc(degree)}</span>` : ""}</p>` +
    `</div></li>`;
};
const exp = work;
const edu = education;
const backgroundHtml =
  exp.length || edu.length
    ? `<section class="bg">
      <h2 class="bs-text-label eyebrow">${copy("background.eyebrow")}</h2>
      ${exp.length ? `<ul class="entries">\n        ${exp.map(entry).join("\n        ")}\n      </ul>` : ""}
      ${edu.length ? `<h3 class="bg__sub bs-text-label">${copy("background.education")}</h3>\n      <ul class="entries">\n        ${edu.map(eduEntry).join("\n        ")}\n      </ul>` : ""}
    </section>`
    : "";

// Currently — two ruled rows and one note. This block used to be the "open to roles"
// callout: first a terracotta panel with a promotional paragraph and a CTA, then four
// ruled availability rows. Both were advertising a search that has ended, and a dead
// call to action in the best position on the page is worse than no call to action.
//
// What survives is only what nothing else on the page says. The masthead carries the
// title, the record carries dates and history, the deck carries the fields — so this is
// employer + place, the address, and one live pointer. Four rows became two because
// cognitive load is the constraint here, not completeness.
const s = profile.now;
const nowRow = (label, value) =>
  `<div class="rows__row"><dt class="bs-text-label rows__k">${label}</dt><dd class="rows__v">${value}</dd></div>`;
const nowHtml = s
  ? `<section class="avail">
      <h2 class="bs-text-label eyebrow">${copy("now.eyebrow")}</h2>
      <dl class="rows">
        ${[
          s.role ? nowRow(copy("now.at"), s.roleHref ? `<a href="${esc(s.roleHref)}">${esc(s.role)}</a>` : esc(s.role)) : "",
          email ? nowRow(copy("now.contact"), mailLink({ cls: "rows__mail no-link-icon" })) : "",
        ].filter(Boolean).join("\n        ")}
      </dl>
      ${s.note ? `<p class="now__note">${s.noteHref ? `<a href="${esc(s.noteHref)}">${esc(s.note)}</a>` : esc(s.note)}</p>` : ""}
    </section>`
  : "";

// The dossier. Each entry is numbered in the margin and answers the same four
// questions, so the set reads as one instrument rather than three write-ups. The
// number is decorative (aria-hidden) — the ordered list already carries the sequence
// to assistive technology, and reading "zero one" before every heading is noise.
// The links belong to EVIDENCE, and now say so structurally. They used to hang off the
// end of the case as a bare <p> of anchors joined by a space — outside the <dl>, so the
// one part of a case study with no stated relationship to it, and read aloud as a single
// run-on phrase ("prx ocap-provenance") rather than two things. They are the citation
// for the evidence claim: the prose names prx and ocap-provenance and says both are
// public, so the reference belongs against the sentence it supports. Nesting them there
// also keeps the four questions four — the symmetry that makes the set read as one
// instrument — instead of adding a fifth row to the one case that happens to have links.
// A <ul>, because two links are a list of two things; role="list" because Safari drops
// list semantics from a list-style:none <ul>.
const caseLinks = (c) => (c.links || []).length
  ? `<ul role="list" class="case__links">${
    c.links.map((l) => `<li><a href="${esc(l.href)}">${esc(l.label)}</a></li>`).join("")
  }</ul>`
  : "";
const caseRow = (label, value, extra = "") => value || extra
  ? `<div class="case__row"><dt class="bs-text-label case__k">${label}</dt><dd class="case__v">${value ? esc(value) : ""}${extra}</dd></div>`
  : "";
const caseEntry = (c) => `<li class="case">
          <div class="case__body">
            <h3 class="case__name">${esc(c.name)}</h3>
            ${c.kicker ? `<p class="case__kicker">${esc(c.kicker)}</p>` : ""}
            <dl class="case__rows">
              ${caseRow(copy("case.problem"), c.problem)}
              ${caseRow(copy("case.intervention"), c.intervention)}
              ${caseRow(copy("case.evidence"), c.evidence, caseLinks(c))}
              ${caseRow(copy("case.role"), c.role)}
            </dl>
          </div>
        </li>`;
const casesHtml = caseStudies.length
  ? `<section class="cases">
      <h2 class="bs-text-label eyebrow">${copy("work.eyebrow")}</h2>
      <ol class="cases__list">
        ${caseStudies.map(caseEntry).join("\n        ")}
      </ol>
    </section>`
  : "";

const { stats, highlights } = site;
// Editorial copy layer: the site controls its own Selected Work descriptions,
// overriding the upstream GitHub repo description by repo name. Keeps the copy
// in this repo (the contract) instead of scattered across the source repos —
// so a description fix here, not a round-trip to another repo.
const highlightCopy = (await exists(join(root, "data", "highlight-copy.json"))) ? await loadJson(join(root, "data", "highlight-copy.json")) : {};
for (const h of highlights) {
  if (highlightCopy[h.name]) h.description = highlightCopy[h.name];
}
const date = new Date(site.generatedAt).toISOString().slice(0, 10);
// Build-status line: a compact, honest receipt for the exact bytes you're viewing.
// The commit is provable (CI env) and links to /provenance; the date is the build
// date. Deliberately no relative "N min ago" (a static string freezes → becomes a
// lie) and no live "matches main" (unverifiable without a runtime check).
// One honest line: the build (✓ + commit → the exact GitHub commit) and its two
// receipts. Everything else — Nix, in-toto/SLSA, Sigstore/Rekor/GHCR — lives on
// /provenance, so it isn't duplicated here.
const provLinks = `<a href="/provenance">${copy("colophon.provenance")}</a> &middot; <a href="/conformance">${copy("colophon.conformance")}</a>`;
const buildLine = COMMIT
  ? `<span class="foot__ok">&#10003;</span> ${copy("footer.thisbuild")} &middot; <a href="https://github.com/bdelanghe/site/commit/${COMMIT}">${copy("footer.commit")} ${COMMIT.slice(0, 7)}</a> &middot; ${provLinks}`
  : provLinks;

// Every page places this AFTER </main>, as a sibling inside div.wrap: a <footer> nested
// in <main> is not a contentinfo landmark, so screen readers could not jump to it.
// Sitewide footer — was hand-duplicated per page (four slightly different copies,
// and missing entirely from blog.html). One function now; /resume deliberately has no
// site footer (print: the PDF carries no site chrome, see resumeHtml); `extra` is the
// one real per-page variance (blog posts add RSS/all-writing links before the meta).
// The compact "Hermetic Nix build · keyless-signed…" pointer used to live ONLY in the
// homepage's inline colophon section — now every page carries it, plus a link to the
// tools list's own page (moved off the homepage to /toolchain).
const siteFooter = ({ extra = "" } = {}) => `<footer class="foot">
      <div class="foot__id">
        <span class="foot__name">${esc(name)} &middot; ${esc(copy("footer.org"))}</span>
        ${socialHtml ? `<span class="foot__social">${socialHtml}</span>` : ""}
      </div>
      <div class="foot__prov">
        <span class="foot__meta">${extra}${buildLine}</span>
      </div>
    </footer>`;

// in-toto materials: the build inputs, content-addressed where computable
// (pure — file hashes + the brand version, no git/network).
const sha256File = async (p) => "sha256:" + createHash("sha256").update(await readFile(p)).digest("hex");
const brandPkg = (await exists(join(brand, "package.json"))) ? await loadJson(join(brand, "package.json")) : {};
// flake.lock locks the brand as an npm registry tarball, which has no commit, so
// locked.rev is absent and the material falls back to the package version. If the
// input is ever a git or github input again, its rev is used. flake.lock is a build input,
// so this stays hermetic.
const flakeLock = (await exists(join(root, "flake.lock"))) ? await loadJson(join(root, "flake.lock")) : {};
const brandRev = flakeLock?.nodes?.brand?.locked?.rev || "";
const materials = [
  // The source commit isn't known in the hermetic build; gen-attestation.mjs
  // stamps @@COMMIT_SHORT@@ at deploy time (when GITHUB_SHA is set).
  { name: "git+github.com/bdelanghe/site", id: "@@COMMIT_SHORT@@" },
  { name: "@bdelanghe/brand", id: brandRev ? brandRev.slice(0, 9) : (brandPkg.version ? `v${brandPkg.version}` : "(unpinned)") },
  { name: "data/profile.json", id: (await sha256File(join(root, "data", "profile.json"))).slice(0, 18) + "…" },
  { name: "data/presentation.json", id: (await sha256File(join(root, "data", "presentation.json"))).slice(0, 18) + "…" },
  { name: "data/site.json", id: (await sha256File(join(root, "data", "site.json"))).slice(0, 18) + "…" },
];

// short digests for the chain copy — each process step names what it ran, by sha
const dg = async (p) => (await exists(join(root, p))) ? (await sha256File(join(root, p))).slice(0, 18) + "…" : "(absent)";
const dgProfile = await dg("data/profile.json");
const dgProfileSchema = await dg("contract/jsonresume.schema.json");
const dgPresentation = await dg("data/presentation.json");
const dgPresentationSchema = await dg("contract/presentation.schema.json");
const dgPostsSchema = await dg("contract/posts.schema.json");
const dgCopyReview = await dg("copy-review.mjs");
const dgLinkedin = await dg("linkedin-check.mjs");
const dgBuild = await dg("build.mjs");
// the design system — content-addressed, not just a version string. The tokens
// (visual) + content strings (verbal) are real build inputs; attest them by digest.
for (const f of ["tokens/tokens.json", "tokens/tokens.css", "content/strings.json", "css/base.css", "css/fonts.css"]) {
  if (await exists(join(brand, f))) materials.push({ name: `brand/${f}`, id: (await sha256File(join(brand, f))).slice(0, 18) + "…" });
}

// Bars scale to the leading language (relative, not share-of-total) so the
// shape reads as rank — the top bar fills the track, the rest are proportional
// to it. (Share-of-total made every bar look stunted: 26/115 ≈ 22% full.)
// Every Public-record figure is a receipt: it links to the live GitHub query
// that reproduces the number — interactivity without runtime, and the same
// receipts-first bar the résumé copy is held to. Scope mirrors fetch.mjs's
// OWNER + ORGS. (GitHub repo search excludes forks unless fork:true, so the
// bare query IS the public-sources receipt.)
const ghQuery = (extra) => `https://github.com/search?q=${encodeURIComponent(`user:bdelanghe user:bounded-systems${extra ? ` ${extra}` : ""}`)}&type=repositories`;
// Owner-scoped receipt — the second figure counts one owner (the org), so it
// links to that owner's search, which reproduces the number a visitor sees.
const ghOwner = (owner, extra) => `https://github.com/search?q=${encodeURIComponent(`user:${owner}${extra ? ` ${extra}` : ""}`)}&type=repositories`;
const orgCount = (stats.byOwner || []).find((o) => o.name === "bounded-systems")?.count;

// Bars scale to the leading language (langMax), so the top bar fills the track
// Each row's link carries an aria-label naming the language AND its count. The row
// shows both — name, bar, number — but only the name is in the link, so the
// announcement was "Go, link" with the figure it refers to sitting outside it. lone
// 0.8 flags exactly one of these (LONE_COGA_UNCLEAR_LINK_PURPOSE on "Go", whose
// phrase list contains "go"), and that particular finding is a FALSE POSITIVE — it is
// the language, beside Rust and Python, not the imperative. The underlying point is
// real for every row though, so every row gets the label rather than Go getting a
// special case to quiet one warning.
//
// and the rest read as rank. The top 6 show at rest; the remaining languages sit
// behind a native <details> so the full spread is one click away — zero JS, no
// :target (which the topic filter owns), and it prints expanded.
const langMax = Math.max(...stats.languages.map((l) => l.count), 1);
const langBar = (l) =>
  `<div class="bar">${l.name === "other"
    ? `<span class="bar__k">${esc(l.name)}</span>`
    : `<a class="bar__k" href="${ghQuery(`language:"${l.name}"`)}" aria-label="${
      esc(`${l.name} — ${l.count} ${l.count === 1 ? "repository" : "repositories"} on GitHub`)
    }">${esc(l.name)}</a>`}` +
  `<span class="bar__track"><span class="bar__fill w-${Math.round((l.count / langMax) * 100)}"></span></span>` +
  `<span class="bar__n">${l.count}</span></div>`;
const langBars = stats.languages.slice(0, 6).map(langBar).join("\n        ");
const restLangs = stats.languages.slice(6);
const langMore = restLangs.length
  ? `<details class="langmore">
        <summary class="langmore__sum no-link-icon">${restLangs.length} ${copy("corpus.langs.more")}</summary>
        <div class="bars bars--more">
        ${restLangs.map(langBar).join("\n        ")}
        </div>
      </details>`
  : "";

// The Public-record topic chips and each project's tags are the SAME control:
// clicking one narrows Selected work to the pinned projects that carry that topic.
// The filter itself is pure CSS — a :target status line per topic (rendered once,
// just ahead of the list it filters) plus a generated `#f-slug:target ~ .projects
// .proj:not([data-tags~="slug"]) { display:none }` rule. Deep-linkable (the URL
// carries the filter), printable, and it survives with JS off. `no-link-icon`
// keeps the in-page anchors from picking up the automatic § affix.
//
// WHAT A SCREEN READER GETS. The target used to be an empty <span> ahead of the
// whole record: choosing a chip put the reading cursor on nothing, a section away
// from the list, and nothing said a filter was on. The target is now the status
// line itself — "Filtered by topic: rust. Showing 3 of 12." — sitting directly
// before the list, focusable (tabindex="-1"), so following the chip lands ON the
// result and the next thing read is the first matching card. The counts are known
// at build time, so the sentence is static HTML, not something a script computes.
// It is visually hidden (see .ftgt in styles.css), so nothing changes on screen.
// FILTER_SCRIPT below adds the one thing markup cannot: aria-current on the
// active chip.
const slug = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const CHIPS_SHOWN = 6;
const accentOn = "background:var(--bs-color-accent);color:var(--bs-color-on-accent);border-color:var(--bs-color-accent)";
// The enhancement half of the filter, shared byte-for-byte by /archive and /interests
// (one CSP hash). Everything it does is additive — with it blocked or JS off, the CSS
// filter and the status line still work:
//   - aria-current="true" on every link to the active filter (the chip in the row and
//     the same topic's tag on each card), removed from the rest. The chips are links,
//     so aria-current is the state that applies; aria-pressed is for buttons.
//   - focus on the status line when the browser's own fragment navigation did not put
//     it there (it should, for a tabindex="-1" target, but that is not uniform).
//     preventScroll because the filter applies in place. This also runs on load, on
//     purpose: a deep link to a filtered list starts reading at "Filtered by topic".
//   - going Back from a filter to the bare page leaves focus on a status line that
//     has just stopped being rendered, so focus would drop to <body> in silence. It
//     goes to the "All" chip instead: the control that names the state now in force.
const FILTER_SCRIPT = `<script>(()=>{
let was=false;
const sync=()=>{
const id=location.hash.slice(1);
const t=/^f-[a-z0-9-]+$/.test(id)?document.getElementById(id):null;
for(const a of document.querySelectorAll('a[href^="#f-"]')){
if(t&&a.getAttribute("href")==="#"+id)a.setAttribute("aria-current","true");
else a.removeAttribute("aria-current");
}
if(t&&document.activeElement!==t)t.focus({preventScroll:true});
if(!t&&was){const a=document.querySelector("a.chip--all"),e=document.activeElement;
if(a&&(!e||e===document.body||e.classList.contains("ftgt")))a.focus({preventScroll:true});}
was=!!t;
};
addEventListener("hashchange",sync);
sync();
})()</script>`;

// Build the shared topic filter for a record→list pair. `chipTopics` are the
// record's shown chips; `items` are the cards below (each with .topics). One
// :target status line per topic plus generated rules light the chips/tags and hide
// non-matching cards; a topic with no item shows the empty note. Both /archive
// (authored work) and /interests (starred) render through this, so the interaction
// is identical. `#f-*` ids are page-scoped — safe to reuse.
//
// `anchors` must be placed as a PRECEDING SIBLING of the page's <ul class="projects">
// (the hide rules are `~ .projects`), inside the same article.doc as the chips (the
// highlight rules are `.doc:has(...)`, since the chips sit in an earlier section).
const filterFor = (chipTopics, items) => {
  const topics = [...new Set([...chipTopics.map((t) => t.name), ...items.flatMap((h) => h.topics || [])])];
  const has = (t) => items.some((h) => (h.topics || []).map(slug).includes(slug(t)));
  // The filter row is a fold like any other. Sixteen ranked topics plus the All
  // reset is seventeen choices in one step, and the row is ordered BY COUNT — so
  // the seed writes itself: the head carries the topics most of the corpus is
  // actually under, and the tail is one <details> away, labelled with how much is
  // in it. Same disclosure the language bars and the project cards already use.
  //
  // CHIPS_SHOWN is set against the budget rather than by eye: at rest the row
  // holds All + CHIPS_SHOWN + the seed, so six leaves a slot of headroom under
  // scripts/fold-load.mjs's nine. It matches TAGS_SHOWN, which is the same
  // control on a card.
  const chipEl = (t) => `<a class="chip no-link-icon" href="#f-${slug(t.name)}">${esc(t.name)} <em>${t.count}</em></a>`;
  const restChips = chipTopics.slice(CHIPS_SHOWN);
  const chips = chipTopics.length
    ? [
      `<a class="chip chip--all no-link-icon" href="#f-all">${copy("work.filter.all")}</a>`,
      ...chipTopics.slice(0, CHIPS_SHOWN).map(chipEl),
      restChips.length
        ? `<details class="chipmore"><summary class="chipmore__sum no-link-icon">${
          restChips.length} ${copy("corpus.chips.more")}</summary>${
          restChips.map(chipEl).join("\n        ")}</details>`
        : "",
    ].filter(Boolean).join("\n        ")
    : "";
  // Keyed by slug, because the CSS matches on slug: two topic names that slug the
  // same are one filter, and one id.
  const slugs = [...new Set(topics.map(slug))];
  const nameOf = (s) => topics.find((t) => slug(t) === s);
  const shown = (s) => items.filter((h) => (h.topics || []).map(slug).includes(s)).length;
  // Not `hidden`: tried, and it fails two of this repo's gates (lone's
  // LONE_SR_CONTENT_HIDDEN, and the reader-view floor on /interests, which counts the
  // hidden text as content the reader lost). The cost of leaving it off is that a
  // rendering with no stylesheet shows one status sentence per topic above the list.
  const status = (id, text) => `<p class="ftgt" id="${id}" tabindex="-1">${text}</p>`;
  const anchors = status("f-all", `${copy("filter.status.all")} ${items.length}.`) +
    slugs.map((s) => status(`f-${s}`,
      `${copy("filter.status.topic")}: ${esc(nameOf(s))}. ${copy("filter.status.showing")} ${shown(s)} ${copy("filter.status.of")} ${items.length}.`)).join("");
  const css = slugs.map((s) => {
    const active = `.doc:has(#f-${s}:target) a[href="#f-${s}"] { ${accentOn}; }`;
    const hide = `#f-${s}:target ~ .projects .proj:not([data-tags~="${s}"]) { display: none; }`;
    // Corpus-only topic → reveal its own empty note (keyed by data-empty), whose
    // link routes to that topic's live search across the record.
    const empty = shown(s) ? "" : `\n#f-${s}:target ~ .projects .proj-empty[data-empty="${s}"] { display: block; }`;
    return `${active}\n${hide}${empty}`;
  }).join("\n") + `\n.doc:has(#f-all:target) a[href="#f-all"] { ${accentOn}; }`;
  return { anchors, css, chips, emptyTopics: topics.filter((t) => !has(t)) };
};

// A card wears at most TAGS_SHOWN topics at rest; the rest sit behind a native
// <details>, the same disclosure the language bar already uses for its overflow.
// /interests had a card carrying twenty topic chips and 173 across the page — past
// the point where a chip row reads as a set of labels rather than a wall. This is a
// legibility change, not a gate one: lone's CHOICE_DENSITY counts every interactive
// descendant whether or not a <details> is closed (countOwnScope), so the warning
// stands and should — what changes is how much a reader meets at once.
const TAGS_SHOWN = 6;
const tagChip = (t) => `<a class="tag no-link-icon" href="#f-${slug(t)}">${esc(t)}</a>`;
const tagLinks = (h) => {
  const topics = h.topics || [];
  if (!topics.length) return "";
  const shown = topics.slice(0, TAGS_SHOWN).map(tagChip).join(" ");
  const rest = topics.slice(TAGS_SHOWN);
  return rest.length
    ? `${shown} <details class="tagmore"><summary class="tagmore__sum no-link-icon">${
      rest.length} ${copy("work.tags.more")}</summary>${rest.map(tagChip).join(" ")}</details>`
    : shown;
};
const dataTags = (h) => (h.topics || []).map(slug).join(" ");

const chipTopics = stats.topics.slice(0, 16);
const homeFilter = filterFor(chipTopics, highlights);
const topicChips = chipTopics.length ? homeFilter.chips
  : `<span class="chip chip--muted">topics: ${stats.tagged}/${stats.public} tagged — self-labeling in progress</span>`;
const filterAnchors = homeFilter.anchors;
const filterCss = homeFilter.css;

const card = (h) => `<li class="proj" data-tags="${dataTags(h)}">
          <section class="proj__top"><h3 class="proj__name"><a href="${esc(h.url)}">${esc(h.name)}</a></h3>${h.pinned ? ` <span class="proj__pin">${copy("work.pinned")}</span>` : ""}${h.language ? ` <span class="proj__lang">${esc(h.language)}</span>` : ""}</section>
          <p class="proj__desc">${esc(h.description)}</p>
          <section class="proj__meta"><span class="proj__full">${esc(h.fullName)}</span> ${tagLinks(h)}</section>
        </li>`;
// One empty note per corpus-only topic, its link routing to that topic's live
// search across the whole record — the pinned set stays curated, but every topic
// still surfaces its real repos on GitHub (the same receipt style as the figures).
const emptyItem = (t) => `<li class="proj-empty" data-empty="${slug(t)}">${copy("work.empty")} <a href="${ghQuery(`topic:${t}`)}">${copy("work.empty.browse")}</a></li>`;
const workList = `<ul class="projects">
        ${highlights.map(card).join("\n        ")}
        ${homeFilter.emptyTopics.map(emptyItem).join("\n        ")}
      </ul>`;

// Homepage social card (og:image): the personal home card if it's been generated
// (foregrounds the person, not the org), else the brand lockup. See .github/workflows/cards.yml.
const homeOgImage = (await exists(join(root, "assets", "cards", "home.png"))) ? "/assets/cards/home.png" : OG_IMAGE;
const html = `<!doctype html>
<html lang="en">
<head>
  ${head({ title: `${name} — ${role}`, description: headline ? `${role} — ${headline}` : role, path: "/", ogImage: homeOgImage, mdAlt: "/index.md" })}
  ${jsonLd}
</head>
<body>
  <div class="wrap">
  <main>
    <article class="doc">
    <header class="mast h-card">
      <p class="mast__name p-name">${esc(name)}</p>
      <data class="u-url" value="${esc(SITE)}/"></data>
      <p class="mast__role">${esc(role)}</p>
      ${cityLine ? `<p class="mast__where bs-text-label">${esc(cityLine)}</p>` : ""}
      <p class="mast__year bs-text-label">${date.slice(0, 4)}</p>
    </header>

    <section class="statement">
      <h1>${esc(headline ?? name)}</h1>
      ${deck ? `<p class="deck">${esc(deck)}</p>` : ""}
      <nav class="links">
        ${linksHtml}
      </nav>
    </section>

    ${nowHtml}

    ${casesHtml}

    ${backgroundHtml}
    </article>
  </main>

    ${siteFooter()}
  </div>
</body>
</html>
`;

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await writeHtml("index.html", html);

// ---- résumé: print-optimized static artifact from the canonical JSON Resume doc ----
// Contact line: identity profiles (basics.profiles) + the canonical email; location
// from basics.location. Affiliations live in Experience/Projects/Education.
const rEmail = email ? { mail: true } : null;
// Web profiles render as favicon + handle (no label, no full URL); email stays the
// address. Handle = last path segment (github.com/bdelanghe → bdelanghe).
const linkHost = (href) => { try { return new URL(href).hostname.replace(/^www\./, ""); } catch { return ""; } };
const linkHandle = (href) => { try { const u = new URL(href); return u.pathname.split("/").filter(Boolean).pop() || u.hostname; } catch { return href; } };
// Monochrome brand marks (simple-icons single paths), filled with the ink token —
// one high-contrast color, crisp at any size, prints with no network. Unmapped hosts
// fall back to the site's favicon.
const BRAND_ICONS = {
  "github.com": "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
  // ipso card (ego.ipso.is/<id>): the tatami house mark, four mats with a 6-unit gap at viewBox 100, scaled to 24.
  "ego.ipso.is": "M0 0h24v7.2H0zM0 8.64h7.2V24H0zM8.64 8.64H24v6.96H8.64zM8.64 17.04H24V24H8.64z",
  "linkedin.com": "M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z",
};
const brandMark = (href, label) => {
  const d = BRAND_ICONS[linkHost(href)];
  return d
    ? `<svg class="r-fav" viewBox="0 0 24 24" width="12" height="12" focusable="false"><title>${esc(label)}</title><path d="${d}"/></svg>`
    : `<img class="r-fav" src="https://${esc(linkHost(href))}/favicon.ico" alt="${esc(label)}" width="12" height="12" loading="lazy">`;
};
const rLinks = [...listed.map((s) => ({ label: s.network, href: s.url })), rEmail].filter(Boolean).map((l) =>
  l.mail
    ? mailLink({})
    : /^https?:/i.test(l.href)
    ? `<a href="${esc(l.href)}" title="${esc(l.label)}">${brandMark(l.href, l.label)}${esc(linkHandle(l.href))}</a>`
    : `<a href="${esc(l.href)}">${esc(l.label)}</a>`
).join(" · ");
const rLocation = basics.location?.city
  ? [basics.location.city, basics.location.region].filter(Boolean).join(", ")
  : "";
const rExp = work.map((w) => `
      <section class="r-job">
        <p class="r-job__head"><span class="r-job__org">${linkName(w.name, w.url)}</span> <span class="r-job__when">${esc(fmtRange(w.startDate, w.endDate))}</span></p>
        <p class="r-job__role">${esc([w.position, w.location].filter(Boolean).join(" · "))}</p>
        ${w.summary ? `<p class="r-job__summary">${esc(w.summary)}</p>` : ""}
        ${w.highlights?.length ? `<ul>${w.highlights.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""}
      </section>`).join("");
// Projects bind into one system: render a single block per entity (the umbrella) instead
// of repeating "Creator · Bounded Systems" on every repo. Each repo is a dated bullet.
const projByEntity = [];
for (const p of projects) {
  const k = p.entity || p.name;
  let g = projByEntity.find((x) => x.entity === k);
  if (!g) { g = { entity: k, items: [] }; projByEntity.push(g); }
  g.items.push(p);
}
const rProjects = projByEntity.map(({ entity, items }) => {
  // Link the entity heading to its GitHub org so it renders in the accent like the
  // linked work-org names (a plain span stayed ink — the lone black heading among
  // terracotta ones on the page; in print all links go ink, so the PDF was uniform).
  const entityUrl = (() => {
    const u = items.map((p) => p.url).find(Boolean);
    const m = u && u.match(/^(https?:\/\/github\.com\/[^/]+)/);
    return m ? m[1] : null;
  })();
  const roles = [...new Set(items.flatMap((p) => p.roles ?? []))].join(" · ");
  const starts = items.map((p) => p.startDate).filter(Boolean).sort();
  const when = starts.length ? `${starts[0].slice(0, 4)} – present` : "";
  const bullets = items.map((p) => {
    const date = p.startDate ? ` · ${esc(fmtDate(p.startDate))}` : "";
    return `<li><strong>${linkName(p.name, p.url)}</strong>${date}${p.description ? ` — ${esc(p.description)}` : ""}</li>`;
  }).join("");
  return `
      <section class="r-job">
        <p class="r-job__head"><span class="r-job__org">${linkName(entity, entityUrl)}</span>${when ? ` <span class="r-job__when">${esc(when)}</span>` : ""}</p>
        ${roles ? `<p class="r-job__role">${esc(roles)}</p>` : ""}
        <ul>${bullets}</ul>
      </section>`;
}).join("");
const rEdu = education.map((e) => {
  const degree = [e.studyType, e.area].filter(Boolean).join(", ");
  return `
      <section class="r-job"><p class="r-job__head"><span class="r-job__org">${linkName(e.institution, e.url)}</span> <span class="r-job__when">${esc(fmtRange(e.startDate, e.endDate))}</span></p>${degree ? `<p class="r-job__role">${esc(degree)}</p>` : ""}</section>`;
}).join("");
const rSkills = skills.map((g) =>
  g.keywords?.length
    ? `<p class="r-skill-grp"><strong>${esc(g.name)}</strong> ${g.keywords.map(esc).join(" · ")}</p>`
    : `<p class="r-skill-grp">${esc(g.name)}</p>`).join("");

// ---- /resume.json — the canonical JSON Resume doc itself (machine-readable / ATS) ----
// Near-identity emit: serve the canonical doc, stamping meta.lastModified, still
// schema-validated against the vendored JSON Resume schema. basics.headline is
// non-standard but schema-valid (basics.additionalProperties:true) — kept so
// /resume.json never diverges from the canonical.
const resumeDoc = {
  $schema: canonical.$schema ?? "https://raw.githubusercontent.com/jsonresume/resume-schema/v1.0.0/schema.json",
  ...canonical,
  // Drop the plaintext email from the published JSON — it's a stable, machine-readable
  // URL, i.e. prime scrape bait. The address still reaches humans on the rendered page
  // (a plain mailto link). email is optional in JSON Resume, so this stays valid.
  basics: (({ email: _drop, ...rest }) => rest)(basics),
  work: work,
  projects: projects,
  // Drop the internal worklog pointer — it references the private evidence base
  // (bdelanghe/worklog) and must never reach the public /resume.json. Kept in the
  // canonical doc for authoring; stripped here at the publish boundary.
  meta: (({ _worklog: _wl, ...m }) => ({ ...m, lastModified: new Date(site.generatedAt).toISOString() }))(canonical.meta ?? {}),
};
const jsonResumeSchema = await loadJson(join(root, "contract", "jsonresume.schema.json"));
const jrErrors = validateSchema(jsonResumeSchema, resumeDoc);
if (jrErrors.length) {
  console.error("✗ emitted resume.json violates contract/jsonresume.schema.json:");
  for (const e of jrErrors) console.error(`    ${e}`);
  process.exit(1);
}

// The home link is /resume's only way back into the site (site#285). It is an
// .r-print control, so print hides it the way it hides Download PDF: the PDF still
// carries no site chrome (the reason #213 removed the footer), and the page on
// screen is no longer a dead end.
const resumeHtml = `<!doctype html>
<html lang="en">
<head>
${head({ title: `${name} — ${copy("head.resume.label")}`, description: `${copy("head.resume.label")} — ${name}, ${role}.`, path: "/resume", appCss: false, mdAlt: "/resume.md" })}
<link rel="alternate" type="application/json" href="/resume.json" title="JSON Résumé (machine-readable)">
${personLd(headline ?? role)}
<style>
  @page { margin: 14mm; }
  * { box-sizing: border-box; }
  body { font-family: var(--bs-font-display); color: var(--bs-color-ink); max-width: 760px; margin: 28px auto; padding: 0 24px; font-size: 13px; line-height: 1.5; }
  a { color: var(--bs-color-accent); text-decoration: none; }
  h1 { font-size: 26px; letter-spacing: -0.02em; margin: 0; }
  .r-title { font-size: 14px; color: var(--bs-color-accent); font-weight: 600; margin: 4px 0 6px; }
  .r-contact { font-family: var(--bs-font-mono); font-size: 11px; color: var(--bs-color-ink-soft); margin: 0 0 14px; }
  .r-summary { margin: 0 0 16px; }
  h2 { font-family: var(--bs-font-mono); font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--bs-color-accent); border-bottom: 1px solid var(--bs-color-line); padding-bottom: 4px; margin: 18px 0 10px; }
  .r-skills { font-size: 12px; color: var(--bs-color-ink-soft); }
  .r-skill-grp { margin: 0 0 4px; font-size: 12px; color: var(--bs-color-ink-soft); }
  .r-job { margin: 0 0 12px; break-inside: avoid; }
  .r-job__head { margin: 0; display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
  .r-job__org { font-weight: 600; font-size: 14px; }
  .r-job__when { font-family: var(--bs-font-mono); font-size: 11px; color: var(--bs-color-ink-mono); white-space: nowrap; }
  .r-job__role { font-size: 12px; color: var(--bs-color-accent); margin: 0 0 4px; }
  .r-job__summary { margin: 0 0 4px; }
  .r-job ul { margin: 4px 0 0; padding-left: 16px; }
  .r-job li { margin: 0 0 3px; }
  .r-edu { font-size: 12px; color: var(--bs-color-ink-soft); }
  .r-print { display: inline-block; font-family: var(--bs-font-mono); font-size: 11px; color: var(--bs-color-accent); text-decoration: none; border: 1px solid var(--bs-color-line); border-radius: 6px; padding: 5px 10px; margin: 2px 0 16px; cursor: pointer; }
  .r-print:hover { border-color: var(--bs-color-accent); }
  .r-print + .r-print { margin-left: 8px; }
  .r-contact .r-fav { width: 12px; height: 12px; vertical-align: -2px; margin-right: 4px; fill: var(--bs-color-ink); }
  @media print { body { margin: 0; } a { color: var(--bs-color-ink); } .r-print { display: none !important; } .r-contact .r-fav { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style>
</head>
<body>
  <main>
  <article class="doc">
  <header>
    <h1>${esc(name)}</h1>
    <p class="r-title">${esc(role)}${basics.headline ? ` · ${esc(basics.headline)}` : ""}</p>
    <p class="r-contact">${rLocation ? esc(rLocation) + " · " : ""}${rLinks}</p>
    <a class="r-print" href="/">&larr;&nbsp;${copy("nav.home")}</a>
    <a class="r-print" href="/resume.pdf" download="${name.split(" ").join("-")}-Resume.pdf">${copy("resume.download")}&nbsp;&darr;</a>
    ${googleDocsUrl ? `<a class="r-print" href="${esc(googleDocsUrl)}" target="_blank" rel="noopener">${copy("resume.comment")}</a>` : ""}
  </header>
  ${basics.summary ? `<p class="r-summary">${esc(basics.summary)}</p>` : ""}
  ${rSkills ? `<h2>${copy("resume.section.skills")}</h2>${rSkills}` : ""}
  <h2>${copy("resume.section.experience")}</h2>${rExp}
  ${projects.length ? `<h2>${copy("resume.section.projects")}</h2>${rProjects}` : ""}
  <h2>${copy("resume.section.education")}</h2>${rEdu}
  </article>
  </main>
</body>
</html>
`;
await writeHtml("resume.html", resumeHtml);
await writeFile(join(dist, "resume.json"), JSON.stringify(resumeDoc, null, 2) + "\n");

// ---- /provenance: what produced and validated this artifact -------------------
const provHtml = `<!doctype html>
<html lang="en">
<head>
${head({ title: `${copy("prov.title")} — ${name}`, description: copy("head.provenance.desc"), path: "/provenance", mdAlt: "/provenance.md" })}
</head>
<body>
  <div class="wrap">
  <main>
    <article class="doc">
    <header class="intro">
      <p class="bs-text-label eyebrow"><a href="/">&larr;&nbsp;${copy("nav.home")}</a></p>
      <h1>${copy("prov.title")}</h1>
      <p class="lead">${copy("prov.lede")}</p>
    </header>
    <section class="prov">
      <h2 class="bs-text-label eyebrow">${copy("prov.chain.eyebrow")}</h2>
      <p class="lead">${copy("prov.chain.lede")}</p>
      <ol class="prov-chain">
        <li class="prov-link"><span class="prov-link__name">${copy("prov.step.materials")}</span><div class="prov-link__body"><ul class="prov-materials">${materials.map((m) => `<li><code>${m.name}</code> <span class="prov-dg">${m.id}</span></li>`).join("")}</ul><p class="prov-materials__note">${stats.repos} repos &middot; ${stats.public} public &middot; ${stats.sources} sources &middot; ${stats.languages.length} languages — these corpus figures are computed over this corpus, not asserted; the r&eacute;sum&eacute;'s outcome metrics are asserted, each grounding-checked in CI.</p></div></li>
        <li class="prov-link"><span class="prov-link__name">${copy("prov.step.contracts")}</span><div class="prov-link__body"><p>Contracts gate content before a byte renders: the canonical résumé <code>data/profile.json</code> (<span class="prov-dg">${dgProfile}</span>) against the JSON Resume schema <code>contract/jsonresume.schema.json</code> (<span class="prov-dg">${dgProfileSchema}</span>), the render-context <code>data/presentation.json</code> (<span class="prov-dg">${dgPresentation}</span>) against <code>contract/presentation.schema.json</code> (<span class="prov-dg">${dgPresentationSchema}</span>), and every post's frontmatter against <code>contract/posts.schema.json</code> (<span class="prov-dg">${dgPostsSchema}</span>) — a non-conforming change can't build, so invalid states are unrepresentable at the boundary. Facts then transclude from canonical tokens (<code>{{thesis}}</code>, <code>{{proof.*}}</code>, <code>{{email}}</code>); an unknown token fails the build, so no claim is unsourced.</p></div></li>
        <li class="prov-link"><span class="prov-link__name">${copy("prov.step.gates")}</span><div class="prov-link__body"><p>Gates run on every build, each error-severity finding blocking it: <a href="https://github.com/bounded-systems/lone"><code>lone</code></a> blesses each rendered post's DOM (semantic HTML + a11y); <code>copy-review.mjs</code> (<span class="prov-dg">${dgCopyReview}</span>) flags overclaims via Claude; <code>linkedin-check.mjs</code> (<span class="prov-dg">${dgLinkedin}</span>) verifies r&eacute;sum&eacute; claims against the saved source; <a href="https://github.com/bounded-systems/string-audit"><code>string-audit</code></a> runs the deterministic copy-hygiene suite; the structured data (<a href="https://json-ld.org" rel="noopener">JSON-LD</a> 1.1) is validated against <a href="https://www.w3.org/TR/shacl/" rel="noopener"><code>SHACL</code></a> shapes; an <strong><a href="https://spdx.dev" rel="noopener">SPDX</a> <a href="https://www.cisa.gov/topics/information-communications-technology-supply-chain-security/sbom" rel="noopener">SBOM</a></strong> is generated and completeness-checked; and <code>@bdelanghe/brand</code> tokens are drift-checked against the committed <code>tokens.css</code>. Every gate's result is then folded — together with the SBOM and the signed <a href="https://in-toto.io" rel="noopener">in-toto</a>/<a href="https://slsa.dev" rel="noopener">SLSA</a> attestation below — into a single honest <a href="/conformance">conformance projection</a>: <a href="https://github.com/bounded-systems/lone"><code>lone</code></a>'s <code>conformance()</code> model, which emits the strong <a href="https://www.w3.org/WAI/standards-guidelines/wcag/" rel="noopener">WCAG</a>&nbsp;2.2&nbsp;AA / OWASP&nbsp;ASVS claim <em>only</em> when every required criterion is met — manual and unsupplied criteria stay <em>not-assessed</em>, never overclaimed.</p></div></li>
        <li class="prov-link"><span class="prov-link__name">${copy("prov.step.builder")}</span><div class="prov-link__body"><p>Rendered by <code>build.mjs</code> (<span class="prov-dg">${dgBuild}</span>) under a toolchain pinned by <code>flake.lock</code> — Node&nbsp;22 + <code>@bdelanghe/brand</code>${brandRev ? ` @ ${brandRev.slice(0, 9)}` : (brandPkg.version ? ` v${brandPkg.version}` : "")}. Hermetic: no network, no GitHub at build — the same materials always produce the same subject, a reproducible function of the inputs above. See the <a href="/toolchain">${copy("colophon.title").toLowerCase()}</a> for what built and validated it.</p></div></li>
        <li class="prov-seal">
          <div class="prov-seal__card">
            <p class="prov-seal__title">${copy("prov.seal.title")}</p>
            <p class="prov-seal__meta">commit @@COMMIT@@ &middot; @@DATE@@ &middot; <a href="https://github.com/bdelanghe/site">bdelanghe/site</a></p>
            <p class="prov-seal__note">Real <a href="https://in-toto.io" rel="noopener">in-toto</a> <code>Statement/v1</code> + <a href="https://slsa.dev" rel="noopener">SLSA</a> provenance (<a href="/attestation.intoto.json">attestation.intoto.json</a>), <strong>keyless-signed</strong> via <a href="https://sigstore.dev" rel="noopener">Sigstore</a> — a one-build <a href="https://docs.sigstore.dev/certificate_authority/overview/" rel="noopener">Fulcio</a> certificate minted from this workflow's GitHub <a href="https://openid.net/developers/how-connect-works/" rel="noopener">OIDC</a> identity, logged in the public <a href="https://docs.sigstore.dev/logging/overview/">Rekor</a> transparency log — <a href="/rekor">this build's entry</a>. No held key. The whole built site is content-addressed (<a href="/site.sha256">site.sha256</a>) and signed too, and pushed to <a href="https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry" rel="noopener">GHCR</a> as a pullable, signed <a href="https://opencontainers.org" rel="noopener">OCI</a> artifact. See <a href="/provenance.json">provenance.json</a> for digests, Rekor entries, and verify/pull recipes. This proves who built the site and that it is intact.</p>
            <p class="prov-seal__note"><strong>Authorized.</strong> Production is not deployed straight from a build: each version is first uploaded as an un-served preview, reviewed, and <strong>promoted to production only on required human approval</strong> (the <code>site-promote</code> environment). The exact reviewed, signed version is what goes live — so the live site is not just intact, its promotion was authorized.</p>
          </div>
        </li>
      </ol>
    </section>
    </article>
  </main>

    ${siteFooter()}
  </div>
  ${FRESHNESS_SCRIPT}
</body>
</html>
`;
await writeHtml("provenance.html", provHtml);

// Markdown twin of /provenance — the same chain in clean prose for AI readers
// (advertised via head() mdAlt, listed in llms.txt). @@COMMIT@@/@@DATE@@ are stamped
// post-build by gen-attestation.mjs, exactly like provenance.html.
const provMd = `# ${copy("prov.title")}

> ${copy("prov.lede")}

## ${copy("prov.chain.eyebrow")}

${mdFromHtml(copy("prov.chain.lede"))}

### ${mdFromHtml(copy("prov.step.materials"))}
${materials.map((m) => `- \`${m.name}\` — ${m.id}`).join("\n")}

${stats.repos} repos · ${stats.public} public · ${stats.sources} sources · ${stats.languages.length} languages — corpus figures computed over the corpus, not asserted.

### ${mdFromHtml(copy("prov.step.contracts"))}
Contracts gate content before a byte renders: the canonical résumé \`data/profile.json\` against the JSON Resume schema, the render-context \`data/presentation.json\`, and every post's frontmatter against \`contract/posts.schema.json\` — a non-conforming change can't build. Facts transclude from canonical tokens; an unknown token fails the build, so no claim is unsourced.

### ${mdFromHtml(copy("prov.step.gates"))}
Gates run on every build, each error-severity finding blocking it: \`lone\` blesses each rendered DOM (semantic HTML + a11y); \`copy-review\` flags overclaims; \`linkedin-check\` verifies résumé claims; \`string-audit\` runs copy hygiene; JSON-LD is SHACL-validated; an SPDX SBOM is generated + completeness-checked; brand tokens are drift-checked. Every result folds into one honest [conformance projection](${SITE}/conformance) — lone's \`conformance()\` model, which emits the strong WCAG 2.2 AA / OWASP ASVS claim only when every required criterion is met; manual and unsupplied criteria stay not-assessed.

### ${mdFromHtml(copy("prov.step.builder"))}
Rendered by \`build.mjs\` under a toolchain pinned by \`flake.lock\` — Node 22 + @bdelanghe/brand${brandRev ? ` @ ${brandRev.slice(0, 9)}` : (brandPkg.version ? ` v${brandPkg.version}` : "")}. Hermetic: no network, no GitHub at build — a reproducible function of the inputs. See the [toolchain](${SITE}/toolchain.md) for what built and validated it.

## ${copy("prov.seal.title")}
commit @@COMMIT@@ · @@DATE@@ · [bdelanghe/site](https://github.com/bdelanghe/site)

Real in-toto \`Statement/v1\` + SLSA provenance ([attestation.intoto.json](${SITE}/attestation.intoto.json)), keyless-signed via Sigstore — a one-build Fulcio certificate minted from this workflow's GitHub OIDC identity, logged in the public [Rekor](https://search.sigstore.dev/) transparency log. The whole built site is content-addressed ([site.sha256](${SITE}/site.sha256)) and signed, and pushed to GHCR as a pullable, signed OCI artifact. See [provenance.json](${SITE}/provenance.json) for digests, Rekor entries, and verify/pull recipes.

**Authorized.** Production is not deployed straight from a build: each version is uploaded as an un-served preview, reviewed, and promoted to production only on required human approval (the \`site-promote\` environment) — so the live site is not just intact, its promotion was authorized.
`;
await writeFile(join(dist, "provenance.md"), provMd);
// 404.html is a static template; rewrite its stylesheet refs to the fingerprinted names
// and fill its <!--SITE_FOOTER--> slot with the same footer every other page carries.
{
  let h404 = await readFile(join(root, "404.html"), "utf8");
  for (const [from, to] of [["/styles.css", stylesHref], ["/brand/css/fonts.css", bFonts.href], ["/brand/tokens/tokens.css", bTokens.href], ["/brand/css/base.css", bBase.href]]) h404 = h404.replace(from, to);
  if (!h404.includes("<!--SITE_FOOTER-->")) throw new Error("404.html: missing <!--SITE_FOOTER--> slot");
  h404 = h404.replace("<!--SITE_FOOTER-->", () => siteFooter());
  await writeFile(join(dist, "404.html"), h404);
}

// ---- /blog: index (h-feed) + per-post pages (h-entry) from posts/*.md ---------
// Public URL is extensionless (Cloudflare serves /blog/<slug> and 307s the .html
// form to it) — so canonical/links/feeds match the URL that actually 200s. The
// file on disk keeps its .html name.
const postUrl = (p) => `/blog/${p.slug}`;
const blogIndex = posts.length
  ? `<ul class="post-list h-feed">
        ${posts.map((p) => `<li class="h-entry"><a class="u-url" href="${postUrl(p)}">
          <span class="post-list__date dt-published">${esc(p.meta.date)}</span>
          <span class="post-list__title p-name">${esc(p.meta.title)}</span>
          <span class="post-list__desc p-summary">${esc(p.meta.description)}</span>
        </a></li>`).join("\n        ")}
      </ul>`
  : `<p class="lead">${copy("blog.empty")}</p>`;

const blogHtml = `<!doctype html>
<html lang="en">
<head>
${head({ title: `${copy("nav.writing")} — ${name}`, description: `${copy("head.blog.desc.lead")} ${name} ${copy("head.blog.desc.tail")}`, path: "/blog", mdAlt: "/blog.md" })}
</head>
<body>
  <div class="wrap">
  <main>
    <article class="doc">
    <header class="intro">
      <p class="bs-text-label eyebrow">${esc(name)} &nbsp;&middot;&nbsp; ${copy("nav.writing")}</p>
      <h1>${copy("nav.writing")}</h1>
      <p class="lead">${copy("blog.lede")}</p>
      <nav class="links">
        <a href="/">&larr;&nbsp;${copy("nav.home")}</a>
        <a href="/feed.xml">${copy("blog.nav.rss")}</a>
        <a href="https://github.com/bounded-systems">${copy("nav.github")}</a>
      </nav>
    </header>
    <div class="posts">
      ${blogIndex}
    </div>
    </article>
  </main>

    ${siteFooter()}
  </div>
</body>
</html>
`;
await writeFile(join(dist, "blog.html"), blogHtml);

// Markdown twin of /blog — the post index in clean prose for AI readers.
const blogMd = `# ${copy("nav.writing")} — ${name}

> ${copy("blog.lede")}

${posts.length
  ? posts.map((p) => `## [${p.meta.title}](${SITE}${postUrl(p)})\n${p.meta.date} — ${p.meta.description}`).join("\n\n")
  : copy("blog.empty")}

---
[← ${copy("nav.home")}](${SITE}/index.md) · [${mdFromHtml(copy("blog.nav.rss"))}](${SITE}/feed.xml)
`;
await writeFile(join(dist, "blog.md"), blogMd);

await mkdir(join(dist, "blog"), { recursive: true });
const postReprs = []; // [route, Repr-Digest] for each post's canonical HTML doc
for (const p of posts) {
  const url = SITE + postUrl(p);
  // Per-article social card (og:image) if one's been generated; else the brand default.
  const ogImage = (await exists(join(root, "assets", "cards", `${p.slug}.png`))) ? `/assets/cards/${p.slug}.png` : OG_IMAGE;
  const ld = {
    "@context": "https://schema.org", "@type": "BlogPosting",
    headline: p.meta.title, datePublished: p.meta.date, description: p.meta.description,
    url, mainEntityOfPage: url, inLanguage: "en",
    author: { "@type": "Person", name: name, url: SITE },
    publisher: { "@type": "Organization", name: tokens.org || name },
    keywords: (p.meta.tags || []).length ? (p.meta.tags || []).join(", ") : undefined,
    // claim → evidence, same as the homepage Person.subjectOf.
    citation: (proof || []).map((pr) => ({ "@type": "CreativeWork", name: pr.label, url: pr.href })),
  };
  // A <ul>, on its own line, NOT appended to the byline behind a "·". Reader engines
  // identify a byline and LIFT it into their own header — Safari removes the <time> and
  // the author link from the paragraph when it does, which left the two "·" separators
  // dangling in front of the tags: "·  ·  capability-security agent-infra contracts".
  // Mozilla's Readability keeps them, so the local gates cannot see this; making the
  // tags a separate element is engine-independent, and is what they are anyway — a list
  // of terms, not a continuation of the byline sentence. role="list" because Safari
  // drops list semantics from a list-style:none <ul>.
  const tagsHtml = (p.meta.tags || []).length
    ? `<ul role="list" class="post__tags">${
      p.meta.tags.map((t) => `<li class="tag">${esc(t)}</li>`).join(" ")
    }</ul>`
    : "";
  const ph = `<!doctype html>
<html lang="en">
<head>
${head({ title: `${p.meta.title} — ${name}`, ogTitle: p.meta.title, ogType: "article", description: p.meta.description, path: postUrl(p), ogImage, mdAlt: `/blog/${p.slug}.md` })}
  <script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>
</head>
<body>
  <div class="wrap">
  <main>
    <article class="post h-entry">
      <header class="post__head">
        <p class="bs-text-label eyebrow"><a href="/blog">&larr;&nbsp;${copy("nav.writing")}</a></p>
        <h1 class="p-name">${esc(p.meta.title)}</h1>
        <p class="post__meta"><time class="dt-published" datetime="${esc(p.meta.date)}">${esc(p.meta.date)}</time> <a class="p-author h-card" href="${SITE}">${esc(name)}</a></p>
        ${tagsHtml}
      </header>
      <div class="post__body e-content">
      ${p.html}
      </div>
      ${(p.meta.syndication && p.meta.syndication.length) ? `<p class="post__synd">${copy("post.synd")} ${p.meta.syndication.map((u) => `<a class="u-syndication" href="${esc(u)}">${esc(new URL(u).hostname.replace(/^www\./, ""))}</a>`).join(" &middot; ")}</p>` : ""}
    </article>
  </main>
    ${siteFooter({ extra: `<a href="/feed.xml">${copy("post.foot.rss")}</a> &middot; <a href="/blog">${copy("post.foot.all")}</a> &middot; ` })}
  </div>
</body>
</html>
`;
  await writeFile(join(dist, "blog", `${p.slug}.html`), ph);
  postReprs.push([postUrl(p), reprDigest(ph)]);
  // Markdown sibling — the post's frontmatter title/description + its already-interpolated
  // body source, served as text/markdown at the sibling URL (advertised via head() mdAlt).
  const postMd = `# ${p.meta.title}
${p.meta.description ? `\n> ${p.meta.description}\n` : ""}
${p.meta.date} · ${name}${(p.meta.tags || []).length ? ` · ${(p.meta.tags || []).join(", ")}` : ""}

${p.text}
`;
  await writeFile(join(dist, "blog", `${p.slug}.md`), postMd);
}

// ---- feeds: Atom + JSON Feed, WebSub hub declared (rel=hub) for push -----------
const HUB = "https://pubsubhubbub.appspot.com/";
const iso = (d) => new Date(d).toISOString();
const feedUpdated = posts[0]?.meta.date ? iso(posts[0].meta.date) : iso(site.generatedAt);
const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${esc(name)} — Writing</title>
  <subtitle>${esc(tokens.brandDesc || headline || role)}</subtitle>
  <link href="${SITE}/feed.xml" rel="self"/>
  <link href="${HUB}" rel="hub"/>
  <link href="${SITE}/blog"/>
  <id>${SITE}/blog</id>
  <updated>${feedUpdated}</updated>
  <author><name>${esc(name)}</name></author>
${posts.map((p) => `  <entry>
    <title>${esc(p.meta.title)}</title>
    <link href="${SITE}${postUrl(p)}"/>
    <id>${SITE}${postUrl(p)}</id>
    <updated>${iso(p.meta.date)}</updated>
    <summary>${esc(p.meta.description)}</summary>
  </entry>`).join("\n")}
</feed>
`;
await writeFile(join(dist, "feed.xml"), atom);
const jsonFeed = {
  version: "https://jsonfeed.org/version/1.1",
  title: `${name} — Writing`,
  home_page_url: `${SITE}/blog`, feed_url: `${SITE}/feed.json`,
  description: tokens.brandDesc || headline || role,
  hubs: [{ type: "WebSub", url: HUB }],
  authors: [{ name: name, url: SITE }],
  items: posts.map((p) => ({ id: SITE + postUrl(p), url: SITE + postUrl(p), title: p.meta.title, summary: p.meta.description, date_published: iso(p.meta.date), tags: p.meta.tags || [] })),
};
const jsonFeedStr = JSON.stringify(jsonFeed, null, 2) + "\n";
await writeFile(join(dist, "feed.json"), jsonFeedStr);

await writeFile(join(dist, stylesHref.slice(1)), stylesCss); // fingerprinted name (see stylesHref)
await cp(join(root, "assets/logo.svg"), join(dist, "assets/logo.svg"));
await cp(join(root, "assets/og.png"), join(dist, "assets/og.png"));
if (await exists(join(root, "assets", "cards"))) {
  await mkdir(join(dist, "assets", "cards"), { recursive: true });
  for (const f of publishedCards(await readdir(join(root, "assets", "cards")), posts)) {
    await cp(join(root, "assets", "cards", f), join(dist, "assets", "cards", f));
  }
}
await mkdir(join(dist, "brand"), { recursive: true });
for (const p of ["tokens/tokens.css", "css", "lockup", "mark", "favicon-32.png"]) {
  await cp(join(brand, p), join(dist, "brand", p), { recursive: true });
}
// Replace the copied brand CSS and fonts with fingerprinted names (immutable-cacheable);
// the originals aren't referenced anywhere, so drop them. The OFL licence stays beside
// the fonts under its own name, as the licence requires.
for (const f of [bFonts, bTokens, bBase, ...bFontFiles.values()]) {
  await writeFile(join(dist, "brand", f.fpRel), f.buf);
  await rm(join(dist, "brand", f.rel));
}

// ---- sibling-URL representations: Markdown twins of the rendered pages ----------
// NOT header content-negotiation — plain sibling URLs (/index.md, /resume.md,
// /blog/<slug>.md) served as text/markdown, advertised via <link rel="alternate"> in
// each page's <head> and listed in llms.txt. A deterministic function of the same
// contracts the HTML renders from. (Posts emit their .md inside the post loop above.)
const mdLink = (label, href) => `[${label}](${href.startsWith("/") ? SITE + href : href})`;
const mailMd = email ? mdLink(email, `mailto:${email}`) : ""; // the twin of mailLink (site#289)
const indexMd = `# ${name} — ${role}
${headline ? `\n> ${headline}\n` : ""}${deck ? `\n${deck}\n` : ""}${cityLine ? `\n${cityLine}\n` : ""}${s ? `\n## ${copy("now.eyebrow")}\n${[
  s.role ? `- **${copy("now.at")}** — ${s.roleHref ? mdLink(s.role, s.roleHref) : s.role}` : "",
  email ? `- **${copy("now.contact")}** — ${mailMd}` : "",
  s.note ? `- ${s.noteHref ? mdLink(s.note, s.noteHref) : s.note}` : "",
].filter(Boolean).join("\n")}\n` : ""}
## ${copy("work.eyebrow")}
${caseStudies.map((c, i) => [
  `### ${String(i + 1).padStart(2, "0")} ${c.name}`,
  c.kicker ? `${c.kicker}\n` : "",
  c.problem ? `- **${copy("case.problem")}** — ${c.problem}` : "",
  c.intervention ? `- **${copy("case.intervention")}** — ${c.intervention}` : "",
  c.evidence ? `- **${copy("case.evidence")}** — ${c.evidence}${(c.links || []).length ? ` (${c.links.map((l) => mdLink(l.label, l.href)).join(", ")})` : ""}`
    : (c.links || []).length ? c.links.map((l) => `- ${mdLink(l.label, l.href)}`).join("\n") : "",
  c.role ? `- **${copy("case.role")}** — ${c.role}` : "",
].filter(Boolean).join("\n")).join("\n\n")}

## ${copy("background.eyebrow")}
${work.map((w) => `- **${w.name}**${w.position ? ` · ${w.position}` : ""} (${fmtRange(w.startDate, w.endDate)})${w.summary ? ` — ${w.summary}` : ""}`).join("\n")}
${education.length ? `\n### ${copy("background.education")}\n${education.map((e) => { const d = [e.studyType, e.area].filter(Boolean).join(", "); return `- **${e.institution}**${d ? ` · ${d}` : ""} (${fmtRange(e.startDate, e.endDate)})`; }).join("\n")}\n` : ""}
## ${copy("llms.links")}
${profile.links.map((l) => l.href.startsWith("mailto:") ? `- ${mailMd}` : `- ${mdLink(l.label, l.href)}`).join("\n")}
`;
await writeFile(join(dist, "index.md"), indexMd);
// Also at the bare "/.md" — every other page's twin is its clean path + ".md"
// (/resume -> /resume.md); the homepage's clean path is "/", so the same pattern is
// "/.md". /index.md stays too (the one already advertised via <head> and llms.txt) —
// this is an addition, not a rename.
await writeFile(join(dist, ".md"), indexMd);

const rLinksMd = listed.map((sp) => mdLink(sp.network, sp.url)).join(" · ");
const rContactMd = [rLocation, rLinksMd, mailMd].filter(Boolean).join(" · ");
const resumeMd = `# ${name}

${role}${basics.headline ? ` · ${basics.headline.replace(/\.$/, "")}` : ""}

${rContactMd}
${basics.summary ? `\n${basics.summary}\n` : ""}${skills.length ? `\n## ${copy("resume.section.skills")}\n${skills.map((g) => g.keywords?.length ? `- **${g.name}**: ${g.keywords.join(", ")}` : `- ${g.name}`).join("\n")}\n` : ""}
## ${copy("resume.section.experience")}
${work.map((w) => `### ${w.name}${w.position ? ` — ${w.position}` : ""} (${fmtRange(w.startDate, w.endDate)})${w.location ? `\n${w.location}` : ""}${w.summary ? `\n\n${w.summary}` : ""}${(w.highlights?.length ? w.highlights : []).map((b) => `\n- ${b}`).join("")}`).join("\n\n")}
${projects.length ? `\n## ${copy("resume.section.projects")}\n${projByEntity.map(({ entity, items }) => {
  const roles = [...new Set(items.flatMap((p) => p.roles ?? []))].join(" · ");
  const starts = items.map((p) => p.startDate).filter(Boolean).sort();
  const when = starts.length ? `${starts[0].slice(0, 4)} – present` : "";
  const bullets = items.map((p) => `- **${p.name}**${p.startDate ? ` · ${fmtDate(p.startDate)}` : ""}${p.description ? ` — ${p.description}` : ""}`).join("\n");
  return `### ${entity}${when ? ` (${when})` : ""}${roles ? ` · ${roles}` : ""}\n${bullets}`;
}).join("\n\n")}\n` : ""}
## ${copy("resume.section.education")}
${education.map((e) => { const d = [e.studyType, e.area].filter(Boolean).join(", "); return `### ${e.institution}${d ? ` — ${d}` : ""} (${fmtRange(e.startDate, e.endDate)})`; }).join("\n\n")}
`;
await writeFile(join(dist, "resume.md"), resumeMd);

// ---- /.well-known/security.txt (RFC 9116) ---------------------------------------
// A machine-readable security-contact channel: the canonical email as a mailto, so
// researchers have a real channel. Expires is stamped a year out from the corpus build
// date (the weekly refresh rolls it forward,
// so it never goes stale). Content-Type comes from the existing /*.txt rule.
// expires a year out from the corpus build date (the kit helper), so the weekly
// refresh rolls it forward and it never goes stale.
const securityTxtDoc = securityTxt({
  contact: `mailto:${email}`,
  expires: securityTxtExpires(site.generatedAt),
  canonical: `${SITE}/.well-known/security.txt`,
  preferredLanguages: ["en"],
});
await mkdir(join(dist, ".well-known"), { recursive: true });
await writeFile(join(dist, ".well-known", "security.txt"), securityTxtDoc);

// ---- /.well-known/ojigi (the ojigi card exchange, bdelanghe/ojigi SPEC §2) --------
// Serving a file at this domain's apex over HTTPS is proof of controlling the domain, so
// the exchange proves this card's URL, its name, and any address @ this domain from it.
// Derived from the same identity source as rel=me (the `ipso` profile); no profile = no file.
const ipsoCard = social.find((s) => s.network === "ipso")?.url;
if (ipsoCard) {
  await writeFile(join(dist, ".well-known", "ojigi"), JSON.stringify({ card: ipsoCard, fn: name }) + "\n");
}

// ---- Web App Manifest (from brand tokens; no service worker) ---------------------
const webmanifest = webManifest({
  name: `${name} — ${role}`,
  shortName: name.split(" ")[0], // ≤12-char home-screen label (PWA convention)
  description: headline ?? role,
  themeColor: THEME_COLOR,
  backgroundColor: BG_COLOR,
  display: "standalone",
  startUrl: "/",
  icons: [
    { src: "/brand/favicon-32.png", sizes: "32x32", type: "image/png" },
    { src: "/brand/mark/mark-accent.svg", sizes: "any", type: "image/svg+xml" },
  ],
});
await writeFile(join(dist, "site.webmanifest"), JSON.stringify(webmanifest, null, 2) + "\n");

// ---- agent + crawler affordances, from the same contract ----------------------
const llms = `# ${name}
${headline ? `> ${headline}\n` : ""}${summary ? `\n${summary}\n` : ""}
${role}${cityLine ? ` · ${cityLine}` : ""}

## ${copy("llms.links")}
${profile.links.filter((l) => !l.href.startsWith("mailto:")).map((l) => `- [${l.label}](${l.href.startsWith("/") ? SITE + l.href : l.href})`).join("\n")}

## ${copy("llms.work")}
${caseStudies.map((c) => `- ${c.name}${c.kicker ? ` — ${c.kicker}` : ""}${c.intervention ? `: ${c.intervention}` : ""}${(c.links || []).length ? ` (${c.links.map((l) => `[${l.label}](${l.href})`).join(", ")})` : ""}`).join("\n")}
- [${copy("corpus.eyebrow")}](${SITE}/archive): ${highlights.map((h) => h.name).join(", ")}
${posts.length ? `\n## ${copy("nav.writing")}\n${posts.map((p) => `- [${p.meta.title}](${SITE}${postUrl(p)}): ${p.meta.description}`).join("\n")}\n` : ""}
## ${copy("llms.md")}
- [${name} — ${role}](${SITE}/index.md)
- [${copy("head.resume.label")}](${SITE}/resume.md)
- [${copy("corpus.eyebrow")}](${SITE}/archive.md)
- [${copy("nav.writing")}](${SITE}/blog.md)
- [${copy("conf.title")}](${SITE}/conformance.md)
- [${copy("prov.title")}](${SITE}/provenance.md)
- [${copy("colophon.title")}](${SITE}/toolchain.md)${posts.length ? "\n" + posts.map((p) => `- [${p.meta.title}](${SITE}/blog/${p.slug}.md)`).join("\n") : ""}${pages.length ? "\n" + pages.map((p) => `- [${p.meta.title}](${SITE}${p.meta.path}.md)`).join("\n") : ""}

## ${copy("llms.machine")}
${MACHINE_SURFACES.map(([label, href, atom]) => `- [${copy(label)}](${href.startsWith("/") ? SITE + href : href}): ${copy(atom)}`).join("\n")}
`;
await writeFile(join(dist, "llms.txt"), llms);

// The typed-symbol catalog + grounding registry that the audit gate runs on are
// generated by audit-catalog.mjs into data/audit/ (not emitted here) — one canonical
// catalog generator, consumed by `npm run audit` (the vendored string-audit gate).

// ---- /conformance — lone's conformance() projection over THIS build's evidence ----
// The capstone: don't just PRODUCE conformance evidence, COMPUTE and SHOW it. The
// kit's conformance-report folds lone's web-build standard (a Node port of
// jsr:@bounded-systems/lone@0.4's conformance() model) over the evidence this pure
// build can establish, and reports everything else honestly as `not-assessed`. The
// model makes overclaim impossible: the strong compact claim is emitted ONLY when
// every tier-1 required criterion is met — so automation can never print "WCAG 2.2 AA"
// or "ASVS conformant" on its own.
//
// Evidence comes from three layers, in precedence order (last wins):
//   1. data/conformance-evidence.json — the committed evidence CONTRACT: the gate
//      verdicts this site genuinely verifies (SHACL conforms, seo clean, SBOM
//      complete+signed, the signed+verified in-toto attestation, the signed site
//      manifest, the recorded IPFS CID, lone's 0-error DOM blessing). Each entry is
//      re-proven every build by a gate that BLOCKS on failure, so it can't drift from
//      reality without turning CI red (see that file's _gates map).
//   2. in-process build-facts — what THIS render self-checks and so asserts most
//      directly: RFC 9530 Repr-Digest headers (written into dist/_headers below),
//      llms.txt + the Markdown siblings, the Atom feed.
//   3. $CONFORMANCE_EVIDENCE / $CONFORMANCE_LONE_FINDINGS — a deploy/CI step may
//      override any field with a live-captured value (e.g. the real lone findings).
// HONEST: the manual + external GATING criteria (manual WCAG audit, OWASP ASVS L2,
// full axe scan, Nu HTML Checker, Core Web Vitals field data, Baseline, known-vuln
// scan, runtime reliability) are NOT supplied by any layer → they report `not-assessed`
// and the strong WCAG/ASVS compact claim stays withheld.
// AI-readability is proven by the vendored kit gate's own evaluator — one source of
// truth, re-run as a BLOCKING check in conformance.yml (check:ai-readability), not a
// bespoke self-check. It genuinely resolves llms.txt's links (the old in-process check
// conflated linksResolve with sibling presence). EVERY content page now ships a Markdown
// twin (index, resume, blog index + posts, conformance, provenance) — only 404 is exempt.
const air = await evaluateAiReadability({ dist, siblingIgnore: ["404"] });
const atomOk = /<feed[\s>]/.test(atom) && /<id>/.test(atom) && /<updated>/.test(atom) &&
  (posts.length === 0 || /<entry>/.test(atom));
const buildFacts = {
  contentDigests: { reprDigestHeaders: true },
  aiReadability: air.aiReadability,
  feeds: { atomValid: atomOk },
};
const evContract = (await exists(join(root, "data", "conformance-evidence.json")))
  ? await loadJson(join(root, "data", "conformance-evidence.json")) : {};
let confEvidence = { ...(evContract.evidence ?? {}), ...buildFacts };
let confLoneFindings = Array.isArray(evContract.loneFindings) ? evContract.loneFindings : null;
if (process.env.CONFORMANCE_EVIDENCE && await exists(process.env.CONFORMANCE_EVIDENCE))
  confEvidence = { ...confEvidence, ...await loadJson(process.env.CONFORMANCE_EVIDENCE) };
if (process.env.CONFORMANCE_LONE_FINDINGS && await exists(process.env.CONFORMANCE_LONE_FINDINGS)) {
  const f = await loadJson(process.env.CONFORMANCE_LONE_FINDINGS);
  confLoneFindings = Array.isArray(f) ? f : (f.findings ?? null);
}
const confReport = buildConformanceReport({ loneFindings: confLoneFindings, evidence: confEvidence });
await mkdir(join(dist, "api", "v1"), { recursive: true });
await writeFile(join(dist, "api", "v1", "conformance.json"), JSON.stringify(confReport, null, 2) + "\n");

// Per-criterion evidence links (consumer-injected). Each must resolve at gate time.
// Preference order: (1) a real artifact THIS build emits/serves — most direct, no
// indirection; (2) for a criterion with no servable artifact, the actual CI workflow
// that runs its gate — a public, re-runnable log of the check happening, not just an
// assertion about it; (3) only criteria with no better evidence at all fall through to
// /provenance, the signed chain that explains the gate. Previously EVERY criterion not
// in a 6-entry map fell through to /provenance regardless of whether better evidence
// existed — a criterion reporting "met" should link to what makes it true, not a
// general narrative page.
const REPO = "https://github.com/bdelanghe/site";
const BRAND_REPO = "https://github.com/bdelanghe/brand";
const CONF_EVIDENCE_LINKS = {
  // lone-derived: /api/v1/conformance.json embeds this exact criterion's real
  // `findings` array (verified above — empty array, not a placeholder, when clean).
  "html.dom-author-requirements": "/api/v1/conformance.json",
  "a11y.aria-author": "/api/v1/conformance.json",
  "a11y.wcag22-aa-auto": "/api/v1/conformance.json",
  "cognitive.complexity-budget": "/api/v1/conformance.json",

  // Real served artifacts this build emits.
  "semantic.ai-readability": "/llms.txt",
  "semantic.feeds": "/feed.xml",
  "seo.technical": "/sitemap.xml",
  "integrity.sbom": "/sbom.spdx.json",
  "integrity.slsa-provenance": "/attestation.intoto.json",
  "integrity.signed-release-manifest": "/site.sha256",
  "integrity.ipfs-cid": "/provenance.json",
  "integrity.reproducible-build": `${REPO}/blob/main/flake.lock`,

  // Design tokens: the declared contract + results, at the source (a separate repo).
  "design.palette-contrast": `${BRAND_REPO}/blob/main/tokens/token-a11y.json`,
  "design.typography": `${BRAND_REPO}/blob/main/tokens/token-a11y.json`,
  "design.target-size": `${BRAND_REPO}/blob/main/tokens/token-a11y.json`,
  "design.opacity-contrast": `${BRAND_REPO}/blob/main/tokens/token-a11y.json`,
  "design.token-likeness": `${BRAND_REPO}/blob/main/tokens/token-a11y.json`,

  // Real CI gates with no servable data artifact — link the actual workflow run.
  "html.validator-clean": `${REPO}/actions/workflows/conformance.yml`,
  "compatibility.baseline": `${REPO}/actions/workflows/conformance.yml`,
  "a11y.axe-serious-critical": `${REPO}/actions/workflows/axe.yml`,
  "a11y.agent-heuristic-review": `${REPO}/actions/workflows/a11y-heuristic.yml`,
  "cognitive.focus-budget": `${REPO}/actions/workflows/a11y-heuristic.yml`,
  "security.no-critical-vulns": `${REPO}/actions/workflows/brand-checks.yml`,
  "semantic.jsonld-shacl": `${REPO}/actions/workflows/shacl.yml`,
  "semantic.commonmark": `${REPO}/actions/workflows/seo.yml`,

  // RFC 9530 Repr-Digest per canonical doc. There is no URL that shows these: they
  // are response headers, computed here and written to dist/_headers, which Cloudflare
  // consumes as configuration rather than serving. So the evidence is the code that
  // computes them over the exact bytes it just wrote.
  "integrity.content-digests": `${REPO}/blob/main/build.mjs`,
};
// NO DEFAULT. Every criterion not named above gets NO evidence link, and the kit's
// renderer already omits one when this returns undefined — the `?? "/provenance"` that
// used to be here was overriding that on purpose it could not justify.
//
// It sent 12 criteria to the signed-chain page, and ELEVEN OF THEM ARE NOT-ASSESSED:
// wcag22-aa-manual, asvs, core-web-vitals, runtime reliability, coga-usability-testing
// and the rest. Offering "evidence" for a criterion the same row just reported as not
// assessed is a category error — there is nothing to show, which is the honest and
// whole point of reporting it that way. A link there implies proof exists and invites
// the reader to go look for it, which is precisely the overclaim this page is built to
// refuse. The twelfth was `met` and simply lacked a mapping; it has one now.
const confEvidenceHref = (c) => CONF_EVIDENCE_LINKS[c.id];
// Derives the evidence link's visible text FROM the href itself (not a hand-maintained
// parallel map that could drift out of sync with CONF_EVIDENCE_LINKS above) — a GitHub
// Actions workflow link reads as the workflow file, a source-file link as
// "owner/repo: path", everything else as its own path/filename. The outbound-link
// arrow is NOT appended here — that's CSS's job (styles.css: a[href^="http"]::after),
// automatic and keyed off the href, so it can't fall out of sync with what's actually
// external vs. same-origin.
const evidenceLabelFor = (href) => {
  if (href.includes("/actions/workflows/")) return `workflow: ${href.split("/").pop()}`;
  if (href.includes("/blob/")) {
    const [owner, repo, , , ...path] = href.replace("https://github.com/", "").split("/");
    return `${owner}/${repo}: ${path.join("/")}`;
  }
  return href.startsWith("/") ? href.slice(1) : href;
};
// At-a-glance summary the flat criteria list lacks: a proportional meter (met /
// unmet / not-assessed) + big-number stat tiles. Status carries a glyph in the
// pills (CSS), so the read never depends on color alone.
const cSum = confReport.summary;
// Integer percents so each segment can be a class rather than a style attribute (CSP —
// see widthUtilities). The last segment takes the remainder instead of rounding
// independently, so the three always sum to exactly 100 and the track never gaps.
const cWide = (n) => Math.round((n / (cSum.total || 1)) * 100);
const cMetW = cWide(cSum.met);
const cUnmetW = cWide(cSum.unmet);
const cNaW = Math.max(0, 100 - cMetW - cUnmetW);
const confOverview = `<div class="conf-overview">
      <div class="conf-bar" aria-hidden="true">
        <span class="conf-bar__seg conf-bar__seg--met w-${cMetW}"></span>
        <span class="conf-bar__seg conf-bar__seg--unmet w-${cUnmetW}"></span>
        <span class="conf-bar__seg conf-bar__seg--na w-${cNaW}"></span>
      </div>
      <div class="conf-stats">
        <div class="conf-stat conf-stat--met"><span class="conf-stat__n">${cSum.met}</span> <span class="conf-stat__k">${copy("conf.stat.met")}</span></div>
        <div class="conf-stat conf-stat--unmet"><span class="conf-stat__n">${cSum.unmet}</span> <span class="conf-stat__k">${copy("conf.stat.unmet")}</span></div>
        <div class="conf-stat conf-stat--na"><span class="conf-stat__n">${cSum.notAssessed}</span> <span class="conf-stat__k">${copy("conf.stat.na")}</span></div>
        <div class="conf-stat conf-stat--total"><span class="conf-stat__n">${cSum.total}</span> <span class="conf-stat__k">${copy("conf.stat.total")}</span></div>
      </div>
    </div>`;
// Link each criterion's standard to the doc that DECLARES the rule. The vendored
// renderer emits the standard as plain text (no href hook), so we post-process its
// output: wrap each known standard's name — anchored on the " · level" that always
// follows it inside .ck-criterion__standard — in a link to the primary spec. Internal
// "Bounded Systems … bar" / "Design-system hygiene" have no external spec, so they
// stay plain (their declaration is this build's own evidence, already linked).
const STANDARD_DOCS = {
  "HTML Living Standard": "https://html.spec.whatwg.org/multipage/",
  "Nu Html Checker": "https://validator.w3.org/nu/",
  "WAI-ARIA 1.2": "https://www.w3.org/TR/wai-aria-1.2/",
  "WCAG 2.2 + APCA": "https://www.w3.org/TR/WCAG22/",
  "WCAG 2.2": "https://www.w3.org/TR/WCAG22/",
  "ARIA/WCAG (machine heuristic)": "https://www.w3.org/WAI/standards-guidelines/wcag/",
  "axe-core": "https://github.com/dequelabs/axe-core",
  "OWASP ASVS 5.0.0": "https://owasp.org/www-project-application-security-verification-standard/",
  "RFC 6797 / hstspreload.org": "https://www.rfc-editor.org/rfc/rfc6797",
  "Core Web Vitals": "https://web.dev/articles/vitals",
  "Baseline": "https://web.dev/baseline/",
  "CommonMark": "https://spec.commonmark.org/",
  "JSON-LD 1.1 / SHACL": "https://www.w3.org/TR/json-ld11/",
  "OpenAPI 3.2 / JSON Schema 2020-12": "https://spec.openapis.org/oas/latest.html",
  "RFC 4287": "https://www.rfc-editor.org/rfc/rfc4287",
  "llms.txt convention": "https://llmstxt.org/",
  "Search-engine technical guidelines / RFC 9309": "https://www.rfc-editor.org/rfc/rfc9309",
  "IPFS / CIDv1": "https://docs.ipfs.tech/concepts/content-addressing/",
  "OpenSSF Scorecard": "https://github.com/ossf/scorecard",
  "RFC 9110": "https://www.rfc-editor.org/rfc/rfc9110",
  "RFC 9530": "https://www.rfc-editor.org/rfc/rfc9530",
  "Reproducible Builds": "https://reproducible-builds.org/",
  "SLSA / in-toto": "https://slsa.dev/spec/",
  "SLSA": "https://slsa.dev/",
  "SPDX": "https://spdx.dev/",
  "W3C COGA Making Content Usable — Objective 5": "https://www.w3.org/TR/coga-usable/",
  "W3C COGA (derived)": "https://www.w3.org/WAI/cognitive/",
  "W3C COGA": "https://www.w3.org/WAI/cognitive/",
};
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const linkifyStandards = (html) => {
  // Longest names first so a short name ("WCAG 2.2") can't pre-empt a longer one
  // ("WCAG 2.2 + APCA"); the trailing " &middot;" anchors each match to the whole name.
  for (const nm of Object.keys(STANDARD_DOCS).sort((a, b) => b.length - a.length)) {
    const re = new RegExp(`(<span class="ck-criterion__standard">)${reEsc(esc(nm))}( &middot;)`, "g");
    html = html.replace(re, `$1<a class="ck-std no-link-icon" href="${STANDARD_DOCS[nm]}">${esc(nm)}</a>$2`);
  }
  return html;
};
const confBody = linkifyStandards(renderConformanceReport(confReport, { evidenceHref: confEvidenceHref, evidenceLabel: (c, href) => evidenceLabelFor(href) }));
const conformanceHtml = `<!doctype html>
<html lang="en">
<head>
${head({ title: `${copy("conf.title")} — ${name}`, description: copy("head.conformance.desc"), path: "/conformance", mdAlt: "/conformance.md" })}
</head>
<body>
  <div class="wrap">
  <main>
    <article class="doc">
    <header class="intro">
      <p class="bs-text-label eyebrow"><a href="/">&larr;&nbsp;${copy("nav.home")}</a></p>
      <h1>${copy("conf.title")}</h1>
      <p class="lead">${copy("conf.lede")}</p>
      <p class="conf-machine"><a href="/api/v1/conformance.json">${copy("conf.machine")}</a> &middot; <a href="/provenance">${copy("conf.provenance")}</a></p>
    </header>
    ${confOverview}
    ${confBody}
    </article>
  </main>

    ${siteFooter()}
  </div>
</body>
</html>
`;
await writeHtml("conformance.html", conformanceHtml);

// Markdown twin of /conformance — the full projection (claim + per-area criteria with
// status) in clean prose. The most analysis-friendly form of the report for AI readers,
// a deterministic function of the same confReport the HTML renders from.
const confMark = (s) => ({ met: "✓ met", unmet: "✗ unmet" })[s] ?? "— not-assessed";
const confAreas = [...new Set(confReport.results.map((r) => r.area))];
const conformanceMd = `# ${copy("conf.title")} — ${name}

> ${copy("conf.lede")}

**Claim:** ${confReport.claim}

**Summary:** ${confReport.summary.met} met · ${confReport.summary.unmet} unmet · ${confReport.summary.notAssessed} not-assessed · ${confReport.summary.total} total.

Machine-readable: [/api/v1/conformance.json](${SITE}/api/v1/conformance.json) · signed chain: [/provenance](${SITE}/provenance.md)

${confAreas.map((area) => `## ${area}\n${confReport.results.filter((r) => r.area === area).map((r) => {
  const href = confEvidenceHref(r);
  const evidence = href ? ` — [${evidenceLabelFor(href)}](${href.startsWith("/") ? SITE + href : href})` : "";
  return `- **${r.label}** (\`${r.id}\`) — ${confMark(r.status)}${r.required ? "" : " _(recommended)_"}${r.detail ? `: ${r.detail}` : ""}${evidence}`;
}).join("\n")}`).join("\n\n")}
`;
await writeFile(join(dist, "conformance.md"), conformanceMd);

// Standalone pages without a parent are listed on /toolchain (their children are reached
// through them), so every page is a click from "/" (scripts/reachability-gate.mjs).
const topPages = pages.filter((p) => !p.meta.parent);
const pageListHtml = `<ul class="colophon__list">
        ${topPages.map((p) => `<li><a href="${esc(p.meta.path)}"><span class="colophon__name">${esc(p.meta.title)}</span><span class="colophon__role">${esc(p.meta.description)}</span></a></li>`).join("\n        ")}
      </ul>`;

// ---- /toolchain (was /colophon, site#263) — "built with", moved off the homepage --
// Was a homepage-only section; every page's shared footer now links here instead of
// requiring a scroll to the bottom of "/" to find it.
// JSON-LD (site#263): a CollectionPage whose mainEntity is the ordered list of tools.
// schema.org has no colophon type; the tools are software. A plain two-segment GitHub
// URL is a repository (SoftwareSourceCode); anything else, such as the container
// package, is a SoftwareApplication. Gated by contract/jsonld.shapes.ttl.
const isRepoUrl = (u) => /^https:\/\/github\.com\/[^/]+\/[^/]+\/?$/.test(u);
const toolchainLd = {
  "@context": "https://schema.org", "@type": "CollectionPage",
  name: `${copy("colophon.title")} — ${name}`,
  description: copy("head.colophon.desc"),
  url: `${SITE}/toolchain`,
  inLanguage: "en",
  // The site itself, linked to each tool by isBasedOn (schema.org's "derived from").
  // softwareRequirements would need the site to be a SoftwareApplication, which it is not.
  // Each tool's @id is its url, so these references and the list items are one node.
  isPartOf: {
    "@type": "WebSite", name, url: SITE,
    isBasedOn: (profile.colophon || []).map((c) => ({ "@id": c.href })),
  },
  mainEntity: {
    "@type": "ItemList",
    itemListElement: (profile.colophon || []).map((c, i) => ({
      "@type": "ListItem", position: i + 1,
      item: { "@id": c.href, "@type": isRepoUrl(c.href) ? "SoftwareSourceCode" : "SoftwareApplication", name: c.name, ...(c.role ? { description: c.role } : {}), url: c.href },
    })),
  },
};
const colophonHtml = `<!doctype html>
<html lang="en">
<head>
${head({ title: `${copy("colophon.title")} — ${name}`, description: copy("head.colophon.desc"), path: "/toolchain", mdAlt: "/toolchain.md" })}
  <script type="application/ld+json">${JSON.stringify(toolchainLd).replace(/</g, "\\u003c")}</script>
</head>
<body>
  <div class="wrap">
  <main>
    <article class="doc">
    <header class="intro">
      <p class="bs-text-label eyebrow"><a href="/">&larr;&nbsp;${copy("nav.home")}</a></p>
      <h1>${copy("colophon.title")}</h1>
      <p class="lead">${copy("colophon.lede")}</p>
    </header>
    <section class="colophon">
      <h2>${copy("colophon.eyebrow")}</h2>
      ${colophonListHtml}
    </section>
    <section class="colophon">
      <h2>${copy("llms.machine")}</h2>
      ${machineListHtml}
    </section>
    ${topPages.length ? `<section class="colophon">
      <h2>${copy("colophon.pages")}</h2>
      ${pageListHtml}
    </section>` : ""}
    </article>
  </main>

    ${siteFooter()}
  </div>
</body>
</html>
`;
await writeHtml("toolchain.html", colophonHtml);

const colophonMd = `# ${copy("colophon.title")} — ${name}

> ${copy("colophon.lede")}

## ${copy("colophon.eyebrow")}

${profile.colophon.map((c) => `- ${mdLink(c.name, c.href)}${c.role ? ` — ${c.role}` : ""}`).join("\n")}

## ${copy("llms.machine")}

${MACHINE_SURFACES.map(([label, href, atom]) => `- ${mdLink(copy(label), href.startsWith("/") ? SITE + href : href)} — ${copy(atom)}`).join("\n")}
${topPages.length ? `\n## ${copy("colophon.pages")}\n\n${topPages.map((p) => `- ${mdLink(p.meta.title, SITE + p.meta.path)} — ${p.meta.description}`).join("\n")}\n` : ""}`;
await writeFile(join(dist, "toolchain.md"), colophonMd);

// The page was /colophon until site#263. The old paths are live and indexed, so they
// answer 301 to the new ones. Cloudflare's static assets read dist/_redirects; the kit's
// manifest already leaves it out of the served bytes (gen-sitemanifest.mjs).
//
// /favicon.ico is asked for by clients that never read <link rel="icon"> (feed
// readers, link unfurlers, crawlers), and it answered 404. Point it at the icon
// the head already names rather than ship a second copy of the bytes.
await writeFile(join(dist, "_redirects"), "/colophon /toolchain 301\n/colophon.md /toolchain.md 301\n/favicon.ico /brand/favicon-32.png 301\n");

// ---- standalone pages (pages/*.md) at their own paths ------------------------------
const pageReprs = []; // [route, Repr-Digest]
for (const p of pages) {
  const up = p.meta.parent ? pageByPath[p.meta.parent] : null;
  const back = up
    ? `<a href="${esc(up.meta.path)}">&larr;&nbsp;${esc(up.meta.title)}</a>`
    : `<a href="/">&larr;&nbsp;${copy("nav.home")}</a>`;
  const ph = `<!doctype html>
<html lang="en">
<head>
${head({ title: `${p.meta.title} — ${name}`, ogTitle: p.meta.title, description: p.meta.description, path: p.meta.path, mdAlt: `${p.meta.path}.md` })}
</head>
<body>
  <div class="wrap">
  <main>
    <article class="doc">
    <header class="intro">
      <p class="bs-text-label eyebrow">${back}</p>
      <h1>${esc(p.meta.title)}</h1>
      <p class="lead">${esc(p.meta.description)}</p>
      <p class="post__meta">${copy("page.updated")} <time datetime="${esc(p.meta.updated)}">${esc(p.meta.updated)}</time></p>
    </header>
    <div class="post__body">
      ${p.html}
    </div>
    </article>
  </main>

    ${siteFooter()}
  </div>
</body>
</html>
`;
  await mkdir(dirname(join(dist, `${p.meta.path}.html`)), { recursive: true });
  await writeHtml(`${p.meta.path.slice(1)}.html`, ph);
  pageReprs.push([p.meta.path, reprDigest(ph)]);
  const pageMd = `# ${p.meta.title}

> ${p.meta.description}

${copy("page.updated")} ${p.meta.updated}

${p.text}

---
${up ? mdLink(`← ${up.meta.title}`, `${SITE}${up.meta.path}.md`) : mdLink(`← ${copy("nav.home")}`, `${SITE}/index.md`)}
`;
  await writeFile(join(dist, `${p.meta.path}.md`), pageMd);
}

// ---- /archive — the generated index: every public repository, its languages and
// topics, and the pinned set the topic filter narrows. This all used to sit on the
// homepage, under the dossier. It came off for one reason: a repository count and a
// topic cloud measure ACTIVITY, and a personal page that leads with activity argues
// scale where it means to argue judgment — the overlapping topic facets (claude,
// claude-code, agents, ai-agent, ai-agents, llm) read as one body of work counted six
// times. The computation is unchanged and still linked from the home page; only the
// projection moved. Case studies carry the argument; this carries the material.
const archiveHtml = `<!doctype html>
<html lang="en">
<head>
${head({ title: `${copy("corpus.eyebrow")} — ${name}`, description: copy("head.archive.desc"), path: "/archive", mdAlt: "/archive.md" })}
<style>${filterCss}</style>
</head>
<body>
  <div class="wrap">
  <main>
    <article class="doc">
    <header class="mast mast--sub">
      <p class="mast__name"><a href="/">&larr;&nbsp;${esc(name)}</a></p>
      <p class="mast__role">${copy("corpus.eyebrow")}</p>
      <p class="mast__year bs-text-label">${date}</p>
    </header>

    <section class="statement">
      <h1>${copy("corpus.eyebrow")}</h1>
      <p class="deck">${copy("archive.lede")}</p>
    </section>

    <section class="corpus">
      <h2 class="bs-text-label eyebrow">${copy("archive.figures.eyebrow")}</h2>
      <div class="corpus__body">
      <div class="figures">
        <a class="fig" href="${ghQuery("")}"><span class="fig__n">${stats.publicSources ?? stats.public}</span><span class="fig__k">${copy("corpus.fig.public")}</span></a>
        ${orgCount != null ? `<a class="fig" href="${ghOwner("bounded-systems")}"><span class="fig__n">${orgCount}</span><span class="fig__k">${copy("corpus.fig.org")}</span></a>` : ""}
        <div class="fig"><span class="fig__n">${stats.languages.length}</span><span class="fig__k">${copy("corpus.fig.languages")}</span></div>
      </div>
      <div class="bars">
        ${langBars}
      </div>
      ${langMore}
      <p class="chips__hint">${copy("corpus.chips.hint")}</p>
      <div class="chips">
        ${topicChips}
      </div>
      <p class="corpus__src">
        ${copy("corpus.source.computed")} <a href="https://github.com/bdelanghe">github.com/bdelanghe</a>
        &middot; <a href="/interests">${copy("corpus.source.starred")}</a>
        &middot; ${copy("corpus.source.topics")} <a href="https://github.com/bdelanghe/synoptic-github">synoptic-github</a>
      </p>
      </div>
    </section>

    <section class="work">
      <h2 class="bs-text-label eyebrow">${copy("archive.list.eyebrow")}</h2>
      ${filterAnchors}
      ${workList}
    </section>
    </article>
  </main>

    ${siteFooter()}
  </div>
  ${FILTER_SCRIPT}
</body>
</html>
`;
await writeHtml("archive.html", archiveHtml);

const archiveMd = `# ${copy("corpus.eyebrow")} — ${name}

> ${copy("archive.lede")}

## ${copy("archive.figures.eyebrow")}

${copy("corpus.fig.public")}: ${stats.publicSources ?? stats.public}${orgCount != null ? ` · ${copy("corpus.fig.org")}: ${orgCount}` : ""} · ${copy("corpus.fig.languages")}: ${stats.languages.length}

${stats.languages.map((l) => `- ${l.name}: ${l.count}`).join("\n")}

## ${copy("archive.list.eyebrow")}

${highlights.map((h) => `- ${mdLink(h.name, h.url)}${h.language ? ` — ${h.language}` : ""}: ${h.description}${h.topics?.length ? ` (${h.topics.join(", ")})` : ""}`).join("\n")}

${copy("corpus.source.computed")} ${mdLink("github.com/bdelanghe", "https://github.com/bdelanghe")} · ${mdLink(copy("corpus.source.starred"), "/interests")}
`;
await writeFile(join(dist, "archive.md"), archiveMd);

// ---- /interests — the interest graph: what I FOLLOW (starred), not what I built.
// Same record→filter interface as the homepage, computed over stars via filterFor.
// When the star data hasn't been fetched yet (no token on the last refresh) the
// page renders an honest pending state rather than fabricating a list.
const interests = site.interests;
const ghStars = (q) => `https://github.com/bdelanghe?tab=stars${q ? `&q=${encodeURIComponent(q)}` : ""}`;
const fmtStars = (n) => n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, "")}k` : `${n}`;

let interestsBody, interestsStyle = "", interestsScript = "";
if (interests?.items?.length) {
  const iChips = interests.topics.slice(0, 16);
  const iFilter = filterFor(iChips, interests.items);
  const iMax = Math.max(...interests.languages.map((l) => l.count), 1);
  const iBar = (l) => `<div class="bar">${l.name === "other"
      ? `<span class="bar__k">${esc(l.name)}</span>`
      : `<a class="bar__k" href="${ghStars(`language:"${l.name}"`)}" aria-label="${
        esc(`${l.name} — ${l.count} starred ${l.count === 1 ? "repository" : "repositories"}`)
      }">${esc(l.name)}</a>`}` +
    `<span class="bar__track"><span class="bar__fill w-${Math.round((l.count / iMax) * 100)}"></span></span>` +
    `<span class="bar__n">${l.count}</span></div>`;
  const iBars = interests.languages.slice(0, 6).map(iBar).join("\n        ");
  const iRest = interests.languages.slice(6);
  const iMore = iRest.length ? `<details class="langmore">
        <summary class="langmore__sum no-link-icon">${iRest.length} ${copy("corpus.langs.more")}</summary>
        <div class="bars bars--more">
        ${iRest.map(iBar).join("\n        ")}
        </div>
      </details>` : "";
  const iCard = (h) => `<li class="proj" data-tags="${dataTags(h)}">
          <section class="proj__top"><h3 class="proj__name"><a href="${esc(h.url)}">${esc(h.name)}</a></h3>${h.stars ? `<span class="proj__stars">&#9733;&nbsp;${fmtStars(h.stars)}</span>` : ""}${h.language ? ` <span class="proj__lang">${esc(h.language)}</span>` : ""}</section>
          ${h.description ? `<p class="proj__desc">${esc(h.description)}</p>` : ""}
          <section class="proj__meta"><span class="proj__full">${esc(h.fullName)}</span> ${tagLinks(h)}</section>
        </li>`;
  interestsStyle = `<style>${iFilter.css}</style>`;
  interestsScript = FILTER_SCRIPT;
  interestsBody = `<section class="corpus">
      <div class="figures">
        <a class="fig" href="${ghStars("")}"><span class="fig__n">${interests.count}</span><span class="fig__k">${copy("interests.fig.count")}</span></a>
        <div class="fig"><span class="fig__n">${interests.languages.length}</span><span class="fig__k">${copy("interests.fig.languages")}</span></div>
        <div class="fig"><span class="fig__n">${interests.topics.length}</span><span class="fig__k">${copy("interests.fig.topics")}</span></div>
      </div>
      <div class="bars">
        ${iBars}
      </div>
      ${iMore}
      <p class="chips__hint">${copy("interests.chips.hint")}</p>
      <div class="chips">
        ${iFilter.chips}
      </div>
    </section>
    <section class="work">
      <h2 class="bs-text-label eyebrow">${copy("interests.list.eyebrow")}</h2>
      ${iFilter.anchors}
      <ul class="projects">
        ${interests.items.map(iCard).join("\n        ")}
        ${iFilter.emptyTopics.map((t) => `<li class="proj-empty" data-empty="${slug(t)}">${copy("interests.empty")} <a href="${ghStars(t)}">${copy("interests.empty.browse")}</a></li>`).join("\n        ")}
      </ul>
    </section>`;
} else {
  // Pending state — no star data fetched yet. Keep the SAME section skeleton (the
  // "Following" <h2>, the same internal links) so the committed structure-audit
  // baseline covers both shapes: the page can flip pending→full on the next
  // refresh without going stale.
  interestsBody = `<section class="corpus">
      <p class="lead">${copy("interests.pending")}</p>
    </section>
    <section class="work">
      <h2 class="bs-text-label eyebrow">${copy("interests.list.eyebrow")}</h2>
      <p class="corpus__src">${copy("interests.source")} <a href="${ghStars("")}">${copy("interests.source.stars")}</a></p>
    </section>`;
}

const interestsHtml = `<!doctype html>
<html lang="en">
<head>
${head({ title: `${copy("interests.title")} — ${name}`, description: copy("head.interests.desc"), path: "/interests", mdAlt: "/interests.md" })}
${interestsStyle}
</head>
<body>
  <div class="wrap">
  <main>
    <article class="doc">
    <header class="intro">
      <p class="bs-text-label eyebrow"><a href="/">&larr;&nbsp;${copy("nav.home")}</a></p>
      <h1>${copy("interests.title")}</h1>
      <p class="lead">${copy("interests.lede")}</p>
    </header>
    ${interestsBody}
    </article>
  </main>

    ${siteFooter()}
  </div>
  ${interestsScript}
</body>
</html>
`;
await writeHtml("interests.html", interestsHtml);

const interestsMd = `# ${copy("interests.title")} — ${name}

> ${copy("interests.lede")}

## ${copy("interests.list.eyebrow")}

${interests?.items?.length
    ? `${copy("interests.fig.count")}: ${interests.count} · ${copy("interests.fig.languages")}: ${interests.languages.length} · ${copy("interests.fig.topics")}: ${interests.topics.length}

${interests.items.map((h) => `- [${h.name}](${h.url})${h.language ? ` — ${h.language}` : ""}${h.description ? `: ${h.description}` : ""}${h.topics?.length ? ` (${h.topics.join(", ")})` : ""}`).join("\n")}`
    : `${copy("interests.pending")}\n\n${copy("interests.source")} [${copy("interests.source.stars")}](${ghStars("")}).`}
`;
await writeFile(join(dist, "interests.md"), interestsMd);

// Response headers (Cloudflare _headers). HTML routes have no ETag on html_handling
// routes, so without a positive max-age they re-fetch on every load — give them a
// short cache + stale-while-revalidate window. Fingerprinted CSS and the fingerprinted
// fonts it loads are immutable (the URL changes when content changes). Fonts were on
// the ETag default until site#287, and a 304 on a preloaded font is still a round trip
// on the critical path, once per face on every navigation. Other assets keep the platform
// default and revalidate via their ETag. Rules are per-route (not a blanket /*) so no
// asset matches two Cache-Control rules — Cloudflare _headers MERGES overlapping
// rules, which would emit a malformed double Cache-Control. Plus UTF-8 on text
// assets (Cloudflare otherwise sends text/plain with no charset → Latin-1 mojibake).
const htmlRoutes = ["/", "/resume", "/archive", "/blog", "/provenance", "/conformance", "/toolchain", "/interests", ...posts.map(postUrl), ...pages.map((p) => p.meta.path)];
// RFC 9530 Repr-Digest per canonical doc, computed over the exact bytes written above
// (self-contained — not the later site.sha256). Scoped to the canonical documents, not
// fingerprinted assets. Every canonical document carries one; /provenance is the ONE
// deliberate omission: gen-attestation.mjs stamps @@COMMIT@@/@@DATE@@ into
// provenance.html AFTER this build, so a build-time digest would not match the
// served bytes. The digest is added in the SAME rule block as Cache-Control
// (Cloudflare _headers merges overlapping rules — one block per route avoids duplication).
const reprByRoute = {
  "/": reprDigest(html),
  "/resume": reprDigest(resumeHtml),
  "/archive": reprDigest(archiveHtml),
  "/blog": reprDigest(blogHtml),
  "/conformance": reprDigest(conformanceHtml),
  "/toolchain": reprDigest(colophonHtml),
  "/interests": reprDigest(interestsHtml),
  ...Object.fromEntries(postReprs),
  ...Object.fromEntries(pageReprs),
  "/feed.xml": reprDigest(atom),
  "/feed.json": reprDigest(jsonFeedStr),
};
const reprLine = (r) => (reprByRoute[r] ? `\n  Repr-Digest: ${reprByRoute[r]}` : "");
// Explicit Markdown routes, not the kit's default `/*.md` wildcard: a wildcard
// Content-Type rule matches by PATH PATTERN, not by whether a file actually exists —
// requesting a nonexistent/mistyped .md path (e.g. the bare "/.md" someone might try,
// following the same "path + .md" convention every other page uses) falls through to
// the 404 page, but Cloudflare still applies the wildcard's "Content-Type:
// text/markdown" to that response, mislabeling real HTML content. An explicit route
// list only ever matches the .md siblings that are genuinely written below.
const mdRoutes = ["/.md", "/index.md", "/resume.md", "/archive.md", "/blog.md", "/provenance.md", "/conformance.md", "/toolchain.md", "/interests.md", ...posts.map((p) => `${postUrl(p)}.md`), ...pages.map((p) => `${p.meta.path}.md`)];
// Security headers, sitewide. A separate /* block carrying ONLY these: Cloudflare
// merges overlapping _headers rules, which is why the cache/content-type rules below are
// per-route — but merging is harmless when the blocks set disjoint header names, and it
// is the only way to cover every response including the sidecar artifacts.
//
// NOT set here, deliberately:
//   Content-Security-Policy — pages carry inline <script>s (the provenance freshness
//     probe; until site#289, an email de-obfuscator too) and inline style="" attributes on
//     the language bars. Hashes cover the scripts, but a style ATTRIBUTE cannot be
//     hashed — it needs 'unsafe-hashes', and ld+json's treatment under script-src still
//     varies. A CSP shipped without testing against the live edge is a broken page, so
//     it is follow-up work with a real test, not a line added on faith.
//   HSTS `preload` — the token advertises consent to the browser preload list, which
//     includes every subdomain and is slow and painful to leave. max-age and
//     includeSubDomains are set; joining the list is a decision, not a default, so
//     Lighthouse's HSTS audit stays partially unmet on purpose.
const securityHeaders = `/*
  Strict-Transport-Security: max-age=63072000; includeSubDomains
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Resource-Policy: same-origin
`;
await writeFile(join(dist, "_headers"),
  securityHeaders +
  htmlRoutes.map((r) => `${r}\n  Cache-Control: public, max-age=600, stale-while-revalidate=3600${reprLine(r)}`).join("\n") +
  `\n/feed.xml\n  Repr-Digest: ${reprByRoute["/feed.xml"]}\n` +
  `/feed.json\n  Repr-Digest: ${reprByRoute["/feed.json"]}\n` +
  `/styles.*.css\n  Cache-Control: public, max-age=31536000, immutable\n` +
  `/brand/css/*.css\n  Cache-Control: public, max-age=31536000, immutable\n` +
  `/brand/tokens/*.css\n  Cache-Control: public, max-age=31536000, immutable\n` +
  `/brand/css/fonts/*.woff2\n  Cache-Control: public, max-age=31536000, immutable\n` +
  `/*.txt\n  Content-Type: text/plain; charset=utf-8\n` +
  `/*.pub\n  Content-Type: text/plain; charset=utf-8\n` +
  mdRoutes.map((r) => `${r}\n  Content-Type: text/markdown; charset=utf-8`).join("\n") + "\n" +
  `/site.webmanifest\n  Content-Type: application/manifest+json; charset=utf-8\n`);
// robots.txt — the crawl policy is AUTHORED HERE, in the signed build, not in a CDN
// dashboard (#259). Cloudflare's "Managed robots.txt" prepends its own block at the
// edge, which puts an express reservation of rights on the wire that is absent from
// the source, invisible to review, and outside site.sha256 — so it stays OFF and this
// file says what we mean. verify-site's `cloudflare-managed-robots` strip rule then
// has nothing to strip, and robots.txt verifies byte-exact like every other file.
//
// Nothing is Disallowed on purpose: /llms.txt and the .md sibling of every page exist
// to be read by agents, and four gates defend that surface. What the signal refuses is
// TRAINING on this content, not reading it — blocking the readers would contradict the
// thing the rest of the build invests in.
const robotsTxt = `# Content Signals — how automated consumers may use this site.
#   search:   building a search index and returning links/excerpts.
#   ai-train: training or fine-tuning a model on this content.
#   use:      how an AI system may consume it (immediate | reference | full).
#
# ANY RESTRICTIONS EXPRESSED VIA CONTENT SIGNALS ARE EXPRESS RESERVATIONS OF RIGHTS
# UNDER ARTICLE 4 OF THE EUROPEAN UNION DIRECTIVE 2019/790 ON COPYRIGHT AND RELATED
# RIGHTS IN THE DIGITAL SINGLE MARKET.

User-agent: *
Content-Signal: search=yes,ai-train=no,use=reference
Allow: /

Sitemap: ${SITE}/sitemap.xml
`;
await writeFile(join(dist, "robots.txt"), robotsTxt);
// Each URL's <lastmod> is that page's own date (site#290). It used to be the corpus
// ingest date on every URL, which told crawlers that two unchanged posts were edited
// on the day the corpus was last fetched.
//   /blog/<slug>             the post's frontmatter date (posts have no "updated")
//   /blog                    its newest post's date (the index changes when one lands)
//   pages/ (e.g. /tatami)    the page's required "updated" frontmatter
//   /, /archive, /interests  the corpus ingest date: their content is the corpus
// /resume, /provenance, /conformance and /toolchain have no date of their own in
// source, so they get no <lastmod>. The field is optional, and a borrowed date would
// claim a change that never happened. The build is pure (no git, no clock), so "the
// day this page's digest last changed" is not something it can know.
const day = (d) => iso(d).slice(0, 10);
const lastmod = {
  "/": date, "/archive": date, "/interests": date,
  ...(posts.length ? { "/blog": day(posts[0].meta.date) } : {}),
  ...Object.fromEntries(posts.map((p) => [postUrl(p), day(p.meta.date)])),
  ...Object.fromEntries(pages.map((p) => [p.meta.path, day(p.meta.updated)])),
};
await writeFile(join(dist, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  htmlRoutes.map((p) => `  <url><loc>${SITE}${p}</loc>${lastmod[p] ? `<lastmod>${lastmod[p]}</lastmod>` : ""}</url>`).join("\n") +
  `\n</urlset>\n`);

console.log(`✓ built dist/  — ${highlights.length} highlights, ${stats.languages.length} languages, +meta/llms.txt/sitemap`);
