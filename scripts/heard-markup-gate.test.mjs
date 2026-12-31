// Each case is the shape the page had, which must be red, and the shape it has now.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkHeard } from "./heard-markup-gate.mjs";

const page = (body) => `<!doctype html><html lang="en"><body>${body}</body></html>`;
const freshness = (setup, show) =>
  `<script>var el=document.createElement("p"); el.id="build-freshness"; ${setup} var show=function(t){el.textContent=t;${show}};</script>`;

const cases = [
  ["a résumé entry opens with a heading",
    `<section class="r-job"><p class="r-job__head">Acme 2020</p></section>`,
    `<section class="r-job"><h3 class="r-job__head">Acme 2020</h3></section>`],
  ["a toolchain link holds the name only",
    `<li><a href="/x"><span class="colophon__name">Nix</span><span class="colophon__role">builds it</span></a></li>`,
    `<li><a href="/x"><span class="colophon__name">Nix</span></a> <span class="colophon__role">builds it</span></li>`],
  ["the masthead does not repeat the h1",
    `<header class="mast"><p>Ada</p></header><h1>Ada</h1>`,
    `<header class="mast"><p aria-hidden="true">Ada</p></header><h1>Ada</h1>`],
  ["a back arrow is not in the link's name",
    `<a href="/">&larr;&nbsp;Home</a>`,
    `<a href="/"><span aria-hidden="true">&larr;&nbsp;</span>Home</a>`],
  ["a download arrow is not in the link's name",
    `<a href="/r.pdf">Download&nbsp;&darr;</a>`,
    `<a href="/r.pdf">Download<span aria-hidden="true">&nbsp;&darr;</span></a>`],
  ["a star is named by a word",
    `<span class="proj__stars">&#9733;&nbsp;12</span>`,
    `<span class="proj__stars"><span role="img" aria-label="stars">&#9733;</span>&nbsp;12</span>`],
  ["two links with different targets have different names",
    `<nav class="links"><a href="/org">GitHub</a></nav><footer class="foot"><a href="/me">GitHub</a></footer>`,
    `<nav class="links"><a href="/org" aria-label="GitHub — Acme">GitHub</a></nav><footer class="foot"><a href="/me">GitHub</a></footer>`],
  ["the freshness line is a status region before it has text",
    freshness("", " card.appendChild(el);"),
    freshness(`el.setAttribute("role","status"); card.appendChild(el);`, "")],
];

for (const [name, before, after] of cases) {
  test(name, () => {
    assert.equal(checkHeard(page(before), "before.html").length, 1);
    assert.deepEqual(checkHeard(page(after), "after.html"), []);
  });
}
