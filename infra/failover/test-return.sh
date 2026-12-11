#!/usr/bin/env bash
#
# Tests for return-to-vm.sh (fake ssh / curl, stub helpers; nothing real is touched):  bash infra/failover/test-return.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "${T:?}"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; { tail -n 6 "$T/out"; echo "-- stderr:"; head -n 6 "$T/err"; echo "-- calls:"; grep -vE 'curl|FACTS|regru' "$LOG" | tail -n 14; } 2>/dev/null | sed 's/^/     | /'; fi; }
LOG="$T/calls.log"; export LOG
ord() { grep -n "$1" "$LOG" | head -1 | cut -d: -f1; }

cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
host=""; nflag=0; for a in "${@:1:$#-1}"; do case "$a" in *@*) host="$a";; -n) nflag=1;; esac; done
cmd="${@: -1}"; stdin=""; if [ "$nflag" = 0 ] && [ ! -t 0 ]; then stdin="$(cat)"; fi
echo "$host :: $(printf '%s' "$cmd" | tr '\n' ' ' | cut -c1-220)" >> "$LOG"
if [ "$cmd" = true ] && [ -n "${FAKE_WARM_FAILS:-}" ]; then c="$(cat "$T/warm" 2>/dev/null || echo 0)"; if [ "$c" -lt "$FAKE_WARM_FAILS" ]; then echo $((c + 1)) > "$T/warm"; exit 255; fi; fi
case "$host" in
  *@vm)
    case "$stdin" in
      *"# FACTS"*)
        [ -z "${FAKE_VM_DOWN:-}" ] || exit 255
        echo "pg_up=${FAKE_VM_PG-cid1}"; echo "in_recovery=${FAKE_VM_RECOVERY-t}"; echo "receiver=${FAKE_VM_RECEIVER-streaming}"; echo "term=${FAKE_VM_TERM-4|pi}"
        echo "backend_wanted=${FAKE_VM_WANTED-0}"; echo "cert_days=${FAKE_CERT_DAYS-60}"
        echo "backup_timer=${FAKE_VM_BACKUP_TIMER-enabled}"; echo "backup_age_h=${FAKE_VM_BACKUP_AGE-3}" ;;
      *"# START"*) echo "vm START $(printf '%s' "$stdin" | tr '\n' ' ')" >> "$LOG"; [ -z "${FAKE_START_FAIL:-}" ] || { echo "the stack did not deploy" >&2; exit 1; } ;;
    esac
    case "$cmd" in
      *"tar -x"*) echo "vm INSTALL-SCRIPTS" >> "$LOG" ;;
      *"docker pull"*) echo "vm PULL $cmd" | cut -c1-300 >> "$LOG"; [ -z "${FAKE_PULL_FAIL:-}" ] || exit 1; echo pulled ;;
      *"bridge-pg.sh counts"*) printf '%b' "${FAKE_VM_COUNTS-jobs|12\nusers|3\n}" ;;
      *"deploy-cloud.sh load-secrets"*) echo "vm LOAD-SECRETS ($(printf '%s' "$stdin" | wc -c | tr -d ' ') bytes on stdin)" >> "$LOG"; [ -z "${FAKE_SECRETS_FAIL:-}" ] || exit 1 ;;
      *"deploy-cloud.sh set TELEGRAM_POLLING"*) echo "vm SET-TELEGRAM-POLLING $stdin" >> "$LOG" ;;
      *"bridge-pg.sh promote"*) echo "vm PROMOTE" >> "$LOG"; [ -z "${FAKE_PROMOTE_FAIL:-}" ] || exit 1; echo "promoted: bridge-pg is the primary" ;;
      *"own-term set vm "*) n="${cmd##*own-term set vm }"; n="${n%% *}"; echo "vm OWN-TERM $n" >> "$LOG"; [ -z "${FAKE_OWNTERM_FAIL:-}" ] || exit 1; echo "$n|vm" ;;
      *"scale bridge_backend=0"*) echo "vm SCALE 0" >> "$LOG"; [ -z "${FAKE_VM_SCALE_FAIL:-}" ] || exit 1; echo scaled ;;
      *"3300/api/v1/health"*) echo "vm LOCAL-HEALTH" >> "$LOG"; [ -z "${FAKE_VM_NEVER:-}" ] || exit 1 ;;
      *"start pipe-backup.service"*) echo "vm DUMP-NOW" >> "$LOG" ;;
    esac ;;
  *@red)
    case "$stdin" in
      *"# FACTS"*)
        echo "pg_name=${FAKE_RED_PG-cidred}"; echo "recovery=${FAKE_RED_RECOVERY-f}"; echo "term=${FAKE_RED_TERM-4|pi}"; echo "repl=${FAKE_RED_REPL-streaming|0}"
        echo "backend_wanted=${FAKE_RED_WANTED-1}"; echo "leader_code=${FAKE_RED_LEADER-200}"
        echo "backend_image=${FAKE_RED_BACKEND-ghcr.io/o/b:stable@sha256:bbbb}"; echo "frontend_image=${FAKE_RED_FRONTEND-ghcr.io/o/f:stable@sha256:ffff}"
        echo "labelled=${FAKE_LABELLED-}"; echo "env_keys=${FAKE_ENV_KEYS-JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY EMAILS }"
        echo "vmcopy_age_h=${FAKE_RED_VMCOPY_AGE-3}"; echo "follow_script=${FAKE_FOLLOW_SCRIPT-yes}" ;;
      *"# KEEP-ASIDE"*) echo "red KEEP-ASIDE" >> "$LOG"; [ -z "${FAKE_ASIDE_FAIL:-}" ] || { echo "could not copy the volume" >&2; exit 1; } ;;
      *"pg_wal_lsn_diff"*) echo "red LAG-QUERY" >> "$LOG"; echo "${FAKE_LAG-0}" ;;
      *"gexec"*) printf '%b' "${FAKE_RED_COUNTS-jobs|12\nusers|3\n}" ;;
    esac
    case "$cmd" in
      *"grep -E"*"bridge.env"*) printf 'JWT_SECRET=topsecret\nEMAILS=a@b.c\n' ;;
      *"label-add leader-site=vm"*) echo "red LABEL-ADD" >> "$LOG"; echo labelled ;;
      *"label-rm leader-site"*) echo "red LABEL-RM" >> "$LOG"; echo unlabelled ;;
      *"scale bridge_backend=0"*) echo "red SCALE 0" >> "$LOG"; echo scaled ;;
      *"scale bridge_backend="*) echo "red SCALE ${cmd#*scale bridge_backend=}" | cut -d' ' -f1-3 >> "$LOG"; [ -z "${FAKE_RED_SCALE_FAIL:-}" ] || exit 1; echo scaled ;;
      *"backup-follow.sh vm --now"*) echo "red FOLLOW-VM" >> "$LOG"; [ -z "${FAKE_FOLLOW_FAIL:-}" ] || exit 1 ;;
    esac ;;
  *@white)
    case "$stdin" in
      *"# FACTS"*)
        echo "flip=${FAKE_FLIP-yes}"
        echo "records=${FAKE_RECORDS-ns1.reg.ru;epoch=4;site=pi;ts=x|ns2.reg.ru;epoch=4;site=pi;ts=x|}" ;;
    esac
    case "$cmd" in
      *notify-telegram*) echo "white NOTIFY $cmd" | cut -c1-600 >> "$LOG" ;;
      *"flip.sh vm --epoch"*"--apply"*) echo "white FLIP-APPLY ${cmd#*--epoch }" >> "$LOG"; [ -z "${FAKE_FLIP_APPLY_FAIL:-}" ] || exit 5; : > "$T/flipped" ;;
      *"flip.sh vm --epoch"*) echo "white FLIP-DRY" >> "$LOG"; [ -z "${FAKE_FLIP_REFUSES:-}" ] || exit 3 ;;
      *"regru.sh query"*) printf '%b' "${FAKE_ABORT_RECORDS-ns1.reg.ru\tepoch=4;site=pi;ts=x\nns2.reg.ru\tepoch=4;site=pi;ts=x\n}" ;;
    esac ;;
esac
exit 0
SH
cat > "$BIN/curl" <<'SH'
#!/usr/bin/env bash
echo "curl $*" >> "$LOG"
case "$*" in
  *--resolve*"/health/leader"*) [ -z "${FAKE_SMOKE_FAIL:-}" ] && printf 'HTTP/2 200\r\nx-pipe-site: vm\r\n\r\n' || printf 'HTTP/2 503\r\nx-pipe-site: vm\r\n\r\n' ;;
  *--resolve*"/health"*|*--resolve*"https://bridge.ntlstl.dev/"*)
     if [ -s "${FAKE_SMOKE_FLAKY:-/nonexistent}" ] && [ "$(cat "$FAKE_SMOKE_FLAKY")" -gt 0 ]; then echo $(( $(cat "$FAKE_SMOKE_FLAKY") - 1 )) > "$FAKE_SMOKE_FLAKY"; echo 000; exit 0; fi
     [ -z "${FAKE_SMOKE_FAIL:-}" ] && echo 200 || echo 502 ;;
  *-D*) if [ -f "$T/flipped" ] && [ -z "${FAKE_PUBLIC_STILL_PI:-}" ]; then printf 'HTTP/2 200\r\nx-pipe-site: vm\r\n\r\n'; else printf 'HTTP/2 200\r\nx-pipe-site: %s\r\n\r\n' "${FAKE_SITE-pi}"; fi ;;
esac
SH
for n in uploads landing cloudpg; do
  printf '#!/usr/bin/env bash\necho "%s $*" >> "$LOG"\n[ -n "${FAKE_%s_FAIL:-}" ] && { echo "%s failed" >&2; exit 1; }\nexit 0\n' "$n" "$(printf '%s' "$n" | tr a-z A-Z)" "$n" > "$BIN/$n.sh"
done
# cloud-pg.sh replica / status: a failure of either is told apart by its first argument
cat > "$BIN/cloudpg.sh" <<'SH'
#!/usr/bin/env bash
echo "cloudpg $*" >> "$LOG"
[ "$1" = replica ] && [ -n "${FAKE_REPLICA_FAIL:-}" ] && { echo "replica failed" >&2; exit 1; }
[ "$1" = status ] && [ -n "${FAKE_STATUS_FAIL:-}" ] && { echo "NOT STREAMING" >&2; exit 1; }
exit 0
SH
chmod +x "$BIN/ssh" "$BIN/curl" "$BIN/uploads.sh" "$BIN/landing.sh" "$BIN/cloudpg.sh"
export T WHITE=pi@white RED=pi@red VM=bmazur@vm VM_IP=203.0.113.9 VM_SSH_OPTS="" UPLOADS_SYNC="$BIN/uploads.sh" LANDING_SYNC="$BIN/landing.sh" CLOUD_PG="$BIN/cloudpg.sh" LOCK_DIR="$T/lock" NAP_SECONDS=0 LEADER_WAIT_SECONDS=5 PUBLIC_WAIT_SECONDS=15 LAG_WAIT_SECONDS=6
S() { : > "$LOG"; rm -rf "$T/lock" "$T/flipped"; bash "$HERE/return-to-vm.sh" "$@" > "$T/out" 2> "$T/err" < "${STDIN:-/dev/null}"; }
WORD="$T/word"; echo RETURN-TO-VM > "$WORD"
refused() { [ "$?" = 1 ] && grep -q 'REFUSED' "$T/err"; }
mutated() { grep -qE 'INSTALL-SCRIPTS|PULL|SCALE|LABEL|PROMOTE|OWN-TERM|START|FLIP-APPLY|LOAD-SECRETS|SET-TELEGRAM|^uploads|^landing|^cloudpg|KEEP-ASIDE|DUMP-NOW|FOLLOW-VM' "$LOG"; }

# ---- check: the preconditions
S check; code=$?
[ "$code" = 0 ] && grep -q 'check: every precondition holds' "$T/out" && ! mutated; check "check: all preconditions hold → exit 0, and NOTHING is changed" $?
grep -q 'the new term will be 5 (site vm)' "$T/out" && grep -q 'FLIP-DRY' "$LOG" && ! grep -q 'FLIP-APPLY' "$LOG"; check "check: names the new epoch (the record's + 1) and asks flip.sh WITHOUT --apply" $?
grep -q 'sha256:bbbb' "$T/out" && grep -q 'will run the home.s images' "$T/out"; check "check: says the VM will be set to the home's exact images" $?
grep -q 'the VM.s database is a standby of the home, streaming, lag 0 bytes' "$T/out"; check "check: reports the replica's state" $?

FAKE_VM_DOWN=1 S check; refused && grep -q 'did not answer over ssh' "$T/err" && ! mutated; check "refuses: the VM does not answer (nothing changed)" $?
FAKE_RED_RECOVERY=t S check; refused && grep -q 'not a primary' "$T/err" && grep -q 'switch-to-vm.sh' "$T/err"; check "refuses: red's database is a replica (the home does not lead from red — that is switch-to-vm.sh)" $?
FAKE_RED_TERM='0|vm' S check; refused && grep -q 'does not lead from it' "$T/err"; check "refuses: red's term is the fenced standby's (0/vm)" $?
FAKE_RED_TERM='4|vm' S check; refused; check "refuses: red's term names the VM" $?
FAKE_RED_PG='' FAKE_RED_TERM='' S check; refused && grep -q 'cannot read the term' "$T/err"; check "refuses: red's database is not running" $?
FAKE_RED_WANTED=0 S check; refused && grep -q 'does not run' "$T/err"; check "refuses: the home's backend is not running" $?
FAKE_RED_LEADER=503 S check; refused && grep -q 'does not report leader' "$T/err"; check "refuses: the home's backend does not report leader" $?
FAKE_LABELLED='ubuntu-white=vm ' S check; refused && grep -q 'already carries leader-site' "$T/err"; check "refuses: a leader-site label is left from an earlier try" $?
FAKE_RECORDS='ns1.reg.ru;epoch=4;site=pi;ts=x|ns2.reg.ru;epoch=4;site=vm;ts=x|' S check; refused && grep -q 'name the home' "$T/err"; check "refuses: the two name servers disagree about the leader" $?
FAKE_RECORDS='ns1.reg.ru;epoch=4;site=pi;ts=x|' S check; refused; check "refuses: only one name server answers" $?
FAKE_RECORDS='' S check; refused; check "refuses: the record cannot be read" $?
FAKE_RECORDS='ns1.reg.ru;epoch=7;site=pi;ts=x|ns2.reg.ru;epoch=7;site=pi;ts=x|' S check; refused && grep -q 'must agree' "$T/err"; check "refuses: the record's epoch (7) differs from red's database's (4)" $?
FAKE_SITE=vm S check; refused && grep -q 'not answered by the home' "$T/err"; check "refuses: the public name is already the VM's" $?
FAKE_SITE=none S check; refused; check "refuses: nobody answers the public name" $?
FAKE_VM_PG='' S check; refused && grep -q 'failback-vm.sh' "$T/err"; check "refuses: bridge-pg is not running on the VM — says to run failback-vm.sh" $?
FAKE_VM_RECOVERY=f S check; refused && grep -q 'not a standby' "$T/err"; check "refuses: the VM's database is a primary (failback-vm.sh not run, or it is promoted already)" $?
FAKE_VM_RECEIVER=none S check; refused && grep -q 'does not stream' "$T/err"; check "refuses: the VM's WAL receiver is not streaming" $?
FAKE_RED_REPL='' S check; refused && grep -q 'does not see the VM streaming' "$T/err"; check "refuses: red does not see the VM streaming" $?
FAKE_RED_REPL='streaming|99999999' S check; refused && grep -q 'bytes behind' "$T/err"; check "refuses: the replica lags more than MAX_LAG_BYTES" $?
FAKE_VM_TERM='3|pi' S check; refused && grep -q 'not the home.s current database' "$T/err"; check "refuses: the VM's copy of the term is not red's (the replica is stale or foreign)" $?
FAKE_VM_WANTED=1 S check; refused && grep -q 'second backend' "$T/err"; check "refuses: the VM's backend is running" $?
FAKE_RED_BACKEND='ghcr.io/o/b:stable' S check; refused && grep -q 'not pinned by digest' "$T/err"; check "refuses: the home's backend image has no digest" $?
FAKE_RED_FRONTEND='ghcr.io/o/f:stable' S check; refused && grep -q 'not pinned by digest' "$T/err"; check "refuses: the home's frontend image has no digest" $?
FAKE_ENV_KEYS='JWT_SECRET ' S check; refused && grep -q 'lacks:' "$T/err"; check "refuses: red's secrets file lacks keys to carry over" $?
FAKE_CERT_DAYS=5 S check; refused && grep -q 'certificate' "$T/err"; check "refuses: the VM's certificate has fewer than 14 days" $?
FAKE_FLIP='' S check; refused && grep -q 'no ~/pipe-dns/flip.sh' "$T/err"; check "refuses: white cannot flip DNS" $?
FAKE_FLIP_REFUSES=1 S check; refused && grep -q 'flip.sh refuses epoch 5' "$T/err"; check "refuses: flip.sh does not accept the new epoch" $?
FAKE_VM_BACKUP_TIMER=disabled S check; code=$?; [ "$code" = 0 ] && grep -q 'WARNING: the leader.s backup is NOT ready' "$T/out" && grep -q 'will need --accept-no-leader-backup' "$T/out"; check "check: a leader backup that is not ready is a WARNING and says «switch» needs the flag" $?
S bogus; [ "$?" = 2 ]; check "an unknown mode prints the usage (exit 2)" $?
S check --nope; [ "$?" = 2 ]; check "an unknown argument prints the usage (exit 2)" $?

# ---- switch: the word, the order, the whole run
FAKE_VM_BACKUP_TIMER=disabled STDIN="$WORD" S switch; refused && grep -q 'accept-no-leader-backup' "$T/err" && ! mutated; check "switch: the leader's backup not ready → refused BEFORE the word, unless --accept-no-leader-backup" $?
printf 'no\n' > "$T/in_no"; STDIN="$T/in_no" S switch; [ "$?" = 1 ] && grep -q cancelled "$T/out" && ! mutated; check "switch: anything but the word cancels, nothing changed" $?
printf 'SWITCH-TO-VM\n' > "$T/in_other"; STDIN="$T/in_other" S switch; [ "$?" = 1 ] && ! mutated; check "switch: the OTHER switch's word (SWITCH-TO-VM) is not the word" $?
printf 'return-to-vm\n' > "$T/in_lower"; STDIN="$T/in_lower" S switch; [ "$?" = 1 ] && ! mutated; check "switch: the word is exact (case matters)" $?
STDIN="$WORD" S switch; code=$?
[ "$code" = 0 ] && grep -q 'DONE: the cloud VM leads (epoch 5)' "$T/out"; check "switch: the word typed → every step runs, DONE" $?
a="$(ord 'PULL')"; b="$(ord 'red LABEL-ADD')"; c="$(ord 'red SCALE 0')"; d="$(ord 'LAG-QUERY')"; e="$(ord 'uploads to-vm')"; f="$(ord 'LOAD-SECRETS')"; g="$(ord 'vm PROMOTE')"; h="$(ord 'vm OWN-TERM')"; i="$(ord 'vm START')"; j="$(ord 'LOCAL-HEALTH')"; k="$(ord 'resolve')"; l="$(ord 'FLIP-APPLY')"; m="$(ord 'KEEP-ASIDE')"; n="$(ord 'cloudpg replica')"
[ -n "$a" ] && [ "$a" -lt "$b" ] && [ "$b" -lt "$c" ] && [ "$c" -lt "$d" ] && [ "$d" -lt "$e" ] && [ "$e" -lt "$f" ] && [ "$f" -lt "$g" ] && [ "$g" -lt "$h" ] && [ "$h" -lt "$i" ] && [ "$i" -lt "$j" ] && [ "$j" -lt "$k" ] && [ "$k" -lt "$l" ] && [ "$l" -lt "$m" ] && [ "$m" -lt "$n" ]
check "switch: the order is the plan's — prepare, LABEL, home's backend 0, lag 0, data, secrets, PROMOTE, term, stack, local health, proof from here, DNS LAST of the moves, then the replica" $?
grep -q 'label-add leader-site=vm' "$LOG" && [ "$(ord 'red LABEL-ADD')" -lt "$(ord 'red SCALE 0')" ]; check "switch: red's node is labelled BEFORE its backend is stopped (the deploy scripts must refuse first)" $?
grep -q 'vm OWN-TERM 5' "$LOG" && grep -q 'FLIP-APPLY 5 --apply' "$LOG"; check "switch: the VM's term and the DNS record carry the same new epoch (5)" $?
grep -q 'vm START .*IMAGE_BACKEND=.ghcr.io/o/b:stable@sha256:bbbb. IMAGE_FRONTEND=.ghcr.io/o/f:stable@sha256:ffff. .*deploy-cloud.sh up --as-leader' "$LOG"; check "switch: the VM's stack is deployed with the HOME's exact images, as the leader" $?
grep -q 'vm PULL .*sha256:bbbb.*sha256:ffff' "$LOG"; check "switch: the VM pulls the home's images before anything is stopped" $?
grep -q 'vm SET-TELEGRAM-POLLING true' "$LOG"; check "switch: the VM's Telegram long poll is turned on (the home's stops with its backend)" $?
! grep -rq 'topsecret' "$LOG" "$T/out" "$T/err" && grep -q 'LOAD-SECRETS (' "$LOG"; check "switch: the home's keys reach the VM through a pipe — never in a command line, a log or the output" $?
grep -q 'vm DUMP-NOW' "$LOG" && grep -q 'red FOLLOW-VM' "$LOG" && grep -q "red's canonical backup copy now comes from the VM" "$T/out"; check "switch: the backup chain follows the VM after DNS" $?
grep -q 'cloudpg replica' "$LOG" && grep -q 'cloudpg status' "$LOG" && grep -q "red follows the VM again" "$T/out"; check "switch: red is rebuilt as the VM's replica (cloud-pg.sh replica) and the replica is checked" $?
[ "$(ord 'KEEP-ASIDE')" -gt "$(ord 'FLIP-APPLY')" ]; check "switch: red's old database is touched only AFTER DNS (the home is the way back until then)" $?
! grep -q 'red SCALE 1' "$LOG" && ! grep -q 'red LABEL-RM' "$LOG" && ! grep -q 'vm SCALE 0' "$LOG"; check "switch: a successful run undoes nothing (the label stays on red, the home's backend stays at 0)" $?
grep -q 'ЧТО СДЕЛАТЬ' "$T/out" && grep -q 'white NOTIFY.*ЧТО СДЕЛАТЬ' "$LOG"; check "switch: the report and the Telegram messages say what to do" $?
STDIN="$WORD" S switch --accept-no-leader-backup; [ "$?" = 0 ]; check "switch --accept-no-leader-backup with a ready backup is fine too" $?
FAKE_VM_BACKUP_TIMER=disabled STDIN="$WORD" S switch --accept-no-leader-backup; code=$?
[ "$code" = 0 ] && ! grep -q 'red FOLLOW-VM' "$LOG" && grep -q 'бэкап лидера не настроен' "$T/out"; check "switch --accept-no-leader-backup, no leader backup: runs, does not touch the backup chain, and says so" $?
FAKE_WARM_FAILS=2 STDIN="$WORD" S switch; [ "$?" = 0 ] && grep -q 'the connection failed — again in 10 s' "$T/out"; check "a flaky first connection is retried (ControlMaster warm-up), then the switch runs" $?
FAKE_WARM_FAILS=99 STDIN="$WORD" S switch; refused && grep -q 'did not answer over ssh' "$T/err" && ! mutated; check "a host that never answers: refused after the retries, nothing changed" $?

# ---- the automatic way back, before DNS
FAKE_PULL_FAIL=1 STDIN="$WORD" S switch; [ "$?" = 1 ] && grep -q 'nothing had been changed on the live site' "$T/out" && ! grep -q 'LABEL\|red SCALE\|vm PROMOTE' "$LOG"; check "failure at step 0 (the VM cannot pull the images): nothing was touched" $?
FAKE_LAG=500 STDIN="$WORD" S switch; code=$?
[ "$code" = 1 ] && grep -q 'still 500 bytes behind' "$T/err" && grep -q 'red LABEL-RM' "$LOG" && grep -q 'red SCALE 1' "$LOG" && ! grep -q 'vm PROMOTE' "$LOG" && ! grep -q 'vm SCALE 0' "$LOG" && ! grep -q 'FLIP-APPLY' "$LOG"; check "the replica never catches up (step 2): the home is un-fenced and its backend returns; the VM was never promoted; DNS untouched" $?
grep -q 'ЧТО СДЕЛАТЬ: ничего срочного' "$T/err" && grep -q 'white NOTIFY.*остановлен на шаге 2' "$LOG"; check "…and the failure says what to do (nothing urgent — the VM is still a replica) and Telegram is told" $?
FAKE_RED_COUNTS='jobs|13\nusers|3\n' STDIN="$WORD" S switch; code=$?
[ "$code" = 1 ] && grep -q 'row counts' "$T/err" && grep -q 'red LABEL-RM' "$LOG" && ! grep -q 'vm PROMOTE' "$LOG"; check "one table's row count differs between red and the VM: stops, home restored, VM not promoted" $?
FAKE_VM_COUNTS='' STDIN="$WORD" S switch; [ "$?" = 1 ] && ! grep -q 'vm PROMOTE' "$LOG"; check "counts that cannot be read are a failure, not a pass" $?
FAKE_UPLOADS_FAIL=1 STDIN="$WORD" S switch; [ "$?" = 1 ] && grep -q 'red LABEL-RM' "$LOG" && ! grep -q 'vm PROMOTE' "$LOG"; check "the uploaded files cannot be copied: stops before the promotion, home restored" $?
FAKE_LANDING_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 0 ] && grep -q 'WARNING: the promo landing volume was NOT copied' "$T/out" && grep -q 'Промо-лендинг НЕ скопирован' "$T/out"; check "the landing cannot be copied: a WARNING, the switch goes on, the report says so" $?
FAKE_SECRETS_FAIL=1 STDIN="$WORD" S switch; [ "$?" = 1 ] && ! grep -q 'vm PROMOTE' "$LOG" && grep -q 'vm SCALE 0' "$LOG" && grep -q 'red LABEL-RM' "$LOG"; check "the secrets cannot be stored: stops BEFORE the promotion (the VM is still a replica), the VM's backend stopped, home restored" $?
FAKE_PROMOTE_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 1 ] && [ "$(ord 'vm SCALE 0')" -lt "$(ord 'red LABEL-RM')" ] && grep -q 'red SCALE 1' "$LOG" && ! grep -q 'FLIP-APPLY' "$LOG" && grep -q 'ничего срочного' "$T/err"; check "the promotion fails: the VM's backend is stopped FIRST, then the home returns; it says the VM stayed a replica" $?
FAKE_OWNTERM_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 1 ] && grep -q 'vm PROMOTE' "$LOG" && [ "$(ord 'vm SCALE 0')" -lt "$(ord 'red LABEL-RM')" ] && grep -q 'failback-vm.sh' "$T/err" && grep -q 'white NOTIFY.*failback-vm.sh' "$LOG"; check "the term cannot be written after the promotion: the home returns, and the failure says to run failback-vm.sh (the VM's database is a primary now)" $?
FAKE_START_FAIL=1 STDIN="$WORD" S switch; [ "$?" = 1 ] && grep -q 'red SCALE 1' "$LOG" && grep -q 'failback-vm.sh' "$T/err" && ! grep -q 'FLIP-APPLY' "$LOG"; check "the VM's stack does not start: the home returns, failback-vm.sh named" $?
FAKE_VM_NEVER=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 1 ] && grep -q 'did not answer «healthy and leader»' "$T/err" && grep -q 'red LABEL-RM' "$LOG" && ! grep -q 'FLIP-APPLY' "$LOG"; check "the VM's backend never becomes leader: the home returns, DNS untouched" $?
FAKE_SMOKE_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 1 ] && grep -q 'not 200\|not «200' "$T/err" && grep -q 'vm SCALE 0' "$LOG" && grep -q 'red LABEL-RM' "$LOG" && ! grep -q 'FLIP-APPLY' "$LOG"; check "the proof on the VM's own address fails: the VM is stopped, the home returns, DNS is never touched" $?
grep -q 'again in 5 s, 115/120 s' "$T/err"; check "…after being retried for the whole PROOF_WAIT_SECONDS (120 s), not given up on the first answer" $?
[ "$(ord 'docker service ps bridge_backend --no-trunc')" -lt "$(ord 'vm SCALE 0')" ] && grep -q 'what the VM sees right now' "$T/err"; check "…and the VM's own view (tasks, log, loopback, nginx on the VM, nginx errors) is printed BEFORE the undo stops its backend" $?
echo 3 > "$T/flaky"; FAKE_SMOKE_FLAKY="$T/flaky" STDIN="$WORD" S switch; code=$?
[ "$code" = 0 ] && grep -q 'FLIP-APPLY' "$LOG" && grep -q 'again in 5 s, 10/90 s\|again in 5 s' "$T/err" "$T/out"; check "a proof that fails three times and then passes (slow first requests after the start) goes on to DNS" $?

# ---- after DNS: no automatic way back
FAKE_FLIP_APPLY_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 1 ] && grep -q 'NO automatic way back' "$T/err" && ! grep -q 'red LABEL-RM' "$LOG" && ! grep -q 'vm SCALE 0' "$LOG" && grep -q 'ЧТО СДЕЛАТЬ: 1) curl -sI' "$T/err"; check "DNS fails half-way: NOTHING is undone (the record may already name the VM) — it says so and what to do" $?
FAKE_PUBLIC_STILL_PI=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 0 ] && grep -q 'is not yet answered by the VM from here' "$T/out"; check "the public name still answers as the home (resolver caches): not a failure, the report says check again" $?
FAKE_ASIDE_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 0 ] && grep -q "red's old database could not be kept aside" "$T/out" && ! grep -q 'cloudpg replica' "$LOG" && grep -q 'НЕ запускайте promote-pi.sh\|реплика дома не собрана' "$T/out"; check "red's old database cannot be kept aside: it is left as is, no replica is built over it, and the report says the home has NO replica" $?
FAKE_REPLICA_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 0 ] && grep -q 'do NOT run promote-pi.sh until it streams' "$T/out" && grep -q 'реплика дома не собрана' "$T/out"; check "the replica does not come up: the report forbids promote-pi.sh until it streams" $?
FAKE_FOLLOW_FAIL=1 STDIN="$WORD" S switch; [ "$?" = 0 ] && grep -q 'the backup chain did not switch by itself' "$T/out"; check "the backup chain does not switch: a warning with the commands, not a failure" $?

# ---- abort
S abort; code=$?
[ "$code" = 0 ] && grep -q 'vm SCALE 0' "$LOG" && grep -q 'red LABEL-RM' "$LOG" && grep -q 'red SCALE 1' "$LOG" && [ "$(ord 'vm SCALE 0')" -lt "$(ord 'red LABEL-RM')" ] && grep -q 'ЧТО СДЕЛАТЬ' "$T/out"; check "abort (the record still names the home): the VM's backend stops FIRST, then the home returns; says what to do" $?
FAKE_ABORT_RECORDS='ns1.reg.ru\tepoch=5;site=vm;ts=x\nns2.reg.ru\tepoch=5;site=vm;ts=x\n' S abort; refused && grep -q 'DNS has moved' "$T/err" && ! mutated; check "abort once the record names the VM: refused, nothing touched" $?
HOME_REPLICAS=2 S abort; grep -q 'red SCALE 2' "$LOG"; check "abort: HOME_REPLICAS says what the home's backend is scaled back to" $?

# ---- the lock
mkdir "$T/lock2"; LOCK_DIR="$T/lock2" STDIN="$WORD" S switch; code=$?; rm -rf "$T/lock2"
# S removes $T/lock, not lock2: the run above used lock2
[ "$code" = 1 ] && grep -q 'another switch holds' "$T/err" && ! mutated; check "another switch holds the lock: refused, nothing touched" $?

echo; echo "passed $NPASS, failed $NFAIL"; [ "$NFAIL" -eq 0 ]
