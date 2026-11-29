#!/usr/bin/env bash
#
# The secret scan's own test (run by .github/workflows/security-scan.yml before it trusts the scan): builds a throwaway git repository with
# made-up secrets (random every run, so nothing token-shaped is committed here) and checks that .gitleaks.toml
#   - still reports a vendor token and a generic key in ordinary code, and a vendor token even inside a test file, and
#   - stays quiet about a made-up generic key in a test file.
# A config that excused too much (or a gitleaks that stopped finding things) would otherwise make the nightly scan silently green.
#
#   GITLEAKS=/path/to/gitleaks bash infra/security-scan/selfcheck.sh
set -uo pipefail

GITLEAKS="${GITLEAKS:-gitleaks}"
HERE="$(cd "$(dirname "$0")" && pwd)"
CONFIG="$HERE/../../.gitleaks.toml"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
FAILED=0

rand() { LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c "$1"; }

# findings <rule>:<file> pairs of a scan of the throwaway repo, one per line
scan() {
  rm -f "$T/out.json"
  "$GITLEAKS" git --no-banner --redact -c "$CONFIG" -r "$T/out.json" "$T/repo" > /dev/null 2>&1 || true
  [ -f "$T/out.json" ] || { echo ""; return; }
  grep -o '"RuleID": *"[^"]*"\|"File": *"[^"]*"' "$T/out.json" | sed -E 's/"[A-Za-z]+": *"([^"]*)"/\1/' | paste -d' ' - - | sort -u
}

new_repo() {
  rm -rf "$T/repo"; mkdir -p "$T/repo/src"
  git -C "$T/repo" init -q
  git -C "$T/repo" config user.email t@example.com; git -C "$T/repo" config user.name t
}
commit() { git -C "$T/repo" add -A && git -C "$T/repo" commit -q -m "$1"; }

check() { # check <name> <expected: found|quiet> <grep pattern on the findings>
  local name="$1" want="$2" pattern="$3" out
  out="$(scan)"
  if { [ "$want" = found ] && printf '%s\n' "$out" | grep -q -- "$pattern"; } || { [ "$want" = quiet ] && ! printf '%s\n' "$out" | grep -q -- "$pattern"; }; then
    echo "ok   $name"
  else
    echo "FAIL $name (wanted: $want /$pattern/; findings: ${out:-none})"; FAILED=$((FAILED + 1))
  fi
}

new_repo
printf 'const token = "ghp_%s";\n' "$(rand 36)" > "$T/repo/src/client.ts"; commit a
check "a GitHub token in ordinary code is reported" found 'github-pat src/client.ts'

new_repo
printf 'const token = "ghp_%s";\n' "$(rand 36)" > "$T/repo/src/client.test.ts"; commit a
check "a GitHub token inside a test file is still reported" found 'github-pat src/client.test.ts'

new_repo
printf 'const api_key = "%s";\n' "$(rand 40)" > "$T/repo/src/client.ts"; commit a
check "a generic key in ordinary code is reported" found 'generic-api-key src/client.ts'

new_repo
printf 'const api_key = "%s";\n' "$(rand 40)" > "$T/repo/src/client.test.ts"; commit a
check "a made-up generic key in a test file is not" quiet 'generic-api-key'

new_repo
printf 'export const x = 1;\n' > "$T/repo/src/clean.ts"; commit a
check "clean code is quiet" quiet '.'

[ "$FAILED" -eq 0 ] && echo "all ok" || { echo "$FAILED failed"; exit 1; }
