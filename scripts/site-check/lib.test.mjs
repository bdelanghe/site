// node --test scripts/site-check/*.test.mjs  — the fail-closed helpers behind site-check.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { APCA_SHA256, APCA_AYA_PIN, ayaRecordPin, parseSrgb, compositeBg, sitemapLocs, requirePages, assertNoCiOverrides } from "./lib.mjs";

test("an empty sitemap fails the scan", () => {
  const { locs } = sitemapLocs('<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>');
  assert.equal(locs.length, 0);
  assert.throws(() => requirePages(locs, "https://example.test/sitemap.xml"), /lists no pages/);
});

test("a missing sitemap body (no <loc>) fails the scan", () => {
  assert.throws(() => requirePages(sitemapLocs("").locs, "x"), /lists no pages/);
});

test("a sitemap with pages passes them through", () => {
  const { index, locs } = sitemapLocs("<urlset><url><loc>https://a.test/</loc></url><url><loc> https://a.test/b?x=1&amp;y=2 </loc></url></urlset>");
  assert.equal(index, false);
  assert.deepEqual(requirePages(locs, "x"), ["https://a.test/", "https://a.test/b?x=1&y=2"]);
});

test("sRGB colours parse", () => {
  assert.deepEqual(parseSrgb("rgb(26, 26, 26)"), [26, 26, 26, 1]);
  assert.deepEqual(parseSrgb("rgba(0, 0, 0, 0.5)"), [0, 0, 0, 0.5]);
  assert.deepEqual(parseSrgb("color(srgb 1 0 0.5 / 0.06)"), [255, 0, 127.5, 0.06]);
});

test("a colour outside sRGB fails with its name", () => {
  for (const c of ["oklch(0.7 0.2 30)", "lab(50 40 20)", "color(display-p3 1 0 0)", "color(srgb 1.2 0 0)", "color(srgb -0.1 0 0)"])
    assert.throws(() => parseSrgb(c), (e) => e.message.includes(c) && /outside sRGB/.test(e.message), c);
});

test("a background layer outside sRGB fails, not a guessed score", () => {
  assert.throws(() => compositeBg(["rgba(0, 0, 0, 0)", "oklch(0.9 0.1 90)"]), /oklch\(0\.9 0\.1 90\)/);
});

test("translucent layers composite down to the first opaque one", () => {
  assert.deepEqual(compositeBg(["rgba(0, 0, 0, 0)", "rgb(0, 0, 0)", "rgb(255, 0, 0)"]), [0, 0, 0]);
  assert.deepEqual(compositeBg(["rgba(0, 0, 0, 0.5)"]), [127.5, 127.5, 127.5]);
});

test("CI refuses overrides that narrow the scan", () => {
  assert.throws(() => assertNoCiOverrides({ CI: "true", SITE_CHECK_SKIP: "apca" }), /SITE_CHECK_SKIP/);
  assert.throws(() => assertNoCiOverrides({ CI: "true", SITE_CHECK_PAGES: "/" }), /SITE_CHECK_PAGES/);
  assert.throws(() => assertNoCiOverrides({ CI: "true", SITE_CHECK_MODULES: "/tmp/m" }), /SITE_CHECK_MODULES/);
  assert.throws(() => assertNoCiOverrides({ CI: "true", SITE_CHECK_CHANNEL: "chromium" }), /SITE_CHECK_CHANNEL/);
  assert.doesNotThrow(() => assertNoCiOverrides({ SITE_CHECK_SKIP: "apca" }));
  assert.doesNotThrow(() => assertNoCiOverrides({ CI: "true" }));
});

test("apca.mjs is the exact file aya's tool/apca pin cites", () => {
  const bytes = readFileSync(new URL("./apca.mjs", import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), APCA_SHA256);
  assert.equal(ayaRecordPin("tools/apca.mjs", APCA_SHA256), APCA_AYA_PIN);
});
