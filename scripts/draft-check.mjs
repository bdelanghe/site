#!/usr/bin/env node
// draft-check — margin notes on a draft, never edits to it (docs/writing-workflow.md).
//
//   node scripts/draft-check.mjs drafts/<slug>/draft.md            notes, exit 0
//   node scripts/draft-check.mjs drafts/<slug>/draft.md --links    also fetch every link
//   node scripts/draft-check.mjs drafts/<slug>/draft.md --strict   exit 1 on any blocker
//   node scripts/draft-check.mjs drafts/<slug>/research.md --links --no-frontmatter
//
// The writing is the author's. This script reads the draft and prints notes in the
// form `file:line  [kind] note`, for the author to accept or reject. It never writes
// to the draft, never proposes replacement sentences, and has no --fix.
//
// What it checks:
//   prompt    a `TODO(you):` writing prompt is still in the draft (blocker)
//   private   text that looks like private infrastructure: tailnet hostnames,
//             CGNAT addresses, home-directory paths, secret references (blocker)
//   denylist  a term from the author's own local denylist (blocker). The list lives
//             OUTSIDE this public repo, at $SITE_WRITING_DENYLIST or
//             $XDG_CONFIG_HOME/site-writing/denylist.txt (one term per line, # comments),
//             so the private names it guards are never committed here.
//   frontmatter  missing title/date/description, or a description over 160 chars
//   link      with --links: a link that does not answer 2xx/3xx (note, not blocker)
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Generic shapes of private-infrastructure facts. Names go in the local denylist.
export const PRIVATE_PATTERNS = [
  { re: /\b[\w-]+\.[\w-]+\.ts\.net\b/i, why: "a tailnet hostname" },
  { re: /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/, why: "a CGNAT / tailnet address" },
  { re: /(?:\/Users\/|\/home\/)[\w.-]+\//, why: "a home-directory path" },
  { re: /~\/\.(?:local|config|ssh)\b/, why: "a path into a private dotfile directory" },
  { re: /\bop:\/\/[^\s)]+/, why: "a password-manager secret reference" },
  { re: /\b(?:ghp|gho|github_pat|sk-ant|sk)_[A-Za-z0-9_-]{16,}/, why: "something shaped like an API token" },
  { re: /\bsk-(?:ant-(?:api|admin)\d{2}|proj|svcacct)-[A-Za-z0-9_-]{16,}/, why: "something shaped like an Anthropic or OpenAI API key" },
];

const PROMPT = /TODO\(you\):/;

export function parseFrontmatter(raw) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(raw);
  if (!m) return { meta: null, offset: 0 };
  const meta = {};
  for (const line of m[1].split("\n")) {
    const mm = /^([\w-]+):\s*(.*)$/.exec(line);
    if (mm) meta[mm[1]] = mm[2].trim().replace(/^["']|["']$/g, "");
  }
  return { meta, offset: m[0].split("\n").length - 1 };
}

/** Notes for one draft's text. Pure: no file or network access. */
export function checkText(raw, denylist = [], { frontmatter = true } = {}) {
  const notes = [];
  const lines = raw.split("\n");
  const terms = denylist.map((t) => t.trim()).filter((t) => t && !t.startsWith("#"));
  lines.forEach((line, i) => {
    const n = i + 1;
    if (PROMPT.test(line)) notes.push({ line: n, kind: "prompt", blocker: true, note: "writing prompt still here; answer it in your words or delete it" });
    for (const p of PRIVATE_PATTERNS) {
      if (p.re.test(line)) notes.push({ line: n, kind: "private", blocker: true, note: `looks like ${p.why}; describe the pattern instead` });
    }
    for (const t of terms) {
      if (line.toLowerCase().includes(t.toLowerCase())) notes.push({ line: n, kind: "denylist", blocker: true, note: "a term from your local denylist; describe it generically" });
    }
  });
  const { meta } = parseFrontmatter(raw);
  if (!frontmatter) return notes;
  if (!meta) notes.push({ line: 1, kind: "frontmatter", blocker: true, note: "no frontmatter block" });
  else {
    for (const k of ["title", "date", "description"]) {
      if (!meta[k]) notes.push({ line: 1, kind: "frontmatter", blocker: true, note: `missing ${k}` });
    }
    if (meta.description && meta.description.length > 160) notes.push({ line: 1, kind: "frontmatter", blocker: false, note: `description is ${meta.description.length} chars; the feed and meta tags want 160 or fewer` });
  }
  return notes;
}

export function links(raw) {
  const out = [];
  raw.split("\n").forEach((line, i) => {
    for (const m of line.matchAll(/https?:\/\/[^\s)>\]"']+/g)) out.push({ line: i + 1, url: m[0].replace(/[.,;:]+$/, "") });
  });
  return out;
}

async function loadDenylist() {
  const path = process.env.SITE_WRITING_DENYLIST || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "site-writing", "denylist.txt");
  try { return { path, terms: (await readFile(path, "utf8")).split("\n") }; } catch { return { path, terms: null }; }
}

async function checkLink(url) {
  for (const method of ["HEAD", "GET"]) {
    try {
      const r = await fetch(url, { method, redirect: "follow", signal: AbortSignal.timeout(15000), headers: { "user-agent": "site-draft-check", accept: "text/html,application/xhtml+xml,application/pdf,*/*;q=0.8" } });
      if (r.ok) return null;
      if (method === "GET") return `answered ${r.status}`;
    } catch (e) {
      if (method === "GET") return `did not load (${e.cause?.code || e.name})`;
    }
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) { console.error("usage: draft-check.mjs <draft.md> [--links] [--strict]"); process.exit(2); }
  const raw = await readFile(file, "utf8");
  const deny = await loadDenylist();
  const notes = checkText(raw, deny.terms || [], { frontmatter: !args.includes("--no-frontmatter") });
  if (args.includes("--links")) {
    for (const l of links(raw)) {
      const bad = await checkLink(l.url);
      if (bad) notes.push({ line: l.line, kind: "link", blocker: false, note: `${l.url} ${bad}` });
    }
  }
  notes.sort((a, b) => a.line - b.line);
  for (const n of notes) console.log(`${file}:${n.line}  [${n.kind}${n.blocker ? ", blocker" : ""}] ${n.note}`);
  if (!deny.terms) console.log(`note: no local denylist at ${deny.path}; only the generic private-fact patterns ran`);
  const blockers = notes.filter((n) => n.blocker).length;
  console.log(`${notes.length} note(s), ${blockers} blocker(s). Nothing in the draft was changed.`);
  if (args.includes("--strict") && blockers) process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
