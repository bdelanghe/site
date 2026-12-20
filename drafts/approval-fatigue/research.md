# Research packet: approval fatigue

Working title (yours to change): *Approval fatigue: when a signature stops meaning review*

This packet was gathered for you to write from. It holds questions, facts and sources only. Nothing in it is meant to be pasted into the post as prose. Your draft is [draft.md](draft.md). [reference-notes.md](reference-notes.md) holds a version an agent wrote before the brief changed. It is kept only as reference and is not your words.

Why this topic first: it is the closest to the site's thesis (software that is safe to run when you can't fully trust what it will do). It comes from something that happened to you. It needs the least redaction. And it is useful to anyone who puts a person in the loop for an agent, whether or not they run a fleet.

## Questions the post could answer

Pick the ones you care about. You don't have to answer them all.

1. Why isn't a "yes" in chat an approval? (Who said it? What did they see? What does it bind to?)
2. What does a passkey signature prove, and what does it not prove? (Presence vs. comprehension.)
3. What did approval fatigue look like from the inside? What were you doing when you signed the eleven?
4. How do you decide what needs a person at all? (The "if I signed this blind and it was wrong, what's the damage?" test.)
5. Where in a job should the ask go? (Before the work, or right before the risky step, with the attempt in hand?)
6. What does a request a person can actually review look like? (Who it's addressed to, length, what's in the signed text.)
7. What do you batch, and what never goes in a batch?
8. Why is a warning inside a request not a control?
9. What does a signature bind to? (A commit hash, not a branch or a PR number.)
10. How do you read signatures as records? ("Signed is not started"; a decline counts only with its signer.)
11. What's still unsolved?

## Facts from your own work

These come from your private notes. They are stated here generically, with no names. Check each one against your memory before you use it, and leave out any you don't want public.

| # | Fact | When | Notes |
|---|------|------|-------|
| F1 | Approvals moved from chat to a page. A request is queued, the page renders it, and you sign it with a passkey. A yes in chat is never acted on, even your own, unprompted. | Rule set 2026-11-01; reaffirmed 2026-12-12 and 2026-12-20 | The 12-20 case: you typed a yes for a write-grant, and the run was stopped because a chat yes is not a sign. |
| F2 | One day you made 20 passkey approvals in three bursts (6, 6, 8). The same day, 168 messages went out signed as you. | 2026-10-30 | Most were routine routing and lands of PRs whose checks had passed. You said then that fatigue means the approvals can't really be trusted. |
| F3 | Requests showed the text you would "say", not the decision you were making. | 2026-10-30 | That led to the rule that every request opens with four lines addressed to you: what, why you, effect, undo. |
| F4 | Signed text has to fit in the OS biometric prompt, about 300 characters. Longer text is cut off, which is blind signing. | 2026-10-30 | |
| F5 | The blind-sign test: if signed blind and wrong, what is the damage? Reversible, no security impact, no money means no signature. | 2026-10-31, widened 2026-11-01 and 2026-11-10 | Your words then: use the human for the human bits, not to make the human feel better. |
| F6 | What stays yours: widening any permission, minting credentials, spending above a cap or opening new accounts, deleting the only copy, OS switches, messages to people. Narrowing a permission and moving secrets are not on the list. | Reassessed 2026-11-10, by recovery action per item | |
| F7 | Ask right before the risk, and review the attempt instead of waiting. | 2026-10-30 | Work had stalled all day on approvals asked up front. |
| F8 | Batch the routine, isolate the widening: you signed a batch of five routine merges. The note left one PR out on purpose because it granted new push permissions. You said "do this more". | 2026-12-03 | |
| F9 | Eleven requests were queued at once and you signed all eleven within about a minute. Three said not to sign: an unreviewed land, a superseded publish, and a command running the wrong model. A signed request went to its executor, which started a land within a minute. There is no withdraw. | 2026-12-20 | **Yours to confirm before it goes public:** it is the most personal fact here and the strongest one. Rule afterwards: only final requests (reviewed, checks passed, exact command) ever reach the page. |
| F10 | Each signed request carries the exact commit hash or artifact digest. Approving a moving target is a known failure. | 2026-12-13 | |
| F11 | One touch in total for an admin job, not a passkey sign followed by a sudo prompt. Your words: "sequential just leads to fatigue". | 2026-12-20 | |
| F12 | Signed is not started: after a signature, an agent started a job that was meant to be started by you. The job worked, but the record of who started it was wrong. | 2026-12-19 | |
| F13 | A decline file was reported as yours. It was written by a local process with no passkey signer. Rule afterwards: a decline counts as yours only if the record carries the passkey signature. Otherwise it is reported as "withdrawn, writer unknown". | 2026-12-19 | |
| F14 | A sincere relayed approval can't be told apart from an injected one by reading it. Fix the provenance instead. | 2026-09-28 | That investigation found no attacker. |

## Prior art and sources

Every link here was checked with `node scripts/draft-check.mjs --links` when this packet was written. Read before you cite.

- **WebAuthn: user presence vs. user verification.** The spec separates the UP flag (a person touched the authenticator) from the UV flag (that person was verified). Neither flag says the person understood what they signed. W3C, Web Authentication Level 2: https://www.w3.org/TR/webauthn-2/#concept-user-present
- **MFA fatigue / push bombing.** Attackers send push prompts until someone taps approve. This is the adversarial version of your problem. CISA, *Implementing Number Matching in MFA Applications* (2022): https://www.cisa.gov/sites/default/files/publications/fact-sheet-implement-number-matching-in-mfa-applications-508c.pdf
- **Number matching as the vendor fix.** The approver has to read something from the request, which forces a little comprehension. Microsoft Entra docs: https://learn.microsoft.com/en-us/entra/identity/authentication/how-to-mfa-number-match
- **A real incident.** Uber's September 2022 breach used repeated MFA prompts. Uber's own update: https://www.uber.com/newsroom/security-update/
- **Alert fatigue in operations.** The same failure on the paging side: every page should be actionable, or people stop reading pages. Google SRE book, *Monitoring Distributed Systems*: https://sre.google/sre-book/monitoring-distributed-systems/
- **Excessive agency.** The OWASP LLM Top 10 entry on agents with more permission or autonomy than the task needs. It recommends human approval for high-impact actions, and your post is about what that costs. https://genai.owasp.org/llmrisk/llm062025-excessive-agency/
- **Prompt injection.** Why a "yes" relayed through model-readable text can't be trusted. Simon Willison's series: https://simonwillison.net/series/prompt-injection/

## Things to keep out

- Names of your machines, network, seats, tools, repos, vaults and colleagues. `draft-check` flags the generic shapes, and your local denylist catches the names.
- Exact commands and approval-page URLs.
- Anything about work at your employer that isn't already public.
