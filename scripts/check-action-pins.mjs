#!/usr/bin/env node
// action-pin gate — every `uses:` under .github/ names a full 40-hex commit SHA.
//
// A tag such as `@v7` is a pointer its owner can move to any commit, and the job
// then runs whatever it points at with the job's token. cards.yml ran
// peter-evans/create-pull-request@v7 while holding contents: write and
// pull-requests: write (site#288), four lines below an actions/checkout that was
// already pinned. Nothing checked, so the one unpinned action was the one with the
// most authority. Pin by SHA and keep the release as a trailing comment:
//
//   uses: owner/repo@<40-hex sha> # vX.Y.Z
//
// Exempt: `./…` calls (this repo's own files). A `docker://` image must be pinned
// by digest (`@sha256:…`) instead.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const USES = /^[ \t]*(?:-[ \t]+)?uses:[ \t]*["']?([^"'\s#]+)/gm;
const SHA = /@[0-9a-f]{40}$/;
const DIGEST = /^docker:\/\/.+@sha256:[0-9a-f]{64}$/;

async function* yamlFiles(dir) {
  for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* yamlFiles(p);
    else if (/\.ya?ml$/.test(e.name)) yield p;
  }
}

let checked = 0;
const bad = [];
for await (const f of yamlFiles(".github")) {
  const src = await readFile(f, "utf8");
  for (const m of src.matchAll(USES)) {
    const ref = m[1];
    if (ref.startsWith("./")) continue;
    checked++;
    if (ref.startsWith("docker://") ? DIGEST.test(ref) : SHA.test(ref)) continue;
    bad.push(`  ✗ ${f}:${src.slice(0, m.index).split("\n").length}  ${ref}`);
  }
}

if (bad.length) {
  console.error(bad.join("\n"));
  console.error(
    `\n✗ action-pins: ${bad.length} of ${checked} action reference(s) are not pinned to a commit SHA.\n` +
      "\n  Resolve the release to its commit and keep the version as a comment:\n" +
      "    gh api repos/OWNER/REPO/commits/vX.Y.Z --jq .sha\n" +
      "    uses: OWNER/REPO@<sha> # vX.Y.Z\n",
  );
  process.exit(1);
}
console.log(`✓ action-pins: ${checked} action reference(s) across .github/ are pinned to a commit SHA.`);
