#!/usr/bin/env bash
#
# Tests for regru.sh / regru.py, flip.sh and acme-hook.sh against fake_regru.py (a fake REG.API and a fake authoritative name server, both on 127.0.0.1):
#   bash infra/dns/test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; NPASS=0; NFAIL=0
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -12; fi; }

export FAKE_USER=tester FAKE_PASS='s3cr&t"pass' FAKE_CTRL="$T/ctrl.json" FAKE_LOG="$T/api.log"
python3 "$HERE/fake_regru.py" "$T/ports" &
FAKE_PID=$!; disown "$FAKE_PID"; trap 'kill $FAKE_PID 2>/dev/null; rm -rf "$T"' EXIT
for _ in $(seq 1 50); do [ -s "$T/ports" ] && break; sleep 0.1; done
read -r HP DP < "$T/ports"
echo '{}' > "$T/ctrl.json"; : > "$T/api.log"
ctl() { printf '%s' "$1" > "$T/ctrl.json"; }

printf 'REGRU_USER=tester\nPASS=%s\n' "$FAKE_PASS" > "$T/env"   # a password with a quote, an ampersand: the file is data, not shell; chmod 600 "$T/env"
export REGRU_ENV_FILE="$T/env" REGRU_BASE="http://127.0.0.1:$HP/api/regru2/" REGRU_NS=127.0.0.1 REGRU_DNS_PORT="$DP" REGRU_DOMAIN=ntlstl.dev
unset REGRU_USER REGRU_PASS PASS
R() { bash "$HERE/regru.sh" "$@" > "$T/out" 2> "$T/err"; }
has() { grep -qF -- "$1" "$T/out"; }
calls() { cut -d' ' -f1 "$T/api.log"; }

# ---- the account
R nop; code=$?; [ "$code" = 0 ] && has "accepts the account"; check "nop: the account is accepted (the legacy PASS name is mapped to REGRU_PASS)" $?
printf 'REGRU_USER=tester\nREGRU_PASS=wrong\n' > "$T/bad.env"; chmod 600 "$T/bad.env"
REGRU_ENV_FILE="$T/bad.env" R nop; code=$?
[ "$code" = 1 ] && grep -q "PASSWORD_AUTH_FAILED" "$T/err" && ! grep -rq "wrong" "$T/err" "$T/out" && ! grep -q "wrong\|s3cr" "$T/api.log"; check "a wrong password fails with the API's reason and is never printed or logged" $?
chmod 644 "$T/bad.env"; REGRU_ENV_FILE="$T/bad.env" R nop; grep -q "readable by others" "$T/err"; check "a settings file readable by others is warned about" $?
REGRU_ENV_FILE=/nonexistent REGRU_USER= R nop; [ $? = 1 ] && grep -q "REGRU_USER / REGRU_PASS are not set" "$T/err"; check "no account configured: a clear message" $?
grep -rq 's3cr' "$T/api.log"; [ $? != 0 ]; check "the password is not in the API log either (it travels in the body, not in what the fake records)" $?

# ---- reading
R records A; has $'A\tbridge\t89.207.218.46' && has $'A\t@\t89.169.132.49' && ! has "NS"; check "records A: the A records, relative names, the apex as @" $?
R soa; has "ttl=10m minimum_ttl=3h"; check "soa: the zone's TTL" $?
R query bridge.ntlstl.dev A; has $'127.0.0.1\t89.207.218.46'; check "query: asks the name server itself and parses the A answer" $?
R query nothing-here.ntlstl.dev TXT; code=$?; [ "$code" = 0 ] && [ ! -s "$T/out" ]; check "query: a name that does not exist (NXDOMAIN) is an empty answer, not an error" $?
ctl '{"dns_rcode": 2}'; R query bridge.ntlstl.dev A; code=$?; ctl '{}'; [ "$code" = 1 ] && grep -q "rcode 2" "$T/err"; check "query: a name server that fails (SERVFAIL) is an error" $?
for case in "api.bridge.ntlstl.dev|api.bridge" "ntlstl.dev|@" "*.api.bridge.ntlstl.dev|api.bridge" "Bridge.NTLSTL.dev.|bridge"; do
  R relname "${case%%|*}"; [ "$(cat "$T/out")" = "${case#*|}" ]; check "relname: ${case%%|*} → ${case#*|}" $?
done
R relname example.org; [ $? = 1 ] && grep -q "not in the zone" "$T/err"; check "relname: a host outside the zone is refused" $?
R backup "$T/zone.json"; mode="$(stat -c %a "$T/zone.json" 2>/dev/null || stat -f %Lp "$T/zone.json")"
[ "$mode" = 600 ] && python3 -c "import json; d=json.load(open('$T/zone.json')); assert len(d['rrs'])>=5 and d['soa']['ttl']"; check "backup: the whole zone, mode 600" $?

# ---- writing
: > "$T/api.log"; R set-a rehearsal 192.0.2.10; has "(none) -> 192.0.2.10"; check "set-a: a new name is added" $?
: > "$T/api.log"; R set-a rehearsal 192.0.2.20; code=$?
[ "$code" = 0 ] && [ "$(calls | grep -v get_resource_records | tr '\n' ' ')" = "zone/add_alias zone/remove_record " ] && R records A && has $'A\trehearsal\t192.0.2.20' && ! has "192.0.2.10"; check "set-a: the new address is added BEFORE the old one is removed, and exactly one is left" $?
: > "$T/api.log"; R set-a rehearsal 192.0.2.20; has "already 192.0.2.20" && ! grep -qE "add_alias|remove_record" "$T/api.log"; check "set-a: the same address again writes nothing (idempotent)" $?
R set-txt _rehearsal 'epoch=1;site=pi;ts=2026-12-02T10:00:00Z'; R set-txt _rehearsal 'epoch=2;site=vm;ts=2026-12-02T11:00:00Z'; R records TXT
has $'TXT\t_rehearsal\tepoch=2;site=vm;ts=2026-12-02T11:00:00Z' && ! has "epoch=1"; check "set-txt: the old value is replaced, one record left (the text keeps its ; and = intact)" $?
R add-txt _acme-challenge.x tokenA; R add-txt _acme-challenge.x tokenB; R add-txt _acme-challenge.x tokenA; R records TXT
[ "$(grep -c '_acme-challenge.x' "$T/out")" = 2 ]; check "add-txt: several values of one name coexist, a repeat is not added twice" $?
R remove-txt _acme-challenge.x tokenA; R records TXT; ! has tokenA && has tokenB; check "remove-txt: removes that value only" $?
R remove-txt _acme-challenge.x tokenA; code=$?; [ "$code" = 0 ] && has "not there"; check "remove-txt: a value that is not there is not an error (cleanup can run twice)" $?
ctl '{"fail": "zone/add_alias"}'; : > "$T/api.log"; R set-a rehearsal 192.0.2.30; code=$?; ctl '{}'
[ "$code" = 1 ] && grep -q "INJECTED_FAILURE" "$T/err" && ! grep -q remove_record "$T/api.log"; R records A; has $'A\trehearsal\t192.0.2.20'; check "a failed add leaves the old address in place (nothing was removed first)" $?
R remove-a rehearsal 192.0.2.20; R records A; ! has rehearsal; check "remove-a: removes that address" $?
R remove-a rehearsal 192.0.2.20; code=$?; [ "$code" = 0 ] && has "is not there"; check "remove-a: an address that is not there is not an error" $?

# ---- waiting for the name server
R set-a lagged 192.0.2.40; ctl '{"dns_lag": 3}'; R set-a lagged 192.0.2.41
start=$(date +%s); R wait lagged.ntlstl.dev A 192.0.2.41 20; code=$?; took=$(( $(date +%s) - start ))
[ "$code" = 0 ] && [ "$took" -ge 2 ]; check "wait: returns once the name server shows the value (after its lag), not before" $?
ctl '{"dns_lag": 30}'; R set-a lagged 192.0.2.42; R wait lagged.ntlstl.dev A 192.0.2.42 3; code=$?; [ "$code" = 1 ] && has "192.0.2.41"; check "wait: gives up after the time and shows what the server still says" $?
ctl '{}'; R wait lagged.ntlstl.dev A 192.0.2.99 1; [ $? = 1 ]; check "wait: a value that never appears fails" $?
R bogus; [ $? = 2 ]; check "an unknown command is a usage error" $?
R set-a onlyone; [ $? = 2 ]; check "a wrong argument count is a usage error" $?

# ---- flip.sh
export DNS_BACKUP_DIR="$T/backups" WAIT_SECS=10
F() { bash "$HERE/flip.sh" "$@" > "$T/out" 2> "$T/err"; }
live_before="$(bash "$HERE/regru.sh" records A | grep -E 'bridge' | sort)"
: > "$T/api.log"; F pi --epoch 5 --test; code=$?
[ "$code" = 0 ] && has "dry run" && ! grep -qE "add_|remove_" "$T/api.log" && [ ! -e "$T/backups" ]; check "flip: without --apply it only says what it would do (nothing written, no backup)" $?
: > "$T/api.log"; F pi --epoch 5 --test --apply; code=$?
[ "$code" = 0 ] && has "done in" && [ -n "$(ls "$T/backups"/zone-*.json 2>/dev/null)" ]; check "flip --test --apply: done, and the zone was saved first" $?
[ "$(calls | grep -E 'add_|remove_' | head -1)" = "zone/add_txt" ] && [ "$(calls | grep -n 'add_txt' | head -1 | cut -d: -f1)" -lt "$(calls | grep -n 'add_alias' | head -1 | cut -d: -f1)" ]; check "flip: the TXT (the old site's stop signal) is written BEFORE the address moves" $?
R records TXT; has "_leader-flip-test" && grep -qE $'_leader-flip-test\tepoch=5;site=pi;ts=[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$' "$T/out"; check "flip: the record has the form bridge's reader expects (epoch=N;site=…;ts=…)" $?
R records A; has $'A\tflip-test\t89.207.218.46'; check "flip: the test address is the Pi's" $?
[ "$live_before" = "$(bash "$HERE/regru.sh" records A | grep -E 'bridge' | sort)" ]; check "flip --test: the live bridge names are untouched" $?
bash "$HERE/backups-never-with-password" 2>/dev/null; ! grep -rq 's3cr' "$T/backups"; check "the zone copy does not contain the account password" $?

F pi --epoch 4 --test --apply; [ $? = 3 ] && grep -q "lower than the one in the record now (5)" "$T/err"; check "flip: a lower epoch is refused (terms only go up)" $?
F vm --epoch 5 --test --apply; [ $? = 3 ] && grep -q "already taken by another site" "$T/err"; check "flip: the same epoch for ANOTHER site is refused" $?
F pi --epoch 5 --test --apply; [ $? = 0 ]; check "flip: the same epoch for the same site is accepted (a repeated run after a half-done one)" $?
F vm --epoch 6 --test --apply; [ $? = 0 ]; R records A; has $'A\tflip-test\t89.169.132.49'; check "flip: epoch 6 → the VM's address, back and forth" $?
ctl '{"dns_rcode": 2}'; : > "$T/api.log"; F pi --epoch 7 --test --apply; code=$?; ctl '{}'
[ "$code" = 3 ] && grep -q "cannot read" "$T/err" && ! grep -qE "add_|remove_" "$T/api.log"; check "flip: a record that cannot be read refuses (the order cannot be checked), nothing written" $?
F pi --epoch 7 --apply --force --test >/dev/null; code=$?; [ "$code" = 0 ]; check "flip: --force is the emergency override of the guards" $?
rm -rf "$T/api-empty"; F pi --test; [ $? = 2 ]; check "flip: --epoch is required" $?
F moon --epoch 1; [ $? = 2 ]; check "flip: the site must be vm or pi" $?
F pi --epoch 0 --test; [ $? = 2 ]; check "flip: epoch 0 is not a term" $?
ctl '{"fail": "zone/add_alias"}'; F vm --epoch 8 --test --apply; code=$?; ctl '{}'
[ "$code" = 1 ] && grep -q "half-changed" "$T/err" && grep -q "zone-" "$T/err"; check "flip: a failure in the middle says so and names the zone copy" $?
ctl '{"dns_lag": 30}'; WAIT_SECS=2 F pi --epoch 9 --test --apply; code=$?; ctl '{}'
[ "$code" = 5 ] && grep -q "WRITTEN" "$T/err"; check "flip: written but not visible on the name servers in time → exit 5 (not a silent success)" $?
ctl '{"ttl": "10m"}'; F pi --epoch 10 --test --apply; has "NOTE: the zone's TTL is 10m"; check "flip: warns when the zone TTL is long (the plan wants 120 s)" $?
ctl '{"ttl": "2m"}'; F pi --epoch 11 --test --apply; ! has "NOTE:"; check "flip: no warning when the TTL is short" $?
ctl '{}'
: > "$T/api.log"; F vm --epoch 12 --apply; code=$?
[ "$code" = 0 ] && R records A && has $'A\tbridge\t89.169.132.49' && has $'A\tapi.bridge\t89.169.132.49' && R records TXT && has $'TXT\t_leader\t'; check "flip (live names): bridge and api.bridge move and _leader is written" $?
F pi --epoch 13 --apply >/dev/null; R records A; has $'A\tbridge\t89.207.218.46'; check "flip: and back to the Pi" $?
export SITE_IP_VM=198.51.100.7 BRIDGE_NAMES="bridge"; F vm --epoch 14 --apply >/dev/null; R records A; has $'A\tbridge\t198.51.100.7' && has $'A\tapi.bridge\t89.207.218.46'; check "flip: SITE_IP_VM and BRIDGE_NAMES are honoured" $?
unset SITE_IP_VM BRIDGE_NAMES
F pi --epoch 15 --apply >/dev/null

# ---- acme-hook.sh
export SETTLE_SECS=0
H() { bash "$HERE/acme-hook.sh" "$@" > "$T/out" 2> "$T/err"; }
CERTBOT_DOMAIN=api.bridge.ntlstl.dev CERTBOT_VALIDATION=chal1 H auth; code=$?; R records TXT
[ "$code" = 0 ] && has $'_acme-challenge.api.bridge\tchal1'; check "acme-hook auth: the challenge is published under _acme-challenge.<host> and visible on the name server" $?
CERTBOT_DOMAIN='*.api.bridge.ntlstl.dev' CERTBOT_VALIDATION=chal2 H auth; R records TXT; [ "$(grep -c '_acme-challenge.api.bridge' "$T/out")" = 2 ]; check "acme-hook: a wildcard and its apex need two challenges on one name — both stay" $?
CERTBOT_DOMAIN=api.bridge.ntlstl.dev CERTBOT_VALIDATION=chal1 H cleanup; R records TXT; ! has chal1 && has chal2; check "acme-hook cleanup: removes only its own value" $?
CERTBOT_DOMAIN=ntlstl.dev CERTBOT_VALIDATION=chal3 H auth; R records TXT; has $'_acme-challenge\tchal3'; check "acme-hook: the apex uses plain _acme-challenge" $?
ctl '{"dns_lag": 30}'; CERTBOT_DOMAIN=lag.ntlstl.dev CERTBOT_VALIDATION=chal4 WAIT_SECS=2 H auth; code=$?; ctl '{}'
[ "$code" = 1 ] && grep -q "did not show the challenge" "$T/err"; check "acme-hook auth: fails (so certbot does not ask the CA yet) when the name servers do not show it in time" $?
H auth; [ $? = 2 ]; check "acme-hook: outside certbot (no CERTBOT_DOMAIN) it refuses" $?
CERTBOT_DOMAIN=x.ntlstl.dev CERTBOT_VALIDATION=v H sideways; [ $? = 2 ]; check "acme-hook: only auth and cleanup" $?

echo; echo "passed $NPASS, failed $NFAIL"; [ "$NFAIL" -eq 0 ]
