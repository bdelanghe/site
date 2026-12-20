// Locale overlay for the copy atoms (data/copy.json): the build side of the facto `copy`
// graph's per-locale CopyStrings (DESIGN-copy-source §3: a translation is its own
// CopyString, `copy:<page>/<key>@<lang>`, derivedFrom its English source, with the
// source's sha256 pinned).
//
// Nothing here is committed Japanese. The overlay is an export from facto, read from the
// path in COPY_LOCALE_FILE; this repo ships only the mechanism. A locale build is a
// PREVIEW: build.mjs refuses SITE_LOCALE other than "en" unless SITE_LOCALE_PREVIEW=1,
// writes to dist-<locale>/ (never deployed), and marks every page noindex. Whether a
// translation is machine-made, Bobby's own, or reviewed by someone is his call; until he
// has looked at a locale, it does not go public.
//
// Overlay shape (CopyLocaleOverlay/v1):
//   { "schema": "CopyLocaleOverlay/v1", "locale": "ja",
//     "strings": { "<copy.json id>": { "value": "…", "sourceSha256": "<hex>", "status": "draft"|"reviewed", "id": "copy:…@ja" } },
//     "entities": ["Bounded Systems", …] }   // entity-kind strings: never translated
//
// A string whose sourceSha256 is not the sha256 of the English atom's current value is
// STALE: the English changed after it was translated. A stale string is not used; the
// English shows instead, which check-locale-coverage then reports as unchanged.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

export const sha256 = (s) => createHash("sha256").update(String(s), "utf8").digest("hex");

export const LOCALES = ["en", "ja"];

// Words the date formatter writes (scripts/fmt-date.mjs) that are copy, not data: they are
// not atoms in data/copy.json (copy-gate counts them as FORMAT_VOCAB), but a locale needs
// them translated like one, so the overlay may carry them under these ids.
export const FORMAT_ATOMS = { "date.present": "present" };

export const localeFromEnv = (env = process.env) => {
  const locale = env.SITE_LOCALE || "en";
  if (!LOCALES.includes(locale)) throw new Error(`SITE_LOCALE=${locale}: not one of ${LOCALES.join(", ")}`);
  if (locale !== "en" && env.SITE_LOCALE_PREVIEW !== "1") {
    throw new Error(`SITE_LOCALE=${locale} is a preview build: set SITE_LOCALE_PREVIEW=1. No locale but en goes public until Bobby has looked at it.`);
  }
  return locale;
};

// Returns { values: Map<id, string>, entities: string[], report }. report lists, by id,
// what was used, what is missing (no translation), stale (source changed) or unknown
// (an id copy.json does not have).
export const loadOverlay = async ({ locale, path, atoms: copyAtoms }) => {
  const atoms = { ...FORMAT_ATOMS, ...copyAtoms };
  const report = { locale, overlay: path || null, used: [], missing: [], stale: [], unknown: [] };
  const values = new Map();
  let entities = [];
  if (locale === "en") return { values, entities, report };
  let doc = { strings: {}, entities: [] };
  if (path) {
    doc = JSON.parse(await readFile(path, "utf8"));
    if (doc.schema !== "CopyLocaleOverlay/v1") throw new Error(`${path}: schema is ${doc.schema}, not CopyLocaleOverlay/v1`);
    if (doc.locale !== locale) throw new Error(`${path}: locale ${doc.locale}, but SITE_LOCALE=${locale}`);
  }
  entities = Array.isArray(doc.entities) ? doc.entities.filter((e) => typeof e === "string" && e) : [];
  const ids = Object.keys(atoms).filter((id) => id !== "_source");
  for (const [id, s] of Object.entries(doc.strings || {})) {
    if (!Object.prototype.hasOwnProperty.call(atoms, id) || id === "_source") { report.unknown.push(id); continue; }
    if (!s || typeof s.value !== "string" || !s.value) continue;
    if (s.sourceSha256 !== sha256(atoms[id])) { report.stale.push(id); continue; }
    values.set(id, s.value);
    report.used.push(id);
  }
  for (const id of ids) if (!values.has(id) && !report.stale.includes(id)) report.missing.push(id);
  return { values, entities, report };
};
