// node --test scripts/copy-locale.test.mjs
//
// The locale preview: the gate that keeps it a preview, the overlay's stale/unknown
// handling, per-locale dates, and the coverage check's four kinds. Fixture values are
// placeholders ("テスト" is "test"), never a translation of site copy: no translated copy
// is committed here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { localeFromEnv, loadOverlay, sha256 } from "./copy-locale.mjs";
import { fmtDate, fmtRange, setDateLocale } from "./fmt-date.mjs";

const T = "テスト"; // テスト

test("a locale other than en is refused unless the preview flag is set", () => {
  assert.equal(localeFromEnv({}), "en");
  assert.throws(() => localeFromEnv({ SITE_LOCALE: "ja" }), /preview build/);
  assert.equal(localeFromEnv({ SITE_LOCALE: "ja", SITE_LOCALE_PREVIEW: "1" }), "ja");
  assert.throws(() => localeFromEnv({ SITE_LOCALE: "xx", SITE_LOCALE_PREVIEW: "1" }), /not one of/);
});

test("overlay: current translations are used; stale, unknown and missing are reported", async () => {
  const dir = await mkdtemp(join(tmpdir(), "locale-"));
  const atoms = { _source: "note", "a.one": "One", "a.two": "Two", "a.three": "Three" };
  const path = join(dir, "ja.json");
  await writeFile(path, JSON.stringify({
    schema: "CopyLocaleOverlay/v1", locale: "ja", entities: ["Acme"],
    strings: {
      "a.one": { value: `${T}1`, sourceSha256: sha256("One"), status: "draft" },
      "a.two": { value: `${T}2`, sourceSha256: sha256("Two, before it changed"), status: "draft" },
      "date.present": { value: `${T}3`, sourceSha256: sha256("present"), status: "draft" },
      "a.gone": { value: `${T}4`, sourceSha256: "x", status: "draft" },
    },
  }));
  const { values, entities, report } = await loadOverlay({ locale: "ja", path, atoms });
  assert.equal(values.get("a.one"), `${T}1`);
  assert.equal(values.get("date.present"), `${T}3`);
  assert.equal(values.has("a.two"), false, "a stale translation is not used");
  assert.deepEqual(report.stale, ["a.two"]);
  assert.deepEqual(report.unknown, ["a.gone"]);
  assert.deepEqual(report.missing, ["a.three"]);
  assert.deepEqual(entities, ["Acme"]);
  assert.equal((await loadOverlay({ locale: "en", path, atoms })).values.size, 0, "an en build reads no overlay");
  const wrong = join(dir, "wrong.json");
  await writeFile(wrong, JSON.stringify({ schema: "CopyLocaleOverlay/v1", locale: "fr", strings: {} }));
  await assert.rejects(loadOverlay({ locale: "ja", path: wrong, atoms }), /locale fr/);
});

test("dates are rendered per locale, not translated by hand", () => {
  assert.equal(fmtRange("2023-10", null), "Oct 2023 – present");
  setDateLocale("ja", `${T}`);
  try {
    assert.equal(fmtDate("2023-10"), new Intl.DateTimeFormat("ja", { year: "numeric", month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2023, 9, 1))));
    assert.doesNotMatch(fmtDate("2023-10"), /Oct/);
    assert.match(fmtRange("2023-10", null), new RegExp(`– ${T}$`));
    assert.equal(fmtDate("2025"), "2025");
  } finally {
    setDateLocale("en", "present");
  }
  assert.equal(fmtRange("2023-10", null), "Oct 2023 – present");
});

test("coverage check: translated, entity, unchanged and roman runs; warns unless --strict", async () => {
  const dir = await mkdtemp(join(tmpdir(), "locale-cov-"));
  const en = join(dir, "en"), ja = join(dir, "ja");
  await mkdir(en); await mkdir(ja);
  const page = (lang, body) => `<!doctype html><html lang="${lang}"><head><title>${body[0]}</title></head><body>${body.slice(1).map((b) => `<p>${b}</p>`).join("")}</body></html>`;
  await writeFile(join(en, "index.html"), page("en", ["Home", "Selected work", "Bounded Systems", "Read the notes", "Contact"]));
  await writeFile(join(ja, "index.html"), page("ja", [`${T}`, `${T}`, "Bounded Systems", "Read the notes", `${T} the notes`]));
  await writeFile(join(ja, "locale-report.json"), JSON.stringify({ entities: [] }));
  const script = fileURLToPath(new URL("./check-locale-coverage.mjs", import.meta.url));
  const out = join(dir, "cov.json");
  const warn = spawnSync(process.execPath, [script, "--json", out, en, ja], { encoding: "utf8" });
  assert.equal(warn.status, 0, warn.stderr);
  const { pages } = JSON.parse(await readFile(out, "utf8"));
  const p = pages.find((x) => x.page === "index.html");
  assert.deepEqual({ translated: p.translated, entity: p.entity, unchanged: p.unchanged, roman: p.roman }, { translated: 2, entity: 1, unchanged: 1, roman: 1 });
  const strict = spawnSync(process.execPath, [script, "--strict", en, ja], { encoding: "utf8" });
  assert.equal(strict.status, 1);
});
