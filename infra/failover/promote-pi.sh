#!/usr/bin/env bash
#
# The cloud VM is gone — the home takes the lead (CLOUD-FIRST-PLAN §5.2, stage A: from YOUR workstation, with your age key, after YOU type the word):
#
#   AGE_IDENTITY=~/Documents/pipe-backup-key.txt infra/failover/promote-pi.sh [--dry-run]
#
# It is the direction VM → home, for when the VM (layer 1) leads and dies. (The home's own failover, white → red, is failover.sh and does not change.) What it will not do, by construction:
#   - it REFUSES while the VM answers on EITHER of two independent paths — the public name (the leader endpoint, `X-Pipe-Site`) and the private one (the WireGuard tunnel's handshake and ssh):
#     a promoted replica next to a living leader is two diverging databases, the one thing worse than an outage. `I_KNOW_VM_IS_ALIVE=yes` is the only way past, for a planned switch you
#     have prepared by switching the VM's stack off yourself;
#   - it refuses when the replica's data is older than MAX_RPO_SECONDS (900 = the plan's 15 minutes) unless ACCEPT_RPO_LOSS=yes — losing more than that is a decision, not a default;
#   - it needs the secrets and a confirmation: by default your age private key (the secrets on red are stored encrypted, prepare-red.sh) and the word PROMOTE-PI typed here.
#     Stage B (infra/monitor/promote-offer.sh on blue, no workstation): SECRETS_FROM=white copies white's own ~/.pipe/bridge.env to red (the file the home stack ran on — no new copy
#     of the secrets anywhere), and PROMOTE_CONFIRMED=PROMOTE-PI says you already confirmed (in Telegram or on GitHub), so nothing is read from the terminal.
# Then, in the order of §5.2: (fence the VM if it can still be reached) → promote the replica on red, write epoch N+1 / site pi, deploy the home stack on red against it, health check
# (`promote-pi-red.sh`, on red) → the leader record and the addresses in DNS (`flip.sh pi --epoch N+1`, on white: REG.API answers only there) → a message. N is the highest epoch seen anywhere
# (the replica's own term and the leader record): a new term is always higher than every old one.
# `--dry-run` runs every check and changes nothing.
#
# Environment: WHITE (pi@192.168.50.11), RED (pi@192.168.50.12), VM (bmazur@89.169.132.49), VM_SSH_OPTS («-i ~/.ssh/pipe_cloud_vm»), PUBLIC_URL, MAX_RPO_SECONDS, WG_STALE_SECONDS (180),
#              SECRETS_FROM (age | white, default age), AGE_IDENTITY (required with age), PROMOTE_CONFIRMED / PROMOTE_CONFIRMED_BY, I_KNOW_VM_IS_ALIVE, ACCEPT_RPO_LOSS.
#              One ssh attempt per step to the VM: it is expected not to answer. Without a key to the VM (blue has none) its ssh SERVER is still asked for its host key
#              (ssh-keyscan): an sshd that answers is a living VM.
set -euo pipefail

WHITE="${WHITE:-pi@192.168.50.11}"
RED="${RED:-pi@192.168.50.12}"
VM="${VM:-bmazur@89.169.132.49}"
# a systemd service (the watch on blue runs this through promote-offer.sh) has no HOME: `set -u` made the whole script die on «HOME: unbound variable» (found in the 2026-12-11 drill)
HOME="${HOME:-$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6 || true)}"; HOME="${HOME:-/root}"; export HOME
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
PUBLIC_URL="${PUBLIC_URL:-https://api.bridge.ntlstl.dev/api/v1/health/leader}"
MAX_RPO_SECONDS="${MAX_RPO_SECONDS:-900}"
WG_STALE_SECONDS="${WG_STALE_SECONDS:-180}"
DB_USER="${DB_USER:-bridge}"
SECRETS_FROM="${SECRETS_FROM:-age}"
DRY_RUN=0
[ "${1:-}" = --dry-run ] && DRY_RUN=1
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=8)

say() { printf '%s\n' "$*"; }
die() { printf 'REFUSED: %s\n' "$*" >&2; exit 1; }
# -n: ssh must not read this script's stdin — where the word you type is read from. The *_in variants are for commands that are given their input through a pipe.
red_ssh() { ssh -n "${SSH_BASE[@]}" "$RED" "$@"; }
red_ssh_in() { ssh "${SSH_BASE[@]}" "$RED" "$@"; }
white_ssh() { ssh -n "${SSH_BASE[@]}" "$WHITE" "$@"; }
# shellcheck disable=SC2086
vm_ssh() { ssh -n "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }
# No login needed: does the VM's ssh server hand out its host key? Two tries — one lost packet must not make a living VM look dead.
vm_sshd_answers() { local _try; for _try in 1 2; do ssh-keyscan -T 6 "${VM#*@}" 2>/dev/null | grep -q . && return 0; done; return 1; }

# --- 0. what is needed here
case "$SECRETS_FROM" in
  age)
    [ -n "${AGE_IDENTITY:-}" ] && [ -r "${AGE_IDENTITY:-}" ] || die "AGE_IDENTITY (your private age key file) is required — the secrets on red are encrypted to it (or SECRETS_FROM=white)"
    command -v age >/dev/null || die "age is not installed here (brew install age)" ;;
  white) ;;
  *) die "SECRETS_FROM must be age or white, not «${SECRETS_FROM}»" ;;
esac
red_ssh true >/dev/null 2>&1 || die "red does not answer over ssh — nothing to promote."
white_ssh true >/dev/null 2>&1 || die "white does not answer over ssh — the DNS step runs there (REG.API answers only from the home address)."
if [ "$SECRETS_FROM" = white ]; then
  white_ssh 'grep -q "^JWT_SECRET=." ~/.pipe/bridge.env && grep -q "^CREDENTIALS_ENC_KEY=." ~/.pipe/bridge.env' \
    || die "white has no usable ~/.pipe/bridge.env (JWT_SECRET, CREDENTIALS_ENC_KEY) — use your age key instead (SECRETS_FROM=age)."
fi

# --- 1. is the VM really gone? two independent paths, both must be silent
if [ "${I_KNOW_VM_IS_ALIVE:-}" != yes ]; then
  alive=()
  hdr="$(curl -s -D - -o /dev/null --max-time 10 "$PUBLIC_URL" 2>/dev/null || true)"
  if printf '%s' "$hdr" | grep -qi '^x-pipe-site: vm'; then alive+=("the public name answers and names the VM as the site (X-Pipe-Site: vm)"); fi
  hs="$(red_ssh 'sudo wg show wg0 latest-handshakes 2>/dev/null' | awk '{print $2}' | head -1 || true)"
  now="$(red_ssh 'date +%s' 2>/dev/null || date +%s)"
  if [ -n "${hs:-}" ] && [ "$hs" != 0 ] && [ $(( now - hs )) -le "$WG_STALE_SECONDS" ]; then alive+=("the WireGuard tunnel completed a handshake $(( now - hs ))s ago"); fi
  if vm_ssh true >/dev/null 2>&1; then alive+=("the VM answers over ssh")
  elif vm_sshd_answers; then alive+=("the VM's ssh server answers (ssh-keyscan got its host key)"); fi
  if [ ${#alive[@]} -gt 0 ]; then
    printf 'REFUSED: the VM is not gone:\n' >&2; for a in "${alive[@]}"; do printf '  - %s\n' "$a" >&2; done
    printf 'If it is up, fix IT — do not promote next to a living leader. (A planned switch? switch the VM stack off first, then I_KNOW_VM_IS_ALIVE=yes.)\n' >&2; exit 1
  fi
  say "the VM answers on none of the paths: public name, tunnel handshake, ssh."
else
  say "I_KNOW_VM_IS_ALIVE=yes — the VM is assumed to be switched off by you."
fi

# --- 2. the replica on red
state="$(printf '%s\n' "SELECT pg_is_in_recovery(), COALESCE(round(extract(epoch FROM now()-pg_last_xact_replay_timestamp())::numeric,0)::text,'n/a'), COALESCE((SELECT status FROM pg_stat_wal_receiver LIMIT 1),'none')" \
  | red_ssh_in 'c=$(docker ps --filter name=bridgevm_standby -q | head -1); [ -n "$c" ] && docker exec -i "$c" psql -U '"$DB_USER"' -At -F "|" postgres' 2>/dev/null)" \
  || die "the replica of the VM's database (bridgevm_standby) is not running on red."
IFS='|' read -r in_recovery behind receiver <<<"$state"
if [ "$in_recovery" = t ]; then
  say "the replica on red is a standby; its last replayed transaction is ${behind}s old; the WAL receiver says «${receiver}» (the data you can lose is that, plus whatever the VM wrote after its last message)."
  if [ "$behind" != "n/a" ] && [ "$behind" -gt "$MAX_RPO_SECONDS" ] && [ "${ACCEPT_RPO_LOSS:-}" != yes ]; then
    die "the replica is ${behind}s behind — more than MAX_RPO_SECONDS (${MAX_RPO_SECONDS}s = the plan's 15 minutes). Losing that much is your decision: ACCEPT_RPO_LOSS=yes."
  fi
else
  say "the replica on red is already a primary (an earlier run got that far) — the rest will continue."
fi
need_age=''; [ "$SECRETS_FROM" = age ] && need_age='test -s ~/.pipe/bridge.env.age && '
red_ssh "${need_age}test -x ~/bridge-pi/deploy.sh && test -x ~/failover/promote-pi-red.sh" \
  || die "red is not prepared (no encrypted secrets / stack scripts / promote-pi-red.sh) — run infra/failover/prepare-red.sh while the sites are up."

# --- 3. the new term: higher than every one seen
own="$(printf '%s\n' 'SELECT epoch FROM site_leader WHERE id = 1' | red_ssh_in 'c=$(docker ps --filter name=bridgevm_standby -q | head -1); docker exec -i "$c" psql -U '"$DB_USER"' -d ntlstl-db -At' 2>/dev/null | head -1 || true)"
rec="$(white_ssh 'cd ~/pipe-dns && ./regru.sh query _leader.ntlstl.dev TXT' 2>/dev/null | sed -n 's/.*epoch=\([0-9][0-9]*\).*/\1/p' | sort -n | tail -1 || true)"
highest=0
for v in "${own:-0}" "${rec:-0}"; do case "$v" in ''|*[!0-9]*) ;; *) [ "$v" -gt "$highest" ] && highest="$v";; esac; done
NEW=$(( highest + 1 ))
say "epochs seen: the replica's own term ${own:-none}, the leader record ${rec:-none}; the new term will be $NEW (site pi)."

if [ "$DRY_RUN" = 1 ]; then
  say "dry run: would fence the VM if it can be reached, put the secrets onto red (from: $SECRETS_FROM), run promote-pi-red.sh $NEW there, then flip.sh pi --epoch $NEW --apply on white. Nothing was changed."
  exit 0
fi

# --- 4. you decide (here, or beforehand in Telegram / on GitHub — promote-offer.sh passes that on)
if [ "${PROMOTE_CONFIRMED:-}" = PROMOTE-PI ]; then
  say "confirmed beforehand (${PROMOTE_CONFIRMED_BY:-PROMOTE_CONFIRMED}) — making the home the leader, epoch $NEW."
else
  say
  read -r -p "Make the HOME the leader (epoch $NEW)? The VM's database is not followed any more; going back is failback-vm.sh. Type PROMOTE-PI to continue: " answer
  [ "$answer" = PROMOTE-PI ] || { say "cancelled."; exit 1; }
fi

# --- 5. fence the VM, if there is still a way to it (the plan: scale its backend to 0; stopping the VM through the cloud API is not set up)
if vm_ssh 'sudo docker service scale bridge_backend=0 >/dev/null 2>&1; echo fenced' 2>/dev/null | grep -q fenced; then say "the VM's backend was scaled to 0 (fenced)."
else say "the VM could not be reached to fence it — it must not be started again before failback-vm.sh (pipe-leader-gate and the fence by epoch stop it, but do not rely on that)."; fi

# --- 6. the secrets → red, mode 600: red's encrypted copy decrypted here with YOUR key, or white's own file board to board through a pipe (never on disk here, never printed)
if [ "$SECRETS_FROM" = white ]; then
  white_ssh 'cat ~/.pipe/bridge.env' | red_ssh_in 'umask 077; cat > ~/.pipe/bridge.env'
else
  red_ssh 'cat ~/.pipe/bridge.env.age' | age -d -i "$AGE_IDENTITY" | red_ssh_in 'umask 077; cat > ~/.pipe/bridge.env'
fi
red_ssh 'grep -q "^JWT_SECRET=." ~/.pipe/bridge.env' || die "the secrets on red look empty — wrong key, or the copy is damaged."
say "secrets put onto red (from: $SECRETS_FROM)."

# --- 7. promote, new term, stack, health — on red
# shellcheck disable=SC2088
red_ssh "~/failover/promote-pi-red.sh $NEW"

# --- 8. DNS: the record first (the old leader is told to stop), then the addresses — on white
say "DNS: the leader record, then the addresses (flip.sh on white; it waits for both name servers)."
white_ssh "cd ~/pipe-dns && WAIT_SECS=600 ./flip.sh pi --epoch $NEW --apply"

say
say "DONE: the home leads, epoch $NEW. Left:"
say "  1. Check: curl https://api.bridge.ntlstl.dev/api/v1/health/leader   (the DNS change reaches resolvers within the zone TTL, 10 minutes)"
say "  2. When the VM is back: do NOT start its stack. infra/failover/README.md → «The VM comes back» (failback-vm.sh)."
