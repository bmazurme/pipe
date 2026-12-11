#!/usr/bin/env bash
#
# Tests for check.sh with a fake docker — nothing is touched:
#   docker run --rm -v "$PWD/../..":/r debian:bookworm-slim bash /r/infra/standby/test-check.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
PASS=0; FAILED=0; BIN="$T/bin"; FIX="$T/fix"; mkdir -p "$BIN" "$FIX"; export PATH="$BIN:$PATH" FIX
check() { if [ "$2" -eq 0 ]; then PASS=$((PASS + 1)); echo "ok   $1"; else FAILED=$((FAILED + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out"; fi; }
cat > "$BIN/docker" <<'SH'
#!/usr/bin/env bash
case "$1" in
  ps) [ -f "$FIX/gone" ] || echo abc123;;
  exec) cat "$FIX/status";;
  node) cat "$FIX/label";;
esac
SH
chmod +x "$BIN/docker"
alerts="$T/alerts"; cat > "$BIN/alert" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$(printf '%s' "$1" | tr '\n' ' ')" >> "$FIX/alerts"
SH
chmod +x "$BIN/alert"
run() { ALERT_CMD="$BIN/alert" STATE_DIR="$T/state" "$HERE/check.sh" > "$T/out" 2>&1; }
reset() { rm -f "$FIX"/*; rm -rf "$T/state"; }
told() { if [ -f "$FIX/alerts" ]; then wc -l < "$FIX/alerts" | tr -d ' '; else echo 0; fi; }

reset; echo 't|streaming|5' > "$FIX/status"; run; [ $? -eq 0 ] && [ ! -f "$FIX/alerts" ]; check "a streaming replica: ok, no alert" $?
reset; echo 'f|none|-1' > "$FIX/status"; echo "" > "$FIX/label"; run; [ $? -ne 0 ] && grep -q 'NOT in recovery' "$FIX/alerts"; check "promoted by surprise (no failover label): alert" $?
reset; echo 'f|none|-1' > "$FIX/status"; echo "active" > "$FIX/label"; run; [ $? -eq 0 ] && [ ! -f "$FIX/alerts" ] && grep -q 'on purpose' "$T/out"; check "promoted on purpose (failover=active): no alert" $?
reset; echo 't|startup|-1' > "$FIX/status"; run; [ $? -ne 0 ] && grep -q "not streaming" "$FIX/alerts"; check "a replica that is not streaming: alert" $?
reset; echo 't|streaming|900' > "$FIX/status"; run; [ $? -ne 0 ] && grep -q "silent" "$FIX/alerts"; check "a silent primary: alert" $?
reset; touch "$FIX/gone"; run; run; run; code=$?
[ "$code" -ne 0 ] && [ "$(told)" = 1 ] && grep -q 'not running (bridgesb_postgres-standby)' "$FIX/alerts"; check "a replica that is gone: told ONCE, not every 5 minutes (still exit 1 each run)" $?
f="$(ls "$T/state"/state-*)"; IFS='|' read -r k s1 t1 < "$f"; echo "$k|$((s1 - 7*3600))|$((t1 - 7*3600))" > "$f"; run
[ "$(told)" = 2 ] && grep -q 'still, for 7 h' "$FIX/alerts"; check "…reminded after REMIND_HOURS, saying for how long" $?
echo 't|startup|-1' > "$FIX/status"; rm -f "$FIX/gone"; run; [ "$(told)" = 3 ] && tail -1 "$FIX/alerts" | grep -q 'not streaming'; check "a different problem is told at once" $?
echo 't|streaming|5' > "$FIX/status"; run; code=$?; [ "$code" = 0 ] && [ "$(told)" = 4 ] && tail -1 "$FIX/alerts" | grep -q 'fine again'; check "over: «fine again» once" $?
run; [ "$(told)" = 4 ]; check "…and then nothing while all is well" $?
# the owner's rule of 2026-12-11: every message says what to do («ЧТО СДЕЛАТЬ»), also when the answer is «nothing»
[ "$(grep -c 'ЧТО СДЕЛАТЬ' "$FIX/alerts")" = 4 ]; check "all 4 messages so far (gone, reminder, not streaming, fine again) say what to do" $?
reset; echo 't|streaming|5' > "$FIX/status"; run; [ ! -f "$FIX/alerts" ]; check "all well from the start: no «fine again» either" $?
echo; echo "$PASS passed, $FAILED failed"; [ "$FAILED" -eq 0 ]
