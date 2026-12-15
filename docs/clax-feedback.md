# Install a Clax feedback queue on a website

Visitors in devmode get Clax's report overlay; their reports land in a Clax queue you work. One snippet names the queue (the "container", as in Google Tag Manager). With devmode off the page loads nothing from Clax.

This repo (robertdelanghe.dev) is the worked example.

## 1. Make the queue

On the machine that runs Clax:

```bash
clax queue create "example.com" --origin https://example.com
```

- The **name** is the queue's label. The printed **queue id** is the container name in the snippet.
- `--origin` must list every origin the site is served from (add `http://localhost:8080` for local testing). The overlay is refused from an unlisted origin.
- The command also yields a service grant (queue, token, key). Keep it in a secret store, never in the repo.

## 2. Put the snippet in every page `<head>`

Plain Clax (no devmode gate):

```html
<script async src="https://<instance>/_clax/overlay.js" crossorigin="anonymous"
        data-container="<queue id>" data-auth="/clax/token"></script>
```

With the reusable devmode gate (copy `assets/clax-devmode.js`; it knows nothing about any site):

```html
<script defer src="/assets/clax-devmode.js"
        data-instance="https://<instance>" data-container="<queue id>" data-auth="/clax/token"></script>
```

In this repo the three values live in `clax.config.json`; `build.mjs` writes the tag and `scripts/csp-lib.mjs` reads the same file for the CSP.

## 3. Add the token route (`data-auth`)

`data-auth` is a route on **your** site that mints a short-lived reporter token, because only your backend may hold the grant. The browser POSTs `{public_key}`; your route calls

`POST <instance>/api/queues/<queue id>/reporter-tokens` with `Authorization: Clax-Queue <token>`, a `Clax-Signature` header (clax-ed25519 v2, signed with the grant key), and body `{reporter_id, origin, public_key}`; it returns `{token, expires_at}` to the browser.

Reference implementation: `claxToken` in `worker/index.js` (Cloudflare Worker, WebCrypto, no dependencies; retries stale-clock 401 once and 429/503 with backoff). Contract details: Clax `docs/contract.md`, `docs/feedback.md`. It reads four env vars, and answers 404 if any is unset:

| Variable | Meaning |
| --- | --- |
| `CLAX_INSTANCE` | instance origin, e.g. `https://clax.tail556f5b.ts.net` |
| `CLAX_QUEUE` | queue id |
| `CLAX_QUEUE_TOKEN` | the grant's token |
| `CLAX_QUEUE_KEY` | the grant's Ed25519 key |

On Cloudflare these are managed in OpenTofu in bdelanghe/infra (`cloudflare/`, applied by the `cloudflare-apply` dispatch workflow), not with `wrangler secret put`. Set the GitHub Actions secrets of the same names on that repo, then apply. The site's own deploy owns the worker script; tofu owns only these four secrets.

## 4. Allow the instance in your CSP

Add the instance origin to `script-src` (loads the overlay) and `connect-src` (files reports). Nothing else needs widening.

## 5. Turn devmode on

Devmode is per browser, stored in `localStorage` (`clax-devmode`), never sent to the server.

- `https://example.com/?clax=1` turns it on; the overlay entry point appears.
- `?clax=0` turns it off. With it off the loader injects nothing.

Nothing on the site enforces who may turn devmode on. The gate is that the instance must be reachable: a Clax on a tailnet answers only machines on that tailnet, and the token route only mints tokens for the queue's listed origins.

## Checklist

- [ ] queue created, origins listed
- [ ] snippet in `<head>`
- [ ] token route deployed, with the four secrets applied through bdelanghe/infra
- [ ] CSP allows the instance in `script-src` and `connect-src`
- [ ] `?clax=1` shows the entry point; `?clax=0` removes it; a test report appears in `clax queue ls`
