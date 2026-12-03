#!/usr/bin/env bash
#
# The restricted WORKER on the cloud VM (CLOUD-FIRST-PLAN Stage 7, decision D9). Run as root ON the VM; cloud-worker.sh drives it from a workstation.
#
#   worker-vm.sh fw             # the network rules of the worker's own network (idempotent; `start` does it first, and the boot unit does it again)
#   worker-vm.sh start          # the container `pipe-worker-vm`, hardened and limited; a pull of the image is pinned by digest and kept in /etc/pipe-worker-vm.env
#   worker-vm.sh enroll         # the one-time code (brn_…, from Worker → Worker'ы → Добавить) read from STDIN → the worker exchanges it for its own key
#   worker-vm.sh selftest       # proves the restrictions from INSIDE the container (see below); exit 1 if any is not true
#   worker-vm.sh status | stop | remove
#
# What the worker is: a process that runs `claude --dangerously-skip-permissions` — arbitrary code — against the content of a task. On this host, next to the production database and the
# fenced bridge, that is dangerous, so the plan allows a LIGHT worker only, and everything it could reach is closed:
#   - it polls the ACTIVE bridge by name (https://api.bridge.ntlstl.dev — today white; after Stage 8 this very VM) like any machine client; it needs no database, and has none;
#   - its own Docker network `pipe-worker-net` (172.29.77.0/24): no other container shares it;
#   - raw/PREROUTING drops everything from that network to ANY address of this host (before the filter table, so the VM's own `-i br-+ ACCEPT` rule cannot let it in): not bridge-pg
#     on 10.77.0.1:5433, not the Docker API, not nginx, not sshd; DOCKER-USER drops what it sends into the WireGuard tunnel (red's ports). It can still reach the internet, which it needs;
#   - no Docker socket, no host mounts; read-only root, no capabilities except the two the image uses to drop to an unprivileged user for the job (docs: worker/README «Жёсткий контейнер»),
#     no-new-privileges, a pid limit; 512 MB and one CPU at low priority (the VM has ~640 MB free in all; the plan's ≤ 768 MB does not fit and a job that needs more belongs on a Pi);
#   - one job at a time (the worker's rule), a 14-minute grace on stop like the UI's command, state (its key) in a volume.
# Which jobs it gets is set in the UI, not here: restrict its models / pin heavy jobs to a Pi worker on the Worker page (the plan: «лёгкие»).
# Environment (tests): PIPE_ETC, WORKER_IMAGE (ghcr.io/bmazurme/pipe-worker:stable), BRIDGE_API_URL, WORKER_NAME (vm-worker), WORKER_SUBNET (172.29.77.0/24).
set -euo pipefail

CMD="${1:-}"
ETC="${PIPE_ETC:-/etc}"
ENV_FILE="$ETC/pipe-worker-vm.env"
NAME=pipe-worker-vm
NET=pipe-worker-net
SUBNET="${WORKER_SUBNET:-172.29.77.0/24}"
GATEWAY="${WORKER_GATEWAY:-172.29.77.1}"
IMAGE="${WORKER_IMAGE:-ghcr.io/bmazurme/pipe-worker:stable}"
API_URL="${BRIDGE_API_URL:-https://api.bridge.ntlstl.dev}"
WNAME="${WORKER_NAME:-vm-worker}"

usage() { sed -n '3,10p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
case "$CMD" in fw|start|enroll|selftest|status|stop|remove) ;; *) usage;; esac
[ "$(id -u)" = 0 ] || [ -n "${WORKER_ALLOW_NONROOT:-}" ] || { echo "run as root (sudo)" >&2; exit 1; }

running() { [ -n "$(docker ps -q -f "name=^${NAME}\$")" ]; }
exists() { [ -n "$(docker ps -aq -f "name=^${NAME}\$")" ]; }

fw() {
  docker network inspect "$NET" >/dev/null 2>&1 || docker network create --driver bridge --subnet "$SUBNET" --gateway "$GATEWAY" "$NET" >/dev/null
  # to this host, by any of its addresses — in raw/PREROUTING, ahead of everything the filter table or Docker or the lockdown helper accepts
  iptables -t raw -C PREROUTING -s "$SUBNET" -m addrtype --dst-type LOCAL -j DROP 2>/dev/null || iptables -t raw -I PREROUTING 1 -s "$SUBNET" -m addrtype --dst-type LOCAL -j DROP
  # into the tunnel to red (forwarded traffic: DOCKER-USER comes before Docker's own accept)
  iptables -N DOCKER-USER 2>/dev/null || true
  iptables -C DOCKER-USER -s "$SUBNET" -o wg0 -j DROP 2>/dev/null || iptables -I DOCKER-USER 1 -s "$SUBNET" -o wg0 -j DROP
  echo "firewall: $SUBNET cannot reach this host or the tunnel"
}

case "$CMD" in
  fw) fw;;
  start)
    fw
    if [ -f "$ENV_FILE" ] && [ -z "${UPDATE:-}" ]; then
      pinned="$(sed -n 's/^WORKER_IMAGE_PINNED=//p' "$ENV_FILE" | head -1)"
    else pinned=""; fi
    if [ -z "$pinned" ]; then
      docker pull -q "$IMAGE" >/dev/null
      pinned="$(docker image inspect --format '{{index .RepoDigests 0}}' "$IMAGE")"
      case "$pinned" in *@sha256:*) ;; *) echo "could not read the digest of $IMAGE ($pinned)" >&2; exit 1;; esac
      ( umask 077; printf 'WORKER_IMAGE_PINNED=%s\n' "$pinned" > "$ENV_FILE" ); chmod 600 "$ENV_FILE"
    fi
    echo "image: $pinned"
    exists && docker rm -f "$NAME" >/dev/null
    docker volume inspect "${NAME}-state" >/dev/null 2>&1 || docker volume create "${NAME}-state" >/dev/null
    docker volume inspect "${NAME}-work" >/dev/null 2>&1 || docker volume create "${NAME}-work" >/dev/null
    docker run -d --name "$NAME" --restart unless-stopped --network "$NET" \
      --stop-timeout 900 -e WORKER_SHUTDOWN_GRACE_SEC=840 \
      --cpus 1 --memory 512m --memory-swap 512m --cpu-shares 256 --pids-limit 256 \
      --cap-drop ALL --cap-add SETUID --cap-add SETGID --cap-add SETPCAP --security-opt no-new-privileges --read-only \
      --tmpfs /tmp:rw,nosuid,nodev,size=128m --tmpfs /home/pipe-runner:rw,nosuid,nodev,uid=101,gid=102,mode=0700,size=128m \
      -v "${NAME}-state":/app/.worker-state -v "${NAME}-work":/app/.worker-work \
      -e BRIDGE_API_URL="$API_URL" -e WORKER_NAME="$WNAME" \
      --log-driver json-file --log-opt max-size=10m --log-opt max-file=3 \
      "$pinned" >/dev/null
    echo "$NAME started — not yet connected: worker-vm.sh enroll (with the one-time code from the Worker page)"
    ;;
  enroll)
    running || { echo "$NAME is not running — start it first" >&2; exit 1; }
    IFS= read -r code || true
    case "$code" in brn_*) ;; *) echo "that does not look like an enrollment code (it starts with brn_)" >&2; exit 2;; esac
    # the code goes to the worker process on stdin, never onto a command line. As the worker's own user: `docker exec` defaults to root, and root without capabilities (--cap-drop ALL)
    # cannot write the 0700 state directory that belongs to pipe-worker — the first real enrolment failed with EACCES exactly there.
    printf '%s\n' "$code" | docker exec -i --user pipe-worker "$NAME" node dist/enrollCli.js -
    ;;
  selftest)
    running || { echo "$NAME is not running" >&2; exit 1; }
    bad=0
    probe() { # label expect(blocked|open) host port
      local out; out="$(docker exec "$NAME" node -e "const s=require('net').connect({host:'$3',port:$4,timeout:4000});s.on('connect',()=>{console.log('open');process.exit(0)});s.on('timeout',()=>{console.log('blocked');process.exit(0)});s.on('error',()=>{console.log('blocked');process.exit(0)})" 2>&1 | tail -1)"
      if [ "$out" = "$2" ]; then echo "ok   $1 ($out)"; else echo "FAIL $1: expected $2, got '$out'"; bad=1; fi
    }
    host_ip="$(ip -4 -o addr show dev eth0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1 || true)"
    probe "the host's own address, sshd (22)" blocked "${host_ip:-10.128.0.11}" 22
    probe "the gateway of its network, the host (22)" blocked "$GATEWAY" 22
    probe "bridge-pg through the tunnel address (10.77.0.1:5433)" blocked 10.77.0.1 5433
    probe "red through the tunnel (10.77.0.2:22)" blocked 10.77.0.2 22
    probe "the internet it needs (api.bridge.ntlstl.dev:443)" open api.bridge.ntlstl.dev 443
    docker exec "$NAME" sh -c 'grep -q "^NoNewPrivs:[[:space:]]*1" /proc/1/status' && echo "ok   no-new-privileges" || { echo "FAIL no-new-privileges"; bad=1; }
    docker exec "$NAME" sh -c 'test ! -e /var/run/docker.sock' && echo "ok   no Docker socket inside" || { echo "FAIL a Docker socket is inside"; bad=1; }
    docker exec "$NAME" sh -c 'touch /app/x 2>/dev/null' && { echo "FAIL the root filesystem is writable"; bad=1; } || echo "ok   the root filesystem is read-only"
    [ "$(docker inspect -f '{{.HostConfig.Memory}}' "$NAME")" = 536870912 ] && echo "ok   memory limit 512 MB" || { echo "FAIL memory limit"; bad=1; }
    [ -z "$(docker inspect -f '{{range .HostConfig.Binds}}{{.}} {{end}}' "$NAME" | tr ' ' '\n' | grep -E '^/' | head -1)" ] && echo "ok   no host directory mounted" || { echo "FAIL a host directory is mounted"; bad=1; }
    exit $bad
    ;;
  status) docker ps -a -f "name=^${NAME}\$" --format 'container: {{.Names}} {{.Status}} ({{.Image}})'; running && docker logs --tail 8 "$NAME" 2>&1 | cut -c1-200 || true;;
  stop) docker stop "$NAME" >/dev/null && echo "$NAME stopped (the key stays in the volume: start brings it back)";;
  remove) docker rm -f "$NAME" >/dev/null 2>&1 || true; echo "$NAME removed; the volumes ${NAME}-state (its key) and ${NAME}-work stay. Delete the worker on the Worker page to revoke the key."; ;;
esac
