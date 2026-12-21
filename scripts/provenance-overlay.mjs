// provenance-overlay — a local page (never published) that draws each placed atom over a
// screenshot of its page, outlined by class, with the same data as an accessible table.
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const shot = (pg) => `${pg === "/" ? "home" : pg.slice(1).replace(/\//g, "-")}.png`;

export const renderOverlay = (report) => {
  const sections = Object.entries(report.pages).map(([pg, r]) => {
    const dupIds = new Set(r.duplicated.flatMap((d) => d.ids).filter(Boolean));
    const cls = (a) => (a.class === "noProvenance" ? "noprov" : dupIds.has(a.src) && a.kind !== "style" ? "dup" : "used");
    const boxes = r.atoms.filter((a) => a.box && a.box.w && a.box.h).map((a) =>
      `<div class="b ${cls(a)} k-${a.kind}" style="left:${a.box.x}px;top:${a.box.y}px;width:${a.box.w}px;height:${a.box.h}px" title="${esc(`${cls(a)} · ${a.kind}${a.prop ? ` ${a.prop}=${a.value}` : ""} · ${a.src || a.reason}`)}"></div>`).join("");
    const rows = r.atoms.filter((a) => a.kind !== "style" || a.class === "noProvenance").map((a) =>
      `<tr class="${cls(a)}"><td>${cls(a)}</td><td>${a.kind}${a.attr ? ` (${esc(a.attr)})` : ""}${a.prop ? ` ${esc(a.prop)}: ${esc(a.value)}` : ""}</td><td>${esc((a.text || "").slice(0, 90))}</td><td><code>${esc(a.src || "—")}</code>${a.method ? ` <small>${a.method}</small>` : ""}${a.reason ? `<br><small>${esc(a.reason)}</small>` : ""}</td><td>${a.box ? `${a.box.x},${a.box.y} ${a.box.w}×${a.box.h}` : "page"}</td></tr>`).join("");
    const c = r.counts;
    return `<section id="p${esc(pg.replace(/\W/g, "") || "home")}">
<h2>${esc(pg)}</h2>
<p>${esc(r.statement)}</p>
<p>Used ${c.used} (${c.usedNodes} graph nodes, ${c.usedTokens} tokens) · Unused ${c.unused} nodes, ${c.unusedTokens} tokens · Duplicated ${c.duplicated} · No provenance ${c.noProvenance} (text ${c.noProvenanceByKind.text}, attribute ${c.noProvenanceByKind.attr}, style ${c.noProvenanceByKind.style})</p>
<div class="stage" style="width:${r.size.w}px;height:${r.size.h}px"><img src="${shot(pg)}" alt="Screenshot of ${esc(pg)}" width="${r.size.w}">${boxes}</div>
<details><summary>Unused graph nodes (${r.unused.graph.length}) and tokens (${r.unused.tokens.length})</summary><ul>${r.unused.graph.map((u) => `<li><code>${esc(u.id)}</code> ${esc(u.kind)} ${esc((u.value || "(empty slot)").slice(0, 80))}</li>`).join("")}</ul><p>${r.unused.tokens.map((t) => `<code>${esc(t)}</code>`).join(" ")}</p></details>
<details><summary>Duplicated (${r.duplicated.length})</summary><ul>${r.duplicated.map((d) => `<li>${esc(d.type)}: ${d.ids.map((i) => `<code>${esc(i || "untagged")}</code>`).join(" + ")}${d.count ? ` ×${d.count}` : ""}${d.text ? ` — ${esc([].concat(d.text).join(" | "))}` : ""}</li>`).join("")}</ul></details>
<details><summary>Atoms table (style atoms listed only when unsourced)</summary><table><thead><tr><th>Class</th><th>Atom</th><th>Text</th><th>Node</th><th>Box</th></tr></thead><tbody>${rows}</tbody></table></details>
</section>`;
  }).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Provenance placement — ${esc(report.site)} @ ${esc(report.commit.slice(0, 12))}</title>
<style>
body{font:14px/1.45 system-ui,sans-serif;margin:24px;color:#16221C;background:#fff}
h1{font-size:20px}h2{font-size:17px;margin-top:40px;border-top:1px solid #888374;padding-top:12px}
.legend span{display:inline-block;margin-right:16px}.legend i{display:inline-block;width:14px;height:10px;margin-right:4px;vertical-align:middle}
.stage{position:relative;outline:1px solid #ccc;margin:12px 0}.stage img{display:block}
.b{position:absolute;box-sizing:border-box;pointer-events:auto}
.used{outline:1.5px solid #0C5A42}.dup{outline:2px solid #8C5818;background:rgba(200,144,47,.12)}.noprov{outline:2px solid #C0261A;background:rgba(192,38,26,.10)}
.k-style{display:none}body:has(#show-style:checked) .k-style.noprov{display:block;outline-style:dashed}
body:has(#hide-used:checked) .b.used{display:none}
i.used{background:#0C5A42}i.dup{background:#8C5818}i.noprov{background:#C0261A}
table{border-collapse:collapse;font-size:12px}td,th{border-bottom:1px solid #ddd;padding:3px 6px;text-align:left;vertical-align:top}tr.noprov td:first-child{color:#C0261A;font-weight:600}tr.dup td:first-child{color:#8C5818}
code{font-size:11px}
</style></head><body>
<h1>Provenance placement: ${esc(report.site)} at ${esc(report.commit.slice(0, 12))}</h1>
<p>Local review page. Not part of the site and not published. Each outline is one atom placed on the page: a text run, an attribute, or (dashed, when shown) a computed style value.</p>
<p class="legend"><span><i class="used"></i>used: a graph node</span><span><i class="dup"></i>duplicated</span><span><i class="noprov"></i>no provenance</span>
<label><input type="checkbox" id="show-style"> show unsourced style values</label> <label><input type="checkbox" id="hide-used"> hide used</label></p>
<p>Graph: ${report.graph ? `${report.graph.vertices} vertices, ${report.graph.edges} edges` : "none supplied"}. Activity: <code>${esc(report.activity)}</code>.</p>
${sections}
</body></html>
`;
};
