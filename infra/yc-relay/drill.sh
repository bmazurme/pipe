#!/usr/bin/env bash
#
# R5 check of the relay, end to end, from the VM itself: does a client that holds the relay's own link get through the relay and its pool of foreign
# exits to the outside? It starts a throwaway Xray client (host network, socks on 127.0.0.1:$CLIENT_PORT) that dials THIS relay with the link in
# $OUT_DIR/client-link.txt, fetches each probe URL through it, and removes the client again. Nothing is changed on the relay or on the VM.
#
# What it proves: the relay container runs, its Reality handshake accepts the link bridge uses, and at least one exit of the pool carries traffic to
# the foreign sites. What it does NOT prove: that the HOME network reaches the VM — «Каналы связи» (infra/linkprobe from white) shows that leg.
# It also does NOT switch bridge's active channel off and back (the plan's full drill) — that moves real traffic and is the owner's call.
#
#   drill.sh              # run once; exit 0 = the way through works, 1 = it does not
#   drill.sh --dry-run    # say what would be run
#
# On success it touches $STATE_DIR/last-ok; cloudagent shows that file's age in the «Облако (VM)» tile when /etc/pipe-cloudagent.env has
#   BACKUP_FILES="relay-drill=/var/lib/pipe-yc-relay/last-ok"      (remark after 26 h without a success, problem after 50 h)
# $STATE_DIR/last.json holds the last result (never the link or a key). A failure, a recovery and the first run of each month are sent through
# NOTIFY_CMD ("$NOTIFY_CMD 'text'", optional; the VM has no Telegram path of its own, so it is empty by default).
#
# Environment: OUT_DIR (/etc/pipe-yc-relay)  NAME (pipe-yc-relay)  XRAY_IMAGE (the pinned one)  CLIENT_PORT (10809)  PROBE_URLS (space separated;
# default: gstatic generate_204 and api.anthropic.com — any HTTP answer through the tunnel counts)  STATE_DIR (/var/lib/pipe-yc-relay)  NOTIFY_CMD
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${OUT_DIR:-/etc/pipe-yc-relay}"
NAME="${NAME:-pipe-yc-relay}"
XRAY_IMAGE="${XRAY_IMAGE:-$(cat "$HERE/XRAY_IMAGE")}"
CLIENT_PORT="${CLIENT_PORT:-10809}"
PROBE_URLS="${PROBE_URLS:-https://www.gstatic.com/generate_204 https://api.anthropic.com/}"
STATE_DIR="${STATE_DIR:-/var/lib/pipe-yc-relay}"
NOTIFY_CMD="${NOTIFY_CMD:-}"
DRY=0
for a in "$@"; do case "$a" in --dry-run) DRY=1;; *) echo "unknown option $a" >&2; exit 2;; esac; done

log() { echo "[$(date -u +%FT%TZ)] $*" >&2; }
if [ "$DRY" = 1 ]; then
  echo "would: check that container $NAME runs; start a throwaway client of $XRAY_IMAGE on 127.0.0.1:$CLIENT_PORT with the link in $OUT_DIR/client-link.txt;"
  echo "would: fetch through it: $PROBE_URLS; remove the client; write $STATE_DIR/last.json (and touch last-ok on success)"
  exit 0
fi

mkdir -p "$STATE_DIR" 2>/dev/null || true
TMP="$(mktemp -d)"; chmod 700 "$TMP"
CLIENT="$NAME-drill-$$"
cleanup() { docker rm -f "$CLIENT" >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT

previous_ok=""
[ -f "$STATE_DIR/last.json" ] && previous_ok="$(python3 -c "import json,sys; print('1' if json.load(open(sys.argv[1])).get('ok') else '0')" "$STATE_DIR/last.json" 2>/dev/null || true)"

REASON=""; RESULTS=""
fail() { REASON="$1"; }

if ! docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$NAME"; then
  fail "the relay container $NAME is not running"
elif [ ! -r "$OUT_DIR/client-link.txt" ]; then
  fail "no readable $OUT_DIR/client-link.txt (run as root)"
else
  # The client config: the relay's own link, dialled on loopback (Reality checks the SNI and the key, not the address).
  if ! LINK_FILE="$OUT_DIR/client-link.txt" CONFIG_JSON="$OUT_DIR/config.json" CLIENT_PORT="$CLIENT_PORT" OUT="$TMP/client.json" python3 - <<'PY' 2>"$TMP/err"
import json, os
from urllib.parse import urlsplit, parse_qs, unquote
u = urlsplit(open(os.environ['LINK_FILE']).read().strip())
q = {k: unquote(v[0]) for k, v in parse_qs(u.query).items()}
port = u.port
if u.scheme != 'vless' or not (u.username and port and q.get('pbk') and q.get('sni')):
    raise SystemExit('client-link.txt is not a vless Reality link')
cfg = {
    'log': {'loglevel': 'warning'},
    'inbounds': [{'tag': 'socks', 'listen': '127.0.0.1', 'port': int(os.environ['CLIENT_PORT']), 'protocol': 'socks', 'settings': {'udp': False}}],
    'outbounds': [{'tag': 'relay', 'protocol': 'vless', 'settings': {'vnext': [{'address': '127.0.0.1', 'port': port, 'users': [
        {'id': u.username, 'encryption': q.get('encryption', 'none'), **({'flow': q['flow']} if q.get('flow') else {})}]}]},
        'streamSettings': {'network': 'tcp', 'security': 'reality', 'realitySettings': {
            'serverName': q['sni'], 'fingerprint': q.get('fp', 'firefox'), 'publicKey': q['pbk'], 'shortId': q.get('sid', ''), 'spiderX': '/'}}}],
}
with open(os.environ['OUT'], 'w') as f:
    json.dump(cfg, f)
os.chmod(os.environ['OUT'], 0o644)   # the container's user (not root) reads it; the directory around it is mode 700
PY
  then
    fail "could not build the client config: $(head -c 200 "$TMP/err")"
  elif ! docker run -d --name "$CLIENT" --network host --memory 128m --cap-drop ALL --security-opt no-new-privileges --read-only \
         -v "$TMP/client.json:/etc/xray/config.json:ro" "$XRAY_IMAGE" run -config /etc/xray/config.json >/dev/null 2>"$TMP/err"; then
    fail "could not start the test client: $(head -c 200 "$TMP/err")"
  else
    up=0
    for _ in $(seq 1 30); do
      if (exec 3<>"/dev/tcp/127.0.0.1/$CLIENT_PORT") 2>/dev/null; then up=1; break; fi
      sleep 0.5
    done
    if [ "$up" = 0 ]; then
      fail "the test client did not open its socks port"
    else
      bad=0
      for url in $PROBE_URLS; do
        code=000
        for attempt in 1 2; do   # the pool is probed once a minute; the first connection after a pause may be slow
          code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 25 --socks5-hostname "127.0.0.1:$CLIENT_PORT" "$url" 2>/dev/null || true)"
          case "$code" in 2??|3??|4??) break;; esac
        done
        host="${url#*://}"; host="${host%%/*}"
        RESULTS="$RESULTS$host=$code "
        case "$code" in 2??|3??|4??) ;; *) bad=$((bad + 1));; esac
      done
      [ "$bad" = 0 ] || fail "$bad of the probe addresses did not answer through the relay"
    fi
  fi
fi

OK=0; [ -z "$REASON" ] && OK=1
OK="$OK" REASON="$REASON" RESULTS="$RESULTS" STATE_DIR="$STATE_DIR" python3 - <<'PY'
import json, os, time
results = {}
for part in os.environ['RESULTS'].split():
    host, _, code = part.partition('=')
    results[host] = code
doc = {'ts': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'ok': os.environ['OK'] == '1', 'reason': os.environ['REASON'], 'probes': results}
tmp = os.path.join(os.environ['STATE_DIR'], 'last.json.tmp')
try:
    with open(tmp, 'w') as f:
        json.dump(doc, f)
    os.replace(tmp, os.path.join(os.environ['STATE_DIR'], 'last.json'))
except OSError:
    pass
PY

notify() { [ -n "$NOTIFY_CMD" ] && $NOTIFY_CMD "$1" >/dev/null 2>&1 || true; }
if [ "$OK" = 1 ]; then
  touch "$STATE_DIR/last-ok" 2>/dev/null || true
  log "ok — through the relay: ${RESULTS% }"
  if [ "$previous_ok" = 0 ]; then notify "✅ yc-relay: снова проходит трафик (${RESULTS% })

ЧТО СДЕЛАТЬ: ничего."
  elif [ "$(date -u +%d)" = 01 ]; then notify "yc-relay, ежемесячная проверка: трафик идёт через relay до внешних адресов (${RESULTS% })

ЧТО СДЕЛАТЬ: ничего."; fi
  exit 0
fi
log "FAILED — $REASON ${RESULTS% }"
# Every failure is sent, not only the first: the run is daily, one message a day is the right pressure for a reserve that does not work.
notify "⚠️ yc-relay: проверка не прошла — $REASON ${RESULTS% }

ЧТО СДЕЛАТЬ: резервный путь через relay не работает; основной при этом может работать — срочного нет, но резерв нужен на случай отказа основного. 1) на VM: sudo journalctl -u pipe-yc-relay-drill -n 40 и sudo systemctl status pipe-yc-relay; 2) проверьте ссылки на странице https://bridge.ntlstl.dev/vpn; 3) не получается — вставьте вывод в сессию Claude."
exit 1
