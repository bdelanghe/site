import { test } from "node:test";
import assert from "node:assert/strict";
import { scanCss, scanHtml } from "./derivation-check.mjs";

const props = (r) => r.findings.map((f) => `${f.prop}: ${f.value}`);

test("a raw size, face or radius is flagged; a brand token is not", () => {
  const r = scanCss(
    `.a { font-size: 11px; font-family: Inter, sans-serif; border-radius: 4px; }
     .b { font-size: var(--bs-text-label); font-family: var(--bs-font-mono); border-radius: var(--bs-radius-none); }`,
    "t.css",
  );
  assert.deepEqual(props(r), ["font-size: 11px", "font-family: Inter, sans-serif", "border-radius: 4px"]);
  assert.equal(r.findings[0].line, 1);
});

test("color is left to css-token-purity", () => {
  const r = scanCss(`.a { color: #123456; background: rgb(1 2 3); border-color: red; }`, "t.css");
  assert.equal(r.findings.length, 0);
});

test("CSS-wide keywords pass; a token inside clamp() passes", () => {
  const r = scanCss(`.a { font-size: inherit; } .b { font-size: clamp(12px, 2vw, var(--bs-text-h2)); }`, "t.css");
  assert.equal(r.findings.length, 0);
});

test("a site-local custom property counts only if it points at a brand token", () => {
  const r = scanCss(
    `:root { --lab: var(--bs-text-label); --raw: 13px; }
     .a { font-size: var(--lab); } .b { font-size: var(--raw); }`,
    "t.css",
  );
  assert.deepEqual(props(r), ["font-size: var(--raw)"]);
});

test("unowned groups are counted, not flagged", () => {
  const r = scanCss(`.a { padding: 14px; margin: 0; line-height: 1.5; font-weight: 600; letter-spacing: -0.02em; }`, "t.css");
  assert.equal(r.findings.length, 0);
  assert.deepEqual(r.unowned, { space: 1, "line-height": 1, "font-weight": 1, "letter-spacing": 1 });
});

test("selectors, @media preludes, comments and url() are not declarations", () => {
  const r = scanCss(
    `/* font-size: 9px; */ a:hover { color: var(--bs-color-ink); }
     @media (max-width: 600px) { .x { background: url(data:image/svg+xml;font-size:9px) } }`,
    "t.css",
  );
  assert.equal(r.findings.length, 0);
});

test("HTML: inline style attributes and <style> blocks, with line numbers", () => {
  const r = scanHtml(`<html>\n<body style="font-family:system-ui,sans-serif;margin:2rem">\n<style>\n.a{font-size:9px}\n</style>`, "t.html");
  assert.deepEqual(
    r.findings.map((f) => `${f.line} ${f.prop}`),
    ["4 font-size", "2 font-family"],
  );
});
