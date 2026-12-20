# Pangram gate

Rule: no agent-written text goes public under Bobby's name unless Pangram, the
AI-text detector, has scanned it and passed it. The gate fails closed.

In the four-concern vocabulary this is a **may** gate, and its record is **did**.
Subject (Bobby's seat) performs an Activity (a Pangram scan), an instance of
Operation `publish`, on Resource (a post or draft), permitted by Policy (this
gate).

## Pangram API notes

Checked against docs.pangram.com, 2026-12-20.

- **Async.** `POST https://text.external-api.pangram.com/task` with
  `{text, model, public_dashboard_link: false}` returns `{task_id}`. Poll
  `GET /task/{task_id}` until `stage` is `STAGE_SUCCESS` or `STAGE_FAILED`.
- **Auth.** Header `x-api-key`. No npm SDK, so the script uses plain `fetch`.
- **Result fields.** `prediction_short`, `fraction_ai`, `fraction_ai_assisted`,
  `fraction_human`, `windows[]`.
- **Other endpoints.** `/models`, `/limits`, `/bulk` (bulk results kept 48 hours).
- **Limits.** Realtime 5 QPS. Errors 429, 422, 413.
- **Threshold.** The docs recommend none. We pick one (below).
- **Price.** $0.05 per 100 words, 20% off in bulk. Prepaid credits $5 to $2,000.
  Individual plan $20/month with $10 of API credits and a 7-day trial.
  Professional $65/month with $200 of credits. No separate free API tier found.
- **Privacy.** Submissions are not used for training, but are stored while the
  account is active. Queries can be deleted (a billing record stays). Data is
  deleted within 30 days of account closure. Hosted on AWS in the US.
  Zero-data-retention is enterprise only.
  **Consequence:** send only text that is meant to be public. Never scan private
  drafts that are not heading to a public venue.

## Outlets and gate points

| Outlet | Gate point | Status |
| --- | --- | --- |
| robertdelanghe.dev `posts/*.md` | Required CI job `pangram` on PRs touching `posts/**` | This PR |
| `drafts/<slug>/draft.md` | Same job (paths `drafts/**`) | This PR (drafts land with #357) |
| dev.to (`bdelanghe`) copy | Pre-publish step in the crosspost workflow: call `check` on the `payloads()` input before any POST | Follow-up after #358 (`scripts/crosspost.mjs` is only on `personal/hashnode-mcp`) |
| Hashnode copy (free plan, pasted by hand) | Same crosspost step, which prints the paste text only after the scan passes | Follow-up after #358 |
| `data/site.json`, `data/profile.json` authored copy | `copy-review` already reads it. Add to `pangram` paths once the key exists and a false-positive baseline is known | Later |
| `data/linkedin/` | Manual, checked by `linkedin-check.mjs`. Run `check:pangram <file>` by hand before pasting | Manual |
| WebSub ping | Carries no text. Not gated | n/a |

One shared check, `scripts/pangram-check.mjs`, runs at both points. The crosspost
step imports `scan` and `verdict` from it rather than reimplementing them.

Mastodon and LinkedIn automation was not confirmed to exist. If it is added, it
must call the same check before sending.

## Fail-closed behaviour

The script exits non-zero when:

- `PANGRAM_API_KEY` is missing (exit 2, message names the 1Password path and the
  repo secret),
- `PANGRAM_MAX_AI` is not a number between 0 and 1 (exit 2),
- any HTTP error, `STAGE_FAILED`, missing `task_id`, or timeout (2 minutes),
- a result without numeric score fields,
- the AI share is over the threshold (exit 1).

It exits 0 only when every target scanned and passed, or when there are none.
`--list` prints the targets and needs no key.

## Threshold

Fail when `fraction_ai + fraction_ai_assisted` is over **5%**. Override with
`PANGRAM_MAX_AI` (a fraction, `0.05`).

Why: the intent is "no agentic writing becomes public", so AI-assisted counts as
AI, not just fully generated. A 5% allowance absorbs detector false positives on
short passages (a quoted line, a code comment) without letting a paragraph
through. Tune it after the first real scans, using the numbers in the CI log.

## PR bodies and other text in public repos

Recommendation: **later, not now.** PR bodies are short (detectors are weakest on
short text), many are mechanical run sheets, and a gate there would block merges
on false positives. Revisit once this gate has run on real posts and the false
positive rate is known.

## Setup (Bobby's steps)

1. Sign up at https://www.pangram.com/pricing (Individual, $20/month with $10 of
   API credits, or prepaid credits).
2. Create an API key in the Pangram dashboard, https://www.pangram.com.
3. Store it as `op://Fleet/pangram-api/credential`.
4. Add it as the repo secret `PANGRAM_API_KEY` on bdelanghe/site.

Until step 4, the `pangram` job fails with a message saying so. That is the
intended fail-closed state.

## Run it

```bash
npm run test:pangram
node scripts/pangram-check.mjs --list
PANGRAM_API_KEY=... node scripts/pangram-check.mjs posts/some-post.md
```
