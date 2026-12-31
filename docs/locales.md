# Locales: a ja preview, and the check that shows what is not translated

The site is English. A second locale is built as a **preview** only, so that the
pipeline and the gap can be seen before any translated copy goes public.

## Where translations live

In the facto `copy` graph, not in this repository. A translation is its own
CopyString, `copy:<page>/<key>@ja`, with `lang: ja`, a `derivedFrom` edge to its
English source and that source's `sourceSha256` pinned. When the English changes,
the hash no longer matches and the translation is **stale**: the build does not use
it, and the English shows instead.

- **Entities** (names, companies, titles, places, links) are not translated. Dates are
  rendered per locale by `Intl` (`scripts/fmt-date.mjs`), never typed by hand.
- **Labels** are translated first. **Prose** is translated only after Bobby has signed
  the English source; nothing is translated from agent text.
- Whether a translation is machine-made, Bobby's own, or reviewed by someone is his
  decision. Until he has looked at a locale, nothing in it goes public.

## Building the preview

```
COPY_LOCALE_FILE=/path/to/ja-overlay.json SITE_LOCALE=ja SITE_LOCALE_PREVIEW=1 node build.mjs
```

- Without `SITE_LOCALE_PREVIEW=1`, a locale other than `en` is refused.
- It writes `dist-ja/`, which is gitignored and never deployed, with `<html lang="ja">`
  and `noindex` on every page, and `dist-ja/locale-report.json` (used, missing, stale and
  unknown atom ids).
- `COPY_LOCALE_FILE` is a `CopyLocaleOverlay/v1` export from facto (shape in
  `scripts/copy-locale.mjs`). Without one, every atom falls back to English.

## The coverage check

`node scripts/check-locale-coverage.mjs --locale ja dist dist-ja` sorts every visible
text run on every page into translated, entity, **unchanged** (identical to the English
page) and **roman** (roman words left that are not an entity). Japanese makes both leaks
easy to see. The entity allowlist is built from the contracts' names, the overlay's
`entities` and brand names.

It warns in CI (brand-checks) and exits 0. `--strict` fails on any leak, for when a
locale is meant to be complete.

## Later

- Public `/ja/` routes, once Bobby has decided how translations are made and has looked
  at them.
- bounded.tools (bounded-systems/site) gets the same check.
