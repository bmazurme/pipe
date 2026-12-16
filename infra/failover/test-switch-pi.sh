#!/usr/bin/env bash
#
# Tests for switch-to-pi.sh (fake ssh / curl, stub helpers; nothing real is touched):  bash infra/failover/test-switch-pi.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; { tail -n 6 "$T/out"; echo "-- stderr:"; head -n 6 "$T/err"; echo "-- calls:"; grep -vE 'curl|FACTS|regru' "$LOG" | tail -n 14; } 2>/dev/null | sed 's/^/     | /'; fi; }
LOG="$T/calls.log"; export LOG
ord() { grep -n "$1" "$LOG" | head -1 | cut -d: -f1; }

cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
host=""; nflag=0; for a in "${@:1:$#-1}"; do case "$a" in *@*) host="$a";; -n) nflag=1;; esac; done
cmd="${@: -1}"; stdin=""; if [ "$nflag" = 0 ] && [ ! -t 0 ]; then stdin="$(cat)"; fi
echo "$host :: $(printf '%s' "$cmd" | tr '\n' ' ' | cut -c1-220)" >> "$LOG"
case " $* " in *" ControlMaster=auto "*) : > "$T/shared";; esac
if [ "$cmd" = true ] && [ -n "${FAKE_WARM_FAILS:-}" ]; then c="$(cat "$T/warm" 2>/dev/null || echo 0)"; if [ "$c" -lt "$FAKE_WARM_FAILS" ]; then echo $((c + 1)) > "$T/warm"; exit 255; fi; fi
case "$host" in
  *@vm)
    case "$stdin" in
      *"# FACTS"*)
        [ -z "${FAKE_VM_DOWN:-}" ] || exit 255
        echo "term=${FAKE_VM_TERM-2|vm}"; echo "backend_image=${FAKE_VM_BACKEND-ghcr.io/o/b:stable@sha256:bbbb}"; echo "frontend_image=${FAKE_VM_FRONTEND-ghcr.io/o/f:stable@sha256:ffff}"
        echo "backend_wanted=${FAKE_VM_WANTED-1}"; echo "leader_code=${FAKE_VM_LEADER-200}"; echo "scripts=${FAKE_SCRIPTS-yes}" ;;
      *"# STANDBY"*) echo "vm STANDBY" >> "$LOG"; [ -z "${FAKE_STANDBY_FAIL:-}" ] || { echo "the VM's backend did not become healthy and fenced" >&2; exit 1; } ;;
    esac
    case "$cmd" in
      *"pg_dump"*) echo "FAKE-DUMP-BYTES" ;;
      *"bridge-pg.sh counts"*) printf '%b' "${FAKE_VM_COUNTS-jobs|12\nusers|3\n}" ;;
      *"scale bridge_backend=0"*) echo "vm SCALE 0" >> "$LOG"; [ -z "${FAKE_VM_SCALE_FAIL:-}" ] || exit 1; echo scaled ;;
      *"scale bridge_backend="*) echo "vm SCALE ${cmd#*scale bridge_backend=}" | cut -d' ' -f1-3 >> "$LOG"; echo scaled ;;
      *"inspect bridge_backend --format"*) echo "${FAKE_VM_WANTED-1}" ;;
    esac ;;
  *@red)
    case "$stdin" in
      *"# FACTS"*) echo "follow_script=${FAKE_FOLLOW_SCRIPT-yes}"; echo "follows=${FAKE_FOLLOWS-white}" ;;
    esac
    case "$cmd" in
      *"backup-follow.sh white --now"*) echo "red FOLLOW-WHITE" >> "$LOG"; [ -z "${FAKE_FOLLOW_FAIL:-}" ] || exit 1 ;;
    esac ;;
  *@white)
    case "$stdin" in
      *"# FACTS"*)
        echo "backend_wanted=${FAKE_WHITE_WANTED-0}"; echo "labelled=${FAKE_LABELLED-ubuntu-white=vm }"; echo "pg_name=${FAKE_PG-bridge_postgres.1.abcdef}"
        echo "pg_recovery=${FAKE_PG_RECOVERY-f}"; echo "pg_streaming=${FAKE_PG_STREAMING-1}"; echo "env_file=${FAKE_ENV_FILE-yes}"; echo "flip=${FAKE_FLIP-yes}"
        echo "records=${FAKE_RECORDS-ns1.reg.ru;epoch=2;site=vm;ts=x|ns2.reg.ru;epoch=2;site=vm;ts=x|}" ;;
      *FAKE-DUMP-BYTES*) echo "white LOAD-STDIN $stdin" >> "$LOG" ;;
    esac
    case "$cmd" in
      *notify-telegram*) echo "white NOTIFY" >> "$LOG" ;;
      *"refresh-load"*) echo "white REFRESH-LOAD" >> "$LOG"; [ -z "${FAKE_LOAD_FAIL:-}" ] || { echo "the restore failed" >&2; exit 1; } ;;
      *"refresh-swap"*) echo "white REFRESH-SWAP" >> "$LOG"; echo "swapped: the new database is live (term 1|pi kept); the previous one is kept as ntlstl-db_prev_20261204T101010" ;;
      *"bridge-pg.sh counts"*) printf '%b' "${FAKE_WHITE_COUNTS-jobs|12\nusers|3\n}" ;;
      *"own-term set pi "*) n="${cmd##*own-term set pi }"; n="${n%% *}"; echo "white OWN-TERM $n" >> "$LOG"; [ -z "${FAKE_OWNTERM_FAIL:-}" ] || exit 1; echo "$n|pi" ;;
      *"mkdir -p"*"bridge-pg.sh"*) echo "white INSTALL-BRIDGE-PG ($stdin)" >> "$LOG" ;;
      *"docker pull"*) echo "white PULL" >> "$LOG"; [ -z "${FAKE_PULL_FAIL:-}" ] || exit 1; echo pulled ;;
      *"service update"*) echo "white UPDATE-IMAGES $cmd" | cut -c1-500 >> "$LOG"; echo updated ;;
      *"label-rm leader-site"*) echo "white LABEL-RM" >> "$LOG"; echo unlabelled ;;
      *"label-add leader-site=vm"*) echo "white LABEL-ADD" >> "$LOG"; echo labelled ;;
      *"scale bridge_backend=0"*) echo "white SCALE 0" >> "$LOG"; echo scaled ;;
      *"scale bridge_backend="*) echo "white SCALE ${cmd#*scale bridge_backend=}" | cut -d' ' -f1-3 >> "$LOG"; echo scaled ;;
      *"3300/api/v1/health"*) echo "white LOCAL-HEALTH" >> "$LOG"; [ -z "${FAKE_WHITE_NEVER:-}" ] || exit 1 ;;
      *"flip.sh pi --epoch"*"--apply"*) echo "white FLIP-APPLY ${cmd#*--epoch }" >> "$LOG"; [ -z "${FAKE_FLIP_APPLY_FAIL:-}" ] || exit 5; : > "$T/flipped" ;;
      *"flip.sh pi --epoch"*) echo "white FLIP-DRY" >> "$LOG"; [ -z "${FAKE_FLIP_REFUSES:-}" ] || exit 3 ;;
      *"regru.sh query"*) printf '%b' "${FAKE_ABORT_RECORDS-ns1.reg.ru\tepoch=2;site=vm;ts=x\nns2.reg.ru\tepoch=2;site=vm;ts=x\n}" ;;
      *"start pipe-backup.service"*) echo "white DUMP-NOW" >> "$LOG" ;;
      *"rm -rf"*"pipe-switch-back"*) echo "white CLEANUP" >> "$LOG" ;;
    esac ;;
esac
exit 0
SH
cat > "$BIN/curl" <<'SH'
#!/usr/bin/env bash
echo "curl $*" >> "$LOG"
case "$*" in
  *--resolve*"/health/leader"*) [ -z "${FAKE_SMOKE_FAIL:-}" ] && printf 'HTTP/2 200\r\nx-pipe-site: pi\r\n\r\n' || printf 'HTTP/2 503\r\nx-pipe-site: pi\r\n\r\n' ;;
  *--resolve*"/health"*|*--resolve*"https://bridge.ntlstl.dev/"*) [ -z "${FAKE_SMOKE_FAIL:-}" ] && echo 200 || echo 502 ;;
  *-D*) if [ -f "$T/flipped" ] && [ -z "${FAKE_PUBLIC_STILL_VM:-}" ]; then printf 'HTTP/2 200\r\nx-pipe-site: pi\r\n\r\n'; else printf 'HTTP/2 200\r\nx-pipe-site: %s\r\n\r\n' "${FAKE_SITE-vm}"; fi ;;
esac
SH
for n in uploads landing cloudpg; do
  printf '#!/usr/bin/env bash\necho "%s $*" >> "$LOG"\n[ -n "${FAKE_%s_FAIL:-}" ] && { echo "%s failed" >&2; exit 1; }\nexit 0\n' "$n" "$(printf '%s' "$n" | tr a-z A-Z)" "$n" > "$BIN/$n.sh"
done
echo "BRIDGE-PG-SCRIPT-BODY" > "$BIN/bridge-pg.sh"
chmod +x "$BIN/ssh" "$BIN/curl" "$BIN/uploads.sh" "$BIN/landing.sh" "$BIN/cloudpg.sh"
export T WHITE=pi@white RED=pi@red VM=bmazur@vm VM_SSH_OPTS="" UPLOADS_SYNC="$BIN/uploads.sh" LANDING_SYNC="$BIN/landing.sh" CLOUD_PG="$BIN/cloudpg.sh" BRIDGE_PG="$BIN/bridge-pg.sh" LOCK_DIR="$T/lock" NAP_SECONDS=0 LEADER_WAIT_SECONDS=5 PUBLIC_WAIT_SECONDS=15 SMOKE_WAIT_SECONDS=5 PI_IP=203.0.113.7
S() { : > "$LOG"; rm -rf "$T/lock" "$T/flipped" "$T/shared"; bash "$HERE/switch-to-pi.sh" "$@" > "$T/out" 2> "$T/err" < "${STDIN:-/dev/null}"; }
WORD="$T/word"; echo SWITCH-TO-PI > "$WORD"
refused() { [ "$?" = 1 ] && grep -q 'REFUSED' "$T/err"; }
mutated() { grep -qE 'INSTALL-BRIDGE|PULL|SCALE|LOAD|SWAP|UPLOADS|^uploads|OWN-TERM|UPDATE-IMAGES|LABEL|FLIP-APPLY|STANDBY|DUMP-NOW|FOLLOW-WHITE|CLEANUP' "$LOG"; }

# ---- check: the preconditions
S check; code=$?
[ "$code" = 0 ] && grep -q 'check: every precondition holds' "$T/out" && ! mutated; check "check: all preconditions hold → exit 0, and NOTHING is changed" $?
grep -q 'the new term will be 3 (site pi)' "$T/out" && grep -q 'FLIP-DRY' "$LOG" && ! grep -q 'FLIP-APPLY' "$LOG"; check "check: names the new epoch (the record's + 1) and asks flip.sh WITHOUT --apply" $?
grep -q 'sha256:bbbb' "$T/out" && grep -q 'will run the VM.s images' "$T/out"; check "check: says white will be set to the VM's exact images" $?

FAKE_VM_DOWN=1 S check; refused && grep -q 'did not answer over ssh' "$T/err" && ! mutated; check "refuses: the VM does not answer (one attempt, nothing changed)" $?
FAKE_VM_TERM='0|vm' S check; refused && grep -q 'does not lead' "$T/err"; check "refuses: the VM's database is the fenced standby (term 0/vm) — nothing to switch back from" $?
FAKE_VM_TERM='2|pi' S check; refused; check "refuses: the VM's database carries another site's name" $?
FAKE_VM_WANTED=0 S check; refused && grep -q 'promote-pi.sh' "$T/err"; check "refuses: the VM's backend is not running (that is promote-pi.sh)" $?
FAKE_VM_LEADER=503 S check; refused && grep -q 'does not report leader' "$T/err"; check "refuses: the VM's backend does not report leader" $?
FAKE_RECORDS='ns1.reg.ru;epoch=2;site=vm;ts=x|ns2.reg.ru;epoch=2;site=pi;ts=x|' S check; refused && grep -q 'name the VM' "$T/err"; check "refuses: the two name servers disagree about the leader" $?
FAKE_RECORDS='ns1.reg.ru;epoch=2;site=vm;ts=x|' S check; refused; check "refuses: only one name server answers" $?
FAKE_RECORDS='' S check; refused; check "refuses: the record cannot be read" $?
FAKE_RECORDS='ns1.reg.ru;epoch=5;site=vm;ts=x|ns2.reg.ru;epoch=5;site=vm;ts=x|' S check; refused && grep -q 'must agree' "$T/err"; check "refuses: the record's epoch (5) differs from the VM's database's (2)" $?
FAKE_SITE=pi S check; refused && grep -q 'not answered by the VM' "$T/err"; check "refuses: the public name is already the home's" $?
FAKE_SITE=none S check; refused; check "refuses: nobody answers the public name" $?
FAKE_WHITE_WANTED=1 S check; refused && grep -q 'not 0' "$T/err"; check "refuses: white's backend is running (not the stopped standby switch-to-vm.sh left)" $?
FAKE_LABELLED='' S check; refused && grep -q 'leader-site=vm' "$T/err"; check "refuses: no node carries leader-site=vm" $?
FAKE_LABELLED='ubuntu-white=pi ' S check; refused; check "refuses: the label names another site" $?
FAKE_PG='' S check; refused && grep -q 'does not run' "$T/err"; check "refuses: white's postgres is not running" $?
FAKE_PG_RECOVERY=t S check; refused && grep -q 'not a primary' "$T/err"; check "refuses: white's database is a replica (it cannot take data)" $?
FAKE_PG_STREAMING=0 S check; [ "$?" = 0 ] && grep -q 'WARNING: no replica streams' "$T/out"; check "a white database with no streaming replica is a WARNING in check, not a refusal" $?
FAKE_VM_BACKEND='ghcr.io/o/b:stable' S check; refused && grep -q 'not pinned by digest' "$T/err"; check "refuses: the VM's backend image has no digest" $?
FAKE_VM_FRONTEND='ghcr.io/o/f:stable' S check; refused && grep -q 'not pinned by digest' "$T/err"; check "refuses: the VM's frontend image has no digest" $?
FAKE_SCRIPTS='' S check; refused && grep -q 'not installed on the VM' "$T/err"; check "refuses: the helper scripts are not on the VM" $?
FAKE_ENV_FILE='' S check; refused && grep -q 'bridge.env' "$T/err"; check "refuses: white has no secrets file" $?
FAKE_FLIP='' S check; refused && grep -q 'no ~/pipe-dns/flip.sh' "$T/err"; check "refuses: white cannot flip DNS" $?
FAKE_FLIP_REFUSES=1 S check; refused && grep -q 'flip.sh refuses epoch 3' "$T/err"; check "refuses: flip.sh itself refuses the epoch" $?
FAKE_VM_TERM='7|vm' FAKE_RECORDS='ns1.reg.ru;epoch=7;site=vm;ts=x|ns2.reg.ru;epoch=7;site=vm;ts=x|' S check; grep -q 'the new term will be 8' "$T/out"; check "the new epoch is the record's + 1 (7 → 8)" $?
FAKE_FOLLOWS=vm S check; grep -q 'follows: vm — it will be pointed at white after DNS' "$T/out"; check "check: says when red's canonical backup copy follows the VM and will be moved" $?
S bogus; [ "$?" = 2 ]; check "an unknown mode is usage, exit 2" $?
S switch --bogus; [ "$?" = 2 ]; check "an extra argument is usage, exit 2" $?

# ---- switch: the gate before anything moves
echo no > "$T/no"; STDIN="$T/no" S switch; [ "$?" = 1 ] && grep -q 'cancelled' "$T/out" && ! mutated; check "switch: anything but the word SWITCH-TO-PI cancels, nothing changed" $?
echo SWITCH-TO-VM > "$T/wrong"; STDIN="$T/wrong" S switch; [ "$?" = 1 ] && grep -q 'cancelled' "$T/out" && ! mutated; check "switch: the OTHER direction's word is not accepted" $?

# ---- switch: the whole way
STDIN="$WORD" S switch; code=$?
[ "$code" = 0 ] && grep -q 'DONE: the home leads (epoch 3)' "$T/out"; check "switch: runs to the end" $?
a="$(ord 'white INSTALL-BRIDGE-PG')"; b="$(ord 'white PULL')"; c="$(ord 'vm SCALE 0')"; d="$(ord 'white REFRESH-LOAD')"; e="$(ord 'white REFRESH-SWAP')"; f="$(ord '^uploads to-white')"; g="$(ord 'white OWN-TERM 3')"; h="$(ord 'white UPDATE-IMAGES')"; i="$(ord 'white LABEL-RM')"; j="$(ord 'white SCALE 1')"; k="$(ord 'white LOCAL-HEALTH')"; l="$(ord 'curl .*--resolve api.bridge.ntlstl.dev:443:203.0.113.7')"; m="$(ord 'white FLIP-APPLY')"; n="$(ord 'vm STANDBY')"
[ -n "$a" ] && [ "$a" -lt "$b" ] && [ "$b" -lt "$c" ] && [ "$c" -lt "$d" ] && [ "$d" -lt "$e" ] && [ "$e" -lt "$f" ] && [ "$f" -lt "$g" ] && [ "$g" -lt "$h" ] && [ "$h" -lt "$i" ] && [ "$i" -lt "$j" ] && [ "$j" -lt "$k" ] && [ "$k" -lt "$l" ] && [ "$l" -lt "$m" ] && [ "$m" -lt "$n" ]; check "order: tools+images on white → the VM stops → load → swap → uploads → white's term → images → label off → backend up → local health → proof on the home's address → DNS → the VM back to standby" $?
grep -q 'white LOAD-STDIN FAKE-DUMP-BYTES' "$LOG"; check "the VM's dump is what white's refresh-load reads from its stdin" $?
grep -q 'white INSTALL-BRIDGE-PG (BRIDGE-PG-SCRIPT-BODY)' "$LOG"; check "white gets exactly the repository's bridge-pg.sh" $?
grep -q 'white UPDATE-IMAGES.*sha256:bbbb.*bridge_backend' "$LOG" && grep -q 'white UPDATE-IMAGES.*sha256:ffff' "$LOG"; check "white's services are set to the VM's backend and frontend digests" $?
grep -q 'white FLIP-APPLY 3 --apply' "$LOG"; check "DNS is flipped to the home with the new epoch, on white" $?
grep -q 'PG_CONTAINER=bridge_postgres.1.abcdef PG_PORT=5432' "$LOG"; check "bridge-pg.sh runs against white's postgres container by its swarm name, port 5432" $?
grep -q 'kept as ntlstl-db_prev_20261204T101010' "$T/out" && grep -q 'White.s previous database is kept as ntlstl-db_prev_20261204T101010' "$T/out"; check "the report names white's kept previous database" $?
! grep -q 'vm OWN-TERM\|LABEL-ADD' "$LOG"; check "a switch that succeeds undoes nothing, and the VM's term is changed only in the standby step (after DNS)" $?
grep -q 'the public name is answered by the home' "$T/out"; check "it waits for the public name to answer from the home" $?
grep -q 'white CLEANUP' "$LOG"; check "the helper copy of bridge-pg.sh is removed from white at the end" $?
grep -q 'cloudpg status' "$LOG"; check "it ends with the replica check" $?
for w in 1. 2. 3. 4. 5.; do grep -q "  $w " "$T/out" || echo "missing follow-up $w" >> "$T/err"; done; ! grep -q 'missing follow-up' "$T/err" && grep -q 'refresh-vm-db.sh before the NEXT switch-to-vm' "$T/out"; check "the final report lists what is NOT done (the VM copy needs a refresh before the next switch, the kept database, …)" $?
[ "$(ord 'white LABEL-RM')" -lt "$(ord 'white SCALE 1')" ]; check "the leader-site label comes off BEFORE white's backend is scaled up" $?
WHITE_REPLICAS=2 STDIN="$WORD" S switch; grep -q 'white SCALE 2' "$LOG"; check "white's backend is scaled to WHITE_REPLICAS when given" $?
FAKE_PUBLIC_STILL_VM=1 STDIN="$WORD" S switch; [ "$?" = 0 ] && grep -q 'not yet answered by the home from here' "$T/out"; check "a public name that still resolves to the VM is reported, not treated as a failure (resolver caches)" $?

# ---- the backups follow the leader again
FAKE_FOLLOWS=vm STDIN="$WORD" S switch; code=$?
[ "$code" = 0 ] && [ "$(ord 'white FLIP-APPLY')" -lt "$(ord 'white DUMP-NOW')" ] && [ "$(ord 'white DUMP-NOW')" -lt "$(ord 'red FOLLOW-WHITE')" ] && grep -q "comes from white again" "$T/out"; check "red followed the VM: AFTER DNS white dumps its live database, then red's canonical copy is pointed at white (in that order)" $?
FAKE_FOLLOWS=vm FAKE_FOLLOW_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 0 ] && grep -q 'did not switch by itself' "$T/out" && grep -q 'backup-follow.sh white --now' "$T/out" && grep -q 'DONE: the home leads' "$T/out"; check "the follow step fails: NOT a failure of the switch (DNS has moved) — says exactly what to run by hand" $?
STDIN="$WORD" S switch; ! grep -q 'DUMP-NOW\|FOLLOW-WHITE' "$LOG"; check "red's canonical copy followed white all along: no dump, no follow" $?

# ---- the VM back to a standby
FAKE_STANDBY_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 0 ] && grep -q 'could not be set back to a fenced standby' "$T/out" && grep -q 'STOPPED' "$T/out" && grep -q 'DONE: the home leads' "$T/out"; check "the standby step fails: the switch still counts (DNS has moved), the VM is reported STOPPED, with what to do by hand" $?

# ---- failures: before DNS everything goes back
rolled_back() { grep -q 'white LABEL-ADD' "$LOG" && grep -q 'white SCALE 0' "$LOG" && grep -q 'vm SCALE 1' "$LOG" && grep -q 'back at the VM' "$T/out"; }
no_dns() { ! grep -q 'FLIP-APPLY' "$LOG" && ! grep -q 'vm STANDBY' "$LOG"; }
FAKE_PULL_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 1 ] && grep -q 'stopped at step 0' "$T/err" && grep -q 'nothing had been changed' "$T/out" && ! grep -q 'SCALE\|LABEL' "$LOG"; check "step 0 fails (white cannot pull the images): the live site was never touched, nothing is «put back»" $?
FAKE_LOAD_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 1 ] && grep -q 'stopped at step 2' "$T/err" && rolled_back && no_dns && ! grep -q 'OWN-TERM' "$LOG"; check "step 2 fails (the load): white fenced again, the VM's backend back, DNS untouched, white's term never written" $?
FAKE_WHITE_COUNTS='jobs|11\nusers|3\n' STDIN="$WORD" S switch; code=$?
[ "$code" = 1 ] && grep -q 'stopped at step 2' "$T/err" && grep -q 'row counts' "$T/err" && rolled_back && no_dns; check "the row counts differ (a table lost a row): the switch does not go on — put back" $?
FAKE_VM_COUNTS='' FAKE_WHITE_COUNTS='' STDIN="$WORD" S switch; [ "$?" = 1 ] && rolled_back && no_dns; check "no counts at all (unreadable) is NOT «equal»: put back" $?
FAKE_UPLOADS_FAIL=1 STDIN="$WORD" S switch; [ "$?" = 1 ] && grep -q 'stopped at step 2' "$T/err" && rolled_back && no_dns; check "the files fail: the same, put back" $?
STDIN="$WORD" S switch; [ "$?" = 0 ] && [ "$(ord '^landing to-white')" -gt "$(ord '^uploads to-white')" ]; check "the landing volume is copied (to-white) right after the files" $?
FAKE_LANDING_FAIL=1 STDIN="$WORD" S switch; [ "$?" = 0 ] && grep -q 'WARNING: the promo landing' "$T/out" && grep -q 'was NOT copied' "$T/out" && grep -q 'DONE' "$T/out"; check "a landing that fails does NOT stop the switch: a WARNING, and the final report says it was not copied" $?
FAKE_OWNTERM_FAIL=1 STDIN="$WORD" S switch; [ "$?" = 1 ] && grep -q 'stopped at step 3' "$T/err" && rolled_back && no_dns; check "step 3 fails (white's term): put back" $?
FAKE_WHITE_NEVER=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 1 ] && grep -q 'stopped at step 4' "$T/err" && rolled_back && no_dns; check "step 4 fails (white's backend never answers): white is fenced AGAIN (label back, backend 0), the VM leads again, DNS untouched" $?
FAKE_SMOKE_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 1 ] && grep -q 'stopped at step 4' "$T/err" && rolled_back && no_dns; check "the proof on the home's own address fails: the same, put back" $?
FAKE_VM_WANTED=2 FAKE_SMOKE_FAIL=1 STDIN="$WORD" S switch; grep -q 'vm SCALE 2' "$LOG"; check "the VM's backend comes back to the replica count it had (2), not a guess" $?
FAKE_FLIP_APPLY_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 1 ] && grep -q 'stopped at step 5' "$T/err" && grep -q 'NO automatic way back' "$T/err" && ! grep -q 'LABEL-ADD' "$LOG" && ! grep -q 'vm SCALE 1' "$LOG" && ! grep -q 'white SCALE 0' "$LOG"; check "step 5 fails (DNS): NOTHING is undone automatically — the record may already name the home — and it says so" $?

# ---- the lock (shared with switch-to-vm.sh)
mkdir "$T/lock"; : > "$LOG"; bash "$HERE/switch-to-pi.sh" switch > "$T/out" 2> "$T/err" < "$WORD"; [ "$?" = 1 ] && grep -q 'another switch holds' "$T/err" && ! mutated; check "two switches at once: the second is refused" $?
rmdir "$T/lock"
grep -q 'switch-to-vm.lock' "$HERE/switch-to-pi.sh"; check "the default lock is switch-to-vm.sh's own (the two directions never run together)" $?

# ---- abort
S abort; code=$?
[ "$code" = 0 ] && grep -q 'white LABEL-ADD' "$LOG" && grep -q 'white SCALE 0' "$LOG" && grep -q 'vm SCALE 1' "$LOG" && ! grep -q 'FLIP-APPLY\|OWN-TERM' "$LOG"; check "abort: white fenced again, the VM's backend back, DNS never touched" $?
FAKE_ABORT_RECORDS='ns1.reg.ru\tepoch=3;site=pi;ts=x\nns2.reg.ru\tepoch=3;site=pi;ts=x\n' S abort; refused && grep -q 'already names the home' "$T/err" && ! grep -q 'LABEL-ADD\|SCALE' "$LOG"; check "abort: refuses when the record already names the home (DNS has moved), changes nothing" $?

# ---- a flaky path to the hosts (a VPN on the Mac drops new ssh connections at the banner): the shared connection is opened with retries
rm -f "$T/warm"; FAKE_WARM_FAILS=2 S check; code=$?
[ "$code" = 0 ] && grep -q 'the connection failed — again in 10 s, 2/6' "$T/out" && grep -q 'check: every precondition holds' "$T/out"; check "two refused connections are retried (6 tries), then the check goes on" $?
rm -f "$T/warm"; FAKE_WARM_FAILS=99 S check; refused && grep -q '6 attempts' "$T/err" && ! mutated; check "a host that never answers is refused after 6 tries, nothing changed" $?
[ -f "$T/shared" ]; check "every ssh call asks for the shared connection (ControlMaster=auto), so one banner exchange per host serves the whole run" $?

echo; echo "$NPASS passed, $NFAIL failed"; [ "$NFAIL" = 0 ]
