#!/usr/bin/env bash
#
# Which functions of a Go module the PINNED Xray binary actually carries (S9, #1383). Trivy reports a vulnerable module by its version in the build's
# module list; the Go linker drops every function nothing reaches, so a module can be "in" the binary and its vulnerable code not. This lists what is
# left, from the function table, for one module:
#
#   bash infra/xray-pin/linked-code.sh                          # github.com/pion/dtls/v3 (CVE-2026-135388 / GHSA-7c2r-jhm9-43vf), the pinned image
#   bash infra/xray-pin/linked-code.sh github.com/pion/stun/v3 ghcr.io/xtls/xray-core:26.11.9
#
# Exit 0: only the package's init is linked (nothing of it can run) — the case in which a .trivyignore entry for it is honest.
# Exit 1: real functions are linked: the finding stands, bump the pin (or find where Xray calls it). Exit 2: could not tell.
# Run it again whenever the pin changes, and before renewing the .trivyignore entry. Needs docker and `strings`; reads the linux/amd64 image, the one Trivy scans.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$HERE/../.."
MODULE="${1:-github.com/pion/dtls/v3}"
PIN="${2:-$(grep -h -m1 -oE 'ghcr\.io/xtls/xray-core:[^ ]+@sha256:[0-9a-f]{64}' "$ROOT/worker/Dockerfile")}"
[ -n "$PIN" ] || { echo "no xray pin found in worker/Dockerfile"; exit 2; }

T="$(mktemp -d)"
NAME="linkedcode-$$"
trap 'docker rm -f "$NAME" > /dev/null 2>&1; rm -rf "$T"' EXIT

docker create --platform linux/amd64 --name "$NAME" "$PIN" > /dev/null 2>&1 || { echo "could not create a container from $PIN"; exit 2; }
docker cp "$NAME:/usr/local/bin/xray" "$T/xray" > /dev/null 2>&1 || { echo "no /usr/local/bin/xray in $PIN"; exit 2; }

# The binary has no symbol section (stripped), but its function table keeps names: «<module>.<func>» and «<module>/<subpackage>.<func>».
# `strings` is read once into a file: `strings | grep -q` under pipefail reports a failure when grep stops reading early (SIGPIPE).
strings -a "$T/xray" > "$T/strings.txt" 2> /dev/null || true
[ -s "$T/strings.txt" ] || { echo "could not read strings from the binary (is binutils/strings installed?)"; exit 2; }
ESCAPED="$(printf '%s' "$MODULE" | sed 's/[.[\*^$/]/\\&/g')"

if ! grep -q "^${ESCAPED}" "$T/strings.txt"; then
  echo "$MODULE is not in $PIN at all"
  exit 0
fi

FUNCS="$(grep -E "^${ESCAPED}(/[A-Za-z0-9_./-]+)?\.[A-Za-z(*]" "$T/strings.txt" | sort -u)"

REAL="$(printf '%s\n' "$FUNCS" | grep -vE '\.init$|\.init\.[0-9]+$|\.init\.func[0-9]+$' | grep -v '^$' || true)"

if [ -z "$REAL" ]; then
  echo "$MODULE in $PIN: linked, but only its package initialisation —"
  printf '%s\n' "$FUNCS" | sed 's/^/  /'
  echo "nothing of it is callable."
  exit 0
fi

echo "$MODULE in $PIN: $(printf '%s\n' "$REAL" | wc -l | tr -d ' ') function(s) linked:"
printf '%s\n' "$REAL" | head -20 | sed 's/^/  /'
exit 1
