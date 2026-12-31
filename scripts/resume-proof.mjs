#!/usr/bin/env node
// The résumé publish boundary, proven in CI (site#374). Each check runs a command,
// captures its exit code and combined output to <outDir>/<name>.{cmd,exit,log}, and
// the run ends with <outDir>/SHA256SUMS over every file. Exits 1 if any check
// disagrees with its expectation; every check runs either way.
//
//   tests      node --test scripts/resume-from-facto.test.mjs   expect exit 0
//   check      resume-from-facto.mjs --check                    expect exit 0
//   build      node build.mjs, then no `_source`/`_worklog` in dist/
//   d1         a scratch copy with meta._source put back: build must fail and
//              write no resume.json (the boundary refuses `_` meta notes)
//   education  the education line in dist/ HTML against the composite row his sign record
//              names (copy graph, education[0].area); resume.json's studyType and area
//              against the two signed fields
//   separator-diff  every dist line the ", " -> " " degree join changes is the education
//              line, or a digest over changed bytes (listed as DIGEST); nothing else changes
//   mutation-*  seven reverted guarantees for withheld Accounts; each must fail the tests
//   planted-hit  a held account's URL at a path that is not exempt fails --check
//   planted-nested  the URL in nested proof/ and result/ folders, any extension, and written
//                without a scheme, in upper case, with a query or percent-encoded fails --check
//   planted-link  a symlink to the exempt card, a dangling link naming the URL, and a linked
//                folder holding it each fail --check
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const root = process.cwd();
const out = resolve(root, process.argv[2] ?? "proof");
mkdirSync(out, { recursive: true });
const ATTESTED_ROW = "BA Architecture & Sculpture";
let failed = false;

function record(name, cmd, exit, log, ok) {
  writeFileSync(join(out, `${name}.cmd`), cmd + "\n");
  writeFileSync(join(out, `${name}.exit`), `${exit}\n`);
  writeFileSync(join(out, `${name}.log`), log);
  writeFileSync(join(out, `${name}.verdict`), ok ? "PASS\n" : "FAIL\n");
  if (!ok) failed = true;
  console.log(`${ok ? "PASS" : "FAIL"} ${name} (exit ${exit})`);
}

function run(name, cmd, args, cwd, expectExit) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 << 20 });
  const exit = r.status ?? -1;
  const log = (r.stdout ?? "") + (r.stderr ?? "");
  const ok = expectExit === "nonzero" ? exit !== 0 : exit === expectExit;
  record(name, [cmd, ...args].join(" "), exit, log, ok);
  return { exit, ok };
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
}

run("tests", "node", ["--test", "scripts/resume-from-facto.test.mjs"], root, 0);
run("check", "node", ["scripts/resume-from-facto.mjs", "--check"], root, 0);

const build = run("build", "node", ["build.mjs"], root, 0);
if (build.ok) {
  const hits = walk(join(root, "dist")).flatMap((f) => {
    const t = readFileSync(f, "latin1");
    return ["_source", "_worklog"].filter((k) => t.includes(`"${k}"`)).map((k) => `${relative(root, f)}: ${k}`);
  });
  record("dist-grep", 'grep dist/ for "_source" and "_worklog" keys', hits.length, hits.join("\n") + "\n", hits.length === 0);
}

// A scratch copy of the tree (no node_modules, dist, proof or .git; node_modules linked).
function scratchCopy(tag) {
  const dir = mkdtempSync(join(tmpdir(), `resume-${tag}-`));
  cpSync(root, dir, { recursive: true, filter: (s) => !/\/(node_modules|dist|proof|\.git)(\/|$)/.test(s.slice(root.length)) });
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  return dir;
}
const sh = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 << 20 });
  return { exit: r.status ?? -1, log: (r.stdout ?? "") + (r.stderr ?? "") };
};
// Replace `from` (which must occur exactly once) in a scratch file.
function patch(dir, file, from, to) {
  const t = readFileSync(join(dir, file), "utf8");
  if (t.split(from).length !== 2) throw new Error(`${file}: expected exactly one ${JSON.stringify(from)}`);
  writeFileSync(join(dir, file), t.replace(from, to));
}

// D1: meta._source put back into data/profile.json.
const d1dir = scratchCopy("d1");
const profile = JSON.parse(readFileSync(join(d1dir, "data", "profile.json"), "utf8"));
profile.meta = { ...profile.meta, _source: "d1 probe: a `_` meta note must not publish" };
writeFileSync(join(d1dir, "data", "profile.json"), JSON.stringify(profile, null, 2) + "\n");
const d1 = sh("node", ["build.mjs"], d1dir);
// It must fail for the right reason: the boundary's refusal, not some other error.
record("d1-build", "node build.mjs  # scratch copy, meta._source added", d1.exit, d1.log,
  d1.exit !== 0 && d1.log.includes("meta carries internal notes (_source)"));
const leaked = existsSync(join(d1dir, "dist", "resume.json"));
record("d1-no-resume-json", "test ! -e <scratch>/dist/resume.json", leaked ? 1 : 0, leaked ? "dist/resume.json was written\n" : "absent\n", !leaked);

if (build.ok) {
  // Education: the rendered line against his attested row; resume.json's two fields against
  // the two signed facts (studyType on the Education entity, area the signed CopyString).
  const doc = JSON.parse(readFileSync(join(root, "dist", "resume.json"), "utf8"));
  const ed = doc.education?.[0] ?? {};
  const decode = (x) => x.replace(/&amp;/g, "&");
  const html = ["index.html", "resume.html"].map((f) => [f, readFileSync(join(root, "dist", f), "utf8")]);
  const htmlLines = html.flatMap(([f, t]) => [...t.matchAll(/BA[^<"]{0,4}Architecture (?:&amp;|&) Sculpture/g)].map((m) => `${f}: ${decode(m[0])}`));
  const okEdu = ed.studyType === "BA" && ed.area === "Architecture & Sculpture" &&
    htmlLines.length > 0 && htmlLines.every((l) => l.endsWith(`: ${ATTESTED_ROW}`));
  record("education", "compare the dist education line to the attested row", okEdu ? 0 : 1,
    [`attested row: ${ATTESTED_ROW}`, `resume.json studyType: ${ed.studyType}`, `resume.json area: ${ed.area}`,
      "html (entities decoded; & is &amp; in markup):", ...htmlLines].join("\n") + "\n", okEdu);

  // Every rendered line the separator change touches: build once more with the old ", "
  // join and compare dist file by file. A changed line must be the education line, and
  // nothing else in the file may change.
  const sepdir = scratchCopy("sep");
  patch(sepdir, "scripts/fmt-degree.mjs", '.join(" ")', '.join(", ")');
  const sb = sh("node", ["build.mjs"], sepdir);
  const lines = [];
  let okSep = sb.exit === 0;
  if (!okSep) lines.push("baseline build failed:", sb.log);
  else for (const f of walk(join(root, "dist")).map((x) => relative(join(root, "dist"), x))) {
    const before = existsSync(join(sepdir, "dist", f)) ? readFileSync(join(sepdir, "dist", f), "utf8") : null;
    const after = readFileSync(join(root, "dist", f), "utf8");
    if (before === after) continue;
    const a = (before ?? "").split("\n"), b = after.split("\n");
    if (before === null || a.length !== b.length) { okSep = false; lines.push(`${f}: file added or line count changed`); continue; }
    for (let n = 0; n < b.length; n++) {
      if (a[n] === b[n]) continue;
      const expected = b[n].replaceAll(ATTESTED_ROW, "BA, Architecture & Sculpture").replaceAll("BA Architecture &amp; Sculpture", "BA, Architecture &amp; Sculpture");
      const edu = expected === a[n] && decode(b[n]).includes(ATTESTED_ROW);
      // A digest of bytes that changed (the _headers Repr-Digest of a page, the build.mjs
      // hash on /provenance) changes with them. Such a line passes only if it is equal once
      // every digest is masked, and it is listed as DIGEST for the reviewer.
      const mask = (x) => x.replace(/sha-256=:[A-Za-z0-9+/=]+:/g, "sha-256=:…:").replace(/sha256:[0-9a-f]{8,}…?/g, "sha256:…");
      const digest = !edu && mask(a[n]) === mask(b[n]);
      if (!edu && !digest) okSep = false;
      lines.push(`${edu ? "EDU   " : digest ? "DIGEST" : "BAD   "} ${f}:${n + 1}`, `  - ${a[n].slice(0, 400)}`, `  + ${b[n].slice(0, 400)}`);
    }
  }
  record("separator-diff", "diff dist built with the old \", \" join against this head's dist", okSep ? 0 : 1, lines.join("\n") + "\n", okSep);
}

// Withheld Accounts (site#387). Each mutation reverts one guarantee in a scratch copy; the
// résumé tests must then fail. The planted check puts the ojigi card URL (a held account's
// URL, allowed only in the exempt data/ojigi.json) at another path; --check must fail there.
const MUTATIONS = [
  ["mutation-snapshot-props", "withheld leaves SNAPSHOT_PROPS", '  "withheld",\n];', "];"],
  ["mutation-equals-true", "the release check reverts to === true", "const releasedAccount = (v) => v.props.withheld === false;", "const releasedAccount = (v) => v.props.withheld !== true;"],
  ["mutation-missing-key", "deleting the key releases a registry-held Account", "const heldBefore = (v, held) => (held?.accounts ?? []).some((e) => e.iri === sha256(v.props.iri));", "const heldBefore = () => false;"],
  ["mutation-exempt-all", "the leak scan skips every path", "    if (exempt.has(rel)) continue;", "    continue;"],
  ["mutation-unanchored-skip", "the leak scan skips skip-named folders at any depth", "    if (!rel && SCAN_SKIP_ROOT.includes(e.name)) continue;", "    if (SCAN_SKIP_ROOT.includes(e.name)) continue;"],
  ["mutation-extension-filter", "the leak scan reads only some extensions", "    else if (e.isFile()) out.push(r);", "    else if (e.isFile() && /\\.(json|md|mjs)$/.test(e.name)) out.push(r);"],
  ["mutation-drop-links", "the leak scan silently drops symlinks", "    else refused.push(r);", ""],
];
for (const [name, what, from, to] of MUTATIONS) {
  const dir = scratchCopy(name);
  patch(dir, "scripts/resume-from-facto.mjs", from, to);
  const r = sh("node", ["--test", "scripts/resume-from-facto.test.mjs"], dir);
  record(name, `node --test scripts/resume-from-facto.test.mjs  # mutated: ${what}`, r.exit, r.log, r.exit !== 0);
}
{
  const dir = scratchCopy("planted");
  const card = JSON.parse(readFileSync(join(dir, "data", "ojigi.json"), "utf8")).card;
  writeFileSync(join(dir, "data", "planted.json"), JSON.stringify({ planted: card }) + "\n");
  const r = sh("node", ["scripts/resume-from-facto.mjs", "--check"], dir);
  record("planted-hit", "node scripts/resume-from-facto.mjs --check  # ojigi card URL planted at data/planted.json", r.exit,
    r.log.replaceAll(card, "<card>"), r.exit !== 0 && r.log.includes("data/planted.json: carries a withheld account's URL") && !r.log.includes(card));
}
// Nested folders named like a root skip, files of any extension, and the card URL written
// without its scheme, in upper case, with a query, or percent-encoded: each must fail --check.
{
  const dir = scratchCopy("planted-nested");
  const card = JSON.parse(readFileSync(join(dir, "data", "ojigi.json"), "utf8")).card;
  const bare = card.replace(/^https?:\/\//, "");
  const plants = {
    "scripts/proof/planted.json": JSON.stringify({ planted: card }),
    "data/result/planted.jsonld": JSON.stringify({ "@id": card }),
    "contract/planted.ttl": `<${card}> a <x:y> .`,
    "planted.jsonc": `// ${bare}`,
    "scripts/planted.sh": `curl ${card.toUpperCase()}`,
    "posts/planted-query.md": `${card}?utm_source=x`,
    "posts/planted-pct.md": encodeURIComponent(card),
  };
  for (const [rel, body] of Object.entries(plants)) { mkdirSync(join(dir, dirname(rel)), { recursive: true }); writeFileSync(join(dir, rel), body + "\n"); }
  const r = sh("node", ["scripts/resume-from-facto.mjs", "--check"], dir);
  const log = r.log.replaceAll(card, "<card>").replaceAll(bare, "<bare>");
  const named = Object.keys(plants).every((rel) => r.log.includes(`${rel}: carries a withheld account's URL`));
  record("planted-nested", `node scripts/resume-from-facto.mjs --check  # card planted at ${Object.keys(plants).join(", ")}`, r.exit,
    log, r.exit !== 0 && named && !r.log.includes(bare) && !r.log.toLowerCase().includes(bare.toLowerCase()));
}

// Symlinks: exempt bytes linked to a non-exempt path, the URL as a dangling link's target,
// and a linked folder holding a plant. Each must fail --check by name, never printing the URL.
{
  const dir = scratchCopy("planted-link");
  const card = JSON.parse(readFileSync(join(dir, "data", "ojigi.json"), "utf8")).card;
  const bare = card.replace(/^https?:\/\//, "");
  mkdirSync(join(dir, "linked-target"), { recursive: true });
  writeFileSync(join(dir, "linked-target", "planted.json"), JSON.stringify({ planted: card }) + "\n");
  symlinkSync("ojigi.json", join(dir, "data", "alias.json"));
  symlinkSync(card, join(dir, "posts", "planted-dangling"));
  symlinkSync("../linked-target", join(dir, "scripts", "planted-dir"));
  const links = ["data/alias.json", "posts/planted-dangling", "scripts/planted-dir"];
  const r = sh("node", ["scripts/resume-from-facto.mjs", "--check"], dir);
  const log = r.log.replaceAll(card, "<card>").replaceAll(bare, "<bare>");
  const named = links.every((rel) => r.log.includes(`${rel}: is a symlink or other non-regular file`));
  record("planted-link", `node scripts/resume-from-facto.mjs --check  # symlinks at ${links.join(", ")}`, r.exit,
    log, r.exit !== 0 && named && !r.log.toLowerCase().includes(bare.toLowerCase()));
}

const sums = readdirSync(out).filter((f) => f !== "SHA256SUMS").sort()
  .map((f) => `${createHash("sha256").update(readFileSync(join(out, f))).digest("hex")}  ${f}`);
writeFileSync(join(out, "SHA256SUMS"), sums.join("\n") + "\n");
process.exit(failed ? 1 : 0);
