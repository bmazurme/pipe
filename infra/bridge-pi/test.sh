#!/usr/bin/env bash
#
# Tests for secrets.sh with HOME pointed at a temp dir (the real ~/.pipe is never touched):  bash infra/bridge-pi/test.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
PASS=0; FAILED=0
export HOME="$T/home"
mkdir -p "$HOME"
FILE="$HOME/.pipe/bridge.env"
# a fake openssl: the test needs neither the real binary nor real randomness
mkdir -p "$T/bin"
printf '#!/usr/bin/env bash\necho "fake-$RANDOM$RANDOM$RANDOM$RANDOM"\n' > "$T/bin/openssl"
chmod +x "$T/bin/openssl"
export PATH="$T/bin:$PATH"

run() { bash "$HERE/secrets.sh" "$@" > "$T/stdout" 2> "$T/stderr"; echo $? > "$T/code"; }
setv() { printf '%s\n' "$2" | bash "$HERE/secrets.sh" set "$1" > "$T/stdout" 2> "$T/stderr"; echo $? > "$T/code"; }
check() { if [ "$2" -eq 0 ]; then PASS=$((PASS + 1)); echo "ok   $1"; else FAILED=$((FAILED + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/stderr"; fi; }
mode() { stat -c %a "$FILE" 2>/dev/null || stat -f %Lp "$FILE"; }
val() { grep "^$1=" "$FILE" | cut -d= -f2-; }

run init
[ "$(cat "$T/code")" = 0 ]; check "init: exit 0" $?
n=0; for k in POSTGRES_PASSWORD JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY; do [ "$(grep -c "^$k=." "$FILE")" = 1 ] && n=$((n + 1)); done
[ "$n" = 4 ]; check "init: generates all four keys, one line each" $?
[ "$(mode)" = 600 ]; check "init: file is mode 600" $?

cp "$FILE" "$T/before"
run init
cmp -s "$FILE" "$T/before" && grep -q 'already set' "$T/stdout"; check "a second init leaves the keys byte-identical" $?
[ "$(mode)" = 600 ]; check "second init: file is mode 600" $?

setv YANDEX_ID first
[ "$(cat "$T/code")" = 0 ] && [ "$(val YANDEX_ID)" = first ] && [ "$(mode)" = 600 ]; check "set stores a value, file stays mode 600" $?
setv YANDEX_ID second
[ "$(cat "$T/code")" = 0 ] && [ "$(grep -c '^YANDEX_ID=' "$FILE")" = 1 ] && [ "$(val YANDEX_ID)" = second ]; check "set replaces an existing key without duplicating the line" $?
cmp -s <(grep -v '^YANDEX_ID=' "$FILE") "$T/before"; check "set leaves the other keys untouched" $?
[ "$(mode)" = 600 ]; check "after replacing: file is mode 600" $?

cp "$FILE" "$T/before_reject"
setv YANDEX_ID ""
[ "$(cat "$T/code")" = 1 ] && cmp -s "$FILE" "$T/before_reject"; check "set rejects an empty value: exit 1, file unchanged" $?
setv YANDEX_ID "   "
[ "$(cat "$T/code")" = 1 ] && cmp -s "$FILE" "$T/before_reject"; check "set rejects a whitespace-only value: exit 1, file unchanged" $?
setv YANDEX_ID "abc def"
[ "$(cat "$T/code")" = 1 ] && cmp -s "$FILE" "$T/before_reject"; check "set rejects a value with inner whitespace: exit 1, file unchanged" $?
setv YANDEX_ID $'abc\tdef'
[ "$(cat "$T/code")" = 1 ] && cmp -s "$FILE" "$T/before_reject"; check "set rejects a value with a tab: exit 1, file unchanged" $?
[ "$(mode)" = 600 ]; check "after rejections: file is mode 600" $?

run check
out="$(cat "$T/stdout" "$T/stderr")"
[ "$(cat "$T/code")" = 0 ] && grep -q 'MISSING  YANDEX_SECRET' "$T/stdout" && grep -q 'set      YANDEX_ID' "$T/stdout"; check "check reports set and missing keys by name" $?
rm -f "$FILE"; bash "$HERE/secrets.sh" init > /dev/null 2>&1; run check
grep -q 'MISSING  YANDEX_ID' "$T/stdout"; check "check output contains MISSING YANDEX_ID" $?
setv YANDEX_SECRET "s3cr3t-value_XYZ"; run check
leak=0; out="$(cat "$T/stdout" "$T/stderr")"
while IFS='=' read -r _ v; do [ -n "$v" ] && case "$out" in *"$v"*) leak=1;; esac; done < "$FILE"
[ "$leak" = 0 ] && grep -q 'set      YANDEX_SECRET' "$T/stdout"; check "check never prints any stored value" $?
[ "$(mode)" = 600 ]; check "after check: file is mode 600" $?

[ -z "$(find "$HOME/.pipe" -name '.env.*')" ]; check "no temp files left behind in the secrets dir" $?

run bogus
[ "$(cat "$T/code")" = 2 ]; check "an unknown command: usage, exit 2" $?

# deploy-worker.sh with a fake docker: what it asks `docker stack deploy` for, and the mode it remembers in worker-mode
printf '#!/usr/bin/env bash\ncase "$1 $2" in\n  "stack deploy") { echo "replicas=$WORKER_REPLICAS tag=${IMAGE_TAG:-} file=$*"; echo "apps=${APPS_MODE-unset}"; echo "homelab=${HOME_LAB_MODE-unset}"; } >> "$DEPLOY_LOG" ;;\n  "network inspect") [ -z "${FAKE_NO_NETWORK:-}" ] || exit 1; exit 0 ;;\n  "network create") echo "$*" >> "$NET_LOG" ;;\n  "node ls") [ -z "${FAKE_LEADER_SITE+x}" ] || echo n1 ;;\n  "node inspect") echo "ubuntu-white ${FAKE_LEADER_SITE:-}" ;;\nesac\nexit 0\n' > "$T/bin/docker"
chmod +x "$T/bin/docker"
command -v sha256sum > /dev/null 2>&1 || { printf '#!/bin/sh\nshasum -a 256 "$@"\n' > "$T/bin/sha256sum"; chmod +x "$T/bin/sha256sum"; }
export DEPLOY_LOG="$T/deploy.log" NET_LOG="$T/net.log"
printf '{}' > "$HOME/.pipe/xray-client.json"
[ -f "$FILE" ] || : > "$FILE"
dw() { : > "$DEPLOY_LOG"; bash "$HERE/deploy-worker.sh" "$@" > "$T/stdout" 2> "$T/stderr"; echo $? > "$T/code"; }
mfile="$HOME/.pipe/worker-mode"

dw --none ghcr stable
[ "$(cat "$T/code")" = 0 ] && grep -q '^replicas=0 tag=[^ ]* file=stack deploy .* -c worker-managed-pi.yml bridgew' "$DEPLOY_LOG"; check "deploy-worker --none: deploys the stack with the worker at 0 replicas" $?
[ "$(cat "$mfile")" = none ]; check "deploy-worker --none: remembers it (autodeploy's later runs stay at 0)" $?
dw ghcr stable
grep -q '^replicas=0 ' "$DEPLOY_LOG" && [ "$(cat "$mfile")" = none ]; check "deploy-worker with no flag after --none: still 0 replicas, still none" $?
dw --managed ghcr stable
grep -q '^replicas=1 ' "$DEPLOY_LOG" && [ "$(cat "$mfile")" = managed ]; check "deploy-worker --managed brings the worker back (1 replica)" $?
dw ghcr stable
grep -q '^replicas=1 ' "$DEPLOY_LOG" && [ "$(cat "$mfile")" = managed ]; check "deploy-worker with no flag after --managed: managed, 1 replica" $?
grep -q 'replicas: ${WORKER_REPLICAS:-1}' worker-managed-pi.yml 2> /dev/null || grep -q 'replicas: ${WORKER_REPLICAS:-1}' "$HERE/worker-managed-pi.yml"; check "both stack files take the worker's replica count from WORKER_REPLICAS" $?
[ "$(grep -c 'replicas: ${WORKER_REPLICAS:-1}' "$HERE/worker-pi.yml")" = 1 ]; check "worker-pi.yml too" $?

# deploy.sh: the image source must be named (a bare run once deployed an old local tag over a newer release)
for k in POSTGRES_PASSWORD JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY EMAILS; do printf '%s=x\n' "$k" >> "$HOME/.pipe/bridge.env"; done
printf 'oldtag\n' > "$HOME/.pipe/image-tag"
dd_() { : > "$DEPLOY_LOG"; bash "$HERE/deploy.sh" "$@" > "$T/stdout" 2> "$T/stderr"; echo $? > "$T/code"; }

dd_
[ "$(cat "$T/code")" = 2 ] && [ ! -s "$DEPLOY_LOG" ] && grep -q 'ghcr' "$T/stderr"; check "deploy.sh with no argument: usage, exit 2, nothing deployed" $?
dd_ latest
[ "$(cat "$T/code")" = 2 ] && [ ! -s "$DEPLOY_LOG" ]; check "deploy.sh with an unknown word: refused, nothing deployed" $?
dd_ ghcr
[ "$(cat "$T/code")" = 2 ] && [ ! -s "$DEPLOY_LOG" ] && grep -q 'ghcr <tag>' "$T/stderr"; check "deploy.sh ghcr without a tag: usage, exit 2, nothing deployed (no silent «latest»)" $?
dd_ ghcr stable
[ "$(cat "$T/code")" = 0 ] && grep -q 'tag=stable ' "$DEPLOY_LOG"; check "deploy.sh ghcr stable: deploys that tag" $?
dd_ local
[ "$(cat "$T/code")" = 0 ] && grep -q 'tag=oldtag ' "$DEPLOY_LOG" && grep -q 'LOCAL images tagged oldtag' "$T/stderr"; check "deploy.sh local: deploys the local tag and says so" $?
dd_ status
[ "$(cat "$T/code")" = 0 ] && [ ! -s "$DEPLOY_LOG" ]; check "deploy.sh status still works without deploying" $?

# The cloud VM leads (node label leader-site, put by infra/failover/switch-to-vm.sh): this board must not deploy a second leader
FAKE_LEADER_SITE=vm dd_ ghcr stable
[ "$(cat "$T/code")" = 1 ] && [ ! -s "$DEPLOY_LOG" ] && grep -q 'the site «vm» leads' "$T/stderr"; check "deploy.sh: a node labelled leader-site=vm → refused, nothing deployed, says why" $?
FAKE_LEADER_SITE=pi dd_ ghcr stable
[ "$(cat "$T/code")" = 0 ] && grep -q 'tag=stable ' "$DEPLOY_LOG"; check "deploy.sh: leader-site=pi is the normal state — deploys" $?
FAKE_LEADER_SITE= dd_ ghcr stable
[ "$(cat "$T/code")" = 0 ] && grep -q 'tag=stable ' "$DEPLOY_LOG"; check "deploy.sh: an empty leader-site label — deploys" $?

# The sites that moved off the VM (stack `apps`): Caddy joins the shared network, and APPS_MODE switches their blocks on
: > "$NET_LOG"; FAKE_NO_NETWORK=1 dd_ ghcr stable
[ "$(cat "$T/code")" = 0 ] && grep -q 'network create -d overlay --attachable apps-net' "$NET_LOG"; check "deploy.sh creates the shared network apps-net when it is missing" $?
: > "$NET_LOG"; dd_ ghcr stable
[ "$(cat "$T/code")" = 0 ] && ! grep -q . "$NET_LOG"; check "deploy.sh leaves apps-net alone when it exists" $?
grep -q '^apps=unset$' "$DEPLOY_LOG"; check "no APPS_MODE in bridge.env: nothing is exported (the stack file's default, apps_off, applies)" $?
printf 'APPS_MODE=apps_on\n' >> "$HOME/.pipe/bridge.env"; dd_ ghcr stable
[ "$(cat "$T/code")" = 0 ] && grep -q '^apps=apps_on$' "$DEPLOY_LOG"; check "APPS_MODE=apps_on in bridge.env reaches the stack deploy" $?
grep -v '^APPS_MODE=' "$HOME/.pipe/bridge.env" > "$T/env.tmp"; cp "$T/env.tmp" "$HOME/.pipe/bridge.env"
printf 'APPS_MODE=on\n' >> "$HOME/.pipe/bridge.env"; dd_ ghcr stable
[ "$(cat "$T/code")" = 1 ] && [ ! -s "$DEPLOY_LOG" ] && grep -q 'apps_off or apps_on' "$T/stderr"; check "a misspelt APPS_MODE stops the deploy before anything is touched (Caddy would not start on it)" $?
grep -v '^APPS_MODE=' "$HOME/.pipe/bridge.env" > "$T/env.tmp"; cp "$T/env.tmp" "$HOME/.pipe/bridge.env"
printf 'APPS_MODE=\n' >> "$HOME/.pipe/bridge.env"; dd_ ghcr stable
[ "$(cat "$T/code")" = 0 ] && grep -q 'tag=stable ' "$DEPLOY_LOG"; check "an empty APPS_MODE is the same as none (the stack file's default fills it in)" $?
grep -v '^APPS_MODE=' "$HOME/.pipe/bridge.env" > "$T/env.tmp"; cp "$T/env.tmp" "$HOME/.pipe/bridge.env"
grep -q 'APPS_MODE: ${APPS_MODE:-apps_off}' "$HERE/bridge-pi.yml"; check "bridge-pi.yml: APPS_MODE defaults to apps_off and is never empty (an empty import makes Caddy fail)" $?
awk '/^  caddy:/{f=1} f&&/^  docker-proxy:/{f=0} f' "$HERE/bridge-pi.yml" | grep -q '      - apps-net'; check "bridge-pi.yml: Caddy joins apps-net" $?
awk '/^networks:/{f=1} f' "$HERE/bridge-pi.yml" | grep -A1 '^  apps-net:' | grep -q 'external: true'; check "bridge-pi.yml: apps-net is external (the stack apps shares it)" $?
grep -q '^import {$APPS_MODE:apps_off}$' "$HERE/Caddyfile" && grep -q '^(apps_off) {' "$HERE/Caddyfile" && grep -q '^(apps_on) {' "$HERE/Caddyfile"; check "Caddyfile: the sites are behind an apps_on/apps_off switch that defaults to off" $?
for up in galkina:3000 places-front:80 places-back:3000; do awk '/^\(apps_on\)/{f=1} f' "$HERE/Caddyfile" | grep -q "reverse_proxy $up "; check "Caddyfile apps_on: a site proxies to $up" $?; done

# The home-lab landing page: the same switch shape (a block asks for a certificate the moment it loads), Caddy serves plain files from the landing volume
grep -q '^homelab=unset$' "$DEPLOY_LOG"; check "no HOME_LAB_MODE in bridge.env: nothing is exported (the stack file's default, home_lab_off, applies)" $?
printf 'HOME_LAB_MODE=home_lab_on\n' >> "$HOME/.pipe/bridge.env"; dd_ ghcr stable
[ "$(cat "$T/code")" = 0 ] && grep -q '^homelab=home_lab_on$' "$DEPLOY_LOG"; check "HOME_LAB_MODE=home_lab_on in bridge.env reaches the stack deploy" $?
grep -v '^HOME_LAB_MODE=' "$HOME/.pipe/bridge.env" > "$T/env.tmp"; cp "$T/env.tmp" "$HOME/.pipe/bridge.env"
printf 'HOME_LAB_MODE=on\n' >> "$HOME/.pipe/bridge.env"; dd_ ghcr stable
[ "$(cat "$T/code")" = 1 ] && [ ! -s "$DEPLOY_LOG" ] && grep -q 'home_lab_off or home_lab_on' "$T/stderr"; check "a misspelt HOME_LAB_MODE stops the deploy before anything is touched" $?
grep -v '^HOME_LAB_MODE=' "$HOME/.pipe/bridge.env" > "$T/env.tmp"; cp "$T/env.tmp" "$HOME/.pipe/bridge.env"
printf 'HOME_LAB_MODE=\n' >> "$HOME/.pipe/bridge.env"; dd_ ghcr stable
[ "$(cat "$T/code")" = 0 ] && grep -q 'tag=stable ' "$DEPLOY_LOG"; check "an empty HOME_LAB_MODE is the same as none" $?
grep -v '^HOME_LAB_MODE=' "$HOME/.pipe/bridge.env" > "$T/env.tmp"; cp "$T/env.tmp" "$HOME/.pipe/bridge.env"
grep -q 'HOME_LAB_MODE: ${HOME_LAB_MODE:-home_lab_off}' "$HERE/bridge-pi.yml"; check "bridge-pi.yml: HOME_LAB_MODE defaults to home_lab_off and is never empty" $?
grep -q '^import {$HOME_LAB_MODE:home_lab_off}$' "$HERE/Caddyfile" && grep -q '^(home_lab_off) {' "$HERE/Caddyfile" && grep -q '^(home_lab_on) {' "$HERE/Caddyfile"; check "Caddyfile: the home-lab site is behind a home_lab_on/home_lab_off switch that defaults to off" $?
awk '/^\(home_lab_on\)/{f=1} f' "$HERE/Caddyfile" | grep -q 'root \* /srv/landing/sites/home-lab'; check "Caddyfile home_lab_on: serves the sites/home-lab symlink of the landing volume" $?

# deploy-worker.sh: the image source must be named too (R3) — a bare run used to take whatever local worker tag was left
printf 'oldworker\n' > "$HOME/.pipe/worker-image-tag"
rm -f "$mfile"
dw
[ "$(cat "$T/code")" = 2 ] && [ ! -s "$DEPLOY_LOG" ] && grep -q 'ghcr <tag>' "$T/stderr" && [ ! -e "$mfile" ]; check "deploy-worker with no argument: usage, exit 2, nothing deployed, no mode remembered" $?
dw --managed
[ "$(cat "$T/code")" = 2 ] && [ ! -s "$DEPLOY_LOG" ] && [ ! -e "$mfile" ]; check "deploy-worker --managed with no source: refused, nothing deployed, the mode is not changed" $?
dw ghcr
[ "$(cat "$T/code")" = 2 ] && [ ! -s "$DEPLOY_LOG" ]; check "deploy-worker ghcr without a tag: refused (no silent «latest»)" $?
dw latest
[ "$(cat "$T/code")" = 2 ] && [ ! -s "$DEPLOY_LOG" ]; check "deploy-worker with an unknown word: refused" $?
dw --managed local
[ "$(cat "$T/code")" = 0 ] && grep -q '^replicas=1 ' "$DEPLOY_LOG" && [ "$(cat "$mfile")" = managed ]; check "deploy-worker --managed local: deploys the node's own worker image, on request" $?
dw status
[ "$(cat "$T/code")" = 0 ] && [ ! -s "$DEPLOY_LOG" ]; check "deploy-worker status still works without deploying" $?

echo; echo "passed $PASS, failed $FAILED"
[ "$FAILED" -eq 0 ]
