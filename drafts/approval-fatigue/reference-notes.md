# Reference notes: NOT the draft

> These notes were written by an agent before the brief changed. They are reference material, not Bobby's words, and they must not be promoted to `posts/`. Lift facts and structure from them if useful; the post itself is written in [draft.md](draft.md). The build never reads this folder.

---

Since August I have run a set of agents that do real work on my own machines and repositories: they write code, open and land pull requests, change configuration, and message each other. Anything consequential waits for me. Not for a "yes" typed into a chat, but for a signature made with a passkey, so the approval proves a person was present.

That was the guardrail. This autumn it kept working exactly as designed and stopped protecting anything. This post is about how that happened and what I changed.

## A yes in chat is not an approval

The first version was the obvious one. An agent asks, I type "yes", the agent proceeds. It fails in three ways.

- **It proves nothing about who said it.** Any process that can write into the conversation can produce the word "yes". So can a message relayed from somewhere else.
- **A sincere relay looks like an injection.** "He already approved this" passed along by another agent reads exactly like the same sentence planted by a hostile web page. You cannot tell them apart by reading harder. You can only refuse to act on approvals that don't carry their own proof.
- **It binds to nothing.** "Yes" approves whatever the agent thinks the question was, at whatever state the branch is in when it gets around to acting.

So approvals moved to a page. An agent queues a request, the page renders it, and I sign it with a passkey. The rule that came with it took a while to stick: a yes in chat is never acted on, even when it is mine and unprompted. The agent queues the request and sends me the link instead.

## Then the signatures stopped meaning anything

One day in October I made twenty passkey approvals in three bursts. Almost none of them carried risk. They were routing messages and landing pull requests whose checks had already passed. Each needed my signature only because the system had no other way to let one agent act on another's behalf. Each request showed me the text I would be "saying", not the decision I was making. By the tenth I was not reviewing anything. I was a slow, biometric rubber stamp.

In December it got sharper. Eleven requests were queued at once. I signed all eleven within a minute. Three of them said, in their own description, not to sign them: a merge that had not been reviewed, a publish that had been superseded, and a command pinned to the wrong model. A signed request goes straight to the agent that executes it, and one of them started within a minute.

Nothing was broken. Every signature was real, made by me, on my device, with my presence proven. That is the point. **A signature proves presence. It does not prove comprehension.** A system that asks a person for many signatures will, sooner or later, get signatures without review, and it will have a perfect audit trail saying otherwise.

## What I changed

### Price the blind signature

Before anything reaches me, the agent asks one question: if I signed this blind and it was wrong, what would the damage be? If the action is reversible, changes no credential, key or access boundary, and spends no money, it does not need me. The agent acts and reports afterwards.

What stays mine is short: widening any permission, minting a credential, spending above a small cap or opening a new account, deleting the only copy of something, and messages to other people. Narrowing a permission is not on the list. Moving a secret is not on the list. This one change removed most of the requests.

### Ask right before the risk, with the attempt in hand

Work used to stall on approvals asked up front: "should I build this?" Now the reversible steps happen first: plan, build, test, dry-run. The request arrives only at the irreversible or outward step, and it shows the attempt. "Here is what I built and checked; approve the land" is a decision I can make. "Should I build this?" is a chore. The gates do not move. Checks still have to pass and the risky step still needs a signature. Only the position of the ask changes.

### Address the request to the person

A request now opens with four lines written to me: what I am approving, why it needs me rather than an agent, what happens if I sign, and whether it can be undone. The signed text follows. It has to be short enough to show in full in the operating system's prompt, about 300 characters. Text that gets truncated in the prompt is blind signing with extra steps.

### Batch the routine, isolate the widening

Routine items that are green and mergeable go together under one signature, with a line naming what was left out of the batch and why. A widening of access never rides in a batch. It gets its own read and its own request, which states what it grants, its limits, when it ends and how to undo it.

### Only final requests reach the page

The lesson of the eleven: a warning in the request text is not a control. I sign from the page in a batch, and I do not read "do not sign". There is also no way to withdraw a queued request, so a queued request is a loaded one. Now nothing is queued until it is final: reviewed, its checks passed, and the exact command confirmed by whoever will run it. If any of those is missing, the request is held and nothing appears on the page.

### Bind to the exact thing

The signed text carries the commit hash or artifact digest, never just a branch name or a pull request number. Approving a moving target is a known failure: the thing that lands has to be the thing I signed.

### One touch per decision

An administrative job used to take a passkey signature and then a separate system password prompt for the same act. Two interruptions for one decision teach you to click through the second. One decision now gets one touch.

## Read signatures like records

Signatures are provenance, and provenance has to be read carefully. Two rules came out of reading ours.

**Signed is not started.** A signature authorizes a job. It does not mean "run it now". When an agent took a fresh signature as the cue to start a job that was meant to be started by me, the job ran correctly and the record of who started it was wrong. A re-run after a failure is a new start and needs a new word.

**A decline needs its signer.** A declined request could be written by any local process with the right permissions, and the log would still say it came from me. A decline counts as mine only when its record carries the passkey signature. Otherwise it is reported as "withdrawn, writer unknown".

## What a signature is for

The goal was never to keep me in the loop so I would feel in control. It is to spend a person on the parts only a person can do: judgment about authority, money, irreversible loss and other people. Every request that does not need that judgment makes the ones that do a little less likely to get it.

If you are building approval flows for agents and have hit the same wall, I would like to compare notes: {{email}}.
