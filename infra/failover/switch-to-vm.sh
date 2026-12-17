#!/usr/bin/env bash
#
# Stage 8 of CLOUD-FIRST-PLAN: the CLOUD VM becomes the leader, white (the home) steps back — a PLANNED switch, from YOUR workstation, after YOU type the word:
#
#   switch-to-vm.sh check                      # every precondition and the plan; changes nothing anywhere (the same as `switch` stopped before the word)
#   switch-to-vm.sh switch [--accept-no-leader-backup]
#   switch-to-vm.sh abort                      # undo a switch that stopped half-way, while the public record still names the HOME as the leader
#
# The order matters, and is the reason this is a script. At every step the OLD leader is stopped before the new one may write, and nothing moves the traffic until the new leader has been
# seen working on its own address:
#   1. white is fenced for good: the node gets the label `leader-site=vm` (its deploy.sh and its autodeploy then refuse to bring the stack back — two leaders), THEN its backend is scaled to 0
#      (maintenance: the schedulers, the Telegram long poll and every write stop). From here the home takes no writes.
#   2. the final data: a fresh dump of the now quiet white goes into a staged database on the VM and swaps in (refresh-vm-db.sh, which keeps this database's own term); the uploaded files follow
#      (uploads-sync.sh to-vm, a merge — white's bucket is staged first when white runs STORAGE_DRIVER=s3; then landing-sync.sh to-vm, the promo landing volume).
#   3. the secrets: white's sign-in, Telegram, alert and GitHub values and its JWT/encryption keys go into the VM's env file (deploy-cloud.sh load-secrets; through this workstation, never printed),
#      the stack is redeployed — still FENCED — and must answer health 200 / leader 503.
#   4. the VM's own term becomes epoch N / site vm (N = the highest epoch seen + 1): within 15 s its backend stops being fenced. It must answer `/health/leader` 200, and from HERE, over the real
#      certificate, `--resolve`d to the VM's address, the API and the frontend must answer 200 from the VM — all before DNS is touched.
#   5. DNS, on white (REG.API answers only there): the record `epoch=N;site=vm` first, then the addresses (flip.sh); then the public name must answer from the VM.
# A failure before step 5 puts everything back automatically (the VM is fenced again, white is unlabelled and its backend returns): «the point of return is before DNS». After the record is written
# there is no automatic way back — going back is a switch the other way, with a higher epoch, and the script says so.
#
# `switch` REFUSES (and `check` says so) unless: ssh answers on both hosts; the leader record at BOTH name servers says site=pi; the public name is answered by the home; the VM's database has its own
# term epoch 0 and its replica on red streams; white's deploy.sh and autodeploy carry the `leader-site` guard (copy them: ~/bridge-pi/deploy.sh, /usr/local/lib/pipe-autodeploy/autodeploy.sh);
# the VM runs the SAME backend and frontend images as white (the migrations); white's secrets hold the keys; the VM's certificate has ≥ 14 days; flip.sh agrees to the new epoch; nothing of an earlier
# switch is left behind. And the leader's backup must be ready — the VM's daily dump (infra/bridge-cloud/cloud-backup.sh), red's pulled copy of it and backup-follow.sh —, or `--accept-no-leader-backup` says you know that white's own backup
# would keep dumping the stale database. When it is ready, the backup chain is pointed at the VM right after DNS.
#
# Not done by this script (the final report repeats it): VPN whitelists for the VM address (the bridge's own tunnel carries Telegram), the limits of the landing (below), a lag tile and alerts for the new
# direction and the old home replica on red. The planned way back is switch-to-pi.sh. One ssh session per step; a step that fails is reported, never repeated by this script.
#
# Environment: WHITE (pi@192.168.50.11), RED (pi@192.168.50.12), VM (bmazur@89.169.132.49), VM_SSH_OPTS («-i ~/.ssh/pipe_cloud_vm»), PUBLIC_URL, API_HOST, APP_HOST, LIB (/usr/local/lib/pipe-bridge-cloud),
#              MAX_LAG_BYTES, PUBLIC_WAIT_SECONDS (900), LEADER_WAIT_SECONDS (120), REFRESH_VM_DB, UPLOADS_SYNC, CLOUD_PG (paths of the helpers; tests replace them).
# -E: the ERR trap (the automatic way back) must also fire for a command that fails INSIDE a function (every ssh here is one) — without it the script would just stop, silently, with white still fenced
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
PUBLIC_WAIT_SECONDS="${PUBLIC_WAIT_SECONDS:-900}"
LEADER_WAIT_SECONDS="${LEADER_WAIT_SECONDS:-120}"
REFRESH_VM_DB="${REFRESH_VM_DB:-$CLOUD_DIR/refresh-vm-db.sh}"
UPLOADS_SYNC="${UPLOADS_SYNC:-$CLOUD_DIR/uploads-sync.sh}"
LANDING_SYNC="${LANDING_SYNC:-$CLOUD_DIR/landing-sync.sh}"
LANDING_OK=yes
CLOUD_PG="${CLOUD_PG:-$CLOUD_DIR/cloud-pg.sh}"
LOCK_DIR="${LOCK_DIR:-${TMPDIR:-/tmp}/switch-to-vm.lock}"
# The path from this machine to the hosts can be flaky (a VPN on the Mac drops about one new ssh connection in six at the banner: «Connection timed out during banner exchange»).
# So ONE connection per host is opened up front, with retries, and every later command rides on it: no new banner exchange left to lose. connect_all re-opens one that dropped.
SSH_CTL="$(mktemp -d /tmp/sw.XXXXXX)"   # /tmp, not $TMPDIR: a unix-socket path is limited to ~104 characters on macOS
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=60 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 -o ControlMaster=auto -o "ControlPath=$SSH_CTL/%C" -o ControlPersist=30m)
close_ssh() { local s; for s in "$SSH_CTL"/*; do if [ -S "$s" ]; then ssh -o "ControlPath=$s" -O exit x >/dev/null 2>&1 || true; fi; done; rm -rf "$SSH_CTL"; }
trap close_ssh EXIT
# what is carried from white's ~/.pipe/bridge.env (deploy-cloud.sh load-secrets takes exactly these, and refuses the rest)
CARRY="JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY CREDENTIALS_ENC_KEY_CURRENT CREDENTIALS_ENC_KEY_V2 CREDENTIALS_ENC_KEY_V3 CREDENTIALS_ENC_KEY_V4 EMAILS YANDEX_ID YANDEX_SECRET GITHUB_ID GITHUB_SECRET TELEGRAM_BOT_TOKEN TELEGRAM_CHAT_ID ALERT_WEBHOOK_URL ALERT_WEBHOOK_TOKEN ALERT_WEBHOOK_FORMAT ALERT_SMTP_URL ALERT_EMAIL_TO ALERT_EMAIL_FROM LOOP_GITHUB_TOKEN REPORTS_RELEASE_SIGNING_KEYS GITHUB_WEBHOOK_SECRET GITHUB_REPO GITHUB_BASE_BRANCH"
NEEDED="JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY EMAILS"

MODE="${1:-}"; shift || true
ACCEPT_NO_BACKUP=0
for a in "$@"; do case "$a" in --accept-no-leader-backup) ACCEPT_NO_BACKUP=1;; *) MODE="";; esac; done
case "$MODE" in check|switch|abort) ;; *) sed -n '3,6p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;; esac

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
digest_of() { printf '%s' "$1" | sed -n 's/.*@\(sha256:[0-9a-f]*\).*/\1/p'; }

# ---- the facts: read-only, one ssh session per host
gather() {
  facts_vm="$(vm_ssh_in 'sudo bash -s' <<REMOTE
# FACTS
echo "term=\$(docker exec bridge-pg psql -p 5433 -U bridge -d ntlstl-db -Atq -F '|' -c 'select epoch, site from site_leader where id = 1' </dev/null 2>/dev/null)"
echo "backend_image=\$(docker service inspect bridge_backend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null)"
echo "frontend_image=\$(docker service inspect bridge_frontend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null)"
echo "backend_wanted=\$(docker service inspect bridge_backend --format '{{.Spec.Mode.Replicated.Replicas}}' 2>/dev/null)"
echo "replica=\$($LIB/bridge-pg.sh status 2>/dev/null | grep '^replica|' | head -1)"
echo "cert_days=\$(e=\$(openssl x509 -enddate -noout -in /etc/pipe-certs/bridge-names/fullchain.pem 2>/dev/null | cut -d= -f2); [ -n "\$e" ] && echo \$(( (\$(date -d "\$e" +%s) - \$(date +%s)) / 86400 )))"
echo "scripts=\$(test -x $LIB/deploy-cloud.sh && test -x $LIB/bridge-pg.sh && echo yes)"
echo "backup_timer=\$(systemctl is-enabled pipe-backup.timer 2>/dev/null)"
echo "backup_age_h=\$(f=/srv/backups/last-success; [ -f \$f ] && echo \$(( (\$(date +%s) - \$(cat \$f)) / 3600 )))"
REMOTE
)" || return 1
  facts_white="$(white_ssh_in 'bash -s' <<'REMOTE'
# FACTS
echo "backend_image=$(docker service inspect bridge_backend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null)"
echo "frontend_image=$(docker service inspect bridge_frontend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null)"
echo "backend_wanted=$(docker service inspect bridge_backend --format '{{.Spec.Mode.Replicated.Replicas}}' 2>/dev/null)"
echo "guard_deploy=$(grep -c 'leader-site' ~/bridge-pi/deploy.sh 2>/dev/null)"
echo "guard_autodeploy=$(grep -c 'leader-site' /usr/local/lib/pipe-autodeploy/autodeploy.sh 2>/dev/null)"
echo "labelled=$(docker node ls -q 2>/dev/null | xargs -r docker node inspect --format '{{.Description.Hostname}}={{index .Spec.Labels "leader-site"}}' 2>/dev/null | grep -v '=$' | tr '\n' ' ')"
echo "env_keys=$(for k in JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY EMAILS; do grep -q "^$k=." ~/.pipe/bridge.env 2>/dev/null && printf '%s ' "$k"; done)"
echo "flip=$(test -x ~/pipe-dns/flip.sh && echo yes)"
echo "records=$(cd ~/pipe-dns 2>/dev/null && ./regru.sh query _leader.ntlstl.dev TXT 2>/dev/null | tr '\n\t' '|;')"
REMOTE
)" || return 1
  facts_red="$(red_ssh_in 'bash -s' <<'REMOTE'
# FACTS
echo "vmcopy_age_h=$(f=/srv/backups-vm/last-success; sudo test -f $f && echo $(( ($(date +%s) - $(sudo cat $f)) / 3600 )))"
echo "follow_script=$(test -x /usr/local/lib/pipe-backup/backup-follow.sh && echo yes)"
REMOTE
)" || return 1
}
f_vm() { printf '%s\n' "$facts_vm" | sed -n "s/^$1=//p" | head -1; }
f_white() { printf '%s\n' "$facts_white" | sed -n "s/^$1=//p" | head -1; }
f_red() { printf '%s\n' "$facts_red" | sed -n "s/^$1=//p" | head -1; }

# ---- preconditions → refusals; sets NEW (the new epoch)
preflight() {
  say "== what is there"
  connect_all || die "a host did not answer over ssh (6 attempts, 10 s apart; nothing was changed) — check the path to it (a VPN on this machine?) and run it again"
  gather || die "a host did not answer over ssh (one attempt each; nothing was changed) — run it again"
  local term epoch site replica rstate rlag recs n_pi n_all hdr bi wi fi_ wfi days missing k rec_epoch
  term="$(f_vm term)"; [ -n "$term" ] || die "cannot read the term of the VM's database (bridge-pg down?)"
  epoch="${term%%|*}"; site="${term##*|}"
  [ "$epoch" = 0 ] && [ "$site" = vm ] || die "the VM's database has its own term $epoch/$site, not 0/vm — it is not the fenced standby this switch starts from"
  note "the VM's own term: $epoch/$site; its backend is wanted at $(f_vm backend_wanted)"

  recs="$(f_white records)"
  n_all="$(printf '%s' "$recs" | tr '|' '\n' | grep -c 'epoch=' || true)"
  n_pi="$(printf '%s' "$recs" | tr '|' '\n' | grep -c 'site=pi' || true)"
  [ "$n_all" -ge 2 ] && [ "$n_pi" = "$n_all" ] || die "the leader record must be readable at BOTH name servers and name the home (site=pi); it says: ${recs:-nothing}"
  rec_epoch="$(printf '%s' "$recs" | tr '|;' '\n\n' | sed -n 's/.*epoch=\([0-9][0-9]*\).*/\1/p' | sort -n | tail -1)"
  NEW=$(( ${rec_epoch:-0} + 1 ))
  note "the leader record names the home at epoch $rec_epoch at both name servers; the new term will be $NEW (site vm)"

  hdr="$(curl -s -D - -o /dev/null --max-time 10 "$PUBLIC_URL" 2>/dev/null | tr -d '\r' | sed -n 's/^[Xx]-[Pp]ipe-[Ss]ite: *//p' | head -1 || true)"
  [ "$hdr" = pi ] || die "the public name is not answered by the home (X-Pipe-Site: '${hdr:-none}') — nothing to switch away from, or the home is down (that is promote, not switch)"
  note "the public name is answered by the home (X-Pipe-Site: pi)"

  replica="$(f_vm replica)"; rstate="$(printf '%s' "$replica" | cut -d'|' -f3)"; rlag="$(printf '%s' "$replica" | cut -d'|' -f4)"
  [ "$rstate" = streaming ] || die "the replica of the VM's database on red is not streaming (state: ${rstate:-none}) — after the switch red must follow the VM; fix it first (cloud-pg.sh status / replica)"
  [ "${rlag:-0}" -le "$MAX_LAG_BYTES" ] || die "the replica on red is $rlag bytes behind (limit $MAX_LAG_BYTES)"
  note "the replica on red streams, lag ${rlag:-0} bytes"

  [ "$(f_white guard_deploy)" -ge 1 ] 2>/dev/null && [ "$(f_white guard_autodeploy)" -ge 1 ] 2>/dev/null \
    || die "white's deploy.sh / autodeploy.sh do not carry the leader-site guard yet (deploy.sh: $(f_white guard_deploy), autodeploy: $(f_white guard_autodeploy)) — without it white's autodeploy would bring the stack back next to the VM. Copy infra/bridge-pi/deploy.sh to ~/bridge-pi/ and infra/autodeploy/autodeploy.sh to /usr/local/lib/pipe-autodeploy/ on white first"
  note "white's deploy.sh and autodeploy carry the leader-site guard"
  [ -z "$(f_white labelled)" ] || die "a node is already labelled leader-site ($(f_white labelled)) — an earlier switch left it. Run 'abort' (or remove the label by hand) first"

  bi="$(digest_of "$(f_vm backend_image)")"; wi="$(digest_of "$(f_white backend_image)")"
  fi_="$(digest_of "$(f_vm frontend_image)")"; wfi="$(digest_of "$(f_white frontend_image)")"
  [ -n "$bi" ] && [ "$bi" = "$wi" ] && [ -n "$fi_" ] && [ "$fi_" = "$wfi" ] || die "the VM does not run the same images as white (backend VM ${bi:-none} / white ${wi:-none}, frontend VM ${fi_:-none} / white ${wfi:-none}) — the data would meet other migrations. Let the VM's release timer catch up (cloud-autodeploy.sh status)"
  note "the VM runs the very images white runs"

  missing=""; for k in $NEEDED; do case " $(f_white env_keys) " in *" $k "*) ;; *) missing="$missing $k";; esac; done
  [ -z "$missing" ] || die "white's ~/.pipe/bridge.env lacks:$missing"
  note "white's secrets file holds the keys to carry over"

  days="$(f_vm cert_days)"
  [ -n "$days" ] && [ "$days" -ge 14 ] 2>/dev/null || die "the VM's certificate for the bridge names has ${days:-an unreadable number of} days left (≥ 14 needed): certs.sh status / push"
  note "the VM's certificate has $days days left"
  [ "$(f_vm scripts)" = yes ] || die "bridge-pg.sh / deploy-cloud.sh are not installed on the VM — cloud-stack.sh deploy"

  [ "$(f_white flip)" = yes ] || die "white has no ~/pipe-dns/flip.sh — DNS cannot be switched from there"
  if ! white_ssh "cd ~/pipe-dns && ./flip.sh vm --epoch $NEW" >/dev/null 2>&1; then die "flip.sh refuses epoch $NEW for the VM (run it by hand without --apply to see why)"; fi
  note "flip.sh accepts epoch $NEW for the VM (dry: nothing written)"

  # the leader's backup (plan §6) is ready when: the VM's daily dump is enabled and fresh, red holds a fresh pulled copy of it, and red can switch its canonical copy to follow the VM
  local va="$(f_vm backup_age_h)" ra="$(f_red vmcopy_age_h)"
  if [ "$(f_vm backup_timer)" = enabled ] && [ -n "$va" ] && [ "$va" -le 26 ] 2>/dev/null && [ -n "$ra" ] && [ "$ra" -le 26 ] 2>/dev/null && [ "$(f_red follow_script)" = yes ]; then
    LEADER_BACKUP=yes
    note "the VM's database is dumped daily (last: ${va} h ago), red holds its copy (${ra} h old) and can follow it: after the switch the Garage/NAS chain is pointed at the VM"
  else
    LEADER_BACKUP=no
    note "WARNING: the leader's backup is NOT ready (VM timer '$(f_vm backup_timer)', VM dump ${va:-none} h, red's copy ${ra:-none} h, backup-follow.sh: '$(f_red follow_script)') — see infra/bridge-cloud: cloud-backup.sh install / red-install / authorize. White's own backup would keep dumping the stale database"
    if [ "$ACCEPT_NO_BACKUP" = 1 ]; then note "…accepted (--accept-no-leader-backup)"
    elif [ "$MODE" = check ]; then note "…«switch» will need --accept-no-leader-backup"
    else die "pass --accept-no-leader-backup to switch anyway: until the leader's backup works, the leader's database is protected only by the replica on red (seconds of RPO, no point-in-time copy)"; fi
  fi
  WHITE_REPLICAS="$(f_white backend_wanted)"; case "$WHITE_REPLICAS" in ''|*[!0-9]*) WHITE_REPLICAS=1;; esac
}

# ---- undo, for a failure before DNS
unlabel_and_restore_white() {
  white_ssh 'for n in $(docker node ls -q); do docker node update --label-rm leader-site "$n" >/dev/null 2>&1 || true; done; left=$(docker node ls -q | xargs -r docker node inspect --format "{{.Spec.Labels}}" 2>/dev/null | grep -c leader-site || true); if [ "${left:-1}" = 0 ]; then echo unlabelled; fi' 2>/dev/null | grep -q unlabelled || say "!! could not remove the leader-site label on white — do it by hand: docker node update --label-rm leader-site <node>"
  if white_ssh "docker service scale bridge_backend=${WHITE_REPLICAS:-1} >/dev/null 2>&1; echo scaled" 2>/dev/null | grep -q scaled; then say "   white's backend is scaled back to ${WHITE_REPLICAS:-1}"; else say "!! could not scale white's backend back — do it by hand: docker service scale bridge_backend=${WHITE_REPLICAS:-1} (on white)"; fi
}
fence_vm_again() {
  if vm_ssh "sudo $LIB/bridge-pg.sh own-term set vm 0" 2>/dev/null | grep -q '^0|vm$'; then say "   the VM's term is back to 0/vm: its backend is fenced again within 15 s"; else say "!! could not put the VM's term back — do it by hand: sudo $LIB/bridge-pg.sh own-term set vm 0 (on the VM)"; fi
}

STAGE=0
on_failure() {
  local rc=$?
  trap - ERR
  say; say "!! the switch stopped at step $STAGE (exit $rc)." >&2
  connect_all || true   # a dropped shared connection must not also cost us the way back
  if [ "$STAGE" -ge 5 ]; then
    say "!! The leader record may already name the VM. There is NO automatic way back: check $PUBLIC_URL and the VM's backend; going back is a switch the other way (higher epoch)." >&2
  else
    say "== putting it back (before DNS: nothing moved)"
    [ "$STAGE" -lt 4 ] || fence_vm_again
    unlabel_and_restore_white
    notify "🔴 Переключение на VM остановлено на шаге $STAGE, всё возвращено на дом.

ЧТО СДЕЛАТЬ: сайт работает дома. 1) прочитайте причину в окне терминала, где запускали switch-to-vm.sh; 2) когда исправите — infra/failover/switch-to-vm.sh check, затем снова без check (слово SWITCH-TO-VM); 3) не получается — вставьте вывод в сессию Claude."
    say "== back at the home: white leads again, the VM is a fenced standby."
  fi
  rmdir "$LOCK_DIR" 2>/dev/null || true
  exit 1
}

smoke_on_vm_address() { # from HERE, over the real certificate, against the VM's address only
  local code hdr
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 --resolve "$API_HOST:443:$VM_IP" "https://$API_HOST/api/v1/health" || true)"; [ "$code" = 200 ] || { say "   the API on the VM's address answers $code, not 200" >&2; return 1; }
  note "the API answers 200 on the VM's address, over the real certificate"
  hdr="$(curl -s -D - -o /dev/null --max-time 15 --resolve "$API_HOST:443:$VM_IP" "https://$API_HOST/api/v1/health/leader" | tr -d '\r' || true)"
  printf '%s\n' "$hdr" | head -1 | grep -q ' 200' && printf '%s\n' "$hdr" | grep -qi '^x-pipe-site: vm' || { say "   /health/leader on the VM's address is not «200, X-Pipe-Site: vm»" >&2; return 1; }
  note "/health/leader: 200, X-Pipe-Site: vm — this site leads"
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 --resolve "$APP_HOST:443:$VM_IP" "https://$APP_HOST/" || true)"; [ "$code" = 200 ] || { say "   the frontend on the VM's address answers $code, not 200" >&2; return 1; }
  note "the frontend answers 200 on the VM's address"
}

# ================================================================ abort
if [ "$MODE" = abort ]; then
  connect_all || die "a host did not answer over ssh (6 attempts) — nothing was changed; run it again"
  recs="$(white_ssh "cd ~/pipe-dns && ./regru.sh query _leader.ntlstl.dev TXT" 2>/dev/null | tr '\n\t' '|;' || true)"
  printf '%s' "$recs" | grep -q 'site=vm' && die "the leader record already names the VM ($recs): DNS has moved, abort cannot undo that. Going back is a switch the other way, with a higher epoch"
  say "== abort: the record still names the home — putting the home back"
  WHITE_REPLICAS="$(white_ssh "docker service inspect bridge_backend --format '{{.Spec.Mode.Replicated.Replicas}}'" 2>/dev/null || echo 1)"
  case "$WHITE_REPLICAS" in ''|0|*[!0-9]*) WHITE_REPLICAS=1;; esac
  fence_vm_again
  unlabel_and_restore_white
  notify "↩️ Переключение на VM отменено вручную: дом снова лидер.

ЧТО СДЕЛАТЬ: ничего."
  say "done: white leads, the VM is fenced."
  exit 0
fi

# ================================================================ check / switch
preflight
say
say "the plan: label white leader-site=vm → white's backend 0 → final data (refresh-vm-db.sh, uploads-sync.sh to-vm, landing-sync.sh to-vm) → secrets + fenced redeploy on the VM → the VM's term $NEW/vm → proof on the VM's"
say "own address → DNS (record epoch=$NEW;site=vm, then the addresses; zone TTL up to 10 minutes). White's backend is OFF from step 1 until the end: the window is the dump, the redeploy and the DNS wait."
if [ "$MODE" = check ]; then say; say "check: every precondition holds. Nothing was changed."; exit 0; fi

say
read -r -p "Make the CLOUD VM the leader (epoch $NEW)? White stops taking writes NOW. Going back is a second switch. Type SWITCH-TO-VM to continue: " answer
[ "$answer" = SWITCH-TO-VM ] || { say "cancelled."; exit 1; }
mkdir "$LOCK_DIR" 2>/dev/null || die "another switch holds $LOCK_DIR — if none runs, remove it"
trap on_failure ERR
notify "🔶 Переключение на VM началось (эпоха $NEW): дом перестаёт принимать записи.

ЧТО СДЕЛАТЬ: ничего — не закрывайте терминал, где идёт switch-to-vm.sh, и дождитесь следующего сообщения (✅ или 🔴). Сайт на несколько минут может быть недоступен."

say "== 1. white is fenced for good (label first, then the backend)"
STAGE=1
white_ssh 'docker node update --label-add leader-site=vm "$(docker info --format "{{.Swarm.NodeID}}")" >/dev/null && echo labelled' | grep -q labelled
white_ssh 'docker service scale bridge_backend=0 >/dev/null && echo scaled' | grep -q scaled
note "white's backend is scaled to 0 (it was ${WHITE_REPLICAS}); the node carries leader-site=vm"

say "== 2. the final data"
STAGE=2
PUBLIC_SITE_CHECK=skip "$REFRESH_VM_DB"
"$UPLOADS_SYNC" to-vm
# the promo landing (a volume): a failure here does not stop the switch — the public page is served by home Caddy from white's volume and stays as it is; the final report says so
if "$LANDING_SYNC" to-vm; then note "the promo landing volume is on the VM (the live page is the same)"; else LANDING_OK=no; note "WARNING: the promo landing volume was NOT copied to the VM (see above) — the public page is unaffected; the VM's copy is only a mirror"; fi

say "== 3. the secrets, then the stack — still fenced"
STAGE=3
connect_all || true
tar -C "$CLOUD_DIR" -c deploy-cloud.sh bridge-cloud.yml bridge-pg.sh 2>/dev/null | vm_ssh_in "sudo install -d -m 755 $LIB && sudo tar -x -C $LIB 2>/dev/null; sudo chmod 755 $LIB/*.sh"
carry_pattern="^($(printf '%s' "$CARRY" | tr ' ' '|'))="
white_ssh "grep -E '$carry_pattern.' ~/.pipe/bridge.env" | vm_ssh_in "sudo $LIB/deploy-cloud.sh load-secrets"
printf 'true\n' | vm_ssh_in "sudo $LIB/deploy-cloud.sh set TELEGRAM_POLLING" >/dev/null
vm_ssh_in 'sudo bash -s' <<REMOTE
# REDEPLOY
set -e
b="\$(docker service inspect bridge_backend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}')"
f="\$(docker service inspect bridge_frontend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}')"
IMAGE_BACKEND="\$b" IMAGE_FRONTEND="\$f" $LIB/deploy-cloud.sh up
ok=0
for i in \$(seq 1 60); do
  [ "\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3300/api/v1/health)" = 200 ] && [ "\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3300/api/v1/health/leader)" = 503 ] && { ok=1; break; }
  sleep 3
done
[ "\$ok" = 1 ] || { echo "the redeployed backend did not become «healthy and fenced» in 180 s" >&2; exit 1; }
echo "the redeployed backend is healthy and still fenced (health 200, leader 503)"
REMOTE

say "== 4. the VM's term $NEW — the VM leads"
STAGE=4
connect_all || true
vm_ssh "sudo $LIB/bridge-pg.sh own-term set vm $NEW" | grep -q "^$NEW|vm$"
note "the VM's own term is $NEW/vm; its backend reads it within 15 s"
ok=0; waited=0
while [ "$waited" -lt "$LEADER_WAIT_SECONDS" ]; do
  if vm_ssh "[ \"\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3300/api/v1/health/leader)\" = 200 ]" 2>/dev/null; then ok=1; break; fi
  nap 5; waited=$((waited + 5))
done
[ "$ok" = 1 ] || { say "the VM's backend did not report «leader» (200) within ${LEADER_WAIT_SECONDS}s" >&2; false; }
note "the VM's backend reports leader (200) on its own port"
smoke_on_vm_address

say "== 5. DNS — the record first, then the addresses (no automatic way back from here)"
STAGE=5
connect_all || true
white_ssh "cd ~/pipe-dns && WAIT_SECS=600 ./flip.sh vm --epoch $NEW --apply"
trap - ERR
notify "✅ Лидер — облачная VM (эпоха $NEW). Дом остановлен (leader-site=vm).

ЧТО СДЕЛАТЬ: 1) через ~10 минут (DNS доходит до всех) откройте https://bridge.ntlstl.dev и войдите; 2) проверьте бота: /status; 3) на домашних платах приложение НЕ запускайте — они запасные."

say "== the public name"
waited=0; seen=no
while [ "$waited" -lt "$PUBLIC_WAIT_SECONDS" ]; do
  h="$(curl -s -D - -o /dev/null --max-time 10 "$PUBLIC_URL" 2>/dev/null | tr -d '\r' | sed -n 's/^[Xx]-[Pp]ipe-[Ss]ite: *//p' | head -1 || true)"
  [ "$h" = vm ] && { seen=yes; break; }
  nap 15; waited=$((waited + 15))
done
if [ "$seen" = yes ]; then note "the public name is answered by the VM (X-Pipe-Site: vm)"; else note "the public name is not yet answered by the VM from here (resolver caches, up to the zone TTL) — check again in a few minutes: curl -sI $PUBLIC_URL"; fi
"$CLOUD_PG" status || say "   (the replica check above did not pass — see it before relying on red)"
if [ "$LEADER_BACKUP" = yes ]; then
  say "== the backups follow the leader (a fresh dump of the VM's live database, red pulls it, the canonical copy switches)"
  if vm_ssh 'sudo systemctl start pipe-backup.service' 2>/dev/null \
     && red_ssh 'sudo systemctl start pipe-backup-vm-pull.service && sudo /usr/local/lib/pipe-backup/backup-follow.sh vm --now' 2>/dev/null; then note "red's canonical backup copy now comes from the VM"
  else say "!! the backup chain did not switch by itself — do it by hand: infra/bridge-cloud/cloud-backup.sh now && infra/bridge-cloud/cloud-backup.sh follow vm (until then red's canonical copy is WHITE's, stale)"; fi
fi
rmdir "$LOCK_DIR" 2>/dev/null || true

say
say "DONE: the cloud VM leads (epoch $NEW); white's backend is off and its node is labelled leader-site=vm (its deploy and autodeploy now refuse to start a stack). Left to do — none of it is done here:"
say "  1. Open the site, sign in, run a task; send /status to the Telegram bot (it must answer from the VM: the bridge's own tunnel needs the VM's address allowed on the VPN servers)."
if [ "$LEADER_BACKUP" = yes ]; then say "  2. Backups: the VM dumps its (live) database daily at 03:00 and red's canonical copy follows it. White's own dump is of a STALE database now: ignore it (or stop pipe-backup.timer on white)."
else say "  2. Backups: white's 03:00 dump now dumps a STALE database and the leader's dump is NOT set up — only the replica on red protects the data until cloud-backup.sh install/red-install/authorize + follow vm are done."; fi
say "  3. red follows the VM (stack bridgevm). Its old replica of white (bridgesb) is stale: stop it and its lag alerts."
if [ "$LANDING_OK" = yes ]; then say "  4. The promo landing: the VM has a copy of the volume. LANDING_HOST stays at home (flip.sh moves only bridge / api.bridge), so a page published in the UI while the VM leads reaches the public page only when you switch back (switch-to-pi.sh copies it). Counter hits (/_s/hit) go to the home backend, which is OFF while the VM leads: they are lost until then."
else say "  4. The promo landing volume was NOT copied (warning above): run infra/bridge-cloud/landing-sync.sh to-vm by hand if you want the VM to hold it. The public page is unaffected (home Caddy); counter hits (/_s/hit) are lost while white's backend is off."; fi
say "     The lag tile (Cloud) and the Telegram alerts for the VM as leader exist (infra/bridge-cloud/cloud-monitor.sh, vm-agent-config.sh; blue's primary-watch follows the leader)."
say "  5. Do NOT remove the leader-site label from white while the VM leads. Going back is a switch the other way (higher epoch): infra/failover/switch-to-pi.sh check / switch (it removes the label itself)."
