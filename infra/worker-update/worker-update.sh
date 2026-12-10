#!/usr/bin/env bash
#
# Keeps the worker containers on a board (red/blue/green: `pipe-worker-pi-<colour>`, made by the Worker page's «Add worker» `docker run`) on the newest `stable` worker image — pull model, run ON the board by a
# systemd timer (install.sh puts it there). Until now they were recreated by hand after every worker release, and a fix sat in the published image while the boards ran the old one (0.1.0 hung custom chats).
#
#   worker-update.sh            one pass over every worker container on this machine: an idle one on an older image is recreated on the new one, proven, or put back exactly as it was
#   worker-update.sh status     the containers, what they run, what is published, the last failure, the last alerts
#
# What a pass does, and what it deliberately does not:
#   - «a worker container» = a container whose image is ghcr.io/$OWNER/pipe-worker (by tag or digest), not a Swarm task (the stack's `bridgew_worker` is autodeploy's), not the cloud VM's restricted
#     `pipe-worker-vm` (infra/bridge-cloud/worker-update.sh keeps that one). A machine may run several (each its own key in its own state volume);
#   - «older» = the image the container runs is not the digest the `stable` index of GHCR points at. The new container runs that exact digest, not the tag again: what was checked is what runs;
#   - it waits for an IDLE worker: anything in the container besides the worker process and its xray tunnel (`docker top`: a `claude`, an `npm`, a `git` — a job or a chat turn) and the container is left
#     for the next pass. A worker busy for 24 h in a row is reported, not forced;
#   - the new container is made from the old one (`docker inspect`): the same name, state volume (the worker's key — no new enrolment), the settings the owner gave (environment that is not the image's
#     own, limits, restart policy, stop timeout, mounts…). A container made with something this script cannot reproduce exactly (extra capabilities, devices, published ports, another network…)
#     is NOT touched — the reason is logged and the owner told once; it is updated by hand;
#   - the old container is only renamed and stopped, never removed, until the new one is proven: up, «pipe-worker ready» in its log, still up a moment later. Not proven = the new one is removed and
#     the old one renamed back and started — exactly what ran before. The failed digest is remembered (a newer one is tried, this one is not) and the owner is told;
#   - a stopped worker container is left stopped (stopped on purpose?);
#   - signatures: VERIFY_SIGNATURES=off|warn|enforce (default warn; needs cosign, see infra/autodeploy/install-cosign.sh) — the publish-images.yml identity the bridge images are signed with;
#   - the pool: the registry is GHCR only, like every image of this system. When it does not answer nothing happens, the workers keep the image they have and keep working — only the update waits. The
#     other workers (other boards, the VM) are another pool: each board updates on its own timer, with a random delay, and only when idle, so the boards rarely restart at the same moment and a restart
#     takes seconds.
# Settings (/etc/pipe-worker-update.env): OWNER, NOTIFY_CMD (optional, e.g. /usr/local/bin/notify-telegram), VERIFY_SIGNATURES, READY_WAIT_SECONDS (120), BUSY_ALERT_HOURS (24).
# Environment (tests): WORKER_UPDATE_STATE (/var/lib/pipe-worker-update), PIPE_ETC, READY_POLL_SECONDS, READY_SETTLE_SECONDS.
set -euo pipefail

ETC="${PIPE_ETC:-/etc}"
# shellcheck disable=SC1091
[ -f "$ETC/pipe-worker-update.env" ] && . "$ETC/pipe-worker-update.env"
OWNER="${OWNER:-bmazurme}"
REPO="${REPO:-pipe}"
STATE_DIR="${WORKER_UPDATE_STATE:-/var/lib/pipe-worker-update}"
IMAGE_NAME=pipe-worker
IMAGE_REPO="ghcr.io/$OWNER/$IMAGE_NAME"
VM_NAME=pipe-worker-vm
VERIFY_SIGNATURES="${VERIFY_SIGNATURES:-warn}"
READY_WAIT_SECONDS="${READY_WAIT_SECONDS:-120}"
READY_POLL_SECONDS="${READY_POLL_SECONDS:-5}"
BUSY_ALERT_HOURS="${BUSY_ALERT_HOURS:-24}"
SIGN_IDENTITY="${SIGN_IDENTITY:-https://github.com/$OWNER/$REPO/.github/workflows/publish-images.yml@refs/heads/main}"
SIGN_ISSUER="${SIGN_ISSUER:-https://token.actions.githubusercontent.com}"

log() { echo "[$(date -u +%FT%TZ)] $*"; }
alert() { log "$1"; echo "[$(date -u +%FT%TZ)] $1" >> "$STATE_DIR/alerts.log"; if [ -n "${NOTIFY_CMD:-}" ]; then $NOTIFY_CMD "$1" || true; fi; }
# once per key (a file in STATE_DIR), so a container that cannot be updated is not reported every 15 minutes
alert_once() { [ -f "$STATE_DIR/told-$1" ] && return 0; : > "$STATE_DIR/told-$1"; alert "$2"; }
mkdir -p "$STATE_DIR"
HOST="$(hostname -s 2>/dev/null || hostname)"

registry_digest() { # the digest of the `stable` index of the worker image, or nothing
  local token
  token="$(curl -fsS --max-time 20 "https://ghcr.io/token?scope=repository:$OWNER/$IMAGE_NAME:pull&service=ghcr.io" | python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])')" || return 1
  curl -fsSI --max-time 20 -H "Authorization: Bearer $token" \
    -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' \
    "https://ghcr.io/v2/$OWNER/$IMAGE_NAME/manifests/stable" | tr -d '\r' | awk -F': ' 'tolower($1)=="docker-content-digest"{print $2}'
}
verify_signature() { # digest; prints why on failure
  command -v cosign >/dev/null 2>&1 || { echo "cosign is not installed on this machine"; return 1; }
  local out
  out="$(timeout 90 cosign verify --certificate-identity "$SIGN_IDENTITY" --certificate-oidc-issuer "$SIGN_ISSUER" "$IMAGE_REPO@$1" 2>&1 >/dev/null)" \
    || { echo "$(printf '%s' "$out" | awk 'NF {last=$0} END {print substr(last, 1, 160)}')"; return 1; }
}

# The worker containers on this machine: name<TAB>running(true|false). Swarm tasks and the VM's restricted worker are someone else's.
worker_containers() {
  local name image running swarm
  docker ps -a --format '{{.Names}}' | while read -r name; do
    [ -n "$name" ] && [ "$name" != "$VM_NAME" ] && [ "${name%-prev}" = "$name" ] || continue
    IFS=$'\t' read -r image running swarm < <(docker inspect -f $'{{.Config.Image}}\t{{.State.Running}}\t{{index .Config.Labels "com.docker.swarm.service.name"}}' "$name" 2>/dev/null) || continue
    case "$image" in "$IMAGE_REPO"|"$IMAGE_REPO":*|"$IMAGE_REPO"@*) ;; *) continue;; esac
    [ -z "$swarm" ] || [ "$swarm" = "<no value>" ] || continue
    printf '%s\t%s\n' "$name" "$running"
  done
}
# The registry digests the image a container runs is known by (`docker pull` records the index digest), one per line
running_digests() {
  local image_id
  image_id="$(docker inspect -f '{{.Image}}' "$1")"
  docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$image_id" 2>/dev/null | sed -n "s|^$IMAGE_REPO@||p"
}
# idle = nothing in the container but the worker process itself and its tunnel; anything else is a job or a chat turn. `docker top` needs a PID column
# (`-eo args` alone is refused: «Couldn't find PID field in ps output»), and when it does not answer at all the worker counts as BUSY — never restart what cannot be seen.
busy() {
  local procs extra
  procs="$(docker top "$1" -eo pid,args 2>/dev/null)" || return 0
  [ -n "$procs" ] || return 0
  extra="$(printf '%s\n' "$procs" | tail -n +2 | awk '{ $1 = ""; sub(/^[[:space:]]+/, ""); print }' | grep -vE '^(node dist/index\.js|xray run )' | grep -c . || true)"
  [ "${extra:-0}" -gt 0 ]
}

# The `docker run` options that make the same container again, NUL-separated on stdout; exit 3 + the reason on stderr when the container has something they cannot reproduce.
recreate_args() {
  docker inspect "$1" > "$STATE_DIR/inspect.json"
  docker image inspect "$(docker inspect -f '{{.Image}}' "$1")" > "$STATE_DIR/image.json"
  python3 - "$STATE_DIR/inspect.json" "$STATE_DIR/image.json" <<'PY'
import json, sys

c = json.load(open(sys.argv[1]))[0]
img = json.load(open(sys.argv[2]))[0]
cfg, host = c.get("Config") or {}, c.get("HostConfig") or {}
problems = []

def refuse(what):
    problems.append(what)

if host.get("Privileged"): refuse("privileged")
if host.get("CapAdd"): refuse("cap-add " + ",".join(host["CapAdd"]))
if host.get("Devices"): refuse("devices")
if host.get("PortBindings"): refuse("published ports")
if host.get("PidMode") or host.get("IpcMode") not in (None, "", "private", "shareable"): refuse("pid/ipc mode")
if host.get("VolumesFrom") or host.get("Links"): refuse("volumes-from/links")
net = host.get("NetworkMode") or "default"
networks = list(((c.get("NetworkSettings") or {}).get("Networks") or {}).keys())
if net not in ("default", "bridge") or [n for n in networks if n != "bridge"]: refuse("network " + net)
if cfg.get("Entrypoint") != (img.get("Config") or {}).get("Entrypoint") or cfg.get("Cmd") != (img.get("Config") or {}).get("Cmd"):
    refuse("its own command")

args = ["--name", c["Name"].lstrip("/"), "-d"]
rp = host.get("RestartPolicy") or {}
if rp.get("Name") and rp["Name"] != "no":
    args += ["--restart", rp["Name"] + (":%d" % rp["MaximumRetryCount"] if rp["Name"] == "on-failure" and rp.get("MaximumRetryCount") else "")]
if cfg.get("StopTimeout") is not None: args += ["--stop-timeout", str(cfg["StopTimeout"])]
if host.get("NanoCpus"): args += ["--cpus", "%g" % (host["NanoCpus"] / 1e9)]
if host.get("Memory"): args += ["--memory", str(host["Memory"])]
if host.get("CpuShares"): args += ["--cpu-shares", str(host["CpuShares"])]
if host.get("Init"): args += ["--init"]
if host.get("ReadonlyRootfs"): args += ["--read-only"]
for cap in host.get("CapDrop") or []: args += ["--cap-drop", cap]
for opt in host.get("SecurityOpt") or []: args += ["--security-opt", opt]
for path, opts in (host.get("Tmpfs") or {}).items(): args += ["--tmpfs", path + (":" + opts if opts else "")]
for entry in host.get("ExtraHosts") or []: args += ["--add-host", entry]
for dns in host.get("Dns") or []: args += ["--dns", dns]
if cfg.get("User") and cfg.get("User") != (img.get("Config") or {}).get("User"): args += ["--user", cfg["User"]]
log = host.get("LogConfig") or {}
if log.get("Type") and log["Type"] != "json-file": args += ["--log-driver", log["Type"]]
for k, v in (log.get("Config") or {}).items(): args += ["--log-opt", "%s=%s" % (k, v)]
for m in c.get("Mounts") or []:
    ro = "" if m.get("RW", True) else ":ro"
    if m.get("Type") == "volume" and m.get("Name"): args += ["-v", "%s:%s%s" % (m["Name"], m["Destination"], ro)]
    elif m.get("Type") == "bind": args += ["-v", "%s:%s%s" % (m["Source"], m["Destination"], ro)]
    else: refuse("mount of type %s" % m.get("Type"))
# The owner's environment = what is not the image's own (PATH, NODE_VERSION… come from the new image); a used enrolment code is never passed again (the key is in the state volume).
own = set((img.get("Config") or {}).get("Env") or [])
for e in cfg.get("Env") or []:
    if e in own or e.startswith("WORKER_ENROLL_CODE="): continue
    args += ["-e", e]

if problems:
    sys.stderr.write("; ".join(problems))
    sys.exit(3)
sys.stdout.write("\0".join(args))
PY
}

proven() { # name: up, «ready» in its log, still up a moment later — within READY_WAIT_SECONDS
  local waited=0
  while [ "$waited" -lt "$READY_WAIT_SECONDS" ]; do
    if [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = true ] && docker logs --tail 200 "$1" 2>&1 | grep -q 'pipe-worker ready'; then
      sleep "${READY_SETTLE_SECONDS:-5}"
      [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = true ] && return 0
      return 1
    fi
    sleep "$READY_POLL_SECONDS"; waited=$((waited + READY_POLL_SECONDS))
  done
  return 1
}

# update <name> <digest>: 0 updated, 1 failed and rolled back (or worse — told), 2 nothing done
update_one() {
  local name="$1" digest="$2" args=() old="$1-prev" why old_image
  old_image="$(docker inspect -f '{{.Image}}' "$name")"
  if ! why="$( { recreate_args "$name" > "$STATE_DIR/args.bin"; } 2>&1 )"; then
    alert_once "unsupported-$name" "Worker $name on $HOST is not updated automatically: it was made with ${why:-something this script cannot reproduce} — recreate it by hand (infra/worker-update/README.md)"
    return 2
  fi
  rm -f "$STATE_DIR/told-unsupported-$name"
  while IFS= read -r -d '' a; do args+=("$a"); done < <(cat "$STATE_DIR/args.bin"; printf '\0')

  docker pull -q "$IMAGE_REPO@$digest" >/dev/null 2>"$STATE_DIR/pull.log" || { log "$name: pull of $digest failed ($(tail -1 "$STATE_DIR/pull.log")) — tried again next pass"; return 2; }

  docker rm -f "$old" >/dev/null 2>&1 || true
  docker rename "$name" "$old" || return 2
  docker stop -t 900 "$old" >/dev/null || { docker rename "$old" "$name" || true; return 2; }
  # the old one must not come back by itself (its restart policy) while the new one is tried
  docker update --restart no "$old" >/dev/null 2>&1 || true
  if docker run "${args[@]}" "$IMAGE_REPO@$digest" </dev/null >"$STATE_DIR/run.log" 2>&1 && proven "$name"; then
    docker rm "$old" >/dev/null 2>&1 || true
    # the previous image goes too (boards have small disks, and every release is a few hundred MB); Docker refuses while another container still uses it, which is fine
    docker image rm "$old_image" >/dev/null 2>&1 || true
    return 0
  fi
  docker logs --tail 20 "$name" > "$STATE_DIR/failed-$name.log" 2>&1 || true
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker rename "$old" "$name"
  docker update --restart "$(python3 -c 'import json,sys; rp=json.load(open(sys.argv[1]))[0]["HostConfig"]["RestartPolicy"]; print(rp["Name"] or "no")' "$STATE_DIR/inspect.json")" "$name" >/dev/null 2>&1 || true
  docker start "$name" >/dev/null && proven "$name" && return 1
  return 4
}

if [ "${1:-}" = status ]; then
  echo "published: $(registry_digest 2>/dev/null || echo '<unreachable>')"
  echo "failed:    $(cat "$STATE_DIR/failed.txt" 2>/dev/null || echo '<none>')"
  if [ -f "$STATE_DIR/last-checked" ]; then echo "last checked: $(( ($(date +%s) - $(date -r "$STATE_DIR/last-checked" +%s)) / 60 )) min ago"; else echo "last checked: never"; fi
  worker_containers | while IFS=$'\t' read -r name running; do
    echo "container: $name running=$running image=$(running_digests "$name" | head -1)"
  done
  [ -s "$STATE_DIR/alerts.log" ] && { echo "last alerts:"; tail -3 "$STATE_DIR/alerts.log" | sed 's/^/  /'; }
  exit 0
fi
[ -z "${1:-}" ] || { sed -n '5,7p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
case "$VERIFY_SIGNATURES" in off|warn|enforce) ;; *) log "VERIFY_SIGNATURES must be off, warn or enforce — using warn"; VERIFY_SIGNATURES=warn;; esac

exec 9>"$STATE_DIR/lock"
flock -n 9 || { log "another pass is running"; exit 0; }

# A pass that was cut off mid-way (power, a crash) can leave the old container renamed to <name>-prev and no <name>: it is put back and started before anything else.
for prev in $(docker ps -a --format '{{.Names}}' | grep -- '-prev$' || true); do
  base="${prev%-prev}"
  case "$(docker inspect -f '{{.Config.Image}}' "$prev" 2>/dev/null)" in "$IMAGE_REPO"|"$IMAGE_REPO":*|"$IMAGE_REPO"@*) ;; *) continue;; esac
  [ -z "$(docker ps -aq -f "name=^${base}\$")" ] || continue
  docker rename "$prev" "$base" && docker update --restart unless-stopped "$base" >/dev/null 2>&1; docker start "$base" >/dev/null 2>&1 || true
  alert "Worker $base on $HOST: an update was cut off half-way — the previous container is back and started"
done

containers="$(worker_containers)"
[ -n "$containers" ] || { log "no worker container on this machine — nothing done"; exit 0; }

new_digest="$(registry_digest)" || { log "GHCR unreachable — nothing done, the workers stay on the image they have"; exit 0; }
[ -n "$new_digest" ] || { log "no stable tag for $IMAGE_NAME yet"; exit 0; }
touch "$STATE_DIR/last-checked"
if [ "$new_digest" = "$(cut -d' ' -f1 "$STATE_DIR/failed.txt" 2>/dev/null || true)" ]; then log "image $new_digest already failed here — waiting for a newer one"; exit 0; fi

verified=""
status=0
while IFS=$'\t' read -r name running; do
  if running_digests "$name" | grep -qx "$new_digest"; then rm -f "$STATE_DIR/busy-since-$name" "$STATE_DIR/told-busy-$name"; continue; fi
  [ "$running" = true ] || { log "$name is not running (stopped on purpose?) — not updating a stopped worker"; continue; }

  if busy "$name"; then
    [ -f "$STATE_DIR/busy-since-$name" ] || date +%s > "$STATE_DIR/busy-since-$name"
    if [ $(( $(date +%s) - $(cat "$STATE_DIR/busy-since-$name") )) -ge $((BUSY_ALERT_HOURS * 3600)) ]; then
      alert_once "busy-$name" "Worker $name on $HOST: a new image waits for ${BUSY_ALERT_HOURS} h — the worker has been busy the whole time (not forced)"
    fi
    log "$name is busy — the update to $new_digest waits"; continue
  fi
  rm -f "$STATE_DIR/busy-since-$name" "$STATE_DIR/told-busy-$name"

  if [ -z "$verified" ] && [ "$VERIFY_SIGNATURES" != off ]; then
    if why="$(verify_signature "$new_digest")"; then log "the signature of $new_digest verifies"
    elif [ "$VERIFY_SIGNATURES" = enforce ]; then alert "Workers on $HOST: image ${new_digest:0:19} NOT deployed — the signature does not verify ($why)"; exit 1
    else log "signature check failed ($why) — updating anyway (VERIFY_SIGNATURES=warn)"; fi
  fi
  verified=1

  log "updating $name to $new_digest"
  rc=0; update_one "$name" "$new_digest" || rc=$?
  case "$rc" in
    0) alert "Worker $name on $HOST: updated to ${new_digest:0:19} (up, ready)";;
    1) echo "$new_digest $(date -u +%FT%TZ)" > "$STATE_DIR/failed.txt"; status=1
       alert "Worker $name on $HOST: image ${new_digest:0:19} did not come up ready — the previous container is back and running; a newer image will be tried ($(grep -v '^\s*$' "$STATE_DIR/failed-$name.log" 2>/dev/null | tail -1 | cut -c1-160))";;
    4) echo "$new_digest $(date -u +%FT%TZ)" > "$STATE_DIR/failed.txt"; status=1
       alert "Worker $name on $HOST: image ${new_digest:0:19} did not come up AND the previous container did not start again — needs a hand: docker ps -a; sudo /usr/local/lib/pipe-worker-update/worker-update.sh status";;
  esac
  # one failed image is not tried on the next container of this machine either
  [ "$status" = 0 ] || break
done <<< "$containers"
exit "$status"
