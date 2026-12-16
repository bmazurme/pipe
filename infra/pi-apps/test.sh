#!/usr/bin/env bash
#
# Tests for push-images.sh and deploy-apps.sh (fake docker / ssh; nothing real is touched) and for the shape of apps-pi.yml:  bash infra/pi-apps/test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -8; fi; }
LOG="$T/calls.log"

# ---- the stack file
Y="$HERE/apps-pi.yml"
[ "$(grep -c 'node.labels.bridge-primary == true' "$Y")" = 2 ]; check "stack: both services follow the primary board (the same label as bridge)" $?
[ "$(grep -c 'condition: any' "$Y")" = 2 ] && ! grep -q 'condition: on-failure' "$Y"; check "stack: both services restart after ANY stop (a clean exit 0 on SIGTERM left demo down for nine days under on-failure)" $?
grep -q 'apps-net:' "$Y" && grep -A1 'apps-net:' "$Y" | tail -1 | grep -q 'external: true'; check "stack: apps-net is external (deploy-apps.sh creates it, Caddy joins it)" $?
[ "$(grep -c 'healthcheck:' "$Y")" = 2 ] && [ "$(grep -c 'failure_action: rollback' "$Y")" = 2 ] && [ "$(grep -c 'order: start-first' "$Y")" = 2 ]; check "stack: health checks, start-first updates and rollback on both" $?
[ "$(grep -c 'memory:' "$Y")" = 2 ] && ! grep -qE 'privileged|network_mode: host|/var/run/docker.sock|cap_add' "$Y"; check "stack: memory limits, and none of privileged / host network / the docker socket" $?
[ "$(grep -E 'published:' "$Y" | tr -d ' ' | sort | tr '\n' ' ')" = "published:3005 published:3006 " ]; check "stack: only 3005 and 3006 are published (the LAN check ports)" $?
grep -qE 'image: \$\{GALKINA_IMAGE:-localhost/pipe-apps/galkina:[a-z0-9]+-arm64\}' "$Y" && grep -qE 'image: \$\{PLACES_FRONT_IMAGE:-localhost/pipe-apps/front-places:[a-z0-9]+-arm64\}' "$Y"; check "stack: the default images are pinned arm64 builds, overridable by environment" $?

# ---- fake docker and ssh
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
case "\$1 \$2" in
  "image inspect")
    img="\${@: -1}"
    if printf '%s ' "\$@" | grep -q -- '--format'; then
      f="$T/arch_\$(printf '%s' "\$img" | tr -c 'A-Za-z0-9' '_')"; [ -f "\$f" ] && cat "\$f" || exit 1
    else
      [ -f "$T/have_\$(printf '%s' "\$img" | tr -c 'A-Za-z0-9' '_')" ] || exit 1
    fi ;;
  "node inspect") if printf '%s ' "\$@" | grep -q 'self'; then cat "$T/label" 2>/dev/null; else cat "$T/failover" 2>/dev/null; fi ;;
  "node ls") echo n1 ;;
  "network inspect") [ -f "$T/net_exists" ] || exit 1 ;;
  "save "*|"save") echo TAR ;;
  *) ;;
esac
exit 0
SH
cat > "$BIN/ssh" <<SH
#!/usr/bin/env bash
echo "ssh \$*" >> "$LOG"; cat > /dev/null
SH
chmod +x "$BIN/docker" "$BIN/ssh"
img_arch() { printf '%s\n' "$2" > "$T/arch_$(printf '%s' "$1" | tr -c 'A-Za-z0-9' '_')"; }
img_have() { : > "$T/have_$(printf '%s' "$1" | tr -c 'A-Za-z0-9' '_')"; }
G=localhost/pipe-apps/galkina:ea97618-arm64; P=localhost/pipe-apps/front-places:33b1114-arm64

# ---- push-images.sh
img_arch "$G" arm64; img_arch "$P" arm64; img_arch "localhost/x:amd" amd64
: > "$LOG"; TARGETS="pi@a pi@b" bash "$HERE/push-images.sh" "$G" "$P" > "$T/out" 2> "$T/err"; code=$?
[ "$code" = 0 ] && [ "$(grep -c '^ssh .*gunzip | docker load' "$LOG")" = 2 ] && grep -q "ssh -o BatchMode=yes -o ConnectTimeout=10 pi@a" "$LOG" && grep -q "ssh .* pi@b" "$LOG"; check "push: each target gets the images through ssh (docker save | gzip | ssh … docker load)" $?
: > "$LOG"; TARGETS="pi@a" bash "$HERE/push-images.sh" "$G" localhost/x:amd > "$T/out" 2> "$T/err"; code=$?
[ "$code" = 1 ] && grep -q "is amd64, the boards are arm64" "$T/err" && ! grep -q '^ssh' "$LOG"; check "push: an amd64 image is REFUSED before anything is sent (even next to a good one)" $?
TARGETS="pi@a" bash "$HERE/push-images.sh" localhost/nothing:1 > "$T/out" 2> "$T/err"; [ $? = 1 ] && grep -q "no such image here" "$T/err"; check "push: an image that is not on this machine is refused" $?
bash "$HERE/push-images.sh" > "$T/out" 2> "$T/err"; [ $? = 2 ]; check "push: no arguments prints the usage" $?
: > "$LOG"; bash "$HERE/push-images.sh" "$G" > "$T/out" 2> "$T/err"; [ "$(grep -c '^ssh' "$LOG")" = 2 ] && grep -q "pi@192.168.50.11" "$LOG" && grep -q "pi@192.168.50.12" "$LOG"; check "push: by default white AND red (the sites follow the primary)" $?

# ---- deploy-apps.sh
D() { : > "$LOG"; bash "$HERE/deploy-apps.sh" "$@" > "$T/out" 2> "$T/err"; }
echo true > "$T/label"; : > "$T/failover"; img_have "$G"; img_have "$P"
D up; code=$?
[ "$code" = 0 ] && grep -q "docker network create --driver overlay --attachable apps-net" "$LOG" && grep -q "docker stack deploy --compose-file $HERE/apps-pi.yml --resolve-image never apps" "$LOG"; check "up: creates the shared network when it is missing, then deploys the stack" $?
: > "$T/net_exists"; D up; [ $? = 0 ] && ! grep -q "network create" "$LOG" && grep -q "stack deploy" "$LOG"; check "up: an existing network is left alone" $?
echo false > "$T/label"; D up; code=$?; [ "$code" = 1 ] && grep -q "not the primary board" "$T/err" && ! grep -q "stack deploy" "$LOG"; check "up: refuses on a board that is not the primary" $?
echo true > "$T/label"; echo "red active" > "$T/failover"; D up; code=$?; [ "$code" = 1 ] && grep -q "a failover to red is active" "$T/err" && ! grep -q "stack deploy" "$LOG"; check "up: refuses while a failover to another board is active" $?
: > "$T/failover"; rm -f "$T/have_$(printf '%s' "$P" | tr -c 'A-Za-z0-9' '_')"; D up; code=$?; [ "$code" = 1 ] && grep -q "is not on this board" "$T/err" && grep -q "push-images.sh" "$T/err" && ! grep -q "stack deploy" "$LOG"; check "up: refuses when an image has not been loaded here, and says how" $?
img_have "$P"; GALKINA_IMAGE=localhost/pipe-apps/galkina:newer-arm64 D up; [ $? = 1 ] && grep -q "galkina:newer-arm64 is not on this board" "$T/err"; check "up: GALKINA_IMAGE overrides the pinned default (and is checked the same way)" $?
D status; [ $? = 0 ] && grep -q "docker stack services apps" "$LOG"; check "status: lists the stack's services" $?
D down; [ $? = 0 ] && grep -q "docker stack rm apps" "$LOG" && grep -q "network apps-net and the images are left" "$T/out"; check "down: removes the stack and says what stays" $?
D; [ $? = 2 ]; check "no command: usage, exit 2" $?

echo; echo "passed $NPASS, failed $NFAIL"; [ "$NFAIL" -eq 0 ]
