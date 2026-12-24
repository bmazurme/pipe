#!/usr/bin/env bash
#
# Keeps the restricted worker on the CLOUD VM (`pipe-worker-vm`, worker-vm.sh) on the newest `stable` worker image — pull model, run ON the VM by a systemd timer (cloud-worker.sh install puts it there).
# Before this the worker was updated by hand (`UPDATE=1 worker-vm.sh start`), so every worker release left it running old code until someone remembered — a fix to the job runner (#1449, kill EPERM)
# was in the published image for hours and the VM worker still failed on it.
#
#   worker-update.sh            one pass: when `stable` is a newer image than the pinned one and the worker is idle, re-pin and restart it; roll back when it does not come up proven
#   worker-update.sh status     what runs, what is published, the last failure, the last alerts
#
# What a pass does, and what it deliberately does not:
#   - «newer» = the digest of the `stable` index in GHCR differs from WORKER_IMAGE_PINNED in /etc/pipe-worker-vm.env (the same digest `docker pull` records). The image the VM then pulls is that exact digest, not
#     the tag again: what was checked is what runs;
#   - it waits for an IDLE worker. Replacing the container kills the job it runs (a Claude job can take the better part of an hour), so a pass that finds anything in it besides the worker process and its xray tunnel
#     (`docker top`: a `claude`, an `npm`, a `git` — a job or a chat turn) does nothing and tries again in the next one. A worker busy for 24 h in a row is reported, not forced;
#   - signatures: VERIFY_SIGNATURES=off|warn|enforce (default warn, like vm-autodeploy.sh; needs cosign) — the same publish-images.yml identity the bridge images are signed with;
#   - after the restart the worker must (a) stay up, (b) log «pipe-worker ready» and (c) pass `worker-vm.sh selftest` — the restrictions that make it safe to run on this host (cannot reach the host, bridge-pg, the
#     tunnel or a Docker socket; can reach the internet). A new image that fails any of them is replaced by the previous pinned digest, the failed digest is remembered (a newer one is tried, this one is not) and
#     the owner is told;
#   - it does nothing when there is no worker container to update (worker-vm.sh start was never run), and never starts a worker the owner stopped (`worker-vm.sh stop`): a stopped worker is left stopped;
#   - the pool: the registry is GHCR only, like every image of this system. When GHCR (or GitHub's DNS) does not answer, nothing happens and the worker stays on the digest it has — it keeps working, only
#     the update waits; the age of the last successful check is in `status` (STATE_DIR/last-checked).
# Settings (/etc/pipe-vm-autodeploy.env is read when present, so NOTIFY_CMD and VERIFY_SIGNATURES are the same as the bridge release timer's): OWNER, REPO, WORKER_UPDATE_STATE (/var/lib/pipe-worker-update),
# LIB, VERIFY_SIGNATURES, NOTIFY_CMD (optional), READY_WAIT_SECONDS (120; READY_POLL_SECONDS 5 is a test hook), BUSY_ALERT_HOURS (24). Environment (tests): PIPE_ETC.
set -euo pipefail

OWNER="${OWNER:-bmazurme}"
REPO="${REPO:-pipe}"
STATE_DIR="${WORKER_UPDATE_STATE:-/var/lib/pipe-worker-update}"
LIB="${LIB:-/usr/local/lib/pipe-bridge-cloud}"
ETC="${PIPE_ETC:-/etc}"
ENV_FILE="$ETC/pipe-worker-vm.env"
NAME=pipe-worker-vm
IMAGE_NAME=pipe-worker
VERIFY_SIGNATURES="${VERIFY_SIGNATURES:-warn}"
READY_WAIT_SECONDS="${READY_WAIT_SECONDS:-120}"
READY_POLL_SECONDS="${READY_POLL_SECONDS:-5}"
BUSY_ALERT_HOURS="${BUSY_ALERT_HOURS:-24}"
SIGN_IDENTITY="${SIGN_IDENTITY:-https://github.com/$OWNER/$REPO/.github/workflows/publish-images.yml@refs/heads/main}"
SIGN_ISSUER="${SIGN_ISSUER:-https://token.actions.githubusercontent.com}"

log() { echo "[$(date -u +%FT%TZ)] $*"; }
# alert "message" "what the owner does" — the second argument is the «ЧТО СДЕЛАТЬ» block (the owner's rule of 2026-12-11: always, also «ничего»); the log keeps the message alone
alert() { log "$1"; echo "[$(date -u +%FT%TZ)] $1" >> "$STATE_DIR/alerts.log"; if [ -n "${NOTIFY_CMD:-}" ]; then $NOTIFY_CMD "$1"$'\n\n'"ЧТО СДЕЛАТЬ: ${2:-ничего.}" || true; fi; }
# inform: a message that is NOT a problem (a release went out, one is waiting for its soak) — always logged and kept in alerts.log, sent to NOTIFY_CMD only with NOTIFY_LEVEL=all. The default is «alarms» (the owner's rule of 2026-12-24): Telegram is for what needs a look, not for every release.
inform() { if [ "${NOTIFY_LEVEL:-alarms}" = all ]; then alert "$@"; else log "$1"; echo "[$(date -u +%FT%TZ)] $1" >> "$STATE_DIR/alerts.log"; fi; }
mkdir -p "$STATE_DIR"

pinned_ref() { sed -n 's/^WORKER_IMAGE_PINNED=//p' "$ENV_FILE" 2>/dev/null | head -1 || true; }
digest_of() { printf '%s' "${1#*@}"; }
running() { [ -n "$(docker ps -q -f "name=^${NAME}\$")" ]; }
exists() { [ -n "$(docker ps -aq -f "name=^${NAME}\$")" ]; }

registry_digest() { # the digest of the `stable` index of the worker image, or nothing
  local token
  token="$(curl -fsS --max-time 20 "https://ghcr.io/token?scope=repository:$OWNER/$IMAGE_NAME:pull&service=ghcr.io" | python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])')" || return 1
  curl -fsSI --max-time 20 -H "Authorization: Bearer $token" \
    -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' \
    "https://ghcr.io/v2/$OWNER/$IMAGE_NAME/manifests/stable" | tr -d '\r' | awk -F': ' 'tolower($1)=="docker-content-digest"{print $2}'
}
verify_signature() { # digest; prints why on failure
  command -v cosign >/dev/null 2>&1 || { echo "cosign is not installed on this VM"; return 1; }
  local out
  out="$(timeout 90 cosign verify --certificate-identity "$SIGN_IDENTITY" --certificate-oidc-issuer "$SIGN_ISSUER" "ghcr.io/$OWNER/$IMAGE_NAME@$1" 2>&1 >/dev/null)" \
    || { echo "$(printf '%s' "$out" | awk 'NF {last=$0} END {print substr(last, 1, 160)}')"; return 1; }
}
# idle = nothing in the container but the worker process itself and its tunnel; anything else is a job or a chat turn. `docker top` needs a PID column
# (`-eo args` alone is refused: «Couldn't find PID field in ps output»), and when it does not answer at all the worker counts as BUSY — never restart what cannot be seen.
busy() {
  local procs extra
  procs="$(docker top "$NAME" -eo pid,args 2>/dev/null)" || return 0
  [ -n "$procs" ] || return 0
  extra="$(printf '%s\n' "$procs" | tail -n +2 | awk '{ $1 = ""; sub(/^[[:space:]]+/, ""); print }' | grep -vE '^(node dist/index\.js|xray run )' | grep -c . || true)"
  [ "${extra:-0}" -gt 0 ]
}
# start <image ref by digest>: the same `start` an owner would run, so the container is exactly the one worker-vm.sh describes (hardening, limits, volumes)
start_image() { WORKER_IMAGE="$1" UPDATE=1 bash "$LIB/worker-vm.sh" start >"$STATE_DIR/start.log" 2>&1; }
proven() { # up, «ready» in its log, selftest green — within READY_WAIT_SECONDS
  local waited=0
  while [ "$waited" -lt "$READY_WAIT_SECONDS" ]; do
    if running && docker logs --tail 200 "$NAME" 2>&1 | grep -q 'pipe-worker ready'; then
      sleep "${READY_SETTLE_SECONDS:-2}"; running || return 1
      bash "$LIB/worker-vm.sh" selftest >"$STATE_DIR/selftest.log" 2>&1 && return 0
      return 1
    fi
    sleep "$READY_POLL_SECONDS"; waited=$((waited + READY_POLL_SECONDS))
  done
  return 1
}

if [ "${1:-}" = status ]; then
  echo "pinned:    $(pinned_ref || true)"
  echo "published: $(registry_digest 2>/dev/null || echo '<unreachable>')"
  echo "failed:    $(cat "$STATE_DIR/failed.txt" 2>/dev/null || echo '<none>')"
  if [ -f "$STATE_DIR/last-checked" ]; then echo "last checked: $(( ($(date +%s) - $(date -r "$STATE_DIR/last-checked" +%s)) / 60 )) min ago"; else echo "last checked: never"; fi
  [ -s "$STATE_DIR/alerts.log" ] && { echo "last alerts:"; tail -3 "$STATE_DIR/alerts.log" | sed 's/^/  /'; }
  docker ps -a -f "name=^${NAME}\$" --format 'container: {{.Names}} {{.Status}}' 2>/dev/null || true
  exit 0
fi
[ -z "${1:-}" ] || { sed -n '3,9p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
case "$VERIFY_SIGNATURES" in off|warn|enforce) ;; *) log "VERIFY_SIGNATURES must be off, warn or enforce — using warn"; VERIFY_SIGNATURES=warn;; esac

exec 9>"$STATE_DIR/lock"
flock -n 9 || { log "another pass is running"; exit 0; }

cur_ref="$(pinned_ref)"
[ -n "$cur_ref" ] && exists || { log "no pinned worker container on this VM yet (worker-vm.sh start makes it) — nothing done"; exit 0; }
cur_digest="$(digest_of "$cur_ref")"

new_digest="$(registry_digest)" || { log "GHCR unreachable — nothing done, the worker stays on $cur_digest"; exit 0; }
[ -n "$new_digest" ] || { log "no stable tag for $IMAGE_NAME yet"; exit 0; }
touch "$STATE_DIR/last-checked"
if [ "$new_digest" = "$cur_digest" ]; then rm -f "$STATE_DIR/busy-since"; exit 0; fi
if [ "$new_digest" = "$(cat "$STATE_DIR/failed.txt" 2>/dev/null | cut -d' ' -f1 || true)" ]; then log "image $new_digest already failed here — waiting for a newer one"; exit 0; fi
# a worker the owner stopped stays stopped: the pin is moved on the next `start`, by hand
running || { log "$NAME is not running (stopped on purpose?) — not updating a stopped worker"; exit 0; }

# --- idle?
if busy; then
  [ -f "$STATE_DIR/busy-since" ] || date +%s > "$STATE_DIR/busy-since"
  since="$(cat "$STATE_DIR/busy-since")"
  if [ $(( $(date +%s) - since )) -ge $((BUSY_ALERT_HOURS * 3600)) ] && [ ! -f "$STATE_DIR/busy-told" ]; then
    : > "$STATE_DIR/busy-told"; alert "VM worker: a new image waits for ${BUSY_ALERT_HOURS} h — the worker has been busy the whole time (not forced)" "ничего срочного — обновление ждёт, пока воркер освободится (задачи не прерываются). Если задача зависла — на VM sudo $LIB/worker-vm.sh status."
  fi
  log "the worker is busy — the update to $new_digest waits"; exit 0
fi
rm -f "$STATE_DIR/busy-since" "$STATE_DIR/busy-told"

# --- signature
if [ "$VERIFY_SIGNATURES" != off ]; then
  if why="$(verify_signature "$new_digest")"; then log "the signature of $new_digest verifies"
  elif [ "$VERIFY_SIGNATURES" = enforce ]; then alert "VM worker: image ${new_digest:0:19} NOT deployed — the signature does not verify ($why)" "ничего срочного — воркер на VM остаётся на прежнем образе, повтор на следующем проходе. Если подпись не проходит часами — вставьте это сообщение в сессию Claude."; exit 1
  else log "signature check failed ($why) — updating anyway (VERIFY_SIGNATURES=warn)"; fi
fi

# --- update, proven, or back
log "updating the worker: $cur_digest -> $new_digest"
if start_image "ghcr.io/$OWNER/$IMAGE_NAME@$new_digest" && proven; then
  rm -f "$STATE_DIR/failed.txt"
  inform "VM worker: updated to ${new_digest:0:19} (up, ready, selftest green)" "ничего."
  exit 0
fi
echo "$new_digest $(date -u +%FT%TZ)" > "$STATE_DIR/failed.txt"
why_failed="$(grep -h '^FAIL' "$STATE_DIR/selftest.log" 2>/dev/null | head -2 | tr '\n' ' ' | cut -c1-200 || true)"
if start_image "$cur_ref" && proven; then
  alert "VM worker: image ${new_digest:0:19} did not come up proven — rolled back to ${cur_digest:0:19}${why_failed:+ ($why_failed)}; a newer image will be tried" "ничего срочного — воркер на VM работает на прежнем образе. Вставьте это сообщение в сессию Claude: образ нужно исправить новым PR."
else
  alert "VM worker: image ${new_digest:0:19} did not come up proven AND the rollback to ${cur_digest:0:19} did not either — the worker needs a hand" "воркер на VM не работает (задачи на VM не пойдут, остальные воркеры продолжают). 1) на VM: sudo $LIB/worker-vm.sh status и sudo docker logs --tail 40 \$(sudo docker ps -aq --filter name=worker | head -1); 2) вставьте вывод в сессию Claude."
fi
exit 1
