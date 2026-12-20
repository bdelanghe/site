// Résumé prose withhold, shared by build.mjs (which renders) and scripts/fold-load.mjs
// (which checks what is rendered). Prose is withheld until Bobby's own words exist; the
// fields stay in data/profile.json. Same marker and path syntax as bdelanghe/cv
// data/profile.json meta.withheld.fields (the origin): when a cv publish carries the
// marker, it wins; until then the default applies. Set RESUME_WITHHOLD_PROSE to false to
// render the prose again.
export const RESUME_WITHHOLD_PROSE = true;
export const RESUME_WITHHELD_DEFAULT = ["basics.headline", "basics.summary", "work[].summary", "work[].highlights", "projects[].description"];

// { basics: [keys], work: [keys], projects: [keys] } for this canonical doc.
export function withheldKeys(canonical) {
  const keys = { basics: [], work: [], projects: [] };
  if (!RESUME_WITHHOLD_PROSE) return keys;
  for (const path of canonical?.meta?.withheld?.fields ?? RESUME_WITHHELD_DEFAULT) {
    const m = /^(basics|work\[\]|projects\[\])\.(\w+)$/.exec(path);
    if (!m) throw new Error(`meta.withheld: unsupported path "${path}"`);
    keys[m[1].replace("[]", "")].push(m[2]);
  }
  return keys;
}

export const withhold = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

// True for a JSON path ($.basics.headline, $.work[2].highlights[0]) that is withheld.
export function isWithheldPath(canonical, path) {
  const keys = withheldKeys(canonical);
  const m = /^\$\.(basics|work|projects)(?:\[\d+\])?\.(\w+)/.exec(path);
  return Boolean(m && keys[m[1]].includes(m[2]));
}
