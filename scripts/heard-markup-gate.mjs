#!/usr/bin/env node
// heard-markup gate — does the built markup say each thing once, by its own name?
//
// A STATIC check over the built HTML (linkedom, no browser). NOT AT-user testing.
//
// The rules, each for a fault the pages once had:
//   1. every résumé entry (.r-job) opens with a heading, so heading keys can reach it;
//   2. a /toolchain row's link holds the name only, with the description beside it;
//   3. the masthead does not say what the h1 says again;
//   4. an arrow in a link is hidden from its name, and a star has a word for a name;
//   5. a link in .links and a footer link never share a name and differ in target;
//   6. the provenance freshness line is a status region, on the page before its text.
//
//   node scripts/heard-markup-gate.mjs [distDir]
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseHTML } from "linkedom";

const squash = (s) => (s ?? "").replace(/\s+/g, " ").trim();

// The text a screen reader is given: aria-hidden parts left out, aria-label in place of content.
const heard = (node) => {
  if (node.nodeType === 3) return node.textContent;
  if (node.nodeType !== 1 || node.getAttribute("aria-hidden") === "true") return "";
  return node.getAttribute("aria-label") ?? [...node.childNodes].map(heard).join("");
};
const nameOf = (el) => squash(heard(el));

export function checkHeard(html, page) {
  const { document } = parseHTML(html);
  const problems = [];
  const all = (selector) => [...document.querySelectorAll(selector)];

  for (const job of all(".r-job")) {
    if (!/^H[2-6]$/.test(job.firstElementChild?.tagName ?? "")) {
      problems.push(`${page}: résumé entry "${squash(job.firstElementChild?.textContent)}" has no heading`);
    }
  }

  for (const role of all(".colophon__role")) {
    if (role.closest("a")) problems.push(`${page}: the description "${squash(role.textContent).slice(0, 40)}" is inside its link`);
  }

  const h1 = document.querySelector("h1");
  for (const line of all(".mast p")) {
    if (h1 && nameOf(line) && nameOf(line) === nameOf(h1)) problems.push(`${page}: the masthead and the h1 both say "${nameOf(h1)}"`);
  }

  for (const link of all("a")) {
    if (/^[←→↑↓]|[←→↑↓]$/.test(nameOf(link))) problems.push(`${page}: the link "${nameOf(link)}" has an arrow in its name`);
  }
  for (const stars of all(".proj__stars")) {
    if (/★/.test(nameOf(stars))) problems.push(`${page}: "${nameOf(stars)}" has a bare star for a word`);
  }

  for (const link of all(".links a")) {
    const twin = all(".foot a").find((a) => nameOf(a) === nameOf(link) && a.getAttribute("href") !== link.getAttribute("href"));
    if (twin) problems.push(`${page}: two links named "${nameOf(link)}" go to ${link.getAttribute("href")} and ${twin.getAttribute("href")}`);
  }

  for (const script of all("script")) {
    const code = script.textContent;
    if (!code.includes('el.id="build-freshness"')) continue;
    const region = code.indexOf('el.setAttribute("role","status")');
    const placed = code.indexOf("card.appendChild(el)");
    const filled = code.indexOf("el.textContent=");
    if (region < 0 || placed < region || filled < placed) {
      problems.push(`${page}: the freshness line is not a status region placed before its text`);
    }
  }
  return problems;
}

async function main() {
  const dist = process.argv[2] ?? "dist";
  const pages = (await readdir(dist, { recursive: true })).filter((f) => f.endsWith(".html")).sort();
  if (!pages.length) { console.error(`✗ heard-markup-gate: no .html under ${dist} — build first.`); process.exit(2); }
  const problems = [];
  for (const page of pages) problems.push(...checkHeard(await readFile(join(dist, page), "utf8"), page));
  for (const p of problems) console.error(`  ✗ ${p}`);
  if (problems.length) {
    console.error(`\n✗ heard-markup-gate: ${problems.length} problem(s) across ${pages.length} page(s).`);
    process.exit(1);
  }
  console.log(`✓ heard-markup-gate: ${pages.length} page(s). Evidence type: static DOM check — NOT AT-user testing.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
