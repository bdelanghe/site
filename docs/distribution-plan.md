# Distribution plan

POSSE: **P**ublish on your **O**wn **S**ite, **S**yndicate **E**lsewhere. Every post is published first at `https://robertdelanghe.dev/blog/<slug>`. Every other copy or link points back there, and each live copy's URL goes into the post's `syndication:` frontmatter.

Nothing in this repo posts anywhere or creates an account. Everything under "by hand" below is mine to do. Everything under "could be automated" needs a key that only I can grant (see [Asks](#asks)).

## Topics in the queue

| # | Topic | Status |
|---|---|---|
| 1 | Approval fatigue: when a signature stops meaning review | research packet: `drafts/approval-fatigue/` |
| 2 | Who / can / may / did: four questions for describing any agent system (SPIFFE/OIDC, OpenAPI, Cedar/Zanzibar, W3C PROV/OpenTelemetry) | idea |
| 3 | Public core, private config: splitting a Nix fleet into repos you can open-source | idea |
| 4 | Machine introspection as a recurring runbook (a duplicate job found by cumulative CPU, an alert held thousands of times, deployed config differing from merged) | idea |
| 5 | Claim checks for agent transcripts (content-addressed blob promises) | idea |

## Venues

### robertdelanghe.dev (canonical)

- **Audience:** anyone who follows a link; feed readers (Atom and JSON Feed, with WebSub).
- **Topics:** all.
- **How:** merge the post's PR. The deploy publishes it and pings the WebSub hub (`scripts/websub-ping.mjs`).
- **By hand:** writing the post, and the merge.
- **Automated already:** build, gates, deploy, feeds, WebSub ping.

### Hacker News

- **Audience:** a broad technical crowd that is skeptical of anything that reads as marketing. Security and agent-safety stories with real numbers do well; vendor-flavored ones don't.
- **Topics:** 1 (best fit), 2, 4.
- **How:** submit the canonical URL with the post's own title, no "Show HN" (that is for things people can try). Common advice is to post on a weekday morning, US Eastern. Treat that as a heuristic, not a rule. Stay in the thread for the first few hours to answer questions. Never ask anyone to upvote.
- **By hand:** the account, the submit and the replies. HN has no posting API, and automated submitting is against its norms.
- **Could be automated:** nothing.

### Lobsters (mine to look at)

- **Audience:** a smaller and more technical crowd than HN, strict about topic tags and about self-promotion.
- **Topics:** 1 (`security`, `ai`), 2 (`security`, `distributed`), 3 (`nix`), 4 (`devops`), 5 (`distributed`).
- **How:** invite-only, so this needs an invite from an existing member. Accounts that mostly submit their own work are frowned on. Tick "I am the author" when submitting your own post.
- **By hand:** getting an invite, the account, every submission. I'm leaving this one to you.
- **Could be automated:** nothing.

### LinkedIn

- **Audience:** colleagues, recruiters, people who follow your career. Less technical, and they read on phones.
- **Topics:** 1, 2. The posts most about judgment and practice.
- **How:** a short post in your own words, a few lines on why you wrote it, with the canonical link. A native LinkedIn article copy is optional and gets less reach than you'd expect.
- **By hand:** the post.
- **Could be automated:** technically yes, through LinkedIn's API, but it needs an approved app. Not worth it for a post a month.

### NixOS Discourse

- **Audience:** Nix users and maintainers.
- **Topics:** 3 (best fit), 4 (the merged-vs-deployed drift angle).
- **How:** post at discourse.nixos.org in the category the forum uses for links and blog posts (check the current list). Give two or three sentences of context and the canonical link, and say you're the author.
- **By hand:** the account and the post.
- **Could be automated:** no. A community forum post should be written by the person.

### This Week in Rust

- **Audience:** the Rust community's weekly newsletter.
- **Topics:** only posts centred on Rust code. Topic 5 fits if the claim-check write-up is built around a Rust implementation. None of the others fit today.
- **How:** open a PR adding the link to the current draft issue in the `rust-lang/this-week-in-rust` repository, under the right section.
- **By hand:** the PR, from your GitHub account.
- **Could be automated:** an agent could prepare the PR branch, but you open it.

### dev.to

- **Audience:** a broad developer audience, many of them early-career. It is searchable and keeps getting traffic for a long time.
- **Topics:** 1, 2, 4, 5.
- **How:** a full-text cross-post with `canonical_url` set to the site, so search engines credit the original. Up to 4 tags, lowercase alphanumeric. `npm run crosspost -- <slug>` writes the body (`devto.json`, `published: false`).
- **By hand:** the account. Then review the draft on dev.to and press publish.
- **Could be automated:** sending `devto.json` to `POST https://dev.to/api/articles` with your API key. It lands as a dev.to draft, so publishing is still your click. (dev.to also has an RSS import that creates drafts with the canonical URL set. That is a setting on your account, and also yours to turn on.)

### Hashnode

- **Audience:** developers who follow blogs on Hashnode; similar to dev.to.
- **Topics:** 1, 2, 4, 5.
- **Publication:** https://robertdelanghe.hashnode.dev (free plan, no custom domain; username bdelanghe).
- **How:** a full-text cross-post with the canonical URL set to the site (`originalArticleURL`). Primary path, by hand: `npm run crosspost -- <slug>` writes `hashnode.md` (front matter plus body); paste the body into Hashnode's editor and set the canonical URL in the post settings.
- **By hand:** the account and the paste; publishing stays your click on Hashnode.
- **Fallbacks, each needs Hashnode Pro:** Hashnode's MCP server (OAuth, draft tools; not declared on any seat; the seat would be personal-desktop, used only if Bobby later buys Pro) and the GraphQL API with a PAT, `op://Fleet/hashnode-api/credential`, using `hashnode.json` (needs a publication id). The Pro finding rests on Hashnode's marketing pages, not its API docs.

### Bluesky and Mastodon

- **Audience:** people who already follow you, plus the infosec and Nix communities that moved there.
- **Topics:** all, as a short note and a link.
- **How:** one or two sentences in your own words and the canonical link. No thread that reposts the article.
- **By hand:** the accounts and the posts.
- **Could be automated:** posting a note you wrote, with a Bluesky app password or a Mastodon access token scoped to `write:statuses`. Even then, you write the words; the tool only sends them.

## Order for one post

1. Merge, and the post is live on the site. Check the page.
2. The same day: LinkedIn, Bluesky and Mastodon (your words, canonical link).
3. Within a day or two: the dev.to draft, and `hashnode.md` to paste into Hashnode (the free plan has no API route). Review and publish them. Add their URLs to `syndication:`.
4. Hacker News, and Lobsters if you choose, on a weekday morning. Once each, no reposting.
5. NixOS Discourse or This Week in Rust only when the topic fits.

Keep a steady pace, about one post a month, rather than bursts with long gaps.

## Asks

Each of these is a grant only you can make. None is needed to write or publish on the site.

| Ask | Why | Scope | Undo |
|---|---|---|---|
| dev.to API key (`op://Fleet/devto-api/credential`) | send `devto.json` as a dev.to draft | your dev.to account; the key can create and edit articles | revoke the key in dev.to settings |
| Hashnode MCP sign-in (OAuth), needs Hashnode Pro | not declared now. Only if Bobby later buys Pro: create Hashnode drafts through the MCP server on personal-desktop; declaration and OAuth sign-in are one sign row | your Hashnode account, via the server's tools | revoke the app in Hashnode account settings |
| Bluesky app password (optional) | post a note you wrote | app passwords can't change account settings | delete the app password |
| Mastodon token, `write:statuses` (optional) | post a note you wrote | posting only | revoke the application |
| Lobsters invite | submitting to Lobsters | — | — |

Keys belong in your password manager and are read at send time, never committed and never put in CI for this.
