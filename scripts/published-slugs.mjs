#!/usr/bin/env node
// published-slugs.mjs — print the file stem of every published post (posts/<stem>.md
// whose target is dev or absent), one per line. cards.yml loops over these so a draft
// post never gets a social card generated and proposed in a PR (site#359).
//
// Usage: node scripts/published-slugs.mjs [posts-dir]
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { publishedPostStems } from "../posts.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
for (const s of await publishedPostStems(process.argv[2] || join(root, "posts"))) console.log(s);
