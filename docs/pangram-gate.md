# Pangram gate

Rule: no agent-written text goes public under Bobby's name unless Pangram, the
AI-text detector, has scanned it and passed it. The gate fails closed.

In the four-concern vocabulary this is a **may** gate, and its record is **did**.
Subject (Bobby's seat) performs an Activity (a Pangram scan), an instance of
Operation `publish`, on Resource (a post or draft), permitted by Policy (this
gate).

## Pangram API notes

Checked against docs.pangram.com and live results, 2026-12-20.

- **Async.** `POST https://text.external-api.pangram.com/task` with
  `{text, model, public_dashboard_link: false}` returns `{task_id}`. Poll
  `GET /task/{task_id}` until `stage` is `STAGE_SUCCESS` or `STAGE_FAILED`.
- **Auth.** Header `x-api-key`. No npm SDK, so the script uses plain `fetch`.
- **Result fields (seen live).** `stage, text, version, prediction,
  prediction_short, fraction_ai, fraction_ai_assisted, fraction_human, headline,
  num_ai_segments, num_ai_assisted_segments, num_human_segments, windows`. There is
  no `segments` or `classification` field. The result echoes `text`, so the cache
  never stores a raw result.
- **Other endpoints.** `/models`, `/limits`, `/bulk` (bulk results kept 48 hours).
- **Limits.** Realtime 5 QPS. Errors 429, 422, 413. 402 means out of credits.
- **Price.** $0.05 per 100 words, 20% off in bulk. Prepaid credits $5 to $2,000.
- **Privacy.** Submissions are not used for training, but are stored while the
  account is active. Zero-data-retention is enterprise only.
  **Consequence:** send only text that is meant to be public. Never scan private
  drafts that are not heading to a public venue.

## Pass rule

A text passes only when both hold:

1. `fraction_ai + fraction_ai_assisted` is at most **5%** (`PANGRAM_MAX_AI`,
   default `0.05`). AI-assisted counts as AI.
2. `num_ai_segments` is **0**: no segment is classed AI, however small its share.

## What is scanned

- `posts/*.md`: always, unless frontmatter says `status: draft` or `status: wip`.
- `drafts/<slug>/draft.md`: only once frontmatter says `status: ready`.
- Skipped: any `index.md`, and frontmatter `type: index` or `type: listing`.
- **Prose only.** Frontmatter, fenced and inline code, HTML comments, images,
  blockquotes and `<nav>`/`<footer>`/`<script>`/`<style>` are removed. Link text
  stays and its URL goes.
- **Crossposts.** A file whose frontmatter `canonical:` names a local file is
  judged on that file's prose. Renders of the same source have the same prose, so
  they hit the same cache entry and cost nothing.

## Cost controls

- **Cache** keyed by sha256 of model name plus whitespace-normalized prose. It
  holds `fraction_ai`, `fraction_ai_assisted` and `num_ai_segments` only.
  Unchanged prose is never paid for twice.
- **Per-run cap** `PANGRAM_MAX_SPEND`, default **$1**.
- **Per-month cap** `PANGRAM_MAX_MONTH`, default **$5**, from a ledger keyed
  `YYYY-MM`. Spend is booked before the call, since a failed task may still bill.
- Either cap stops the scan before the request is sent, and the file fails.
- CI keeps the cache and ledger in `$HOME/.cache/pangram-site/` on the runner so
  they survive checkouts. Locally they default to `.cache/` (gitignored).

## Key

Never a repo secret. `PANGRAM_API_KEY` if set, else the stdout of
`PANGRAM_KEY_CMD`, default `pangram-api-key`. That is the phobos wrapper, built
like `planar-claude-token`, that reads `op://Fleet/pangram-api/credential` through
the read-only Fleet service account and writes only to stdout. The script never
prints the key.

CI runs on the phobos self-hosted runner labelled `pangram`, where the wrapper is
on `PATH`. A hosted `scope` job runs first and lists the changed posts and drafts.
The `pangram` scan job runs only when that list is non-empty, so a PR that
changes no prose never waits on phobos. A skipped job counts as passed, so the
ruleset must require **both** `scope` and `pangram`. If only `pangram` were
required, a failed `scope` would skip the scan and let the PR through. Fork PRs never reach that runner. Their job fails and asks for a
same-repo branch.

## Fail-closed behaviour

The script exits non-zero when:

- no key is found (exit 2),
- `PANGRAM_MAX_AI`, `PANGRAM_MAX_SPEND` or `PANGRAM_MAX_MONTH` is not a valid
  number (exit 2),
- a file cannot be read, or has no prose left,
- any HTTP error (402 says "out of credits"), `STAGE_FAILED`, missing `task_id`,
  or timeout (2 minutes),
- a result without numeric score fields,
- the pass rule fails, or a spend cap would be crossed (exit 1).

It exits 0 only when every target scanned and passed, or when there are none.
`--list` prints the targets and needs no key. There is no "skip when the key is
absent" mode.

## Library use

The microcopy signing flow (bounded-systems/site) and the crosspost step import
the same code rather than reimplementing it:

```js
import { checkText, createGate } from "./scripts/pangram-check.mjs";

// One text. Never throws: any failure is { ok: false, reason }.
const v = await checkText(text); // { ok, share, aiSegments, reason, cached, cost }

// Many texts sharing one cache, ledger and run cap.
const gate = await createGate({ key, cachePath, ledgerPath, maxAi, maxSpend, maxMonth });
const r = await gate.check(text); // throws on cap or API errors
await gate.save();
```

Each result also carries `fraction_ai`, `fraction_ai_assisted`, `num_ai_segments`,
and `key`, the cache key: sha256 of the model plus the normalized text. Importing
the module has no side effects, because `main` runs only when the file is executed
directly.

From another repo or a shell:

```bash
node scripts/pangram-check.mjs --text-file copy.txt --json   # or --text-file - for stdin
```

This prints `{sha256, words, fraction_ai, fraction_ai_assisted, num_ai_segments,
pass, reason, cached, cost}`, where `sha256` is of the text exactly as read. It
exits 0 on a pass and 1 on a fail. It exits 2 when there is no key, the input is
bad, the API errors, or a spend cap is hit, and in those cases `pass` is false.

Short strings are close to the detector's floor. Batch microcopy into one text per
surface where possible.

## Outlets and gate points

| Outlet | Gate point | Status |
| --- | --- | --- |
| robertdelanghe.dev `posts/*.md` | CI job `pangram` on PRs touching `posts/**` | This PR |
| `drafts/<slug>/draft.md` | Same job, once `status: ready` | This PR |
| dev.to / Hashnode copies | Crosspost step calls `checkText` on the payload before any POST or paste | Follow-up |
| bounded-systems/site microcopy | Signing flow calls `checkText` | copy-signing-audit |
| `data/linkedin/` | Run `check:pangram <file>` by hand before pasting | Manual |
| WebSub ping | Carries no text. Not gated | n/a |

## Evidence

**Trial, 2026-12-20** (`docs/pangram-trial-2026-12-20/summary.json`, scores
only). Twelve public pages, 8,088 words, $4.04. Every post scored 99–100% AI. The
robertdelanghe.dev homepage scored 0.79 "Mixed" (4 AI segments, 2 human). The
assisted share was about 0 everywhere, so the 5% line separates cleanly.

**Calibration on Bobby's own pre-2022 writing, 2026-12-20.** This checks that
the gate does not flag text written before LLM tools existed. The samples are
public GitHub issues by `bdelanghe`, run through the same prose extraction, so
code, comments and images are removed. Both samples passed, with AI share 0.0%
and 0 AI segments. The run cost $0.15.

| Sample | Words | fraction_ai | fraction_ai_assisted | AI segments |
| --- | --- | --- | --- | --- |
| leinardi/mypy-pycharm#51 (2019) | 143 | 4.7e-32 | 4.2e-41 | 0 |
| bookwyrm-social/bookwyrm#184 (2020), thechutrain/rc-coffee-chats#93 (2019), zapier/visual-builder#8 (2019), joined | 161 | 1.4e-21 | 9.5e-34 | 0 |

The old READMEs were too short to use before 2022: 0 to 38 words. Their current
versions were rewritten on 2023-08-04, so they are not pre-LLM samples.

## PR bodies and other text in public repos

Later, not now. PR bodies are short (detectors are weakest on short text) and
many are mechanical run sheets. Revisit once the false-positive rate is known.

## Run it

```bash
npm run test:pangram
node scripts/pangram-check.mjs --list
node scripts/pangram-check.mjs posts/some-post.md
```
