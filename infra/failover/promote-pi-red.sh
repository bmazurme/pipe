#!/usr/bin/env bash
#
# The board side of «the cloud VM is gone, the home takes the lead» (CLOUD-FIRST-PLAN §5.2 steps 3–4). Run on red — by promote-pi.sh from your workstation, which has already checked that the VM is
# really gone, fenced it as far as it could, asked you to confirm, and put the decrypted ~/.pipe/bridge.env here. Idempotent: a repeated run continues from where it stopped.
#
#   promote-pi-red.sh <new-epoch>
#
#   1. promotes the replica of the VM's database (stack `bridgevm`, service `standby`) to a read-write primary
#   2. writes the NEW TERM into it: site_leader epoch = <new-epoch>, site = pi — the backend that starts below, and the VM if it ever comes back, read their own term from here
#   3. gives the role `bridge` the password the home stack knows (the VM's database was made with the VM's own password, and a replica carries roles): ALTER ROLE over the local socket, the password on stdin
#   4. moves the «primary» role to this board (label bridge-primary, failover=active — every deploy script then refuses to run elsewhere), exactly like failover-red.sh
#   4b. puts the uploaded files in place — the volume `bridge_bridge_uploads` here gets (a) white's copy (/srv/uploads-mirror/current) when the volume is empty, then (b) the VM's copy
#      (/srv/uploads-mirror-vm/current, from vm-uploads-pull-install.sh or `uploads-sync.sh from-vm`) merged in: files only ADDED, never overwritten, never deleted. Files the VM took after its last copy
#      are gone with it — the line says how old the copy is. D8: the two drivers share one key format (the path below the volume), so a copy is a copy.
#      With STORAGE_DRIVER=s3 in bridge.env (white's storage is the Garage bucket) the VM's copy is pushed INTO THE BUCKET instead (bucket-copy.sh, installed by prepare-red.sh; added only).
#   5. deploys the home stack here with POSTGRES_HOST=bridgevm_standby POSTGRES_REPLICAS=0 (no postgres service of its own), then joins the promoted service to the stack's network `bridge_internal`
#   6. waits for the API to report a healthy database and `/health/leader` 200, and says so on Telegram
# It does NOT touch DNS (promote-pi.sh does that last, from white — REG.API answers only there), the router, or the VM.
# Environment (tests): NODE_NAME, BRIDGE_DIR, ENV_FILE, DB_USER, HEALTH_URL, MAX_WAIT_SECONDS, STANDBY_FILTER, BUCKET_COPY.
set -euo pipefail

NEW_EPOCH="${1:-}"
case "$NEW_EPOCH" in ''|*[!0-9]*) echo "usage: $0 <new-epoch>  (a whole number, higher than every epoch seen)" >&2; exit 2;; esac
BRIDGE_DIR="${BRIDGE_DIR:-$HOME/bridge-pi}"
ENV_FILE="${ENV_FILE:-$HOME/.pipe/bridge.env}"
DB_USER="${DB_USER:-bridge}"
STANDBY_FILTER="${STANDBY_FILTER:-bridgevm_standby}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3300/api/v1/health}"
LEADER_URL="${LEADER_URL:-http://127.0.0.1:3300/api/v1/health/leader}"
MAX_WAIT_SECONDS="${MAX_WAIT_SECONDS:-300}"
ME="${NODE_NAME:-$(hostname)}"
UPLOADS_VOLUME="${UPLOADS_VOLUME:-bridge_bridge_uploads}"
HOME_COPY="${HOME_COPY:-/srv/uploads-mirror/current}"
VM_COPY="${VM_COPY:-/srv/uploads-mirror-vm}"
MAX_COPY_AGE_HOURS="${MAX_COPY_AGE_HOURS:-26}"
BUCKET_COPY="${BUCKET_COPY:-$HOME/failover/bucket-copy.sh}"

log() { echo "[$(date -u +%FT%TZ)] $*"; }
notify() { if [ -x /usr/local/bin/notify-telegram ]; then /usr/local/bin/notify-telegram "$1" || true; fi; }

[ -s "$ENV_FILE" ] || { echo "no $ENV_FILE — promote-pi.sh puts the decrypted secrets there" >&2; exit 1; }
[ -x "$BRIDGE_DIR/deploy.sh" ] || { echo "no $BRIDGE_DIR/deploy.sh — run infra/failover/prepare-red.sh first" >&2; exit 1; }
pw="$(sed -n 's/^POSTGRES_PASSWORD=//p' "$ENV_FILE" | head -1)"
[ -n "$pw" ] || { echo "no POSTGRES_PASSWORD in $ENV_FILE" >&2; exit 1; }

c="$(docker ps --filter "name=$STANDBY_FILTER" -q | head -1)"
[ -n "$c" ] || { echo "the replica of the VM's database ($STANDBY_FILTER) is not running here" >&2; exit 1; }
sql() { docker exec -i "$c" psql -v ON_ERROR_STOP=1 -U "$DB_USER" -Atq "$@" postgres; }

# --- 1. promote
if [ "$(sql -c 'SELECT pg_is_in_recovery()' </dev/null)" = t ]; then
  log "promoting the replica"
  sql -c 'SELECT pg_promote(wait => true, wait_seconds => 60)' </dev/null >/dev/null
  [ "$(sql -c 'SELECT pg_is_in_recovery()' </dev/null)" = f ] || { echo "the promotion did not finish" >&2; exit 1; }
else
  log "the replica is already a primary — continuing"
fi

# --- 2. the new term, in the database the application reads it from (the application's own database, not `postgres`)
docker exec -i "$c" psql -v ON_ERROR_STOP=1 -U "$DB_USER" -d "${POSTGRES_DB:-ntlstl-db}" -Atq -c "UPDATE site_leader SET epoch = $NEW_EPOCH, site = 'pi', \"updatedAt\" = now() WHERE id = 1 AND epoch < $NEW_EPOCH" </dev/null >/dev/null
term="$(docker exec -i "$c" psql -U "$DB_USER" -d "${POSTGRES_DB:-ntlstl-db}" -Atq -F '|' -c 'SELECT epoch, site FROM site_leader WHERE id = 1' </dev/null)"
[ "${term%%|*}" -ge "$NEW_EPOCH" ] || { echo "the term in the database is '$term', not epoch $NEW_EPOCH" >&2; exit 1; }
log "the term in the database: epoch ${term%%|*}, site ${term##*|}"

# --- 3. the password the home stack knows (stdin: never a command line)
printf "ALTER ROLE %s WITH PASSWORD '%s';\n" "$DB_USER" "$pw" | sql >/dev/null
log "the role $DB_USER has the home stack's password"

# --- 4. roles
for node in $(docker node ls -q); do
  host="$(docker node inspect "$node" --format '{{.Description.Hostname}}')"
  if [ "$host" != "$ME" ] && [ -n "$(docker node inspect "$node" --format '{{index .Spec.Labels "bridge-primary"}}')" ]; then
    docker node update --label-rm bridge-primary "$node" >/dev/null
    log "took the bridge-primary label off $host"
  fi
  # the VM led and white's node carries leader-site=vm (switch-to-vm.sh): deploy.sh refuses to start the stack next to a «leader» it believes in, so the home could never take over
  # (found in the 2026-12-11 drill). promote-pi.sh has established that the VM is gone, and the term written above says the home leads.
  if [ -n "$(docker node inspect "$node" --format '{{index .Spec.Labels "leader-site"}}')" ]; then
    docker node update --label-rm leader-site "$node" >/dev/null
    log "took the leader-site label off $host (the VM no longer leads)"
  fi
done
docker node update --label-add bridge-primary=true --label-add failover=active "$ME" >/dev/null
log "$ME is now bridge-primary, failover=active"

# --- 4b. the uploaded files (the VM's database says which files exist; the bytes must be here before the backend serves them)
if grep -q '^STORAGE_DRIVER=s3' "$ENV_FILE"; then
  # the files live in the bucket (white's own storage), but the VM led and took files into ITS volume: red's copy of it goes into the bucket — added only, never overwritten
  if sudo test -d "$VM_COPY/current" && [ -n "$(sudo ls -A "$VM_COPY/current" 2>/dev/null)" ]; then
    [ -r "$BUCKET_COPY" ] || { echo "no $BUCKET_COPY (prepare-red.sh installs it) — cannot put the VM's files into the bucket" >&2; exit 1; }
    stamp="$(sudo cat "$VM_COPY/last-success" 2>/dev/null || true)"
    if sudo env ENV_FILE="$ENV_FILE" bash "$BUCKET_COPY" push "$VM_COPY/current" >/dev/null; then
      if [ -n "$stamp" ] && [ "$stamp" -gt 0 ] 2>/dev/null; then
        age_h=$(( ( $(date +%s) - stamp ) / 3600 ))
        log "uploads (STORAGE_DRIVER=s3): the VM's copy ($(sudo find "$VM_COPY/current" -type f | wc -l | tr -d ' ') files, ${age_h} h old) is merged into the bucket — files the VM took since are lost with it"
        [ "$age_h" -le "$MAX_COPY_AGE_HOURS" ] || notify "⚠️ Переход на дом: копия файлов VM устарела ($age_h ч) — файлы, загруженные позже, потеряны

ЧТО СДЕЛАТЬ: сайт работает, срочного нет. Если VM ещё жива хотя бы по ssh — заберите свежие файлы с неё (infra/bridge-cloud/uploads-sync.sh, порядок — в infra/failover/README.md); иначе — ничего, потерянное восстановить нельзя."
      else
        log "uploads (STORAGE_DRIVER=s3): the VM's copy is merged into the bucket (its age is unknown — no stamp)"
      fi
    else
      log "WARNING: the VM's copy could not be put into the bucket (the bucket unreachable from here?) — files uploaded on the VM are NOT available; the copy stays at $VM_COPY/current: bucket-copy.sh push <it> later"
      notify "⚠️ Переход на дом: файлы VM не удалось слить в бакет — они не видны; копия лежит на red

ЧТО СДЕЛАТЬ: сайт работает. Когда бакет станет доступен — залейте копию: на red sudo bash infra/bridge-cloud/bucket-copy.sh push <каталог копии VM>/current (точные пути — в журнале переключения, строка WARNING). Не получается — вставьте это сообщение в сессию Claude."
    fi
  else
    log "STORAGE_DRIVER=s3: the files live in the bucket; WARNING: no copy of the VM's uploaded files at $VM_COPY/current — files uploaded on the VM since the home last led are NOT here"
    notify "⚠️ Переход на дом: нет копии файлов VM — загруженные на VM файлы недоступны

ЧТО СДЕЛАТЬ: сайт работает, срочного нет. Если VM ещё доступна — заберите файлы с неё (infra/bridge-cloud/uploads-sync.sh, порядок — в infra/failover/README.md) и вставьте это сообщение в сессию Claude; если VM потеряна — файлы, загруженные на неё после последней копии, восстановить нельзя."
  fi
else
  docker volume inspect "$UPLOADS_VOLUME" >/dev/null 2>&1 || docker volume create "$UPLOADS_VOLUME" >/dev/null
  mountpoint="$(docker volume inspect "$UPLOADS_VOLUME" -f '{{.Mountpoint}}')"
  if [ -z "$(sudo ls -A "$mountpoint" 2>/dev/null)" ] && sudo test -d "$HOME_COPY" && [ -n "$(sudo ls -A "$HOME_COPY" 2>/dev/null)" ]; then
    sudo rsync -a "$HOME_COPY/" "$mountpoint/"
    log "uploads: the volume was empty — filled from white's copy ($(sudo find "$mountpoint" -type f | wc -l | tr -d ' ') files)"
  fi
  if sudo test -d "$VM_COPY/current" && [ -n "$(sudo ls -A "$VM_COPY/current" 2>/dev/null)" ]; then
    before="$(sudo find "$mountpoint" -type f | wc -l | tr -d ' ')"
    sudo rsync -a --ignore-existing "$VM_COPY/current/" "$mountpoint/"
    after="$(sudo find "$mountpoint" -type f | wc -l | tr -d ' ')"
    stamp="$(sudo cat "$VM_COPY/last-success" 2>/dev/null || true)"
    if [ -n "$stamp" ] && [ "$stamp" -gt 0 ] 2>/dev/null; then
      age_h=$(( ( $(date +%s) - stamp ) / 3600 ))
      log "uploads: merged the VM's copy ($(( after - before )) files added; the copy is ${age_h} h old — files the VM took since are lost with it)"
      [ "$age_h" -le "$MAX_COPY_AGE_HOURS" ] || notify "⚠️ Переход на дом: копия файлов VM устарела ($age_h ч) — файлы, загруженные позже, потеряны

ЧТО СДЕЛАТЬ: сайт работает, срочного нет. Если VM ещё жива хотя бы по ssh — заберите свежие файлы с неё (infra/bridge-cloud/uploads-sync.sh, порядок — в infra/failover/README.md); иначе — ничего, потерянное восстановить нельзя."
    else
      log "uploads: merged the VM's copy ($(( after - before )) files added; its age is unknown — no stamp)"
    fi
  else
    log "WARNING: no copy of the VM's uploaded files at $VM_COPY/current — files uploaded on the VM since the home last led are NOT here (run vm-uploads-pull-install.sh on red beforehand, or uploads-sync.sh from-vm while the VM lives)"
    notify "⚠️ Переход на дом: нет копии файлов VM — загруженные на VM файлы недоступны

ЧТО СДЕЛАТЬ: сайт работает, срочного нет. Если VM ещё доступна — заберите файлы с неё (infra/bridge-cloud/uploads-sync.sh, порядок — в infra/failover/README.md) и вставьте это сообщение в сессию Claude; если VM потеряна — файлы, загруженные на неё после последней копии, восстановить нельзя."
  fi
fi

# --- 5. the stack, against the promoted service
log "deploying the stack here (database: the promoted replica of the VM's)"
( cd "$BRIDGE_DIR" && POSTGRES_HOST="$STANDBY_FILTER" POSTGRES_REPLICAS=0 ./deploy.sh ghcr stable )
for i in $(seq 1 30); do docker network inspect bridge_internal >/dev/null 2>&1 && break; sleep 2; done
docker service update --network-add bridge_internal --detach=true "$STANDBY_FILTER" >/dev/null 2>&1 || log "the promoted service is already on bridge_internal (or the update was refused — the health check below says which)"

# --- 6. health
waited=0
until curl -fsS --max-time 10 "$HEALTH_URL" 2>/dev/null | grep -q '"database":true'; do
  [ "$waited" -lt "$MAX_WAIT_SECONDS" ] || { notify "🔴 Переход на дом: API не поднялся за ${MAX_WAIT_SECONDS}с

ЧТО СДЕЛАТЬ: переключение остановлено, DNS не тронут. 1) на $ME: docker service ps bridge_backend --no-trunc | head -5 и docker service logs bridge_backend --tail 30; 2) вставьте вывод в сессию Claude; повторный запуск promote-pi.sh безопасен (продолжит с места остановки)."; echo "API did not become healthy in ${MAX_WAIT_SECONDS}s" >&2; exit 1; }
  sleep 10; waited=$((waited + 10))
done
log "the API reports a healthy database"
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$LEADER_URL" || true)"
[ "$code" = 200 ] || { notify "🔴 Переход на дом: /health/leader отвечает $code, а не 200 — этот сайт не лидер

ЧТО СДЕЛАТЬ: переключение остановлено, DNS не тронут. 1) проверьте на $ME: curl -s http://localhost:3300/api/v1/health/leader и docker service logs bridge_backend --tail 30; 2) вставьте вывод в сессию Claude; повторный запуск promote-pi.sh безопасен."; echo "/health/leader answered $code, expected 200 — this site does not lead" >&2; exit 1; }
log "/health/leader is 200: this site leads (epoch $NEW_EPOCH)"
notify "✅ Дом стал лидером (эпоха $NEW_EPOCH): bridge работает на $ME, база — бывшая реплика базы VM. Следующий шаг сам скрипт: DNS.

ЧТО СДЕЛАТЬ: ничего — дождитесь следующего сообщения (DNS переключён; сайт откроется с домашнего адреса в течение ~10 минут)."
