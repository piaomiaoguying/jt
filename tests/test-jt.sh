#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

fail() { echo "FAIL: $*" >&2; exit 1; }

[[ -f SKILL.md ]] || fail "SKILL.md missing"
if printf '%s\n' * | grep -qx 'skill.md'; then fail "lowercase skill.md should not be present in the public copy"; fi

bash -n scripts/jt-shot.sh || fail "jt-shot.sh syntax"
bash -n scripts/detect-lock.sh || fail "detect-lock.sh syntax"
node --check scripts/chrome-direct-shot.mjs || fail "chrome-direct-shot syntax"
node --check scripts/cdp-pdf-shot.mjs || fail "cdp-pdf-shot syntax"

set +e
usage=$(bash scripts/jt-shot.sh 2>&1)
code=$?
set -e
[[ "$code" -eq 64 ]] || fail "jt-shot.sh without args should exit 64, got $code"
printf '%s' "$usage" | grep -q -- '--chrome' || fail "usage does not mention --chrome"

set +e
lock=$(bash scripts/detect-lock.sh 2>/dev/null)
lock_code=$?
set -e
case "$lock" in LOCKED|UNLOCKED|UNKNOWN) ;; *) fail "unexpected lock state: $lock" ;; esac
case "$lock_code" in 0|1|2) ;; *) fail "unexpected lock exit code: $lock_code" ;; esac

if grep -R -n -E '/Users/[^/]+/|/Volumes/|工作/' SKILL.md README.md scripts >/dev/null; then
  fail "personal or local absolute path found"
fi

echo "jt tests passed"
