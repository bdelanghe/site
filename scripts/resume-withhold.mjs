// Résumé prose withhold, shared by build.mjs (which renders) and scripts/fold-load.mjs
// (which checks what is rendered). Prose is withheld until Bobby's own words exist; the
// fields stay in data/profile.json. Same marker and path syntax as bdelanghe/cv
// data/profile.json meta.withheld.fields (the origin): when a cv publish carries the
// marker, it wins; until then the default applies. Set RESUME_WITHHOLD_PROSE to false to
// render the prose again.
import { createHash } from "node:crypto";

export const RESUME_WITHHOLD_PROSE = true;
export const RESUME_WITHHELD_DEFAULT = Object.freeze(["basics.headline", "basics.summary", "work[].summary", "work[].highlights", "projects[].description"]);

// meta.withheld.fields, else the default. Present but not a list ("", a string, an
// object) would withhold nothing, so it is refused rather than read.
export function withheldFields(doc, fallback) {
  const fields = doc?.meta?.withheld?.fields;
  if (fields === undefined || fields === null) return fallback;
  if (!Array.isArray(fields)) throw new Error("meta.withheld.fields: must be an array of paths");
  return fields;
}

const sha256 = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

// meta.withheld.except: the strings Bobby signed as his own words, released one entry at a
// time from a withheld class: [{ path: "basics.summary" | "work[2].highlights", sha256, sigRef }].
// sha256 is over JSON.stringify of the value at that path, so an edited value, or a list
// reordered so another entry sits at that index, no longer matches and is withheld again.
// An entry needs a sigRef. A new entry is withheld until it is signed: this fails closed.
function released(canonical) {
  const out = { basics: [], work: {}, projects: {} };
  for (const e of canonical?.meta?.withheld?.except ?? []) {
    const m = /^(?:(basics)|(work|projects)\[(\d+)\])\.(\w+)$/.exec(e?.path ?? "");
    if (!m || typeof e.sha256 !== "string" || typeof e.sigRef !== "string" || !e.sigRef) {
      throw new Error(`meta.withheld.except: unsupported entry ${JSON.stringify(e)}`);
    }
    const [, isBasics, section, index, key] = m;
    const value = isBasics ? canonical.basics?.[key] : canonical[section]?.[Number(index)]?.[key];
    if (value === undefined || sha256(value) !== e.sha256) continue;
    if (isBasics) out.basics.push(key);
    else (out[section][index] ??= []).push(key);
  }
  return out;
}

// { basics: [keys], work: [keys], projects: [keys], released } for this canonical doc.
// basics already excludes released keys; for work and projects use keysAt(keys, section, i).
export function withheldKeys(canonical) {
  const keys = { basics: [], work: [], projects: [], released: { basics: [], work: {}, projects: {} } };
  if (!RESUME_WITHHOLD_PROSE) return keys;
  for (const path of withheldFields(canonical, RESUME_WITHHELD_DEFAULT)) {
    const m = /^(basics|work\[\]|projects\[\])\.(\w+)$/.exec(path);
    if (!m) throw new Error(`meta.withheld: unsupported path "${path}"`);
    keys[m[1].replace("[]", "")].push(m[2]);
  }
  keys.released = released(canonical);
  keys.basics = keys.basics.filter((k) => !keys.released.basics.includes(k));
  return keys;
}

// The withheld keys of entry i in work or projects: the class keys less that entry's releases.
export const keysAt = (keys, section, i) => keys[section].filter((k) => !(keys.released[section][i] ?? []).includes(k));

export const withhold = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

// True for a JSON path ($.basics.headline, $.work[2].highlights[0]) that is withheld.
export function isWithheldPath(canonical, path) {
  const keys = withheldKeys(canonical);
  const m = /^\$\.(basics|work|projects)(?:\[(\d+)\])?\.(\w+)/.exec(path);
  if (!m) return false;
  const [, section, index, key] = m;
  return (section === "basics" || index === undefined ? keys[section] : keysAt(keys, section, Number(index))).includes(key);
}

// data/presentation.json prose (the home page's deck and case studies) is withheld the
// same way, on its own switch, until Bobby signs each string in copy-clax's batch. Names
// and links stay. Paths: "<key>" (top level), "<section>.<key>" or "<section>[].<key>".
export const PRESENTATION_WITHHOLD_PROSE = true;
export const PRESENTATION_WITHHELD_DEFAULT = Object.freeze(["deck", "caseStudies[].kicker", "caseStudies[].problem", "caseStudies[].intervention", "caseStudies[].evidence", "caseStudies[].role"]);

export function withholdPresentation(presentation) {
  if (!PRESENTATION_WITHHOLD_PROSE) return presentation;
  let view = { ...presentation };
  for (const path of withheldFields(presentation, PRESENTATION_WITHHELD_DEFAULT)) {
    const m = /^(?:(\w+)(\[\])?\.)?(\w+)$/.exec(path);
    if (!m) throw new Error(`meta.withheld: unsupported path "${path}"`);
    const [, section, each, key] = m;
    if (!section) view = withhold(view, [key]);
    else if (view[section] !== undefined) {
      view[section] = each ? view[section].map((e) => withhold(e, [key])) : withhold(view[section], [key]);
    }
  }
  return view;
}
