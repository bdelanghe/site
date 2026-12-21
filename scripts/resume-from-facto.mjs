// data/profile.json is generated from facto (graph `copy`), Bobby's knowledge graph.
//
//   node scripts/resume-from-facto.mjs export [--facto URL]   facto -> data/resume/facto-snapshot.json (tailnet; run by hand or a bot)
//   node scripts/resume-from-facto.mjs generate               snapshot -> data/profile.json
//   node scripts/resume-from-facto.mjs --check                CI: regenerate in memory; fail on any byte that differs
//
// Design: facts (positions, orgs, dates, places, links, education, projects) are facto
// entities with idem.is ids. Prose is a CopyString slot that holds Bobby's own signed words,
// or nothing. While a slot holds nothing, its text is WITHHELD: the generator carries the
// committed legacy text through unchanged, but only if its sha256 equals the slot's
// replacesSha256, so a hand edit of withheld text fails --check the same as any other edit.
// The withheld paths are the ones build.mjs withholds (site#369, meta.withheld.fields; same
// path syntax as bdelanghe/cv). The generator never narrows those classes; a key whose slots
// all hold signed words is released by a meta.withheld.except entry (path, sha256, sigRef).
//
// No network in generate or --check: CI reads the committed snapshot only.

import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SNAPSHOT = join(root, "data", "resume", "facto-snapshot.json");
export const PROFILE = join(root, "data", "profile.json");
const GRAPH = "copy";
const PAGE = "robertdelanghe.dev/resume";
const DOC_IRI = "https://idem.is/doc/robertdelanghe.dev/resume.json";
const ENTITY_LABELS = ["Person", "Account", "Place", "Organization", "Position", "Education", "Project", "Document"];
// Entities reach the snapshot only along these edges, out from the résumé Document and the
// résumé's own slots: nothing else in graph `copy` can be exported (a résumé-only filter).
const REACH_LABELS = ["about", "partOf", "relatedTo", "alsoKnownAs"];
// The default withhold list (site#369 scripts/resume-withhold.mjs, cv#24 withhold.mjs DEFAULT).
export const WITHHELD_DEFAULT = ["basics.headline", "basics.summary", "work[].summary", "work[].highlights", "projects[].description"];
const SNAPSHOT_PROPS = [
  "iri", "key", "name", "title", "url", "email", "startDate", "endDate", "keywords", "roles", "entityName",
  "city", "region", "countryCode", "shortName", "workMode", "network", "username", "listed", "studyType", "area",
  "ord", "jsonKeyOrder", "canonical", "version", "schemaUrl",
  "page", "kind", "field", "lang", "value", "authorKind", "signedBy", "signedAt", "sigRef", "replacesSha256",
];
const EDGE_LABELS = ["about", "partOf", "relatedTo", "alsoKnownAs", "derivedFrom"];
const WORK_ORDER =["name", "position", "location", "url", "startDate", "endDate", "summary", "keywords", "highlights"];

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const sortKeys = (v) =>
  Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;

// ---- export: facto -> snapshot -------------------------------------------------------

async function factoJson(base, path, init) {
  const res = await fetch(base + path, init);
  if (!res.ok) throw new Error(`facto ${path}: HTTP ${res.status} ${await res.text()}`);
  return res.json();
}

export async function exportSnapshot(base) {
  const vertices = [];
  for (let cursor = null; ;) {
    const page = await factoJson(base, `/v1/graphs/${GRAPH}/vertices?limit=200${cursor ? `&cursor=${cursor}` : ""}`);
    vertices.push(...page.items);
    if (!(cursor = page.next_cursor)) break;
  }
  const byIri = new Map(vertices.map((v) => [v.props.iri, v]));
  const isEntity = (v) => v.labels.some((l) => ENTITY_LABELS.includes(l));
  if (!byIri.has(DOC_IRI)) throw new Error(`facto graph ${GRAPH} has no résumé document ${DOC_IRI}`);
  // facto caps a cypher result at 100 rows, so page each edge label with SKIP/LIMIT.
  const rows = [];
  for (const label of EDGE_LABELS) {
    for (let skip = 0; ; skip += 50) {
      const q = await factoJson(base, `/v1/graphs/${GRAPH}/cypher`, {
        method: "POST", headers: { "content-type": "text/plain" },
        body: `MATCH (a)-[r:${label}]->(b) RETURN a.iri AS s, b.iri AS d ORDER BY s, d SKIP ${skip} LIMIT 50`,
      });
      if (q.truncated) throw new Error(`facto ${label} edge query truncated`);
      rows.push(...q.rows.map((r) => ({ ...r, l: label })));
      if (q.rows.length < 50) break;
    }
  }
  // Résumé-only: start from the résumé Document and the résumé page's slots, and follow
  // REACH_LABELS edges outward to entities. A Person, Account or Organization added to graph
  // `copy` for another purpose is not reachable, so it is never exported.
  const seeds = vertices.filter((v) => v.props.iri === DOC_IRI || (v.labels.includes("CopyString") && v.props.page === PAGE));
  const keep = [...seeds];
  const iris = new Set(seeds.map((v) => v.props.iri));
  for (let i = 0; i < keep.length; i++) {
    for (const r of rows) {
      const d = byIri.get(r.d);
      if (r.s === keep[i].props.iri && REACH_LABELS.includes(r.l) && d && isEntity(d) && !iris.has(r.d)) {
        keep.push(d); iris.add(r.d);
      }
    }
  }
  // A résumé slot derivedFrom another page's CopyString (one meaning, one string, signed once)
  // renders that string once it is signed, so the snapshot carries the source string too.
  for (const r of rows) {
    const src = byIri.get(r.d);
    if (r.l === "derivedFrom" && iris.has(r.s) && src?.labels.includes("CopyString") && !iris.has(r.d)) { keep.push(src); iris.add(r.d); }
  }
  // Only signed words go public. A CopyString's value enters the committed snapshot only when it
  // carries Bobby's sign; an unsigned draft (agent-written or not) is withheld from the export.
  // Email is a Person fact only. NOTE: the sign is self-asserted props until render can verify
  // sigRef against hanko (cake#444); see site#374.
  const exportProps = (v) => Object.fromEntries(Object.entries(v.props).filter(([k]) =>
    SNAPSHOT_PROPS.includes(k) &&
    !(k === "value" && v.labels.includes("CopyString") && !signed(v.props)) &&
    !(k === "email" && !v.labels.includes("Person"))));
  const edges = rows.filter((r) => iris.has(r.s) && iris.has(r.d)).map((r) => [r.s, r.l, r.d])
    .sort((a, b) => a.join("\u0000").localeCompare(b.join("\u0000")));
  const body = {
    graph: GRAPH,
    page: PAGE,
    // Only the props the résumé renders from go into the committed snapshot: facto also holds
    // review notes, drift flags and audit fields that must not land in a public repo.
    vertices: keep.map((v) => ({
      iri: v.props.iri,
      labels: [...v.labels].sort(),
      props: sortKeys(exportProps(v)),
    }))
      .sort((a, b) => a.iri.localeCompare(b.iri)),
    edges,
  };
  return { sha256: sha256(JSON.stringify(body)), ...body };
}

// ---- render: snapshot (+ committed legacy text for withheld slots) -> JSON Resume -----

function index(snapshot) {
  const byIri = new Map(snapshot.vertices.map((v) => [v.iri, v]));
  const out = (s, l) => snapshot.edges.filter(([a, b]) => a === s && b === l).map(([, , d]) => byIri.get(d));
  const into = (d, l) => snapshot.edges.filter(([, b, c]) => c === d && b === l).map(([a]) => byIri.get(a));
  const has = (v, l) => v.labels.includes(l);
  const all = (l) => snapshot.vertices.filter((v) => has(v, l)).sort((a, b) => (a.props.ord ?? 0) - (b.props.ord ?? 0));
  return { byIri, out, into, has, all };
}

const signed = (p) => p.authorKind === "bobby" && p.signedBy && p.sigRef && typeof p.value === "string" && p.value !== "";

const at = (obj, path) => path.reduce((o, k) => (o == null ? undefined : o[k]), obj);

export function render(snapshot, legacy) {
  const { out, into, has, all } = index(snapshot);
  const withheld = new Set();
  const unsigned = new Set();
  const errors = [];
  // The prose slots of one owner (person, position, project, document), field -> [slot].
  const slots = (owner, field) => into(owner.iri, "about")
    .filter((v) => has(v, "CopyString") && v.props.kind === "prose" && v.props.field === field)
    // A person-owned slot is one that is about no other owner.
    .filter((v) => !has(owner, "Person") || out(v.iri, "about").every((o) => has(o, "Person")))
    .sort((a, b) => a.props.ord - b.props.ord);
  // One string: Bobby's signed words (on the slot, or on the string it is derivedFrom),
  // else the withheld legacy text (hash-checked).
  // Signed slots, by key path ("basics.summary", "work.1.highlights"), with their sigRef:
  // each key whose every slot is signed is released from its withheld class in meta.withheld.except.
  const signedAt = new Map();
  const mark = (legacyPath, sigRef) => {
    const isItem = typeof legacyPath[legacyPath.length - 1] === "number" && legacyPath.length > 3;
    const key = (isItem ? legacyPath.slice(0, -1) : legacyPath).join(".");
    (signedAt.get(key) ?? signedAt.set(key, []).get(key)).push(sigRef);
  };
  const text = (slot, legacyPath, withholdAs) => {
    const source = out(slot.iri, "derivedFrom").find((v) => v && has(v, "CopyString"));
    if (source && signed(source.props)) { mark(legacyPath, source.props.sigRef); return source.props.value; }
    if (signed(slot.props)) { mark(legacyPath, slot.props.sigRef); return slot.props.value; }
    unsigned.add(legacyPath.slice(0, typeof legacyPath[legacyPath.length - 1] === "number" && legacyPath.length > 3 ? -1 : undefined).join("."));
    withheld.add(withholdAs);
    const prev = at(legacy, legacyPath);
    if (prev === undefined) {
      errors.push(`${legacyPath.join(".")}: withheld text is missing from the committed file (${slot.iri}); a hand edit? Text changes go through facto.`);
      return undefined;
    }
    if (sha256(String(prev).trim()) !== slot.props.replacesSha256)
      errors.push(`${legacyPath.join(".")}: committed text is not the withheld text facto knows (${slot.iri}); a hand edit? Text changes go through facto.`);
    return prev;
  };
  // A slot deleted in facto must not drop résumé text silently: fail while the committed file
  // still carries text at that path. Removing it on purpose means deleting it there too.
  const gone = (legacyPath, owner) => {
    if (at(legacy, legacyPath) !== undefined)
      errors.push(`${legacyPath.join(".")}: facto has no slot for this text (${owner.iri}); was it deleted? Restore the slot, or delete the text from data/profile.json too.`);
  };
  const one = (owner, field, legacyPath, withholdAs) => {
    const [s] = slots(owner, field);
    if (!s) gone(legacyPath, owner);
    return s ? text(s, legacyPath, withholdAs) : undefined;
  };
  const many = (owner, field, legacyPath, withholdAs) => {
    const list = slots(owner, field);
    const prev = at(legacy, legacyPath);
    if (Array.isArray(prev)) for (let j = list.length; j < prev.length; j++) gone([...legacyPath, j], owner);
    return list.map((s, j) => text(s, [...legacyPath, j], withholdAs));
  };

  const [person] = all("Person");
  const [doc] = all("Document");
  const place = (v) => out(v.iri, "relatedTo").find((p) => has(p, "Place"));
  const org = (v) => out(v.iri, "partOf").find((o) => has(o, "Organization"));
  const positions = all("Position");
  const current = positions.find((p) => p.props.endDate === "present");
  const home = place(person).props;

  const basics = {
    name: person.props.name,
    label: current.props.title,
    headline: one(person, "headline", ["basics", "headline"], "basics.headline"),
    email: person.props.email,
    url: person.props.url,
    summary: one(person, "summary", ["basics", "summary"], "basics.summary"),
    location: { city: home.city, region: home.region, countryCode: home.countryCode },
    profiles: out(person.iri, "alsoKnownAs").filter((a) => has(a, "Account"))
      .sort((a, b) => a.props.ord - b.props.ord)
      .map(({ props: a }) => ({ network: a.network, username: a.username, url: a.url, ...(a.listed === false ? { listed: false } : {}) })),
  };

  const work = positions.map((pos, i) => {
    const p = pos.props;
    const o = org(pos).props;
    const pl = place(pos)?.props;
    const fields = {
      name: o.name,
      position: p.title,
      location: pl ? (p.workMode ? `${pl.shortName} · ${p.workMode}` : pl.shortName) : undefined,
      url: o.url,
      startDate: p.startDate,
      endDate: p.endDate === "present" ? undefined : p.endDate,
      summary: one(pos, "summary", ["work", i, "summary"], "work[].summary"),
      keywords: p.keywords,
      // every work entry carries a highlights array, empty when facto holds no slots for it
      highlights: many(pos, "highlights", ["work", i, "highlights"], "work[].highlights"),
    };
    return Object.fromEntries((p.jsonKeyOrder ?? WORK_ORDER).filter((k) => fields[k] !== undefined).map((k) => [k, fields[k]]));
  });

  const education = all("Education").map((ed) => {
    const o = org(ed).props;
    const e = ed.props;
    return { institution: o.name, url: o.url, studyType: e.studyType, area: e.area, startDate: e.startDate, endDate: e.endDate };
  });

  const projects = all("Project").map((pr, i) => {
    const p = pr.props;
    return Object.fromEntries(Object.entries({
      name: p.name,
      startDate: p.startDate,
      endDate: p.endDate === "present" ? undefined : p.endDate,
      description: one(pr, "description", ["projects", i, "description"], "projects[].description"),
      url: p.url,
      keywords: p.keywords,
      roles: p.roles,
      entity: p.entityName,
    }).filter(([, v]) => v !== undefined));
  });

  // The withheld classes stay the default every renderer applies (no meta.withheld.fields);
  // a key whose slots are all signed is released one entry at a time, bound to the sha256 of
  // its rendered value and to its sigRef (scripts/resume-withhold.mjs, site#396).
  const rendered = { basics, work, projects };
  const except = [...signedAt].filter(([key]) => !unsigned.has(key)).map(([key, refs]) => {
    const [section, a, b] = key.split(".");
    const path = section === "basics" ? `basics.${a}` : `${section}[${a}].${b}`;
    if (!WITHHELD_DEFAULT.includes(section === "basics" ? path : `${section}[].${b}`)) return null;
    if (new Set(refs).size !== 1) { errors.push(`${path}: signed under more than one sigRef (${[...new Set(refs)].join(", ")}); release needs one`); return null; }
    const value = section === "basics" ? rendered.basics[a] : rendered[section][Number(a)][b];
    return { path, sha256: sha256(JSON.stringify(value)), sigRef: refs[0] };
  }).filter(Boolean);
  const meta = Object.fromEntries(Object.entries({
    canonical: doc.props.canonical,
    version: doc.props.version,
    // meta._source is not rendered: it was agent-written notes with no reader value, and
    // build.mjs publishes meta in /resume.json (Coordinator ruling 2026-12-21).
    withheld: except.length ? { except } : undefined,
  }).filter(([, v]) => v !== undefined));

  const resume = { $schema: doc.props.schemaUrl, basics, work, education, projects, meta };
  return { resume, text: JSON.stringify(resume, null, 2) + "\n", withheld: [...withheld].sort(), errors };
}

// ---- cli -----------------------------------------------------------------------------

async function main(argv) {
  // Unknown arguments are an error, never a fall-through to the writer (a typo such as
  // --chek must not overwrite data/profile.json).
  const known = argv[0] === "export" ? ["export", "--facto"] : ["--check", "generate"];
  const unknown = argv.filter((a, n) => !known.includes(a) && !(argv[0] === "export" && argv[n - 1] === "--facto"));
  if (unknown.length) {
    console.error(`✗ unknown argument: ${unknown.join(" ")}\n  usage: resume-from-facto.mjs [generate | --check | export --facto URL]`);
    return 2;
  }
  if (argv[0] === "export") {
    const facto = argv.includes("--facto") ? argv[argv.indexOf("--facto") + 1] : process.env.FACTO_URL;
    if (!facto) {
      console.error("✗ export needs the facto base URL: --facto URL or FACTO_URL.");
      return 2;
    }
    const snap = await exportSnapshot(facto);
    await mkdir(dirname(SNAPSHOT), { recursive: true });
    await writeFile(SNAPSHOT, JSON.stringify(snap, null, 2) + "\n");
    console.log(`✓ ${SNAPSHOT}: ${snap.vertices.length} vertices, ${snap.edges.length} edges, sha256 ${snap.sha256.slice(0, 16)}…`);
    return 0;
  }
  const snap = JSON.parse(await readFile(SNAPSHOT, "utf8"));
  const { sha256: claimed, ...body } = snap;
  if (sha256(JSON.stringify(body)) !== claimed) {
    console.error(`✗ ${SNAPSHOT}: content does not match its sha256; re-export it from facto, don't edit it.`);
    return 1;
  }
  const committed = await readFile(PROFILE, "utf8");
  const { text, withheld, errors } = render(snap, JSON.parse(committed));
  for (const e of errors) console.error(`✗ ${e}`);
  if (errors.length) return 1;
  if (argv.includes("--check")) {
    if (text === committed) {
      console.log(`✓ data/profile.json is generated from facto snapshot ${claimed.slice(0, 16)}… (withheld: ${withheld.join(", ") || "none"})`);
      return 0;
    }
    const a = committed.split("\n"), b = text.split("\n");
    const i = a.findIndex((l, n) => l !== b[n]);
    console.error(`✗ data/profile.json differs from what facto generates, first at line ${i + 1}:\n  committed: ${a[i]}\n  generated: ${b[i]}\n` +
      "data/profile.json is generated: change the fact or the words in facto, then export + generate.");
    return 1;
  }
  await writeFile(PROFILE, text);
  console.log(`✓ wrote data/profile.json (withheld: ${withheld.join(", ") || "none"})`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
