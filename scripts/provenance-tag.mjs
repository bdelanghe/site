// provenance-tag: build-time placement tags (the "did" concern on a rendered page).
//
// With PROVENANCE_TAG=1, build.mjs renders into dist-prov/ instead of dist/, and every
// string that comes out of a graph-backed source carries its node id through the
// templates as an invisible mark:  U+E000 <node id> U+E001 <value> U+E002.
// On the way to disk the marks become attributes and are never shipped as text:
//   - a mark in a text run       -> <span data-src="<id>">value</span>, or data-src on the
//                                   parent element when the mark is its whole content
//   - a mark in an attribute     -> stripped; data-src-attr="attr=<id> attr=<id>" on the tag
//   - a mark in <title>          -> stripped; data-src on <title> when it is the whole text
//   - a mark in <script>/<style> -> stripped (JSON-LD, inline code: not a visible atom)
//   - every non-HTML output      -> stripped
// PROVENANCE_TAG=strip writes the marks' stripped form only: its output must be
// byte-identical to a plain build, which proves the marks never changed what was
// computed (npm run check:provenance-strip compares the two trees).
//
// Node ids follow the facto `copy` graph: copy:robertdelanghe.dev/copy.<copy.json key>
// for UI atoms, copy:robertdelanghe.dev/resume/<JSON Resume path> for profile fields,
// copy:robertdelanghe.dev/presentation/<path> for presentation fields. Whether the id
// exists in the graph is decided later, by the placement step, not here.
export const MODE = process.env.PROVENANCE_TAG || "";
export const ON = MODE !== "";
const O = "", S = "", C = "";

export const mark = (id, value) => (MODE === "1" || MODE === "strip") && typeof value === "string" && value !== ""
  ? `${O}${id}${S}${value}${C}`
  : value;

export const stripMarks = (s) => s.replace(/[^]*/g, "").replace(//g, "");

// Only display fields are marked: a field the templates compute on (dedupe, compare,
// strip a period, use as a key) would change the output, and the strip check fails.
// Everything unmarked is resolved by value at placement time, and says so.
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const RESUME = /^(work\[\d+\]\.(summary|highlights\[\d+\]|position)|education\[\d+\]\.(area|studyType|institution)|projects\[\d+\]\.description|basics\.summary)$/;
export const resumeId = (path) => RESUME.test(path) ? `copy:robertdelanghe.dev/resume/${path}` : null;
// presentation paths -> the catalog keys audit-catalog.mjs gives them (the graph's keys)
export const presentationId = (path, doc) => {
  if (path === "deck") return "copy:robertdelanghe.dev/hero.deck";
  if (path === "banner.tagline" || path === "now.role" || path === "now.note") return `copy:robertdelanghe.dev/${path}`;
  const m = path.match(/^caseStudies\[(\d+)\]\.(kicker|problem|intervention|evidence|role)$/);
  if (m) return `copy:robertdelanghe.dev/case.${slug(doc.caseStudies[+m[1]].name)}.${m[2]}`;
  return null;
};

export const deepMark = (obj, idFor) => {
  if (!ON) return obj;
  const walk = (v, path) => {
    if (typeof v === "string") { const id = idFor(path, obj); return id ? mark(id, v) : v; }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, `${path}[${i}]`));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, path ? `${path}.${k}` : k)]));
    return v;
  };
  return walk(obj, "");
};

const escAttr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const ONE = /^\s*([^]*)((?:(?!)[\s\S])*?)\s*$/;

export const tagHtml = (html) => {
  if (MODE !== "1") return stripMarks(html);
  // 1. Raw-text elements: no markup inside, so the id moves to the element or is dropped.
  html = html.replace(/<(title|script|style|textarea)\b([^>]*)>([\s\S]*?)<\/\1>/gi, (all, tag, attrs, body) => {
    if (!body.includes(O)) return all;
    const one = tag.toLowerCase() === "title" && body.match(ONE);
    return `<${tag}${attrs}${one ? ` data-src="${escAttr(one[1])}"` : ""}>${stripMarks(body)}</${tag}>`;
  });
  // 2. Attribute values: strip, and record which attribute came from which node.
  html = html.replace(/<([a-zA-Z][\w-]*)(\s[^<>]*?)?(\/?)>/g, (all, tag, attrs = "", selfClose) => {
    if (!attrs.includes(O)) return all;
    const ids = [];
    const clean = attrs.replace(/(\s[\w:-]+)="([^"]*)"/g, (a, name, val) => {
      if (!val.includes(O)) return a;
      for (const m of val.matchAll(/([^]*)/g)) ids.push(`${name.trim()}=${m[1]}`);
      return `${name}="${stripMarks(val)}"`;
    });
    return `<${tag}${clean} data-src-attr="${escAttr(ids.join(" "))}"${selfClose}>`;
  });
  // 3. Text runs: innermost marks first, so a mark nested in another becomes a nested span.
  const INNER = /([^]*)((?:(?!)[^])*)/g;
  while (html.includes(O)) {
    const next = html.replace(INNER, (m, id, value) => `<span data-src="${escAttr(id)}">${value}</span>`);
    if (next === html) { html = stripMarks(html); break; }
    html = next;
  }
  // 4. A span that is an element's whole content hands its id to that element.
  html = html.replace(/<([a-zA-Z][\w-]*)((?:\s(?![^>]*\sdata-src=)[^<>]*)?)>\s*<span data-src="([^"]+)">((?:(?!<\/?span\b)[\s\S])*?)<\/span>\s*<\/\1>/g,
    (all, tag, attrs = "", id, body) => /^(span|html|head|body)$/i.test(tag) ? all : `<${tag}${attrs} data-src="${id}">${body}</${tag}>`);
  return html;
};

export const tagOutput = (file, content) => {
  if (!ON || typeof content !== "string") return content;
  return /\.html?$/i.test(String(file)) ? tagHtml(content) : stripMarks(content);
};
