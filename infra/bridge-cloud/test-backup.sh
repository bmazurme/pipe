#!/usr/bin/env bash
#
# Tests for vm-backup-install.sh, vm-backup-pull-install.sh, backup-follow.sh and cloud-backup.sh (fake systemctl / ssh, stub installer; nothing real is touched):  bash infra/bridge-cloud/test-backup.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; { tail -n 8 "$T/out"; echo "-- stderr:"; head -n 6 "$T/err"; echo "-- calls:"; tail -n 8 "$LOG"; } 2>/dev/null | sed 's/^/     | /'; fi; }
LOG="$T/calls.log"; export LOG
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
printf '#!/usr/bin/env bash\necho "systemctl $*" >> "$LOG"\n[ -z "${FAKE_SYSTEMCTL_FAIL:-}" ] || [ "$1" != start ] || exit 1\nexit 0\n' > "$BIN/systemctl"; chmod +x "$BIN/systemctl"
export SYSTEMCTL="$BIN/systemctl" PG_ALLOW_NONROOT=1

# ================================================================ vm-backup-install.sh
E="$T/etc"; mkdir -p "$E"; printf 'POSTGRES_PASSWORD=pgpw-SECRET-123\nREPLICATION_PASSWORD=x\n' > "$E/pipe-bridge-pg.env"
# the stock installer, stubbed: it leaves the template the real one leaves
cat > "$T/stock-install.sh" <<'SH'
#!/usr/bin/env bash
echo "stock installer ran" >> "$LOG"
[ -f "$PIPE_ETC/pipe-backup.env" ] || { install -m 600 /dev/null "$PIPE_ETC/pipe-backup.env"; printf 'DATABASE_URL=\nBACKUP_DIR=/srv/backups\nPG_DUMP=docker run --rm --network host postgres:16-alpine pg_dump\nPG_RESTORE=docker run --rm -i postgres:16-alpine pg_restore\nAGE_RECIPIENT=\n# ALERT_CMD=x\n' > "$PIPE_ETC/pipe-backup.env"; }
SH
chmod +x "$T/stock-install.sh"
I() { : > "$LOG"; PIPE_ETC="$E" BACKUP_INSTALL="$T/stock-install.sh" bash "$HERE/vm-backup-install.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
AGE=age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq
AGE_RECIPIENT= I; [ "$?" = 1 ] && grep -q 'AGE_RECIPIENT' "$T/err" && ! grep -q 'stock installer' "$LOG"; check "vm-backup-install: no recipient → refused, nothing installed (the dump is never stored unencrypted)" $?
AGE_RECIPIENT=ssh-ed25519-nope I; [ "$?" = 1 ] && ! grep -q 'stock installer' "$LOG"; check "vm-backup-install: something that is not an age public key is refused" $?
mv "$E/pipe-bridge-pg.env" "$E/pg.bak"; AGE_RECIPIENT=$AGE I; code=$?; mv "$E/pg.bak" "$E/pipe-bridge-pg.env"
[ "$code" = 1 ] && grep -q 'no POSTGRES_PASSWORD' "$T/err"; check "vm-backup-install: bridge-pg not set up here → refused, says which command makes it" $?
AGE_RECIPIENT=$AGE I; code=$?; EF="$E/pipe-backup.env"
[ "$code" = 0 ] && [ "$(mode "$EF")" = 600 ] && grep -q '^DATABASE_URL=postgres://bridge:pgpw-SECRET-123@127.0.0.1:5433/ntlstl-db$' "$EF" && grep -q "^AGE_RECIPIENT=$AGE\$" "$EF" && grep -q '^BACKUP_DIR=/srv/backups$' "$EF"; check "vm-backup-install: the settings point backup.sh at bridge-pg (127.0.0.1:5433), encrypted to the owner's key, file mode 600" $?
grep -q '^PG_DUMP=docker run --rm --network host postgres:16-alpine pg_dump$' "$EF"; check "vm-backup-install: pg_dump comes from a postgres:16 container on the host network (the client matches the server)" $?
! grep -q 'pgpw-SECRET' "$T/out" "$T/err" "$LOG"; check "vm-backup-install: the database password is never printed or put on a command line" $?
grep -q 'systemctl enable --now pipe-backup.timer pipe-backup-check.timer' "$LOG" && ! grep -q 'systemctl start' "$LOG"; check "vm-backup-install: timers enabled; no dump unless --now" $?
AGE_RECIPIENT=$AGE I --now; [ "$?" = 0 ] && grep -q 'systemctl start pipe-backup.service' "$LOG"; check "vm-backup-install --now: a first dump runs" $?
[ "$(grep -c '^DATABASE_URL=' "$EF")" = 1 ] && [ "$(grep -c '^AGE_RECIPIENT=' "$EF")" = 1 ] && grep -q '^# ALERT_CMD=x$' "$EF"; check "vm-backup-install: a second run keeps one line per key and the rest of the template" $?

# ================================================================ vm-backup-pull-install.sh (into a fake root)
mkdir -p "$T/src/backup" "$T/src/bridge-cloud"; for f in pull.sh backup.sh; do cp "$HERE/../backup/$f" "$T/src/backup/"; done; cp "$HERE/vm-backup-pull-install.sh" "$HERE/backup-follow.sh" "$T/src/bridge-cloud/"
P() { rm -rf "$T/root"; mkdir -p "$T/root"; ROOT="$T/root" bash "$T/src/bridge-cloud/vm-backup-pull-install.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
P; code=$?
[ "$code" = 0 ] && [ -f "$T/root/root/.ssh/pull_backups_vm.pub" ] && [ -x "$T/root/usr/local/lib/pipe-backup/backup-follow.sh" ] && [ -x "$T/root/usr/local/lib/pipe-backup/pull.sh" ] && [ -d "$T/root/srv/backups-vm" ]; check "vm-backup-pull-install: a key of its own, pull.sh, backup-follow.sh, a directory of its own" $?
V="$T/root/etc/pipe-backup-vm-pull.env"
grep -q '^SOURCE=bmazur@10.77.0.1:latest/$' "$V" && grep -q '^BACKUP_DIR=/srv/backups-vm$' "$V" && grep -q '^SSH_KEY=/root/.ssh/pull_backups_vm$' "$V" && [ "$(mode "$V")" = 600 ]; check "vm-backup-pull-install: pulls the VM's tunnel address into /srv/backups-vm, never into the canonical /srv/backups" $?
line="$(grep '^restrict,' "$T/out")"
printf '%s' "$line" | grep -q '^restrict,from="10.77.0.2",command="sudo --preserve-env=SSH_ORIGINAL_COMMAND rrsync -ro /srv/backups" ssh-ed25519 '; check "vm-backup-pull-install: the printed key line is read-only (rrsync -ro), from red's tunnel address only, no shell" $?
U="$T/root/etc/systemd/system"
for u in pipe-backup-vm-pull.service pipe-backup-vm-pull.timer pipe-backup-vm-pull-check.service pipe-backup-vm-pull-check.timer; do [ -f "$U/$u" ] || echo "missing $u" >> "$T/err"; done
[ ! -s "$T/err" ] && grep -q '03:35:00 Europe/Moscow' "$U/pipe-backup-vm-pull.timer" && grep -q 'EnvironmentFile=/etc/pipe-backup-vm-pull.env' "$U/pipe-backup-vm-pull.service" && grep -q 'backup.sh --check' "$U/pipe-backup-vm-pull-check.service"; check "vm-backup-pull-install: four units, 03:35 (after white's 03:30 pull), their own settings, an hourly freshness check" $?
k1="$(cat "$T/root/root/.ssh/pull_backups_vm.pub")"; ROOT="$T/root" bash "$T/src/bridge-cloud/vm-backup-pull-install.sh" > "$T/out" 2> "$T/err" < /dev/null; [ "$(cat "$T/root/root/.ssh/pull_backups_vm.pub")" = "$k1" ]; check "vm-backup-pull-install: a second run keeps the key" $?
rm -rf "$T/root"; mkdir -p "$T/root/etc"; printf 'SOURCE=x\nALERT_CMD=/usr/local/bin/notify-telegram\n' > "$T/root/etc/pipe-backup-pull.env"; ROOT="$T/root" bash "$T/src/bridge-cloud/vm-backup-pull-install.sh" > "$T/out" 2> "$T/err" < /dev/null; grep -q '^ALERT_CMD=/usr/local/bin/notify-telegram' "$V"; check "vm-backup-pull-install: the alert channel of the usual pull is reused" $?
rm -f "$T/src/bridge-cloud/backup-follow.sh"; P; [ "$?" = 1 ] && grep -q 'not found' "$T/err"; check "vm-backup-pull-install: a missing piece is reported, not skipped" $?
cp "$HERE/backup-follow.sh" "$T/src/bridge-cloud/"

# ================================================================ backup-follow.sh
FE="$T/fe"; CD="$T/canon"; VD="$T/vmcopy"
fresh() { rm -rf "$FE" "$CD" "$VD"; mkdir -p "$FE" "$CD/snapshots/20261203T000000Z" "$VD"; ln -s snapshots/20261203T000000Z "$CD/latest"; printf 'CREATED=20261203T000000Z\n' > "$CD/latest/meta.env"
  printf 'SOURCE=pi@192.168.50.11:latest/\nBACKUP_DIR=/srv/backups\nSSH_KEY=/root/.ssh/pull_backups\nALERT_CMD=/usr/local/bin/notify-telegram\n' > "$FE/pipe-backup-pull.env"; chmod 600 "$FE/pipe-backup-pull.env"
  printf 'SOURCE=bmazur@10.77.0.1:latest/\nBACKUP_DIR=/srv/backups-vm\nSSH_KEY=/root/.ssh/pull_backups_vm\n' > "$FE/pipe-backup-vm-pull.env"
  date +%s > "$CD/last-success"; date +%s > "$VD/last-success"; : > "$LOG"; }
F() { PIPE_ETC="$FE" CANON_DIR="$CD" VM_DIR="$VD" bash "$HERE/backup-follow.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
fresh; F status; [ "$?" = 0 ] && grep -q 'follows: white' "$T/out" && grep -q 'backups-vm' "$T/out"; check "backup-follow status: follows white by default, shows both copies' ages" $?
fresh; F vm; code=$?
[ "$code" = 0 ] && grep -q '^SOURCE=bmazur@10.77.0.1:latest/$' "$FE/pipe-backup-pull.env" && grep -q '^SSH_KEY=/root/.ssh/pull_backups_vm$' "$FE/pipe-backup-pull.env" && grep -q '^BACKUP_DIR=/srv/backups$' "$FE/pipe-backup-pull.env" && grep -q '^ALERT_CMD=/usr/local/bin/notify-telegram$' "$FE/pipe-backup-pull.env"; check "backup-follow vm: ONLY the source and the key change — the canonical directory and the alert channel stay" $?
[ "$(mode "$FE/pipe-backup-pull.env")" = 600 ] && [ "$(grep -c '^SOURCE=' "$FE/pipe-backup-pull.env")" = 1 ]; check "backup-follow vm: the file stays mode 600, one line per key" $?
grep -q '^SOURCE=pi@192.168.50.11:latest/$' "$FE/pipe-backup-pull.env.white" && ! grep -q 'systemctl' "$LOG"; check "backup-follow vm: white's settings are kept for the way back, and nothing is pulled without --now" $?
F status; grep -q 'follows: vm' "$T/out"; check "backup-follow status after: follows vm" $?
fresh; rm -f "$VD/last-success"; F vm; [ "$?" = 1 ] && grep -q 'not fresh' "$T/err" && grep -q 'bmazur' <(! grep -q 'bmazur' "$FE/pipe-backup-pull.env" && echo bmazur); check "backup-follow vm: the VM's dump was never seen → REFUSED, the settings are untouched" $?
fresh; echo $(( $(date +%s) - 40 * 3600 )) > "$VD/last-success"; F vm; [ "$?" = 1 ] && grep -q 'not fresh' "$T/err" && grep -q '^SOURCE=pi@' "$FE/pipe-backup-pull.env"; check "backup-follow vm: a 40-hour-old dump is not fresh → REFUSED" $?
fresh; rm -f "$FE/pipe-backup-vm-pull.env"; F vm; [ "$?" = 1 ] && grep -q 'vm-backup-pull-install' "$T/err"; check "backup-follow vm: the VM pull is not installed → REFUSED, says what to run" $?
fresh; F vm --now; code=$?
[ "$code" = 0 ] && grep -q 'systemctl start pipe-backup-pull.service' "$LOG" && grep -q 'pulled: 20261203T000000Z' "$T/out"; check "backup-follow vm --now: runs the usual pull and says what is now the newest copy" $?
fresh; FAKE_SYSTEMCTL_FAIL=1 F vm --now; [ "$?" = 1 ] && grep -q 'pull FAILED' "$T/err" && grep -q 'older than the one here' "$T/err" && grep -q 'now following the VM' "$T/out"; check "backup-follow vm --now: a failed pull (e.g. «older») is reported with the reason; the old copy is not touched" $?
fresh; F vm; F vm; [ "$?" = 0 ] && grep -q 'already following the VM' "$T/out" && [ "$(grep -c . "$FE/pipe-backup-pull.env.white")" = 4 ] && grep -q '^SOURCE=pi@' "$FE/pipe-backup-pull.env.white"; check "backup-follow vm twice: idempotent, white's saved settings are not overwritten by the VM's" $?
F white; code=$?
[ "$code" = 0 ] && grep -q '^SOURCE=pi@192.168.50.11:latest/$' "$FE/pipe-backup-pull.env" && grep -q '^SSH_KEY=/root/.ssh/pull_backups$' "$FE/pipe-backup-pull.env"; check "backup-follow white: the way back restores white's source and key" $?
fresh; F white; [ "$?" = 1 ] && grep -q 'never followed the VM' "$T/err"; check "backup-follow white: nothing saved → REFUSED (does not guess a source)" $?
F bogus; [ "$?" = 2 ]; check "backup-follow: an unknown mode is usage, exit 2" $?

# ================================================================ cloud-backup.sh (fake ssh by host and command)
cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
host=""; nflag=0; for a in "${@:1:$#-1}"; do case "$a" in *@*) host="$a";; -n) nflag=1;; esac; done
cmd="${@: -1}"; stdin=""; if [ "$nflag" = 0 ] && [ ! -t 0 ]; then stdin="$(cat)"; fi
echo "$host :: $(printf '%s' "$cmd" | tr '\n' ' ' | cut -c1-230)" >> "$LOG"
[ -z "${FAKE_DOWN:-}" ] || exit 255
case "$host" in
  *@white) case "$cmd" in *AGE_RECIPIENT*) printf '%s\n' "${FAKE_RECIPIENT-age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq}" ;; esac ;;
  *@red)
    case "$cmd" in
      *"cat /root/.ssh/pull_backups_vm.pub"*) printf '%s\n' "${FAKE_PUB-ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA pipe-backup-vm-pull@ubuntu-red}" ;;
      *"vm-backup-pull-install.sh"*) echo "red installer ran ($(printf '%s' "$stdin" | wc -c | tr -d ' ') bytes of tar)" >> "$LOG" ;;
    esac ;;
  *@vm)
    case "$cmd" in
      *"authorized_keys"*) printf '%s\n' "$stdin" > "$T/vm_authorized_line" ;;
      *vm-backup-install.sh*) echo "vm installer ran: $cmd" >> "$LOG"; printf '%s' "$stdin" | wc -c | tr -d ' ' > "$T/vm_install_bytes" ;;
    esac ;;
esac
exit 0
SH
chmod +x "$BIN/ssh"; export T WHITE=pi@white RED=pi@red VM=bmazur@vm VM_SSH_OPTS=""
CB() { : > "$LOG"; rm -f "$T/vm_authorized_line"; bash "$HERE/cloud-backup.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
CB install; code=$?
[ "$code" = 0 ] && grep -q "AGE_RECIPIENT='age1qqqq" "$LOG" && grep -q 'vm-backup-install.sh --now' "$LOG" && [ "$(cat "$T/vm_install_bytes")" -gt 1000 ]; check "cloud-backup install: the recipient is read from white and handed to the VM's installer, with the scripts, plus a first dump" $?
grep -q 'sudo sed -n' <(grep 'pi@white' "$LOG") && ! grep -q 'PRIVATE\|AGE-SECRET' "$LOG"; check "cloud-backup install: only the PUBLIC key is read; no private key is anywhere near" $?
FAKE_RECIPIENT='' CB install; [ "$?" = 1 ] && grep -q 'no AGE_RECIPIENT' "$T/err" && ! grep -q 'vm installer ran' "$LOG"; check "cloud-backup install: white has no recipient → refused, the VM is not touched" $?
FAKE_RECIPIENT='not-a-key' CB install; [ "$?" = 1 ] && ! grep -q 'vm installer ran' "$LOG"; check "cloud-backup install: a recipient that is not age1… is refused" $?
CB red-install; [ "$?" = 0 ] && grep -q 'red installer ran' "$LOG"; check "cloud-backup red-install: the pull installer and backup-follow.sh go to red" $?
CB authorize; code=$?
l="$(cat "$T/vm_authorized_line")"
[ "$code" = 0 ] && printf '%s' "$l" | grep -q '^restrict,from="10.77.0.2",command="sudo --preserve-env=SSH_ORIGINAL_COMMAND rrsync -ro /srv/backups" ssh-ed25519 AAAA' && printf '%s' "$l" | grep -q 'pipe-backup-vm-pull@ubuntu-red$'; check "cloud-backup authorize: adds red's key as READ-ONLY on /srv/backups, from the tunnel address only, no shell" $?
grep -q 'pipe-backup-vm-pull.service' "$LOG" && grep -q 'backup-follow.sh status' "$LOG"; check "cloud-backup authorize: then red pulls once and the timers are enabled" $?
FAKE_PUB='ssh-rsa AAAA root@evil' CB authorize; [ "$?" = 1 ] && grep -q 'not the key red-install makes' "$T/err" && [ ! -s "$T/vm_authorized_line" ] 2>/dev/null; check "cloud-backup authorize: anything but red's own pull key is refused — nothing reaches the VM's authorized_keys" $?
FAKE_PUB='ssh-ed25519 AAAA pipe-backup-vm-pull@x; rm -rf /' CB authorize; [ "$?" = 1 ] && [ ! -s "$T/vm_authorized_line" ] 2>/dev/null; check "cloud-backup authorize: an injected comment is refused" $?
CB now; code=$?
a="$(grep -n 'systemctl start pipe-backup.service' "$LOG" | head -1 | cut -d: -f1)"; b="$(grep -n 'systemctl start pipe-backup-vm-pull.service' "$LOG" | head -1 | cut -d: -f1)"
[ "$code" = 0 ] && [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; check "cloud-backup now: the VM dumps first, then red pulls" $?
CB follow vm; [ "$?" = 0 ] && grep -q 'backup-follow.sh vm --now' "$LOG"; check "cloud-backup follow vm: asks red's backup-follow.sh, with --now" $?
CB follow elsewhere; [ "$?" = 1 ]; check "cloud-backup follow: only vm or white" $?
CB status; [ "$?" = 0 ] && grep -q 'backup-follow.sh status' "$LOG" && grep -q 'bmazur@vm :: sudo bash -s' "$LOG"; check "cloud-backup status: asks both sides — the VM's as root (its backup directory is mode 700; as the login user a good dump looks like «no dump yet»)" $?
CB bogus; [ "$?" = 2 ]; check "cloud-backup: an unknown command is usage, exit 2" $?

echo; echo "$NPASS passed, $NFAIL failed"; [ "$NFAIL" = 0 ]
