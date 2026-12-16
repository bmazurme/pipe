#!/usr/bin/env bash
#
# Tests for vpn-sync.sh and its installer with fake docker / curl / notify (nothing outside a temp directory is touched):  bash infra/vpn-sync/test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "${T:?}"' EXIT
PASS=0; FAILED=0; BIN="$T/bin"; FIX="$T/fix"; mkdir -p "$BIN" "$FIX" "$T/home/.pipe" "$T/state"; export PATH="$BIN:$PATH" FIX
check() { if [ "$2" -eq 0 ]; then PASS=$((PASS + 1)); echo "ok   $1"; else FAILED=$((FAILED + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" 2>/dev/null | head -12; fi; }

mk() { echo "vless://11111111-2222-3333-4444-55555555555$1@203.0.113.$1:443?type=tcp&security=reality&encryption=none&flow=xtls-rprx-vision&fp=chrome&sni=example.com&sid=ab$1&pbk=PUBKEY$1#n$1"; }

# ---- fakes
cat > "$BIN/flock" <<'SH'
#!/usr/bin/env bash
[ -f "$FIX/locked" ] && exit 1; exit 0
SH
cat > "$BIN/getent" <<'SH'
#!/usr/bin/env bash
echo "pi:x:1000:1000::$T_HOME:/bin/bash"
SH
cat > "$BIN/install" <<'SH'
#!/usr/bin/env bash
# `install -m 600 -o pi src dst` without the owner (the test is not root)
args=(); while [ $# -gt 0 ]; do case "$1" in -o) shift 2;; *) args+=("$1"); shift;; esac; done
exec /usr/bin/install "${args[@]}"
SH
cat > "$BIN/curl" <<'SH'
#!/usr/bin/env bash
# the pool endpoint, with the key as a curl config on stdin
cfg=""; case " $* " in *" -K - "*) cfg="$(cat)";; esac
out=""; prev=""; for a in "$@"; do [ "$prev" = -o ] && out="$a"; prev="$a"; done
echo "curl $* | $(printf '%s' "$cfg" | sed 's/Bearer .*/Bearer <key>/')" >> "$FIX/curl.log"
[ -f "$FIX/bridge-down" ] && { echo "curl: (7) Failed to connect" >&2; exit 7; }
printf '%s' "$(cat "$FIX/pool.json")" > "$out"
SH
cat > "$BIN/docker" <<'SH'
#!/usr/bin/env bash
echo "docker $*" >> "$FIX/docker.log"
case "$1 $2" in
  "info --format") [ -f "$FIX/not-manager" ] && echo false || echo true;;
  "service ls") cat "$FIX/services" 2>/dev/null;;
  "service inspect")
    case "$*" in
      *ContainerSpec.Image*) echo "ghcr.io/xtls/xray-core:latest@sha256:abc";;
      *Secrets*) cat "$FIX/current-secret-$3" 2>/dev/null;;
    esac;;
  "service update") [ -f "$FIX/update-fails" ] && { echo "update paused: task failed"; exit 1; }; echo "$*" >> "$FIX/updates";;
  "secret inspect")
    case "$*" in
      *--format*) # a label of the secret: the value, empty when there is none (or no such secret)
        name="$3"; case "$*" in *vpn-sync.key*) label=pipe.vpn-sync.key;; *) label=pipe.vpn-sync.at;; esac
        [ -f "$FIX/labels/$name" ] && sed -n "s/^$label=//p" "$FIX/labels/$name" | head -1; exit 0;;
      *) [ -f "$FIX/secrets/$3" ];;
    esac;;
  "secret create")
    shift 2; labels=(); while [ "$1" = --label ]; do labels+=("$2"); shift 2; done
    name="$1"; file="$2"; mkdir -p "$FIX/secrets" "$FIX/labels"; cp "$file" "$FIX/secrets/$name"; : > "$FIX/labels/$name"; for l in "${labels[@]}"; do echo "$l" >> "$FIX/labels/$name"; done;;
  "run --rm") [ -f "$FIX/xray-test-fails" ] && { echo "Failed to start: invalid config"; exit 23; }; exit 0;;
esac
SH
cat > "$BIN/notify" <<'SH'
#!/usr/bin/env bash
printf '%s\n--\n' "$1" >> "$FIX/sent"
SH
chmod +x "$BIN"/*
sent() { local n; n="$(grep -c '^--$' "$FIX/sent" 2>/dev/null)"; echo "${n:-0}"; }

export T_HOME="$T/home" PIPE_HOME="$T/home" PIPE_USER=pi STATE_DIR="$T/state" NOTIFY_CMD="$BIN/notify" MONITOR_LIB="$HERE/../monitor/monitor-lib.sh"
export VPN_SYNC_ENV="$T/none.env" VPN_SYNC_LOCK="$T/lock" AGENT_ENV="$T/agent.env" VLESS_TO_XRAY="$HERE/../bridge-pi/vless-to-xray.sh"
printf 'BRIDGE_API_URL=https://api.example\nBRIDGE_API_KEY=brk_secretkey\n' > "$AGENT_ENV"
reset() { rm -rf "${FIX:?}"/* "${T:?}/state"/*; mkdir -p "$FIX"; printf 'bridgew_vpn-client\n' > "$FIX/services"; echo "xray_client_config_old000000" > "$FIX/current-secret-bridgew_vpn-client"; rm -f "$T/home/.pipe/xray-client.json"; }
pool() { printf '{"links":[%s],"standby":[%s]}' "$1" "${2:-}" > "$FIX/pool.json"; }
q() { printf '"%s"' "$1"; }
sync() { "$HERE/vpn-sync.sh" "$@" > "$T/out" 2>&1; }

# ---------------------------------------------------------------- a link was added or removed on the VPN page
reset; pool "$(q "$(mk 1)"),$(q "$(mk 2)")"; echo '{}' > "$T/home/.pipe/xray-client.json"; sync; code=$?
[ "$code" = 0 ] && grep -q 'swapped xray_client_config_old000000 → xray_client_config_' "$T/out" && grep -q 'secret-rm xray_client_config_old000000' "$FIX/updates" && grep -q 'secret-add source=xray_client_config_[0-9a-f]\{12\},target=/usr/local/etc/xray/config.json' "$FIX/updates"
check "new links → the service is moved to a secret named after the new config, the old one removed" $?
grep -q "docker run --rm --user $(id -u):$(id -g) -v " "$FIX/docker.log"; check "the config is tested as the user that owns the file (the Xray image's own user cannot read a mode-600 file — the bug that stopped the first live pass)" $?
new="$(sed -n 's/.*secret-add source=\(xray_client_config_[0-9a-f]*\),.*/\1/p' "$FIX/updates")"
python3 -c "
import json,sys
c=json.load(open('$FIX/secrets/$new'))
assert len(c['outbounds'])>=2, 'a pool of two exits'
" 2>"$T/out"; check "…and the secret holds a pool of BOTH links (the same builder as vless-to-xray.sh)" $?
[ "$(sha256sum "$T/home/.pipe/xray-client.json" | cut -c1-12)" = "${new#xray_client_config_}" ]; check "the node's ~/.pipe/xray-client.json is rewritten with the same bytes — a release deploy finds the same secret name and changes nothing" $?
[ "$(stat -c %a "$T/home/.pipe/xray-client.json" 2>/dev/null || stat -f %Lp "$T/home/.pipe/xray-client.json")" = 600 ]; check "…mode 600 (it holds the keys)" $?
grep -q -- '--update-failure-action rollback' "$FIX/updates"; check "the swap rolls itself back if the new task does not come up" $?
[ "$(sent)" = 1 ] && grep -q 'переведён на актуальные ссылки со страницы VPN (2 шт.)' "$FIX/sent"; check "the change is announced (visible, not silent)" $?
! grep -q 'brk_secretkey' "$FIX/curl.log" "$FIX/docker.log" "$T/out"; check "the agent's key never reaches a command line, a log or the output (a curl config on stdin)" $?

# ---------------------------------------------------------------- nothing changed
cp "$FIX/secrets/$new" "$T/keep.json"; echo "$new" > "$FIX/current-secret-bridgew_vpn-client"; : > "$FIX/updates"; : > "$FIX/sent"
sync; code=$?; [ "$code" = 0 ] && grep -q 'up to date (2 links' "$T/out" && [ ! -s "$FIX/updates" ] && [ "$(sent)" = 0 ]; check "the same links again → nothing is touched and nothing is said (idempotent: every manager may run it)" $?

# ---------------------------------------------------------------- the service already runs the right secret (another manager swapped it), but THIS node's file is stale
echo '{"stale":true}' > "$T/home/.pipe/xray-client.json"; : > "$FIX/updates"; sync
grep -q 'up to date' "$T/out" && grep -q 'refreshed' "$T/out" && [ ! -s "$FIX/updates" ] && cmp -s "$T/home/.pipe/xray-client.json" "$FIX/secrets/$new"; check "up to date on the service but a stale ~/.pipe file on this node → the file is refreshed (else the next release deploy here brings the old pool back)" $?
sync; ! grep -q 'refreshed' "$T/out"; check "…and an equal file is left alone" $?
rm -f "$T/home/.pipe/xray-client.json"; sync; [ ! -f "$T/home/.pipe/xray-client.json" ]; check "a node with no such file (red, blue) does not get one" $?

# ---------------------------------------------------------------- a link removed
# the previous swap was a moment ago: age it past the minimum interval, as time would
f="$FIX/labels/$new"; [ ! -f "$f" ] || printf 'pipe.vpn-sync.key=%s\npipe.vpn-sync.at=%s\n' "$(sed -n 's/^pipe.vpn-sync.key=//p' "$f")" "$(( $(date +%s) - 1000 ))" > "$f"
pool "$(q "$(mk 2)")"; sync; grep -q 'swapped' "$T/out" && grep -q "secret-rm $new" "$FIX/updates"; check "a link deleted on the page → the config is rebuilt without it and swapped in" $?
python3 -c "
import json
c=json.load(open('$FIX/secrets/$(sed -n 's/.*secret-add source=\(xray_client_config_[0-9a-f]*\),.*/\1/p' "$FIX/updates" | tail -1)'))
assert len(c['outbounds'])==1
" 2>"$T/out"; check "…a single link gives the plain single-outbound config" $?

# ---------------------------------------------------------------- the failures are loud, and never replace a working config
reset; pool ""; : > "$FIX/updates"
sync; sync; sync; [ ! -s "$FIX/updates" ] && [ "$(sent)" = 1 ] && grep -q 'нет ни активной, ни резервной vless-ссылки' "$FIX/sent" && grep -q 'НЕ тронут' "$FIX/sent"; check "an empty pool never replaces the config; after 3 passes one message says so" $?
pool "" "$(q "$(mk 3)")"; sync; grep -q 'swapped' "$T/out"; check "only standby links on the page → they are used (a spare beats no proxy)" $?
reset; pool '"vmess://x","  ","hello"'; sync; sync; sync; [ ! -s "$FIX/updates" ]; check "junk that is not a vless:// link is ignored — and an all-junk pool is an empty one" $?
reset; pool "$(q "$(mk 1)")"; touch "$FIX/xray-test-fails"; sync; sync; [ ! -s "$FIX/updates" ] && [ ! -d "$FIX/secrets" ] && grep -q 'NOT applied' "$T/out" && [ "$(sent)" = 1 ] && grep -q 'не проходит проверку xray' "$FIX/sent"; check "a config that fails «xray run -test» is never applied, and two passes in a row raise a message" $?
reset; pool "$(q "$(mk 1)")"; touch "$FIX/update-fails"; sync; sync; grep -q 'the update failed' "$T/out" && [ "$(sent)" = 1 ] && grep -q 'откат сделан' "$FIX/sent" && [ ! -f "$T/home/.pipe/xray-client.json" ]; check "a swap that fails is reported, and the node's file is NOT rewritten (it still describes what runs)" $?
reset; pool "$(q "$(mk 1)")"; printf 'vless://u@h:1?security=tls&pbk=k&sni=s' > "$T/bad-links"; pool '"vless://u@h:1?security=tls&pbk=k&sni=s"'; sync; sync; [ ! -s "$FIX/updates" ] && [ "$(sent)" = 1 ] && grep -q 'не собирается конфиг' "$FIX/sent"; check "a link the builder rejects (not Reality) → no change, a message after two passes" $?

# ---------------------------------------------------------------- bridge is down: keep what runs, say so only when it lasts
reset; touch "$FIX/bridge-down"; for _ in 1 2 3; do UNREACHABLE_RUNS=4 sync; done; [ ! -s "$FIX/updates" ] && [ "$(sent)" = 0 ] && grep -q 'keeps the config it has' "$T/out"; check "bridge unreachable for a few passes: nothing changes, nothing is said (that is what a bridge outage looks like)" $?
UNREACHABLE_RUNS=4 sync; [ "$(sent)" = 1 ] && grep -q 'bridge не отдаёт список VPN-ссылок' "$FIX/sent"; check "…but when it lasts, ONE message says the pool is not arriving" $?
rm -f "$FIX/bridge-down"; pool "$(q "$(mk 1)")"; UNREACHABLE_RUNS=4 sync; grep -q 'снова отдаёт список' "$FIX/sent"; check "…and when it is back, that is said too" $?

# ---------------------------------------------------------------- where it does not belong / several stacks
reset; touch "$FIX/not-manager"; pool "$(q "$(mk 1)")"; sync; [ "$?" = 0 ] && grep -q 'not a Swarm manager' "$T/out" && [ ! -f "$FIX/curl.log" ]; check "a worker node does nothing (and does not even ask bridge)" $?
reset; : > "$FIX/services"; pool "$(q "$(mk 1)")"; sync; grep -q 'no vpn-client service' "$T/out" && [ ! -f "$FIX/curl.log" ]; check "a Swarm with no vpn-client does nothing" $?
reset; printf 'bridgew_vpn-client\nbridgew2_vpn-client\n' > "$FIX/services"; echo old2 > "$FIX/current-secret-bridgew2_vpn-client"; pool "$(q "$(mk 1)")"; : > "$T/home/.pipe/xray-client-bridgew2.json"; sync
[ "$(grep -c 'service update' "$FIX/docker.log")" = 2 ] && [ "$(grep -c 'curl ' "$FIX/curl.log")" = 1 ] && [ -s "$T/home/.pipe/xray-client-bridgew2.json" ]; check "every stack's vpn-client follows the page — asked once, and each stack's own file (-bridgew2) is refreshed" $?
reset; touch "$FIX/locked"; pool "$(q "$(mk 1)")"; sync; grep -q 'another pass is running' "$T/out" && [ ! -f "$FIX/curl.log" ]; check "a second pass while one runs does nothing" $?
reset; pool "$(q "$(mk 1)")"; sync --dry-run; grep -q 'would swap' "$T/out" && [ ! -s "$FIX/updates" ] && [ ! -d "$FIX/secrets" ] && [ "$(sent)" = 0 ]; check "--dry-run says what it would do and changes nothing" $?
reset; rm "$AGENT_ENV"; sync; [ "$?" = 1 ] && grep -q 'no .*boardagent.env\|no /' "$T/out" || grep -q 'cannot ask bridge' "$T/out"; check "without the board agent's key it says so" $?
printf 'BRIDGE_API_URL=https://api.example\nBRIDGE_API_KEY=brk_secretkey\n' > "$AGENT_ENV"

# ---------------------------------------------------------------- the page's «Резерв» connections ride behind the pool as a COLD standby (the drill: only the active link was in the home vpn-client)
reset; pool "$(q "$(mk 1)")" "$(q "$(mk 7)"),$(q "$(mk 8)")"; sync
newc="$(sed -n 's/.*secret-add source=\(xray_client_config_[0-9a-f]*\),.*/\1/p' "$FIX/updates" | tail -1)"
python3 -c "
import json
c=json.load(open('$FIX/secrets/$newc'))
tags=[o.get('tag') for o in c['outbounds']]
assert tags==['node-1','standby-1','standby-2','to-standby'], tags
b={x['tag']:x for x in c['routing']['balancers']}
assert b['pool']['fallbackTag']=='to-standby'
" 2>"$T/out"; check "active + standby on the page → the config has the ordinary link balanced and the standby cold behind it (not probed, used only when every ordinary link is dead)" $?
grep -q 'переведён на актуальные ссылки со страницы VPN (1 шт., резерв: 2)' "$FIX/sent"; check "…and the announcement says how many are ordinary and how many standby" $?
reset; pool "" "$(q "$(mk 7)")"; sync; newc="$(sed -n 's/.*secret-add source=\(xray_client_config_[0-9a-f]*\),.*/\1/p' "$FIX/updates" | tail -1)"
python3 -c "import json; c=json.load(open('$FIX/secrets/$newc')); assert 'to-standby' not in [o.get('tag') for o in c['outbounds']]" 2>"$T/out"; check "only standby links on the page → they ARE the pool (no empty primary with a fallback)" $?

# ---------------------------------------------------------------- every message says what to do
reset; pool ""; sync; sync; sync; grep -q 'ЧТО СДЕЛАТЬ: откройте https://bridge.ntlstl.dev/vpn' "$FIX/sent"; check "empty pool: the message says where to go and what to add" $?
reset; pool "$(q "$(mk 1)")"; touch "$FIX/xray-test-fails"; sync; sync; grep -q 'ЧТО СДЕЛАТЬ: на странице https://bridge.ntlstl.dev/vpn проверьте' "$FIX/sent"; check "xray -test failed: the message says which link to look at" $?
reset; pool "$(q "$(mk 1)")"; touch "$FIX/update-fails"; sync; sync; grep -q 'ЧТО СДЕЛАТЬ: на этом узле sudo docker service ps' "$FIX/sent"; check "swap failed: the message gives the commands to look with" $?
reset; pool "$(q "$(mk 1)")"; sync; grep -q 'ЧТО СДЕЛАТЬ: ничего' "$FIX/sent"; check "a change that was made: the message says nothing is needed" $?
reset; touch "$FIX/bridge-down"; for _ in 1 2 3 4; do UNREACHABLE_RUNS=4 sync; done; grep -q 'ЧТО СДЕЛАТЬ: 1) проверьте, отвечает ли bridge' "$FIX/sent"; check "bridge unreachable for long: the message says how to check and that it is expected during a switch" $?

# ---------------------------------------------------------------- the same links spelled differently are NOT a change (the 2026-12-11 flapping: a subscription's SNI differs on every request)
applied() { n2="$(sed -n 's/.*secret-add source=\(xray_client_config_[0-9a-f]*\),.*/\1/p' "$FIX/updates" | tail -1)"; echo "$n2" > "$FIX/current-secret-bridgew_vpn-client"; }
respell() { sed 's/sni=example.com/sni=rotated.example/'; }
reset; pool "$(q "$(mk 1)")" "$(q "$(mk 7)"),$(q "$(mk 8)")"; sync; applied; : > "$FIX/updates"; : > "$FIX/sent"
pool "$(q "$(mk 1)")" "$(q "$(mk 7 | respell)"),$(q "$(mk 8 | respell)")"; sync
[ ! -s "$FIX/updates" ] && grep -q 'only their spelling differs' "$T/out" && [ "$(sent)" = 0 ]; check "standby links with a DIFFERENT SNI (same servers) → no swap, no message: the proxy is not restarted for spelling" $?
pool "$(q "$(mk 1)")" "$(q "$(mk 8)"),$(q "$(mk 7)")"; sync; [ ! -s "$FIX/updates" ]; check "the standby links in another ORDER → no swap" $?
pool "$(q "$(mk 1 | respell)")" "$(q "$(mk 7)"),$(q "$(mk 8)")"; printf 'pipe.vpn-sync.key=%s\npipe.vpn-sync.at=%s\n' "$(sed -n 's/^pipe.vpn-sync.key=//p' "$FIX/labels/$(cat "$FIX/current-secret-bridgew_vpn-client")")" "$(( $(date +%s) - 1000 ))" > "$FIX/labels/$(cat "$FIX/current-secret-bridgew_vpn-client")"; sync
grep -q 'swapped' "$T/out"; check "an ORDINARY link's edit (its SNI changed on the page) IS a change → swapped, once the minimum interval has passed" $?
applied; : > "$FIX/updates"
pool "$(q "$(mk 1 | respell)")" "$(q "$(mk 7)"),$(q "$(mk 8)"),$(q "$(mk 9)")"; sync
[ ! -s "$FIX/updates" ] && grep -q 'changed again .* s after the last swap' "$T/out"; check "a change right after a swap waits (the guard: nothing may restart the proxy every minute)" $?
f="$FIX/labels/$(cat "$FIX/current-secret-bridgew_vpn-client")"; printf 'pipe.vpn-sync.key=%s\npipe.vpn-sync.at=%s\n' "$(sed -n 's/^pipe.vpn-sync.key=//p' "$f")" "$(( $(date +%s) - 1000 ))" > "$f"; sync
grep -q 'swapped' "$T/out"; check "…and goes through once the interval has passed — a standby server that is NEW is a real change" $?
grep -q -- '--label pipe.vpn-sync.key=' "$FIX/docker.log" && grep -q -- '--label pipe.vpn-sync.at=' "$FIX/docker.log"; check "every secret it creates carries the key and the time as labels (that is how every manager compares)" $?

# ---------------------------------------------------------------- a node with no vpn-client yet: --seed
reset; pool "$(q "$(mk 1)"),$(q "$(mk 2)")"; touch "$FIX/not-manager"; rm -f "$T/seeded.json"; sync --seed "$T/seeded.json"; code=$?
[ "$code" = 0 ] && grep -q 'wrote .*seeded.json from the VPN page (2 links)' "$T/out" && python3 -c "import json; assert len(json.load(open('$T/seeded.json'))['outbounds'])>=2" && [ ! -f "$FIX/updates" ] && ! grep -q 'service' "$FIX/docker.log" 2>/dev/null
check "--seed writes the pool to the file and touches no service (works on a node that is not a manager and has no vpn-client)" $?
[ "$(stat -c %a "$T/seeded.json" 2>/dev/null || stat -f %Lp "$T/seeded.json")" = 600 ]; check "--seed: the file is mode 600" $?
reset; pool ""; rm -f "$T/seeded.json"; sync --seed "$T/seeded.json"; [ ! -f "$T/seeded.json" ]; check "--seed with an empty pool writes nothing" $?
reset; touch "$FIX/bridge-down"; rm -f "$T/seeded.json"; sync --seed "$T/seeded.json"; [ ! -f "$T/seeded.json" ] && [ "$?" != 2 ]; check "--seed with bridge down writes nothing" $?
sync --seed; [ "$?" = 1 ] || [ "$?" = 2 ]; check "--seed without a file is refused" $?
sync --bogus; [ "$?" = 2 ]; check "an unknown argument is refused" $?

# ---------------------------------------------------------------- installer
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
reset; rm -rf "${T:?}/root"; inst; c=$?
[ $c -eq 0 ] && [ -x "$T/root/usr/local/lib/pipe-vpn-sync/vpn-sync.sh" ] && [ -x "$T/root/usr/local/lib/pipe-vpn-sync/vless-to-xray.sh" ] && grep -q 'OnUnitActiveSec=1min' "$T/root/etc/systemd/system/pipe-vpn-sync.timer" && grep -q 'enable --now pipe-vpn-sync.timer' "$FIX/sc"; check "install: the script, its builder and a one-minute timer" $?
inst; [ $? -eq 0 ]; check "install: idempotent" $?
reset; rm -rf "${T:?}/root"; inst --dry-run; [ ! -d "$T/root" ] && [ ! -f "$FIX/sc" ] && grep -q 'would' "$T/out"; check "install: a dry run changes nothing" $?
inst --bogus; [ $? -eq 2 ]; check "install: an unknown argument is refused" $?

echo; echo "$PASS passed, $FAILED failed"; [ "$FAILED" -eq 0 ]
