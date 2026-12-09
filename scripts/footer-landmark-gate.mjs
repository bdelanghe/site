#!/usr/bin/env node
// footer-landmark gate — is the site footer a landmark a screen reader can jump to?
//
// A STATIC check over the built HTML (linkedom, no browser). NOT AT-user testing.
//
// WHY IT EXISTS. Until site#327 the site footer sat INSIDE <main> on every page. A
// <footer> only maps to the contentinfo landmark when it is scoped to <body>; nested
// in main, article, aside, nav or section it is a plain generic element (HTML-AAM,
// "footer"). So no page had a footer landmark, and landmark navigation could not
// reach the footer at all.
//
// The vendored a11y-heuristic-gate never saw it. Its landmark count is
// `document.querySelectorAll("footer:not([role])").length` — ANY <footer> tag,
// wherever it sits. That gate is vendored from the conformance kit and is not patched
// here (vendor/ is content-addressed; the fix belongs upstream). This is the local
// check that holds the line until the kit's own count is correct.
//
// THE RULE, per built page:
//   1. exactly one contentinfo landmark — a <footer> with no role that has no
//      article/aside/main/nav/section ancestor (by tag or by role), or an element
//      with role="contentinfo";
//   2. it is not inside <main>;
//   3. a site footer (footer.foot) is never one of the nested, non-landmark kind.
// A <footer> inside an <article> is legitimate (it is that article's footer) and is
// left alone; it just does not count as the page's landmark.
//
// Pages that carry no site footer ON PURPOSE are listed in NO_FOOTER with the
// reason. A page missing from that list with no landmark fails.
//
//   node scripts/footer-landmark-gate.mjs [distDir]
import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { parseHTML } from "linkedom";

const dist = process.argv[2] ?? "dist";

// /resume prints as the résumé PDF, so it carries no site chrome (see the résumé
// template in build.mjs).
// 404.html is a static template at the repo root, copied into dist with only its
// stylesheet links rewritten; it has never carried the site footer.
const NO_FOOTER = new Map([
  ["resume.html", "prints as the résumé; no site chrome on purpose"],
  ["404.html", "static not-found template; carries no site chrome"],
]);

// Content that scopes a <footer> away from <body> (HTML-AAM), by tag and by the
// equivalent explicit role.
const SCOPING_TAGS = new Set(["ARTICLE", "ASIDE", "MAIN", "NAV", "SECTION"]);
const SCOPING_ROLES = new Set(["article", "complementary", "main", "navigation", "region"]);
const roleOf = (el) => (el.getAttribute("role") || "").trim().toLowerCase().split(/\s+/)[0] || "";
const scopedBy = (el) => {
  for (let n = el.parentElement; n; n = n.parentElement) {
    if (SCOPING_TAGS.has(n.tagName) || SCOPING_ROLES.has(roleOf(n))) return n;
  }
  return null;
};
const insideMain = (el) => {
  for (let n = el.parentElement; n; n = n.parentElement) {
    if (n.tagName === "MAIN" || roleOf(n) === "main") return true;
  }
  return false;
};
const describe = (el) => `<${el.tagName.toLowerCase()}${el.getAttribute("class") ? ` class="${el.getAttribute("class")}"` : ""}>`;

export function checkFooter(html, page) {
  const { document } = parseHTML(html);
  const problems = [];
  const landmarks = [];
  for (const el of document.querySelectorAll("footer, [role]")) {
    const role = roleOf(el);
    if (role === "contentinfo") landmarks.push(el);
    else if (el.tagName === "FOOTER" && !role && !scopedBy(el)) landmarks.push(el);
  }
  for (const el of landmarks) {
    if (insideMain(el)) problems.push(`${page}: the contentinfo landmark ${describe(el)} is inside <main>`);
  }
  for (const el of document.querySelectorAll("footer.foot")) {
    const by = scopedBy(el);
    if (by && roleOf(el) !== "contentinfo") {
      problems.push(`${page}: the site footer is nested in ${describe(by)}, so it is NOT a contentinfo landmark — move it out, as a sibling of <main>`);
    }
  }
  if (NO_FOOTER.has(page)) {
    if (landmarks.length) problems.push(`${page}: listed in NO_FOOTER (${NO_FOOTER.get(page)}) but has ${landmarks.length} contentinfo landmark(s) — update the list`);
  } else if (landmarks.length === 0) {
    const nested = document.querySelectorAll("footer").length;
    problems.push(`${page}: no contentinfo landmark${nested ? ` (${nested} <footer> tag(s) exist, all nested in sectioning content, so none is a landmark)` : ""}`);
  } else if (landmarks.length > 1) {
    problems.push(`${page}: ${landmarks.length} contentinfo landmarks — a page gets one`);
  }
  return { page, landmarks: landmarks.length, problems };
}

async function walk(dir, base = dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const abs = join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(abs, base));
    else if (e.name.endsWith(".html")) out.push(relative(base, abs).replace(/\\/g, "/"));
  }
  return out;
}

async function main() {
  // Self-test first: the gate must reject the exact shape it exists for, or a green
  // run means nothing. These are the pre-#327 and post-#327 layouts.
  const nested = checkFooter(`<html lang="en"><body><div class="wrap"><main><article>x</article><footer class="foot">f</footer></main></div></body></html>`, "selftest-nested.html");
  const sibling = checkFooter(`<html lang="en"><body><div class="wrap"><main><article>x<footer>article footer</footer></article></main><footer class="foot">f</footer></div></body></html>`, "selftest-sibling.html");
  // An explicit role does not rescue a landmark placed inside main, and two is one too many.
  const roleInMain = checkFooter(`<html lang="en"><body><main><div role="contentinfo">f</div></main></body></html>`, "selftest-role-in-main.html");
  const two = checkFooter(`<html lang="en"><body><main>x</main><footer>a</footer><footer>b</footer></body></html>`, "selftest-two.html");
  if (nested.problems.length === 0 || sibling.problems.length !== 0 || roleInMain.problems.length === 0 || two.problems.length === 0) {
    console.error("✗ footer-landmark-gate: self-test failed — the gate no longer tells a nested footer from a landmark.");
    console.error(`  nested: ${JSON.stringify(nested.problems)}\n  sibling: ${JSON.stringify(sibling.problems)}`);
    console.error(`  role in main: ${JSON.stringify(roleInMain.problems)}\n  two: ${JSON.stringify(two.problems)}`);
    process.exit(2);
  }

  const pages = (await walk(dist)).sort();
  if (!pages.length) { console.error(`✗ footer-landmark-gate: no .html under ${dist} — build first.`); process.exit(2); }
  const problems = [];
  for (const page of pages) {
    const r = checkFooter(await readFile(join(dist, page), "utf8"), page);
    console.log(`  ${r.problems.length ? "✗" : "✓"} ${page}${NO_FOOTER.has(page) ? " — no site footer, on purpose" : ""}`);
    problems.push(...r.problems);
  }
  if (problems.length) {
    for (const p of problems) console.error(`    ${p}`);
    console.error(`\n✗ footer-landmark-gate: ${problems.length} problem(s) across ${pages.length} page(s).`);
    console.error("  Evidence type: static DOM check — NOT AT-user testing.");
    process.exit(1);
  }
  console.log(`\n✓ footer-landmark-gate: ${pages.length} page(s), each with one contentinfo landmark outside <main> (${NO_FOOTER.size} exempt by name).`);
  console.log("  Evidence type: static DOM check — NOT AT-user testing.");
}

// pathToFileURL, not string-building: a path with a space or a non-ASCII character is
// percent-encoded in import.meta.url, and a guard that misses means main() never runs
// and the step is green having checked nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error("✗ footer-landmark-gate: error —", e.stack || e.message); process.exit(1); });
}
