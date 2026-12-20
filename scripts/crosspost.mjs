#!/usr/bin/env node
// crosspost — package a published post for dev.to and Hashnode, canonical to this site.
//
//   npm run build && node scripts/crosspost.mjs <slug>          write payloads, send nothing
//   node scripts/crosspost.mjs <slug> --dist dist --out DIR     same, other paths
//
// POSSE: robertdelanghe.dev/blog/<slug> stays the canonical copy. This script reads the
// post's Markdown twin that build.mjs already rendered (dist/blog/<slug>.md, tokens like
// {{email}} resolved, so there is no second interpolation to drift) and the frontmatter
// in posts/<slug>.md, and writes two request bodies to DIR (default dist/cross-post/<slug>):
//
//   devto.json     body for POST https://dev.to/api/articles, published:false (lands as a
//                  dev.to draft), canonical_url set to the site
//   hashnode.md    PRIMARY Hashnode path, by hand: front matter (title, subtitle, canonical
//                  URL, tags) then the body. Paste the body into Hashnode's editor and set
//                  the canonical URL (originalArticleURL) in the post settings.
//   hashnode.json  FALLBACK, needs Hashnode Pro: a GraphQL createDraft body. Send it with a
//                  PAT, in the author's own signed-in shell only:
//                    op read op://Personal/hashnode-api/credential
//                  (agent service accounts cannot read the Personal vault). The same fields
//                  (title, subtitle, contentMarkdown, originalArticleURL) are the input to
//                  Hashnode's MCP server, also Pro; see docs/distribution-plan.md.
//
// It makes no network call and needs no key. Sending dev.to is a separate, later step that
// needs op://Personal/devto-api/credential; the body text is the author's post unchanged,
// plus one "Originally published at" line.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const SITE = "https://robertdelanghe.dev";

/** The twin opens with title, summary, byline; the cross-post sites render their own. */
export function stripTwinHeader(md) {
  const lines = md.split("\n");
  const by = lines.findIndex((l) => /^\d{4}-\d{2}-\d{2} · /.test(l));
  if (by < 0 || by > 8) return md.trim();
  return lines.slice(by + 1).join("\n").trim();
}

/** Root-relative links would break off-site; make them absolute. */
export const absolutize = (md) => md.replace(/\]\((\/[^)\s]*)\)/g, (_, p) => `](${SITE}${p})`);

/** dev.to tags: at most 4, lowercase alphanumeric. */
export const devtoTags = (tags = []) => [...new Set(tags.map((t) => t.toLowerCase().replace(/[^a-z0-9]/g, "")).filter(Boolean))].slice(0, 4);

export function payloads({ slug, meta, twin }) {
  const canonical = `${SITE}/blog/${slug}`;
  const body = `${absolutize(stripTwinHeader(twin))}\n\n---\n\n*Originally published at [${canonical.replace(/^https:\/\//, "")}](${canonical}).*\n`;
  const tags = Array.isArray(meta.tags) ? meta.tags : [];
  const q = (v) => JSON.stringify(String(v ?? ""));
  const paste = `---\ntitle: ${q(meta.title)}\nsubtitle: ${q(meta.description)}\ncanonical_url: ${canonical}\ntags: [${tags.map(q).join(", ")}]\n---\n\n${body}`;
  return {
    canonical,
    hashnodePaste: paste,
    devto: { article: { title: meta.title, body_markdown: body, published: false, canonical_url: canonical, description: meta.description, tags: devtoTags(tags) } },
    hashnode: {
      query: "mutation CreateDraft($input: CreateDraftInput!) { createDraft(input: $input) { draft { id } } }",
      variables: { input: { title: meta.title, subtitle: meta.description, contentMarkdown: body, originalArticleURL: canonical, publicationId: "<HASHNODE_PUBLICATION_ID>", tags: tags.map((t) => ({ slug: t, name: t })) } },
    },
  };
}

function frontmatter(raw) {
  const m = /^---\n([\s\S]*?)\n---/.exec(raw);
  const meta = {};
  for (const line of (m ? m[1] : "").split("\n")) {
    const mm = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!mm) continue;
    let v = mm[2].trim();
    meta[mm[1]] = /^\[.*\]$/.test(v) ? v.slice(1, -1).split(",").map((s) => s.trim()).filter(Boolean) : v.replace(/^["']|["']$/g, "");
  }
  return meta;
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const slug = args.find((a, i) => !a.startsWith("--") && !["--dist", "--out"].includes(args[i - 1]));
  if (!slug) { console.error("usage: crosspost.mjs <slug> [--dist dist] [--out DIR]"); process.exit(2); }
  const dist = opt("--dist", "dist");
  const out = opt("--out", join(dist, "cross-post", slug));
  const meta = frontmatter(await readFile(join("posts", `${slug}.md`), "utf8"));
  let twin;
  try { twin = await readFile(join(dist, "blog", `${slug}.md`), "utf8"); }
  catch { console.error(`no ${join(dist, "blog", `${slug}.md`)}: run npm run build first`); process.exit(2); }
  const p = payloads({ slug, meta, twin });
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "devto.json"), JSON.stringify(p.devto, null, 2) + "\n");
  await writeFile(join(out, "hashnode.json"), JSON.stringify(p.hashnode, null, 2) + "\n");
  await writeFile(join(out, "hashnode.md"), p.hashnodePaste);
  console.log(`canonical: ${p.canonical}`);
  console.log(`wrote ${join(out, "hashnode.md")} (Hashnode, by hand: paste the body, set the canonical URL in post settings)`);
  console.log(`wrote ${join(out, "devto.json")} (dev.to draft, tags: ${p.devto.article.tags.join(", ") || "none"})`);
  console.log(`wrote ${join(out, "hashnode.json")} (fallback, needs Hashnode Pro)`);
  console.log("Nothing was sent. Sending dev.to needs your dev.to key; Hashnode is pasted by hand: docs/distribution-plan.md.");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
