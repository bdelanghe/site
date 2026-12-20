# Research packet: approval fatigue

Working title (yours to change): *Approval fatigue: when a signature stops meaning review*

This packet was gathered for you to write from. It holds questions, facts and sources only. Nothing in it is meant to be pasted into the post as prose. Your draft is [draft.md](draft.md).

Why this topic first: it is the closest to the site's thesis (software that is safe to run when you can't fully trust what it will do). It comes from something that happened to you. It needs the least redaction. And it is useful to anyone who puts a person in the loop for an agent, whether or not they run a fleet.

## Questions the post could answer

Pick the ones you care about. You don't have to answer them all.

1. Why isn't a "yes" in chat an approval? (Who said it? What did they see? What does it bind to?)
2. What does a passkey signature prove, and what does it not prove? (Presence vs. comprehension.)
3. What did approval fatigue look like from the inside?
4. How do you decide what needs a person at all? (The "if I signed this blind and it was wrong, what's the damage?" test.)
5. Where in a job should the ask go? (Before the work, or right before the risky step, with the attempt in hand?)
6. What does a request a person can actually review look like? (Who it's addressed to, length, what's in the signed text.)
7. What do you batch, and what never goes in a batch?
8. Why is a warning inside a request not a control?
9. What does a signature bind to? (A commit hash, not a branch or a PR number.)
10. How do you read signatures as records? ("Signed is not started"; a decline counts only with its signer.)
11. What's still unsolved?

## Facts from your own work

Your dated facts for this post are kept outside this public repo, in your private facts file (`$XDG_DATA_HOME/site-writing/approval-fatigue/facts.md`). The draft's prompts cite them as F1 to F14. None of them goes public until you have confirmed it and written it in your own words.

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
