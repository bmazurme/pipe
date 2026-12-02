#!/usr/bin/env bash
#
# R5 (DEVELOPMENT-PLAN §10): the config of the relay that runs on the Yandex Cloud VM. Home → this VM (a Russian address the home provider does not
# throttle) → a foreign exit (the «gru» servers, which the home network cannot reach but the VM can). For bridge and the workers it is one more
# ordinary VLESS+Reality link; behind it Xray probes every exit and sends traffic through the fastest one that answers (the same pool as the vpn-client).
#
#   ./make-config.sh                       # paste the exit links (or the subscription URL), press Enter — nothing is shown
#   ./make-config.sh exits.txt             # or read them from a file: vless:// links, one per line, or a subscription URL
#   ./make-config.sh --rotate [exits.txt]  # also make NEW keys, client id and short id (the link in bridge then stops working until it is edited)
#
# A re-run (to change the pool of exits) KEEPS the relay's keys, client id and short id when a config and a link are already in $OUT_DIR: the
# link in bridge stays valid, nothing to edit there. Without that, every run made a new link and silently broke the connection in bridge.
#
# Writes, in $OUT_DIR (default /etc/pipe-yc-relay, mode 700):
#   config.json     the relay's Xray config (a Reality SERVER on $PORT + the pool of exits)  — mode 600, it holds the private key
#   client-link.txt the vless:// link to add in bridge (VPN → add connection → «yc-relay»)    — mode 600, it is a secret: it is NOT printed
# Keys are made here (xray x25519) and never leave the machine except in that link (public key only).
#
# Environment: PORT (8443)  RELAY_HOST (89.169.132.49, the address in the link)  SNI (ya.ru, a real TLS 1.3 site the VM can reach — the relay
# looks like that site to anyone who probes it)  FINGERPRINT (firefox)  OUT_DIR  XRAY_IMAGE (the pinned one)  XRAY_X25519_CMD (override, tests)
set -euo pipefail

PORT="${PORT:-8443}"
RELAY_HOST="${RELAY_HOST:-89.169.132.49}"
SNI="${SNI:-ya.ru}"
FINGERPRINT="${FINGERPRINT:-firefox}"
OUT_DIR="${OUT_DIR:-/etc/pipe-yc-relay}"
HERE="$(cd "$(dirname "$0")" && pwd)"
# Pinned in ONE place for this directory; test.sh checks it equals the pin in worker/Dockerfile.
XRAY_IMAGE="${XRAY_IMAGE:-$(cat "$HERE/XRAY_IMAGE")}"

case "$PORT" in ''|*[!0-9]*) echo "PORT must be a number" >&2; exit 1;; esac
[ "$PORT" -ge 1024 ] && [ "$PORT" -le 65535 ] || { echo "PORT must be 1024..65535 (443 is taken by the sites on this VM)" >&2; exit 1; }

ROTATE=0; FILE=""
for a in "$@"; do case "$a" in --rotate) ROTATE=1;; -*) echo "unknown option $a" >&2; exit 1;; *) FILE="$a";; esac; done

if [ -n "$FILE" ]; then
  INPUT="$(cat "$FILE")"
else
  printf 'exit links or subscription URL (hidden): ' >&2
  read -rs INPUT; echo >&2
fi
[ -n "$(printf '%s' "$INPUT" | tr -d '[:space:]')" ] || { echo "empty input" >&2; exit 1; }

# A subscription URL: fetch it here, on this machine (the URL is a secret and is never echoed).
FIRST="$(printf '%s' "$INPUT" | tr -d '[:space:]' | head -c 8)"
if [ "$FIRST" = "https://" ] || [ "${FIRST:0:7}" = "http://" ]; then
  URL="$(printf '%s' "$INPUT" | head -n1 | tr -d '[:space:]')"
  INPUT="$(curl -fsS --max-time 20 "$URL")" || { echo "could not fetch the subscription" >&2; exit 1; }
fi

umask 077
mkdir -p "$OUT_DIR"; chmod 700 "$OUT_DIR"

# Keep what is already there (keys, client id, short id) unless --rotate: it is usable when the config and the link agree with each other.
KEEP=0
if [ "$ROTATE" = 0 ] && [ -r "$OUT_DIR/config.json" ] && [ -r "$OUT_DIR/client-link.txt" ]; then
  OUT_DIR="$OUT_DIR" python3 - <<'PY' 2>/dev/null && KEEP=1
import json, os, re, sys
from urllib.parse import urlsplit, parse_qs
d = os.environ['OUT_DIR']
c = json.load(open(os.path.join(d, 'config.json')))['inbounds'][0]
r = c['streamSettings']['realitySettings']
u = urlsplit(open(os.path.join(d, 'client-link.txt')).read().strip())
q = {k: v[0] for k, v in parse_qs(u.query).items()}
b64 = r'[A-Za-z0-9_-]{40,50}'
ok = (re.fullmatch(b64, r['privateKey']) and re.fullmatch(b64, q.get('pbk', '')) and u.username == c['settings']['clients'][0]['id']
      and q.get('sid') == r['shortIds'][0] and len(q['sid']) == 16)
sys.exit(0 if ok else 1)
PY
fi
KEYS=""
if [ "$KEEP" = 0 ]; then
  if [ -n "${XRAY_X25519_CMD:-}" ]; then
    KEYS="$(bash -c "$XRAY_X25519_CMD" 2>/dev/null)" || KEYS=""
  else
    KEYS="$(docker run --rm "$XRAY_IMAGE" x25519 2>/dev/null)" || KEYS=""
  fi
  [ -n "$KEYS" ] || { echo "xray x25519 failed (is docker running and the image pullable?)" >&2; exit 1; }
fi

KEEP="$KEEP" INPUT="$INPUT" KEYS="$KEYS" PORT="$PORT" RELAY_HOST="$RELAY_HOST" SNI="$SNI" FINGERPRINT="$FINGERPRINT" OUT_DIR="$OUT_DIR" python3 - <<'PY'
import base64, json, os, re, secrets, sys, uuid
from urllib.parse import urlsplit, parse_qs, unquote, quote

raw = os.environ['INPUT'].strip()

# The subscription may be base64 of the list; a plain list has «://» in it.
if '://' not in raw:
    try:
        raw = base64.b64decode(raw + '=' * (-len(raw) % 4)).decode()
    except Exception:
        sys.exit('the input is neither vless:// links nor a base64 subscription')

skipped = 0
exits = []
for line in (l.strip() for l in raw.splitlines()):
    if not line or line.startswith('#'):
        continue
    u = urlsplit(line)
    q = {k: unquote(v[0]) for k, v in parse_qs(u.query).items()}
    if u.scheme != 'vless' or not u.hostname or not u.username or q.get('security') != 'reality' or q.get('type', 'tcp') != 'tcp' or not q.get('pbk') or not q.get('sni'):
        skipped += 1  # another protocol, or not Reality/tcp: this relay speaks only that
        continue
    exits.append((u.hostname, u.port or 443, unquote(u.username), q))
if not exits:
    sys.exit(f'no usable exit: need vless:// Reality/tcp links ({skipped} other lines skipped)')

out = os.environ['OUT_DIR']
kept = os.environ['KEEP'] == '1'
if kept:
    old_cfg = json.load(open(os.path.join(out, 'config.json')))['inbounds'][0]
    private = old_cfg['streamSettings']['realitySettings']['privateKey']
    client = old_cfg['settings']['clients'][0]['id']
    short_id = old_cfg['streamSettings']['realitySettings']['shortIds'][0]
    old_link = open(os.path.join(out, 'client-link.txt')).read().strip()
    public = {k: unquote(v[0]) for k, v in parse_qs(urlsplit(old_link).query).items()}['pbk']
else:
    # xray x25519 prints «Private key: …» / «Public key: …» (newer builds: «PrivateKey:» / «Password (PublicKey):» / «Hash32:»).
    private = public = None
    for line in os.environ['KEYS'].splitlines():
        key, _, value = line.partition(':')
        key = key.strip().lower().replace(' ', '')
        value = value.strip()
        if key.startswith('private') and not private:
            private = value
        elif (key.startswith('public') or key.startswith('password')) and not public:
            public = value
    if not (private and public and re.fullmatch(r'[A-Za-z0-9_-]{40,50}', private) and re.fullmatch(r'[A-Za-z0-9_-]{40,50}', public)):
        sys.exit('could not read the key pair from `xray x25519`')
    client = str(uuid.uuid4())
    short_id = secrets.token_hex(8)
port = int(os.environ['PORT'])
sni = os.environ['SNI']
fp = os.environ['FINGERPRINT']

def outbound(i, host, p, user, q):
    return {
        'tag': f'node-{i}',
        'protocol': 'vless',
        'settings': {'vnext': [{'address': host, 'port': p, 'users': [{'id': user, 'encryption': q.get('encryption', 'none'), **({'flow': q['flow']} if q.get('flow') else {})}]}]},
        'streamSettings': {'network': 'tcp', 'security': 'reality', 'realitySettings': {'serverName': q['sni'], 'fingerprint': fp, 'publicKey': q['pbk'], 'shortId': q.get('sid', ''), 'spiderX': q.get('spx', '/')}},
    }

cfg = {
    'log': {'loglevel': 'warning'},
    'inbounds': [{
        'tag': 'in', 'listen': '0.0.0.0', 'port': port, 'protocol': 'vless',
        'settings': {'clients': [{'id': client, 'flow': 'xtls-rprx-vision'}], 'decryption': 'none'},
        'streamSettings': {'network': 'tcp', 'security': 'reality', 'realitySettings': {
            'show': False, 'dest': f'{sni}:443', 'xver': 0, 'serverNames': [sni], 'privateKey': private, 'shortIds': [short_id]}},
        'sniffing': {'enabled': True, 'destOverride': ['http', 'tls']},
    }],
    'outbounds': [outbound(i + 1, *e) for i, e in enumerate(exits)],
    'observatory': {'subjectSelector': ['node-'], 'probeUrl': 'https://www.gstatic.com/generate_204', 'probeInterval': '1m', 'enableConcurrency': True},
    'routing': {
        'domainStrategy': 'AsIs',
        'balancers': [{'tag': 'pool', 'selector': ['node-'], 'strategy': {'type': 'leastPing'}, 'fallbackTag': 'node-1'}],
        'rules': [{'type': 'field', 'inboundTag': ['in'], 'balancerTag': 'pool'}],
    },
}
host = os.environ['RELAY_HOST']
link = (f'vless://{client}@{host}:{port}?encryption=none&flow=xtls-rprx-vision&security=reality&sni={quote(sni)}'
        f'&fp={quote(fp)}&pbk={public}&sid={short_id}&type=tcp#yc-relay')

changed = (not kept) or old_link != link
for name, text in (('config.json', json.dumps(cfg, indent=2) + '\n'), ('client-link.txt', link + '\n')):
    path = os.path.join(out, name)
    with open(path, 'w') as f:
        f.write(text)
    os.chmod(path, 0o600)

print(f'wrote {out}/config.json: Reality server on :{port} (looks like {sni}), pool of {len(exits)} exit(s): ' + ', '.join(f'{h}:{p}' for h, p, _, _ in exits) + (f'; {skipped} other line(s) skipped' if skipped else ''))
print(f'wrote {out}/client-link.txt (the link for bridge — a secret, not printed; show it with: sudo cat {out}/client-link.txt)')
if kept and not changed:
    print('keys and client id: KEPT — the link is the same as before, the connection in bridge stays valid')
elif kept:
    print('keys and client id: KEPT, but the address, port, SNI or fingerprint changed, so the link did — edit the connection in bridge (the link field)')
else:
    print('keys and client id: NEW — the link changed, edit the connection in bridge (the link field)')
PY
