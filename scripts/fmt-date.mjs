// JSON Resume dates are ISO (YYYY or YYYY-MM); render them the way the human page reads.
// "2025" → "2025"; "2023-10" → "Oct 2023". fmtRange: "Oct 2023 – present" (no endDate),
// "Sep 2009 – Dec 2012". Shared by build.mjs (renders them) and audit-catalog.mjs
// (catalogues them), so the catalogued string is the rendered one.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const fmtDate = (iso) => {
  if (!iso) return "";
  const m = String(iso).match(/^(\d{4})(?:-(\d{2}))?/);
  if (!m) return String(iso);
  return m[2] ? `${MONTHS[+m[2] - 1]} ${m[1]}` : m[1];
};
export const fmtRange = (start, end) =>
  start ? `${fmtDate(start)} – ${end ? fmtDate(end) : "present"}` : (end ? fmtDate(end) : "");
