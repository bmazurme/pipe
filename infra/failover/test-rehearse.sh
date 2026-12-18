#!/usr/bin/env bash
#
# Tests for rehearse.sh (fake ssh / curl / failover scripts; nothing real is touched):  bash infra/failover/test-rehearse.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; { echo "-- out:"; tail -n 8 "$T/out"; echo "-- report:"; cat "$T/state/report.json" 2>/dev/null; echo "-- posted:"; cat "$T/posted" 2>/dev/null; } | sed 's/^/     /'; fi; }
has() { grep -q -- "$1" "$2"; }

mkdir -p "$T/bin"
# fake ssh: answers (or not)
cat > "$T/bin/ssh" <<'SH'
#!/usr/bin/env bash
[ -z "${FAKE_WHITE_DOWN:-}" ] || exit 255
exit 0
SH
# fake curl: the leader header, and the report post
cat > "$T/bin/curl" <<'SH'
#!/usr/bin/env bash
args="$*"
case "$args" in
  *"-X POST"*)
    for a in "$@"; do case "$a" in @*) cp "${a#@}" "$T/posted";; esac; done
    echo "$args" >> "$T/curl.log"
    printf '%s' "${FAKE_POST_CODE:-201}" ;;
  *) [ -z "${FAKE_LEADER-pi}" ] || printf 'HTTP/2 200\r\nx-pipe-site: %s\r\n\r\n' "${FAKE_LEADER-pi}" ;;
esac
SH
cat > "$T/to-vm.sh" <<'SH'
#!/usr/bin/env bash
echo "to-vm $*" >> "$T/calls"
[ -z "${FAKE_TOVM_FAIL:-}" ] || { echo "REFUSED: $FAKE_TOVM_FAIL" >&2; exit 1; }
echo "check: every precondition holds. Nothing was changed."
SH
cat > "$T/to-pi.sh" <<'SH'
#!/usr/bin/env bash
echo "to-pi $*" >> "$T/calls"
[ -z "${FAKE_TOPI_FAIL:-}" ] || { echo "REFUSED: $FAKE_TOPI_FAIL" >&2; exit 1; }
echo "check: every precondition holds."
SH
cat > "$T/prep.sh" <<'SH'
#!/usr/bin/env bash
echo "prep $*" >> "$T/calls"
case "$1" in
  --check) [ -z "${FAKE_STALE:-}" ] || { echo "STALE: white's bridge.env changed since red's copy was made — run prepare-red.sh"; exit 1; }; echo "current";;
  --verify) [ -z "${FAKE_BADKEY:-}" ] || { echo "ERROR: decryption failed — wrong key" >&2; exit 1; }; echo "verified";;
esac
SH
chmod +x "$T"/bin/* "$T"/*.sh
export T PATH="$T/bin:$PATH"

run() { # extra env assignments via the environment; leaves exit code in $RC
  rm -rf "$T/state" "$T/calls" "$T/posted" "$T/curl.log"
  env STATE_DIR="$T/state" HOME="$T/home" SWITCH_TO_VM="$T/to-vm.sh" SWITCH_TO_PI="$T/to-pi.sh" PREPARE_RED="$T/prep.sh" \
    REHEARSE_ENV="$T/none.env" REHEARSE_HOST=mac "$@" bash "$HERE/rehearse.sh" $RUN_ARGS > "$T/out" 2>&1 </dev/null
  RC=$?
}
RUN_ARGS=""

# 1. the home leads, all good → rehearses the switch TO THE VM
run FAKE_LEADER=pi BRIDGE_URL=https://b.example BRIDGE_API_KEY=k
check "everything passes: exit 0" $([ "$RC" = 0 ] && echo 0 || echo 1)
check "the home leads → switch-to-vm.sh check" $(has 'to-vm check' "$T/calls" && ! has to-pi "$T/calls" && echo 0 || echo 1)
check "red's secrets are checked" $(has 'prep --check' "$T/calls" && echo 0 || echo 1)
check "no age key → --verify is not run" $(! has 'prep --verify' "$T/calls" && echo 0 || echo 1)
check "the report is posted, ok true, direction to-vm" $(has '"ok":true' "$T/posted" && has '"direction":"to-vm"' "$T/posted" && has '"leader":"pi"' "$T/posted" && echo 0 || echo 1)
check "the report is sent with the key and to the rehearsal route" $(has 'X-Api-Key: k' "$T/curl.log" && has '/api/v1/boards/agent/rehearsal' "$T/curl.log" && echo 0 || echo 1)
check "last-ok is written" $([ -s "$T/state/last-ok" ] && echo 0 || echo 1)
check "two checks in the report" $([ "$(grep -o '"name"' "$T/posted" | wc -l | tr -d ' ')" = 2 ] && echo 0 || echo 1)

# 2. the VM leads → switch-to-pi.sh
run FAKE_LEADER=vm BRIDGE_URL=https://b.example BRIDGE_API_KEY=k
check "the VM leads → switch-to-pi.sh check, direction to-pi" $(has 'to-pi check' "$T/calls" && ! has to-vm "$T/calls" && has '"direction":"to-pi"' "$T/posted" && echo 0 || echo 1)

# 3. the switch would be refused → exit 1, reason in the report, no last-ok
run FAKE_LEADER=pi FAKE_TOVM_FAIL="the VM's images are not pinned by digest" BRIDGE_URL=https://b.example BRIDGE_API_KEY=k
check "a refusal: exit 1" $([ "$RC" = 1 ] && echo 0 || echo 1)
check "the refusal text is in the report" $(has 'not pinned by digest' "$T/posted" && has '"ok":false' "$T/posted" && echo 0 || echo 1)
check "the other check still ran and passed" $(has '"name":"red-secrets","ok":true' "$T/posted" && echo 0 || echo 1)
check "no last-ok after a failure" $([ ! -e "$T/state/last-ok" ] && echo 0 || echo 1)

# 4. stale secrets on red
run FAKE_LEADER=pi FAKE_STALE=1 BRIDGE_URL=https://b.example BRIDGE_API_KEY=k
check "stale secrets: exit 1 and STALE is the detail" $([ "$RC" = 1 ] && has 'STALE: white' "$T/posted" && echo 0 || echo 1)

# 5. with an age key the copy is verified; a wrong key fails
echo key > "$T/age.txt"
run FAKE_LEADER=pi AGE_IDENTITY="$T/age.txt" BRIDGE_URL=https://b.example BRIDGE_API_KEY=k
check "age key set → --verify runs, three checks, ok" $([ "$RC" = 0 ] && has 'prep --verify' "$T/calls" && [ "$(grep -o '"name"' "$T/posted" | wc -l | tr -d ' ')" = 3 ] && echo 0 || echo 1)
run FAKE_LEADER=pi FAKE_BADKEY=1 AGE_IDENTITY="$T/age.txt" BRIDGE_URL=https://b.example BRIDGE_API_KEY=k
check "a key that does not decrypt: exit 1, ERROR detail" $([ "$RC" = 1 ] && has 'ERROR: decryption failed' "$T/posted" && echo 0 || echo 1)

# 6. off the home network → skipped, nothing posted, nothing run
run FAKE_LEADER=pi FAKE_WHITE_DOWN=1 BRIDGE_URL=https://b.example BRIDGE_API_KEY=k
check "white unreachable: exit 3, nothing run or posted" $([ "$RC" = 3 ] && [ ! -e "$T/calls" ] && [ ! -e "$T/posted" ] && echo 0 || echo 1)

# 7. no leader header → skipped
run FAKE_LEADER= BRIDGE_URL=https://b.example BRIDGE_API_KEY=k
check "no leader named: exit 3, nothing posted" $([ "$RC" = 3 ] && [ ! -e "$T/posted" ] && echo 0 || echo 1)

# 8. bridge down → kept, exit 2, delivered next time
run FAKE_LEADER=pi FAKE_POST_CODE=503 BRIDGE_URL=https://b.example BRIDGE_API_KEY=k
check "bridge answers 503: exit 2, report kept" $([ "$RC" = 2 ] && [ -s "$T/state/pending.json" ] && echo 0 || echo 1)
rm -f "$T/posted" "$T/calls"
env STATE_DIR="$T/state" HOME="$T/home" SWITCH_TO_VM="$T/to-vm.sh" SWITCH_TO_PI="$T/to-pi.sh" PREPARE_RED="$T/prep.sh" REHEARSE_ENV="$T/none.env" REHEARSE_HOST=mac \
  FAKE_LEADER=pi BRIDGE_URL=https://b.example BRIDGE_API_KEY=k bash "$HERE/rehearse.sh" > "$T/out" 2>&1 </dev/null; RC=$?
check "the next run delivers the kept one first and clears it" $([ "$RC" = 0 ] && [ ! -e "$T/state/pending.json" ] && has 'delivered the report kept' "$T/out" && echo 0 || echo 1)

# 9. a report bridge calls malformed is dropped, not kept forever
run FAKE_LEADER=pi FAKE_POST_CODE=400 BRIDGE_URL=https://b.example BRIDGE_API_KEY=k
check "400: dropped, exit 0" $([ "$RC" = 0 ] && [ ! -e "$T/state/pending.json" ] && echo 0 || echo 1)

# 10. no bridge configured → only printed
run FAKE_LEADER=pi
check "no BRIDGE_URL: exit 0 and said so" $([ "$RC" = 0 ] && has 'not reported' "$T/out" && [ ! -e "$T/curl.log" ] && echo 0 || echo 1)

# 11. --if-due
run FAKE_LEADER=pi BRIDGE_URL=https://b.example BRIDGE_API_KEY=k
RUN_ARGS="--if-due 6"
env STATE_DIR="$T/state" HOME="$T/home" SWITCH_TO_VM="$T/to-vm.sh" SWITCH_TO_PI="$T/to-pi.sh" PREPARE_RED="$T/prep.sh" REHEARSE_ENV="$T/none.env" \
  FAKE_LEADER=pi bash "$HERE/rehearse.sh" --if-due 6 > "$T/out" 2>&1 </dev/null; RC=$?
check "--if-due 6 right after a good one: not due, exit 0" $([ "$RC" = 0 ] && has 'not due' "$T/out" && echo 0 || echo 1)
echo $(( $(date +%s) - 7 * 86400 )) > "$T/state/last-ok"
env STATE_DIR="$T/state" HOME="$T/home" SWITCH_TO_VM="$T/to-vm.sh" SWITCH_TO_PI="$T/to-pi.sh" PREPARE_RED="$T/prep.sh" REHEARSE_ENV="$T/none.env" \
  FAKE_LEADER=pi bash "$HERE/rehearse.sh" --if-due 6 > "$T/out" 2>&1 </dev/null; RC=$?
check "--if-due 6 after 7 days: runs" $([ "$RC" = 0 ] && ! has 'not due' "$T/out" && has 'switch: ok' "$T/out" && echo 0 || echo 1)

# 12. a detail with quotes stays valid JSON
run FAKE_LEADER=pi FAKE_TOVM_FAIL='it said "no" and \ stopped' BRIDGE_URL=https://b.example BRIDGE_API_KEY=k
check "quotes and backslashes are escaped (valid JSON)" $(python3 -c "import json,sys; d=json.load(open('$T/posted')); assert d['checks'][0]['detail'].startswith('REFUSED')" 2>/dev/null && echo 0 || echo 1)

echo; echo "$NPASS passed, $NFAIL failed"
[ "$NFAIL" -eq 0 ]
