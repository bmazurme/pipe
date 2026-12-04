#!/usr/bin/env bash
#
# Tests for switch-to-vm.sh (fake ssh / curl, stub helpers; nothing real is touched):  bash infra/failover/test-switch.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; { tail -n 6 "$T/out"; echo "-- stderr:"; head -n 6 "$T/err"; echo "-- calls:"; grep -vE 'curl|FACTS|regru' "$LOG" | tail -n 12; } 2>/dev/null | sed 's/^/     | /'; fi; }
LOG="$T/calls.log"; export LOG
ord() { grep -n "$1" "$LOG" | head -1 | cut -d: -f1; }

# white's secrets file: carried keys AND this site's own ones that must NOT travel
cat > "$T/white.env" <<'ENV'
POSTGRES_PASSWORD=white-db-pass-XYZ
JWT_SECRET=jwt-secret-AAA
REFRESH_JWT_SECRET=refresh-secret-BBB
CREDENTIALS_ENC_KEY=Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MDEyMzQ1Njc4OTA=
EMAILS=owner@example.com
YANDEX_ID=yid
YANDEX_SECRET=yandex-secret-CCC
TELEGRAM_BOT_TOKEN=123456789:AAH-bot_token-DDD
TELEGRAM_CHAT_ID=42
LOOP_GITHUB_TOKEN=github_pat_EEE
S3_SECRET_ACCESS_KEY=garage-secret-FFF
TELEGRAM_PROXY_URL=http://vpn-client:1080
SITE_ID=pi
LEADER_ENFORCE=on
APPS_MODE=apps_on
WORKER_BRIDGE_API_KEY=brw_worker-key-GGG
GITHUB_PROXY_URL=http://vpn-client:1080
ENV
export WHITE_ENV="$T/white.env"

cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
host=""; nflag=0; for a in "${@:1:$#-1}"; do case "$a" in *@*) host="$a";; -n) nflag=1;; esac; done
cmd="${@: -1}"; stdin=""; if [ "$nflag" = 0 ] && [ ! -t 0 ]; then stdin="$(cat)"; fi
echo "$host :: $(printf '%s' "$cmd" | tr '\n' ' ' | cut -c1-200)" >> "$LOG"
case " $* " in *" ControlMaster=auto "*) : > "$T/shared";; esac
if [ "$cmd" = true ] && [ -n "${FAKE_WARM_FAILS:-}" ]; then c="$(cat "$T/warm" 2>/dev/null || echo 0)"; if [ "$c" -lt "$FAKE_WARM_FAILS" ]; then echo $((c + 1)) > "$T/warm"; exit 255; fi; fi
case "$host" in
  *@vm)
    case "$stdin" in
      *"# FACTS"*)
        [ -z "${FAKE_VM_DOWN:-}" ] || exit 255
        echo "term=${FAKE_VM_TERM-0|vm}"; echo "backend_image=${FAKE_VM_BACKEND-ghcr.io/o/b:stable@sha256:bbbb}"; echo "frontend_image=${FAKE_VM_FRONTEND-ghcr.io/o/f:stable@sha256:ffff}"
        echo "backend_wanted=1"; echo "replica=${FAKE_REPLICA-replica|walreceiver|streaming|0}"; echo "cert_days=${FAKE_CERT_DAYS-60}"; echo "scripts=${FAKE_SCRIPTS-yes}"
        echo "backup_timer=${FAKE_BACKUP_TIMER-${FAKE_BACKUP_READY:+enabled}}"; echo "backup_age_h=${FAKE_BACKUP_AGE-${FAKE_BACKUP_READY:+3}}" ;;
      *"# REDEPLOY"*) echo "vm REDEPLOY" >> "$LOG"; [ -z "${FAKE_REDEPLOY_FAIL:-}" ] || { echo "the redeployed backend did not become healthy" >&2; exit 1; } ;;
    esac
    case "$cmd" in
      *"load-secrets"*) { echo "vm LOAD-SECRETS"; printf '%s\n' "$stdin" | cut -d= -f1 | sed 's/^/  key: /'; } >> "$LOG"; printf '%s\n' "$stdin" > "$T/loaded_stdin" ;;
      *"deploy-cloud.sh set TELEGRAM_POLLING"*) echo "vm SET TELEGRAM_POLLING=$stdin" >> "$LOG" ;;
      *"own-term set vm "*) n="${cmd##*own-term set vm }"; n="${n%% *}"; echo "vm OWN-TERM $n" >> "$LOG"; echo "$n|vm" ;;
      *"api/v1/health/leader"*) [ -z "${FAKE_LEADER_NEVER:-}" ] || exit 1 ;;
      *"tar -x"*) echo "vm INSTALL-SCRIPTS" >> "$LOG" ;;
      *"start pipe-backup.service"*) echo "vm DUMP-NOW" >> "$LOG" ;;
    esac ;;
  *@red)
    case "$stdin" in
      *"# FACTS"*) echo "vmcopy_age_h=${FAKE_RED_COPY_AGE-${FAKE_BACKUP_READY:+4}}"; echo "follow_script=${FAKE_FOLLOW_SCRIPT-${FAKE_BACKUP_READY:+yes}}" ;;
    esac
    case "$cmd" in
      *"backup-follow.sh vm --now"*) echo "red FOLLOW-VM" >> "$LOG"; [ -z "${FAKE_FOLLOW_FAIL:-}" ] || exit 1 ;;
    esac ;;
  *@white)
    case "$stdin" in
      *"# FACTS"*)
        echo "backend_image=${FAKE_WHITE_BACKEND-ghcr.io/o/b:stable@sha256:bbbb}"; echo "frontend_image=${FAKE_WHITE_FRONTEND-ghcr.io/o/f:stable@sha256:ffff}"; echo "backend_wanted=${FAKE_WHITE_WANTED-1}"
        echo "guard_deploy=${FAKE_GUARD_DEPLOY-1}"; echo "guard_autodeploy=${FAKE_GUARD_AUTODEPLOY-1}"; echo "labelled=${FAKE_LABELLED-}"
        echo "env_keys=${FAKE_ENV_KEYS-JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY EMAILS }"; echo "flip=${FAKE_FLIP-yes}"
        echo "records=${FAKE_RECORDS-ns1.reg.ru;epoch=1;site=pi;ts=x|ns2.reg.ru;epoch=1;site=pi;ts=x|}" ;;
    esac
    case "$cmd" in
      *"flip.sh vm --epoch"*"--apply"*) echo "white FLIP-APPLY ${cmd#*--epoch }" >> "$LOG"; [ -z "${FAKE_FLIP_APPLY_FAIL:-}" ] || exit 5; : > "$T/flipped" ;;
      *"flip.sh vm --epoch"*) echo "white FLIP-DRY" >> "$LOG"; [ -z "${FAKE_FLIP_REFUSES:-}" ] || exit 3 ;;
      *"regru.sh query"*) printf '%b' "${FAKE_ABORT_RECORDS-ns1.reg.ru\tepoch=1;site=pi;ts=x\nns2.reg.ru\tepoch=1;site=pi;ts=x\n}" ;;
      *"label-add leader-site=vm"*) echo "white LABEL-ADD" >> "$LOG"; echo labelled ;;
      *"label-rm leader-site"*) echo "white LABEL-RM" >> "$LOG"; echo unlabelled ;;
      *"scale bridge_backend=0"*) echo "white SCALE 0" >> "$LOG"; echo scaled ;;
      *"scale bridge_backend="*) echo "white SCALE ${cmd#*scale bridge_backend=}" | cut -d' ' -f1-3 >> "$LOG"; echo scaled ;;
      *"inspect bridge_backend --format"*) echo "${FAKE_WHITE_WANTED-1}" ;;
      *"grep -E '^("*) sub="${cmd//\~\/.pipe\/bridge.env/$WHITE_ENV}"; eval "$sub" ;;
      *notify-telegram*) echo "white NOTIFY" >> "$LOG" ;;
    esac ;;
esac
exit 0
SH
cat > "$BIN/curl" <<'SH'
#!/usr/bin/env bash
echo "curl $*" >> "$LOG"
case "$*" in
  *--resolve*"/health/leader"*) [ -z "${FAKE_SMOKE_FAIL:-}" ] && printf 'HTTP/2 200\r\nx-pipe-site: vm\r\n\r\n' || printf 'HTTP/2 503\r\nx-pipe-site: vm\r\n\r\n' ;;
  *--resolve*"/health"*|*--resolve*"https://bridge.ntlstl.dev/"*) [ -z "${FAKE_SMOKE_FAIL:-}" ] && echo 200 || echo 502 ;;
  *-D*) if [ -f "$T/flipped" ] && [ -z "${FAKE_PUBLIC_STILL_PI:-}" ]; then printf 'HTTP/2 200\r\nx-pipe-site: vm\r\n\r\n'; else printf 'HTTP/2 200\r\nx-pipe-site: %s\r\n\r\n' "${FAKE_SITE-pi}"; fi ;;
esac
SH
for n in refresh uploads landing cloudpg; do
  printf '#!/usr/bin/env bash\necho "%s $* [PUBLIC_SITE_CHECK=${PUBLIC_SITE_CHECK:-}]" >> "$LOG"\n[ -n "${FAKE_%s_FAIL:-}" ] && { echo "%s failed" >&2; exit 1; }\nexit 0\n' "$n" "$(printf '%s' "$n" | tr a-z A-Z)" "$n" > "$BIN/$n.sh"
done
chmod +x "$BIN/ssh" "$BIN/curl" "$BIN/refresh.sh" "$BIN/uploads.sh" "$BIN/landing.sh" "$BIN/cloudpg.sh"
export T WHITE=pi@white RED=pi@red VM=bmazur@vm VM_SSH_OPTS="" REFRESH_VM_DB="$BIN/refresh.sh" UPLOADS_SYNC="$BIN/uploads.sh" LANDING_SYNC="$BIN/landing.sh" CLOUD_PG="$BIN/cloudpg.sh" LOCK_DIR="$T/lock" NAP_SECONDS=0 LEADER_WAIT_SECONDS=5 PUBLIC_WAIT_SECONDS=15
S() { : > "$LOG"; rm -rf "$T/lock" "$T/flipped" "$T/shared"; bash "$HERE/switch-to-vm.sh" "$@" > "$T/out" 2> "$T/err" < "${STDIN:-/dev/null}"; }
WORD="$T/word"; echo SWITCH-TO-VM > "$WORD"
refused() { [ "$?" = 1 ] && grep -q 'REFUSED' "$T/err"; }
mutated() { grep -qE 'LABEL-ADD|SCALE|REFRESH|^refresh|^uploads|LOAD-SECRETS|REDEPLOY|OWN-TERM|FLIP-APPLY|INSTALL-SCRIPTS|DUMP-NOW|FOLLOW-VM' "$LOG"; }

# ---- check: the preconditions
S check; code=$?
[ "$code" = 0 ] && grep -q 'check: every precondition holds' "$T/out" && ! mutated; check "check: all preconditions hold → exit 0, and NOTHING is changed" $?
grep -q 'the new term will be 2 (site vm)' "$T/out" && grep -q 'will need --accept-no-leader-backup' "$T/out"; check "check: names the new epoch (the record's + 1) and says switch needs the backup acknowledgement" $?
grep -q 'FLIP-DRY' "$LOG" && ! grep -q 'FLIP-APPLY' "$LOG"; check "check: asks flip.sh about the new epoch WITHOUT --apply" $?

FAKE_VM_DOWN=1 S check; refused && grep -q 'did not answer over ssh' "$T/err" && ! mutated; check "refuses: the VM does not answer (one attempt, nothing changed)" $?
FAKE_VM_TERM='1|vm' S check; refused && grep -q 'not 0/vm' "$T/err"; check "refuses: the VM's database has led (term 1/vm)" $?
FAKE_VM_TERM='0|pi' S check; refused; check "refuses: the VM's database carries another site's name" $?
FAKE_RECORDS='ns1.reg.ru;epoch=1;site=pi;ts=x|ns2.reg.ru;epoch=1;site=vm;ts=x|' S check; refused && grep -q 'name the home' "$T/err"; check "refuses: the two name servers disagree about the leader" $?
FAKE_RECORDS='ns1.reg.ru;epoch=1;site=pi;ts=x|' S check; refused; check "refuses: only one name server answers" $?
FAKE_RECORDS='' S check; refused; check "refuses: the record cannot be read" $?
FAKE_SITE=vm S check; refused && grep -q 'not answered by the home' "$T/err"; check "refuses: the public name is already the VM's" $?
FAKE_SITE=none S check; refused; check "refuses: nobody answers the public name (that is a promote, not a switch)" $?
FAKE_REPLICA='' S check; refused && grep -q 'not streaming' "$T/err"; check "refuses: no replica on red" $?
FAKE_REPLICA='replica|walreceiver|streaming|99999999' S check; refused && grep -q 'behind' "$T/err"; check "refuses: the replica is far behind" $?
FAKE_GUARD_DEPLOY=0 S check; refused && grep -q 'leader-site guard' "$T/err"; check "refuses: white's deploy.sh has no leader-site guard (autodeploy would resurrect the home stack)" $?
FAKE_GUARD_AUTODEPLOY=0 S check; refused && grep -q 'leader-site guard' "$T/err"; check "refuses: white's autodeploy has no leader-site guard" $?
FAKE_LABELLED='ubuntu-white=vm ' S check; refused && grep -q 'already labelled' "$T/err"; check "refuses: a leader-site label is left from an earlier switch" $?
FAKE_VM_BACKEND='ghcr.io/o/b:stable@sha256:old' S check; refused && grep -q 'same images' "$T/err"; check "refuses: the VM runs another backend image than white (migrations)" $?
FAKE_VM_FRONTEND='ghcr.io/o/f:stable@sha256:old' S check; refused && grep -q 'same images' "$T/err"; check "refuses: another frontend image" $?
FAKE_ENV_KEYS='JWT_SECRET ' S check; refused && grep -q 'lacks:' "$T/err"; check "refuses: white's secrets file lacks keys" $?
FAKE_CERT_DAYS=3 S check; refused && grep -q 'days left' "$T/err"; check "refuses: the VM's certificate is about to expire" $?
FAKE_CERT_DAYS='' S check; refused; check "refuses: the VM's certificate cannot be read" $?
FAKE_SCRIPTS='' S check; refused && grep -q 'not installed on the VM' "$T/err"; check "refuses: the helper scripts are not on the VM" $?
FAKE_FLIP='' S check; refused && grep -q 'no ~/pipe-dns/flip.sh' "$T/err"; check "refuses: white cannot flip DNS" $?
FAKE_FLIP_REFUSES=1 S check; refused && grep -q 'flip.sh refuses epoch 2' "$T/err"; check "refuses: flip.sh itself refuses the epoch" $?
FAKE_RECORDS='ns1.reg.ru;epoch=7;site=pi;ts=x|ns2.reg.ru;epoch=7;site=pi;ts=x|' S check; grep -q 'the new term will be 8' "$T/out"; check "the new epoch is the HIGHEST seen + 1 (record 7 → 8)" $?
S bogus; [ "$?" = 2 ]; check "an unknown mode is usage, exit 2" $?
S switch --bogus; [ "$?" = 2 ]; check "an unknown flag is usage, exit 2" $?

# ---- switch: the gates before anything moves
STDIN="$WORD" S switch; refused && grep -q 'accept-no-leader-backup' "$T/err" && ! mutated; check "switch without --accept-no-leader-backup is refused while the leader's backup does not exist" $?
echo no > "$T/no"; STDIN="$T/no" S switch --accept-no-leader-backup; [ "$?" = 1 ] && grep -q 'cancelled' "$T/out" && ! mutated; check "switch: anything but the word SWITCH-TO-VM cancels, nothing changed" $?
FAKE_BACKUP_READY=1 STDIN="$WORD" S switch; [ "$?" = 0 ] && grep -q 'the VM.s database is dumped daily' "$T/out"; check "switch: with the leader's backup ready (VM dump fresh, red's copy fresh, backup-follow.sh) no acknowledgement is needed" $?
# every part of «ready» is needed
for spec in "FAKE_BACKUP_TIMER=disabled" "FAKE_BACKUP_AGE=30" "FAKE_BACKUP_AGE=" "FAKE_RED_COPY_AGE=40" "FAKE_RED_COPY_AGE=" "FAKE_FOLLOW_SCRIPT="; do
  env FAKE_BACKUP_READY=1 $spec bash -c 'STDIN="'"$WORD"'"; : > "$LOG"; rm -rf "$T/lock" "$T/flipped"; bash "'"$HERE"'/switch-to-vm.sh" switch > "$T/out" 2> "$T/err" < "$STDIN"'
  [ "$?" = 1 ] && grep -q 'accept-no-leader-backup' "$T/err" && ! mutated; check "the leader's backup is NOT ready when $spec → refused without the acknowledgement, nothing changed" $?
done
FAKE_BACKUP_READY=1 FAKE_BACKUP_AGE=30 S check; [ "$?" = 0 ] && grep -q 'leader.s backup is NOT ready' "$T/out"; check "check: a stale VM dump is shown as «not ready» (a warning, not a refusal)" $?

# ---- switch: the whole way
STDIN="$WORD" S switch --accept-no-leader-backup; code=$?
[ "$code" = 0 ] && grep -q 'DONE: the cloud VM leads (epoch 2)' "$T/out"; check "switch: runs to the end" $?
a="$(ord 'white LABEL-ADD')"; b="$(ord 'white SCALE 0')"; c="$(ord '^refresh')"; d="$(ord '^uploads to-vm')"; e="$(ord 'vm INSTALL-SCRIPTS')"; f="$(ord 'vm LOAD-SECRETS')"; g="$(ord 'vm REDEPLOY')"; h="$(ord 'vm OWN-TERM 2')"; i="$(ord 'curl .*--resolve api.bridge.ntlstl.dev:443:')"; j="$(ord 'white FLIP-APPLY')"
[ -n "$a" ] && [ "$a" -lt "$b" ] && [ "$b" -lt "$c" ] && [ "$c" -lt "$d" ] && [ "$d" -lt "$e" ] && [ "$e" -lt "$f" ] && [ "$f" -lt "$g" ] && [ "$g" -lt "$h" ] && [ "$h" -lt "$i" ] && [ "$i" -lt "$j" ]; check "order: label white → white's backend 0 → data → uploads → scripts → secrets → fenced redeploy → the VM's term → proof on the VM's address → DNS" $?
grep -q '^refresh .*PUBLIC_SITE_CHECK=skip' "$LOG"; check "the refresh is called with the public-site check skipped (white is stopped), and only then" $?
grep -q 'white FLIP-APPLY 2 --apply' "$LOG"; check "DNS is flipped with the new epoch, on white" $?
grep -q 'vm SET TELEGRAM_POLLING=true' "$LOG"; check "the Telegram long poll is turned on in the VM's settings" $?
[ "$(ord 'white LABEL-ADD')" -lt "$(ord 'white SCALE 0')" ]; check "white is labelled leader-site=vm BEFORE its backend is stopped (autodeploy cannot race it back)" $?
! grep -q 'LABEL-RM' "$LOG" && ! grep -q 'OWN-TERM 0' "$LOG"; check "a switch that succeeds undoes nothing" $?
grep -q 'the public name is answered by the VM' "$T/out"; check "it waits for the public name to answer from the VM" $?
# ---- the backups follow the leader (only when the leader's backup is ready)
FAKE_BACKUP_READY=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 0 ] && [ -n "$(ord 'vm DUMP-NOW')" ] && [ "$(ord 'white FLIP-APPLY')" -lt "$(ord 'vm DUMP-NOW')" ] && [ "$(ord 'vm DUMP-NOW')" -lt "$(ord 'red FOLLOW-VM')" ] && grep -q "red.s canonical backup copy now comes from the VM" "$T/out"; check "backup ready: AFTER DNS the VM dumps its live database, then red's canonical copy is pointed at the VM (in that order)" $?
grep -q '2. Backups: the VM dumps its (live) database daily' "$T/out" && ! grep -q 'NOT set up' "$T/out"; check "backup ready: the report says the chain follows the VM" $?
FAKE_BACKUP_READY=1 FAKE_FOLLOW_FAIL=1 STDIN="$WORD" S switch; code=$?
[ "$code" = 0 ] && grep -q 'did not switch by itself' "$T/out" && grep -q 'cloud-backup.sh follow vm' "$T/out" && grep -q 'DONE: the cloud VM leads' "$T/out"; check "backup ready but the follow step fails: NOT a failure of the switch (DNS has moved) — says exactly what to run by hand" $?
STDIN="$WORD" S switch --accept-no-leader-backup; ! grep -q 'DUMP-NOW\|FOLLOW-VM' "$LOG" && grep -q 'leader.s dump is NOT set up' "$T/out"; check "backup NOT ready (acknowledged): no dump, no follow — and the report says plainly that the leader's dump is not set up" $?

grep -q 'cloudpg status' "$LOG"; check "it ends with the replica check" $?
for w in 1. 2. 3. 4. 5.; do grep -q "  $w " "$T/out" || echo "missing follow-up $w" >> "$T/err"; done; ! grep -q 'missing follow-up' "$T/err" && grep -q 'STALE database' "$T/out"; check "the final report lists what is NOT done (backups of the leader, bot check, red's old replica, landing, the way back)" $?
FAKE_PUBLIC_STILL_PI=1 STDIN="$WORD" S switch --accept-no-leader-backup; [ "$?" = 0 ] && grep -q 'not yet answered by the VM from here' "$T/out"; check "a public name that still resolves to the home is reported, not treated as a failure (resolver caches)" $?

# ---- secrets: exactly the carried set, never printed
STDIN="$WORD" S switch --accept-no-leader-backup
loaded="$(cat "$T/loaded_stdin")"
for k in JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY EMAILS YANDEX_ID YANDEX_SECRET TELEGRAM_BOT_TOKEN TELEGRAM_CHAT_ID LOOP_GITHUB_TOKEN; do printf '%s\n' "$loaded" | grep -q "^$k=" || echo "not carried: $k" >> "$T/err2"; done
[ ! -s "$T/err2" ]; check "white's sign-in, Telegram, GitHub values and its JWT/encryption keys are carried to the VM" $?
for k in POSTGRES_PASSWORD S3_SECRET_ACCESS_KEY TELEGRAM_PROXY_URL SITE_ID LEADER_ENFORCE APPS_MODE WORKER_BRIDGE_API_KEY GITHUB_PROXY_URL; do printf '%s\n' "$loaded" | grep -q "^$k=" && echo "LEAKED $k" >> "$T/err3"; done
[ ! -s "$T/err3" ]; check "this site's own settings (database password, Garage keys, the vpn-client proxy, SITE_ID, the worker's key) are NOT carried" $?
! grep -qE 'jwt-secret-AAA|refresh-secret-BBB|yandex-secret-CCC|AAH-bot_token-DDD|github_pat_EEE|Zm9vYmFy' "$T/out" "$T/err" "$LOG"; check "no secret value appears in the output or in any command line" $?
# the list in the script and the list deploy-cloud.sh accepts are the same
mine="$(sed -n 's/^CARRY="\(.*\)"$/\1/p' "$HERE/switch-to-vm.sh" | tr ' ' '\n' | sort | tr '\n' ' ')"
theirs="$(awk '/^LEADER_KEYS=\(/{f=1} f{print} /\)$/{if(f){exit}}' "$HERE/../bridge-cloud/deploy-cloud.sh" | tr -d '()' | sed 's/LEADER_KEYS=//' | tr ' ' '\n' | grep -v '^$' | sort | tr '\n' ' ')"
[ -n "$mine" ] && [ "$mine" = "$theirs" ]; check "the keys this script carries are exactly the keys deploy-cloud.sh load-secrets accepts" $?

# ---- failures: before DNS everything goes back
rolled_back() { grep -q 'white LABEL-RM' "$LOG" && grep -q 'white SCALE 1' "$LOG" && grep -q 'back at the home' "$T/out"; }
no_dns() { ! grep -q 'FLIP-APPLY' "$LOG"; }
FAKE_REFRESH_FAIL=1 STDIN="$WORD" S switch --accept-no-leader-backup; code=$?
[ "$code" = 1 ] && grep -q 'stopped at step 2' "$T/err" && rolled_back && no_dns && ! grep -q 'OWN-TERM' "$LOG"; check "step 2 fails (the data): white is unlabelled and its backend returns; the VM's term was never touched; DNS untouched" $?
FAKE_UPLOADS_FAIL=1 STDIN="$WORD" S switch --accept-no-leader-backup; [ "$?" = 1 ] && grep -q 'stopped at step 2' "$T/err" && rolled_back && no_dns; check "the files fail: the same, put back" $?
STDIN="$WORD" S switch --accept-no-leader-backup; [ "$?" = 0 ] && [ "$(ord '^landing to-vm')" -gt "$(ord '^uploads to-vm')" ]; check "the landing volume is copied (to-vm) right after the files" $?
FAKE_LANDING_FAIL=1 STDIN="$WORD" S switch --accept-no-leader-backup; [ "$?" = 0 ] && grep -q 'WARNING: the promo landing' "$T/out" && grep -q 'was NOT copied' "$T/out" && grep -q 'DONE' "$T/out"; check "a landing that fails does NOT stop the switch: a WARNING, and the final report says it was not copied" $?
FAKE_REDEPLOY_FAIL=1 STDIN="$WORD" S switch --accept-no-leader-backup; code=$?
[ "$code" = 1 ] && grep -q 'stopped at step 3' "$T/err" && rolled_back && no_dns && ! grep -q 'OWN-TERM' "$LOG"; check "step 3 fails (the redeploy): put back, and the VM's term (still 0) is left alone" $?
FAKE_LEADER_NEVER=1 STDIN="$WORD" S switch --accept-no-leader-backup; code=$?
[ "$code" = 1 ] && grep -q 'stopped at step 4' "$T/err" && rolled_back && no_dns && grep -q 'vm OWN-TERM 0' "$LOG"; check "step 4 fails (the VM never reports leader): the VM is FENCED AGAIN (term back to 0), white returns, DNS untouched" $?
FAKE_SMOKE_FAIL=1 STDIN="$WORD" S switch --accept-no-leader-backup; code=$?
[ "$code" = 1 ] && grep -q 'stopped at step 4' "$T/err" && rolled_back && no_dns && grep -q 'vm OWN-TERM 0' "$LOG"; check "the proof on the VM's own address fails: fenced again, white back, DNS untouched" $?
FAKE_WHITE_WANTED=2 FAKE_SMOKE_FAIL=1 STDIN="$WORD" S switch --accept-no-leader-backup; grep -q 'white SCALE 2' "$LOG"; check "white's backend comes back to the replica count it had (2), not a guess" $?

FAKE_FLIP_APPLY_FAIL=1 STDIN="$WORD" S switch --accept-no-leader-backup; code=$?
[ "$code" = 1 ] && grep -q 'stopped at step 5' "$T/err" && grep -q 'NO automatic way back' "$T/err" && ! grep -q 'LABEL-RM' "$LOG" && ! grep -q 'OWN-TERM 0' "$LOG" && ! grep -q 'white SCALE 1' "$LOG"; check "step 5 fails (DNS): NOTHING is undone automatically — the record may already name the VM — and it says so" $?

# ---- the lock
mkdir "$T/lock"; : > "$LOG"; bash "$HERE/switch-to-vm.sh" switch --accept-no-leader-backup > "$T/out" 2> "$T/err" < "$WORD"; [ "$?" = 1 ] && grep -q 'another switch holds' "$T/err" && ! mutated; check "two switches at once: the second is refused" $?
rmdir "$T/lock"

# ---- abort
S abort; code=$?
[ "$code" = 0 ] && grep -q 'vm OWN-TERM 0' "$LOG" && grep -q 'white LABEL-RM' "$LOG" && grep -q 'white SCALE 1' "$LOG" && ! grep -q 'FLIP' "$LOG"; check "abort: the VM is fenced, white unlabelled and its backend back, DNS never touched" $?
FAKE_ABORT_RECORDS='ns1.reg.ru\tepoch=2;site=vm;ts=x\nns2.reg.ru\tepoch=2;site=vm;ts=x\n' S abort; refused && grep -q 'already names the VM' "$T/err" && ! grep -q 'LABEL-RM\|OWN-TERM' "$LOG"; check "abort: refuses when the record already names the VM (DNS has moved), changes nothing" $?

# ---- the label removal runs against a docker that behaves like the real one: `docker node update` takes ONE node (found live 2026-12-04: with several
#      ids it failed silently, the script still said «unlabelled» and white kept leader-site=vm after a «rolled back» switch)
LBL="$T/labels"; mkdir -p "$T/lbin"
cat > "$T/lbin/docker" <<'SH'
#!/usr/bin/env bash
# state: $LBL/<node> holds that node's label list; nodes: n1 n2 n3
case "$1 $2" in
  "node ls") printf 'n1\nn2\nn3\n';;
  "node update")
    shift 2; rm_label=""; nodes=()
    while [ $# -gt 0 ]; do case "$1" in --label-rm) rm_label="$2"; shift 2;; *) nodes+=("$1"); shift;; esac; done
    [ "${#nodes[@]}" = 1 ] || { echo "docker: 'docker node update' requires 1 argument" >&2; exit 1; }
    sed -i.bak "/^$rm_label=/d" "$LBL/${nodes[0]}" && rm -f "$LBL/${nodes[0]}.bak";;
  "node inspect") shift 2; fmt=""; while [ $# -gt 0 ]; do case "$1" in --format) fmt="$2"; shift 2;; *) n="$1"; shift;; esac; [ -z "${n:-}" ] || { echo "map[$(tr '\n' ' ' < "$LBL/$n")]"; n=""; }; done;;
esac
SH
chmod +x "$T/lbin/docker"
for script in switch-to-vm.sh switch-to-pi.sh; do
  cmd="$(grep -m1 "label-rm leader-site" "$HERE/$script" | sed "s/^[^']*'//; s/'[^']*\$//")"
  mkdir -p "$LBL"; printf 'leader-site=vm\n' > "$LBL/n1"; : > "$LBL/n2"; printf 'leader-site=vm\nother=x\n' > "$LBL/n3"
  out="$(PATH="$T/lbin:$PATH" LBL="$LBL" bash -c "$cmd" 2>&1)"
  [ "$out" = unlabelled ] && ! grep -q leader-site "$LBL"/n1 "$LBL"/n2 "$LBL"/n3 && grep -q 'other=x' "$LBL/n3"; check "$script: the label comes off every node (one docker call per node), the other labels stay, and «unlabelled» is printed only then" $?
  printf 'leader-site=vm\n' > "$LBL/n1"; : > "$LBL/n2"; : > "$LBL/n3"
  out="$(PATH="$T/lbin:$PATH" LBL="$LBL" bash -c "${cmd//--label-rm/--no-such-flag-}" 2>&1)"
  [ "$out" != unlabelled ]; check "$script: when the label could not be removed «unlabelled» is NOT printed (the script then tells you to do it by hand)" $?
done

# ---- a flaky path to the hosts (a VPN on the Mac drops new ssh connections at the banner): the shared connection is opened with retries
rm -f "$T/warm"; FAKE_WARM_FAILS=2 S check; code=$?
[ "$code" = 0 ] && grep -q 'the connection failed — again in 10 s, 2/6' "$T/out" && grep -q 'check: every precondition holds' "$T/out"; check "two refused connections are retried (6 tries), then the check goes on" $?
rm -f "$T/warm"; FAKE_WARM_FAILS=99 S check; refused && grep -q '6 attempts' "$T/err" && ! mutated; check "a host that never answers is refused after 6 tries, nothing changed" $?
[ -f "$T/shared" ]; check "every ssh call asks for the shared connection (ControlMaster=auto), so one banner exchange per host serves the whole run" $?

echo; echo "$NPASS passed, $NFAIL failed"; [ "$NFAIL" = 0 ]
