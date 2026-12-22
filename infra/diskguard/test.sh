#!/usr/bin/env bash
#
# Tests for disk-guard.sh and install.sh with fake df / docker / journalctl / apt-get / systemctl — nothing is touched:
#   bash infra/diskguard/test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
PASS=0; FAILED=0; BIN="$T/bin"; FIX="$T/fix"; mkdir -p "$BIN" "$FIX"
export PATH="$BIN:$PATH" FIX
check() { if [ "$2" -eq 0 ]; then PASS=$((PASS + 1)); echo "ok   $1"; else FAILED=$((FAILED + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" 2>/dev/null | head -20; fi; }
reset() { rm -rf "${FIX:?}"/*; : > "$T/out"; rm -rf "$T/state"; }

# df: each call takes the next value from $FIX/df (the last one repeats): the percentage the guard sees after each step
cat > "$BIN/df" <<'SH'
#!/usr/bin/env bash
n=$(cat "$FIX/df_n" 2>/dev/null || echo 0)
v=$(sed -n "$((n + 1))p" "$FIX/df"); [ -n "$v" ] || v=$(tail -1 "$FIX/df")
case "$*" in
  *--output=pcent*) echo $((n + 1)) > "$FIX/df_n"; printf 'Use%%\n %s%%\n' "$v" ;;
  *-Pm*) printf 'Filesystem 1M-blocks Used Available Capacity Mounted\n/dev/x 29000 1000 %s 50%% /\n' "$((100 - v))00" ;;
esac
SH
cat > "$BIN/docker" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$FIX/calls"
[ "$1" = info ] && { [ -f "$FIX/docker_down" ] && exit 1; exit 0; }
echo "Total reclaimed space: 1GB"
SH
for c in journalctl apt-get systemctl; do
  printf '#!/usr/bin/env bash\nprintf "%s %%s\\n" "$*" >> "$FIX/calls"\n' "$c" > "$BIN/$c"
done
cat > "$T/alert" <<'SH'
#!/usr/bin/env bash
printf '%s\n----\n' "$1" >> "$FIX/alerts"
SH
chmod +x "$BIN"/* "$T/alert"
fake_df() { printf '%s\n' "$@" > "$FIX/df"; }
guard() { STATE_DIR="$T/state" ALERT_CMD="$T/alert" bash "$HERE/disk-guard.sh" > "$T/out" 2>&1; }
called() { grep -q -- "$1" "$FIX/calls" 2>/dev/null; }

reset; fake_df 53
guard; c=$?
[ $c -eq 0 ] && [ ! -e "$FIX/calls" ] && [ ! -e "$FIX/alerts" ]; check "under the warning level: nothing is run, nothing is said" $?

reset; fake_df 85 60
guard; c=$?
[ $c -eq 0 ] && called 'image prune -a -f --filter until=48h' && called 'builder prune -f --filter until=48h' && called 'journalctl --vacuum-size=300M' && called 'apt-get clean'; check "over 80 %: unused images older than 48 h, build cache, journal and apt cache are cleaned" $?
! called 'until=6h' && [ ! -e "$FIX/alerts" ]; check "…and when that is enough it is silent and does not go to the tight tier" $?

reset; fake_df 93 91 70
guard
called 'image prune -a -f --filter until=48h' && called 'image prune -a -f --filter until=6h'; check "still over 90 % after tier 1: images older than 6 h go too" $?
[ "$(grep -c 'ЧТО СДЕЛАТЬ: ничего' "$FIX/alerts")" = 1 ] && grep -q '93%' "$FIX/alerts" && grep -q '70%' "$FIX/alerts"; check "…and a short message says it went from 93 % to 70 %, with «ЧТО СДЕЛАТЬ: ничего»" $?

reset; fake_df 95 94 92
guard
grep -q '💾' "$FIX/alerts" && grep -q 'ЧТО СДЕЛАТЬ:' "$FIX/alerts" && grep -q 'sudo docker system df' "$FIX/alerts" && grep -q 'docker volume ls' "$FIX/alerts"; check "not enough even then: it tells you, with the exact commands to look and to go on" $?
guard
[ "$(grep -c '💾' "$FIX/alerts")" = 1 ]; check "…and does not repeat within 6 hours" $?
touch -t "$(date -d '7 hours ago' +%Y%m%d%H%M 2>/dev/null || date -v-7H +%Y%m%d%H%M)" "$T/state/alerted"
guard
[ "$(grep -c '💾' "$FIX/alerts")" = 2 ]; check "…but repeats after 6 hours while it lasts" $?
fake_df 55; : > "$FIX/df_n"
guard
grep -q '✅' "$FIX/alerts" && [ ! -e "$T/state/alerted" ]; check "back under the level: says so once, with «ЧТО СДЕЛАТЬ: ничего»" $?
before=$(grep -c '✅' "$FIX/alerts"); guard
[ "$(grep -c '✅' "$FIX/alerts")" = "$before" ]; check "…and only once" $?

reset; fake_df 90
guard
! grep -E 'volume (rm|prune)|system prune|container prune|rm ' "$FIX/calls" | grep -q .; check "never touches volumes, containers or the whole system" $?

reset; fake_df 88 60; touch "$FIX/docker_down"
guard; c=$?
[ $c -eq 0 ] && ! called 'image prune' && called 'journalctl --vacuum-size'; check "docker not answering: images are left alone, the journal is still cleaned, the run does not fail" $?

reset; fake_df 92 92
STATE_DIR="$T/state" ALERT_CMD="$T/alert" DRY_RUN=1 bash "$HERE/disk-guard.sh" > "$T/out" 2>&1
! called 'prune' && ! called 'vacuum' && grep -q 'would: docker image prune' "$T/out" && [ ! -e "$FIX/alerts" ]; check "DRY_RUN=1 says what it would do and changes and sends nothing" $?

reset; fake_df 85 60
STATE_DIR="$T/state" ALERT_CMD="" bash "$HERE/disk-guard.sh" > "$T/out" 2>&1; c=$?
[ $c -eq 0 ]; check "no ALERT_CMD set: it still cleans and exits 0" $?

# install.sh — into a fake root
reset; R="$T/root"; mkdir -p "$R/usr/local/bin"; printf '#!/bin/sh\n' > "$R/usr/local/bin/notify-telegram"; chmod +x "$R/usr/local/bin/notify-telegram"
ROOT="$R" bash "$HERE/install.sh" > "$T/out" 2>&1; c=$?
[ $c -eq 0 ] && [ -x "$R/usr/local/lib/pipe-diskguard/disk-guard.sh" ] && grep -q '^ALERT_CMD=/usr/local/bin/notify-telegram$' "$R/etc/pipe-diskguard.env" && [ "$(stat -c %a "$R/etc/pipe-diskguard.env" 2>/dev/null || stat -f %Lp "$R/etc/pipe-diskguard.env")" = 600 ]; check "install: script, settings (600) with ALERT_CMD pointing at notify-telegram when it is there" $?
grep -q 'ExecStart=/usr/local/lib/pipe-diskguard/disk-guard.sh' "$R/etc/systemd/system/pipe-diskguard.service" && grep -q 'OnUnitActiveSec=1h' "$R/etc/systemd/system/pipe-diskguard.timer" && called 'systemctl enable --now pipe-diskguard.timer'; check "install: an hourly timer and a service that runs the guard from its real path, enabled" $?
echo 'WARN_PCT=70' >> "$R/etc/pipe-diskguard.env"
ROOT="$R" bash "$HERE/install.sh" > "$T/out" 2>&1
grep -q '^WARN_PCT=70$' "$R/etc/pipe-diskguard.env"; check "install twice: the settings file is not overwritten" $?

reset; R2="$T/root2"; mkdir -p "$R2"
ROOT="$R2" bash "$HERE/install.sh" > "$T/out" 2>&1
grep -q '^# ALERT_CMD=' "$R2/etc/pipe-diskguard.env" && ! grep -q '^ALERT_CMD=' "$R2/etc/pipe-diskguard.env"; check "install without notify-telegram: ALERT_CMD stays a commented hint, not a broken command" $?
ROOT="$R2" bash "$HERE/install.sh" --remove > "$T/out" 2>&1
[ ! -e "$R2/usr/local/lib/pipe-diskguard" ] && [ ! -e "$R2/etc/systemd/system/pipe-diskguard.timer" ] && [ -e "$R2/etc/pipe-diskguard.env" ]; check "--remove takes the code and the units away and leaves the settings" $?

reset
bash "$HERE/install.sh" --dry-run > "$T/out" 2>&1; c=$?
[ $c -eq 0 ] && grep -q 'would:' "$T/out" && ! called 'systemctl'; check "--dry-run changes nothing" $?
bash "$HERE/install.sh" --bogus > "$T/out" 2>&1; [ $? -eq 2 ]; check "an unknown argument is refused" $?

echo; echo "passed: $PASS, failed: $FAILED"
[ "$FAILED" -eq 0 ]
