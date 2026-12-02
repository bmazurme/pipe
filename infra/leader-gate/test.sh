#!/usr/bin/env bash
#
# Tests for leader-gate.sh with a fake `dig`:
#   bash infra/leader-gate/test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
PASS=0; FAILED=0; BIN="$T/bin"; FIX="$T/fix"; mkdir -p "$BIN" "$FIX"; export PATH="$BIN:$PATH" FIX
check() { if [ "$2" -eq 0 ]; then PASS=$((PASS + 1)); echo "ok   $1"; else FAILED=$((FAILED + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out"; fi; }

# fake dig: per server a file $FIX/<server>: «dead» = no answer, otherwise its lines are the TXT answers ("empty" = an answer with no record).
cat > "$BIN/dig" <<'SH'
#!/usr/bin/env bash
server=""; short=0
for a in "$@"; do case "$a" in @*) server="${a#@}";; +short) short=1;; esac; done
f="$FIX/$server"
[ -f "$f" ] || exit 9
[ "$(cat "$f")" = "dead" ] && exit 9
if [ "$short" = 1 ]; then [ "$(cat "$f")" = "empty" ] || cat "$f"; else echo ";; ->>HEADER<<- opcode: QUERY, status: NOERROR"; fi
SH
chmod +x "$BIN/dig"

gate() { SITE_ID="${SITE:-vm}" LEADER_DNS_SERVERS="ns1 ns2" "$HERE/leader-gate.sh" > "$T/out" 2>&1; }

rm -f "$FIX"/*; echo '"epoch=3;site=vm;ts=2026-12-02T10:00:00Z"' > "$FIX/ns1"; gate; [ $? -eq 0 ]; check "the record names this site: start" $?
rm -f "$FIX"/*; echo '"epoch=4;site=pi;ts=2026-12-02T10:00:00Z"' > "$FIX/ns1"; gate; c=$?; [ $c -eq 3 ] && grep -q 'NOT starting' "$T/out"; check "another site leads: refuse (3)" $?
rm -f "$FIX"/*; printf '%s\n' '"v=spf1 -all"' '"epoch=2;site=pi"' '"epoch=5;site=vm"' > "$FIX/ns1"; gate; [ $? -eq 0 ]; check "the highest epoch of several wins (and other TXT is ignored)" $?
rm -f "$FIX"/*; printf '%s\n' '"epoch=5;site=pi"' '"epoch=2;site=vm"' > "$FIX/ns1"; gate; [ $? -eq 3 ]; check "an older record of this site does not outvote a newer one of another" $?
rm -f "$FIX"/*; echo empty > "$FIX/ns1"; gate; [ $? -eq 0 ] && grep -q 'no leader record yet' "$T/out"; check "an answer with no record: start" $?
rm -f "$FIX"/*; echo '"garbage"' > "$FIX/ns1"; gate; [ $? -eq 0 ]; check "an unreadable record is no verdict: start" $?
rm -f "$FIX"/*; echo dead > "$FIX/ns1"; echo '"epoch=4;site=pi"' > "$FIX/ns2"; gate; [ $? -eq 3 ]; check "the first server dead, the second answers: its answer counts" $?
rm -f "$FIX"/*; echo dead > "$FIX/ns1"; echo dead > "$FIX/ns2"; gate; [ $? -eq 0 ] && grep -q WARNING "$T/out"; check "nobody answers: start with a warning (a DNS outage does not keep a healthy site down)" $?
rm -f "$FIX"/*; echo dead > "$FIX/ns1"; echo dead > "$FIX/ns2"; LEADER_GATE_STRICT=1 gate; [ $? -eq 4 ]; check "nobody answers and STRICT=1: refuse (4)" $?
rm -f "$FIX"/*; SITE_ID= LEADER_DNS_SERVERS=ns1 "$HERE/leader-gate.sh" > "$T/out" 2>&1; [ $? -eq 2 ]; check "no SITE_ID: refuse (2)" $?
rm -f "$FIX"/*; echo '"epoch=4;site=pi"' > "$FIX/ns1"; SITE=pi gate; [ $? -eq 0 ]; check "the other site (pi) reading the same record starts" $?

echo; echo "passed $PASS, failed $FAILED"; [ "$FAILED" -eq 0 ]
