// The publish boundary for résumé meta (build.mjs spreads it into /resume.json, and
// gen-identity builds resume.vc.json from that file). `_`-prefixed keys are internal notes:
// `_source` (agent-written authoring notes) and `_worklog` (a pointer into the private
// evidence base). data/profile.json is generated from facto and carries none, so one
// appearing means a hand edit or a generator regression: refuse to publish.
export function publicMeta(meta, lastModified) {
  const notes = Object.keys(meta ?? {}).filter((k) => k.startsWith("_"));
  if (notes.length)
    throw new Error(`data/profile.json meta carries internal notes (${notes.join(", ")}); they must not reach /resume.json or resume.vc.json. Regenerate it from facto.`);
  return { ...meta, lastModified };
}
