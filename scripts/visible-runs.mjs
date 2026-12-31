// The visible text runs of one built HTML page: the <title>, the description/og/twitter
// meta, alt / aria-label / title attributes, and every body text node (script, style,
// pre, svg and comments dropped). Shared by check-copy-coverage (every run is catalogued
// copy) and check-locale-coverage (every run is in the locale), so both read a page the
// same way. Returns [where, rawText] pairs; decode() turns a raw run into text.
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", middot: "·", rarr: "→", larr: "←", darr: "↓", uarr: "↑", eacute: "é", mdash: "—", ndash: "–" };
export const decode = (s) => s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, e) => {
  if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
  return ENTITIES[e] ?? m;
});

export const visibleRuns = (html) => {
  const runs = [];
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (title) runs.push(["<title>", title[1]]);
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const name = (tag.match(/\b(?:name|property)="([^"]+)"/i) || [])[1] || "";
    if (!/^(description|og:title|og:description|og:image:alt|twitter:title|twitter:description|twitter:image:alt)$/i.test(name)) continue;
    const content = (tag.match(/\bcontent="([^"]*)"/i) || [])[1];
    if (content) runs.push([`meta ${name}`, content]);
  }
  const body = (html.match(/<body\b[\s\S]*<\/body>/i) || [""])[0]
    .replace(/<script[\s\S]*?<\/script>/gi, "<x>")
    .replace(/<style[\s\S]*?<\/style>/gi, "<x>")
    .replace(/<pre[\s\S]*?<\/pre>/gi, "<x>") // code, not copy
    .replace(/<svg[\s\S]*?<\/svg>/gi, "<x>") // drawn glyphs, not copy
    .replace(/<!--[\s\S]*?-->/g, "<x>");
  for (const tag of body.match(/<[a-z][^>]*>/gi) || []) {
    for (const attr of ["alt", "aria-label", "title"]) {
      const v = (tag.match(new RegExp(`\\s${attr}="([^"]*)"`, "i")) || [])[1];
      if (v) runs.push([attr, v]);
    }
  }
  for (const text of body.split(/<[^>]*>/)) runs.push(["text", text]);
  return runs;
};
