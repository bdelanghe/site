// provenance-annotations — the placement report as W3C Web Annotations (JSON-LD).
// https://www.w3.org/TR/annotation-model/  ·  Kata/Placement.lean (bounded-systems/kata)
//
//   Annotation   one placement: "node N is used here" (identifying), or a flag (assessing)
//   body         the graph node IRI (idem.is/<kind>/<id>); a flag has a TextualBody instead.
//                Only identifying annotations are Kata Placements. An assessing flag is not a
//                Placement: it reports Kata's no-provenance case (an atom with no identifying
//                annotation, or one whose body names no traced value), but is not that case.
//   target       SpecificResource: source = the page URL; selector = every alternative that
//                finds the same segment: CssSelector, TextQuote + TextPosition (text atoms,
//                over document.body.textContent), FragmentSelector xywh (atoms with a box)
//   motivation   identifying (a node placed), linking (a derivedFrom/closeMatch pair placed
//                together), assessing (no provenance, a color miss, an unchecked image)
//   generator    the build's prov:Activity
//
// Pure: takes the in-memory report and returns an AnnotationCollection whose pages are
// AnnotationPages, one per rendered page (and mode, for the color pass).

export const CONTEXT = "http://www.w3.org/ns/anno.jsonld";
const MEDIA_FRAGS = "http://www.w3.org/TR/media-frags/";

// "copy:robertdelanghe.dev/resume/x" -> https://idem.is/copy/robertdelanghe.dev/resume/x
// ids are derived from the graph's natural key, never minted
export const iri = (id) => {
  const i = String(id).indexOf(":");
  return i > 0 ? `https://idem.is/${id.slice(0, i)}/${encodeURI(id.slice(i + 1))}` : `https://idem.is/${encodeURI(id)}`;
};

// The selector list for one atom. Kata's Placement needs at least one (selected : ≠ []):
// every atom has a DOM path, so CssSelector is always present.
export const selectorsFor = (a) => {
  const sel = [];
  if (a.dom) sel.push({ type: "CssSelector", value: a.dom });
  if (a.quote && a.quote.exact) sel.push({ type: "TextQuoteSelector", exact: a.quote.exact, prefix: a.quote.prefix, suffix: a.quote.suffix });
  if (a.pos) sel.push({ type: "TextPositionSelector", start: a.pos.start, end: a.pos.end });
  if (a.box) sel.push({ type: "FragmentSelector", conformsTo: MEDIA_FRAGS, value: `xywh=pixel:${a.box.x},${a.box.y},${a.box.w},${a.box.h}` });
  // ::before/::after and other pseudo-elements: refine the element's CssSelector
  if (a.pseudo && sel[0]) sel[0] = { ...sel[0], refinedBy: { type: "CssSelector", value: a.pseudo } };
  return sel;
};

const flagBody = (cls, value) => ({ type: "TextualBody", purpose: "classifying", value: `${cls}: ${value}`, format: "text/plain", "rdfs:label": cls });

// one page of the placement report -> annotations
export const placementAnnotations = ({ report, pg, origin, viewport }) => {
  const r = report.pages[pg];
  const source = `${origin}${pg}`;
  const generator = { id: iri(report.activity), type: "prov:Activity" };
  const state = viewport ? { type: "HttpRequestState", value: `viewport=${viewport.width}x${viewport.height}` } : undefined;
  const target = (a) => ({ type: "SpecificResource", source, ...(state ? { state } : {}), selector: selectorsFor(a) });
  const out = [];
  let n = 0;
  const id = (k) => `${source}#anno-${k}-${++n}`;
  for (const a of r.atoms) {
    if (!a.dom) continue;
    if (a.class === "used") {
      out.push({ id: id("place"), type: "Annotation", motivation: "identifying", body: { id: iri(a.src), type: "SpecificResource" },
        target: target(a), generator, "kata:kind": a.kind, "kata:method": a.method, ...(a.tokenStatus ? { "kata:tokenStatus": a.tokenStatus } : {}) });
    } else if (a.class === "noProvenance") {
      out.push({ id: id("flag"), type: "Annotation", motivation: "assessing", body: flagBody(a.withheld ? "withheld-slot" : "no-provenance", a.reason),
        target: target(a), generator, "kata:kind": a.kind });
    }
  }
  // two nodes, one meaning: a linking annotation between the placed pair
  const byId = new Map();
  for (const a of r.atoms) if (a.class === "used" && a.kind !== "style" && !byId.has(a.src)) byId.set(a.src, a);
  for (const d of r.duplicated) {
    if (!/derivedFrom|closeMatch|alsoKnownAs/.test(d.type)) continue;
    const [s, o] = d.ids;
    if (!byId.has(s) || !byId.has(o)) continue;
    out.push({ id: id("link"), type: "Annotation", motivation: "linking", body: [{ id: iri(s), type: "SpecificResource" }, { id: iri(o), type: "SpecificResource" }],
      target: [target(byId.get(s)), target(byId.get(o))], generator, "kata:relation": d.type });
  }
  return out;
};

export const annotationPage = (id, items, partOf) => ({ id, type: "AnnotationPage", ...(partOf ? { partOf } : {}), startIndex: 0, items });

export const collection = ({ id, label, pages }) => ({
  "@context": [CONTEXT, { prov: "http://www.w3.org/ns/prov#", kata: "https://idem.is/schema/kata#", rdfs: "http://www.w3.org/2000/01/rdf-schema#" }],
  id, type: "AnnotationCollection", label,
  total: pages.reduce((n, p) => n + p.items.length, 0),
  // pages chained by `next`, embedded so one file holds the whole collection
  first: pages.reduceRight((next, p, i) => ({ ...p, partOf: id, startIndex: pages.slice(0, i).reduce((n, q) => n + q.items.length, 0), ...(next ? { next } : {}) }), undefined),
  last: pages.length ? pages[pages.length - 1].id : undefined,
});

// flatten a collection back to its pages (for counting and for viewers)
export const pagesOf = (c) => { const out = []; for (let p = c.first; p; p = p.next) out.push(p); return out; };

export { flagBody };
