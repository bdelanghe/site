# Writing workflow

The posts on this blog are written by me: my words, my sentences, what I think. Tools help in three ways only. They **gather** material, **check** the draft, and **package** the finished post. They never write or rewrite prose. Anything a tool has to say about the writing comes as a margin note, which I accept or reject by hand.

```
gather ──► research.md          (tools write here)
              │
              ▼
write  ──► draft.md             (only I write here)
              │
check  ──► margin notes         (printed, never applied)
              │
              ▼
promote ─► posts/<slug>.md ──► PR ──► merge = publish (canonical)
                                          │
package ─────────────────────────────────►├─► dev.to / Hashnode drafts (canonical_url → here)
                                          └─► WebSub ping, feeds (deploy does this)
```

## 1. Gather: tools write research.md

Each post starts as a folder, `drafts/<slug>/`, which the build ignores. An agent or a script fills in `drafts/<slug>/research.md` with:

- **the questions** the post could answer, for me to pick from;
- **facts**, each with a date and where it came from: my notes and knowledge graph, commit history, issue threads. Each fact is stated generically, with private names left out;
- **prior art and sources**, with links, checked by `draft-check --links`;
- **things to keep out.**

The agent writes facts and questions, never sentences for the post. If it ever drafts prose, that prose goes in research.md marked as a sketch, never into draft.md.

Example: [drafts/approval-fatigue/research.md](../drafts/approval-fatigue/research.md).

## 2. Write: I write draft.md

`drafts/<slug>/draft.md` begins as frontmatter plus `TODO(you):` prompts that point back at the research. I dictate or type a rough draft in my own words over the prompts, deleting each prompt as I answer it or decide to skip it. A rough draft is fine. The tools are there to check it, not to polish it.

Example: [drafts/approval-fatigue/draft.md](../drafts/approval-fatigue/draft.md).

## 3. Check: margin notes, never edits

```bash
npm run draft:check -- drafts/<slug>/draft.md --links
```

This prints one note per line, as `file:line  [kind] note`:

| kind | what it means | blocker? |
|---|---|---|
| `prompt` | a `TODO(you):` prompt is still in the draft | yes |
| `private` | looks like private infrastructure: a tailnet hostname, a CGNAT address, a home path, a secret reference, a token | yes |
| `denylist` | a term from my local denylist | yes |
| `frontmatter` | missing title, date or description, or a description over 160 characters | missing field: yes |
| `link` | a link that doesn't load | no |

The denylist of private names (machines, tools, repos, people) lives **outside this public repo**, at `$XDG_CONFIG_HOME/site-writing/denylist.txt` (or `$SITE_WRITING_DENYLIST`). Committing it here would publish the very names it protects. `draft-check` has no `--fix`. It changes nothing.

Other checks the repo already has, which run after promotion:

- `npm run build`: the post's frontmatter is validated against `contract/posts.schema.json`, and an unknown `{{token}}` fails the build.
- `npm run gate:copy`: every visible word traces to a copy atom.
- `npm run audit`: the deterministic string audit (overclaims, hygiene).
- `copy-review.mjs` (agentic review) reads only `data/profile.json` and `data/site.json` today, not posts. Extending it to print margin notes on a draft is a follow-up. If it is extended, it must keep the same rule: findings only, no rewrites.

## 4. Promote and publish

When `draft:check --strict` passes and I'm happy with the draft:

```bash
git mv drafts/<slug>/draft.md posts/<slug>.md
```

Then open a PR. **Merging publishes**: posts have no draft flag, and a push to `main` deploys. The deploy pings the WebSub hub for the feeds. The research packet can stay in `drafts/<slug>/` or be deleted. It is never built.

## 5. Package: cross-posts, canonical to this site

```bash
npm run build && npm run crosspost -- <slug>
```

This writes two request bodies to `dist/cross-post/<slug>/` and sends nothing:

- `devto.json`: a dev.to article with `published: false` and `canonical_url` set to `https://robertdelanghe.dev/blog/<slug>`;
- `hashnode.md`: the primary Hashnode path, by hand. Front matter (`title`, `subtitle`, `canonical_url`, `tags`) and the body, ready to paste;
- `hashnode.json`: a fallback payload for Hashnode's GraphQL `createDraft` (`title`, `subtitle`, `contentMarkdown`, `originalArticleURL`). **Needs Hashnode Pro.**

The body is the built Markdown twin of the post, unchanged except that root-relative links become absolute and an "Originally published at" line is added at the end. For Hashnode, paste the body of `hashnode.md` into Hashnode's editor and set the canonical URL (`originalArticleURL`) to the robertdelanghe.dev URL in the post settings. Publishing stays your click. The fallbacks are Hashnode's MCP server (`https://mcp.hashnode.com/mcp`, OAuth) and the API with a PAT; both appear under Hashnode Pro, so each **needs Hashnode Pro**. The PAT is `op://Fleet/hashnode-api/credential`; the dev.to key is `op://Fleet/devto-api/credential`. The MCP server is not registered repo-wide and is not declared on any seat while the account is on the free plan; if Pro is ever bought, the seat would be personal-desktop, and its declaration plus the OAuth sign-in would be one sign row. Sending them, and posting anywhere else, is covered in [distribution-plan.md](distribution-plan.md). Once a copy is live somewhere, add its URL to the post's `syndication:` frontmatter, and the page will show it as a `u-syndication` backlink.
