// Pure helpers for site-check.mjs, kept apart so they can be tested without a browser.
// Each one fails closed: input it cannot judge is an error, never a pass.

// Impeccable engine pins, by platform. The binary is checked against these before it runs.
export const IMPECCABLE_VERSION = "0.1.51";
export const IMPECCABLE_SHA256 = {
  "linux-x64": "0354725e3ddf16801514decb27d0a21d41c2451b524608065f07689cfa57c3d8",
  "darwin-arm64": "4259718ccdbf4152b70dc0fada0e7242479046fc579e5fb3f8f7841db373e1f4",
};

// Env that would narrow what a CI run checks. Each is for local runs only.
export const LOCAL_ONLY_ENV = ["SITE_CHECK_PAGES", "SITE_CHECK_SKIP"];

/** Throw when CI is set and any local-only override is set too. */
export function assertNoCiOverrides(env) {
  if (!env.CI) return;
  const set = LOCAL_ONLY_ENV.filter((k) => env[k] !== undefined && env[k] !== "");
  if (set.length) throw new Error(`${set.join(", ")} narrow the check and are refused when CI is set`);
}

/** <loc> values of a sitemap or sitemap index, and whether it is an index. */
export function sitemapLocs(xml) {
  const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, "&"));
  return { index: /<sitemapindex/.test(xml), locs };
}

/** Throw when a sitemap walk produced no pages: an empty scan must not pass. */
export function requirePages(pages, where) {
  if (!pages.length) throw new Error(`sitemap ${where} lists no pages; refusing to pass an empty scan`);
  return pages;
}

/**
 * Parse a computed CSS colour to [r, g, b, a] with r, g, b in 0..255.
 * Accepts rgb()/rgba() and color(srgb ...) inside the sRGB gamut. Anything else
 * (oklch, lab, display-p3, out-of-gamut srgb) throws with the colour's name, because
 * APCA here is defined over sRGB and a guessed value would give a wrong score.
 */
export function parseSrgb(c) {
  const s = String(c).trim();
  const num = String.raw`(-?[\d.]+(?:e-?\d+)?)`;
  let m = s.match(new RegExp(String.raw`^rgba?\(\s*${num},?\s+${num},?\s+${num}(?:\s*[,/]\s*${num})?\s*\)$`));
  let rgba;
  if (m) rgba = [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  else if ((m = s.match(new RegExp(String.raw`^color\(srgb\s+${num}\s+${num}\s+${num}(?:\s*/\s*${num})?\s*\)$`))))
    rgba = [m[1] * 255, m[2] * 255, m[3] * 255, m[4] === undefined ? 1 : +m[4]];
  else throw new Error(`colour outside sRGB or not understood: ${s}`);
  const eps = 1e-6;
  if (rgba.slice(0, 3).some((v) => !Number.isFinite(v) || v < -eps || v > 255 + eps) || rgba[3] < 0 || rgba[3] > 1)
    throw new Error(`colour outside sRGB: ${s}`);
  return rgba;
}

/**
 * Composite background layers, listed from the element outward, down to the first opaque one
 * (a white canvas under everything). Each layer must be an sRGB colour (see parseSrgb).
 */
export function compositeBg(layers) {
  const used = [];
  for (const c of layers) { const p = parseSrgb(c); if (p[3] > 0) { used.push(p); if (p[3] >= 1) break; } }
  let rgb = [255, 255, 255];
  for (const l of used.reverse()) rgb = rgb.map((v, i) => l[i] * l[3] + v * (1 - l[3]));
  return rgb;
}
