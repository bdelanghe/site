# robertdelanghe.dev

A focused software-engineering portfolio for **Robert DeLanghe**. Static HTML/CSS,
no runtime, built on the [`@bdelanghe/brand`][brand] design system — a personal pinning
of [`bounded-systems/baobab`][baobab] (tokens, self-hosted fonts, and the "r+d" mark).

## How it consumes the brand

`build.mjs` resolves the brand two ways: `npm run build`/`npm run dev`/CI install it as
an ordinary npm dependency (a published package from the npm registry) at
`node_modules/@bdelanghe/brand`; `nix build` unpacks the same npm tarball, pinned by
`flake.lock`, at `brand/` instead (see `flake.nix`) —
`build.mjs` prefers `brand/` when it's populated so the same code works in both. The page
links its tokens + fonts and never hard-codes brand values:

```html
<link rel="stylesheet" href="brand/css/fonts.css">     <!-- self-hosted woff2 -->
<link rel="stylesheet" href="brand/tokens/tokens.css"> <!-- --bs-* vars + .bs-text-* -->
<link rel="stylesheet" href="brand/css/base.css">
```

## Build & preview

```bash
git clone https://github.com/bdelanghe/site.git
npm install      # installs @bdelanghe/brand into node_modules (from the npm registry)
npm run dev      # serve at http://localhost:8080
npm run build    # assemble dist/  (prebuild runs seven checks: schema, freshness, vendor integrity, brand pin, css, commonmark, vulns)
nix build .#site # hermetic build → ./result (nodejs + brand pinned by flake.lock)
```

## Outside-contact digest

`node scripts/outside-contact-digest.mjs` answers "did anything reach an unaffiliated
human this week?" in a few plain lines, verdict first (`--json` for the same as JSON).
It reads the last 7 days from each source whose credential is set and skips the rest
with one line:

- Cloudflare Web Analytics: `CF_API_TOKEN`, `CF_ACCOUNT_ID`, `CF_WEB_ANALYTICS_SITE_TAG`
- GitHub traffic, stars and forks (bounded-systems repos plus this one): `GITHUB_TOKEN`
- webmention.io: `WEBMENTION_IO_TOKEN` (not set up yet)

There is no schedule in this repo: the weekly run lives on the fleet.

## Deploy

Hosted on **Cloudflare Workers** (static assets). Deployment is
`.github/workflows/deploy.yml` — a **two-phase, promote-the-artifact pipeline**, not a
push-to-deploy hook:

1. **build** — hermetic `nix build .#site`, then keyless-sign the build-provenance blobs
   (in-toto/SLSA statement, whole-site manifest, SBOM, résumé VC) via Sigstore/Rekor (no
   held key) and stage the site as an **unsigned, digest-pinned OCI artifact on GHCR**.
2. **deploy** — the canonical reusable pipeline in
   [`bounded-systems/.github`](https://github.com/bounded-systems/.github) (`site-deploy.yml`):
   pull the staged artifact by this run's digest, upload an un-served **preview** version,
   cryptographically verify that version's own preview URL, then, only after approval,
   **sign** the artifact and **promote** it to production.

Promotion is gated behind a **Face ID ceremony** (`keeper_url` in `deploy.yml`) — a push to
`main` builds and previews automatically, then the promote job opens a ceremony pinned to
that run and commit, files a notification issue, and *waits* for a passkey approval before
production routing changes. A ceremony nobody approves expires after 15 minutes and the run
fails closed. The `site-promote` Environment restricts the job to `main`; it carries no
required reviewers. The OCI artifact's only signature is minted after approval, so an
unapproved artifact is never signed (the provenance blobs are signed at build). Promote re-verifies the same artifact rather than rebuilding, so what
reaches prod is byte-identical to what was previewed.

> **Cloudflare Workers Builds must stay disconnected.** If the Builds Git App is attached
> to this repo it deploys in parallel and races this pipeline — bypassing the signing,
> verification, and approval gate entirely. (This is a Cloudflare dashboard setting, not
> something `deploy.yml` enforces or mentions.)

The worker is named **`site`**; `wrangler.jsonc` must match it (a Worker can't be renamed —
delete and recreate to change it). The custom domain `robertdelanghe.dev` is set in the
Worker's Settings → Domains & Routes; DNS is already in Cloudflare.

`.github/workflows/refresh.yml` re-ingests the GitHub corpus weekly (Mondays 08:17 UTC),
commits `data/site.json`, and then **dispatches `deploy.yml` via the API** — a scheduled
commit does not itself trigger a push-event deploy, so the explicit dispatch is what keeps
the corpus live. `flake.nix` gives the same hermetic build locally (`nix build .#site`) for
reproducible verification.

When bumping the brand, keep the two consumers on the same npm tarball:

1. Update the `@bdelanghe/brand` range in `package.json` and refresh `package-lock.json`.
2. Edit the `brand.url` version in `flake.nix` (`.../brand/-/brand-X.Y.Z.tgz`) to match.
3. Run `nix flake update brand` to re-lock `flake.lock`.

`npm run check:brand-pin` (part of `prebuild`) fails if `flake.lock`'s tarball URL differs
from `package-lock.json`'s resolved URL, or if brand resolves from anywhere but the registry,
among other source checks (see `scripts/check-brand-pin.mjs`).

[brand]: https://github.com/bdelanghe/brand
[baobab]: https://github.com/bounded-systems/baobab
