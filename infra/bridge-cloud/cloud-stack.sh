#!/usr/bin/env bash
#
# The bridge stack on the cloud VM, from a workstation (CLOUD-FIRST-PLAN Stage 6). Needs Stage 4 (the tunnel and `bridge-pg`, loaded from white) first.
#
#   cloud-stack.sh deploy     # everything below, in order; every step refuses with a reason; safe to run again
#   cloud-stack.sh verify     # the acceptance checks, on the VM, nothing changed
#   cloud-stack.sh status
#
# `deploy` does, in this order:
#   1. puts deploy-cloud.sh, bridge-cloud.yml and bridge-pg.sh on the VM (/usr/local/lib/pipe-bridge-cloud) and re-runs `bridge-pg.sh init` (idempotent: rewrites pg_hba.conf and reloads it — the backend's
#      connection is refused without the Docker-range line);
#   2. CHECKS THE FENCE CAN WORK: the leader record `_leader.ntlstl.dev` must say `epoch=N;site=pi` (N ≥ 1) on BOTH reg.ru name servers, as read from white — otherwise nothing would tell this site it
#      is not the leader; the record is written by infra/dns/flip.sh (`flip.sh pi --epoch 1 --apply`), not here;
#   3. sets the term of the VM's copy of the database to epoch 0, site vm (older than the record → the backend starts fenced);
#   4. creates the env file on the VM (own JWT secrets, a placeholder encryption key, the DB password of bridge-pg) and takes only the sign-in allowlist EMAILS from white, over two ssh sessions, unprinted;
#   5. reads from white the images it runs (pinned by digest) — the VM runs exactly them, so the migrations are already applied;
#   6. removes the OLD stack `bridge` of this VM when it is the old one (its frontend is not a GHCR image; its backend and worker have been at 0 replicas for weeks) — D4 of the plan — and deploys the new one.
# White is not changed in any way. Targets: WHITE (pi@192.168.50.11), VM (bmazur@89.169.132.49, VM_SSH_OPTS «-i ~/.ssh/pipe_cloud_vm»).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WHITE="${WHITE:-pi@192.168.50.11}"
VM="${VM:-bmazur@89.169.132.49}"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
WHITE_SSH_OPTS="${WHITE_SSH_OPTS:-}"
RETRY_PAUSE="${RETRY_PAUSE:-10}"
LIB=/usr/local/lib/pipe-bridge-cloud
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=30)

die() { echo "$*" >&2; exit 1; }
vm_ssh() { # shellcheck disable=SC2086
  ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }
vm_retry() { local n; for n in 1 2 3 4; do if vm_ssh "$@"; then return 0; fi; [ "$n" = 4 ] || { echo "vm: attempt $n failed — again in ${RETRY_PAUSE}s" >&2; sleep "$RETRY_PAUSE"; }; done; return 1; }
white_ssh() { # shellcheck disable=SC2086
  ssh "${SSH_BASE[@]}" $WHITE_SSH_OPTS "$WHITE" "$@"; }

cmd_deploy() {
  echo "== 1. files on the VM"
  tar -C "$HERE" -c deploy-cloud.sh bridge-cloud.yml bridge-pg.sh 2>/dev/null | vm_retry "sudo install -d -m 755 $LIB && sudo tar -x -C $LIB 2>/dev/null; sudo chmod 755 $LIB/*.sh"

  echo "== 1b. bridge-pg re-reads its pg_hba (the backend's Docker range is in it)"
  vm_retry "sudo $LIB/bridge-pg.sh init"

  echo "== 2. the leader record must exist, or the fence has nothing to read"
  rec="$(white_ssh 'cd ~/pipe-dns && ./regru.sh query _leader.ntlstl.dev TXT' 2>&1 || true)"
  ok="$(printf '%s\n' "$rec" | grep -cE 'epoch=[1-9][0-9]*;site=pi' || true)"
  [ "$ok" -ge 2 ] || die "REFUSED: ns1 AND ns2 must both show «epoch=N;site=pi» (N ≥ 1) for _leader.ntlstl.dev; they show:
$rec
Write it first: on white, infra/dns/flip.sh pi --epoch 1 --apply (the same epoch white already has; see docs/failover-drill.md)"
  echo "ok: $(printf '%s\n' "$rec" | head -1)"

  echo "== 3. this database's own term: epoch 0, site vm (older than the record → fenced)"
  vm_retry "sudo $LIB/bridge-pg.sh own-term set vm 0"

  echo "== 4. the VM's own settings (nothing of white's secrets except the sign-in allowlist)"
  vm_retry "sudo $LIB/deploy-cloud.sh init"
  if ! vm_retry "sudo $LIB/deploy-cloud.sh check" | grep -q 'set      EMAILS'; then
    white_ssh "sed -n 's/^EMAILS=//p' ~/.pipe/bridge.env | head -1" | vm_retry "sudo $LIB/deploy-cloud.sh set EMAILS"
  else echo "EMAILS: already set"; fi

  echo "== 5. the images white runs, pinned by digest"
  backend="$(white_ssh "docker service inspect bridge_backend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}'")"
  frontend="$(white_ssh "docker service inspect bridge_frontend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}'")"
  case "$backend$frontend" in *@sha256:*@sha256:*) ;; *) die "white's service images are not both pinned by digest: «$backend» «$frontend»";; esac
  echo "backend:  $backend"; echo "frontend: $frontend"

  echo "== 6. the old stack of this VM, then the new one"
  old="$(vm_retry "sudo docker service inspect bridge_frontend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null" || true)"
  case "$old" in
    '') echo "no stack «bridge» on the VM" ;;
    ghcr.io/*) echo "the stack «bridge» here is already the new one — updating it" ;;
    *) echo "removing the old stack «bridge» (frontend $old; its backend and worker were at 0 replicas)"
       vm_retry "sudo docker stack rm bridge >/dev/null; for i in \$(seq 1 40); do [ -z \"\$(sudo docker ps -q -f name=bridge_)\" ] && [ -z \"\$(sudo docker network ls -q -f name=bridge_)\" ] && break; sleep 2; done; sudo docker ps -a --format '{{.Names}}' | grep -c '^bridge_' || true" ;;
  esac
  vm_retry "sudo env IMAGE_BACKEND='$backend' IMAGE_FRONTEND='$frontend' $LIB/deploy-cloud.sh up"
  echo "deployed — now: $0 verify"
}

cmd_verify() {
  vm_retry 'bash -s' <<'REMOTE'
fail=0
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }
for i in $(seq 1 30); do [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3300/api/v1/health)" = 200 ] && break; sleep 3; done
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3300/api/v1/health)" = 200 ] && ok "backend /api/v1/health 200 (the database answers over the tunnel, no pending migrations)" || bad "backend /api/v1/health is not 200"
body="$(curl -s -w ' HTTP%{http_code}' http://127.0.0.1:3300/api/v1/health/leader)"
case "$body" in *'"site":"vm"'*'"leader":false'*HTTP503*|*'"site":"vm"'*'"superseded":true'*HTTP503*) ok "/health/leader: 503, this site is vm and has been superseded (fenced)";; *) bad "/health/leader is not the fenced answer: $body";; esac
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:3300/api/v1/fence-probe)" = 503 ] && ok "a write (POST) is refused with 503" || bad "a POST was not refused with 503"
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3305/)" = 200 ] && ok "frontend serves on :3305" || bad "frontend is not serving on :3305"
h="$(curl -sk -D - -o /dev/null --resolve api.bridge.ntlstl.dev:443:127.0.0.1 https://api.bridge.ntlstl.dev/api/v1/health)"
echo "$h" | head -1 | grep -q ' 200' && echo "$h" | grep -qi '^x-pipe-site: vm' && ok "through the VM's nginx (--resolve, -k: the old certificate has expired): 200 and X-Pipe-Site: vm" || bad "nginx path to the API: $(echo "$h" | head -1)"
[ "$(curl -sk -o /dev/null -w '%{http_code}' --resolve bridge.ntlstl.dev:443:127.0.0.1 https://bridge.ntlstl.dev/)" = 200 ] && ok "through nginx: the frontend 200" || bad "nginx path to the frontend"
logs="$(sudo docker service logs bridge_backend --tail 300 2>&1)"
echo "$logs" | grep -qi 'replaced\|superseded' && ok "the backend logged that it was replaced (fenced)" || bad "no «replaced» line in the backend log"
echo "$logs" | grep -qiE 'getUpdates|telegram.*poll(ing)? (started|running)' && bad "the backend polls Telegram" || ok "no Telegram polling in the log"
sudo docker service ls --format '{{.Name}} {{.Replicas}}' | grep '^bridge_' | sed 's/^/     /'
free -m | sed -n 2p | awk '{print "     memory: " $7 " MB available"}'
exit $fail
REMOTE
}

case "${1:-}" in
  deploy) cmd_deploy;;
  verify) cmd_verify;;
  status) vm_retry "sudo $LIB/deploy-cloud.sh status";;
  *) sed -n '3,8p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac
