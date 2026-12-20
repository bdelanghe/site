#!/usr/bin/env bash
# design-check: an advisory design-tell check (Impeccable `detect`, rule-based).
# It WARNS and never fails: the exit status is 0 except on a usage error.
# A slop flag is a prompt for a second look, not proof that an agent made it.
#
#   scripts/design-check.sh [--github] FILE...   scan files; --github writes Actions annotations
#   scripts/design-check.sh --hook               Claude Code PostToolUse hook (JSON event on stdin)
#
# Only `detect` is ever run: no Impeccable skills, hooks installer, login, Loop or MCP.
# The engine is pinned by sha256 (the digests impeccable@4.13.16 ships in
# skill/scripts/engine-checksums.txt). Locally it is looked up at
# $XDG_DATA_HOME/design-check/bin/impeccable-<ver>-<os>-<arch> (the fleet's
# ~/.lobby/ops/tools/design-check.sh puts it there) and never downloaded by the hook;
# in CI (CI=true) it is downloaded from the engine-v<ver> release and verified.
#
# Ignores: rules brand has acknowledged live in brand's design-check.ignores.json,
# each with a reason and who decided it. Text-content rules are always dropped: this
# check reports layout, type and token findings only. Agents never rewrite public
# copy to make a detector pass.
#
# Design: ~/.lobby/ops/decisions/DESIGN-design-tell-loop-baobab-2026-12-20.md
# (facto research: decision:design-slop-detectors, concept:design-tell-feedback-loop).
set -uo pipefail

# ROLE says where a fix may live. brand: values live here. structure (baobab): no
# values; every fix goes to brand. site: a consumer; values come from brand.
ROLE=site
# Ignores are decided in brand; read them from a local brand checkout (CI checks it out).
IGNORES_DEFAULT="${BRAND_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/git/repos/io.github/bounded-systems/brand}/design-check.ignores.json"

ENGINE_VERSION=0.1.51
engine_sha256() {   # a case, not an associative array: macOS ships bash 3.2
  case "$1" in
    darwin-arm64) echo 4259718ccdbf4152b70dc0fada0e7242479046fc579e5fb3f8f7841db373e1f4 ;;
    darwin-x64)   echo a40aac34a2b8bdfc213b93278bd2301a891729c3514c6f35ab03d855ec505ef2 ;;
    linux-x64)    echo 0354725e3ddf16801514decb27d0a21d41c2451b524608065f07689cfa57c3d8 ;;
    linux-arm64)  echo 7e46fd579493d0c9c99af8b86c8efde4dacd423d88597fa4db18847a5bf39177 ;;
  esac
}

root=$(cd "$(dirname "$0")/.." && pwd)
mode=text
case "${1:-}" in
  --hook) mode=hook; shift ;;
  --github) mode=github; shift ;;
esac

say() { [ "$mode" = hook ] || printf 'design-check: %s\n' "$*" >&2; }

os=$(uname -s | tr 'A-Z' 'a-z'); arch=$(uname -m)
case "$arch" in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; esac
asset="impeccable-$os-$arch"; want=$(engine_sha256 "$os-$arch")
[ -n "$want" ] || { say "no pinned engine for $os-$arch; skipped"; exit 0; }

data="${XDG_DATA_HOME:-$HOME/.local/share}/design-check"
state="${XDG_STATE_HOME:-$HOME/.local/state}/design-check"
bin="$data/bin/impeccable-$ENGINE_VERSION-$os-$arch"
if [ ! -x "$bin" ] && [ "${CI:-}" = true ]; then
  mkdir -p "$data/bin"
  curl -fsSL -o "$bin.part" \
    "https://github.com/pbakaus/impeccable/releases/download/engine-v$ENGINE_VERSION/$asset" \
    && chmod +x "$bin.part" && mv "$bin.part" "$bin" || { say "engine download failed; skipped"; exit 0; }
fi
[ -x "$bin" ] || { say "engine not installed at $bin; skipped (the hook never downloads)"; exit 0; }
got=$( (sha256sum "$bin" 2>/dev/null || shasum -a 256 "$bin") | cut -d' ' -f1)
[ "$got" = "$want" ] || { say "engine sha256 $got is not the pinned $want; refusing to run it"; exit 0; }

files=()
if [ "$mode" = hook ]; then
  event=$(cat)
  f=$(printf '%s' "$event" | python3 -I -c 'import json,sys
try: print((json.load(sys.stdin).get("tool_input") or {}).get("file_path") or "")
except Exception: print("")')
  case "$f" in
    */tokens/tokens.json) f="${f%.json}.css" ;;   # detect reads CSS; tokens.css is built from tokens.json
    *.css|*.html|*/spike/att/*.json) ;;
    *) exit 0 ;;
  esac
  case "$f" in *.json) exit 0 ;; esac            # att JSON: no static scan yet (see the interaction-states issue)
  [ -f "$f" ] || exit 0
  files=("$f")
else
  files=("$@")
  [ "${#files[@]}" -gt 0 ] || { echo "usage: $0 [--github|--hook] FILE..." >&2; exit 64; }
fi

case "$IGNORES_DEFAULT" in /*) ;; *) IGNORES_DEFAULT="$root/$IGNORES_DEFAULT" ;; esac
ignores="${DESIGN_CHECK_IGNORES:-$IGNORES_DEFAULT}"
mkdir -p "$state/home"
out=$(mktemp); trap 'rm -f "$out"' EXIT
HOME="$state/home" IMPECCABLE_HOME="$state/home/.impeccable" DO_NOT_TRACK=1 \
  "$bin" detect --json --no-config "${files[@]}" > "$out" 2>/dev/null
rc=$?
if [ "$rc" -ne 0 ] && [ "$rc" -ne 2 ]; then say "detect could not scan (exit $rc); skipped"; exit 0; fi

python3 -I - "$mode" "$ROLE" "$ignores" "$out" "$root" <<'PY'
import json, os, re, sys
mode, role, ignores_path, out, root = sys.argv[1:6]

# Text-content rules: never reported (no agent rewrite loop on public copy).
TEXT = {"em-dash-overuse", "marketing-buzzword", "aphoristic-cadence",
        "theater-slop-phrase", "repeated-container-text"}
# Rules lone and the token-a11y suite own: lone wins where they overlap.
LONE = {"low-contrast", "gray-on-color", "tiny-text", "undersized-ui-text"}
# rule -> (token group in brand tokens/tokens.json, token-level fix)
FIX = {
  "overused-font": ("font.*", "choose another family for the font token"),
  "italic-serif-display": ("font.display", "pick a display face or style that is not the default"),
  "cream-palette": ("color.*", "change the background color token (colors are moving to their own repo)"),
  "ai-color-palette": ("color.*", "change the accent color tokens"),
  "flat-type-hierarchy": ("size.*", "widen the steps of the type scale tokens"),
  "oversized-h1": ("size.*", "lower the display size token"),
  "extreme-negative-tracking": ("tracking.*", "relax the letter-spacing token"),
  "wide-tracking": ("tracking.*", "tighten the letter-spacing token"),
  "tight-leading": ("leading.*", "raise the line-height token"),
  "monotonous-spacing": ("space.*", "vary the spacing scale tokens"),
  "cramped-padding": ("space.*", "raise the padding token"),
  "border-accent-on-rounded": ("radius.*", "drop the accent border or the radius token on that surface"),
}

ignored = {}
try:
    for x in json.load(open(ignores_path)).get("ignores", []):
        ignored[x["rule"]] = x
except Exception:
    pass

items = json.load(open(out)) or []
rows, seen, lone = [], set(), 0
for x in items:
    rule = x.get("antipattern") or x.get("rule") or x.get("id") or "?"
    if rule in TEXT or rule in ignored:
        continue
    if rule in LONE:          # lone and token-a11y own these: counted, not listed
        lone += 1
        continue
    path, line = x.get("file") or x.get("path") or "", x.get("line")
    if (rule, path, line) in seen:
        continue
    seen.add((rule, path, line))
    token = None
    if path and line and os.path.isfile(path):
        try:
            src = open(path, encoding="utf-8", errors="replace").read().splitlines()[int(line) - 1]
            m = re.search(r"(--[\w-]+)\s*:", src) or re.search(r"var\((--[\w-]+)", src)
            token = m.group(1) if m else None
        except Exception:
            pass
    group, fix = FIX.get(rule, (None, None))
    if role == "structure":
        where = "the value comes from the brand pinning; fix it in bounded-systems/brand, never in baobab"
    elif role == "site" and group:
        where = f"fix the {group} token in bounded-systems/brand, not a value here ({fix})"
    elif role == "site":
        where = "a layout or markup choice, not a token; raise it rather than reworking the page"
    else:
        where = f"{fix} ({group} in tokens/tokens.json)" if fix else "see the rule description; fix at the token, not per component"
    via = token or (group and f"brand {group}") or "no token found"
    rel = os.path.relpath(path, root) if path else ""
    rows.append((rule, x.get("severity", ""), rel, line, f"{rule} <- {via} -> {where}"))

if mode == "github":
    for rule, sev, rel, line, msg in rows:
        loc = f"file={rel}" + (f",line={line}" if line else "")
        print(f"::warning {loc},title=design-check {rule}::{msg}")
    skipped = ", ".join(f"{r} ({v.get('reason','')})" for r, v in ignored.items())
    print(f"design-check: {len(rows)} finding(s), advisory only; {lone} left to lone and token-a11y. Acknowledged in brand: {skipped or 'none loaded'}.")
elif mode == "hook":
    if rows:
        lines = ["design-check (advisory, Impeccable detect): rule <- token -> token-level fix"]
        lines += [f"- {r[2]}{':' + str(r[3]) if r[3] else ''} {r[4]}" for r in rows]
        lines.append("Warn-only. Do not change public copy to satisfy a detector.")
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse",
                                                 "additionalContext": "\n".join(lines)}}))
else:
    for r in rows:
        print(f"{r[2]}{':' + str(r[3]) if r[3] else ''} {r[4]}")
    if not rows:
        print("design-check: clean (after brand-acknowledged ignores)")
    if lone:
        print(f"design-check: {lone} contrast or text-size finding(s) left to lone and token-a11y")
PY
exit 0
