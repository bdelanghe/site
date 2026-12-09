#!/usr/bin/env node
// filter-a11y gate — what happens to a screen reader when a topic chip is chosen.
//
// NOT a screen reader, and NOT AT-user testing. It drives the topic filter on
// /archive and /interests in Chromium and reads back the three things assistive
// technology depends on: where focus is, what text is there, and what state the
// control exposes. It cannot tell you the announcement is pleasant, only that there
// is one and that it is true.
//
// WHY IT EXISTS. The filter is a :target trick: a chip is a link to #f-<topic>, and
// CSS hides the cards that do not carry that topic. The target used to be an EMPTY
// span ahead of the whole record. Sighted, the list narrowed in place. With a screen
// reader, following the chip put the cursor on nothing, a section away from the list,
// and nothing said a filter was on or how much was left. Every gate was green: axe saw
// named links, the static pass saw landmarks and headings. Nothing followed the link.
//
// THE CONTRACT, per filter link (#f-<topic>), checked by following it:
//   1. the target exists, is the :target, and is in the accessibility tree
//      (rendered, not display:none / visibility:hidden / aria-hidden);
//   2. it comes directly before the list it filters — a preceding sibling of
//      ul.projects, nothing but other status lines between them;
//   3. focus is ON it (so it is what gets read, and the next thing is the list);
//   4. its text names the topic and states the count, and the count is TRUE: it
//      equals the number of cards actually left visible;
//   5. every link to the active filter carries aria-current="true", and no other
//      filter link does;
//   6. choosing "all" clears it: every card back, the count says so.
//
// Checks 1–4 are run twice — once normally and once with JavaScript DISABLED —
// because the status line and the focus move are meant to be markup, not script.
// Check 5 is the script's whole job, so it only runs with JavaScript on.
//
//   node scripts/filter-a11y-gate.mjs [distDir]
//
// Requires Chromium (already a devDependency via playwright, used by axe-gate).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { chromium } from "playwright";

const dir = process.argv[2] ?? "dist";
const ROUTES = ["/archive", "/interests"];
const TYPES = {
  ".html": "text/html", ".css": "text/css", ".js": "text/javascript",
  ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png",
  ".ico": "image/x-icon", ".json": "application/json",
};

const srv = createServer(async (req, res) => {
  const u = decodeURIComponent(req.url.split("?")[0]);
  for (const t of [u, u + ".html"]) {
    try {
      const b = await readFile(join(dir, t));
      res.setHeader("content-type", TYPES[extname(t)] ?? "application/octet-stream");
      return res.end(b);
    } catch { /* next */ }
  }
  res.statusCode = 404;
  res.end("404");
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.address().port}`;

// Everything is read in ONE evaluate per state, so the page cannot change between
// two questions about it.
const readState = (id) => {
  const rendered = (el) => {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === "none" || cs.visibility === "hidden" || n.getAttribute("aria-hidden") === "true" || n.hasAttribute("inert")) return false;
    }
    return true;
  };
  const t = document.getElementById(id);
  const list = document.querySelector("ul.projects");
  const out = { exists: !!t, hasList: !!list };
  if (!t || !list) return out;
  out.isTarget = t.matches(":target");
  out.rendered = rendered(t);
  out.focused = document.activeElement === t;
  out.text = (t.textContent || "").replace(/\s+/g, " ").trim();
  // Directly before the list: walk forward over status lines only.
  let n = t.nextElementSibling;
  while (n && n !== list && n.classList.contains("ftgt")) n = n.nextElementSibling;
  out.beforeList = n === list;
  // Other status lines must not be readable at the same time.
  out.otherStatusRendered = [...document.querySelectorAll(".ftgt")].filter((e) => e !== t && rendered(e)).length;
  const cards = [...list.querySelectorAll(":scope > li.proj")];
  out.total = cards.length;
  out.visible = cards.filter(rendered).length;
  out.emptyNotes = [...list.querySelectorAll(":scope > li.proj-empty")].filter(rendered).length;
  const links = [...document.querySelectorAll('a[href^="#f-"]')];
  const mine = links.filter((a) => a.getAttribute("href") === "#" + id);
  out.links = mine.length;
  out.currentOnMine = mine.filter((a) => a.getAttribute("aria-current") === "true").length;
  out.currentElsewhere = links.filter((a) => a.getAttribute("href") !== "#" + id && a.hasAttribute("aria-current")).length;
  // The chip's own visible label, to check the status line names the same topic.
  const chip = mine.find((a) => a.classList.contains("chip")) || mine[0];
  out.label = chip ? [...chip.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join("").trim() : "";
  // The sighted half of "which chip is active": the active chip must not look like an
  // inactive one. This is pure CSS (.doc:has(#f-x:target)), so it is read with JS off too.
  const activeChip = mine.find((a) => a.classList.contains("chip") && !a.classList.contains("chip--all"));
  const otherChip = links.find((a) => a.classList.contains("chip") && !a.classList.contains("chip--all") && !mine.includes(a));
  if (activeChip && otherChip) {
    out.chipBg = getComputedStyle(activeChip).backgroundColor;
    out.otherChipBg = getComputedStyle(otherChip).backgroundColor;
  }
  return out;
};

// Poll (through evaluate, which works with JavaScript disabled too) until focus is on
// the status line and, with JS on, the script has marked the active links.
const settle = async (page, id, js) => {
  for (let i = 0; i < 40; i++) {
    const ok = await page.evaluate(([id, js]) => {
      if (document.activeElement?.id !== id) return false;
      if (!js) return true;
      const mine = document.querySelectorAll(`a[href="#${id}"]`);
      return mine.length === 0 || [...mine].every((a) => a.getAttribute("aria-current") === "true");
    }, [id, js]);
    if (ok) return;
    await page.waitForTimeout(25);
  }
};

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const problems = [];
let followed = 0;

for (const js of [true, false]) {
  const ctx = await browser.newContext({ javaScriptEnabled: js });
  for (const route of ROUTES) {
    const where = `${route} [JS ${js ? "on" : "off"}]`;
    const bad = (id, msg) => problems.push(`${where} #${id}: ${msg}`);
    const page = await ctx.newPage();
    const res = await page.goto(base + route, { waitUntil: "load" });
    if (!res || res.status() !== 200) { problems.push(`${where}: did not load (${res?.status()})`); await page.close(); continue; }

    // The filter ids, from the links a person can actually follow. With JS off,
    // page.evaluate still works (it runs in the debugger's world, not the page's).
    const ids = await page.evaluate(() =>
      [...new Set([...document.querySelectorAll('a[href^="#f-"]')].map((a) => a.getAttribute("href").slice(1)))]);
    if (!ids.includes("f-all") || ids.length < 2) {
      // /interests renders a pending state with no filter when star data is absent.
      // That is a legitimate build, but it must not let this gate pass vacuously on BOTH pages.
      console.log(`  · ${where}: no topic filter on this page (${ids.length} filter link target(s))`);
      await page.close();
      continue;
    }
    const before = await page.evaluate(readState, "f-all");
    if (before.otherStatusRendered || before.rendered) bad("f-all", "a status line is readable before any filter is chosen");
    if (before.currentOnMine || before.currentElsewhere) bad("f-all", "aria-current is set before any filter is chosen");

    for (const id of [...ids.filter((i) => i !== "f-all"), "f-all"]) {
      // Follow the link the way a person does: a same-document navigation to the fragment.
      await page.goto(`${base}${route}#${id}`);
      // hashchange is a queued task; wait for the settled state rather than a fixed
      // sleep, and give up after a second so a real failure is reported below.
      await settle(page, id, js);
      const s = await page.evaluate(readState, id);
      followed++;
      if (!s.exists) { bad(id, "the link points at no element"); continue; }
      if (!s.isTarget) bad(id, "the element is not :target after following the link");
      if (!s.rendered) bad(id, "the status line is not in the accessibility tree (display:none, hidden or aria-hidden)");
      if (!s.beforeList) bad(id, "the status line is not directly before ul.projects");
      if (s.otherStatusRendered) bad(id, `${s.otherStatusRendered} other status line(s) readable at the same time`);
      if (!s.focused) bad(id, "focus is not on the status line");
      const nums = (s.text.match(/\d+/g) || []).map(Number);
      if (id === "f-all") {
        if (s.visible !== s.total) bad(id, `"all" leaves ${s.visible} of ${s.total} cards visible`);
        if (nums.at(-1) !== s.total) bad(id, `status "${s.text}" does not state the total (${s.total})`);
      } else {
        // The last two numbers are "<shown> of <total>". A topic NAME may itself carry digits.
        const [said, of] = nums.slice(-2);
        if (said !== s.visible || of !== s.total) bad(id, `status "${s.text}" but ${s.visible} of ${s.total} cards are visible`);
        if (s.label && !s.text.toLowerCase().includes(s.label.toLowerCase())) bad(id, `status "${s.text}" does not name the topic "${s.label}"`);
        if (s.visible === 0 && s.emptyNotes !== 1) bad(id, `no card matches but ${s.emptyNotes} empty note(s) are shown`);
        if (s.visible > 0 && s.emptyNotes !== 0) bad(id, `${s.emptyNotes} empty note(s) shown beside matching cards`);
      }
      if (s.chipBg && s.chipBg === s.otherChipBg) bad(id, "the active chip looks the same as an inactive one (no accent)");
      if (js) {
        if (s.currentOnMine !== s.links) bad(id, `aria-current="true" on ${s.currentOnMine} of ${s.links} link(s) to the active filter`);
        if (s.currentElsewhere) bad(id, `aria-current left on ${s.currentElsewhere} link(s) to other filters`);
      }
    }

    // 7. The same thing by hand: a real click and a real Enter on a chip (not a URL),
    //    then Back. With JS on, Back to the bare page must not drop focus to <body>.
    const chip = page.locator("a.chip:not(.chip--all):visible").first();
    if (await chip.count()) {
      const id = (await chip.getAttribute("href")).slice(1);
      await page.goto(base + route, { waitUntil: "load" });
      for (const how of ["click", "Enter"]) {
        if (how === "click") await chip.click();
        else { await chip.focus(); await page.keyboard.press("Enter"); }
        await settle(page, id, js);
        const s = await page.evaluate(readState, id);
        if (!s.isTarget || !s.rendered || !s.focused) bad(id, `after ${how} on the chip: target ${s.isTarget}, rendered ${s.rendered}, focused ${s.focused}`);
        await page.goBack();
        await page.waitForTimeout(100);
        const back = await page.evaluate(() => ({
          hash: location.hash,
          lost: !document.activeElement || document.activeElement === document.body,
          statusRendered: [...document.querySelectorAll(".ftgt")].filter((e) => getComputedStyle(e).display !== "none").length,
          current: document.querySelectorAll('a[href^="#f-"][aria-current]').length,
        }));
        if (back.hash) bad(id, `Back after ${how} did not return to the bare page (${back.hash})`);
        if (back.statusRendered) bad(id, `Back after ${how}: a status line is still readable`);
        if (js && back.lost) bad(id, `Back after ${how}: focus dropped to <body>`);
        if (js && back.current) bad(id, `Back after ${how}: aria-current left on ${back.current} link(s)`);
        followed++;
      }
    } else {
      bad("f-all", "no visible topic chip to click");
    }
    console.log(`  ${problems.some((p) => p.startsWith(where)) ? "✗" : "✓"} ${where} — ${ids.length} filter(s) followed`);
    await page.close();
  }
  await ctx.close();
}

await browser.close();
srv.close();

if (!followed) problems.push("no topic filter was found on any page — the gate checked nothing");

if (problems.length) {
  for (const p of problems.slice(0, 40)) console.error(`    ${p}`);
  if (problems.length > 40) console.error(`    (+${problems.length - 40} more)`);
  console.error(
    `\n✗ filter-a11y-gate: ${problems.length} problem(s). Choosing a topic must land focus on a\n` +
      "  status line directly before the list, that names the topic and the true count, and\n" +
      "  the active chip must carry aria-current. See the header of this file.\n" +
      "\n  Evidence type: scripted browser check (Chromium) — NOT AT-user testing.",
  );
  process.exit(1);
}
console.log(
  `\n✓ filter-a11y-gate: ${followed} filter link(s) followed across ${ROUTES.length} page(s), JS on and off —\n` +
    "  focus lands on a status line before the list, with the topic and the true count.\n" +
    "  Evidence type: scripted browser check (Chromium) — NOT AT-user testing.",
);
