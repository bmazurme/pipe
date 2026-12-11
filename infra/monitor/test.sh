#!/usr/bin/env bash
#
# Tests for monitor-lib.sh, resource-check.sh, primary-watch.sh, promote-offer.sh and install.sh with fake commands — nothing is touched:
#   docker run --rm -v "$PWD/../..":/r debian:bookworm-slim bash /r/infra/monitor/test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
PASS=0; FAILED=0; BIN="$T/bin"; FIX="$T/fix"; mkdir -p "$BIN" "$FIX"; export PATH="$BIN:$PATH" FIX
check() { if [ "$2" -eq 0 ]; then PASS=$((PASS + 1)); echo "ok   $1"; else FAILED=$((FAILED + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" 2>/dev/null | head -12; fi; }

export STATE_DIR="$T/state" NOTIFY_CMD="$BIN/notify"
cat > "$BIN/notify" <<'SH'
#!/usr/bin/env bash
printf '%s\n--\n' "$1" >> "$FIX/sent"
printf '%s\n' "${NOTIFY_URGENT:-0}" >> "$FIX/urgency"
SH
chmod +x "$BIN/notify"
sent() { grep -c '^--$' "$FIX/sent" 2>/dev/null || echo 0; }
# the last message that was sent (everything before the final «--» separator), as text
all_say_todo() { awk '/^--$/{n++; if(!ok) bad++; ok=0; next} /ЧТО СДЕЛАТЬ/{ok=1} END{exit (n>0 && bad==0)?0:1}' "$FIX/sent"; }
last_msg() { awk '/^--$/{last=buf; buf=""; next} {buf=buf $0 "\n"} END{printf "%s", last}' "$FIX/sent"; }
reset() { rm -rf "$FIX"/* "$STATE_DIR"; }

# ---------------------------------------------------------------- monitor-lib: the alert state machine
# shellcheck source=monitor-lib.sh
. "$HERE/monitor-lib.sh"
reset; CONFIRM_RUNS=2
transition x 1 "P" "R"; [ "$(sent)" = 0 ]; check "lib: the first bad run is not yet an alert (needs 2 in a row)" $?
transition x 1 "P" "R"; [ "$(sent)" = 1 ] && grep -q '^P$' "$FIX/sent"; check "lib: the second bad run in a row alerts once" $?
transition x 1 "P" "R"; transition x 1 "P" "R"; [ "$(sent)" = 1 ]; check "lib: a continuing problem does not repeat before REPEAT_SECONDS" $?
printf '2 %s\n' "$(( $(date +%s) - 7 * 3600 ))" > "$STATE_DIR/x"; transition x 1 "P" "R"; [ "$(sent)" = 2 ]; check "lib: …but reminds after REPEAT_SECONDS (6 h)" $?
transition x 0 "P" "R"; [ "$(sent)" = 3 ] && tail -2 "$FIX/sent" | head -1 | grep -q '^R$'; check "lib: recovery is announced" $?
transition x 0 "P" "R"; [ "$(sent)" = 3 ]; check "lib: an OK run after recovery says nothing" $?
reset; transition y 1 "P" "R"; transition y 0 "P" "R"; transition y 1 "P" "R"; [ "$(sent)" = 0 ]; check "lib: a flapping value (bad, ok, bad) never reaches the threshold" $?

# urgent: the 5th argument reaches the notifier as NOTIFY_URGENT=1 for the problem AND for its recovery; without it nothing is urgent
reset; CONFIRM_RUNS=1
transition u 1 "P" "R" urgent; transition u 0 "P" "R" urgent
[ "$(sent)" = 2 ] && [ "$(sort -u "$FIX/urgency" | tr -d '\n')" = 1 ]; check "lib: an urgent transition sends the problem and the recovery with NOTIFY_URGENT=1" $?
reset; transition n 1 "P" "R"; transition n 0 "P" "R"
[ "$(sent)" = 2 ] && [ "$(sort -u "$FIX/urgency" | tr -d '\n')" = 0 ]; check "lib: an ordinary transition is not urgent (the quiet hours apply)" $?
CONFIRM_RUNS=2

# ---------------------------------------------------------------- resource-check
LOAD="$T/loadavg"; MEM="$T/meminfo"; TH="$T/temp"
cat > "$BIN/nproc" <<'SH'
#!/usr/bin/env bash
echo 4
SH
cat > "$BIN/df" <<'SH'
#!/usr/bin/env bash
printf 'Use%%\n %s%%\n' "$(cat "$FIX/disk")"
SH
cat > "$BIN/vcgencmd" <<'SH'
#!/usr/bin/env bash
echo "throttled=0x$(cat "$FIX/throttled")"
SH
cat > "$BIN/docker" <<'SH'
#!/usr/bin/env bash
cat "$FIX/swarm"
SH
chmod +x "$BIN"/*
healthy() { echo "0.05 0.05 0.05 1/100 1" > "$LOAD"; printf 'MemTotal: 8000000 kB\nMemAvailable: 7000000 kB\n' > "$MEM"; echo 48000 > "$TH"; echo 12 > "$FIX/disk"; echo 0 > "$FIX/throttled"; echo active > "$FIX/swarm"; }
rc() { LOADAVG_FILE="$LOAD" MEMINFO_FILE="$MEM" THERMAL_FILE="$TH" CONFIRM_RUNS=1 "$HERE/resource-check.sh" > "$T/out" 2>&1; }

reset; healthy; rc; c=$?; [ $c -eq 0 ] && [ "$(sent)" = 0 ] && grep -q '^ok:' "$T/out"; check "resource: a healthy board says nothing" $?
reset; healthy; echo "3.0 3.0 3.0 1/100 1" > "$LOAD"; rc; grep -q 'нагрузка CPU' "$FIX/sent"; check "resource: sustained load (15 min avg 0.75/core) alerts" $?
reset; healthy; echo "9.0 0.1 0.1 1/100 1" > "$LOAD"; rc; [ "$(sent)" = 0 ]; check "resource: a short spike (1 min) does not" $?
reset; healthy; printf 'MemTotal: 8000000 kB\nMemAvailable: 1000000 kB\n' > "$MEM"; rc; grep -q 'свободной памяти' "$FIX/sent"; check "resource: memory below 25 % available alerts" $?
reset; healthy; echo 91 > "$FIX/disk"; rc; grep -q 'диск заполнен' "$FIX/sent"; check "resource: a disk over 80 % alerts" $?
reset; healthy; echo 78000 > "$TH"; rc; grep -q '78°C' "$FIX/sent"; check "resource: 78 °C alerts" $?
reset; healthy; echo 1 > "$FIX/throttled"; rc; grep -q 'питания/частоты' "$FIX/sent"; check "resource: under-voltage right now alerts" $?
reset; healthy; echo 50000 > "$FIX/throttled"; rc; [ "$(sent)" = 0 ]; check "resource: throttling that happened earlier (sticky bits above 0xF) does not" $?
reset; healthy; echo error > "$FIX/swarm"; rc; grep -q 'не в Swarm' "$FIX/sent"; check "resource: Swarm in error alerts" $?
reset; healthy; echo 91 > "$FIX/disk"; rc; healthy; rc; grep -q 'места на диске достаточно' "$FIX/sent"; check "resource: …and its recovery is announced" $?

# the owner's rule of 2026-12-11: EVERY message says what to do («ЧТО СДЕЛАТЬ»), also when the answer is «nothing»
for_each_resource_problem() {
  reset; healthy; echo "3.0 3.0 3.0 1/100 1" > "$LOAD"; rc; healthy; rc
  healthy; printf 'MemTotal: 8000000 kB\nMemAvailable: 1000000 kB\n' > "$MEM"; rc; healthy; rc
  healthy; echo 91 > "$FIX/disk"; rc; healthy; rc
  healthy; echo 78000 > "$TH"; rc; healthy; rc
  healthy; echo error > "$FIX/swarm"; rc; healthy; rc
}
for_each_resource_problem; [ "$(sent)" = 10 ] && all_say_todo; check "resource: all 5 problems and all 5 recoveries (10 messages) carry «ЧТО СДЕЛАТЬ»" $?

# the same rule, as a count, for the scripts whose messages are not run here: every `notify "…"` call in them has a «ЧТО СДЕЛАТЬ» block in its text
for f in failover/switch-to-pi failover/switch-to-vm failover/failover-red failover/promote-pi-red; do
  calls="$(grep -oE '(^|[^-/a-zA-Z_])notify "' "$HERE/../$f.sh" | wc -l | tr -d ' ')"; todo="$(grep -c 'ЧТО СДЕЛАТЬ' "$HERE/../$f.sh")"
  echo "$calls calls, $todo blocks" > "$T/out"; [ "$calls" -gt 0 ] && [ "$todo" -ge "$calls" ]; check "$f.sh: all $calls notify calls carry «ЧТО СДЕЛАТЬ» ($todo blocks)" $?
done

# ---------------------------------------------------------------- primary-watch
cat > "$BIN/ping" <<'SH'
#!/usr/bin/env bash
ip="${@: -1}"; [ ! -f "$FIX/down-$ip" ]
SH
cat > "$BIN/curl" <<'SH'
#!/usr/bin/env bash
# ntfy: the topic arrives as a curl config on stdin (-K -), never as an argument
case " $* " in *" -K - "*)
  cfg="$(cat)"; nurl="$(printf '%s' "$cfg" | sed -n 's/^url = "\(.*\)"$/\1/p')"
  echo "ARGS: $*" >> "$FIX/ntfy-args"
  [ -f "$FIX/ntfy-down" ] && exit 22
  printf '%s | %s\n' "$nurl" "$*" >> "$FIX/ntfy.log"; exit 0;;
esac
url="${@: -1}"
case "$url" in
  https://api.github.com/*) echo "$url" >> "$FIX/gh-calls"; [ -f "$FIX/gh-down" ] && exit 22; cat "$FIX/gh-comments" 2>/dev/null || echo '[]'; exit 0;;
  https://api.bridge.ntlstl.dev/api/v1/health/leader) [ -f "$FIX/vm-down" ] && { printf '000'; exit 0; }; printf '%s' "$(cat "$FIX/vm-leader-code" 2>/dev/null || echo 200)"; exit 0;;
  https://api.bridge.ntlstl.dev/api/v1/health) [ -f "$FIX/vm-down" ] && exit 7; [ -f "$FIX/vm-nodb" ] && { echo '{"status":"error","database":false}'; exit 0; }
    echo '{"status":"ok","database":true,"pendingMigrations":false}'; exit 0;;
esac
ip="${url#http://}"; ip="${ip%%:*}"
[ -f "$FIX/nohealth-$ip" ] && exit 22
echo '{"status":"ok","database":true,"pendingMigrations":false}'
SH
cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
echo 97
SH
cat > "$BIN/hostname" <<'SH'
#!/usr/bin/env bash
echo ubuntu-blue
SH
cat > "$BIN/docker" <<'SH'
#!/usr/bin/env bash
# docker node ls -q / docker node inspect <id> --format <fmt>; docker run … = promote-offer's getUpdates through the proxy
case "$*" in
  run\ *) echo "docker $*" >> "$FIX/docker-run"; [ -f "$FIX/tg-down" ] && exit 1; cat "$FIX/tg-updates" 2>/dev/null || echo '{"ok":true,"result":[]}'; exit 0;;
  "node ls -q") [ -f "$FIX/no-swarm" ] && exit 1; echo n1; echo n2;;
  *"inspect n1"*"leader-site"*) cat "$FIX/leader-site-n1" 2>/dev/null;;
  *"inspect n2"*"leader-site"*) cat "$FIX/leader-site-n2" 2>/dev/null;;
  *"inspect n1"*"bridge-primary"*) cat "$FIX/primary-label-n1";;
  *"inspect n2"*"bridge-primary"*) cat "$FIX/primary-label-n2";;
  *"inspect n1"*"Hostname"*) echo ubuntu-white;;
  *"inspect n2"*"Hostname"*) echo ubuntu-red;;
  *"inspect n1"*"Status.Addr"*) echo 192.168.50.11;;
  *"inspect n2"*"Status.Addr"*) echo 192.168.50.12;;
  *"inspect n1"*failover*) cat "$FIX/failover-n1";;
  *"inspect n2"*failover*) cat "$FIX/failover-n2";;
esac
SH
chmod +x "$BIN"/*
pw_reset() { reset; echo true > "$FIX/primary-label-n1"; : > "$FIX/primary-label-n2"; : > "$FIX/failover-n1"; : > "$FIX/failover-n2"; }
pw() { CONFIRM_RUNS=3 "$HERE/primary-watch.sh" > "$T/out" 2>&1; }

pw_reset; pw; [ "$(sent)" = 0 ] && grep -q '^ok: ubuntu-white' "$T/out"; check "watch: a healthy primary says nothing" $?
pw_reset; touch "$FIX/down-192.168.50.11" "$FIX/nohealth-192.168.50.11"; pw; pw; [ "$(sent)" = 0 ]; check "watch: two bad minutes are not enough (needs 3 in a row)" $?
pw; [ "$(sent)" = 1 ]; check "watch: the third bad minute alerts once" $?
grep -q 'не отвечает (ни ping, ни API)' "$FIX/sent" && grep -q 'failover.sh --dry-run' "$FIX/sent" && grep -q '97 с назад' "$FIX/sent"; check "watch: the message says what it saw, the replica's age and the command to switch" $?
rm -f "$FIX/down-192.168.50.11" "$FIX/nohealth-192.168.50.11"; pw; [ "$(sent)" = 2 ] && last_msg | grep -q 'снова отвечает'; check "watch: the primary coming back is announced" $?
pw_reset; touch "$FIX/nohealth-192.168.50.11"; pw; pw; pw; grep -q 'отвечает на ping, но API/база не здоровы' "$FIX/sent"; check "watch: a board that pings but whose API is sick is told apart from a dead one" $?
pw_reset; touch "$FIX/down-192.168.50.11" "$FIX/nohealth-192.168.50.11" "$FIX/down-192.168.50.1" "$FIX/down-192.168.50.12" "$FIX/down-192.168.50.14"; pw; pw; pw; [ "$(sent)" = 0 ] && grep -q 'cannot reach' "$T/out"; check "watch: when THIS board is cut off (no gateway, no peers) it judges nothing — no false alarm" $?
pw_reset; echo true > "$FIX/failover-n1"; : > "$FIX/primary-label-n1"; echo true > "$FIX/primary-label-n2"; echo true > "$FIX/failover-n2"; touch "$FIX/down-192.168.50.12" "$FIX/nohealth-192.168.50.12"; pw; pw; pw; grep -q 'после переключения' "$FIX/sent" && ! grep -q 'failover.sh --dry-run' "$FIX/sent"; check "watch: after a failover (primary = red) it does not suggest failing over again" $?
pw_reset; touch "$FIX/no-swarm" "$FIX/down-192.168.50.11" "$FIX/nohealth-192.168.50.11"; pw; pw; pw; grep -q '192.168.50.11' "$FIX/sent"; check "watch: when the Swarm cannot say who is primary, it falls back to white's address" $?

pw_reset; touch "$FIX/down-192.168.50.11" "$FIX/nohealth-192.168.50.11"; pw; pw; pw; rm -f "$FIX/down-192.168.50.11" "$FIX/nohealth-192.168.50.11"; pw; [ "$(sent)" = 2 ] && all_say_todo; check "watch: «the primary is down» and «is back» both say what to do" $?
pw_reset; echo true > "$FIX/failover-n1"; : > "$FIX/primary-label-n1"; echo true > "$FIX/primary-label-n2"; echo true > "$FIX/failover-n2"; touch "$FIX/down-192.168.50.12" "$FIX/nohealth-192.168.50.12"; pw; pw; pw; all_say_todo; check "watch: the message after a failover says what to do too" $?

# ---- the VM leads: white's node is labelled leader-site=vm, its API is down ON PURPOSE
vm_reset() { pw_reset; echo vm > "$FIX/leader-site-n1"; touch "$FIX/down-192.168.50.11" "$FIX/nohealth-192.168.50.11"; }
vm_reset; pw; pw; pw; pw; [ "$(sent)" = 0 ] && grep -q '^ok: the VM' "$T/out"; check "VM leads: white's API being down is NOT an alert (it is a standby on purpose), a healthy VM says nothing" $?
vm_reset; pw; ! grep -q 'ubuntu-white' "$T/out"; check "VM leads: the home board is not judged at all" $?
vm_reset; touch "$FIX/vm-down"; pw; pw; [ "$(sent)" = 0 ]; check "VM leads: two bad minutes are not enough" $?
pw; [ "$(sent)" = 1 ] && grep -q 'Лидер — облачная VM (89.169.132.49): облачная VM не отвечает' "$FIX/sent"; check "VM leads: three bad minutes alert once: the LEADER (the VM) is down" $?
grep -q 'promote-pi.sh --dry-run' "$FIX/sent" && grep -q 'PROMOTE-PI' "$FIX/sent" && grep -q '97 с назад' "$FIX/sent" && ! grep -q 'failover.sh' "$FIX/sent"; check "VM leads: the advice is promote-pi.sh (never failover.sh next to a live leader), with the age of the VM's replica on red" $?
rm -f "$FIX/vm-down"; pw; [ "$(sent)" = 2 ] && last_msg | grep -q 'Облачная VM снова лидер'; check "VM leads: the VM coming back is announced" $?
vm_reset; touch "$FIX/vm-nodb"; pw; pw; pw; grep -q 'база не здорова' "$FIX/sent"; check "VM leads: an API that answers but has no database is told apart from a dead VM" $?
vm_reset; echo 503 > "$FIX/vm-leader-code"; pw; pw; pw; grep -q 'НЕ ЛИДЕР НИ ОДИН САЙТ' "$FIX/sent"; check "VM leads: a VM that answers but says 503 on /health/leader means NOBODY leads — said so, loudly" $?
vm_reset; touch "$FIX/down-192.168.50.1" "$FIX/down-192.168.50.12" "$FIX/down-192.168.50.14" "$FIX/vm-down"; pw; pw; pw; [ "$(sent)" = 0 ] && grep -q 'cannot reach' "$T/out"; check "VM leads: when THIS board is cut off nothing is said about the VM either" $?
# the label says pi (or nothing): exactly the old behaviour, and an old «VM is down» alert is closed
vm_reset; touch "$FIX/vm-down"; pw; pw; pw; echo pi > "$FIX/leader-site-n1"; rm -f "$FIX/down-192.168.50.11" "$FIX/nohealth-192.168.50.11"; pw; [ "$(sent)" = 2 ] && last_msg | grep -q 'Лидером снова стал дом'; check "back home (label gone): the open «VM is down» alert is closed with one message, and white is judged as the primary again" $?
vm_reset; touch "$FIX/vm-down"; pw; pw; pw; rm -f "$FIX/vm-down"; pw; [ "$(sent)" = 2 ] && all_say_todo; check "VM leads: «the VM is down» and «is back» both say what to do" $?
vm_reset; touch "$FIX/vm-down"; pw; pw; pw; echo pi > "$FIX/leader-site-n1"; rm -f "$FIX/down-192.168.50.11" "$FIX/nohealth-192.168.50.11"; pw; [ "$(sent)" = 2 ] && all_say_todo; check "VM leads: «the VM is down» and «home leads again» both say what to do" $?
vm_reset; : > "$FIX/leader-site-n1"; pw; pw; pw; grep -q 'не отвечает (ни ping, ни API)' "$FIX/sent"; check "an empty leader-site label is the ordinary primary watch (white down → the old alert)" $?
vm_reset; touch "$FIX/vm-down"; pw; pw; pw; rm -f "$FIX/vm-down"; pw
[ "$(sent)" = 2 ] && [ "$(sort -u "$FIX/urgency" | tr -d '\n')" = 1 ]; check "VM leads: «the leader is down» and «the leader is back» are URGENT (they must get through the quiet hours)" $?
vm_reset; : > "$FIX/leader-site-n1"; pw; pw; pw; [ "$(sort -u "$FIX/urgency" | tr -d '\n')" = 1 ]; check "home leads: «the primary board is down» is URGENT too" $?
vm_reset; pw; pw; pw; pw; [ "$(sent)" = 0 ] && [ ! -s "$FIX/urgency" ]; check "a healthy leader sends nothing at all, urgent or not" $?
vm_reset; : > "$FIX/leader-site-n1"; pw; [ "$(sent)" = 0 ]; check "no label and no earlier VM alert: the «closed» message is NOT sent for nothing" $?

# ---------------------------------------------------------------- promote-offer (stage B)
cat > "$BIN/timeout" <<'SH'
#!/usr/bin/env bash
shift; exec "$@"
SH
cat > "$T/fake-promote" <<'SH'
#!/usr/bin/env bash
echo "promote $* SECRETS_FROM=${SECRETS_FROM:-} CONFIRMED=${PROMOTE_CONFIRMED:-} BY=${PROMOTE_CONFIRMED_BY:-}" >> "$FIX/promote-calls"
if [ "${1:-}" = --dry-run ]; then
  [ -f "$FIX/promote-refuse" ] && { printf 'REFUSED: the VM is not gone:\n  - the VM'"'"'s ssh server answers (ssh-keyscan got its host key)\n' >&2; exit 1; }
  echo "the replica on red is a standby; its last replayed transaction is 42s old; the WAL receiver says «streaming»."
  echo "epochs seen: the replica's own term 2, the leader record 2; the new term will be 3 (site pi)."
  exit 0
fi
[ -f "$FIX/promote-fail" ] && { echo "line one"; echo "REFUSED: red does not answer over ssh"; exit 1; }
echo "DONE: the home leads, epoch 3. Left:"
SH
chmod +x "$BIN/timeout" "$T/fake-promote"
printf 'TELEGRAM_BOT_TOKEN=123:abc\nTELEGRAM_CHAT_ID=111\n' > "$T/notify.env"
printf 'OWNER_GITHUB=bmazurme\n' > "$T/offer.env"
po() { PROMOTE_CMD="$T/fake-promote" PROMOTE_OFFER_ENV="$T/offer.env" NOTIFY_ENV_FILE="$T/notify.env" "$HERE/promote-offer.sh" "$@" > "$T/out" 2>&1; }
since() { cat "$STATE_DIR/promote-offer/offer"; }
calls() { local n; n="$(grep -c -- "${1:-.}" "$FIX/promote-calls" 2>/dev/null)"; echo "${n:-0}"; }
tg() { # chat-id chat-type from-id text seconds-after-the-offer
  python3 -c 'import json,sys; print(json.dumps({"ok":True,"result":[{"update_id":1,"message":{"date":int(sys.argv[5]),"chat":{"id":int(sys.argv[1]),"type":sys.argv[2]},"from":{"id":int(sys.argv[3])},"text":sys.argv[4]}}]}))' "$1" "$2" "$3" "$4" "$(( $(since) + $5 ))" > "$FIX/tg-updates"; }
gh() { # login body seconds-after-the-offer
  python3 -c 'import json,sys,time; print(json.dumps([{"user":{"login":sys.argv[1]},"body":sys.argv[2],"created_at":time.strftime("%Y-%m-%dT%H:%M:%SZ",time.gmtime(int(sys.argv[3]))),"html_url":"https://github.com/x/1#c"}]))' "$1" "$2" "$(( $(since) + $3 ))" > "$FIX/gh-comments"; }
offered() { reset; po 1; }

offered; [ "$(sent)" = 1 ] && grep -q 'Предлагаю переключить лидера на дом (эпоха 3)' "$FIX/sent" && grep -q 'отстаёт на 42 с' "$FIX/sent" && [ -f "$STATE_DIR/promote-offer/offer" ]
check "offer: the VM gone and promote-pi's dry run passing → ONE offer, with the new epoch and the replica's lag" $?
grep -q -- '--dry-run SECRETS_FROM=white' "$FIX/promote-calls" && [ "$(sort -u "$FIX/urgency" | tr -d '\n')" = 1 ]; check "offer: judged by promote-pi --dry-run with the secrets from white, sent URGENT (through the quiet hours)" $?
grep -q 'PROMOTE-PI' "$FIX/sent" && grep -q 'комментарием PROMOTE-PI от bmazurme в любой issue bmazurme/pipe' "$FIX/sent"; check "offer: says the word and BOTH ways to send it (the bot, a GitHub comment)" $?
po 1; [ "$(sent)" = 1 ] && [ "$(calls 'CONFIRMED=PROMOTE-PI')" = 0 ] && [ "$(calls dry-run)" = 1 ] && grep -q 'no confirmation yet' "$T/out"; check "offer: no answer → nothing happens, nothing repeated, the dry run is not re-run every minute" $?
offered; tg 111 private 111 'PROMOTE-PI' -30; po 1; [ "$(calls 'CONFIRMED=PROMOTE-PI')" = 0 ]; check "offer: a PROMOTE-PI sent BEFORE the offer does not count" $?
offered; tg 222 private 222 'PROMOTE-PI' 5; po 1; [ "$(calls 'CONFIRMED=PROMOTE-PI')" = 0 ]; check "offer: PROMOTE-PI from another chat does not count" $?
offered; tg 111 private 111 'да' 5; po 1; [ "$(calls 'CONFIRMED=PROMOTE-PI')" = 0 ]; check "offer: any other text («да») does not count" $?
offered; tg 111 private 111 ' promote-pi ' 5; po 1
[ "$(calls 'SECRETS_FROM=white CONFIRMED=PROMOTE-PI BY=Telegram')" = 1 ] && ! grep 'CONFIRMED=PROMOTE-PI' "$FIX/promote-calls" | grep -q -- --dry-run; check "offer: PROMOTE-PI in the bot's private chat after the offer → promote-pi runs for real, secrets from white, confirmed by Telegram" $?
grep -q 'подтверждено (Telegram' "$FIX/sent" && grep -q 'Дом стал лидером: DONE: the home leads, epoch 3' "$FIX/sent" && ls "$STATE_DIR/promote-offer/"promote-*.log >/dev/null; check "offer: says it started and that the home leads; the run's log is kept" $?
po 1; [ "$(calls 'CONFIRMED=PROMOTE-PI')" = 1 ] && grep -q 'already attempted' "$T/out"; check "offer: ONE attempt per outage — nothing more afterwards" $?
printf 'TELEGRAM_BOT_TOKEN=123:abc\nTELEGRAM_CHAT_ID=-500\n' > "$T/notify.env"
offered; tg -500 group 111 'PROMOTE-PI' 5; po 1; [ "$(calls 'CONFIRMED=PROMOTE-PI')" = 0 ]; check "offer: in a group chat a PROMOTE-PI does not count without OWNER_TELEGRAM_ID" $?
offered; tg -500 group 777 'PROMOTE-PI' 5; printf 'OWNER_GITHUB=bmazurme\nOWNER_TELEGRAM_ID=777\n' > "$T/offer.env"; po 1; [ "$(calls 'BY=Telegram')" = 1 ]; check "offer: …and does with the sender being OWNER_TELEGRAM_ID" $?
offered; tg -500 group 778 'PROMOTE-PI' 5; po 1; [ "$(calls 'CONFIRMED=PROMOTE-PI')" = 0 ]; check "offer: …but not from another member of that group" $?
printf 'OWNER_GITHUB=bmazurme\n' > "$T/offer.env"; printf 'TELEGRAM_BOT_TOKEN=123:abc\nTELEGRAM_CHAT_ID=111\n' > "$T/notify.env"
offered; touch "$FIX/tg-down"; gh bmazurme 'PROMOTE-PI' 10; po 1; [ "$(calls 'BY=GitHub bmazurme')" = 1 ] && grep -q 'issues/comments?since=' "$FIX/gh-calls"; check "offer: Telegram unreachable → a GitHub comment PROMOTE-PI by OWNER_GITHUB confirms (the second way)" $?
offered; touch "$FIX/tg-down"; gh someone-else 'PROMOTE-PI' 10; po 1; [ "$(calls 'CONFIRMED=PROMOTE-PI')" = 0 ]; check "offer: a GitHub comment by anyone else does not count" $?
offered; touch "$FIX/tg-down"; gh BMazurMe 'PROMOTE-PI' -60; po 1; [ "$(calls 'CONFIRMED=PROMOTE-PI')" = 0 ]; check "offer: a GitHub comment older than the offer does not count" $?
offered; touch "$FIX/tg-down"; po 1; po 1; po 1; [ "$(wc -l < "$FIX/gh-calls" | tr -d ' ')" = 1 ]; check "offer: GitHub is asked at most every GITHUB_EVERY seconds (the anonymous limit is 60/hour)" $?
offered; printf 'OWNER_GITHUB=\n' > "$T/offer.env"; touch "$FIX/tg-down"; po 1; [ ! -f "$FIX/gh-calls" ]; check "offer: no OWNER_GITHUB → GitHub is never asked (Telegram only)" $?
printf 'OWNER_GITHUB=bmazurme\n' > "$T/offer.env"
offered; touch "$FIX/promote-fail"; tg 111 private 111 'PROMOTE-PI' 5; po 1; po 1
grep -q 'остановилось (код 1)' "$FIX/sent" && grep -q 'red does not answer' "$FIX/sent" && grep -q 'продолжит с места остановки' "$FIX/sent" && [ "$(calls 'CONFIRMED=PROMOTE-PI')" = 1 ]; check "offer: a failed switch is reported with its last lines and the command to finish by hand — and NOT retried" $?
reset; touch "$FIX/promote-refuse"; po 1; [ "$(sent)" = 1 ] && grep -q 'НЕ предлагаю' "$FIX/sent" && grep -q 'ssh server answers' "$FIX/sent" && [ ! -f "$STATE_DIR/promote-offer/offer" ]; check "offer: promote-pi's checks refuse → no offer; the reason is said once" $?
po 1; [ "$(calls dry-run)" = 1 ]; check "offer: a refusal is re-checked later, not every minute" $?
REFUSED_RECHECK=0 po 1; [ "$(calls dry-run)" = 2 ] && [ "$(sent)" = 1 ]; check "offer: …and when re-checked and still refused, it is not said again" $?
rm -f "$FIX/promote-refuse"; REFUSED_RECHECK=0 po 1; [ "$(sent)" = 2 ] && grep -q 'Предлагаю' "$FIX/sent"; check "offer: once the checks pass the offer follows" $?
offered; OFFER_TTL=0 po 1; [ "$(sent)" = 2 ] && [ "$(calls dry-run)" = 2 ]; check "offer: an offer left unanswered for OFFER_TTL is made again (checks re-run)" $?
offered; po 0; [ "$(sent)" = 2 ] && grep -q 'предложение переключить лидера на дом снято' "$FIX/sent" && [ ! -f "$STATE_DIR/promote-offer/offer" ]; check "offer: the VM answering again withdraws the offer, and says so" $?
reset; po 0; [ "$(sent)" = 0 ]; check "offer: nothing open → «answers again» says nothing" $?
offered; po reset; [ "$(sent)" = 1 ] && [ -z "$(ls "$STATE_DIR/promote-offer")" ]; check "offer: reset (the home leads) forgets everything silently" $?
po 2; [ "$?" = 2 ]; check "offer: an unknown argument is refused" $?

# ---- the drill's findings (2026-12-11): no HOME under systemd, a refusal re-checked every minute with its reasons in the journal, an instruction in every message
offered; grep -q 'ЧТО СДЕЛАТЬ' "$FIX/sent" && grep -q 'ничего не отвечайте — предложение само погаснет' "$FIX/sent" && grep -q 'Переключить на дом: ответьте боту' "$FIX/sent"; check "offer message: says what to do to switch AND what to do (nothing) to not switch" $?
offered; po 0; grep -q 'ЧТО СДЕЛАТЬ: ничего' "$FIX/sent"; check "withdrawal message: says what to do (nothing)" $?
offered; tg 111 private 111 'PROMOTE-PI' 5; po 1; grep -q 'ЧТО СДЕЛАТЬ: ничего, дождитесь' "$FIX/sent" && grep -q 'ЧТО СДЕЛАТЬ:' "$FIX/sent" && grep -q 'failback-vm.sh' "$FIX/sent" && grep -q 'НЕ запускайте' "$FIX/sent"; check "start and success messages: what to do (wait; check the site; do NOT start the VM; failback-vm.sh)" $?
offered; touch "$FIX/promote-fail"; tg 111 private 111 'PROMOTE-PI' 5; po 1; grep -q 'ЧТО СДЕЛАТЬ (сайт может быть недоступен' "$FIX/sent" && grep -q 'sudo env HOME=/root SECRETS_FROM=white PROMOTE_CONFIRMED=PROMOTE-PI /usr/local/lib/pipe-monitor/promote-pi.sh' "$FIX/sent" && grep -q 'AGE_IDENTITY=<ваш ключ age> infra/failover/promote-pi.sh' "$FIX/sent"; check "failure message: the exact commands to continue (from blue, from the Mac) and where the log is" $?
reset; touch "$FIX/promote-refuse"; po 1; grep -q 'ЧТО СДЕЛАТЬ: если VM работает' "$FIX/sent" && grep -q 'refused (promote-pi.sh exit 1): .*ssh server answers' "$T/out"; check "refusal: an instruction in the message, and the reasons in the journal (stdout)" $?
REFUSED_RECHECK=60 po 1; [ "$(calls dry-run)" = 1 ]; check "refusal: not re-checked within the minute…" $?
printf '%s\n' "$(( $(date +%s) - 61 ))" > "$STATE_DIR/promote-offer/refused"; po 1; [ "$(calls dry-run)" = 2 ] && grep -q 'refused (promote-pi.sh exit 1)' "$T/out" && [ "$(sent)" = 1 ]; check "refusal: …but is after a minute (was 5), every refusal in the journal, the message only once" $?
rm -f "$FIX/promote-refuse"; reset; ( unset HOME; PROMOTE_CMD="$T/fake-promote" PROMOTE_OFFER_ENV="$T/offer.env" NOTIFY_ENV_FILE="$T/notify.env" "$HERE/promote-offer.sh" 1 > "$T/out" 2>&1 ); [ "$?" = 0 ] && grep -q 'offered' "$T/out"; check "offer: runs with NO HOME (the watch is a systemd service)" $?

# ---- the second channel: ntfy (needs neither the home VPN nor the VM)
NTFY=https://ntfy.sh/secret-topic-abc123
offered_n() { reset; printf 'OWNER_GITHUB=bmazurme\nNTFY_URL=%s\nCONFIRM_URL=https://github.com/bmazurme/pipe/issues/7\n' "$NTFY" > "$T/offer.env"; po 1; }
offered_n; [ -f "$FIX/ntfy.log" ] && grep -q "^$NTFY | " "$FIX/ntfy.log" && grep -q 'Priority: urgent' "$FIX/ntfy.log" && grep -q -- '-d 🟠 Предлагаю' "$FIX/ntfy.log"; check "ntfy: the offer also goes to the ntfy topic, urgent" $?
grep -q 'Click: https://github.com/bmazurme/pipe/issues/7' "$FIX/ntfy.log" && grep -q '(удобно здесь: https://github.com/bmazurme/pipe/issues/7)' "$FIX/sent"; check "ntfy: tapping the push opens the standing issue, and the link is in the text too" $?
! grep -q 'secret-topic-abc123' "$FIX/ntfy-args"; check "ntfy: the secret topic is never on a command line (stdin config)" $?
tg 111 private 111 'PROMOTE-PI' 5; po 1; grep -q 'Переключение лидера на дом подтверждено\|подтверждено (Telegram' "$FIX/ntfy.log" && grep -q 'Дом стал лидером' "$FIX/ntfy.log"; check "ntfy: the start and the result of the switch are pushed too" $?
reset; printf 'OWNER_GITHUB=bmazurme\nNTFY_URL=%s\n' "$NTFY" > "$T/offer.env"; touch "$FIX/ntfy-down"; po 1; [ "$(sent)" = 1 ] && grep -q 'ntfy did not take the message' "$T/out"; check "ntfy: a topic that does not answer does not stop the Telegram path — and is said on stderr" $?
reset; printf 'OWNER_GITHUB=bmazurme\n' > "$T/offer.env"; po 1; [ ! -f "$FIX/ntfy.log" ] && [ "$(sent)" = 1 ] && ! grep -q 'ntfy' "$T/out"; check "ntfy: no NTFY_URL → nothing is sent there, and nothing is complained about" $?
offered_n; po 0; grep -q 'предложение переключить лидера на дом снято' "$FIX/ntfy.log"; check "ntfy: the withdrawal is pushed as well" $?
printf 'OWNER_GITHUB=bmazurme\n' > "$T/offer.env"

# the watch calls it — only when both scripts are installed next to it
LIBT="$T/lib"; mkdir -p "$LIBT"; cp "$HERE/primary-watch.sh" "$HERE/monitor-lib.sh" "$HERE/promote-offer.sh" "$LIBT/"; cp "$T/fake-promote" "$LIBT/promote-pi.sh"; chmod +x "$LIBT"/*
pwo() { CONFIRM_RUNS=3 PROMOTE_OFFER_ENV="$T/offer.env" NOTIFY_ENV_FILE="$T/notify.env" "$LIBT/primary-watch.sh" > "$T/out" 2>&1; }
vm_reset; touch "$FIX/vm-down"; pwo; pwo; [ "$(calls dry-run)" = 0 ]; check "watch + offer: two bad minutes offer nothing" $?
pwo; [ "$(calls dry-run)" = 1 ] && grep -q 'Лидер — облачная VM' "$FIX/sent" && grep -q 'Предлагаю переключить' "$FIX/sent"; check "watch + offer: the third bad minute alerts AND offers" $?
rm -f "$FIX/vm-down"; touch "$FIX/vm-nodb"; pwo; grep -q 'предложение переключить лидера на дом снято' "$FIX/sent"; check "watch + offer: a VM that answers at all (even sick) withdraws the offer" $?
vm_reset; touch "$FIX/vm-nodb"; pwo; pwo; pwo; [ "$(calls dry-run)" = 0 ]; check "watch + offer: an API that answers without a database is not «gone» — no offer" $?
vm_reset; touch "$FIX/vm-down"; pwo; pwo; pwo; echo pi > "$FIX/leader-site-n1"; rm -f "$FIX/down-192.168.50.11" "$FIX/nohealth-192.168.50.11"; pwo; [ ! -f "$STATE_DIR/promote-offer/offer" ]; check "watch + offer: the home leading resets the offer" $?
vm_reset; touch "$FIX/vm-down"; pw; pw; pw; [ ! -f "$FIX/promote-calls" ]; check "watch without --offer-promote (the scripts not installed next to it): it only tells" $?

# ---------------------------------------------------------------- install.sh
cat > "$BIN/systemctl" <<'SH'
#!/usr/bin/env bash
echo "systemctl $*" >> "$FIX/sc"
SH
cat > "$BIN/id" <<'SH'
#!/usr/bin/env bash
echo 0
SH
chmod +x "$BIN/systemctl" "$BIN/id"
inst() { ROOT="$T/root" "$HERE/install.sh" "$@" > "$T/out" 2>&1; }
reset; rm -rf "$T/root"; inst; c=$?
[ $c -eq 0 ] && [ -x "$T/root/usr/local/lib/pipe-monitor/resource-check.sh" ] && grep -q 'OnUnitActiveSec=5min' "$T/root/etc/systemd/system/pipe-resource-check.timer" && grep -q 'enable --now pipe-resource-check.timer' "$FIX/sc"; check "install: every board gets the resource check every 5 minutes" $?
[ ! -f "$T/root/etc/systemd/system/pipe-primary-watch.timer" ] && grep -q 'disable --now pipe-primary-watch.timer' "$FIX/sc"; check "install: …and NOT the primary watch (and any earlier one is switched off)" $?
reset; rm -rf "$T/root"; inst --watch-primary; grep -q 'OnUnitActiveSec=1min' "$T/root/etc/systemd/system/pipe-primary-watch.timer" && grep -q 'enable --now pipe-primary-watch.timer' "$FIX/sc"; check "install: --watch-primary adds the one-minute watch" $?
reset; rm -rf "$T/root"; inst --watch-primary; inst --watch-primary; [ $? -eq 0 ]; check "install: idempotent" $?
reset; rm -rf "$T/root"; inst --dry-run --watch-primary; [ ! -d "$T/root" ] && [ ! -f "$FIX/sc" ] && grep -q 'would' "$T/out"; check "install: a dry run changes nothing" $?

cat > "$BIN/ssh-keygen" <<'SH'
#!/usr/bin/env bash
echo "ssh-keygen $*" >> "$FIX/keygen"
case "$1" in -F) grep -q "^$2 " "${4:-/nonexistent}" 2>/dev/null; exit $?;; esac
f=""; while [ $# -gt 0 ]; do [ "$1" = -f ] && f="$2"; shift; done
echo PRIV > "$f"; echo "ssh-ed25519 AAAApub promote-offer" > "$f.pub"
SH
cat > "$BIN/ssh-keyscan" <<'SH'
#!/usr/bin/env bash
echo "${@: -1} ssh-ed25519 AAAAhost"
SH
chmod +x "$BIN/ssh-keygen" "$BIN/ssh-keyscan"
fresh() { reset; rm -rf "${T:?}/root"; }
fresh; inst --offer-promote; [ $? -eq 2 ] && grep -q 'needs --watch-primary' "$T/out"; check "install: --offer-promote alone is refused (the watch is what calls it)" $?
fresh; inst --watch-primary; grep -q '^192.168.50.11 ' "$T/root/root/.ssh/known_hosts" && grep -q '^192.168.50.12 ' "$T/root/root/.ssh/known_hosts"; check "install: --watch-primary puts white and red in root's known_hosts (the lag check needs it)" $?
inst --watch-primary; [ "$(grep -c '^192.168.50.12 ' "$T/root/root/.ssh/known_hosts")" = 1 ]; check "install: …once, not again on a re-run" $?
[ ! -e "$T/root/usr/local/lib/pipe-monitor/promote-offer.sh" ]; check "install: without --offer-promote the offer is not installed" $?
fresh; inst --watch-primary --offer-promote; L="$T/root/usr/local/lib/pipe-monitor"
[ -x "$L/promote-offer.sh" ] && [ -x "$L/promote-pi.sh" ] && grep -q '^OWNER_GITHUB=$' "$T/root/etc/pipe-promote-offer.env" && [ -f "$T/root/root/.ssh/id_ed25519" ] && grep -q 'AAAApub' "$T/out"
check "install: --offer-promote installs the offer and promote-pi.sh, a settings file, root's key — and prints the public half" $?
echo 'OWNER_GITHUB=me' > "$T/root/etc/pipe-promote-offer.env"; inst --watch-primary --offer-promote; grep -q 'OWNER_GITHUB=me' "$T/root/etc/pipe-promote-offer.env" && [ "$(grep -c -- '-t ed25519' "$FIX/keygen")" = 1 ]; check "install: a re-run keeps the settings and the key" $?
inst --watch-primary --offer-promote; [ "$(stat -c %a "$T/root/etc/pipe-promote-offer.env" 2>/dev/null || stat -f %Lp "$T/root/etc/pipe-promote-offer.env")" = 600 ]; check "install: the settings file is mode 600 (it holds the secret ntfy topic)" $?
fresh; inst --watch-primary --offer-promote; grep -q '^NTFY_URL=$' "$T/root/etc/pipe-promote-offer.env" && grep -q '^CONFIRM_URL=$' "$T/root/etc/pipe-promote-offer.env"; check "install: the template has NTFY_URL and CONFIRM_URL" $?
inst --watch-primary; [ ! -e "$L/promote-offer.sh" ] && [ ! -e "$L/promote-pi.sh" ]; check "install: dropping --offer-promote removes both — the watch then only tells" $?

echo; echo "$PASS passed, $FAILED failed"; [ "$FAILED" -eq 0 ]
