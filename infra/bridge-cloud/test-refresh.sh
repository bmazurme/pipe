#!/usr/bin/env bash
#
# Tests for refresh-vm-db.sh (fake ssh / curl, stub cloud-pg.sh and cloud-stack.sh; nothing real is touched):  bash infra/bridge-cloud/test-refresh.sh
# The database part (refresh-load / refresh-swap) is tested against a real Postgres in test-refresh-pg.sh.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -8; fi; }
LOG="$T/calls.log"; export LOG
ord() { grep -n "$1" "$LOG" | head -1 | cut -d: -f1; }

cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
host=""; for a in "${@:1:$#-1}"; do case "$a" in *@*) host="$a";; esac; done
cmd="${@: -1}"; stdin=""; [ -t 0 ] || stdin="$(cat)"
case "$host" in
  *@vm)
    case "$stdin" in
      *"# FACTS"*) echo "ssh vm FACTS" >> "$LOG"
        echo "term=${FAKE_TERM-0|vm}"; echo "backend_wanted=${FAKE_WANTED-1}"; echo "replica=${FAKE_REPLICA-replica|standby_red_vm|streaming|0}"; echo "size=size|12 MB"
        [ -z "${FAKE_VM_DOWN:-}" ] || exit 255 ;;
      *"# SWAP"*) echo "ssh vm SWAP" >> "$LOG"; printf '%s\n' "$stdin" | grep -E 'scale|refresh-swap' | sed 's/^/  swap-script: /' >> "$LOG"; [ -z "${FAKE_SWAP_FAIL:-}" ] || exit 1 ;;
      *)
        case "$cmd" in
          *"tee "*"bridge-pg.sh"*) echo "ssh vm INSTALL ($(printf '%s' "$stdin" | wc -c | tr -d ' ') bytes)" >> "$LOG" ;;
          *refresh-load*) echo "ssh vm LOAD ($stdin)" >> "$LOG"; [ -z "${FAKE_LOAD_FAIL:-}" ] || { echo "the restore failed" >&2; exit 1; } ;;
        esac ;;
    esac ;;
  *@white)
    case "$cmd" in
      *pg_isready*) echo "ssh white pg_isready" >> "$LOG"; [ -z "${FAKE_WHITE_DOWN:-}" ]; exit $? ;;
      *pg_dump*) echo "ssh white pg_dump" >> "$LOG"; printf 'DUMP-OF-WHITE' ;;
    esac ;;
esac
exit 0
SH
cat > "$BIN/curl" <<'SH'
#!/usr/bin/env bash
echo "curl $*" >> "$LOG"
case "${FAKE_SITE-pi}" in none) printf 'HTTP/2 503\r\n\r\n';; *) printf 'HTTP/2 200\r\nx-pipe-site: %s\r\n\r\n' "${FAKE_SITE-pi}";; esac
SH
for n in cloud-pg cloud-stack; do printf '#!/usr/bin/env bash\necho "%s $*" >> "$LOG"\n[ -n "${FAKE_CHECK_FAIL:-}" ] && [ "$*" = "%s" ] && exit 1\nexit 0\n' "$n" "${FAKE_CHECK_ARGS:-compare --deep}" > "$BIN/$n.sh"; done
chmod +x "$BIN/ssh" "$BIN/curl" "$BIN/cloud-pg.sh" "$BIN/cloud-stack.sh"
export WHITE=pi@white VM=bmazur@vm VM_SSH_OPTS="" CLOUD_PG="$BIN/cloud-pg.sh" CLOUD_STACK="$BIN/cloud-stack.sh"
R() { : > "$LOG"; bash "$HERE/refresh-vm-db.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
refused() { [ "$?" = 1 ] && grep -q 'REFUSED' "$T/err"; }
mutated() { grep -qE 'INSTALL|LOAD|SWAP|pg_dump' "$LOG"; }

# ---- the refusals: each one before anything is changed
FAKE_TERM='1|vm' R; refused && grep -q 'epoch 1' "$T/err" && ! mutated; check "refuses a database whose own term is epoch 1 (it has led — its writes exist nowhere else)" $?
FAKE_TERM='2|pi' R; refused && ! mutated; check "refuses any epoch other than 0 (a database that took the lead back from the VM)" $?
FAKE_TERM='' R; refused && grep -q 'cannot read the term' "$T/err" && ! mutated; check "refuses when the term cannot be read (bridge-pg down or missing)" $?
FAKE_SITE=vm R; refused && grep -q 'the VM leads' "$T/err" && ! mutated; check "refuses when the public name is answered by the VM" $?
FAKE_SITE=none R; refused && grep -q 'refusing to guess' "$T/err" && ! mutated; check "refuses when it cannot tell who answers on the public name" $?
FAKE_REPLICA='' R; refused && grep -q 'not streaming' "$T/err" && ! mutated; check "refuses when red has no replica (the refresh reaches red through the WAL)" $?
FAKE_REPLICA='replica|standby_red_vm|catchup|0' R; refused && grep -q 'not streaming' "$T/err" && ! mutated; check "refuses when the replica is not streaming (catchup)" $?
FAKE_REPLICA='replica|standby_red_vm|streaming|99999999' R; refused && grep -q 'behind' "$T/err" && ! mutated; check "refuses a replica more than MAX_LAG_BYTES behind" $?
FAKE_WHITE_DOWN=1 R; refused && grep -q "white's database does not answer" "$T/err" && ! mutated; check "refuses when white's database does not answer" $?
FAKE_VM_DOWN=1 R; refused && grep -q 'did not answer over ssh' "$T/err" && ! mutated; check "a VM that does not answer: one attempt, refused, nothing changed" $?
[ "$(grep -c 'ssh vm FACTS' "$LOG")" = 1 ]; check "…and the facts were asked for once, not retried" $?

# ---- the switch calls it with white already stopped: no site header to read
FAKE_SITE=none PUBLIC_SITE_CHECK=skip R --dry-run; code=$?
[ "$code" = 0 ] && grep -q 'public-name check is skipped' "$T/out" && ! grep -q 'curl' "$LOG"; check "PUBLIC_SITE_CHECK=skip: the public name is not asked (white is stopped), every other check still runs" $?
FAKE_SITE=none PUBLIC_SITE_CHECK=skip FAKE_TERM='1|vm' R --dry-run; refused; check "PUBLIC_SITE_CHECK=skip does not skip the term check (a database that has led is never refreshed)" $?
FAKE_SITE=none PUBLIC_SITE_CHECK=yes R --dry-run; refused && grep -q 'refusing to guess' "$T/err"; check "only the exact word «skip» skips" $?

# ---- the dry run
R --dry-run; code=$?
[ "$code" = 0 ] && grep -q 'dry run: every check passed' "$T/out" && ! mutated && ! grep -q 'cloud-pg\|cloud-stack' "$LOG"; check "--dry-run: every check passes and NOTHING is changed (no install, no dump, no swap, no stack calls)" $?
grep -q 'own term: epoch 0, site vm' "$T/out" && grep -q 'X-Pipe-Site: pi' "$T/out" && grep -q 'streams, lag 0' "$T/out"; check "--dry-run: says what it found" $?
R --bogus; [ "$?" = 2 ]; check "an unknown argument is usage, exit 2" $?

# ---- the refresh
R; code=$?
[ "$code" = 0 ] && grep -q 'done: the VM.s copy of the database is fresh' "$T/out"; check "a refresh runs to the end and says what it kept" $?
a="$(ord 'ssh vm INSTALL')"; b="$(ord 'ssh vm LOAD')"; c="$(ord 'ssh vm SWAP')"; d="$(ord 'cloud-pg.sh\|cloud-pg compare\|^cloud-pg ')"
[ -n "$a" ] && [ "$a" -lt "$b" ] && [ "$b" -lt "$c" ] && [ "$c" -lt "$(ord 'cloud-pg status')" ]; check "order: install → staged load → swap → checks" $?
grep -q 'ssh vm LOAD (DUMP-OF-WHITE)' "$LOG"; check "the VM receives white's dump on stdin (nothing stored on this machine)" $?
grep -q 'ssh white pg_dump' "$LOG" && ! grep -qE 'ssh white .*(DROP|UPDATE|ALTER|INSERT|rm )' "$LOG"; check "white is only read (pg_dump / pg_isready)" $?
grep -q 'swap-script: .*scale bridge_backend=0' "$LOG" && grep -q 'swap-script: .*refresh-swap' "$LOG" && grep -q 'swap-script: .*scale bridge_backend=\$n' "$LOG"; check "the swap step stops the backend, swaps, and puts the backend back" $?
s="$(grep 'swap-script:' "$LOG")"; [ "$(printf '%s\n' "$s" | grep -n 'scale bridge_backend=0' | head -1 | cut -d: -f1)" -lt "$(printf '%s\n' "$s" | grep -n 'refresh-swap' | head -1 | cut -d: -f1)" ] && [ "$(printf '%s\n' "$s" | grep -n 'refresh-swap' | cut -d: -f1 | head -1)" -lt "$(printf '%s\n' "$s" | grep -n 'scale bridge_backend=\$n' | cut -d: -f1 | head -1)" ]; check "backend 0 → refresh-swap → backend back, in that order" $?
grep -q 'cloud-pg status' "$LOG" && grep -q 'cloud-pg compare --deep' "$LOG" && grep -q 'cloud-stack verify' "$LOG"; check "afterwards: replica status, the deep VM-red comparison and the stack's own verification" $?

# ---- failures
FAKE_LOAD_FAIL=1 R; code=$?
[ "$code" = 1 ] && grep -q 'staged copy failed' "$T/err" && ! grep -q 'ssh vm SWAP' "$LOG"; check "a failed staged load stops BEFORE the swap — the backend is never stopped, the live copy never touched" $?
FAKE_SWAP_FAIL=1 R; code=$?
[ "$code" = 1 ] && grep -q 'swap step reported a failure' "$T/err" && ! grep -q 'cloud-pg' "$LOG"; check "a failed swap is reported and the checks are not run on top of it" $?
FAKE_WANTED=0 R; [ "$?" = 0 ] && ! grep -q 'cloud-stack verify' "$LOG"; check "a backend wanted at 0 (fenced, or following the home) is left at 0: no stack verification is asked for" $?
FAKE_CHECK_FAIL=1 R; code=$?
[ "$code" = 1 ] && grep -q 'a check above failed' "$T/err"; check "a failing comparison is a non-zero exit with the previous copy still mentioned" $?
grep -q 'ntlstl-db_prev_' "$T/err" "$T/out"; check "the way back (the previous copy) is always named" $?

echo; echo "$NPASS passed, $NFAIL failed"; [ "$NFAIL" = 0 ]
