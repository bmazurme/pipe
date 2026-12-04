#!/usr/bin/env bash
#
# Tests for uploads-sync.sh (a fake ssh runs the remote command locally, each «host» is a directory; nothing real is touched):  bash infra/bridge-cloud/test-uploads.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -8; fi; }
LOG="$T/calls.log"; export LOG

# the fake ssh: the last argument is the command, run here; -n means «do not read stdin»; the options before the host are logged
cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
host=""; nflag=0; opts=""
args=("$@"); n=${#args[@]}; i=0
while [ "$i" -lt $((n - 1)) ]; do
  case "${args[$i]}" in
    -n) nflag=1;;
    -o|-i) opts="$opts ${args[$i]} ${args[$((i + 1))]}"; i=$((i + 1));;
    *@*) host="${args[$i]}";;
  esac
  i=$((i + 1))
done
cmd="${args[$((n - 1))]}"
echo "$host :: [$opts ] ${cmd:0:90}" >> "$LOG"
[ "${FAKE_FAIL_HOST:-}" = "$host" ] && { echo "ssh: connect failed" >&2; exit 255; }
if [ "$nflag" = 1 ]; then exec bash -c "$cmd" < /dev/null; else exec bash -c "$cmd"; fi
SH
printf '#!/usr/bin/env bash\nexec "$@"\n' > "$BIN/sudo"
chmod +x "$BIN/ssh" "$BIN/sudo"

W="$T/white/_data"; V="$T/vm/_data"; RH="$T/red/home"; RV="$T/red/vm"
export WHITE=pi@white RED=pi@red VM=bmazur@vm VM_SSH_OPTS="-i /k/vm" WHITE_UPLOADS="$W" VM_UPLOADS="$V" RED_HOME_COPY="$RH" RED_VM_COPY="$RV"
reset() { rm -rf "$T/white" "$T/vm" "$T/red"; mkdir -p "$W/chat" "$V" "$RH/current" "$RV"; : > "$LOG"
  printf 'parcel-one' > "$W/aaaa1111.zip"; printf 'parcel-two!' > "$W/bbbb2222.zip"; printf 'png-bytes' > "$W/chat/cccc3333.png"; }
S() { bash "$HERE/uploads-sync.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
same() { [ "$(cat "$1")" = "$(cat "$2")" ]; }

# ---- status
reset; printf 'x' > "$V/dddd4444.zip"; S status; code=$?
[ "$code" = 0 ] && grep -q 'white (volume) *3 files, 30 bytes' "$T/out" && grep -q 'VM (volume) *1 files, 1 bytes' "$T/out" && grep -q 'copy of the VM *no files' "$T/out"; check "status: counts files and bytes at each place, an empty one says so" $?
reset; S status; [ "$(find "$T/white" "$T/vm" "$T/red" -type f | wc -l | tr -d ' ')" = 3 ]; check "status changes nothing" $?
reset; date +%s > "$RV/last-success"; S status; grep -q 'vm last copy *0 h ago' "$T/out"; check "status: the age of the VM copy is shown when there is one" $?

# ---- to-vm
reset; S to-vm; code=$?
[ "$code" = 0 ] && same "$W/aaaa1111.zip" "$V/aaaa1111.zip" && same "$W/chat/cccc3333.png" "$V/chat/cccc3333.png" && [ "$(find "$V" -type f | wc -l | tr -d ' ')" = 3 ] && grep -q 'verified: all 3 source files' "$T/out"; check "to-vm: every file arrives, subdirectory (chat/) included, and the result is verified" $?
reset; printf 'only-on-vm' > "$V/zzzz9999.zip"; S to-vm; [ -f "$V/zzzz9999.zip" ] && [ "$(cat "$V/zzzz9999.zip")" = only-on-vm ]; check "to-vm: a file that exists only on the VM is never deleted (a merge)" $?
reset; printf 'newer-on-vm' > "$V/aaaa1111.zip"; S to-vm; [ "$(cat "$V/aaaa1111.zip")" = newer-on-vm ]; check "to-vm: a file that is already there is not overwritten" $?
reset; printf 'x' > "$V/aaaa1111.zip"; S to-vm; [ "$?" = 1 ] && grep -q 'missing at the destination or differ in size' "$T/err" && grep -q 'aaaa1111.zip' "$T/err"; check "to-vm: a name present at the destination with another size is reported, exit 1" $?
reset; S to-vm; S to-vm; [ "$?" = 0 ] && [ "$(find "$V" -type f | wc -l | tr -d ' ')" = 3 ]; check "to-vm: a second run changes nothing and succeeds (pre-seed, then T-0)" $?
reset; MAX_MB=0 S to-vm; [ "$?" = 1 ] && grep -q 'more than MAX_MB' "$T/err" && [ -z "$(ls -A "$V")" ]; check "to-vm: more than MAX_MB is refused before anything is sent" $?
reset; rm -rf "$W"; mkdir -p "$W"; S to-vm; [ "$?" = 1 ] && grep -q 'nothing to copy' "$T/err" && [ -z "$(ls -A "$V")" ]; check "to-vm: an empty source is an error, not a «success» that copied nothing" $?
reset; FAKE_FAIL_HOST=bmazur@vm S to-vm; [ "$?" = 1 ] && grep -q 'the transfer failed' "$T/err"; check "to-vm: a destination that cannot be reached is a failure" $?
reset; S to-vm; ! grep -E 'bmazur@vm' "$LOG" | grep -vq '\-i /k/vm' && ! grep -E 'pi@white' "$LOG" | grep -q '/k/vm'; check "the VM's ssh key options go to the VM and to nobody else" $?
reset; S to-vm; ! grep -q 'rm -rf /\*\|--delete' "$LOG" && ! grep -q 'rsync -a --delete' "$HERE/uploads-sync.sh"; check "nothing in the transfer deletes (no --delete anywhere)" $?
reset; S to-vm; [ -z "$(ls -d /var/tmp/uploads-sync.* 2>/dev/null)" ]; check "to-vm: the staging directory is removed afterwards" $?

# ---- to-white (the way back)
reset; printf 'vm-file' > "$V/vvvv5555.zip"; mkdir -p "$V/chat"; printf 'vm-chat' > "$V/chat/wwww6666.png"; S to-white; code=$?
[ "$code" = 0 ] && same "$V/vvvv5555.zip" "$W/vvvv5555.zip" && same "$V/chat/wwww6666.png" "$W/chat/wwww6666.png" && [ -f "$W/aaaa1111.zip" ] && grep -q 'verified: all 2 source files' "$T/out"; check "to-white: the VM's files arrive in white's volume (a merge: white's own stay), verified" $?
reset; printf 'newer-on-white' > "$V/aaaa1111.zip"; S to-white; [ "$(cat "$W/aaaa1111.zip")" = parcel-one ]; check "to-white: a file already at white is not overwritten" $?
reset; rm -rf "$V"; mkdir -p "$V"; S to-white; [ "$?" = 1 ] && grep -q 'nothing to copy' "$T/err"; check "to-white: an empty VM volume is refused, not treated as «copied»" $?

# ---- from-vm
reset; printf 'vm-file' > "$V/vvvv5555.zip"; mkdir -p "$V/chat"; printf 'vm-chat' > "$V/chat/wwww6666.png"; S from-vm; code=$?
[ "$code" = 0 ] && same "$V/vvvv5555.zip" "$RV/current/vvvv5555.zip" && same "$V/chat/wwww6666.png" "$RV/current/chat/wwww6666.png" && [ -s "$RV/last-success" ]; check "from-vm: the VM's files land in red's VM copy and the copy is stamped" $?
reset; printf 'vm-file' > "$V/vvvv5555.zip"; S from-vm; [ -z "$(ls -A "$RH/current")" ] && [ ! -e "$W/vvvv5555.zip" ]; check "from-vm touches neither the home copy nor white" $?
reset; S from-vm; [ "$?" = 1 ] && [ ! -e "$RV/last-success" ]; check "from-vm: an empty VM volume is an error and does not stamp a copy as fresh" $?

# ---- vm-uploads-pull-install.sh (into a fake root; nothing is started)
I() { rm -rf "$T/root"; mkdir -p "$T/root"; ROOT="$T/root" bash "$HERE/vm-uploads-pull-install.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
I; code=$?
[ "$code" = 0 ] && [ -x "$T/root/usr/local/lib/pipe-backup/uploads-pull.sh" ] && [ -f "$T/root/root/.ssh/pull_uploads_vm.pub" ] && [ -f "$T/root/etc/pipe-uploads-vm.env" ]; check "installer: the script, a key of its own and the settings are put in place" $?
grep -q '^SOURCE=bmazur@10.77.0.1:./$' "$T/root/etc/pipe-uploads-vm.env" && grep -q '^BACKUP_DIR=/srv/uploads-mirror-vm$' "$T/root/etc/pipe-uploads-vm.env" && grep -q '^SSH_KEY=/root/.ssh/pull_uploads_vm$' "$T/root/etc/pipe-uploads-vm.env"; check "installer: pulls from the VM's tunnel address into the VM's own directory with its own key" $?
[ "$(stat -c %a "$T/root/etc/pipe-uploads-vm.env" 2>/dev/null || stat -f %Lp "$T/root/etc/pipe-uploads-vm.env")" = 600 ]; check "installer: the settings file is mode 600" $?
line="$(grep '^restrict,' "$T/out")"
printf '%s' "$line" | grep -q '^restrict,from="10.77.0.2",command="sudo --preserve-env=SSH_ORIGINAL_COMMAND rrsync -ro /var/lib/docker/volumes/bridge_bridge_uploads/_data" ssh-ed25519 '; check "installer: the printed key line is read-only (rrsync -ro), from red's tunnel address only, no shell" $?
! grep -v '^#' "$T/root/etc/pipe-uploads-vm.env" | grep -q 'Garage\|S3_'; check "installer: no Garage mirror in the settings (this copy is for the promote)" $?
for u in pipe-uploads-vm-pull.service pipe-uploads-vm-pull.timer pipe-uploads-vm-check.service pipe-uploads-vm-check.timer; do [ -f "$T/root/etc/systemd/system/$u" ] || echo "missing $u" >> "$T/err"; done
[ ! -s "$T/err" ] && grep -q 'EnvironmentFile=/etc/pipe-uploads-vm.env' "$T/root/etc/systemd/system/pipe-uploads-vm-pull.service" && grep -q '04:40:00 Europe/Moscow' "$T/root/etc/systemd/system/pipe-uploads-vm-pull.timer"; check "installer: four units, reading the VM's settings, after white's 04:10 copy" $?
k1="$(cat "$T/root/root/.ssh/pull_uploads_vm.pub")"; ROOT="$T/root" bash "$HERE/vm-uploads-pull-install.sh" > "$T/out" 2> "$T/err" < /dev/null; [ "$(cat "$T/root/root/.ssh/pull_uploads_vm.pub")" = "$k1" ]; check "installer: a second run keeps the key and the settings" $?
rm -rf "$T/root"; mkdir -p "$T/root/etc"; printf 'ALERT_CMD=/usr/local/bin/notify-telegram\nSOURCE=x\n' > "$T/root/etc/pipe-uploads.env"; ROOT="$T/root" bash "$HERE/vm-uploads-pull-install.sh" > "$T/out" 2> "$T/err" < /dev/null; grep -q '^ALERT_CMD=/usr/local/bin/notify-telegram' "$T/root/etc/pipe-uploads-vm.env"; check "installer: the alert channel of white's copy is reused" $?

# ---- usage
S bogus; [ "$?" = 2 ]; check "an unknown command: usage, exit 2" $?

echo; echo "$NPASS passed, $NFAIL failed"; [ "$NFAIL" = 0 ]
