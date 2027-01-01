#!/usr/bin/env bash
#
# Tests for make-config.sh and install.sh (fake xray x25519 / docker / ufw / ss / curl; nothing outside a temp directory is touched):
#   bash infra/yc-relay/test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
PASS=0; FAILED=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then PASS=$((PASS + 1)); echo "ok   $1"; else FAILED=$((FAILED + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/err" 2>/dev/null | head -8; fi; }
PRIV="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"; PUB="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
export XRAY_X25519_CMD="printf 'Private key: $PRIV\nPublic key: $PUB\n'"

mk() { echo "vless://11111111-2222-3333-4444-55555555555$1@203.0.113.$1:443?type=tcp&security=reality&encryption=none&flow=xtls-rprx-vision&fp=chrome&sni=example.com&sid=ab$1&pbk=PUBKEY$1#n$1"; }
gen() { OUT_DIR="$T/out" bash "$HERE/make-config.sh" "$@" > "$T/stdout" 2> "$T/err"; }
py() { python3 -c "import json; c=json.load(open('$T/out/config.json')); $1"; }

# ---- the config
{ mk 1; echo "# note"; mk 2; echo "vmess://x@h:1"; echo "vless://u@h:1?security=tls&pbk=k&sni=s"; } > "$T/exits.txt"
gen "$T/exits.txt"; code=$?
[ "$code" = 0 ] && grep -q "pool of 2 exit(s): 203.0.113.1:443, 203.0.113.2:443; 2 other line(s) skipped" "$T/stdout"; check "exits: reality/tcp links make the pool, other protocols are skipped and counted" $?
py "i=c['inbounds'][0]; assert i['protocol']=='vless' and i['port']==8443 and i['tag']=='in'; r=i['streamSettings']['realitySettings']; assert r['privateKey']=='$PRIV' and r['serverNames']==['ya.ru'] and r['dest']=='ya.ru:443' and len(r['shortIds'][0])==16; assert i['settings']['clients'][0]['flow']=='xtls-rprx-vision' and i['settings']['decryption']=='none'" 2>"$T/err"; check "inbound: a Reality server on 8443 that looks like the SNI, with the private key and a short id" $?
py "assert [o['tag'] for o in c['outbounds']]==['node-1','node-2']; assert c['outbounds'][1]['settings']['vnext'][0]['address']=='203.0.113.2'; assert c['outbounds'][0]['streamSettings']['realitySettings']['publicKey']=='PUBKEY1' and c['outbounds'][0]['streamSettings']['realitySettings']['fingerprint']=='firefox'" 2>"$T/err"; check "outbounds: one per exit, each with its own keys, the firefox fingerprint" $?
py "assert c['routing']['balancers'][0]=={'tag':'pool','selector':['node-'],'strategy':{'type':'leastPing'},'fallbackTag':'node-1'}; assert c['routing']['rules']==[{'type':'field','inboundTag':['in'],'balancerTag':'pool'}]; assert c['observatory']['probeInterval']=='1m'" 2>"$T/err"; check "routing: everything from the relay inbound goes to the leastPing pool, probed each minute" $?
link="$(cat "$T/out/client-link.txt")"
cid="$(python3 -c "import json; print(json.load(open('$T/out/config.json'))['inbounds'][0]['settings']['clients'][0]['id'])")"
sid="$(python3 -c "import json; print(json.load(open('$T/out/config.json'))['inbounds'][0]['streamSettings']['realitySettings']['shortIds'][0])")"
[ "$link" = "vless://$cid@89.169.132.49:8443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=ya.ru&fp=firefox&pbk=$PUB&sid=$sid&type=tcp#yc-relay" ]; check "client link: the relay's address, the same client id, the PUBLIC key and short id" $?
! grep -q "$PRIV" "$T/out/client-link.txt" && ! grep -q "client-link" <(grep -v "^wrote" "$T/stdout") && ! grep -q "$cid" "$T/stdout" && ! grep -q "$PRIV" "$T/stdout"; check "the private key is only in config.json; the link and the client id are never printed" $?
[ "$(stat -c %a "$T/out/config.json" 2>/dev/null || stat -f %Lp "$T/out/config.json")" = 600 ] && [ "$(stat -c %a "$T/out/client-link.txt" 2>/dev/null || stat -f %Lp "$T/out/client-link.txt")" = 600 ] && [ "$(stat -c %a "$T/out" 2>/dev/null || stat -f %Lp "$T/out")" = 700 ]; check "files are mode 600, the directory 700" $?
PORT=9443 SNI=www.example.org RELAY_HOST=198.51.100.7 FINGERPRINT=safari gen "$T/exits.txt"
py "i=c['inbounds'][0]; assert i['port']==9443 and i['streamSettings']['realitySettings']['serverNames']==['www.example.org']; assert c['outbounds'][0]['streamSettings']['realitySettings']['fingerprint']=='safari'" 2>"$T/err"; grep -q '@198.51.100.7:9443?' "$T/out/client-link.txt"; check "PORT, SNI, RELAY_HOST and FINGERPRINT are honoured" $?

# ---- inputs: the prompt, a base64 subscription, a subscription URL
{ mk 3; } | gen; py "assert c['outbounds'][0]['settings']['vnext'][0]['address']=='203.0.113.3'" 2>"$T/err"; check "links pasted at the hidden prompt work" $?
{ mk 4; mk 5; } | base64 | tr -d '\n' > "$T/sub.b64"; gen "$T/sub.b64"; py "assert len(c['outbounds'])==2" 2>"$T/err"; check "a base64 subscription is decoded" $?
cat > "$BIN/curl" <<SH
#!/usr/bin/env bash
cat "$T/sub.b64"
SH
chmod +x "$BIN/curl"; echo "https://sub.example/list?token=SECRET" > "$T/url.txt"; gen "$T/url.txt"; code=$?
py "assert len(c['outbounds'])==2" 2>"$T/err"; [ "$code" = 0 ] && ! grep -q SECRET "$T/stdout" "$T/err"; check "a subscription URL is fetched here and never echoed" $?

# ---- a re-run keeps the keys (the link in bridge stays valid) unless --rotate
PRIV2="cccccccccccccccccccccccccccccccccccccccccccc"; PUB2="dddddddddddddddddddddddddddddddddddddddddddd"
rm -rf "$T/out"; mk 1 > "$T/a.txt"; { mk 1; mk 2; } > "$T/b.txt"
gen "$T/a.txt"; link1="$(cat "$T/out/client-link.txt")"
XRAY_X25519_CMD="false" gen "$T/b.txt"; code=$?   # asking xray for keys would fail here: a re-run must not even try
[ "$code" = 0 ] && [ "$link1" = "$(cat "$T/out/client-link.txt")" ] && grep -q "KEPT — the link is the same as before" "$T/stdout"; check "re-run: keys, client id and short id are kept, the link is byte-for-byte the same" $?
py "i=c['inbounds'][0]; assert i['streamSettings']['realitySettings']['privateKey']=='$PRIV' and len(c['outbounds'])==2" 2>"$T/err"; check "re-run: the pool is the new one, the private key the old one" $?
PORT=9444 XRAY_X25519_CMD="false" gen "$T/b.txt"; code=$?
[ "$code" = 0 ] && grep -q "KEPT, but the address, port, SNI or fingerprint changed" "$T/stdout" && grep -q "pbk=$PUB&" "$T/out/client-link.txt" && grep -q ":9444?" "$T/out/client-link.txt"; check "re-run with another port: keys kept, the link changes and the message says to edit bridge" $?
XRAY_X25519_CMD="printf 'Private key: $PRIV2\nPublic key: $PUB2\n'" gen --rotate "$T/b.txt"; code=$?
[ "$code" = 0 ] && grep -q "NEW — the link changed" "$T/stdout" && grep -q "pbk=$PUB2&" "$T/out/client-link.txt" && [ "$link1" != "$(cat "$T/out/client-link.txt")" ]; check "--rotate makes new keys and a new client id" $?
cid="$(python3 -c "import json; print(json.load(open('$T/out/config.json'))['inbounds'][0]['settings']['clients'][0]['id'])")"
sed -i.bak "s/$cid/00000000-0000-0000-0000-000000000000/" "$T/out/client-link.txt"
gen "$T/b.txt"; code=$?
[ "$code" = 0 ] && grep -q "NEW" "$T/stdout" && ! grep -q "00000000-0000-0000-0000-000000000000" "$T/out/client-link.txt" && grep -q "pbk=$PUB&" "$T/out/client-link.txt"; check "a config and a link that disagree are not trusted: new keys are made" $?
rm -rf "$T/out"; gen --nonsense "$T/b.txt"; [ $? != 0 ] && grep -q "unknown option" "$T/err"; check "an unknown option is refused" $?

# ---- refusals, and nothing written
for case in "empty|" "garbage|hello world" "no reality|vless://u@h:1?security=tls&pbk=k&sni=s" "only vmess|vmess://abc"; do
  name="${case%%|*}"; body="${case#*|}"; rm -rf "$T/out"; printf '%s\n' "$body" > "$T/bad.txt"
  gen "$T/bad.txt"; code=$?
  [ "$code" != 0 ] && [ ! -e "$T/out/config.json" ]; check "refuses: $name (and writes no config)" $?
done
mk 1 > "$T/ok.txt"; rm -rf "$T/out"
PORT=443 gen "$T/ok.txt"; [ $? != 0 ] && [ ! -e "$T/out/config.json" ]; check "refuses port 443 (the sites on this VM own it)" $?
XRAY_X25519_CMD="echo nonsense" gen "$T/ok.txt"; [ $? != 0 ] && [ ! -e "$T/out/config.json" ]; check "refuses when the key pair cannot be read" $?
XRAY_X25519_CMD="printf 'PrivateKey: $PRIV\nPassword (PublicKey): $PUB\nHash32: zzzz\n'" gen "$T/ok.txt"; [ $? = 0 ]; check "reads the newer key output format (PrivateKey / Password (PublicKey))" $?

# ---- install.sh (fake docker, ufw, ss, id)
LOG="$T/calls.log"; : > "$LOG"
for tool in docker ufw; do printf '#!/usr/bin/env bash\necho "%s $*" >> "%s"\n[ "$1" = ps ] && exit 0\nexit 0\n' "$tool" "$LOG" > "$BIN/$tool"; chmod +x "$BIN/$tool"; done
printf '#!/usr/bin/env bash\nexit 0\n' > "$BIN/ss"; chmod +x "$BIN/ss"
printf '#!/usr/bin/env bash\necho "chown $*" >> "%s"\n' "$LOG" > "$BIN/chown"; chmod +x "$BIN/chown"
printf '#!/usr/bin/env bash\necho 0\n' > "$BIN/id"; chmod +x "$BIN/id"
rm -rf "$T/out"; mk 1 > "$T/ok.txt"; gen "$T/ok.txt"
inst() { OUT_DIR="$T/out" bash "$HERE/install.sh" "$@" > "$T/stdout" 2> "$T/err"; }
inst --dry-run; code=$?
[ "$code" = 0 ] && grep -q "would: ufw allow 8443/tcp" "$T/stdout" && [ ! -s "$LOG" ]; check "--dry-run says what it would do and does nothing" $?
: > "$LOG"; inst; code=$?
[ "$code" = 0 ] && grep -q "run --rm .*run -test" "$LOG" && grep -q "run -d --name pipe-yc-relay --restart always --network host --memory 128m --cap-drop ALL" "$LOG" && grep -q "ufw allow 8443/tcp" "$LOG"; check "install: tests the config, then starts a restart-always host-network container with a memory limit and opens the port" $?
grep -q "chown 65532:65532 $T/out/config.json" "$LOG"; check "install: hands config.json to the image's unprivileged user (65532), or the container cannot read it" $?
python3 - "$LOG" <<'PY' 2>"$T/err"
import sys
lines = open(sys.argv[1]).read().splitlines()
test = next(i for i, l in enumerate(lines) if '-test' in l)
rm = next(i for i, l in enumerate(lines) if l.startswith('docker rm'))
assert test < rm, 'the config must be tested before the old relay is removed'
PY
check "install: the config is tested BEFORE the running relay is replaced" $?
rm -rf "$T/out"; : > "$LOG"; inst; [ $? != 0 ] && grep -q "make-config.sh first" "$T/err" && [ ! -s "$LOG" ]; check "install: refuses without a config" $?
gen "$T/ok.txt"; : > "$LOG"; inst --uninstall; [ $? = 0 ] && grep -q "docker rm -f pipe-yc-relay" "$LOG" && grep -q "ufw delete allow 8443/tcp" "$LOG"; check "uninstall: removes the container and closes the port" $?
gen "$T/ok.txt"; printf '#!/usr/bin/env bash\necho "tcp LISTEN 0 4096 0.0.0.0:8443"\n' > "$BIN/ss"; : > "$LOG"; inst; [ $? != 0 ] && grep -q "already used" "$T/err"; check "install: refuses a port somebody else listens on" $?

# ---- drill.sh (fake docker and curl, a real listening socket standing in for the test client's socks port)
rm -rf "$T/out"; gen "$T/ok.txt"
cid="$(python3 -c "import json; print(json.load(open('$T/out/config.json'))['inbounds'][0]['settings']['clients'][0]['id'])")"
python3 -c "import socket,time; s=socket.socket(); s.bind(('127.0.0.1',0)); s.listen(); print(s.getsockname()[1], flush=True); time.sleep(120)" > "$T/port" &
SOCK_PID=$!; disown "$SOCK_PID"; trap 'kill $SOCK_PID 2>/dev/null; rm -rf "$T"' EXIT
for _ in $(seq 1 50); do [ -s "$T/port" ] && break; sleep 0.1; done; SOCKS_PORT="$(cat "$T/port")"
LOG="$T/drill-calls.log"; mkdir -p "$T/codes" "$T/state"
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
case "\$1" in
  ps) [ -f "$T/relay_up" ] && echo pipe-yc-relay ;;
  run) [ -f "$T/client_fail" ] && { echo "boom" >&2; exit 1; }; cp "\$(echo "\$*" | sed -n 's/.*-v \([^:]*\):.*/\1/p')" "$T/client.copy" ;;
esac
exit 0
SH
cat > "$BIN/curl" <<SH
#!/usr/bin/env bash
url="\${@: -1}"; host="\${url#*://}"; host="\${host%%/*}"
echo "curl \$host" >> "$LOG"
cat "$T/codes/\$host" 2>/dev/null || printf 000
SH
cat > "$BIN/notify.sh" <<SH
#!/usr/bin/env bash
printf '%s\n' "\$1" >> "$T/notified"
SH
cat > "$BIN/date" <<SH
#!/usr/bin/env bash
# The day of the month is the test's to choose, not the calendar's: on a real 1st the "ordinary success" case would send the monthly report.
[ "\$*" = "-u +%d" ] && { [ -f "$T/first_of_month" ] && echo 01 || echo 15; exit 0; }
exec /bin/date "\$@"
SH
chmod +x "$BIN/docker" "$BIN/curl" "$BIN/notify.sh" "$BIN/date"
echo 204 > "$T/codes/www.gstatic.com"; echo 404 > "$T/codes/api.anthropic.com"; : > "$T/relay_up"
drill() { : > "$LOG"; rm -f "$T/notified"; OUT_DIR="$T/out" STATE_DIR="$T/state" CLIENT_PORT="$SOCKS_PORT" NOTIFY_CMD="$BIN/notify.sh" bash "$HERE/drill.sh" "$@" > "$T/stdout" 2> "$T/err"; }

drill; code=$?
[ "$code" = 0 ] && [ -e "$T/state/last-ok" ] && python3 -c "import json; d=json.load(open('$T/state/last.json')); assert d['ok'] is True and d['probes']=={'www.gstatic.com':'204','api.anthropic.com':'404'}" 2>"$T/err"; check "drill: a way through (204 and a 404 are both answers) → exit 0, last-ok touched, result saved" $?
python3 - "$T/client.copy" "$cid" "$PUB" "$SOCKS_PORT" <<'PY' 2>"$T/err"
import json, sys
c = json.load(open(sys.argv[1])); o = c['outbounds'][0]; v = o['settings']['vnext'][0]; r = o['streamSettings']['realitySettings']
assert v['address'] == '127.0.0.1' and v['port'] == 8443 and v['users'][0]['id'] == sys.argv[2] and v['users'][0]['flow'] == 'xtls-rprx-vision'
assert r['publicKey'] == sys.argv[3] and r['serverName'] == 'ya.ru'
assert c['inbounds'][0]['listen'] == '127.0.0.1' and c['inbounds'][0]['port'] == int(sys.argv[4]) and c['inbounds'][0]['protocol'] == 'socks'
PY
check "drill: the test client dials the relay's own link on loopback and listens on loopback only" $?
grep -q "docker run -d --name pipe-yc-relay-drill-.* --network host --memory 128m --cap-drop ALL" "$LOG" && grep -q "docker rm -f pipe-yc-relay-drill-" "$LOG"; check "drill: the throwaway client is confined (memory, no caps) and removed afterwards" $?
! grep -q "$cid" "$T/stdout" "$T/err" && ! grep -q "$PUB" "$T/stdout" "$T/err" && ! grep -q "$PRIV" "$T/stdout" "$T/err" "$T/state/last.json"; check "drill: no link, client id or key in the output or in the saved result" $?
[ ! -e "$T/notified" ]; check "drill: an ordinary success sends nothing" $?

: > "$T/first_of_month"; drill; [ $? = 0 ] && grep -q "ежемесячная проверка" "$T/notified"; check "drill: the first run of a month reports the success (the plan's monthly report)" $?
rm -f "$T/first_of_month"

rm -f "$T/relay_up"; rm -f "$T/state/last-ok"; drill; code=$?
[ "$code" = 1 ] && [ ! -e "$T/state/last-ok" ] && ! grep -q "docker run" "$LOG" && grep -q "the relay container pipe-yc-relay is not running" "$T/err" && grep -q "проверка не прошла" "$T/notified"; check "drill: relay not running → exit 1, no client started, last-ok NOT touched, the owner is told" $?
grep -q 'ЧТО СДЕЛАТЬ' "$T/notified"; check "drill: …and the failure message says what to do" $?
: > "$T/relay_up"

echo 000 > "$T/codes/api.anthropic.com"; drill; code=$?
[ "$code" = 1 ] && grep -q "1 of the probe addresses did not answer" "$T/err" && [ "$(grep -c 'curl api.anthropic.com' "$LOG")" = 2 ] && python3 -c "import json; d=json.load(open('$T/state/last.json')); assert d['ok'] is False and d['probes']['api.anthropic.com']=='000'" 2>"$T/err"; check "drill: a silent address fails the run, after one retry, and the result says which" $?
echo 404 > "$T/codes/api.anthropic.com"

drill; [ $? = 0 ] && grep -q "снова проходит трафик" "$T/notified"; check "drill: the first success after a failure says it recovered" $?
grep -q 'ЧТО СДЕЛАТЬ: ничего' "$T/notified"; check "drill: the recovery message says what to do too" $?

: > "$T/client_fail"; rm -f "$T/state/last-ok"; drill; code=$?
[ "$code" = 1 ] && grep -q "could not start the test client: boom" "$T/err" && grep -q "docker rm -f pipe-yc-relay-drill-" "$LOG" && [ ! -e "$T/state/last-ok" ]; check "drill: a client that cannot start fails the run and is still cleaned up" $?
rm -f "$T/client_fail"

drill --dry-run; [ $? = 0 ] && grep -q "would:" "$T/stdout" && ! grep -q "docker" "$LOG"; check "drill: --dry-run says what it would do and touches nothing" $?
drill --bogus; [ $? = 2 ]; check "drill: an unknown option is refused" $?
rm -rf "$T/out2"; OUT_DIR="$T/out2" STATE_DIR="$T/state" bash "$HERE/drill.sh" > "$T/stdout" 2> "$T/err"; [ $? = 1 ] && grep -q "no readable" "$T/err"; check "drill: no client-link.txt (not root, or no relay made) → fails with a reason" $?
rm -f "$BIN/docker" "$BIN/curl" "$BIN/date"

# ---- install-drill.sh (ROOT test hook, fake systemctl)
printf '#!/usr/bin/env bash\necho "systemctl $*" >> "%s"\n' "$T/sysctl.log" > "$BIN/systemctl"; chmod +x "$BIN/systemctl"
R="$T/root"; instd() { ROOT="$R" bash "$HERE/install-drill.sh" "$@" > "$T/stdout" 2> "$T/err"; }
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
: > "$T/sysctl.log"; instd; code=$?
[ "$code" = 0 ] && [ -x "$R/usr/local/lib/pipe-yc-relay/drill.sh" ] && [ -f "$R/usr/local/lib/pipe-yc-relay/XRAY_IMAGE" ] && grep -q "ExecStart=/usr/local/lib/pipe-yc-relay/drill.sh" "$R/etc/systemd/system/pipe-yc-relay-drill.service" && grep -q "OnCalendar=\*-\*-\* 04:20:00" "$R/etc/systemd/system/pipe-yc-relay-drill.timer" && grep -q "enable --now pipe-yc-relay-drill.timer" "$T/sysctl.log"; check "install-drill: script, pin, service and a daily timer are in place and enabled" $?
[ "$(mode "$R/etc/pipe-yc-relay-drill.env")" = 600 ]; check "install-drill: the settings file is mode 600" $?
echo 'NOTIFY_CMD=/x' > "$R/etc/pipe-yc-relay-drill.env"; instd; [ "$(cat "$R/etc/pipe-yc-relay-drill.env")" = "NOTIFY_CMD=/x" ]; check "install-drill: a second run leaves the settings as they are (idempotent)" $?
rm -rf "$R"; : > "$T/sysctl.log"; instd --dry-run; [ $? = 0 ] && [ ! -e "$R" ] && [ ! -s "$T/sysctl.log" ] && grep -q "would" "$T/stdout"; check "install-drill: --dry-run writes nothing" $?
instd; : > "$T/sysctl.log"; instd --remove; [ $? = 0 ] && [ ! -e "$R/usr/local/lib/pipe-yc-relay" ] && [ ! -e "$R/etc/systemd/system/pipe-yc-relay-drill.timer" ] && [ -e "$R/etc/pipe-yc-relay-drill.env" ] && grep -q "disable --now pipe-yc-relay-drill.timer" "$T/sysctl.log"; check "install-drill: --remove takes the timer and files away and keeps the settings" $?
instd --bogus; [ $? = 2 ]; check "install-drill: an unknown argument is refused" $?

# ---- the image pin is the one the other Dockerfiles carry
pin="$(sed -n 's/^FROM \(ghcr.io\/xtls\/xray-core:[^ ]*\) AS xray$/\1/p' "$HERE/../../worker/Dockerfile")"
[ -n "$pin" ] && [ "$(cat "$HERE/XRAY_IMAGE")" = "$pin" ]; check "XRAY_IMAGE equals the pin in worker/Dockerfile (bump them together)" $?

echo; echo "passed $PASS, failed $FAILED"; [ "$FAILED" -eq 0 ]
