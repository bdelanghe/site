#!/usr/bin/env node
// Social-card budget (site#286): every og:image card in assets/cards/ must be
// 1200x630 and at most BUDGET bytes.
//
// The cards exist only to be fetched by link unfurlers, several of which cap the
// size or time of an og:image fetch, so a heavy card is the one asset whose weight
// directly breaks what it was made for. They shipped at about 620 KB each because
// nothing measured them. scripts/shrink-card.sh brings them to 43-51 KB; the budget
// is under twice the brand lockup's 34 KB, so a card that comes back unshrunk (or
// a design the 24-colour palette can't hold) fails here instead of shipping.
//
// Runs in brand-checks on every PR, and in cards.yml before it opens a PR (that PR
// is pushed with GITHUB_TOKEN, so no PR workflow would run on it).
import { readdir, readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const BUDGET = 64 * 1024;
const WIDTH = 1200, HEIGHT = 630;
const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "assets", "cards");

const files = (await readdir(dir)).filter((f) => f.endsWith(".png")).sort();
let bad = 0;
for (const f of files) {
  const buf = await readFile(join(dir, f));
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20); // IHDR follows the 8-byte signature
  const problems = [];
  if (buf.length > BUDGET) problems.push(`${buf.length} B is over the ${BUDGET} B budget (run scripts/shrink-card.sh)`);
  if (w !== WIDTH || h !== HEIGHT) problems.push(`${w}x${h}, not ${WIDTH}x${HEIGHT}`);
  if (problems.length) { bad++; console.error(`✗ assets/cards/${f}: ${problems.join("; ")}`); }
  else console.log(`✓ assets/cards/${f}: ${buf.length} B, ${w}x${h}`);
}
if (!files.length) console.log("✓ card-budget: no cards in assets/cards/");
else if (bad) { console.error(`✗ card-budget: ${bad} of ${files.length} card(s) over budget or misshapen.`); process.exit(1); }
else console.log(`✓ card-budget: ${files.length} card(s), each ${WIDTH}x${HEIGHT} and within ${BUDGET} B.`);
