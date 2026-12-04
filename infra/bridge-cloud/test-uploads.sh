#!/usr/bin/env bash
#
# Tests for uploads-sync.sh (a fake ssh runs the remote command locally, each «host» is a directory; nothing real is touched):  bash infra/bridge-cloud/test-uploads.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -8; fi; }
LOG="$T/calls.log"; export LOG T; export UPLOADS_RETRY_SLEEP=0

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
if [ "${FAKE_FLAKY_HOST:-}" = "$host" ] && [[ "$cmd" == *"${FAKE_FLAKY_MATCH:-}"* ]] && [ -s "$T/flaky" ]; then n="$(cat "$T/flaky")"; if [ "$n" -gt 0 ]; then echo $((n - 1)) > "$T/flaky"; echo "Connection timed out during banner exchange" >&2; exit 255; fi; fi
if [ "$nflag" = 1 ]; then exec bash -c "$cmd" < /dev/null; else exec bash -c "$cmd"; fi
SH
printf '#!/usr/bin/env bash\nexec "$@"\n' > "$BIN/sudo"
chmod +x "$BIN/ssh" "$BIN/sudo"

# the fake docker: only `docker run … rclone/rclone <cmd>`, over local directories — garage:<bucket> is $FAKE_BUCKET, /data is the directory given to -v
cat > "$BIN/docker" <<'SH'
#!/usr/bin/env bash
[ "$1" = run ] || exit 1; shift
envf=""; vol=""
while [ $# -gt 0 ]; do case "$1" in --rm) shift;; --network) shift 2;; --env-file) envf="$2"; shift 2;; -v) vol="$2"; shift 2;; rclone/rclone) shift; break;; *) shift;; esac; done
echo "docker-run mode=$(stat -c %a "$envf" 2>/dev/null || stat -f %Lp "$envf") $1" >> "$LOG"
grep -q '^RCLONE_CONFIG_GARAGE_ACCESS_KEY_ID=AKTEST$' "$envf" && grep -q '^RCLONE_CONFIG_GARAGE_ENDPOINT=http://g1:3900$' "$envf" || { echo "bad rclone settings" >&2; exit 1; }
[ -z "${FAKE_BUCKET_DOWN:-}" ] || { echo "no route" >&2; exit 1; }
dir="${vol%%:*}"; cmd="$1"; shift
map() { case "$1" in garage:*) echo "$FAKE_BUCKET";; /data) echo "$dir";; *) echo "$1";; esac; }
case "$cmd" in
  lsd) exit 0;;
  copy) ign=""; a=(); for x in "$@"; do [ "$x" = --ignore-existing ] && ign=--ignore-existing || a+=("$x"); done
        mkdir -p "$(map "${a[1]}")"; rsync -a $ign "$(map "${a[0]}")"/ "$(map "${a[1]}")"/;;
  check) a=(); for x in "$@"; do [ "$x" = --one-way ] || a+=("$x"); done
         s="$(map "${a[0]}")"; d="$(map "${a[1]}")"; (cd "$s" && find . -type f) | while IFS= read -r f; do cmp -s "$s/$f" "$d/$f" || exit 1; done;;
esac
SH
chmod +x "$BIN/docker"
export WHITE_DRIVER=local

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

# ---- a flaky connection, and only what is missing goes over the wire
reset; echo 1 > "$T/flaky"; FAKE_FLAKY_HOST=bmazur@vm FAKE_FLAKY_MATCH='tar -xf' S to-vm; code=$?
[ "$code" = 0 ] && grep -q 'transfer attempt 1 failed' "$T/out" && [ "$(find "$V" -type f | wc -l | tr -d ' ')" = 3 ] && grep -q 'verified: all 3 source files' "$T/out"; check "to-vm: one «timed out during banner exchange» is retried and the copy succeeds" $?
reset; echo 5 > "$T/flaky"; FAKE_FLAKY_HOST=bmazur@vm FAKE_FLAKY_MATCH='tar -xf' S to-vm; [ "$?" = 1 ] && grep -q 'failed 3 times' "$T/err"; check "to-vm: a connection that keeps failing stops after 3 attempts, with the merge-is-safe message" $?
reset; S to-vm; : > "$LOG"; S to-vm; code=$?
[ "$code" = 0 ] && grep -q 'all 3 files are already at .* with the same size — nothing to send' "$T/out" && ! grep -q 'cf - -T' "$LOG" && grep -q 'verified: all 3 source files' "$T/out"; check "to-vm: a second run sends nothing (the pre-seed did the bulk) and still verifies" $?
reset; S to-vm; rm "$V/chat/cccc3333.png"; : > "$LOG"; S to-vm; code=$?
[ "$code" = 0 ] && grep -q 'copying 1 of 3 files' "$T/out" && same "$W/chat/cccc3333.png" "$V/chat/cccc3333.png"; check "to-vm: a file that went missing at the destination is the only one sent again" $?
reset; S to-vm; printf 'new-on-white' > "$W/eeee5555.zip"; S to-vm; [ "$?" = 0 ] && grep -q 'copying 1 of 4 files' "$T/out" && same "$W/eeee5555.zip" "$V/eeee5555.zip"; check "to-vm: a file added at white after the pre-seed is picked up at T-0 (only that one)" $?
reset; MAX_MB=0 S to-vm; S to-vm; MAX_MB=0 S to-vm; [ "$?" = 0 ]; check "to-vm: MAX_MB counts what would be sent, not what is already there (a complete destination passes MAX_MB=0)" $?

reset; echo 2 > "$T/flaky"; FAKE_FLAKY_HOST=bmazur@vm S to-vm; [ "$?" = 0 ] && [ "$(find "$V" -type f | wc -l | tr -d ' ')" = 3 ]; check "to-vm: a listing that times out is retried inside the listing (the copy does not mistake it for an empty directory)" $?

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

# ---- white on the S3 driver (the bucket is white's storage; the VM is local)
export FAKE_BUCKET="$T/bucket"; ENVW="$T/white.env"; STAGE="$T/white-stage"
export WHITE_STAGE="$STAGE" WHITE_ENV_FILE="$ENVW"
s3env() { printf 'STORAGE_DRIVER=s3\nS3_ENDPOINT=http://g1:3900,http://g2:3900\nS3_REGION=garage\nS3_BUCKET=bridge-uploads\nS3_ACCESS_KEY_ID=AKTEST\nS3_SECRET_ACCESS_KEY=SECRETTEST\n' > "$ENVW"; }
sreset() { reset; rm -rf "$FAKE_BUCKET" "$STAGE"; mkdir -p "$FAKE_BUCKET/promo/landing"; s3env
  printf 'parcel-one' > "$FAKE_BUCKET/aaaa1111.zip"; printf 'landing-zip' > "$FAKE_BUCKET/promo/landing/lll.zip"; rm -f "$W"/*.zip; }  # the volume is the stale one: not read
export WHITE_DRIVER=auto
sreset; S to-vm; code=$?
[ "$code" = 0 ] && same "$FAKE_BUCKET/aaaa1111.zip" "$V/aaaa1111.zip" && same "$FAKE_BUCKET/promo/landing/lll.zip" "$V/promo/landing/lll.zip" && grep -q 'verified: all 2 source files' "$T/out"; check "s3: to-vm copies the BUCKET's files (the ones the volume does not have) to the VM" $?
sreset; S to-vm; [ ! -e "$STAGE" ]; check "s3: to-vm removes the staging directory on white afterwards" $?
sreset; : > "$FAKE_BUCKET/zzzz.zip"; rm "$FAKE_BUCKET/zzzz.zip"; S to-vm; [ ! -e "$V/chat/cccc3333.png" ]; check "s3: to-vm does not read white's stale volume (its files that are not in the bucket stay out)" $?
sreset; S to-vm; grep -q 'docker-run mode=600 copy' "$LOG" && ! grep -rq 'SECRETTEST\|AKTEST' "$LOG" "$T/out" "$T/err"; check "s3: rclone gets the key through a mode-600 env-file; the key is in no log, no output" $?
sreset; S to-vm; grep -q 'pi@white :: .*sudo env ENV_FILE=' "$LOG" && grep -q 'docker-run mode=600 copy' "$LOG"; check "s3: the helper runs on white with white's bridge.env" $?
sreset; FAKE_BUCKET_DOWN=1 S to-vm; [ "$?" = 1 ] && grep -q 'could not stage the bucket' "$T/err" && [ -z "$(ls -A "$V")" ] && [ ! -e "$STAGE" ]; check "s3: a bucket that cannot be reached stops to-vm before anything is sent, and the stage is cleaned" $?
sreset; printf 'vm-file' > "$V/vvvv5555.zip"; mkdir -p "$V/chat"; printf 'vm-chat' > "$V/chat/wwww6666.png"; S to-white; code=$?
[ "$code" = 0 ] && same "$V/vvvv5555.zip" "$FAKE_BUCKET/vvvv5555.zip" && same "$V/chat/wwww6666.png" "$FAKE_BUCKET/chat/wwww6666.png" && [ ! -e "$W/vvvv5555.zip" ] && [ ! -e "$STAGE" ] && grep -q 'every file is there and identical' "$T/out"; check "s3: to-white puts the VM's files into the bucket (not into the volume), checks them, cleans the stage" $?
sreset; printf 'vm-version' > "$V/aaaa1111.zip"; S to-white; [ "$(cat "$FAKE_BUCKET/aaaa1111.zip")" = parcel-one ]; check "s3: to-white never overwrites a name already in the bucket" $?
sreset; [ -f "$FAKE_BUCKET/promo/landing/lll.zip" ] && printf 'v' > "$V/v.zip"; S to-white; [ -f "$FAKE_BUCKET/promo/landing/lll.zip" ] && [ "$(find "$FAKE_BUCKET" -type f | wc -l | tr -d ' ')" = 3 ]; check "s3: to-white deletes nothing from the bucket" $?
sreset; rm -rf "$V"; mkdir -p "$V"; S to-white; [ "$?" = 1 ] && grep -q 'nothing to copy' "$T/err" && [ ! -e "$STAGE" ]; check "s3: to-white with an empty VM volume refuses and cleans the stage" $?
sreset; printf 'v' > "$V/v.zip"; FAKE_BUCKET_DOWN=1 S to-white; [ "$?" = 1 ] && grep -q 'could not put the VM' "$T/err" && [ ! -e "$STAGE" ]; check "s3: to-white with an unreachable bucket fails loudly (the files stay on the VM)" $?
sreset; printf 'STORAGE_DRIVER=local\n' > "$ENVW"; S to-vm; [ "$?" = 0 ] && ! grep -q 'docker-run' "$LOG" && [ ! -e "$V/aaaa1111.zip" ]; check "auto: a white whose bridge.env says local uses its volume (no bucket involved)" $?
sreset; rm -f "$ENVW"; S to-vm; [ "$?" = 1 ] && grep -q 'cannot tell white.s STORAGE_DRIVER' "$T/err" && [ -z "$(ls -A "$V")" ]; check "auto: an unreadable bridge.env → refused, nothing copied (no guessing)" $?
sreset; S status; grep -q 'white: STORAGE_DRIVER=s3' "$T/out"; check "status says white's files are in the bucket" $?
export WHITE_DRIVER=local; unset WHITE_ENV_FILE WHITE_STAGE

# ---- usage
S bogus; [ "$?" = 2 ]; check "an unknown command: usage, exit 2" $?

echo; echo "$NPASS passed, $NFAIL failed"; [ "$NFAIL" = 0 ]
