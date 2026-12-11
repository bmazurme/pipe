#!/usr/bin/env bash
#
# Tests for promote-pi.sh, promote-pi-red.sh and failback-vm.sh (fake ssh / age / curl / docker; nothing real is touched):  bash infra/failover/test-promote.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -8; fi; }
LOG="$T/calls.log"; export LOG
ord() { grep -n "$1" "$LOG" | head -1 | cut -d: -f1; }

# ---- fakes: ssh answers by host and command (SQL arrives on stdin), age passes through, curl answers the public check
cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
host=""; nflag=0; for a in "${@:1:$#-1}"; do case "$a" in *@*) host="$a";; -n) nflag=1;; esac; done
cmd="${@: -1}"
stdin=""; if [ "$nflag" = 0 ] && [ ! -t 0 ]; then stdin="$(cat)"; fi
echo "$host :: $cmd" | cut -c1-400 >> "$LOG"
case "$host" in
  *@red)
    case "$cmd" in
      true) [ -z "${FAKE_RED_DOWN:-}" ]; exit $? ;;
      "sudo wg show wg0 latest-handshakes"*) echo "KEY	$(( $(date +%s) - ${FAKE_HS_AGE:-9999} ))" ;;
      "date +%s") date +%s ;;
      *"cat ~/.pipe/bridge.env.age"*) echo "ENC:JWT_SECRET=topsecret" ;;
      *"umask 077; cat > ~/.pipe/bridge.env"*) printf '%s\n' "$stdin" > "$FAKE_RED_ENV" ;;
      *'grep -q "^JWT_SECRET=." ~/.pipe/bridge.env'*) grep -q '^JWT_SECRET=.' "$FAKE_RED_ENV" ;;
      *"test -s ~/.pipe/bridge.env.age"*) [ -z "${FAKE_UNPREPARED:-}" ]; exit $? ;;
      *"test -x ~/bridge-pi/deploy.sh"*) [ -z "${FAKE_UNPREPARED:-}" ]; exit $? ;;
      *"promote-pi-red.sh"*) echo "(red: promoted)" ;;
      *"docker ps --filter name=bridgevm_standby"*)
        case "$stdin" in
          *pg_stat_wal_receiver*) echo "${FAKE_RECOVERY:-t}|${FAKE_BEHIND:-5}|streaming" ;;
          *"SELECT epoch FROM site_leader"*) echo "${FAKE_OWN_EPOCH-1}" ;;
          *"SELECT pg_is_in_recovery()"*) echo "${FAKE_PRIMARY:-f}" ;;
          *"SELECT epoch, site FROM site_leader"*) echo "${FAKE_TERM:-6|pi}" ;;
          *pg_replication_slots*"active"*) echo "t" ;;
          *pg_stat_replication*) echo "streaming" ;;
          *) echo "slot created: standby_vm" ;;
        esac ;;
    esac ;;
  *@white)
    case "$cmd" in
      true) exit 0 ;;
      *'grep -q "^JWT_SECRET=." ~/.pipe/bridge.env && grep -q "^CREDENTIALS_ENC_KEY=."'*) [ -z "${FAKE_WHITE_NOENV:-}" ]; exit $? ;;
      "cat ~/.pipe/bridge.env") printf 'JWT_SECRET=whitesecret\nCREDENTIALS_ENC_KEY=whitekey\n' ;;
      *"regru.sh query"*) printf '%b' "${FAKE_TXT-ns1.reg.ru\\tepoch=5;site=vm;ts=x\\nns2.reg.ru\\tepoch=5;site=vm;ts=x\\n}" ;;
      *"flip.sh"*) echo "(white: flipped)" ;;
    esac ;;
  *)
    [ -z "${FAKE_VM_DOWN-1}" ] || exit 255
    case "$cmd" in
      *"docker service scale bridge_backend=0"*) [ -n "${FAKE_FENCE_FAIL:-}" ] && exit 255; echo fenced ;;
      *"docker service ls"*) printf '%b' "${FAKE_VM_SERVICES-bridge_backend 0/1\\n}"; echo done ;;
      *"bridge-pg.sh standby-from"*) echo "(vm: standby built)" ;;
    esac ;;
esac
exit 0
SH
cat > "$BIN/ssh-keyscan" <<'SH'
#!/usr/bin/env bash
echo "ssh-keyscan $*" >> "$LOG"
[ -n "${FAKE_SSHD_UP:-}" ] && echo "vm ssh-ed25519 AAAAfake"
exit 0
SH
cat > "$BIN/age" <<'SH'
#!/usr/bin/env bash
sed 's/^ENC://'
SH
cat > "$BIN/curl" <<'SH'
#!/usr/bin/env bash
echo "curl $*" >> "$LOG"
[ -n "${FAKE_PUBLIC_VM:-}" ] && printf 'HTTP/2 503\r\nx-pipe-site: vm\r\n\r\n' || printf 'HTTP/2 200\r\nx-pipe-site: pi\r\n\r\n'
SH
chmod +x "$BIN/ssh" "$BIN/ssh-keyscan" "$BIN/age" "$BIN/curl"
: > "$T/key"; export AGE_IDENTITY="$T/key" FAKE_RED_ENV="$T/red_env" RED=pi@red WHITE=pi@white VM=bmazur@vm VM_SSH_OPTS="" FAKE_VM_DOWN=1
export FAKE_HS_AGE=9999
P() { : > "$LOG"; : > "$FAKE_RED_ENV"; bash "$HERE/promote-pi.sh" "$@" > "$T/out" 2> "$T/err" < "${STDIN:-/dev/null}"; }
refused() { [ "$?" = 1 ] && grep -q 'REFUSED' "$T/err"; }
mutated() { grep -qE 'promote-pi-red.sh [0-9]|flip.sh pi|cat > ~/.pipe/bridge.env|scale bridge_backend' "$LOG"; }

# ---- promote-pi.sh: is the VM really gone?
FAKE_VM_DOWN= P --dry-run; refused && grep -q 'answers over ssh' "$T/err" && ! mutated; check "promote-pi: the VM answers over ssh → REFUSED, nothing changed" $?
FAKE_HS_AGE=10 P --dry-run; refused && grep -q 'WireGuard tunnel completed a handshake' "$T/err" && ! mutated; check "promote-pi: a fresh tunnel handshake alone → REFUSED (a second, independent path says the VM lives)" $?
FAKE_PUBLIC_VM=1 P --dry-run; refused && grep -q 'X-Pipe-Site: vm' "$T/err" && ! mutated; check "promote-pi: the public name still answers as the VM → REFUSED" $?
FAKE_VM_DOWN= FAKE_HS_AGE=10 FAKE_PUBLIC_VM=1 P --dry-run; [ "$?" = 1 ] && [ "$(grep -c '^  - ' "$T/err")" = 3 ]; check "promote-pi: when several paths answer, ALL are listed" $?
P --dry-run; code=$?
[ "$code" = 0 ] && grep -q 'answers on none of the paths' "$T/out" && grep -q 'dry run' "$T/out" && ! mutated; check "promote-pi --dry-run: all three paths silent → every check passes and NOTHING is changed" $?
mkdir -p "$T/emptyhome"; AGE_IDENTITY="$T/nokey" P --dry-run; refused && ! grep -q '^pi@\|^bmazur' "$LOG"; check "promote-pi: no age key → refused before any ssh" $?
FAKE_RED_DOWN=1 P --dry-run; refused; check "promote-pi: red does not answer → refused" $?
( unset HOME; P --dry-run ); [ "$?" = 0 ] && ! grep -q 'unbound' "$T/err" && grep -q 'dry run' "$T/out"; check "promote-pi: with NO HOME (a systemd service) it still runs — it died on «HOME: unbound variable» in the 2026-12-11 drill" $?
FAKE_SSHD_UP=1 P --dry-run; refused && grep -q "ssh server answers (ssh-keyscan" "$T/err" && ! mutated; check "promote-pi: no login to the VM, but its ssh server hands out its host key → REFUSED (a living VM)" $?
P --dry-run; grep -q 'ssh-keyscan -T 6 vm' "$LOG"; check "promote-pi: a VM that refuses the login is still asked for its host key, by name, no login" $?

# ---- stage B: no workstation — the secrets from white, the confirmation given beforehand
SECRETS_FROM=white AGE_IDENTITY= P --dry-run; [ "$?" = 0 ] && grep -q 'from: white' "$T/out" && ! grep -q 'bridge.env.age' "$LOG"; check "promote-pi (stage B): SECRETS_FROM=white needs no age key and no encrypted copy on red" $?
FAKE_WHITE_NOENV=1 SECRETS_FROM=white AGE_IDENTITY= P --dry-run; refused && grep -q 'white has no usable' "$T/err" && ! mutated; check "promote-pi (stage B): white without its secrets file → REFUSED in the checks, says to use the age key" $?
SECRETS_FROM=bogus P --dry-run; refused && grep -q 'age or white' "$T/err"; check "promote-pi: an unknown SECRETS_FROM is refused" $?
SECRETS_FROM=white AGE_IDENTITY= PROMOTE_CONFIRMED=PROMOTE-PI PROMOTE_CONFIRMED_BY="Telegram 12:00" P; code=$?
[ "$code" = 0 ] && grep -q 'confirmed beforehand (Telegram 12:00)' "$T/out" && grep -q 'DONE: the home leads, epoch 6' "$T/out"; check "promote-pi (stage B): PROMOTE_CONFIRMED=PROMOTE-PI runs to the end without reading the terminal" $?
grep -q 'whitesecret' "$FAKE_RED_ENV" && ! grep -q 'whitesecret' "$LOG" "$T/out" "$T/err" && ! grep -q 'age' "$LOG"; check "promote-pi (stage B): white's secrets reach red through a pipe — never in a command line, a log or the output" $?
[ "$(ord 'cat ~/.pipe/bridge.env$')" -lt "$(ord 'promote-pi-red.sh 6')" ] && [ "$(ord 'promote-pi-red.sh 6')" -lt "$(ord 'flip.sh pi')" ]; check "promote-pi (stage B): secrets → promote on red → DNS last, as with the age key" $?
printf '\n' > "$T/in_empty"; SECRETS_FROM=white AGE_IDENTITY= PROMOTE_CONFIRMED=yes STDIN="$T/in_empty" P; [ "$?" = 1 ] && grep -q cancelled "$T/out" && ! mutated; check "promote-pi (stage B): any confirmation value but PROMOTE-PI falls back to asking — and with nothing typed, cancels" $?

# ---- the new term is higher than every one seen
P --dry-run; grep -q 'replica.s own term 1, the leader record 5; the new term will be 6' "$T/out"; check "promote-pi: own term 1, record epoch 5 → the new term is 6" $?
FAKE_OWN_EPOCH=9 P --dry-run; grep -q 'the new term will be 10' "$T/out"; check "promote-pi: own term 9, record 5 → 10 (the highest seen, plus one)" $?
FAKE_OWN_EPOCH= FAKE_TXT='' P --dry-run; grep -q 'the new term will be 1 ' "$T/out"; check "promote-pi: nothing seen anywhere → 1" $?
FAKE_TXT='ns1.reg.ru\tepoch=3;site=vm;ts=x\nns2.reg.ru\tepoch=8;site=pi;ts=x\n' FAKE_OWN_EPOCH=2 P --dry-run; grep -q 'will be 9' "$T/out"; check "promote-pi: two name servers disagree → the higher epoch counts" $?

# ---- the data age
FAKE_BEHIND=2000 P --dry-run; refused && grep -q 'MAX_RPO_SECONDS' "$T/err"; check "promote-pi: a replica older than the plan's 15 minutes → REFUSED, says how to accept the loss" $?
ACCEPT_RPO_LOSS=yes FAKE_BEHIND=2000 P --dry-run; [ "$?" = 0 ]; check "promote-pi: ACCEPT_RPO_LOSS=yes is the explicit way past" $?
FAKE_UNPREPARED=1 P --dry-run; refused && grep -q 'prepare-red.sh' "$T/err"; check "promote-pi: red without the encrypted secrets / scripts → REFUSED, says what to run" $?
FAKE_RECOVERY=f P --dry-run; grep -q 'already a primary' "$T/out" && [ "$?" = 0 ]; check "promote-pi: an interrupted earlier run (the replica is already a primary) continues" $?

# ---- the real run
printf 'no\n' > "$T/in_no"; STDIN="$T/in_no" P; [ "$?" = 1 ] && grep -q cancelled "$T/out" && ! mutated; check "promote-pi: anything but PROMOTE-PI cancels, nothing changed" $?
printf 'PROMOTE\n' > "$T/in_bad"; STDIN="$T/in_bad" P; [ "$?" = 1 ] && ! mutated; check "promote-pi: «PROMOTE» (the home failover's word) is not the word" $?
printf 'PROMOTE-PI\n' > "$T/in_ok"; STDIN="$T/in_ok" P; code=$?
[ "$code" = 0 ] && grep -q 'DONE: the home leads, epoch 6' "$T/out" && grep -q 'scale bridge_backend=0' "$LOG"; check "promote-pi: typed PROMOTE-PI → fence attempted, secrets, promote on red, DNS, done" $?
a="$(ord 'scale bridge_backend=0')"; b="$(ord 'cat > ~/.pipe/bridge.env')"; c="$(ord 'promote-pi-red.sh 6')"; d="$(ord 'flip.sh pi --epoch 6 --apply')"
[ -n "$a" ] && [ -n "$b" ] && [ -n "$c" ] && [ -n "$d" ] && [ "$a" -lt "$b" ] && [ "$b" -lt "$c" ] && [ "$c" -lt "$d" ]; check "promote-pi: the order is the plan's — fence the VM, secrets, promote + term + stack on red, and DNS LAST" $?
grep -q 'topsecret' "$FAKE_RED_ENV" && ! grep -q 'topsecret' "$LOG"; check "promote-pi: the decrypted secrets reach red through a pipe, never in a command line or a log" $?
grep -q 'WAIT_SECS=600 ./flip.sh pi --epoch 6 --apply' "$LOG" && ! grep -q 'flip.sh.*--force' "$LOG"; check "promote-pi: DNS is flip.sh with the NEW epoch, waiting for the name servers, no --force" $?
grep -q 'could not be reached to fence it' "$T/out" && grep -q 'promote-pi-red.sh 6' "$LOG"; check "promote-pi: a VM that cannot be reached for the fence does not stop the home from leading — and says so" $?
FAKE_VM_DOWN= FAKE_HS_AGE=10 I_KNOW_VM_IS_ALIVE=yes STDIN="$T/in_ok" P; [ "$?" = 0 ] && grep -q 'I_KNOW_VM_IS_ALIVE=yes' "$T/out" && grep -q 'was scaled to 0 (fenced)' "$T/out"; check "promote-pi: a planned switch (I_KNOW_VM_IS_ALIVE=yes) goes on, and still fences the VM first" $?

# ---- promote-pi-red.sh with a fake docker
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
case "\$1" in
  ps) echo cid-standby ;;
  node) case "\$2" in ls) echo n1; echo n2 ;; inspect) if printf '%s ' "\$@" | grep -q 'Description.Hostname'; then [ "\$3" = n1 ] && echo ubuntu-red || echo ubuntu-white; elif printf '%s ' "\$@" | grep -q 'leader-site'; then [ "\$3" = n2 ] && echo "\${FAKE_LEADER_SITE:-}"; else [ "\$3" = n2 ] && echo true; fi ;; update) ;; esac ;;
  network) exit 0 ;;
  service) exit 0 ;;
  volume) case "\$2" in inspect) if [ -n "\${FAKE_NOVOL:-}" ] && [ ! -d "$T/vol" ]; then exit 1; fi; echo "$T/vol" ;; create) mkdir -p "$T/vol" ;; esac ;;
  exec) shift; [ "\$1" = -i ] && shift; shift
        stdin=""; [ -t 0 ] || stdin="\$(cat)"
        echo "psql-stdin: \$stdin" >> "$LOG"
        printf '%s' "\$*" | grep -q 'pg_promote' && : > "$T/promoted"
        if printf '%s' "\$*" | grep -q 'pg_is_in_recovery'; then if [ -f "$T/promoted" ]; then echo f; else echo "\${FAKE_REC-t}"; fi; fi
        printf '%s' "\$*" | grep -q 'SELECT epoch, site FROM site_leader' && echo "\${FAKE_NEWTERM-7|pi}" ;;
esac
exit 0
SH
cat > "$BIN/curl" <<'SH'
#!/usr/bin/env bash
case "$*" in *"-w"*) echo "${FAKE_LEADER_CODE:-200}" ;; *) [ -z "${FAKE_API_DOWN:-}" ] && echo '{"database":true}' || exit 22 ;; esac
SH
chmod +x "$BIN/docker" "$BIN/curl"
mkdir -p "$T/bridge-pi"; printf '#!/usr/bin/env bash\necho "deploy.sh env: POSTGRES_HOST=$POSTGRES_HOST POSTGRES_REPLICAS=$POSTGRES_REPLICAS args=$*" >> "%s"\nif [ -e "%s/vol/v1.zip" ]; then echo "deploy.sh saw the VM files in the volume" >> "%s"; fi\n' "$LOG" "$T" "$LOG" > "$T/bridge-pi/deploy.sh"; chmod +x "$T/bridge-pi/deploy.sh"
printf 'POSTGRES_PASSWORD=homepw123\nJWT_SECRET=x\n' > "$T/env"
printf '#!/usr/bin/env bash\nexec "$@"\n' > "$BIN/sudo"; chmod +x "$BIN/sudo"
# the uploaded files: «the volume» is $T/vol, white's copy $T/homecopy, the VM's copy $T/vmcopy (current/ + last-success)
fresh_files() { rm -rf "$T/vol" "$T/homecopy" "$T/vmcopy"; mkdir -p "$T/vol" "$T/homecopy/chat" "$T/vmcopy/current/chat"
  printf 'from-white' > "$T/homecopy/w1.zip"; printf 'from-white-chat' > "$T/homecopy/chat/w2.png"
  printf 'from-vm' > "$T/vmcopy/current/v1.zip"; printf 'vm-chat' > "$T/vmcopy/current/chat/v2.png"; date +%s > "$T/vmcopy/last-success"; }
fresh_files
export UPLOADS_VOLUME=bridge_bridge_uploads HOME_COPY="$T/homecopy" VM_COPY="$T/vmcopy"
R() { : > "$LOG"; rm -f "$T/promoted"; NODE_NAME=ubuntu-red BRIDGE_DIR="$T/bridge-pi" ENV_FILE="$T/env" MAX_WAIT_SECONDS=0 bash "$HERE/promote-pi-red.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
R 7; code=$?
[ "$code" = 0 ] && grep -q 'pg_promote' "$LOG" && grep -q "UPDATE site_leader SET epoch = 7, site = 'pi'" "$LOG" && grep -q 'WHERE id = 1 AND epoch < 7' "$LOG"; check "promote-pi-red: promotes, then writes epoch N+1 / site pi (only ever upwards)" $?
grep -q "ALTER ROLE bridge WITH PASSWORD 'homepw123'" "$LOG" && ! grep '^docker' "$LOG" | grep -q 'homepw123'; check "promote-pi-red: the role gets the home stack's password through stdin, never in a command line" $?
grep -q 'docker node update --label-add bridge-primary=true --label-add failover=active ubuntu-red' "$LOG" || grep -q 'label-add bridge-primary=true --label-add failover=active n1' "$LOG"; check "promote-pi-red: this board becomes bridge-primary with failover=active (every deploy script then refuses elsewhere)" $?
FAKE_LEADER_SITE=vm R 7; grep -q 'docker node update --label-rm leader-site n2' "$LOG" && grep -q 'took the leader-site label off ubuntu-white' "$T/out" && [ "$(ord 'label-rm leader-site')" -lt "$(ord 'deploy.sh env')" ]; check "promote-pi-red: the leader-site=vm label comes off white's node BEFORE the stack is deployed (deploy.sh refuses next to a believed leader — the 2026-12-11 drill)" $?
R 7; ! grep -q 'label-rm leader-site' "$LOG"; check "promote-pi-red: no leader-site label anywhere → nothing is removed" $?
R 7; grep -q 'deploy.sh env: POSTGRES_HOST=bridgevm_standby POSTGRES_REPLICAS=0 args=ghcr stable' "$LOG" && grep -q 'service update --network-add bridge_internal' "$LOG"; check "promote-pi-red: the stack is deployed against the promoted service (no postgres of its own), which is then joined to the stack's network" $?
[ "$(ord 'pg_promote')" -lt "$(ord 'UPDATE site_leader')" ] && [ "$(ord 'UPDATE site_leader')" -lt "$(ord 'ALTER ROLE')" ] && [ "$(ord 'ALTER ROLE')" -lt "$(ord 'deploy.sh env')" ]; check "promote-pi-red: promote → term → password → stack, in that order (the backend never starts on a database without its term)" $?
grep -q '/health/leader is 200' "$T/out"; check "promote-pi-red: success needs the leader endpoint to say 200, not only a healthy database" $?
FAKE_LEADER_CODE=503 R 7; [ "$?" = 1 ] && grep -q 'answered 503' "$T/err"; check "promote-pi-red: a backend that still says 503 (fenced) is a FAILURE, not a success" $?
FAKE_API_DOWN=1 R 7; [ "$?" = 1 ] && grep -q 'did not become healthy' "$T/err"; check "promote-pi-red: an API that never reports a healthy database is a failure" $?
FAKE_REC=f R 7; [ "$?" = 0 ] && ! grep -q 'pg_promote' "$LOG" && grep -q 'already a primary' "$T/out"; check "promote-pi-red: a repeated run does not promote twice and continues" $?
FAKE_NEWTERM='3|pi' R 7; [ "$?" = 1 ] && grep -q "not epoch 7" "$T/err" && ! grep -q 'deploy.sh env' "$LOG"; check "promote-pi-red: a database whose term did not reach N+1 stops before the stack is deployed" $?
R abc; [ "$?" = 2 ]; check "promote-pi-red: the epoch must be a whole number" $?
BRIDGE_DIR="$T/nowhere" ENV_FILE="$T/env" bash "$HERE/promote-pi-red.sh" 7 > "$T/out" 2> "$T/err"; [ "$?" = 1 ] && grep -q 'prepare-red.sh' "$T/err"; check "promote-pi-red: no stack scripts: refused, says what to run" $?

# ---- promote-pi-red.sh: the uploaded files (D8)
fresh_files; R 7; code=$?
[ "$code" = 0 ] && [ "$(cat "$T/vol/w1.zip")" = from-white ] && [ "$(cat "$T/vol/chat/w2.png")" = from-white-chat ] && [ "$(cat "$T/vol/v1.zip")" = from-vm ] && [ "$(cat "$T/vol/chat/v2.png")" = vm-chat ]; check "promote-pi-red uploads: an empty volume gets white's copy, then the VM's files are merged on top (chat/ included)" $?
grep -q 'merged the VM.s copy (2 files added; the copy is 0 h old' "$T/out"; check "promote-pi-red uploads: says how many files the VM's copy added and how old it is" $?
fresh_files; printf 'home-newer' > "$T/vol/v1.zip"; R 7; [ "$(cat "$T/vol/v1.zip")" = home-newer ]; check "promote-pi-red uploads: a file already in the volume is never overwritten by the VM's copy" $?
fresh_files; printf 'keep-me' > "$T/vol/only-here.zip"; R 7; [ "$(cat "$T/vol/only-here.zip")" = keep-me ] && [ ! -e "$T/vol/w1.zip" ]; check "promote-pi-red uploads: a volume that already has files is not refilled from white's copy, and nothing in it is deleted" $?
fresh_files; rm -rf "$T/vmcopy"; R 7; code=$?
[ "$code" = 0 ] && [ -e "$T/vol/w1.zip" ] && grep -q 'WARNING: no copy of the VM.s uploaded files' "$T/out"; check "promote-pi-red uploads: no VM copy → a loud WARNING, white's copy still restored, the promote continues" $?
fresh_files; echo $(( $(date +%s) - 40 * 3600 )) > "$T/vmcopy/last-success"; R 7; grep -q 'the copy is 40 h old' "$T/out" && [ -e "$T/vol/v1.zip" ]; check "promote-pi-red uploads: an old VM copy is still merged, with its age stated" $?
fresh_files; rm "$T/vmcopy/last-success"; R 7; grep -q 'its age is unknown' "$T/out" && [ -e "$T/vol/v1.zip" ]; check "promote-pi-red uploads: a copy without a stamp is merged and said to be of unknown age" $?
fresh_files; rm -rf "$T/vol"; FAKE_NOVOL=1 R 7; [ -d "$T/vol" ] && [ -e "$T/vol/v1.zip" ]; check "promote-pi-red uploads: a missing volume is created" $?
sed -i.bak '/^STORAGE_DRIVER=s3/d' "$T/env"; rm -f "$T/env.bak"
# s3: the VM's copy is pushed into the bucket by bucket-copy.sh (a fake that records its arguments and copies the directory into $T/bucket without overwriting)
cat > "$T/fake-bucket-copy.sh" <<'SH'
#!/usr/bin/env bash
echo "bucket-copy $* env=$ENV_FILE" >> "$LOG"; [ -z "${FAKE_PUSH_FAIL:-}" ] || exit 1
mkdir -p "$BUCKET_DIR"; rsync -a --ignore-existing "$2"/ "$BUCKET_DIR"/
SH
export BUCKET_COPY="$T/fake-bucket-copy.sh" BUCKET_DIR="$T/bucket"
s3_files() { fresh_files; rm -rf "$T/bucket"; mkdir -p "$T/bucket"; printf 'bucket-own' > "$T/bucket/b1.zip"; echo 'STORAGE_DRIVER=s3' >> "$T/env"; }
unset_s3() { sed -i.bak '/^STORAGE_DRIVER=s3/d' "$T/env"; rm -f "$T/env.bak"; }
s3_files; R 7; code=$?
[ "$code" = 0 ] && grep -q "bucket-copy push $T/vmcopy/current env=$T/env" "$LOG" && [ "$(cat "$T/bucket/v1.zip")" = from-vm ] && [ "$(cat "$T/bucket/chat/v2.png")" = vm-chat ] && [ "$(cat "$T/bucket/b1.zip")" = bucket-own ] && [ -z "$(ls -A "$T/vol")" ]; check "promote-pi-red s3: the VM's copy goes INTO THE BUCKET (the local volume stays empty), the bucket's own files stay" $?
grep -q 'is merged into the bucket' "$T/out" && grep -q 'h old' "$T/out"; check "promote-pi-red s3: says it merged into the bucket and how old the copy is" $?
unset_s3; s3_files; printf 'bucket-newer' > "$T/bucket/v1.zip"; R 7; [ "$(cat "$T/bucket/v1.zip")" = bucket-newer ]; check "promote-pi-red s3: a name already in the bucket is not overwritten" $?
unset_s3; s3_files; FAKE_PUSH_FAIL=1 R 7; [ "$?" = 0 ] && grep -q 'could not be put into the bucket' "$T/out" && [ -e "$T/vmcopy/current/v1.zip" ]; check "promote-pi-red s3: a push that fails is a loud WARNING (the copy stays on red, the promote continues)" $?
unset_s3; s3_files; rm -rf "$T/vmcopy"; R 7; [ "$?" = 0 ] && grep -q 'WARNING: no copy of the VM' "$T/out" && ! grep -q 'bucket-copy' "$LOG"; check "promote-pi-red s3: no copy of the VM's files → WARNING, no push" $?
unset_s3; s3_files; BUCKET_COPY="$T/nowhere.sh" R 7; [ "$?" = 1 ] && grep -q 'prepare-red.sh installs it' "$T/err"; check "promote-pi-red s3: without bucket-copy.sh on red the promote stops before the stack starts (a missing file helper is not silent)" $?
unset_s3; s3_files; R 7; [ "$(grep -n 'bucket-copy push' "$LOG" | head -1 | cut -d: -f1)" -lt "$(grep -n 'deploy.sh env' "$LOG" | head -1 | cut -d: -f1)" ]; check "promote-pi-red s3: the files are in the bucket BEFORE the stack starts" $?
unset_s3
fresh_files; R 7; grep -q 'deploy.sh saw the VM files in the volume' "$LOG"; check "promote-pi-red uploads: the files are in the volume BEFORE the stack starts (the backend never serves a row whose bytes are absent)" $?

# ---- failback-vm.sh
cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
host=""; nflag=0; for a in "${@:1:$#-1}"; do case "$a" in *@*) host="$a";; -n) nflag=1;; esac; done
cmd="${@: -1}"; stdin=""; if [ "$nflag" = 0 ] && [ ! -t 0 ]; then stdin="$(cat)"; fi
echo "$host :: $cmd" | cut -c1-500 >> "$LOG"
case "$*" in *ControlMaster=auto*) ;; *) echo "NOCONTROL $host" >> "$LOG";; esac
if [ -s "${FAKE_VM_FLAKY:-/nonexistent}" ]; then case "$host" in *@vm) n="$(cat "$FAKE_VM_FLAKY")"; if [ "$n" -gt 0 ]; then echo $((n - 1)) > "$FAKE_VM_FLAKY"; exit 255; fi;; esac; fi
case "$host" in
  *@red)
    case "$cmd" in
      true) exit 0 ;;
      mkdir*) [ -z "${FAKE_LOCKED:-}" ]; exit $? ;;
      "cat "*) echo "someone@else" ;;
      *"docker ps --filter name=bridgevm_standby"*)
        case "$stdin" in
          *"SELECT pg_is_in_recovery()"*) echo "${FAKE_PRIMARY:-f}" ;;
          *"SELECT epoch, site FROM site_leader"*) echo "${FAKE_TERM:-6|pi}" ;;
          *"FROM pg_stat_replication r JOIN pg_replication_slots s ON s.active_pid = r.pid WHERE s.slot_name = 'standby_vm'"*) echo "streaming" ;;
          *"active FROM pg_replication_slots"*) echo "t" ;;
          *) echo "slot created: standby_vm" ;;
        esac ;;
    esac ;;
  *@white) case "$cmd" in *"regru.sh query"*) printf '%b' "${FAKE_TXT-ns1.reg.ru\\tepoch=6;site=pi;ts=x\\nns2.reg.ru\\tepoch=6;site=pi;ts=x\\n}" ;; esac ;;
  *) [ -z "${FAKE_VM_DOWN-}" ] || exit 255
     case "$cmd" in *"docker service ls"*) printf '%b' "${FAKE_VM_SERVICES-bridge_backend 0/1\\n}"; echo done ;; esac ;;
esac
exit 0
SH
chmod +x "$BIN/ssh"; unset FAKE_VM_DOWN
F() { : > "$LOG"; NAP_SECONDS=0 WAIT_SECONDS=0 bash "$HERE/failback-vm.sh" "$@" > "$T/out" 2> "$T/err" < "${STDIN:-/dev/null}"; }
vmmut() { grep -qE 'standby-from|pipe-pg-vm-proxy|pg_create_physical|pg_hba' "$LOG"; }
F --dry-run; code=$?
[ "$code" = 0 ] && grep -q 'the home leads: epoch 6, site pi' "$T/out" && grep -q 'dry run' "$T/out" && ! vmmut; check "failback-vm --dry-run: the home leads (database and record agree), the VM is quiet → ok, NOTHING changed" $?
FAKE_PRIMARY=t F --dry-run; [ "$?" = 1 ] && grep -q 'still a replica' "$T/err"; check "failback-vm: red's database is still a replica (the home does not lead) → REFUSED" $?
FAKE_TERM='4|vm' F --dry-run; [ "$?" = 1 ] && grep -q "site is not pi" "$T/err"; check "failback-vm: the database says the VM leads → REFUSED" $?
FAKE_TXT='ns1.reg.ru\tepoch=5;site=vm;ts=x\n' F --dry-run; [ "$?" = 1 ] && grep -q 'does not name the home' "$T/err"; check "failback-vm: the leader record names the VM, or a lower epoch → REFUSED, says to run flip.sh" $?
FAKE_VM_SERVICES='bridge_backend 1/1\n' F --dry-run; [ "$?" = 1 ] && grep -q 'backend is RUNNING' "$T/err"; check "failback-vm: a bridge backend running on the VM → REFUSED (a second backend next to the leader)" $?
FAKE_VM_DOWN=1 F --dry-run; [ "$?" = 1 ] && grep -q 'does not answer over ssh' "$T/err"; check "failback-vm: the VM is not there yet → REFUSED" $?
echo 2 > "$T/flaky"; FAKE_VM_FLAKY="$T/flaky" F --dry-run; code=$?
[ "$code" = 0 ] && grep -q 'vm: the connection failed — again in 10 s, 2/6' "$T/out" && grep -q 'dry run' "$T/out" && ! grep -q NOCONTROL "$LOG"; check "failback-vm: a VM whose first two connections fail (banner timeout) is retried and the run goes on — every ssh call asks for the shared connection (ControlMaster=auto)" $?
echo 9 > "$T/flaky"; FAKE_VM_FLAKY="$T/flaky" F --dry-run; code=$?
[ "$code" = 1 ] && grep -q 'does not answer over ssh (6 attempts' "$T/err" && ! vmmut; check "failback-vm: a VM that never answers: six attempts, then REFUSED, nothing changed" $?
printf 'x\n' > "$T/in_x"; STDIN="$T/in_x" F; [ "$?" = 1 ] && grep -q cancelled "$T/out" && ! vmmut; check "failback-vm: anything but FAILBACK-VM cancels, nothing changed" $?
printf 'FAILBACK-VM\n' > "$T/in_ok"; STDIN="$T/in_ok" F; code=$?
[ "$code" = 0 ] && grep -q 'the VM streams from the home' "$T/out"; check "failback-vm: typed FAILBACK-VM → red prepared, the VM rebuilt as a standby, streaming confirmed" $?
grep -q 'host replication replicator $net scram-sha-256 # pipe-pg-vm-proxy' "$LOG" && grep -q 'docker network inspect bridge_internal' "$LOG" && ! grep -q 'replicator 10.77.0.1/32' "$LOG" && grep -q -- '-p 10.77.0.2:5435:5432' "$LOG"; check "failback-vm: replication is allowed from the FORWARDER's network (Postgres sees the forwarder, not the VM — the first live run was refused for exactly this), and the forwarder is published on the TUNNEL address only (not 0.0.0.0)" $?
a="$(ord 'mkdir')"; c="$(ord 'docker run -d --name pipe-pg-vm-proxy')"; b="$(ord 'pg_hba.conf')"; d="$(ord 'standby-from 10.77.0.2 5435 standby_vm')"
e="$(ord 'tar -x --no-same-owner -C /usr/local/lib/pipe-bridge-cloud')"
[ -n "$e" ] && [ "$e" -lt "$d" ]; check "failback-vm: this checkout's bridge-pg.sh is installed on the VM BEFORE the base backup (a stale copy there once started the replica with too low settings)" $?
[ "$a" -lt "$c" ] && [ "$c" -lt "$b" ] && [ "$b" -lt "$d" ]; check "failback-vm: lock → the door → who may stream through it → the VM's base backup (the VM never starts before red is ready)" $?
! grep -qE 'volume rm|rm -rf /var/lib|docker rm .*bridge-pg|DROP DATABASE' "$LOG"; check "failback-vm: nothing of the VM's old database is deleted" $?
grep -q 'rm -rf "$HOME/.pipe-switch.lock"' "$LOG"; check "failback-vm: the lock is released at the end" $?
FAKE_LOCKED=1 STDIN="$T/in_ok" F; [ "$?" = 1 ] && grep -q 'another switch is running' "$T/err" && ! grep -q 'standby-from' "$LOG"; check "failback-vm: another switch running → REFUSED, the VM is not touched" $?

echo; echo "passed $NPASS, failed $NFAIL"; [ "$NFAIL" -eq 0 ]
