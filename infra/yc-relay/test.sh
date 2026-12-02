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

# ---- the image pin is the one the other Dockerfiles carry
pin="$(sed -n 's/^FROM \(ghcr.io\/xtls\/xray-core:[^ ]*\) AS xray$/\1/p' "$HERE/../../worker/Dockerfile")"
[ -n "$pin" ] && [ "$(cat "$HERE/XRAY_IMAGE")" = "$pin" ]; check "XRAY_IMAGE equals the pin in worker/Dockerfile (bump them together)" $?

echo; echo "passed $PASS, failed $FAILED"; [ "$FAILED" -eq 0 ]
