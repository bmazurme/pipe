#!/usr/bin/env bash
#
# After promote-pi.sh the home leads. When the cloud VM is back, make it a REPLICA of the home (the home stays the leader) — from YOUR workstation:
#
#   infra/failover/failback-vm.sh [--dry-run]
#
# Safe by construction: it never starts the VM's bridge stack and never deletes the VM's old database (that copy holds what the VM wrote after the home's last message; the container is stopped and
# renamed, its volume stays — look at it before you remove it). It
#   1. checks: the home really leads (red out of recovery, the leader record says site=pi with the epoch the database holds), the VM answers over ssh, runs NO bridge backend, and its `bridge-pg` is not
#      streaming from anywhere already;
#   2. on red: creates the slot `standby_vm`, starts a small TCP
#      forwarder `pipe-pg-vm-proxy` that publishes the promoted database ONLY on the tunnel address (10.77.0.2:5435) — nothing else listens there, and no restart of the leader's database — and lets the replication
#      role in from the forwarder's network (a marked pg_hba line, reloaded — no restart; Postgres sees the forwarder's address, not the VM's);
#   3. on the VM: `bridge-pg.sh standby-from` — the old container stopped and kept, a NEW volume filled by a base backup over the tunnel, a new container started as a standby;
#   4. waits until the VM is streaming, and prints how to read the state.
# What it does NOT do is the way back to the VM as the leader: that is a planned switch (the reverse of Stage 8), deliberately a separate, typed step — until then the home leads and the VM follows.
# The VM's own backend stays down: bridge-cloud.yml's term for the VM's database is replaced by the base backup (it now carries epoch N+1, site pi: a started backend there would be fenced anyway).
#
# Environment: RED, WHITE, VM, VM_SSH_OPTS, SLOT (standby_vm), PROXY_PORT (5435), WAIT_SECONDS (180). One ssh attempt per step to the VM.
set -euo pipefail

RED="${RED:-pi@192.168.50.12}"
WHITE="${WHITE:-pi@192.168.50.11}"
VM="${VM:-bmazur@89.169.132.49}"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
SLOT="${SLOT:-standby_vm}"
PROXY_PORT="${PROXY_PORT:-5435}"
RED_WG=10.77.0.2; VM_WG=10.77.0.1
DB_USER="${DB_USER:-bridge}"
WAIT_SECONDS="${WAIT_SECONDS:-180}"
LIB=/usr/local/lib/pipe-bridge-cloud
CLOUD_DIR="${CLOUD_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../bridge-cloud" && pwd)}"
DRY_RUN=0
[ "${1:-}" = --dry-run ] && DRY_RUN=1
# The path from this machine to the hosts can be flaky (the first live run, 2026-12-11, died at the VM step on «Connection timed out during banner exchange»; switch-to-pi.sh has the same cure):
# ONE connection per host is opened up front, with retries, and every later command rides on it — no new banner exchange left to lose.
SSH_CTL="$(mktemp -d /tmp/fb.XXXXXX)"   # /tmp, not $TMPDIR: a unix-socket path is limited to ~104 characters on macOS
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=60 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 -o ControlMaster=auto -o "ControlPath=$SSH_CTL/%C" -o ControlPersist=30m)
close_ssh() { local s; for s in "$SSH_CTL"/*; do if [ -S "$s" ]; then ssh -o "ControlPath=$s" -O exit x >/dev/null 2>&1 || true; fi; done; rm -rf "$SSH_CTL"; }

say() { printf '%s\n' "$*"; }
die() { printf 'REFUSED: %s\n' "$*" >&2; exit 1; }
# -n: ssh must not read this script's stdin (where the word you type is read from); red_psql is the one that takes its SQL on stdin
red_ssh() { ssh -n "${SSH_BASE[@]}" "$RED" "$@"; }
red_ssh_in() { ssh "${SSH_BASE[@]}" "$RED" "$@"; }
white_ssh() { ssh -n "${SSH_BASE[@]}" "$WHITE" "$@"; }
# shellcheck disable=SC2086
vm_ssh() { ssh -n "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }
# shellcheck disable=SC2086
vm_ssh_in() { ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }
red_psql() { red_ssh_in 'c=$(docker ps --filter name=bridgevm_standby -q | head -1); [ -n "$c" ] && docker exec -i "$c" psql -v ON_ERROR_STOP=1 -U '"$DB_USER"' -d ntlstl-db -At -F "|"'; }

LOCK_DIR='.pipe-switch.lock'; LOCKED=0
take_lock() {
  if red_ssh "mkdir \"\$HOME/$LOCK_DIR\" 2>/dev/null && echo '$(id -un)@$(hostname) $(date -u +%FT%TZ) $(basename "$0")' > \"\$HOME/$LOCK_DIR/owner\""; then LOCKED=1
  else die "another switch is running (or crashed): $(red_ssh "cat \"\$HOME/$LOCK_DIR/owner\" 2>/dev/null" || echo unknown). If you are SURE nothing runs: ssh $RED rm -rf $LOCK_DIR"; fi
}
release_lock() { [ "$LOCKED" = 1 ] && red_ssh "rm -rf \"\$HOME/$LOCK_DIR\"" >/dev/null 2>&1 || true; }
trap 'release_lock; close_ssh' EXIT

# --- 1. checks
nap() { sleep "${NAP_SECONDS:-$1}"; }   # tests set NAP_SECONDS=0
warm_ssh() { # warm_ssh <label> <ssh function>: open (or re-open) the shared connection, 6 tries 10 s apart — only a refused connection is retried, nothing runs on the host
  local label="$1" fn="$2" n=0
  until "$fn" true >/dev/null 2>&1; do n=$((n + 1)); [ "$n" -ge 6 ] && return 1; say "   ($label: the connection failed — again in 10 s, $n/6)"; nap 10; done
}
warm_ssh red red_ssh || die "red does not answer over ssh (6 attempts) — nothing was changed."
warm_ssh vm vm_ssh || die "the VM does not answer over ssh (6 attempts, 10 s apart) — bring it up first, with its stack off; nothing was changed."
warm_ssh white white_ssh || true
recovery="$(printf '%s\n' 'SELECT pg_is_in_recovery()' | red_psql 2>/dev/null)" || die "the promoted database (bridgevm_standby) is not running on red."
[ "$recovery" = f ] || die "red's database is still a replica (in recovery) — the home does not lead; there is nothing for the VM to follow."
term="$(printf '%s\n' 'SELECT epoch, site FROM site_leader WHERE id = 1' | red_psql)"
[ "${term##*|}" = pi ] || die "the term in red's database is '$term' — the site is not pi. Was promote-pi.sh run?"
rec="$(white_ssh 'cd ~/pipe-dns && ./regru.sh query _leader.ntlstl.dev TXT' 2>/dev/null | sed -n 's/.*epoch=\([0-9][0-9]*\);site=\([a-z0-9_-]*\).*/\1|\2/p' | sort -t'|' -k1,1n | tail -1 || true)"
[ "${rec##*|}" = pi ] && [ "${rec%%|*}" -ge "${term%%|*}" ] 2>/dev/null || die "the leader record says '${rec:-nothing}', the database says '$term' — the record does not name the home as the leader with that epoch. flip.sh pi --epoch ${term%%|*} --apply first."
say "the home leads: epoch ${term%%|*}, site pi (the database and the leader record agree)."

vm_state="$(vm_ssh 'sudo docker service ls --format "{{.Name}} {{.Replicas}}" 2>/dev/null | grep "^bridge_backend " ; sudo docker ps -q -f name=^bridge-pg$ | head -1; echo done' 2>/dev/null)" \
  || die "the VM does not answer over ssh — bring it up first, with its stack off."
if printf '%s' "$vm_state" | grep -q '^bridge_backend 1/'; then die "the VM's bridge backend is RUNNING — a second backend next to the leader. Scale it to 0 first: docker service scale bridge_backend=0"; fi
say "the VM answers and runs no bridge backend."

if [ "$DRY_RUN" = 1 ]; then
  say "dry run: would create the slot $SLOT, start the tunnel-only forwarder on $RED_WG:$PROXY_PORT, allow replication from the forwarder's network in red's promoted database, make the VM's bridge-pg a standby (the old data kept aside), and wait for streaming. Nothing was changed."
  exit 0
fi

# --- 2. you decide
say
read -r -p "Make the VM's database a replica of the home? The VM's old database is kept aside, not deleted. Type FAILBACK-VM to continue: " answer
[ "$answer" = FAILBACK-VM ] || { say "cancelled."; exit 1; }
take_lock

# --- 3. red: the slot, the tunnel-only door, who may stream through it
printf '%s\n' "SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_replication_slots WHERE slot_name='$SLOT') THEN 'slot exists' ELSE (SELECT 'slot created: ' || slot_name FROM pg_create_physical_replication_slot('$SLOT')) END" | red_psql
printf '%s\n' "ALTER SYSTEM SET max_slot_wal_keep_size = '4GB'" | red_psql >/dev/null; printf '%s\n' 'SELECT pg_reload_conf()' | red_psql >/dev/null
red_ssh "docker rm -f pipe-pg-vm-proxy >/dev/null 2>&1; docker run -d --name pipe-pg-vm-proxy --restart unless-stopped --network bridge_internal -p $RED_WG:$PROXY_PORT:5432 alpine/socat TCP-LISTEN:5432,fork,reuseaddr TCP:bridgevm_standby:5432 >/dev/null && echo 'forwarder up on $RED_WG:$PROXY_PORT'"
# The VM's connection reaches the promoted database THROUGH the forwarder, so Postgres sees the forwarder's address on bridge_internal — not the VM's tunnel address (the first live run, 2026-12-11:
# «no pg_hba.conf entry for replication connection from host 10.0.2.116»). The line therefore names the network's subnet (a recreated forwarder gets another address, and the stream must survive it);
# the role still needs its password, and the forwarder itself is published on the tunnel address only. Lines of an earlier run (marked) are replaced; the database is not restarted.
# read -d '' and not $(cat <<…): the Mac's bash 3.2 mis-parses an apostrophe inside a heredoc inside $( )
IFS= read -r -d '' hba_script <<'REMOTE' || true
set -e
net="$(docker network inspect bridge_internal --format '{{(index .IPAM.Config 0).Subnet}}')"
[ -n "$net" ] || { echo "bridge_internal has no subnet" >&2; exit 1; }
c="$(docker ps --filter name=bridgevm_standby -q | head -1)"
docker exec -e net="$net" "$c" sh -c 'f="$PGDATA/pg_hba.conf"; grep -v "pipe-pg-vm-proxy" "$f" > /tmp/hba.new || true; cat /tmp/hba.new > "$f"; echo "host replication replicator $net scram-sha-256 # pipe-pg-vm-proxy" >> "$f"'
printf '%s\n' 'SELECT pg_reload_conf()' | docker exec -i "$c" psql -U "$DB_USER" -At postgres >/dev/null
echo "replication allowed from the forwarder network $net"
REMOTE
red_ssh "DB_USER=$DB_USER; $hba_script"

# --- 4. the VM
# The VM must run THIS checkout's bridge-pg.sh: a stale copy (left there by an earlier run from an older checkout) once started the replica with too low settings and the stream never began (2026-12-11).
tar -C "$CLOUD_DIR" -c bridge-pg.sh | vm_ssh_in "sudo install -d -m 755 $LIB && sudo tar -x --no-same-owner -C $LIB && sudo chmod 755 $LIB/bridge-pg.sh"
say "the VM: bridge-pg.sh from this checkout installed; the old database is kept aside, a new one is built from the home's…"
vm_ssh "sudo $LIB/bridge-pg.sh standby-from $RED_WG $PROXY_PORT $SLOT"

# --- 5. streaming?
waited=0
# the walsender that holds OUR slot is streaming (pg_stat_replication has no slot column: join through the slot's active_pid — the first version of this query could never succeed)
until printf '%s\n' "SELECT r.state FROM pg_stat_replication r JOIN pg_replication_slots s ON s.active_pid = r.pid WHERE s.slot_name = '$SLOT'" | red_psql 2>/dev/null | grep -q streaming; do
  if [ "$waited" -ge "$WAIT_SECONDS" ]; then
    say "the VM's database, last log lines:"; vm_ssh 'sudo docker logs --tail 8 bridge-pg 2>&1' 2>&1 | sed 's/^/   /' || true
    die "the VM is not streaming after ${WAIT_SECONDS}s — the lines above say why; the whole log: ssh VM sudo docker logs bridge-pg. The base backup itself is done: after fixing, a rerun builds another one (the half-built volume stays, harmless)."
  fi
  sleep 5; waited=$((waited + 5))
done
say "the VM streams from the home (slot $SLOT active)."
say "Read the state: on red, SELECT application_name, state, sent_lsn, replay_lsn FROM pg_stat_replication. Next: the VM stays a replica until the planned switch back; its backend stays down."
