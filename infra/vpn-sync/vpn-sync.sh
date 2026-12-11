#!/usr/bin/env bash
#
# Keeps every stack's `vpn-client` on the links of bridge's VPN page — nobody edits a node by hand.
#
# A stack's vpn-client (Xray, one HTTP proxy on :1080: Telegram, GitHub, the boards' notify-telegram, the backend's fallback) used to run on a config somebody
# pasted onto a node with vless-to-xray.sh. A link added to, or deleted from, the VPN page changed nothing there, so the proxy kept an abandoned server
# until somebody noticed (2026-12-10, again 2026-12-11: the boards could not reach Telegram). Bridge's backend, the workers and the VM already follow the page;
# this is the last copy.
#
# Every pass (a timer, once a minute, on EVERY Swarm manager — a pool, not one board; the passes are idempotent and the first one to act wins):
#   1. GET /api/v1/boards/agent/vpn-pool with the board agent's key (/etc/pipe-boardagent.env): the active connection's links, and the «Резерв» ones;
#   2. builds the Xray config exactly as vless-to-xray.sh does (one link: a plain outbound; several: a pool probed once a minute, the fastest answering exit);
#   3. checks it with the running image (`xray run -test`) — a config that does not pass is never put in place;
#   4. when it differs from what the service runs (the secret's name carries the config's hash — the same naming deploy-worker.sh uses, so the next release
#      deploy finds the same secret and changes nothing): creates the secret and swaps it into the service (`docker service update`, rolled back if it fails);
#      the node's ~/.pipe/xray-client.json is rewritten too, so a release deploy never brings an old pool back.
# Silence is not success: an empty pool, a config that fails the test, an update that fails — each is a Telegram message (the transition state machine of
# infra/monitor); bridge unreachable keeps the current config and is mentioned only when it lasts hours (it is also what a bridge outage looks like).
#
#   vpn-sync.sh              one pass            vpn-sync.sh --dry-run    says what it would do, changes nothing
#   vpn-sync.sh --seed FILE  writes the config built from the page to FILE and stops — for a node that has no vpn-client yet: deploy-worker.sh calls it
#                            when ~/.pipe/xray-client.json is missing, so a new or rebuilt node needs no link pasted on it either
#
# Settings: /etc/pipe-boardagent.env (BRIDGE_API_URL, BRIDGE_API_KEY — the same file the board agent uses), optional /etc/pipe-vpn-sync.env:
#   PIPE_USER (the user whose ~/.pipe and ~/bridge-pi the stack scripts live under; default pi), SERVICE_FILTER (default `_vpn-client`).
set -uo pipefail

DRY=0; SEED=""
case "${1:-}" in
  --dry-run) DRY=1;;
  --seed) SEED="${2:?--seed needs the file to write, e.g. ~/.pipe/xray-client.json}";;
  "") ;;
  *) echo "usage: $0 [--dry-run | --seed FILE]" >&2; exit 2;;
esac
CONF="${VPN_SYNC_ENV:-/etc/pipe-vpn-sync.env}"
# shellcheck disable=SC1090
[ -r "$CONF" ] && { set -a; . "$CONF"; set +a; }

PIPE_USER="${PIPE_USER:-pi}"
PIPE_HOME="${PIPE_HOME:-$(getent passwd "$PIPE_USER" 2>/dev/null | cut -d: -f6)}"
PIPE_HOME="${PIPE_HOME:-/home/$PIPE_USER}"
AGENT_ENV="${AGENT_ENV:-/etc/pipe-boardagent.env}"
HERE="$(cd "$(dirname "$0")" && pwd)"
# install.sh puts vless-to-xray.sh next to this script — a manager that never deployed the stack has no ~/bridge-pi
VLESS_TO_XRAY="${VLESS_TO_XRAY:-$HERE/vless-to-xray.sh}"
[ -f "$VLESS_TO_XRAY" ] || VLESS_TO_XRAY="$PIPE_HOME/bridge-pi/vless-to-xray.sh"
SERVICE_FILTER="${SERVICE_FILTER:-_vpn-client}"
LOCK="${VPN_SYNC_LOCK:-/var/lock/pipe-vpn-sync.lock}"
LIB="${MONITOR_LIB:-/usr/local/lib/pipe-monitor/monitor-lib.sh}"
export STATE_DIR="${STATE_DIR:-/var/lib/pipe-vpn-sync}"
SECRET_TARGET=/usr/local/etc/xray/config.json
# A swap restarts the proxy, so it happens only when the links REALLY changed, and not more often than this (a guard if a link's text ever varies by itself).
SWAP_MIN_INTERVAL="${SWAP_MIN_INTERVAL:-300}"
LABEL_KEY=pipe.vpn-sync.key
LABEL_AT=pipe.vpn-sync.at

log() { echo "[$(date +%T)] $*"; }
# The alert state machine of infra/monitor (CONFIRM_RUNS bad passes in a row, repeats, «fixed» when it ends); without it a plain message.
if [ -r "$LIB" ]; then
  # shellcheck disable=SC1090
  . "$LIB"
else
  transition() { [ "$2" = 1 ] && echo "ALERT: $3" >&2 || true; }
fi
say() { # a one-off message (a change that was made)
  if [ "$DRY" = 1 ]; then return; fi
  if [ -x "${NOTIFY_CMD:-/usr/local/bin/notify-telegram}" ]; then "${NOTIFY_CMD:-/usr/local/bin/notify-telegram}" "$1" || true; else echo "NOTE: $1" >&2; fi
}

command -v docker >/dev/null && command -v python3 >/dev/null && command -v curl >/dev/null || { echo "needs docker, python3 and curl" >&2; exit 1; }
services=""
if [ -z "$SEED" ]; then
  [ "$(docker info --format '{{.Swarm.ControlAvailable}}' 2>/dev/null)" = true ] || { echo "not a Swarm manager — nothing to do here"; exit 0; }
  mkdir -p "$(dirname "$LOCK")" "$STATE_DIR" 2>/dev/null || true
  exec 9>"$LOCK"; flock -n 9 || { echo "another pass is running"; exit 0; }

  services="$(docker service ls --format '{{.Name}}' 2>/dev/null | grep -E "${SERVICE_FILTER}\$" || true)"
  [ -n "$services" ] || { echo "no vpn-client service in this Swarm"; exit 0; }
fi

T="$(mktemp -d)"; chmod 700 "$T"; trap 'rm -rf "$T"' EXIT

# --- 1. the pool
[ -r "$AGENT_ENV" ] || { echo "no $AGENT_ENV (the board agent's key) — cannot ask bridge" >&2; exit 1; }
# shellcheck disable=SC1090
url="$(set -a; . "$AGENT_ENV" >/dev/null 2>&1; printf '%s' "${BRIDGE_API_URL:-}")"
# shellcheck disable=SC1090
key="$(set -a; . "$AGENT_ENV" >/dev/null 2>&1; printf '%s' "${BRIDGE_API_KEY:-}")"
[ -n "$url" ] && [ -n "$key" ] || { echo "$AGENT_ENV has no BRIDGE_API_URL / BRIDGE_API_KEY" >&2; exit 1; }
if printf 'header = "Authorization: Bearer %s"\n' "$key" | curl -fsS -m 25 -K - "${url%/}/api/v1/boards/agent/vpn-pool" -o "$T/pool.json" 2>"$T/curl.err"; then
  CONFIRM_RUNS="${UNREACHABLE_RUNS:-180}" transition bridge-unreachable 0 "" "✅ vpn-sync: bridge снова отдаёт список ссылок."
else
  echo "bridge did not answer ($(tail -c 160 "$T/curl.err" | tr '\n' ' ')) — every vpn-client keeps the config it has"
  CONFIRM_RUNS="${UNREACHABLE_RUNS:-180}" REPEAT_SECONDS=21600 transition bridge-unreachable 1 "⚠️ vpn-sync на $(hostname): bridge не отдаёт список VPN-ссылок уже ~${UNREACHABLE_RUNS:-180} проверок подряд. vpn-client держит последний конфиг; новые ссылки со страницы VPN сюда не доходят.

ЧТО СДЕЛАТЬ: 1) проверьте, отвечает ли bridge: curl -s https://api.bridge.ntlstl.dev/api/v1/health с любой машины; 2) если лидер сейчас переключался или bridge лежит — это ожидаемо, vpn-sync вернётся сам, когда bridge ответит; 3) иначе на этом узле: sudo journalctl -u pipe-vpn-sync -n 20" "✅ vpn-sync: bridge снова отдаёт список ссылок."
  exit 0
fi

if ! python3 - "$T/pool.json" "$T/links.txt" <<'PY'
import json, sys
try:
    doc = json.load(open(sys.argv[1]))
    links = [l.strip() for l in doc.get("links", []) if isinstance(l, str) and l.strip().startswith("vless://")]
    standby = [l.strip() for l in doc.get("standby", []) if isinstance(l, str) and l.strip().startswith("vless://")]
except Exception as e:
    sys.exit("the answer is not the expected JSON: %s" % e)
if not links and not standby:
    sys.exit(3)
# the ordinary links form the pool; the page's «Резерв» connections ride behind it as a COLD standby (used only when every ordinary link is dead).
# With no ordinary link at all, the standby links ARE the pool — a spare beats no proxy.
lines = links + ["@standby " + l for l in standby] if links else standby
open(sys.argv[2], "w").write("\n".join(lines) + "\n")
print(("active" if links else "STANDBY only"), len(links) or len(standby), "+ standby", len(standby) if links else 0)
PY
then
  CONFIRM_RUNS=3 transition pool-empty 1 "🔴 vpn-sync на $(hostname): на странице VPN нет ни активной, ни резервной vless-ссылки (или ответ bridge не разобрать). Конфиг vpn-client НЕ тронут — он держит прежние ссылки.

ЧТО СДЕЛАТЬ: откройте https://bridge.ntlstl.dev/vpn, добавьте подключение (или проверьте, что нужное активно / отмечено «Резерв») — через минуту-две сюда дойдёт само. Если на странице ссылки есть, а сообщение приходит — пришлите его в сессию Claude." "✅ vpn-sync: на странице VPN снова есть ссылки."
  exit 0
fi
CONFIRM_RUNS=3 transition pool-empty 0 "" "✅ vpn-sync: на странице VPN снова есть ссылки."
# What the links ARE, not how they are spelled: a subscription hands out the same servers with a different SNI on every request (found on 2026-12-11: the config, hence its hash, changed
# every minute and the proxy was restarted every minute). An ordinary link counts as a whole, a standby link by server, port, user and Reality key. The key travels on the secret itself
# as a label, so every manager compares with the same thing.
key="$(python3 - "$T/links.txt" <<'PYKEY'
import sys, hashlib
from urllib.parse import urlsplit, parse_qs
active, standby = [], set()
for line in open(sys.argv[1]):
    line = line.strip()
    if not line:
        continue
    if line.startswith("@standby"):
        u = urlsplit(line[len("@standby"):].strip())
        standby.add((u.hostname, u.port or 443, u.username, (parse_qs(u.query).get("pbk") or [""])[0]))
    else:
        active.append(line)
print(hashlib.sha256(repr((sorted(active), sorted(standby))).encode()).hexdigest()[:16])
PYKEY
)"
n="$(grep -vc '^@standby' "$T/links.txt")"
nstandby="$(grep -c '^@standby' "$T/links.txt" || true)"
extra=""; [ "${nstandby:-0}" = 0 ] || extra=" + резерв: $nstandby"

if [ -n "$SEED" ]; then
  OUT="$T/seed.json" bash "$VLESS_TO_XRAY" "$T/links.txt" >/dev/null 2>"$T/build.err" || { echo "the config could not be built: $(tail -c 300 "$T/build.err")" >&2; exit 1; }
  umask 077; mkdir -p "$(dirname "$SEED")"; cp "$T/seed.json" "$SEED.new" && chown "$PIPE_USER" "$SEED.new" 2>/dev/null; mv -f "$SEED.new" "$SEED"
  echo "wrote $SEED from the VPN page ($n links)"
  exit 0
fi

# --- 2..4 each vpn-client
for service in $services; do
  stack="${service%%_*}"
  suffix=""; [ "$stack" = bridgew ] || suffix="-$stack"
  out="$T/xray-$stack.json"

  if ! OUT="$out" bash "$VLESS_TO_XRAY" "$T/links.txt" >"$T/build.out" 2>"$T/build.err"; then
    echo "$stack: the config could not be built: $(tail -c 300 "$T/build.err")"
    CONFIRM_RUNS=2 transition "build-$stack" 1 "🔴 vpn-sync на $(hostname): из ссылок со страницы VPN не собирается конфиг для $service: $(tail -c 200 "$T/build.err" | tr '\n' ' '). vpn-client держит прежний конфиг.

ЧТО СДЕЛАТЬ: на странице https://bridge.ntlstl.dev/vpn найдите последнюю добавленную или изменённую ссылку — здесь поддерживается только vless + reality + tcp. Исправьте или удалите её, а через минуту-две конфиг соберётся сам." "✅ vpn-sync: конфиг для $service снова собирается."
    continue
  fi
  CONFIRM_RUNS=2 transition "build-$stack" 0 "" "✅ vpn-sync: конфиг для $service снова собирается."

  hash="$(sha256sum "$out" | cut -c1-12)"
  new="xray_client_config_$hash"
  current="$(docker service inspect "$service" --format '{{range .Spec.TaskTemplate.ContainerSpec.Secrets}}{{if eq .File.Name "'"$SECRET_TARGET"'"}}{{.SecretName}}{{end}}{{end}}' 2>/dev/null)"
  # the file a release deploy (deploy-worker.sh) reads on THIS node — kept equal to what runs, also when another manager already did the swap; otherwise the next
  # release deploy here would bring the old pool back and the next pass would swap it away again
  file="$PIPE_HOME/.pipe/xray-client$suffix.json"
  refresh_file() {
    [ "$DRY" = 1 ] && return 0
    [ -f "$file" ] || return 0
    cmp -s "$out" "$file" && return 0
    install -m 600 -o "$PIPE_USER" "$out" "$file.new" 2>/dev/null && mv -f "$file.new" "$file" && echo "$stack: refreshed $file" || echo "(could not refresh $file)"
  }
  cur_key=""; cur_at=0
  if [ -n "$current" ]; then
    cur_key="$(docker secret inspect "$current" --format "{{index .Spec.Labels \"$LABEL_KEY\"}}" 2>/dev/null || true)"
    cur_at="$(docker secret inspect "$current" --format "{{index .Spec.Labels \"$LABEL_AT\"}}" 2>/dev/null || true)"
  fi
  case "$cur_at" in ''|*[!0-9]*) cur_at=0;; esac
  if [ -n "$cur_key" ] && [ "$cur_key" = "$key" ] && [ "$current" != "$new" ]; then
    echo "$stack: up to date ($n links$extra; the links are the same as in the running config, only their spelling differs)"
    CONFIRM_RUNS=2 transition "update-$stack" 0 "" "✅ vpn-sync: $service снова обновляется."
    continue
  fi
  if [ "$current" = "$new" ]; then
    refresh_file
    echo "$stack: up to date ($n links, $new)"
    CONFIRM_RUNS=2 transition "update-$stack" 0 "" "✅ vpn-sync: $service снова обновляется."
    continue
  fi

  # a different key but a swap only a moment ago: wait (a link that changes by itself must never restart the proxy every minute)
  now_s="$(date +%s)"
  if [ -n "$cur_key" ] && [ $((now_s - cur_at)) -lt "$SWAP_MIN_INTERVAL" ]; then
    echo "$stack: the links changed again $((now_s - cur_at)) s after the last swap (less than ${SWAP_MIN_INTERVAL} s) — waiting"
    continue
  fi

  image="$(docker service inspect "$service" --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null)"
  # --user: the Xray image runs as nobody, which cannot read a mode-600 file of ours in a mode-700 directory (found live on 2026-12-11: every config «failed» the test)
  if ! docker run --rm --user "$(id -u):$(id -g)" -v "$T:/c:ro" "$image" run -test -c "/c/$(basename "$out")" >"$T/test.out" 2>&1; then
    echo "$stack: the new config fails «xray run -test» — NOT applied: $(tail -c 300 "$T/test.out")"
    CONFIRM_RUNS=2 transition "update-$stack" 1 "🔴 vpn-sync на $(hostname): новый конфиг для $service не проходит проверку xray (ссылка со страницы VPN битая?): $(tail -c 200 "$T/test.out" | tr '\n' ' '). Применён НЕ был, vpn-client работает на прежнем.

ЧТО СДЕЛАТЬ: на странице https://bridge.ntlstl.dev/vpn проверьте последнюю добавленную ссылку (параметры pbk, sid, sni; формат vless+reality+tcp) и исправьте или удалите её — повторится само раз в минуту." "✅ vpn-sync: $service снова обновляется."
    continue
  fi

  if [ "$DRY" = 1 ]; then echo "$stack: would swap ${current:-<none>} → $new ($n links)"; continue; fi

  docker secret inspect "$new" >/dev/null 2>&1 || docker secret create --label "$LABEL_KEY=$key" --label "$LABEL_AT=$(date +%s)" "$new" "$out" >/dev/null 2>&1 || docker secret inspect "$new" >/dev/null 2>&1 || {
    CONFIRM_RUNS=2 transition "update-$stack" 1 "🔴 vpn-sync на $(hostname): не удалось создать секрет $new для $service.

ЧТО СДЕЛАТЬ: на этом узле sudo docker secret ls | head и sudo journalctl -u pipe-vpn-sync -n 30; vpn-client остаётся на прежнем конфиге, повтор — раз в минуту." "✅ vpn-sync: $service снова обновляется."; continue; }
  args=(--secret-add "source=$new,target=$SECRET_TARGET" --update-failure-action rollback)
  [ -z "$current" ] || args=(--secret-rm "$current" "${args[@]}")
  if docker service update "${args[@]}" "$service" >"$T/update.out" 2>&1; then
    echo "$stack: swapped ${current:-<none>} → $new ($n links)"
    # the same bytes, so the same secret name — a release deploy changes nothing here
    refresh_file
    CONFIRM_RUNS=2 transition "update-$stack" 0 "" "✅ vpn-sync: $service снова обновляется."
    say "🔄 vpn-sync ($(hostname)): vpn-client стека $stack переведён на актуальные ссылки со страницы VPN ($n шт.${extra:+, ${extra# + }}).

ЧТО СДЕЛАТЬ: ничего. Прокси моргнул на несколько секунд; если Telegram/GitHub с плат не отвечают — напишите в сессию Claude."
  else
    echo "$stack: the update failed: $(tail -c 300 "$T/update.out")"
    CONFIRM_RUNS=2 transition "update-$stack" 1 "🔴 vpn-sync на $(hostname): не удалось перевести $service на новый конфиг (откат сделан): $(tail -c 200 "$T/update.out" | tr '\n' ' ')

ЧТО СДЕЛАТЬ: на этом узле sudo docker service ps $service --no-trunc | head -5 (почему не стартует новая задача) и sudo journalctl -u pipe-vpn-sync -n 30. vpn-client работает на прежнем конфиге; повтор — раз в минуту, действий может не потребоваться." "✅ vpn-sync: $service снова обновляется."
  fi
done
exit 0
