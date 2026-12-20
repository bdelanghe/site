// JSON Resume dates are ISO (YYYY or YYYY-MM); render them the way the human page reads.
// "2025" → "2025"; "2023-10" → "Oct 2023". fmtRange: "Oct 2023 – present" (no endDate),
// "Sep 2009 – Dec 2012". Shared by build.mjs (renders them) and audit-catalog.mjs
// (catalogues them), so the catalogued string is the rendered one.
//
// Dates are entities: they are not translated, they are rendered per locale. A locale
// build (SITE_LOCALE, see scripts/copy-locale.mjs) calls setDateLocale once, before any
// page renders; month names then come from Intl, never from a string typed here. The
// open-range word ("present") is copy, so the locale build passes its translated atom
// (date.present) in; without one it stays English, and check-locale-coverage reports it.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
let locale = "en";
let present = "present";
let monthFmt = null;
export const setDateLocale = (tag, presentWord) => {
  locale = tag || "en";
  if (presentWord) present = presentWord;
  monthFmt = locale === "en" ? null : new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", timeZone: "UTC" });
};
export const fmtDate = (iso) => {
  if (!iso) return "";
  const m = String(iso).match(/^(\d{4})(?:-(\d{2}))?/);
  if (!m) return String(iso);
  if (monthFmt && m[2]) return monthFmt.format(new Date(Date.UTC(+m[1], +m[2] - 1, 1)));
  return m[2] ? `${MONTHS[+m[2] - 1]} ${m[1]}` : m[1];
};
export const fmtRange = (start, end) =>
  start ? `${fmtDate(start)} – ${end ? fmtDate(end) : present}` : (end ? fmtDate(end) : "");
