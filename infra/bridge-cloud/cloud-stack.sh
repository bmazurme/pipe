#!/usr/bin/env bash
#
# The bridge stack on the cloud VM, from a workstation (CLOUD-FIRST-PLAN Stage 6). Needs Stage 4 (the tunnel and `bridge-pg`, loaded from white) first.
#
#   cloud-stack.sh deploy     # everything below, in order; every step refuses with a reason; safe to run again
#   cloud-stack.sh verify     # the acceptance checks, on the VM, nothing changed
#   cloud-stack.sh rehearse   # what the fenced stack cannot show: sign-in state, a chat, a file upload and download — on a THROWAWAY copy of the database and a throwaway backend (below)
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
# retried only when SSH ITSELF failed (exit 255: the VM's sshd drops connections now and then) — a remote command that ran and failed is not run a second time
_vm_retry() { # <input file> command… — one ssh attempt, repeated only when ssh itself failed (exit 255); every attempt gets the SAME input
  local in="$1" n rc; shift
  for n in 1 2 3 4; do vm_ssh "$@" < "$in" && return 0; rc=$?; [ "$rc" = 255 ] || return "$rc"; [ "$n" = 4 ] || { echo "vm: attempt $n failed — again in ${RETRY_PAUSE}s" >&2; sleep "$RETRY_PAUSE"; }; done
  return 255
}
vm_retry() { _vm_retry /dev/null "$@"; }   # no input: NOTHING is read from this script's stdin (a script run from a shell whose stdin never closes must not wait for it)
vm_retry_in() { # the input (a pipe, a file, a heredoc) is read ONCE and given to every attempt: a retry with an empty stdin would make «bash -s» run nothing and report success, or «tee» write an empty file
  local in rc; in="$(mktemp)"; cat > "$in"; _vm_retry "$in" "$@"; rc=$?; rm -f "$in"; return "$rc"
}
white_ssh() { # shellcheck disable=SC2086
  ssh "${SSH_BASE[@]}" $WHITE_SSH_OPTS "$WHITE" "$@"; }

cmd_deploy() {
  echo "== 1. files on the VM"
  tar -C "$HERE" -c deploy-cloud.sh bridge-cloud.yml bridge-pg.sh 2>/dev/null | vm_retry_in "sudo install -d -m 755 $LIB && sudo tar -x --no-same-owner -C $LIB 2>/dev/null; sudo chmod 755 $LIB/*.sh"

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
    white_ssh "sed -n 's/^EMAILS=//p' ~/.pipe/bridge.env | head -1" | vm_retry_in "sudo $LIB/deploy-cloud.sh set EMAILS"
  else echo "EMAILS: already set"; fi

  echo "== 5. the images white runs, pinned by digest"
  backend="$(white_ssh "docker service inspect bridge_backend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}'")"
  frontend="$(white_ssh "docker service inspect bridge_frontend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}'")"
  case "$backend$frontend" in *@sha256:*@sha256:*) ;; *) die "white's service images are not both pinned by digest: «${backend}» «${frontend}»";; esac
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
  vm_retry_in 'bash -s' <<'REMOTE'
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
# the container's own log, not `docker service logs`: the service view reaches into every old task and, after a few redeploys, was seen to hang until the connection was dropped
logs="$(sudo docker logs --tail 300 "$(sudo docker ps -q --filter name=bridge_backend | head -1)" 2>&1)"
echo "$logs" | grep -qi 'replaced\|superseded' && ok "the backend logged that it was replaced (fenced)" || bad "no «replaced» line in the backend log"
echo "$logs" | grep -qiE 'getUpdates|telegram.*poll(ing)? (started|running)' && bad "the backend polls Telegram" || ok "no Telegram polling in the log"
sudo docker service ls --format '{{.Name}} {{.Replicas}}' | grep '^bridge_' | sed 's/^/     /'
free -m | sed -n 2p | awk '{print "     memory: " $7 " MB available"}'
exit $fail
REMOTE
}

cmd_rehearse() {
  # The fenced backend refuses every write, so the writing paths are exercised on a second, throwaway backend: the same image, an UNFENCED site `rehearsal`, a clone of the database (database
  # bridge_rehearsal inside bridge-pg), its own uploads directory, port 3399 on the host (the VM's firewall drops it from outside), no Telegram / GitHub / OAuth secrets and a random encryption key —
  # so nothing stored in the copy can be decrypted, and nothing leaves the VM. A session of the cloned database is made valid and a JWT is signed with the throwaway's own secret.
  # Everything is removed at the end, also when a step fails. The real database and the fenced stack are not touched.
  vm_retry_in 'bash -s' <<'REMOTE'
set -u
PG=bridge-pg; DB=bridge_rehearsal; NAME=bridge-rehearsal; PORT=3399
IMG="$(sudo docker service inspect bridge_backend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}')" || { echo "no bridge_backend service — deploy first" >&2; exit 1; }
EF="$(umask 077; mktemp)"; UP="$(mktemp -d)"
cleanup() { sudo docker rm -f "$NAME" >/dev/null 2>&1; sudo docker exec "$PG" dropdb -p 5433 -U bridge --if-exists "$DB" >/dev/null 2>&1; rm -rf "$EF" "$UP"; echo "(the throwaway backend, its database and its files are removed)"; }
trap cleanup EXIT
fail=0; ok() { echo "ok   $1"; }; bad() { echo "FAIL $1"; fail=1; }
sudo docker exec "$PG" dropdb -p 5433 -U bridge --if-exists "$DB" >/dev/null 2>&1
sudo docker exec "$PG" createdb -p 5433 -U bridge "$DB" || { echo "cannot create the throwaway database" >&2; exit 1; }
sudo docker exec "$PG" sh -c "pg_dump -p 5433 -U bridge -Fc ntlstl-db | pg_restore -p 5433 -U bridge -d $DB --no-owner --no-acl" || { echo "cloning the database failed" >&2; exit 1; }
sq() { sudo docker exec -i "$PG" psql -p 5433 -U bridge -d "$DB" -Atq -F '|' "$@" < /dev/null; }
tbl="$(sq -c "select table_name from information_schema.tables where table_schema='public' and table_name ilike 'session%' order by 1 limit 1")"
row="$(sq -c "update \"$tbl\" set \"revokedAt\" = null, \"expiresAt\" = now() + interval '1 day' where id = (select max(id) from \"$tbl\") returning id, \"userId\"")"
sid="${row%%|*}"; uid="${row##*|}"
[ -n "$sid" ] && [ -n "$uid" ] && ok "the cloned database has a usable session (user $uid)" || { bad "no session to use ($tbl)"; exit 1; }
secret="$(openssl rand -hex 32)"
{ sudo sed -n 's/^POSTGRES_PASSWORD=/POSTGRES_PASSWORD=/p;s/^EMAILS=/EMAILS=/p' /etc/pipe-bridge-cloud.env
  printf 'NODE_ENV=production\nPORT=%s\nPOSTGRES_HOST=127.0.0.1\nPOSTGRES_PORT=5433\nPOSTGRES_USER=bridge\nPOSTGRES_DB=%s\nJWT_SECRET=%s\nREFRESH_JWT_SECRET=%s\nCREDENTIALS_ENC_KEY=%s\nSTORAGE_DRIVER=local\nTRUST_PROXY=uniquelocal\nSITE_ID=rehearsal\nTELEGRAM_POLLING=false\n' "$PORT" "$DB" "$secret" "$(openssl rand -hex 32)" "$(openssl rand -base64 32)"; } > "$EF"
sudo docker run -d --name "$NAME" --network host --memory 384m --env-file "$EF" -v "$UP":/app/uploads "$IMG" >/dev/null || { echo "cannot start the throwaway backend" >&2; exit 1; }
for i in $(seq 1 40); do [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$PORT/api/v1/health)" = 200 ] && break; sleep 3; done
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$PORT/api/v1/health)" = 200 ] && ok "the throwaway backend is up on the cloned database" || { bad "the throwaway backend did not come up"; sudo docker logs "$NAME" 2>&1 | tail -5; exit 1; }
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$PORT/api/v1/health/leader)" = 200 ] && ok "unfenced: /health/leader is 200 here (the real stack's is 503)" || bad "/health/leader is not 200 on the throwaway"
tok="$(sudo docker run --rm --env-file "$EF" --entrypoint node "$IMG" -e "process.stdout.write(require('jsonwebtoken').sign({sub:$uid,sessionId:$sid},process.env.JWT_SECRET,{expiresIn:'15m'}))")"
A="Authorization: Bearer $tok"
code="$(curl -s -o /dev/null -w '%{http_code}' -H "$A" http://127.0.0.1:$PORT/api/v1/chat/chats)"; [ "$code" = 200 ] && ok "a signed-in request is accepted (the sessions of the copy work): GET chats 200" || bad "GET chats with a valid token: $code"
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$PORT/api/v1/chat/chats)" = 401 ] && ok "the same request without the token: 401" || bad "chats without a token did not give 401"
chat="$(curl -s -H "$A" -H 'Content-Type: application/json' -d '{"model":"sonnet"}' http://127.0.0.1:$PORT/api/v1/chat/chats)"
cid="$(printf '%s' "$chat" | sed -n 's/.*"id":\([0-9]*\).*/\1/p' | head -1)"
[ -n "$cid" ] && ok "a chat is created (id $cid)" || bad "chat creation: $chat"
[ -n "$cid" ] && [ "$(curl -s -o /dev/null -w '%{http_code}' -H "$A" http://127.0.0.1:$PORT/api/v1/chat/chats/$cid/messages)" = 200 ] && ok "the chat's messages are readable" || bad "chat messages"
printf 'cloud rehearsal %s\n' "$(date +%s)" > "$UP.txt"
up="$(curl -s -H "$A" -F "file=@$UP.txt" http://127.0.0.1:$PORT/api/v1/storage)"
fid="$(printf '%s' "$up" | sed -n 's/.*"id":\([0-9]*\).*/\1/p' | head -1)"
[ -n "$fid" ] && ok "a file is uploaded (id $fid)" || bad "upload: $up"
if [ -n "$fid" ]; then
  curl -s -H "$A" -o "$UP.down" http://127.0.0.1:$PORT/api/v1/storage/$fid/download
  cmp -s "$UP.txt" "$UP.down" && ok "the file downloads byte for byte" || bad "the downloaded file differs"
  sleep 1; [ "$(curl -s -o /dev/null -w '%{http_code}' -H "$A" http://127.0.0.1:$PORT/api/v1/storage/$fid/download)" != 200 ] && ok "and is gone after the download (the mailbox rule)" || bad "the file is still there after the download"
fi
rm -f "$UP.txt" "$UP.down"
sudo docker logs "$NAME" 2>&1 | grep -qiE 'telegram.*(start|poll)' && bad "the throwaway talked to Telegram" || ok "no Telegram activity"
exit $fail
REMOTE
}

case "${1:-}" in
  deploy) cmd_deploy;;
  rehearse) cmd_rehearse;;
  verify) cmd_verify;;
  status) vm_retry "sudo $LIB/deploy-cloud.sh status";;
  *) sed -n '3,8p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac
