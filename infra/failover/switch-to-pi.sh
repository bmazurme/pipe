#!/usr/bin/env bash
#
# The PLANNED way back: the HOME (white) becomes the leader again, the cloud VM steps back to a fenced standby — the reverse of switch-to-vm.sh, from YOUR workstation, after YOU type the word:
#
#   switch-to-pi.sh check                      # every precondition and the plan; changes nothing anywhere (the same as `switch` stopped before the word)
#   switch-to-pi.sh switch
#   switch-to-pi.sh abort                      # undo a switch that stopped half-way, while the public record still names the VM as the leader
#
# For the VM being ALIVE and leading (a maintenance, a drill, «the cloud was a mistake»). When the VM is dead this is not the script: promote-pi.sh; when the VM comes back after that: failback-vm.sh.
# The order is the mirror of switch-to-vm.sh: the OLD leader is stopped before the new one may write, and nothing moves the traffic until the new leader has been seen working on its own address.
#   1. the VM stops writing: its backend is scaled to 0 (the schedulers, the Telegram long poll and every write stop; its autodeploy does nothing while the backend is wanted at 0). The VM's database term is NOT
#      touched here, so «put it back» is only «scale the backend up».
#   2. the final data: a dump of the now quiet VM database goes into a staged database `ntlstl-db_new` on white and swaps in (`bridge-pg.sh refresh-load` / `refresh-swap`, the same code the other direction uses,
#      run against white's postgres container). White's previous database is KEPT as `ntlstl-db_prev_<time>` — «white's database is not thrown away for 7 days» — and the swap reaches red through the WAL (red is
#      white's replica again without being rebuilt). The row counts of every table on both sides must agree, or it is a failure; the uploaded files follow (uploads-sync.sh to-white — through the bucket when white runs STORAGE_DRIVER=s3 — and landing-sync.sh to-white, merges).
#   3. white is made ready: its database term becomes epoch N / site pi (N = the highest epoch seen + 1), and its backend and frontend services are set to the VM's exact images (the data carries the VM's
#      migrations; an older home image must never meet it).
#   4. white leads: the `leader-site` label comes off the node (its deploy.sh and autodeploy may act again), its backend is scaled up; it must answer health 200 and `/health/leader` 200 on its own port, and
#      from HERE, over the real certificate, `--resolve`d to the home's public address, the API and the frontend must answer 200 from the home — all before DNS is touched.
#   5. DNS, on white (REG.API answers only there): the record `epoch=N;site=pi` first, then the addresses (flip.sh); then the public name must answer from the home.
#   6. after DNS the VM becomes the fenced standby it was before the first switch: its database term goes back to 0 / vm, `TELEGRAM_POLLING` off, the stack redeployed, and its backend must answer
#      `/health/leader` 503 — otherwise it is scaled back to 0 (a stopped backend is always safe). Then: the backup chain follows white again, and the replica check.
# A failure before step 5 puts everything back automatically (the VM's backend returns, white is fenced again): «the point of return is before DNS». After the record is written there is no automatic way back —
# going back is a switch the other way (switch-to-vm.sh, a higher epoch), and the script says so.
#
# `switch` REFUSES (and `check` says so) unless: ssh answers on all three hosts; the leader record at BOTH name servers says site=vm, with the epoch the VM's database holds; the public name is answered by the VM;
# the VM's backend leads (local /health/leader 200); white's backend is at 0 and its node carries `leader-site=vm` (the state switch-to-vm.sh left); white's postgres container runs and is a primary; the VM's images
# are pinned by digest; white has its secrets file and flip.sh, and flip.sh agrees to the new epoch. Not refused but said: white's replica on red is not streaming (red would not follow the swap).
#
# Not done by this script (the final report repeats it): the VM's database is a copy as of the switch — refresh it (refresh-vm-db.sh) before the NEXT switch-to-vm; white's previous database is kept for you to drop;
# the lag tile/alerts. One ssh session per step; a step that fails is reported, never repeated by this script.
#
# Environment: WHITE (pi@192.168.50.11), RED (pi@192.168.50.12), VM (bmazur@89.169.132.49), VM_SSH_OPTS («-i ~/.ssh/pipe_cloud_vm»), PUBLIC_URL, API_HOST, APP_HOST, PI_IP (89.207.218.46, the home's public address),
#              LIB (/usr/local/lib/pipe-bridge-cloud), WHITE_REPLICAS (1: what white's backend is scaled to; it is 0 now and the count it had is not recorded), PUBLIC_WAIT_SECONDS (900), LEADER_WAIT_SECONDS (180),
#              SMOKE_WAIT_SECONDS (90), UPLOADS_SYNC, CLOUD_PG, BRIDGE_PG (paths of the helpers; tests replace them).
# -E: the ERR trap (the automatic way back) must also fire for a command that fails INSIDE a function (every ssh here is one) — without it the script would just stop, silently, with the VM still stopped
set -Eeuo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CLOUD_DIR="$HERE/../bridge-cloud"
WHITE="${WHITE:-pi@192.168.50.11}"
RED="${RED:-pi@192.168.50.12}"
VM="${VM:-bmazur@89.169.132.49}"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
API_HOST="${API_HOST:-api.bridge.ntlstl.dev}"
APP_HOST="${APP_HOST:-bridge.ntlstl.dev}"
PI_IP="${PI_IP:-89.207.218.46}"
PUBLIC_URL="${PUBLIC_URL:-https://$API_HOST/api/v1/health/leader}"
LIB="${LIB:-/usr/local/lib/pipe-bridge-cloud}"
WHITE_REPLICAS="${WHITE_REPLICAS:-1}"
PUBLIC_WAIT_SECONDS="${PUBLIC_WAIT_SECONDS:-900}"
LEADER_WAIT_SECONDS="${LEADER_WAIT_SECONDS:-180}"
SMOKE_WAIT_SECONDS="${SMOKE_WAIT_SECONDS:-90}"
UPLOADS_SYNC="${UPLOADS_SYNC:-$CLOUD_DIR/uploads-sync.sh}"
LANDING_SYNC="${LANDING_SYNC:-$CLOUD_DIR/landing-sync.sh}"
LANDING_OK=yes
CLOUD_PG="${CLOUD_PG:-$CLOUD_DIR/cloud-pg.sh}"
BRIDGE_PG="${BRIDGE_PG:-$CLOUD_DIR/bridge-pg.sh}"
# the same lock as switch-to-vm.sh: the two directions must never run together
LOCK_DIR="${LOCK_DIR:-${TMPDIR:-/tmp}/switch-to-vm.lock}"
# The path from this machine to the hosts can be flaky (a VPN on the Mac drops about one new ssh connection in six at the banner: «Connection timed out during banner exchange»).
# So ONE connection per host is opened up front, with retries, and every later command rides on it: no new banner exchange left to lose. connect_all re-opens one that dropped.
SSH_CTL="$(mktemp -d /tmp/sw.XXXXXX)"   # /tmp, not $TMPDIR: a unix-socket path is limited to ~104 characters on macOS
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=60 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 -o ControlMaster=auto -o "ControlPath=$SSH_CTL/%C" -o ControlPersist=30m)
close_ssh() { local s; for s in "$SSH_CTL"/*; do if [ -S "$s" ]; then ssh -o "ControlPath=$s" -O exit x >/dev/null 2>&1 || true; fi; done; rm -rf "$SSH_CTL"; }
trap close_ssh EXIT
WHITE_TOOLS='$HOME/.pipe-switch-back'

MODE="${1:-}"; shift || true
[ "$#" = 0 ] || MODE=""
case "$MODE" in check|switch|abort) ;; *) sed -n '3,7p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;; esac

say() { printf '%s\n' "$*"; }
note() { printf '   %s\n' "$*"; }
die() { printf 'REFUSED: %s\n' "$*" >&2; exit 1; }
# -n: ssh must not read this script's stdin (where the word you type is read from); *_in variants take their input through a pipe.
# shellcheck disable=SC2086
vm_ssh() { ssh -n "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }
# shellcheck disable=SC2086
vm_ssh_in() { ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }
white_ssh() { ssh -n "${SSH_BASE[@]}" "$WHITE" "$@"; }
white_ssh_in() { ssh "${SSH_BASE[@]}" "$WHITE" "$@"; }
red_ssh() { ssh -n "${SSH_BASE[@]}" "$RED" "$@"; }
red_ssh_in() { ssh "${SSH_BASE[@]}" "$RED" "$@"; }
notify() { white_ssh "[ -x /usr/local/bin/notify-telegram ] && /usr/local/bin/notify-telegram '$1' || true" >/dev/null 2>&1 || true; }
nap() { sleep "${NAP_SECONDS:-$1}"; }   # tests set NAP_SECONDS=0
warm_ssh() { # warm_ssh <label> <ssh function>: open (or re-open) the shared connection, 6 tries 10 s apart — only a refused connection (255) is retried, nothing runs on the host
  local label="$1" fn="$2" n=0
  until "$fn" true >/dev/null 2>&1; do n=$((n + 1)); [ "$n" -ge 6 ] && return 1; say "   ($label: the connection failed — again in 10 s, $n/6)"; nap 10; done
}
connect_all() { warm_ssh vm vm_ssh && warm_ssh white white_ssh && warm_ssh red red_ssh; }
# bridge-pg.sh against white's postgres container (set once the facts are read): the swarm task's name, port 5432 inside it, no root needed
pg_on_white() { printf 'PG_CONTAINER=%s PG_PORT=5432 PG_ALLOW_NONROOT=1 %s/bridge-pg.sh' "$white_pg" "$WHITE_TOOLS"; }

# ---- the facts: read-only, one ssh session per host
gather() {
  facts_vm="$(vm_ssh_in 'sudo bash -s' <<REMOTE
# FACTS
echo "term=\$(docker exec bridge-pg psql -p 5433 -U bridge -d ntlstl-db -Atq -F '|' -c 'select epoch, site from site_leader where id = 1' </dev/null 2>/dev/null)"
echo "backend_image=\$(docker service inspect bridge_backend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null)"
echo "frontend_image=\$(docker service inspect bridge_frontend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null)"
echo "backend_wanted=\$(docker service inspect bridge_backend --format '{{.Spec.Mode.Replicated.Replicas}}' 2>/dev/null)"
echo "leader_code=\$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 http://127.0.0.1:3300/api/v1/health/leader 2>/dev/null)"
echo "scripts=\$(test -x $LIB/deploy-cloud.sh && test -x $LIB/bridge-pg.sh && echo yes)"
REMOTE
)" || return 1
  facts_white="$(white_ssh_in 'bash -s' <<'REMOTE'
# FACTS
echo "backend_wanted=$(docker service inspect bridge_backend --format '{{.Spec.Mode.Replicated.Replicas}}' 2>/dev/null)"
echo "labelled=$(docker node ls -q 2>/dev/null | xargs -r docker node inspect --format '{{.Description.Hostname}}={{index .Spec.Labels "leader-site"}}' 2>/dev/null | grep -v '=$' | tr '\n' ' ')"
pg="$(docker ps --filter name=bridge_postgres --format '{{.Names}}' 2>/dev/null | head -1)"
echo "pg_name=$pg"
echo "pg_recovery=$([ -n "$pg" ] && docker exec "$pg" psql -U bridge -d ntlstl-db -Atq -c 'select pg_is_in_recovery()' </dev/null 2>/dev/null)"
echo "pg_streaming=$([ -n "$pg" ] && docker exec "$pg" psql -U bridge -d ntlstl-db -Atq -c "select count(*) from pg_stat_replication where state = 'streaming'" </dev/null 2>/dev/null)"
echo "env_file=$(test -s ~/.pipe/bridge.env && echo yes)"
echo "flip=$(test -x ~/pipe-dns/flip.sh && echo yes)"
echo "records=$(cd ~/pipe-dns 2>/dev/null && ./regru.sh query _leader.ntlstl.dev TXT 2>/dev/null | tr '\n\t' '|;')"
REMOTE
)" || return 1
  facts_red="$(red_ssh_in 'bash -s' <<'REMOTE'
# FACTS
echo "follow_script=$(test -x /usr/local/lib/pipe-backup/backup-follow.sh && echo yes)"
echo "follows=$(sudo /usr/local/lib/pipe-backup/backup-follow.sh status 2>/dev/null | sed -n 's/^the canonical copy.*follows: \([a-z]*\).*/\1/p' | head -1)"
REMOTE
)" || return 1
}
f_vm() { printf '%s\n' "$facts_vm" | sed -n "s/^$1=//p" | head -1; }
f_white() { printf '%s\n' "$facts_white" | sed -n "s/^$1=//p" | head -1; }
f_red() { printf '%s\n' "$facts_red" | sed -n "s/^$1=//p" | head -1; }

# ---- preconditions → refusals; sets NEW (the new epoch), VM_REPLICAS, the images, white_pg
preflight() {
  say "== what is there"
  connect_all || die "a host did not answer over ssh (6 attempts, 10 s apart; nothing was changed) — check the path to it (a VPN on this machine?) and run it again"
  gather || die "a host did not answer over ssh (one attempt each; nothing was changed) — run it again"
  local term epoch site recs n_all n_vm rec_epoch hdr labelled
  term="$(f_vm term)"; [ -n "$term" ] || die "cannot read the term of the VM's database (bridge-pg down?)"
  epoch="${term%%|*}"; site="${term##*|}"
  printf '%s' "$epoch" | grep -Eq '^[0-9]+$' && [ "$epoch" -ge 1 ] && [ "$site" = vm ] || die "the VM's database has its own term $epoch/$site — it does not lead (a leading VM holds epoch ≥ 1, site vm). Nothing to switch back from"
  VM_REPLICAS="$(f_vm backend_wanted)"; case "$VM_REPLICAS" in ''|0|*[!0-9]*) die "the VM's backend is wanted at '${VM_REPLICAS:-?}' replicas — it is not running, so it does not lead. If the VM is down this is promote-pi.sh, not a switch";; esac
  note "the VM's own term: $epoch/$site; its backend is wanted at $VM_REPLICAS"
  [ "$(f_vm leader_code)" = 200 ] || die "the VM's backend does not report leader on its own port (/health/leader: '$(f_vm leader_code)') — it does not lead, or it is down"
  note "the VM's backend reports leader (200)"

  recs="$(f_white records)"
  n_all="$(printf '%s' "$recs" | tr '|' '\n' | grep -c 'epoch=' || true)"
  n_vm="$(printf '%s' "$recs" | tr '|' '\n' | grep -c 'site=vm' || true)"
  [ "$n_all" -ge 2 ] && [ "$n_vm" = "$n_all" ] || die "the leader record must be readable at BOTH name servers and name the VM (site=vm); it says: ${recs:-nothing}"
  rec_epoch="$(printf '%s' "$recs" | tr '|;' '\n\n' | sed -n 's/.*epoch=\([0-9][0-9]*\).*/\1/p' | sort -n | tail -1)"
  [ "${rec_epoch:-}" = "$epoch" ] || die "the leader record says epoch ${rec_epoch:-?}, the VM's database says $epoch — they must agree before anything moves"
  NEW=$(( rec_epoch + 1 ))
  note "the leader record names the VM at epoch $rec_epoch at both name servers; the new term will be $NEW (site pi)"

  hdr="$(curl -s -D - -o /dev/null --max-time 10 "$PUBLIC_URL" 2>/dev/null | tr -d '\r' | sed -n 's/^[Xx]-[Pp]ipe-[Ss]ite: *//p' | head -1 || true)"
  [ "$hdr" = vm ] || die "the public name is not answered by the VM (X-Pipe-Site: '${hdr:-none}') — nothing to switch away from, or it is down (that is promote-pi.sh)"
  note "the public name is answered by the VM (X-Pipe-Site: vm)"

  [ "$(f_white backend_wanted)" = 0 ] || die "white's backend is wanted at '$(f_white backend_wanted)', not 0 — white is not the stopped standby switch-to-vm.sh left. Look before anything moves (docker service ls on white)"
  labelled="$(f_white labelled)"
  case "$labelled" in *=vm*) ;; *) die "no node on white carries leader-site=vm (labels: '${labelled:-none}') — switch-to-vm.sh did not leave the home fenced, or someone changed it";; esac
  note "white's backend is at 0 and its node carries leader-site=vm"

  white_pg="$(f_white pg_name)"; [ -n "$white_pg" ] || die "white's postgres container (bridge_postgres) does not run — the data has nowhere to go"
  [ "$(f_white pg_recovery)" = f ] || die "white's database is not a primary (in recovery: '$(f_white pg_recovery)') — a database that follows something cannot take the VM's data"
  note "white's postgres ($white_pg) runs and is a primary"
  streaming="$(f_white pg_streaming)"
  if [ "${streaming:-0}" -ge 1 ] 2>/dev/null; then note "white's database has $streaming streaming replica(s): the swap reaches red through the WAL"
  else note "WARNING: no replica streams from white's database (red does not follow white) — red will not hold the data after the swap until that is repaired (standby/setup-standby.sh)"; fi

  VM_BACKEND="$(f_vm backend_image)"; VM_FRONTEND="$(f_vm frontend_image)"
  case "$VM_BACKEND" in *@sha256:*) ;; *) die "the VM's backend image '${VM_BACKEND:-none}' is not pinned by digest — white could not be set to exactly it";; esac
  case "$VM_FRONTEND" in *@sha256:*) ;; *) die "the VM's frontend image '${VM_FRONTEND:-none}' is not pinned by digest";; esac
  note "white will run the VM's images (backend ${VM_BACKEND##*@}, frontend ${VM_FRONTEND##*@}): the data carries the VM's migrations"

  [ "$(f_vm scripts)" = yes ] || die "bridge-pg.sh / deploy-cloud.sh are not installed on the VM — cloud-stack.sh deploy"
  [ "$(f_white env_file)" = yes ] || die "white has no ~/.pipe/bridge.env — its stack cannot start"
  [ "$(f_white flip)" = yes ] || die "white has no ~/pipe-dns/flip.sh — DNS cannot be switched from there"
  if ! white_ssh "cd ~/pipe-dns && ./flip.sh pi --epoch $NEW" >/dev/null 2>&1; then die "flip.sh refuses epoch $NEW for the home (run it by hand without --apply to see why)"; fi
  note "flip.sh accepts epoch $NEW for the home (dry: nothing written)"
  [ -f "$BRIDGE_PG" ] || die "bridge-pg.sh is not next to this script ($BRIDGE_PG)"
  BACKUP_FOLLOWS="$(f_red follows)"
  note "red's canonical backup copy follows: ${BACKUP_FOLLOWS:-unknown}$([ "$BACKUP_FOLLOWS" = vm ] && echo ' — it will be pointed at white after DNS')"
}

# ---- undo, for a failure before DNS: the home is fenced again, the VM leads again (its term was never touched)
refence_white() {
  white_ssh 'docker node update --label-add leader-site=vm "$(docker info --format "{{.Swarm.NodeID}}")" >/dev/null 2>&1; echo labelled' 2>/dev/null | grep -q labelled || say "!! could not put the leader-site=vm label back on white — do it by hand: docker node update --label-add leader-site=vm <node>"
  if white_ssh 'docker service scale bridge_backend=0 >/dev/null 2>&1; echo scaled' 2>/dev/null | grep -q scaled; then say "   white is fenced again: labelled, its backend at 0"; else say "!! could not stop white's backend — do it by hand: docker service scale bridge_backend=0 (on white)"; fi
}
restart_vm_backend() {
  if vm_ssh "sudo docker service scale bridge_backend=${VM_REPLICAS:-1} >/dev/null 2>&1; echo scaled" 2>/dev/null | grep -q scaled; then say "   the VM's backend is scaled back to ${VM_REPLICAS:-1}: it leads again"; else say "!! could not scale the VM's backend back — do it by hand: sudo docker service scale bridge_backend=${VM_REPLICAS:-1} (on the VM)"; fi
}

STAGE=0
on_failure() {
  local rc=$?
  trap - ERR
  say; say "!! the switch stopped at step $STAGE (exit $rc)." >&2
  connect_all || true   # a dropped shared connection must not also cost us the way back
  if [ "$STAGE" -ge 5 ]; then
    say "!! The leader record may already name the home. There is NO automatic way back: check $PUBLIC_URL, the VM's backend and white's; going back is a switch the other way (switch-to-vm.sh, higher epoch)." >&2
  elif [ "$STAGE" -lt 1 ]; then
    say "== nothing had been changed on the live site."
  else
    say "== putting it back (before DNS: nothing moved)"
    refence_white
    restart_vm_backend
    notify "🔴 Возврат на дом остановлен на шаге $STAGE, лидером снова остаётся облачная VM.

ЧТО СДЕЛАТЬ: сайт работает на VM. 1) прочитайте причину в окне терминала, где запускали switch-to-pi.sh; 2) когда исправите — infra/failover/switch-to-pi.sh check, затем снова без check (слово SWITCH-TO-PI); 3) не получается — вставьте вывод в сессию Claude."
    say "== back at the VM: it leads again, white is stopped and fenced. White's database may hold the VM's data from step 2 — harmless: white is a standby (its previous database is kept as ntlstl-db_prev_<time>)."
  fi
  rmdir "$LOCK_DIR" 2>/dev/null || true
  exit 1
}

# from HERE, over the real certificate, against the home's public address only; the frontend gets time (its service was just updated)
smoke_on_home_address() {
  local code hdr waited=0
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 --resolve "$API_HOST:443:$PI_IP" "https://$API_HOST/api/v1/health" || true)"; [ "$code" = 200 ] || { say "   the API on the home's address answers $code, not 200" >&2; return 1; }
  note "the API answers 200 on the home's address, over the real certificate"
  hdr="$(curl -s -D - -o /dev/null --max-time 15 --resolve "$API_HOST:443:$PI_IP" "https://$API_HOST/api/v1/health/leader" | tr -d '\r' || true)"
  printf '%s\n' "$hdr" | head -1 | grep -q ' 200' && printf '%s\n' "$hdr" | grep -qi '^x-pipe-site: pi' || { say "   /health/leader on the home's address is not «200, X-Pipe-Site: pi»" >&2; return 1; }
  note "/health/leader: 200, X-Pipe-Site: pi — this site leads"
  while :; do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 --resolve "$APP_HOST:443:$PI_IP" "https://$APP_HOST/" || true)"
    [ "$code" = 200 ] && break
    [ "$waited" -lt "$SMOKE_WAIT_SECONDS" ] || { say "   the frontend on the home's address answers $code, not 200" >&2; return 1; }
    nap 5; waited=$((waited + 5))
  done
  note "the frontend answers 200 on the home's address"
}

# ================================================================ abort
if [ "$MODE" = abort ]; then
  connect_all || die "a host did not answer over ssh (6 attempts) — nothing was changed; run it again"
  recs="$(white_ssh "cd ~/pipe-dns && ./regru.sh query _leader.ntlstl.dev TXT" 2>/dev/null | tr '\n\t' '|;' || true)"
  printf '%s' "$recs" | grep -q 'site=pi' && die "the leader record already names the home ($recs): DNS has moved, abort cannot undo that. Going back is a switch the other way (switch-to-vm.sh, higher epoch)"
  say "== abort: the record still names the VM — putting the VM back as the leader"
  VM_REPLICAS="$(vm_ssh "sudo docker service inspect bridge_backend --format '{{.Spec.Mode.Replicated.Replicas}}'" 2>/dev/null || echo 0)"
  case "$VM_REPLICAS" in ''|0|*[!0-9]*) VM_REPLICAS=1;; esac
  refence_white
  restart_vm_backend
  notify "↩️ Возврат на дом отменён вручную: лидер — облачная VM.

ЧТО СДЕЛАТЬ: ничего."
  say "done: the VM leads (its backend is up), white is stopped and fenced."
  exit 0
fi

# ================================================================ check / switch
preflight
say
say "the plan: the VM's backend 0 → final data (dump → white's staged database → swap, white's old database kept; uploads) → white's term $NEW/pi + the VM's images → label off, white's backend up → proof on the"
say "home's own address → DNS (record epoch=$NEW;site=pi, then the addresses; zone TTL up to 10 minutes) → the VM back to a fenced standby (term 0/vm). The VM's backend is OFF from step 1 until DNS: the window is the dump,"
say "the swap, the start of white's stack and the DNS wait."
if [ "$MODE" = check ]; then say; say "check: every precondition holds. Nothing was changed."; exit 0; fi

say
read -r -p "Make the HOME the leader (epoch $NEW)? The VM stops taking writes NOW. Going back is a second switch. Type SWITCH-TO-PI to continue: " answer
[ "$answer" = SWITCH-TO-PI ] || { say "cancelled."; exit 1; }
mkdir "$LOCK_DIR" 2>/dev/null || die "another switch holds $LOCK_DIR — if none runs, remove it"
trap on_failure ERR
notify "🔶 Возврат на дом начался (эпоха $NEW): облачная VM перестаёт принимать записи.

ЧТО СДЕЛАТЬ: ничего — не закрывайте терминал, где идёт switch-to-pi.sh, и дождитесь следующего сообщения (✅ или 🔴). Сайт на несколько минут может быть недоступен."

say "== 0. prepare white (the live site is not touched)"
STAGE=0
white_ssh_in "mkdir -p $WHITE_TOOLS && cat > $WHITE_TOOLS/bridge-pg.sh && chmod 755 $WHITE_TOOLS/bridge-pg.sh" < "$BRIDGE_PG"
white_ssh "docker pull '$VM_BACKEND' >/dev/null && docker pull '$VM_FRONTEND' >/dev/null && echo pulled" | grep -q pulled
note "bridge-pg.sh is on white, and white has the VM's images"

say "== 1. the VM stops writing"
STAGE=1
vm_ssh 'sudo docker service scale bridge_backend=0 >/dev/null && echo scaled' | grep -q scaled
note "the VM's backend is scaled to 0 (it was $VM_REPLICAS); its database term is untouched"

say "== 2. the final data: the VM's database → white (white's own is kept aside)"
STAGE=2
vm_ssh 'sudo docker exec bridge-pg pg_dump -p 5433 -U bridge -Fc --no-owner --no-acl ntlstl-db' | white_ssh_in "$(pg_on_white) refresh-load"
swap_out="$(white_ssh "$(pg_on_white) refresh-swap")"
printf '%s\n' "$swap_out" | sed 's/^/   /'
kept="$(printf '%s\n' "$swap_out" | sed -n 's/.*kept as \(ntlstl-db_prev_[0-9T]*\).*/\1/p' | head -1)"
vm_counts="$(vm_ssh "sudo $LIB/bridge-pg.sh counts")"
white_counts="$(white_ssh "$(pg_on_white) counts")"
if [ -z "$vm_counts" ] || [ "$vm_counts" != "$white_counts" ]; then
  say "   the row counts of the VM's database and white's new one differ (or could not be read):" >&2
  diff <(printf '%s\n' "$vm_counts") <(printf '%s\n' "$white_counts") | head -10 | sed 's/^/     /' >&2 || true
  false
fi
note "every table has the same number of rows on the VM and on white ($(printf '%s\n' "$vm_counts" | wc -l | tr -d ' ') tables)"
"$UPLOADS_SYNC" to-white
# the promo landing: what was published while the VM led becomes the page home Caddy serves. A failure does not stop the way back (the old page keeps being served); the report says so
if "$LANDING_SYNC" to-white; then note "the promo landing: white's volume has the VM's live page"; else LANDING_OK=no; note "WARNING: the promo landing was NOT copied back (see above) — the public page is still the old one"; fi

say "== 3. white is made ready: its term, the VM's images"
connect_all || true
STAGE=3
white_ssh "$(pg_on_white) own-term set pi $NEW" | grep -q "^$NEW|pi$"
note "white's database term is $NEW/pi"
white_ssh "docker service update --detach=true --image '$VM_BACKEND' bridge_backend >/dev/null && docker service update --detach=true --image '$VM_FRONTEND' bridge_frontend >/dev/null && echo updated" | grep -q updated
note "white's backend and frontend services are set to the VM's images"

say "== 4. white leads"
connect_all || true
STAGE=4
white_ssh 'for n in $(docker node ls -q); do docker node update --label-rm leader-site "$n" >/dev/null 2>&1 || true; done; left=$(docker node ls -q | xargs -r docker node inspect --format "{{.Spec.Labels}}" 2>/dev/null | grep -c leader-site || true); if [ "${left:-1}" = 0 ]; then echo unlabelled; fi' | grep -q unlabelled
white_ssh "docker service scale bridge_backend=$WHITE_REPLICAS >/dev/null && echo scaled" | grep -q scaled
note "the leader-site label is off the node; white's backend is scaled to $WHITE_REPLICAS"
ok=0; waited=0
while [ "$waited" -lt "$LEADER_WAIT_SECONDS" ]; do
  if white_ssh "[ \"\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3300/api/v1/health)\" = 200 ] && [ \"\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3300/api/v1/health/leader)\" = 200 ]" 2>/dev/null; then ok=1; break; fi
  nap 5; waited=$((waited + 5))
done
[ "$ok" = 1 ] || { say "white's backend did not answer «healthy and leader» (200 / 200) within ${LEADER_WAIT_SECONDS}s" >&2; false; }
note "white's backend answers health 200 and leader 200 on its own port"
smoke_on_home_address

say "== 5. DNS — the record first, then the addresses (no automatic way back from here)"
connect_all || true
STAGE=5
white_ssh "cd ~/pipe-dns && WAIT_SECS=600 ./flip.sh pi --epoch $NEW --apply"
trap - ERR
notify "✅ Лидер — дом (эпоха $NEW). Облачная VM — запасная.

ЧТО СДЕЛАТЬ: 1) через ~10 минут (DNS доходит до всех) откройте https://bridge.ntlstl.dev и войдите; 2) проверьте бота: /status; 3) VM остаётся запасной — вручную с ней ничего не делайте."

say "== the public name"
waited=0; seen=no
while [ "$waited" -lt "$PUBLIC_WAIT_SECONDS" ]; do
  h="$(curl -s -D - -o /dev/null --max-time 10 "$PUBLIC_URL" 2>/dev/null | tr -d '\r' | sed -n 's/^[Xx]-[Pp]ipe-[Ss]ite: *//p' | head -1 || true)"
  [ "$h" = pi ] && { seen=yes; break; }
  nap 15; waited=$((waited + 15))
done
if [ "$seen" = yes ]; then note "the public name is answered by the home (X-Pipe-Site: pi)"; else note "the public name is not yet answered by the home from here (resolver caches, up to the zone TTL) — check again in a few minutes: curl -sI $PUBLIC_URL"; fi

say "== the VM goes back to a fenced standby (term 0/vm, no Telegram poll, backend must answer leader 503)"
if vm_ssh_in 'sudo bash -s' <<REMOTE
# STANDBY
set -e
fail() { echo "\$1" >&2; docker service scale bridge_backend=0 >/dev/null 2>&1 || true; exit 1; }
$LIB/bridge-pg.sh own-term set vm 0 | grep -q '^0|vm\$' || fail "could not put the VM's term back to 0/vm"
printf 'false\n' | $LIB/deploy-cloud.sh set TELEGRAM_POLLING >/dev/null || fail "could not turn the Telegram poll off in the VM's settings"
b="\$(docker service inspect bridge_backend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}')"
f="\$(docker service inspect bridge_frontend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}')"
IMAGE_BACKEND="\$b" IMAGE_FRONTEND="\$f" $LIB/deploy-cloud.sh up || fail "the redeploy of the VM's stack failed"
ok=0
for i in \$(seq 1 60); do
  [ "\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3300/api/v1/health)" = 200 ] && [ "\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3300/api/v1/health/leader)" = 503 ] && { ok=1; break; }
  sleep 3
done
[ "\$ok" = 1 ] || fail "the VM's backend did not become «healthy and fenced» (health 200, leader 503) in 180 s"
echo "the VM's backend is healthy and fenced (health 200, leader 503)"
REMOTE
then VM_STANDBY=yes
else
  VM_STANDBY=no
  say "!! the VM could not be set back to a fenced standby — its backend was scaled to 0, which is safe (it cannot lead or poll). By hand, on the VM: $LIB/bridge-pg.sh own-term set vm 0; set TELEGRAM_POLLING false; deploy-cloud.sh up (cloud-stack.sh deploy does the same from here)."
fi
"$CLOUD_PG" status || say "   (the replica check above did not pass — see it before relying on red)"

BACKUP_BACK=n/a
if [ "$BACKUP_FOLLOWS" = vm ]; then
  say "== the backups follow the leader again (a fresh dump of white's live database, red pulls it, the canonical copy switches)"
  if white_ssh 'sudo systemctl start pipe-backup.service' 2>/dev/null \
     && red_ssh 'sudo /usr/local/lib/pipe-backup/backup-follow.sh white --now' 2>/dev/null; then BACKUP_BACK=yes; note "red's canonical backup copy comes from white again"
  else BACKUP_BACK=no; say "!! the backup chain did not switch by itself — on white: sudo systemctl start pipe-backup.service; on red: sudo /usr/local/lib/pipe-backup/backup-follow.sh white --now (until then red's canonical copy is the VM's, now stale)"; fi
fi
white_ssh "rm -rf $WHITE_TOOLS" >/dev/null 2>&1 || true
rmdir "$LOCK_DIR" 2>/dev/null || true

say
say "DONE: the home leads (epoch $NEW); the VM is $([ "$VM_STANDBY" = yes ] && echo 'a fenced standby again (term 0/vm, backend fenced)' || echo 'STOPPED (see the warning above)'). Left to do — none of it is done here:"
say "  1. Open the site, sign in, run a task; send /status to the Telegram bot (white's own VPN client carries it)."
case "$BACKUP_BACK" in
  yes) say "  2. Backups: white dumps its live database again and red's canonical copy follows it. The VM's own daily dump is of a stale copy now: ignore it, or stop pipe-backup.timer on the VM.";;
  no) say "  2. Backups: NOT switched — see the warning above; red's canonical copy is still the VM's.";;
  *) say "  2. Backups: red's canonical copy did not follow the VM, so nothing changed; white dumps as before.";;
esac
say "  3. White's previous database is kept as ${kept:-ntlstl-db_prev_<time>} on white (docker exec <bridge_postgres container> dropdb -U bridge <name>) — the plan keeps it for 7 days, then drop it."
say "  4. The VM's database is a copy as of this switch: run infra/bridge-cloud/refresh-vm-db.sh before the NEXT switch-to-vm.sh. White's autodeploy and deploy.sh may act again (the label is off)."
if [ "$LANDING_OK" = yes ]; then say "  5. The promo landing: white's volume holds the page the VM had live (a release published while the VM led is public now)."
else say "  5. The promo landing was NOT copied back (warning above): if a page was published while the VM led, run infra/bridge-cloud/landing-sync.sh to-white by hand."; fi
say "  6. Red follows white (bridgesb) again and the VM's replica on red (bridgevm) is idle; the Cloud tile and alerts watch the VM as a standby again."
