#!/usr/bin/env bash
#
# The VM leads again: AFTER the home took the lead (promote-pi.sh, the VM was gone) and the VM came back as the home's replica (failback-vm.sh), hand the lead back to the CLOUD VM — from YOUR
# workstation, after YOU type the word:
#
#   return-to-vm.sh check                      # every precondition and the plan; changes nothing anywhere (the same as `switch` stopped before the word)
#   return-to-vm.sh switch [--accept-no-leader-backup]
#   return-to-vm.sh abort                      # undo a switch that stopped half-way, while the public record still names the HOME as the leader
#
# It is the mirror of promote-pi.sh + failback-vm.sh, and not switch-to-vm.sh: switch-to-vm.sh starts from «the home leads from WHITE, the VM is a fenced standby with its own term 0/vm»; here the home's
# database is the one on RED (the promoted `bridgevm_standby`, epoch N / site pi, the stack runs on red) and the VM's database is a streaming REPLICA of it. So there is no dump and no staged copy:
# the replica is simply promoted, once it has everything. The order is the one of the other switches — the OLD leader stops before the new one may write, and nothing moves the traffic until the new
# leader has been seen working on its own address:
#   0. prepare (the live site is not touched): the helper scripts go to the VM, and the VM pulls the home's exact backend/frontend images (the data carries THEIR migrations).
#   1. the home stops writing: the node of red gets the label `leader-site=vm` (deploy.sh and autodeploy then refuse to start a stack there — two leaders; blue's primary-watch reads the label from the node
#      that holds `bridge-primary`, which is red), THEN its backend is scaled to 0 (the schedulers, the Telegram long poll and every write stop). The window starts here.
#   2. the final data: the VM's replica must have replayed everything (lag 0 on red) and EVERY table must hold the same number of rows on red and on the VM, or it is a failure; the uploaded files
#      follow (uploads-sync.sh to-vm — white's bucket is the home's storage — and landing-sync.sh to-vm, merges).
#   3. the VM leads: the secrets (red's copy of the home's keys → deploy-cloud.sh load-secrets, through this workstation, never printed), THEN the replica is promoted (`bridge-pg.sh promote`: pg_promote, the role
#      `bridge` gets this stack's password back, the replication role and slot), the VM's term becomes epoch N / site vm (N = the highest epoch seen + 1), and the stack is deployed with the home's images
#      (`deploy-cloud.sh up --as-leader`). It must answer health 200 and `/health/leader` 200 on its own port.
#   4. from HERE, over the real certificate, `--resolve`d to the VM's address, the API and the frontend must answer 200 from the VM — all before DNS is touched.
#   5. DNS, on white (REG.API answers only there): the record `epoch=N;site=vm` first, then the addresses (flip.sh); then the public name must answer from the VM.
#   6. the home becomes the VM's replica again: red's promoted database is stopped, its volume is COPIED aside (vmstandby_pgdata_home_<time>, kept — it is what the home led with) and rebuilt as a standby of the VM
#      (cloud-pg.sh replica: base backup over the tunnel, slot standby_red_vm, stack bridgevm — exactly what promote-pi.sh expects to find). Then: the backup chain follows the VM, and the replica check.
# A failure before step 5 puts the home back automatically (the VM's backend stops FIRST, then the label comes off red and its backend returns): «the point of return is before DNS». If it failed after the VM's
# replica was promoted, the VM's database is a primary now, no longer a replica: failback-vm.sh again rebuilds it (it keeps the old one aside). After the record is written there is no automatic way back —
# going back is promote-pi.sh (or switch-to-pi.sh), and the script says so.
#
# `switch` REFUSES (and `check` says so) unless: ssh answers on all three hosts; the leader record at BOTH name servers says site=pi with the epoch red's database holds; the public name is answered by the home;
# red's database is a primary whose term says pi, its backend runs and leads, no node carries `leader-site`; the VM's `bridge-pg` is a STANDBY streaming from red (the WAL receiver and red's view agree) with a small
# lag, and its backend is at 0; the home's images are pinned by digest; red holds the keys to carry over; the VM's certificate has ≥ 14 days; flip.sh agrees to the new epoch. And the leader's backup must be
# ready — or `--accept-no-leader-backup` says you know that only the replica protects the leader's database until it is.
#
# Not done by this script (the final report repeats it): the VPN whitelist for the VM's address (Telegram), the lag tile/alerts, dropping the kept copy of the home's database after a week. One ssh session per step;
# a step that fails is reported, never repeated by this script.
#
# Environment: WHITE (pi@192.168.50.11), RED (pi@192.168.50.12), VM (bmazur@89.169.132.49), VM_SSH_OPTS («-i ~/.ssh/pipe_cloud_vm»), VM_IP, PUBLIC_URL, API_HOST, APP_HOST, LIB (/usr/local/lib/pipe-bridge-cloud),
#              MAX_LAG_BYTES (1048576), LAG_WAIT_SECONDS (120), PUBLIC_WAIT_SECONDS (900), LEADER_WAIT_SECONDS (180), HOME_REPLICAS (1: what red's backend is scaled back to by `abort`),
#              UPLOADS_SYNC, LANDING_SYNC, CLOUD_PG (paths of the helpers; tests replace them).
# -E: the ERR trap (the automatic way back) must also fire for a command that fails INSIDE a function (every ssh here is one) — without it the script would just stop, silently, with the home still stopped
set -Eeuo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CLOUD_DIR="$HERE/../bridge-cloud"
WHITE="${WHITE:-pi@192.168.50.11}"
RED="${RED:-pi@192.168.50.12}"
VM="${VM:-bmazur@89.169.132.49}"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
VM_IP="${VM_IP:-${VM#*@}}"
API_HOST="${API_HOST:-api.bridge.ntlstl.dev}"
APP_HOST="${APP_HOST:-bridge.ntlstl.dev}"
PUBLIC_URL="${PUBLIC_URL:-https://$API_HOST/api/v1/health/leader}"
LIB="${LIB:-/usr/local/lib/pipe-bridge-cloud}"
MAX_LAG_BYTES="${MAX_LAG_BYTES:-1048576}"
LAG_WAIT_SECONDS="${LAG_WAIT_SECONDS:-120}"
PUBLIC_WAIT_SECONDS="${PUBLIC_WAIT_SECONDS:-900}"
LEADER_WAIT_SECONDS="${LEADER_WAIT_SECONDS:-180}"
PROOF_WAIT_SECONDS="${PROOF_WAIT_SECONDS:-120}"   # the proof on the VM's address is retried this long: the first requests after a start can be slow or refused
UPLOADS_SYNC="${UPLOADS_SYNC:-$CLOUD_DIR/uploads-sync.sh}"
LANDING_SYNC="${LANDING_SYNC:-$CLOUD_DIR/landing-sync.sh}"
CLOUD_PG="${CLOUD_PG:-$CLOUD_DIR/cloud-pg.sh}"
LANDING_OK=yes
# the same lock as the other switches: two directions must never run together
LOCK_DIR="${LOCK_DIR:-${TMPDIR:-/tmp}/switch-to-vm.lock}"
# The path from this machine to the hosts can be flaky (a VPN on the Mac drops about one new ssh connection in six at the banner: «Connection timed out during banner exchange»).
# So ONE connection per host is opened up front, with retries, and every later command rides on it: no new banner exchange left to lose. connect_all re-opens one that dropped.
SSH_CTL="$(mktemp -d /tmp/sw.XXXXXX)"   # /tmp, not $TMPDIR: a unix-socket path is limited to ~104 characters on macOS
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=60 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 -o ControlMaster=auto -o "ControlPath=$SSH_CTL/%C" -o ControlPersist=30m)
close_ssh() { local s; for s in "$SSH_CTL"/*; do if [ -S "$s" ]; then ssh -o "ControlPath=$s" -O exit x >/dev/null 2>&1 || true; fi; done; rm -rf "$SSH_CTL"; }
trap close_ssh EXIT
# what is carried from red's ~/.pipe/bridge.env (the home's copy of white's file; deploy-cloud.sh load-secrets takes exactly these, and refuses the rest)
CARRY="JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY CREDENTIALS_ENC_KEY_CURRENT CREDENTIALS_ENC_KEY_V2 CREDENTIALS_ENC_KEY_V3 CREDENTIALS_ENC_KEY_V4 EMAILS YANDEX_ID YANDEX_SECRET GITHUB_ID GITHUB_SECRET TELEGRAM_BOT_TOKEN TELEGRAM_CHAT_ID ALERT_WEBHOOK_URL ALERT_WEBHOOK_TOKEN ALERT_WEBHOOK_FORMAT ALERT_SMTP_URL ALERT_EMAIL_TO ALERT_EMAIL_FROM LOOP_GITHUB_TOKEN REPORTS_RELEASE_SIGNING_KEYS GITHUB_WEBHOOK_SECRET GITHUB_REPO GITHUB_BASE_BRANCH"
NEEDED="JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY EMAILS"
COUNTS_SQL="select format('select %L::text || chr(124) || count(*) from %I', tablename, tablename) from pg_tables where schemaname = 'public' order by tablename \\gexec"

MODE="${1:-}"; shift || true
ACCEPT_NO_BACKUP=0
for a in "$@"; do case "$a" in --accept-no-leader-backup) ACCEPT_NO_BACKUP=1;; *) MODE="";; esac; done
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
# psql in red's promoted database (the SQL on stdin)
RED_PSQL='c=$(docker ps --filter name=bridgevm_standby -q | head -1); [ -n "$c" ] && docker exec -i "$c" psql -v ON_ERROR_STOP=1 -U bridge -d ntlstl-db -Atq -F "|"'

# ---- the facts: read-only, one ssh session per host
gather() {
  facts_vm="$(vm_ssh_in 'sudo bash -s' <<REMOTE
# FACTS
echo "pg_up=\$(docker ps -q -f 'name=^bridge-pg\$' | head -1)"
echo "in_recovery=\$(docker exec bridge-pg psql -p 5433 -U bridge -d ntlstl-db -Atq -c 'select pg_is_in_recovery()' </dev/null 2>/dev/null)"
echo "receiver=\$(docker exec bridge-pg psql -p 5433 -U bridge -d ntlstl-db -Atq -c "select coalesce((select status from pg_stat_wal_receiver limit 1), 'none')" </dev/null 2>/dev/null)"
echo "term=\$(docker exec bridge-pg psql -p 5433 -U bridge -d ntlstl-db -Atq -F '|' -c 'select epoch, site from site_leader where id = 1' </dev/null 2>/dev/null)"
echo "backend_wanted=\$(docker service inspect bridge_backend --format '{{.Spec.Mode.Replicated.Replicas}}' 2>/dev/null)"
echo "cert_days=\$(e=\$(openssl x509 -enddate -noout -in /etc/pipe-certs/bridge-names/fullchain.pem 2>/dev/null | cut -d= -f2); [ -n "\$e" ] && echo \$(( (\$(date -d "\$e" +%s) - \$(date +%s)) / 86400 )))"
echo "backup_timer=\$(systemctl is-enabled pipe-backup.timer 2>/dev/null)"
echo "backup_age_h=\$(f=/srv/backups/last-success; [ -f \$f ] && echo \$(( (\$(date +%s) - \$(cat \$f)) / 3600 )))"
REMOTE
)" || return 1
  facts_white="$(white_ssh_in 'bash -s' <<'REMOTE'
# FACTS
echo "flip=$(test -x ~/pipe-dns/flip.sh && echo yes)"
echo "records=$(cd ~/pipe-dns 2>/dev/null && ./regru.sh query _leader.ntlstl.dev TXT 2>/dev/null | tr '\n\t' '|;')"
REMOTE
)" || return 1
  facts_red="$(red_ssh_in 'bash -s' <<'REMOTE'
# FACTS
c="$(docker ps --filter name=bridgevm_standby -q | head -1)"
psqlr() { docker exec -i "$c" psql -U bridge -d ntlstl-db -Atq -F '|' -c "$1" </dev/null 2>/dev/null; }
echo "pg_name=$c"
echo "recovery=$([ -n "$c" ] && psqlr 'select pg_is_in_recovery()')"
echo "term=$([ -n "$c" ] && psqlr 'select epoch, site from site_leader where id = 1')"
echo "repl=$([ -n "$c" ] && psqlr "select state, coalesce(pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn), -1)::bigint from pg_stat_replication order by 2 limit 1")"
echo "backend_wanted=$(docker service inspect bridge_backend --format '{{.Spec.Mode.Replicated.Replicas}}' 2>/dev/null)"
echo "leader_code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 http://127.0.0.1:3300/api/v1/health/leader 2>/dev/null)"
echo "backend_image=$(docker service inspect bridge_backend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null)"
echo "frontend_image=$(docker service inspect bridge_frontend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null)"
echo "labelled=$(docker node ls -q 2>/dev/null | xargs -r docker node inspect --format '{{.Description.Hostname}}={{index .Spec.Labels "leader-site"}}' 2>/dev/null | grep -v '=$' | tr '\n' ' ')"
echo "env_keys=$(for k in JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY EMAILS; do grep -q "^$k=." ~/.pipe/bridge.env 2>/dev/null && printf '%s ' "$k"; done)"
echo "vmcopy_age_h=$(f=/srv/backups-vm/last-success; sudo test -f $f && echo $(( ($(date +%s) - $(sudo cat $f)) / 3600 )))"
echo "follow_script=$(test -x /usr/local/lib/pipe-backup/backup-follow.sh && echo yes)"
REMOTE
)" || return 1
}
f_vm() { printf '%s\n' "$facts_vm" | sed -n "s/^$1=//p" | head -1; }
f_white() { printf '%s\n' "$facts_white" | sed -n "s/^$1=//p" | head -1; }
f_red() { printf '%s\n' "$facts_red" | sed -n "s/^$1=//p" | head -1; }

# ---- preconditions → refusals; sets NEW (the new epoch), HOME_REPLICAS, HOME_BACKEND, HOME_FRONTEND
preflight() {
  say "== what is there"
  connect_all || die "a host did not answer over ssh (6 attempts, 10 s apart; nothing was changed) — check the path to it (a VPN on this machine?) and run it again"
  gather || die "a host did not answer over ssh (one attempt each; nothing was changed) — run it again"
  local term epoch site recs n_all n_pi rec_epoch hdr rstate rlag missing k days va ra
  term="$(f_red term)"; [ -n "$term" ] || die "cannot read the term of red's database (bridgevm_standby is not running there?)"
  epoch="${term%%|*}"; site="${term##*|}"
  [ "$(f_red recovery)" = f ] || die "red's database is not a primary (in recovery: '$(f_red recovery)') — the home does not lead from red. After a plain failover white leads: that is switch-to-vm.sh"
  printf '%s' "$epoch" | grep -Eq '^[0-9]+$' && [ "$epoch" -ge 1 ] && [ "$site" = pi ] || die "red's database has its own term $epoch/$site — the home does not lead from it (a leading home holds epoch ≥ 1, site pi)"
  note "red's database is a primary; its own term: $epoch/$site"
  HOME_REPLICAS="$(f_red backend_wanted)"; case "$HOME_REPLICAS" in ''|0|*[!0-9]*) die "the home's backend on red is wanted at '${HOME_REPLICAS:-?}' replicas — it does not run, so the home is not leading from here";; esac
  [ "$(f_red leader_code)" = 200 ] || die "the home's backend does not report leader on its own port (/health/leader: '$(f_red leader_code)') — it does not lead, or it is down"
  note "the home's backend (on red, $HOME_REPLICAS replica(s)) reports leader (200)"
  [ -z "$(f_red labelled)" ] || die "a node already carries leader-site ($(f_red labelled)) — an earlier switch left it, or the VM is believed to lead. Look before anything moves (docker node inspect), then 'abort' or remove it by hand"

  recs="$(f_white records)"
  n_all="$(printf '%s' "$recs" | tr '|' '\n' | grep -c 'epoch=' || true)"
  n_pi="$(printf '%s' "$recs" | tr '|' '\n' | grep -c 'site=pi' || true)"
  [ "$n_all" -ge 2 ] && [ "$n_pi" = "$n_all" ] || die "the leader record must be readable at BOTH name servers and name the home (site=pi); it says: ${recs:-nothing}"
  rec_epoch="$(printf '%s' "$recs" | tr '|;' '\n\n' | sed -n 's/.*epoch=\([0-9][0-9]*\).*/\1/p' | sort -n | tail -1)"
  [ "${rec_epoch:-}" = "$epoch" ] || die "the leader record says epoch ${rec_epoch:-?}, red's database says $epoch — they must agree before anything moves"
  NEW=$(( rec_epoch + 1 ))
  note "the leader record names the home at epoch $rec_epoch at both name servers; the new term will be $NEW (site vm)"

  hdr="$(curl -s -D - -o /dev/null --max-time 10 "$PUBLIC_URL" 2>/dev/null | tr -d '\r' | sed -n 's/^[Xx]-[Pp]ipe-[Ss]ite: *//p' | head -1 || true)"
  [ "$hdr" = pi ] || die "the public name is not answered by the home (X-Pipe-Site: '${hdr:-none}') — nothing to switch away from, or the home is down (that is promote-pi.sh / failback)"
  note "the public name is answered by the home (X-Pipe-Site: pi)"

  [ -n "$(f_vm pg_up)" ] || die "bridge-pg is not running on the VM — run failback-vm.sh first (it rebuilds the VM's database as the home's replica)"
  [ "$(f_vm in_recovery)" = t ] || die "the VM's database is not a standby (in recovery: '$(f_vm in_recovery)') — failback-vm.sh has not been run (or the VM has been promoted already). It must follow the home before it can lead"
  [ "$(f_vm receiver)" = streaming ] || die "the VM's database does not stream from the home (WAL receiver: '$(f_vm receiver)') — failback-vm.sh / docker logs bridge-pg on the VM"
  rstate="$(f_red repl | cut -d'|' -f1)"; rlag="$(f_red repl | cut -d'|' -f2)"
  [ "$rstate" = streaming ] || die "red does not see the VM streaming (pg_stat_replication: '${rstate:-nothing}') — failback-vm.sh"
  [ "${rlag:-0}" -ge 0 ] 2>/dev/null && [ "${rlag:-0}" -le "$MAX_LAG_BYTES" ] || die "the VM's replica is ${rlag:-?} bytes behind (limit $MAX_LAG_BYTES) — wait for it to catch up"
  note "the VM's database is a standby of the home, streaming, lag ${rlag:-0} bytes"
  [ "$(f_vm term)" = "$term" ] || die "the VM's copy of the term is '$(f_vm term)', red's is '$term' — the replica is not the home's current database"
  case "$(f_vm backend_wanted)" in 0) ;; *) die "the VM's backend is wanted at '$(f_vm backend_wanted)', not 0 — a second backend next to the leader. docker service scale bridge_backend=0 on the VM";; esac
  note "the VM's backend is stopped (0)"

  HOME_BACKEND="$(f_red backend_image)"; HOME_FRONTEND="$(f_red frontend_image)"
  case "$HOME_BACKEND" in *@sha256:*) ;; *) die "the home's backend image '${HOME_BACKEND:-none}' is not pinned by digest — the VM could not be set to exactly it";; esac
  case "$HOME_FRONTEND" in *@sha256:*) ;; *) die "the home's frontend image '${HOME_FRONTEND:-none}' is not pinned by digest";; esac
  note "the VM will run the home's images (backend ${HOME_BACKEND##*@}, frontend ${HOME_FRONTEND##*@}): the data carries their migrations"

  missing=""; for k in $NEEDED; do case " $(f_red env_keys) " in *" $k "*) ;; *) missing="$missing $k";; esac; done
  [ -z "$missing" ] || die "red's ~/.pipe/bridge.env lacks:$missing"
  note "red's secrets file holds the keys to carry over"
  days="$(f_vm cert_days)"
  [ -n "$days" ] && [ "$days" -ge 14 ] 2>/dev/null || die "the VM's certificate for the bridge names has ${days:-an unreadable number of} days left (≥ 14 needed): certs.sh status / push"
  note "the VM's certificate has $days days left"

  [ "$(f_white flip)" = yes ] || die "white has no ~/pipe-dns/flip.sh — DNS cannot be switched from there"
  if ! white_ssh "cd ~/pipe-dns && ./flip.sh vm --epoch $NEW" >/dev/null 2>&1; then die "flip.sh refuses epoch $NEW for the VM (run it by hand without --apply to see why)"; fi
  note "flip.sh accepts epoch $NEW for the VM (dry: nothing written)"
  [ -f "$CLOUD_DIR/deploy-cloud.sh" ] && [ -f "$CLOUD_DIR/bridge-pg.sh" ] && [ -f "$CLOUD_DIR/bridge-cloud.yml" ] || die "the bridge-cloud scripts are not next to this one ($CLOUD_DIR)"

  # the leader's backup is ready when: the VM's daily dump is enabled and fresh, red holds a fresh pulled copy of it, and red can switch its canonical copy to follow the VM
  va="$(f_vm backup_age_h)"; ra="$(f_red vmcopy_age_h)"
  if [ "$(f_vm backup_timer)" = enabled ] && [ -n "$va" ] && [ "$va" -le 26 ] 2>/dev/null && [ -n "$ra" ] && [ "$ra" -le 26 ] 2>/dev/null && [ "$(f_red follow_script)" = yes ]; then
    LEADER_BACKUP=yes
    note "the VM's database is dumped daily (last: ${va} h ago), red holds its copy (${ra} h old) and can follow it: after the switch the Garage/NAS chain is pointed at the VM"
  else
    LEADER_BACKUP=no
    note "WARNING: the leader's backup is NOT ready (VM timer '$(f_vm backup_timer)', VM dump ${va:-none} h, red's copy ${ra:-none} h, backup-follow.sh: '$(f_red follow_script)') — see infra/bridge-cloud: cloud-backup.sh install / red-install / authorize"
    if [ "$ACCEPT_NO_BACKUP" = 1 ]; then note "…accepted (--accept-no-leader-backup)"
    elif [ "$MODE" = check ]; then note "…«switch» will need --accept-no-leader-backup"
    else die "pass --accept-no-leader-backup to switch anyway: until the leader's backup works, the leader's database is protected only by the replica on red (seconds of RPO, no point-in-time copy)"; fi
  fi
}

# ---- undo, for a failure before DNS: the VM stops FIRST, then the home is un-fenced and its backend returns
stop_vm_backend() {
  if vm_ssh 'sudo docker service scale bridge_backend=0 >/dev/null 2>&1; echo scaled' 2>/dev/null | grep -q scaled; then say "   the VM's backend is stopped (0)"; else say "!! could not stop the VM's backend — do it by hand FIRST: sudo docker service scale bridge_backend=0 (on the VM)"; fi
}
restore_home() {
  red_ssh 'docker node update --label-rm leader-site "$(docker info --format "{{.Swarm.NodeID}}")" >/dev/null 2>&1; echo unlabelled' 2>/dev/null | grep -q unlabelled || say "!! could not remove the leader-site label on red — do it by hand: docker node update --label-rm leader-site <node>"
  if red_ssh "docker service scale bridge_backend=${HOME_REPLICAS:-1} >/dev/null 2>&1; echo scaled" 2>/dev/null | grep -q scaled; then say "   the home's backend on red is scaled back to ${HOME_REPLICAS:-1}: the home leads again"; else say "!! could not scale the home's backend back — do it by hand: docker service scale bridge_backend=${HOME_REPLICAS:-1} (on red)"; fi
}

STAGE=0; PROMOTED=no
on_failure() {
  local rc=$?
  trap - ERR
  say; say "!! the switch stopped at step $STAGE (exit $rc)." >&2
  connect_all || true   # a dropped shared connection must not also cost us the way back
  [ "$STAGE" != 4 ] || vm_diagnostics
  if [ "$STAGE" -ge 5 ]; then
    say "!! The leader record may already name the VM. There is NO automatic way back: check $PUBLIC_URL, the VM's backend and red's." >&2
    say "ЧТО СДЕЛАТЬ: 1) curl -sI $PUBLIC_URL — кто отвечает (X-Pipe-Site); 2) если VM: дойти до конца вручную (шаг 6 в начале этого скрипта: реплика дома — infra/bridge-cloud/cloud-pg.sh replica); 3) если не получается вернуть дом — infra/failover/promote-pi.sh." >&2
  elif [ "$STAGE" -lt 1 ]; then
    say "== nothing had been changed on the live site."
  else
    say "== putting it back (before DNS: nothing moved)"
    [ "$STAGE" -lt 3 ] || stop_vm_backend
    restore_home
    notify "🔴 Возврат на VM остановлен на шаге $STAGE, лидером остаётся дом. ЧТО СДЕЛАТЬ: проверьте сайт (https://bridge.ntlstl.dev), затем прочитайте причину в окне скрипта и запустите проверку заново: infra/failover/return-to-vm.sh check.$([ "$PROMOTED" = yes ] && echo ' База на VM уже повышена: сначала снова infra/failover/failback-vm.sh (он сохранит её копию и сделает VM репликой дома).')"
    say "== back at the home: red leads again, its label is off, the VM's backend is stopped."
    if [ "$PROMOTED" = yes ]; then say "ЧТО СДЕЛАТЬ: база на VM уже повышена (она больше не реплика): запустите infra/failover/failback-vm.sh — он оставит её копию в стороне и пересоберёт VM репликой дома; потом return-to-vm.sh check." >&2
    else say "ЧТО СДЕЛАТЬ: ничего срочного — VM осталась репликой дома. Прочитайте причину выше, исправьте и запустите return-to-vm.sh check." >&2; fi
  fi
  rmdir "$LOCK_DIR" 2>/dev/null || true
  exit 1
}

# What the VM itself sees, printed BEFORE the undo stops its backend (the first live run, 2026-12-11, failed the proof with «answers 000» and the evidence went away with the rollback):
# the backend's tasks and log, the port 3300 from the VM's own loopback, nginx on the VM answering ITSELF over the real certificate, and nginx's last errors.
vm_diagnostics() {
  say "== what the VM sees right now (before the undo)" >&2
  vm_ssh 'sudo docker service ps bridge_backend --no-trunc --format "{{.Name}} {{.CurrentState}} {{.Error}}" | head -4; sudo docker service logs --tail 12 bridge_backend 2>&1 | cut -c1-200; curl -s -m 5 -o /dev/null -w "loopback :3300 /health -> %{http_code} in %{time_total}s\n" http://127.0.0.1:3300/api/v1/health; curl -sk -m 10 -o /dev/null -w "nginx on the VM itself -> %{http_code} in %{time_total}s\n" --resolve '"$API_HOST"':443:127.0.0.1 https://'"$API_HOST"'/api/v1/health; sudo tail -n 5 /var/log/nginx/error.log | cut -c1-220' 2>&1 | sed 's/^/   | /' >&2 || true
}
smoke_once() { # one pass of the three proofs
  local code hdr
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 --resolve "$API_HOST:443:$VM_IP" "https://$API_HOST/api/v1/health" || true)"; [ "$code" = 200 ] || { say "   the API on the VM's address answers $code, not 200" >&2; return 1; }
  note "the API answers 200 on the VM's address, over the real certificate"
  hdr="$(curl -s -D - -o /dev/null --max-time 15 --resolve "$API_HOST:443:$VM_IP" "https://$API_HOST/api/v1/health/leader" | tr -d '\r' || true)"
  printf '%s\n' "$hdr" | head -1 | grep -q ' 200' && printf '%s\n' "$hdr" | grep -qi '^x-pipe-site: vm' || { say "   /health/leader on the VM's address is not «200, X-Pipe-Site: vm»" >&2; return 1; }
  note "/health/leader: 200, X-Pipe-Site: vm — this site leads"
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 --resolve "$APP_HOST:443:$VM_IP" "https://$APP_HOST/" || true)"; [ "$code" = 200 ] || { say "   the frontend on the VM's address answers $code, not 200" >&2; return 1; }
  note "the frontend answers 200 on the VM's address"
}
smoke_on_vm_address() { # retried for PROOF_WAIT_SECONDS: only a proof that keeps failing is a failure
  local waited=0
  until smoke_once; do
    [ "$waited" -lt "$PROOF_WAIT_SECONDS" ] || return 1
    say "   (not yet — again in 5 s, ${waited}/${PROOF_WAIT_SECONDS} s)" >&2; nap 5; waited=$((waited + 5))
  done
}

# ================================================================ abort
if [ "$MODE" = abort ]; then
  connect_all || die "a host did not answer over ssh (6 attempts) — nothing was changed; run it again"
  recs="$(white_ssh "cd ~/pipe-dns && ./regru.sh query _leader.ntlstl.dev TXT" 2>/dev/null | tr '\n\t' '|;' || true)"
  printf '%s' "$recs" | grep -q 'site=vm' && die "the leader record already names the VM ($recs): DNS has moved, abort cannot undo that. Going back is promote-pi.sh / switch-to-pi.sh"
  say "== abort: the record still names the home — putting the home back"
  HOME_REPLICAS="${HOME_REPLICAS:-1}"
  stop_vm_backend
  restore_home
  notify "↩️ Возврат на VM отменён вручную: лидер — дом (red). ЧТО СДЕЛАТЬ: проверьте сайт; если база на VM уже была повышена — infra/failover/failback-vm.sh."
  say "done: the home leads (its backend is up), the VM's backend is stopped."
  say "ЧТО СДЕЛАТЬ: проверьте https://bridge.ntlstl.dev. Если шаг 3 уже выполнялся (база на VM повышена), запустите infra/failover/failback-vm.sh: он оставит её копию в стороне и сделает VM репликой дома."
  exit 0
fi

# ================================================================ check / switch
preflight
say
say "the plan: the VM pulls the home's images → red's node labelled leader-site=vm → the home's backend 0 → the VM's replica caught up and every table's rows equal → uploads and landing to the VM → the secrets → the VM's"
say "replica PROMOTED, term $NEW/vm, the stack up with the home's images → proof on the VM's own address → DNS (record epoch=$NEW;site=vm, then the addresses; zone TTL up to 10 minutes) → red rebuilt as the VM's replica."
say "The home's backend is OFF from step 1 until DNS: the window is the catch-up, the promotion, the start of the VM's stack and the DNS wait."
if [ "$MODE" = check ]; then say; say "check: every precondition holds. Nothing was changed."; exit 0; fi

say
read -r -p "Make the CLOUD VM the leader (epoch $NEW)? The home stops taking writes NOW. Going back is promote-pi.sh. Type RETURN-TO-VM to continue: " answer
[ "$answer" = RETURN-TO-VM ] || { say "cancelled."; exit 1; }
mkdir "$LOCK_DIR" 2>/dev/null || die "another switch holds $LOCK_DIR — if none runs, remove it"
trap on_failure ERR
notify "🔶 Возврат на VM начался (эпоха $NEW): дом перестаёт принимать записи. ЧТО СДЕЛАТЬ: ничего, дождитесь следующего сообщения (до ~15 минут)."

say "== 0. prepare (the live site is not touched)"
STAGE=0
tar -C "$CLOUD_DIR" -c deploy-cloud.sh bridge-cloud.yml bridge-pg.sh 2>/dev/null | vm_ssh_in "sudo install -d -m 755 $LIB && sudo tar -x -C $LIB 2>/dev/null; sudo chmod 755 $LIB/*.sh"
vm_ssh "sudo docker pull '$HOME_BACKEND' >/dev/null && sudo docker pull '$HOME_FRONTEND' >/dev/null && echo pulled" | grep -q pulled
note "the helper scripts are on the VM, and it has the home's images"

say "== 1. the home stops writing (label first, then the backend)"
STAGE=1
red_ssh 'docker node update --label-add leader-site=vm "$(docker info --format "{{.Swarm.NodeID}}")" >/dev/null && echo labelled' | grep -q labelled
red_ssh 'docker service scale bridge_backend=0 >/dev/null && echo scaled' | grep -q scaled
note "the home's backend on red is scaled to 0 (it was $HOME_REPLICAS); the node carries leader-site=vm"

say "== 2. the final data"
STAGE=2
waited=0; lag=-1
while :; do
  lag="$(printf '%s\n' 'select coalesce(pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn), -1)::bigint from pg_stat_replication order by 1 limit 1' | red_ssh_in "$RED_PSQL" | head -1 || true)"
  [ "$lag" = 0 ] && break
  [ "$waited" -lt "$LAG_WAIT_SECONDS" ] || { say "   the VM's replica is still ${lag:-?} bytes behind after ${LAG_WAIT_SECONDS}s" >&2; false; }
  nap 3; waited=$((waited + 3))
done
note "the VM's replica has replayed everything the home wrote (lag 0)"
vm_counts="$(vm_ssh "sudo $LIB/bridge-pg.sh counts")"
red_counts="$(printf '%s\n' "$COUNTS_SQL" | red_ssh_in 'c=$(docker ps --filter name=bridgevm_standby -q | head -1); docker exec -i "$c" psql -U bridge -d ntlstl-db -At')"
if [ -z "$vm_counts" ] || [ "$vm_counts" != "$red_counts" ]; then
  say "   the row counts of the VM's replica and of red's database differ (or could not be read):" >&2
  diff <(printf '%s\n' "$vm_counts") <(printf '%s\n' "$red_counts") | head -10 | sed 's/^/     /' >&2 || true
  false
fi
note "every table has the same number of rows on red and on the VM ($(printf '%s\n' "$vm_counts" | wc -l | tr -d ' ') tables)"
"$UPLOADS_SYNC" to-vm
# the promo landing (a volume): a failure here does not stop the switch; the final report says so
if "$LANDING_SYNC" to-vm; then note "the promo landing volume is on the VM (the live page is the same)"; else LANDING_OK=no; note "WARNING: the promo landing volume was NOT copied to the VM (see above)"; fi

say "== 3. the VM leads: secrets, promotion, term, stack"
connect_all || true
STAGE=3
carry_pattern="^($(printf '%s' "$CARRY" | tr ' ' '|'))="
red_ssh "grep -E '$carry_pattern.' ~/.pipe/bridge.env" | vm_ssh_in "sudo $LIB/deploy-cloud.sh load-secrets"
printf 'true\n' | vm_ssh_in "sudo $LIB/deploy-cloud.sh set TELEGRAM_POLLING" >/dev/null
note "the home's keys are in the VM's settings (never printed)"
vm_ssh "sudo $LIB/bridge-pg.sh promote" | grep -q '^promoted'
PROMOTED=yes
note "the VM's database is the primary now (pg_promote); its role has this stack's password"
vm_ssh "sudo $LIB/bridge-pg.sh own-term set vm $NEW" | grep -q "^$NEW|vm$"
note "the VM's own term is $NEW/vm"
vm_ssh_in 'sudo bash -s' <<REMOTE
# START
set -e
IMAGE_BACKEND='$HOME_BACKEND' IMAGE_FRONTEND='$HOME_FRONTEND' $LIB/deploy-cloud.sh up --as-leader
REMOTE
ok=0; waited=0
while [ "$waited" -lt "$LEADER_WAIT_SECONDS" ]; do
  if vm_ssh "[ \"\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3300/api/v1/health)\" = 200 ] && [ \"\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3300/api/v1/health/leader)\" = 200 ]" 2>/dev/null; then ok=1; break; fi
  nap 5; waited=$((waited + 5))
done
[ "$ok" = 1 ] || { say "the VM's backend did not answer «healthy and leader» (200 / 200) within ${LEADER_WAIT_SECONDS}s" >&2; false; }
note "the VM's backend answers health 200 and leader 200 on its own port"

say "== 4. the proof on the VM's own address"
STAGE=4
connect_all || true
smoke_on_vm_address

say "== 5. DNS — the record first, then the addresses (no automatic way back from here)"
STAGE=5
connect_all || true
white_ssh "cd ~/pipe-dns && WAIT_SECS=600 ./flip.sh vm --epoch $NEW --apply"
trap - ERR
notify "✅ Лидер — облачная VM (эпоха $NEW). Дом снова резерв. ЧТО СДЕЛАТЬ: через ~10 минут откройте https://bridge.ntlstl.dev и войдите; проверьте бота: /status."

say "== the public name"
waited=0; seen=no
while [ "$waited" -lt "$PUBLIC_WAIT_SECONDS" ]; do
  h="$(curl -s -D - -o /dev/null --max-time 10 "$PUBLIC_URL" 2>/dev/null | tr -d '\r' | sed -n 's/^[Xx]-[Pp]ipe-[Ss]ite: *//p' | head -1 || true)"
  [ "$h" = vm ] && { seen=yes; break; }
  nap 15; waited=$((waited + 15))
done
if [ "$seen" = yes ]; then note "the public name is answered by the VM (X-Pipe-Site: vm)"; else note "the public name is not yet answered by the VM from here (resolver caches, up to the zone TTL) — check again in a few minutes: curl -sI $PUBLIC_URL"; fi

say "== 6. the home becomes the VM's replica again (red's promoted database is kept aside, then rebuilt as a standby)"
REPLICA=no
# red's database is stopped FIRST and stays stopped until the rebuild works: a stale primary left running there would be what promote-pi.sh «continues» with
if red_ssh_in 'bash -s' <<'REMOTE'
# KEEP-ASIDE
set -e
stamp="$(date -u +%Y%m%dT%H%M%SZ)"; aside="vmstandby_pgdata_home_$stamp"
docker stack rm bridgevm >/dev/null
for i in $(seq 1 30); do [ -z "$(docker ps -q --filter name=bridgevm_standby)" ] && break; sleep 2; done
[ -z "$(docker ps -q --filter name=bridgevm_standby)" ]
docker volume create "$aside" >/dev/null
docker run --rm -v vmstandby_pgdata:/from:ro -v "$aside":/to alpine sh -c 'cp -a /from/. /to/ && [ -n "$(ls -A /to)" ]'
docker volume rm vmstandby_pgdata >/dev/null
echo "kept aside as $aside"
REMOTE
then
  if "$CLOUD_PG" replica && "$CLOUD_PG" status; then REPLICA=yes; note "red follows the VM again (stack bridgevm, slot standby_red_vm)"
  else say "!! red's replica of the VM did not come up (see above) — the home has NO replica: do NOT run promote-pi.sh until it streams. By hand: infra/bridge-cloud/cloud-pg.sh replica, then cloud-pg.sh status"; fi
else
  say "!! red's old database could not be kept aside and stopped — it was left as it is. The home is not a replica yet: see the message above, then infra/bridge-cloud/cloud-pg.sh replica (needs the volume vmstandby_pgdata gone)"
fi

BACKUP_BACK=n/a
if [ "$LEADER_BACKUP" = yes ]; then
  say "== the backups follow the leader (a fresh dump of the VM's live database, red pulls it, the canonical copy switches)"
  if vm_ssh 'sudo systemctl start pipe-backup.service' 2>/dev/null \
     && red_ssh 'sudo systemctl start pipe-backup-vm-pull.service && sudo /usr/local/lib/pipe-backup/backup-follow.sh vm --now' 2>/dev/null; then BACKUP_BACK=yes; note "red's canonical backup copy now comes from the VM"
  else BACKUP_BACK=no; say "!! the backup chain did not switch by itself — do it by hand: infra/bridge-cloud/cloud-backup.sh now && infra/bridge-cloud/cloud-backup.sh follow vm (until then red's canonical copy is the home's, now stale)"; fi
fi
rmdir "$LOCK_DIR" 2>/dev/null || true

say
say "DONE: the cloud VM leads (epoch $NEW); the home's backend is off and red's node is labelled leader-site=vm (its deploy and autodeploy now refuse to start a stack). The home is $([ "$REPLICA" = yes ] && echo "the VM's replica again" || echo 'NOT yet a replica (see the warning above)'). ЧТО СДЕЛАТЬ — none of it is done here:"
say "  1. Через ~10 минут откройте https://bridge.ntlstl.dev, войдите, запустите задачу; отправьте /status боту Telegram (он должен ответить с VM: туннелю bridge нужен адрес VM, разрешённый на VPN-серверах)."
[ "$REPLICA" = yes ] || say "  2. ВАЖНО: реплика дома не собрана — до тех пор НЕ запускайте promote-pi.sh. Соберите: infra/bridge-cloud/cloud-pg.sh replica && infra/bridge-cloud/cloud-pg.sh status."
case "$BACKUP_BACK" in
  yes) say "  3. Бэкапы: VM снимает свою (живую) базу ежедневно в 03:00, каноническая копия на red следует за ней.";;
  no) say "  3. Бэкапы: цепочка НЕ переключена — см. предупреждение выше; пока копия на red — домашняя, устаревшая.";;
  *) say "  3. Бэкапы: бэкап лидера не настроен (cloud-backup.sh install/red-install/authorize + follow vm) — пока базу VM защищает только реплика на red.";;
esac
say "  4. Копия базы дома сохранена на red как том vmstandby_pgdata_home_<время> (docker volume ls | grep vmstandby): удалите через неделю, когда убедитесь, что всё в порядке."
if [ "$LANDING_OK" = yes ]; then say "  5. Промо-лендинг: том скопирован на VM."
else say "  5. Промо-лендинг НЕ скопирован (см. предупреждение): infra/bridge-cloud/landing-sync.sh to-vm вручную, если нужно."; fi
say "  6. Вернуть дом лидером, если понадобится: infra/failover/promote-pi.sh (или switch-to-pi.sh, пока VM жива — он рассчитан на лидера дома на white: ПРОВЕРИТЬ перед использованием, красная плата держит базу дома)."
