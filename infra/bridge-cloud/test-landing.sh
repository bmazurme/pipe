#!/usr/bin/env bash
#
# Tests for landing-sync.sh (a fake ssh runs the remote command locally, each «host» is a directory; nothing real is touched):  bash infra/bridge-cloud/test-landing.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -8; fi; }
LOG="$T/calls.log"; export LOG

cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
host=""; nflag=0
args=("$@"); n=${#args[@]}; i=0
while [ "$i" -lt $((n - 1)) ]; do
  case "${args[$i]}" in -n) nflag=1;; -o|-i) i=$((i + 1));; *@*) host="${args[$i]}";; esac
  i=$((i + 1))
done
cmd="${args[$((n - 1))]}"
echo "$host :: ${cmd:0:120}" >> "$LOG"
[ "${FAKE_FAIL_HOST:-}" = "$host" ] && { echo "ssh: connect failed" >&2; exit 255; }
if [ "$nflag" = 1 ]; then exec bash -c "$cmd" < /dev/null; else exec bash -c "$cmd"; fi
SH
printf '#!/usr/bin/env bash\nexec "$@"\n' > "$BIN/sudo"; chmod +x "$BIN/ssh" "$BIN/sudo"

W="$T/white"; V="$T/vm"
export WHITE=pi@white VM=bmazur@vm VM_SSH_OPTS="-i /k/vm" WHITE_LANDING="$W" VM_LANDING="$V" WHITE_DRIVER=local
# a landing volume: releases/<name>/index.html + a `current` link
mk() { # <dir> <live> <release>...
  local d="$1" live="$2"; shift 2; mkdir -p "$d/releases"
  for r in "$@"; do mkdir -p "$d/releases/$r/assets"; printf '<html>%s</html>' "$r" > "$d/releases/$r/index.html"; printf 'css-%s' "$r" > "$d/releases/$r/assets/a.css"; done
  [ -z "$live" ] || ln -s "releases/$live" "$d/current"; }
reset() { rm -rf "$W" "$V"; mkdir -p "$W" "$V"; : > "$LOG"; }
S() { bash "$HERE/landing-sync.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
live() { readlink "$1/current" 2>/dev/null; }

# ---- status
reset; mk "$W" r2 r1 r2; mk "$V" "" ; S status; code=$?
[ "$code" = 0 ] && grep -q 'white *2 release(s); live: releases/r2' "$T/out" && grep -q 'VM *0 release(s); live: none' "$T/out"; check "status: releases and the live one at each place, an empty volume says none" $?
reset; mk "$W" r2 r1 r2; before="$(find "$W" "$V" | sort | md5 2>/dev/null || find "$W" "$V" | sort | md5sum)"; S status; after="$(find "$W" "$V" | sort | md5 2>/dev/null || find "$W" "$V" | sort | md5sum)"; [ "$before" = "$after" ] && [ -z "$(ls -A "$V")" ]; check "status changes nothing" $?

# ---- to-vm
reset; mk "$W" r2 r1 r2; S to-vm; code=$?
[ "$code" = 0 ] && [ "$(live "$V")" = releases/r2 ] && cmp -s "$W/releases/r2/index.html" "$V/releases/r2/index.html" && cmp -s "$W/releases/r1/assets/a.css" "$V/releases/r1/assets/a.css" && grep -q 'verified: all 4 source files' "$T/out"; check "to-vm: every release arrives (subdirectories too) and current points at white's live one" $?
reset; mk "$W" r2 r1 r2; mk "$V" r1 r1; S to-vm; [ "$(live "$V")" = releases/r2 ] && [ -d "$V/releases/r1" ] && grep -q 'before: releases/r1' "$T/out" && grep -q 'ln -sfn releases/r1 current' "$T/out"; check "to-vm: current is moved to the new release; the previous one stays and the line says how to go back" $?
reset; mk "$W" r2 r1 r2; mk "$V" r2 r1 r2; S to-vm; [ "$?" = 0 ] && grep -q 'already r2 at bmazur@vm — unchanged' "$T/out" || grep -q 'already r2 at .*unchanged' "$T/out"; check "to-vm: when the live page is already the same, it says unchanged (a second run is a no-op)" $?
reset; mk "$W" r2 r1 r2; mk "$V" r9 r9; S to-vm; [ "$?" = 1 ] && grep -q 'not among the releases' "$T/err" && [ "$(live "$V")" = releases/r9 ] && [ ! -d "$V/releases/r2" ]; check "to-vm: a live page at the VM that white does not know is REFUSED, nothing is copied" $?
reset; mk "$W" r2 r1 r2; mk "$V" r9 r9; FORCE=1 S to-vm; [ "$?" = 0 ] && [ "$(live "$V")" = releases/r2 ] && [ -d "$V/releases/r9" ]; check "to-vm: FORCE=1 replaces it, and the VM's own release is kept in releases/" $?
reset; mk "$W" "" r1; S to-vm; [ "$?" = 1 ] && grep -q 'has no live page' "$T/err" && [ -z "$(ls -A "$V")" ]; check "to-vm: a source without current is an error (never copy «nothing» and call it done)" $?
reset; mk "$W" r2 r1; S to-vm; [ "$?" = 1 ] && grep -q 'missing or empty' "$T/err" && [ -z "$(ls -A "$V")" ]; check "to-vm: current pointing at a release that is not there is an error" $?
reset; mk "$W" r2 r2; ln -sfn ../../etc "$W/current"; S to-vm; [ "$?" = 1 ] && [ -z "$(ls -A "$V")" ]; check "to-vm: a current that is not releases/<name> is refused" $?
reset; mk "$W" r2 r2; mk "$V" "" r2; printf 'different' > "$V/releases/r2/index.html"; S to-vm; [ "$?" = 1 ] && grep -q 'differ in size' "$T/err"; check "to-vm: a release name present at the VM with other bytes is reported, exit 1 (never overwritten)" $?
reset; mk "$W" r2 r2; MAX_MB=0 S to-vm; [ "$?" = 1 ] && grep -q 'more than MAX_MB' "$T/err" && [ -z "$(ls -A "$V")" ]; check "to-vm: more than MAX_MB is refused before anything is sent" $?
reset; mk "$W" r2 r2; FAKE_FAIL_HOST=bmazur@vm S to-vm; [ "$?" = 1 ]; check "to-vm: an unreachable VM is a failure" $?
reset; mk "$W" r2 r2; S to-vm; ! grep -q 'rsync -a --delete\|--delete' "$HERE/landing-sync.sh" && ! grep -q -- '--delete' "$LOG"; check "nothing deletes (no --delete)" $?
reset; mk "$W" r2 r2; S to-vm; [ ! -e "$V/.current.new" ]; check "to-vm: no temporary link is left behind" $?

# ---- to-white (the way back)
reset; mk "$W" r2 r1 r2; mk "$V" r3 r1 r2 r3; S to-white; code=$?
[ "$code" = 0 ] && [ "$(live "$W")" = releases/r3 ] && cmp -s "$V/releases/r3/index.html" "$W/releases/r3/index.html" && [ -d "$W/releases/r2" ]; check "to-white: a page published on the VM becomes white's live one; white's older releases stay" $?
reset; mk "$W" r8 r8; mk "$V" r3 r3; S to-white; [ "$?" = 1 ] && grep -q 'not among the releases' "$T/err" && [ "$(live "$W")" = releases/r8 ]; check "to-white: a page published at home since the last copy is not replaced silently" $?
reset; mk "$W" r2 r2; mk "$V" "" ; S to-white; [ "$?" = 1 ] && grep -q 'has no live page' "$T/err" && [ "$(live "$W")" = releases/r2 ]; check "to-white: an empty VM volume does not touch white's page" $?

# ---- usage
S bogus; [ "$?" = 2 ]; check "an unknown command: usage, exit 2" $?

echo; echo "$NPASS passed, $NFAIL failed"; [ "$NFAIL" = 0 ]
