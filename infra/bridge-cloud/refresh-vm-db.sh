#!/usr/bin/env bash
#
# Refreshes the VM's copy of bridge's database from white, safely (CLOUD-FIRST-PLAN Stage 8 «before the switch», from a workstation):
#
#   refresh-vm-db.sh --dry-run     # every check, and what would happen; changes nothing anywhere
#   refresh-vm-db.sh               # the refresh
#
# What it does, in order — and where it stops:
#   1. REFUSES unless this really is a copy: the VM's database has its own term epoch 0 (a database that has led holds writes nobody else has — it is not refreshed), the public name is
#      answered by the HOME (`X-Pipe-Site: pi`, not the VM), and the replica on red is streaming with no big lag (the refresh reaches red through the WAL, so red must be following).
#   2. a fresh pg_dump of white (only read) is restored into a SEPARATE database `ntlstl-db_new` on the VM — the live copy is untouched while this runs (minutes), and a cut-off or damaged
#      dump, or one that is not a bridge database, leaves nothing behind (`bridge-pg.sh refresh-load`).
#   3. only then the swap, the one short step: the VM's backend is scaled to 0, the live database is renamed `ntlstl-db_prev_<time>` and the new one takes its name, the database's OWN TERM
#      is put back (white's term must not come with the data), the backend is scaled back to what it was — also when the swap failed (`bridge-pg.sh refresh-swap`, which rolls its renames back).
#      One previous copy is kept: this is the way back.
#   4. checks: the replica on red streams and catches up, `cloud-pg.sh compare --deep` (VM = red, content, not only counts), `cloud-stack.sh verify` (the backend is fenced and healthy).
# What it never does: touch white's data, DNS, the leader record, the worker container, or the VM's other services. One ssh session per step to each host, none repeated by this script.
# Run it again after a failure: before the swap nothing live was changed, and the swap rolls itself back.
#
# Environment: PUBLIC_SITE_CHECK=skip (only switch-to-vm.sh: white is already stopped), WHITE (pi@192.168.50.11), VM (bmazur@89.169.132.49), VM_SSH_OPTS («-i ~/.ssh/pipe_cloud_vm»), PUBLIC_URL, MAX_LAG_BYTES (1048576), LIB (/usr/local/lib/pipe-bridge-cloud).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WHITE="${WHITE:-pi@192.168.50.11}"
VM="${VM:-bmazur@89.169.132.49}"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
PUBLIC_URL="${PUBLIC_URL:-https://api.bridge.ntlstl.dev/api/v1/health/leader}"
MAX_LAG_BYTES="${MAX_LAG_BYTES:-1048576}"
LIB="${LIB:-/usr/local/lib/pipe-bridge-cloud}"
CLOUD_PG="${CLOUD_PG:-$HERE/cloud-pg.sh}"        # tests replace these two
CLOUD_STACK="${CLOUD_STACK:-$HERE/cloud-stack.sh}"
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=60)
DRY=0
case "${1:-}" in --dry-run) DRY=1;; '') ;; *) sed -n '3,6p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;; esac

say() { printf '%s\n' "$*"; }
die() { printf 'REFUSED: %s\n' "$*" >&2; exit 1; }
# shellcheck disable=SC2086
vm_ssh() { ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }
white_ssh() { ssh "${SSH_BASE[@]}" "$WHITE" "$@"; }

# ---- 1. the facts, in one session to the VM (read-only)
say "== the VM"
facts="$(vm_ssh 'sudo bash -s' <<REMOTE
# FACTS
term="\$(docker exec bridge-pg psql -p 5433 -U bridge -d ntlstl-db -Atq -F '|' -c 'select epoch, site from site_leader where id = 1' </dev/null 2>/dev/null)"
echo "term=\$term"
echo "backend_wanted=\$(docker service inspect bridge_backend --format '{{.Spec.Mode.Replicated.Replicas}}' 2>/dev/null)"
echo "replica=\$($LIB/bridge-pg.sh status 2>/dev/null | grep '^replica|' | head -1)"
echo "size=\$($LIB/bridge-pg.sh status 2>/dev/null | grep '^size|' | head -1)"
REMOTE
)" || die "the VM did not answer over ssh — nothing was changed (this script does not repeat the attempt; run it again)"
fact() { printf '%s\n' "$facts" | sed -n "s/^$1=//p" | head -1; }
term="$(fact term)"; wanted="$(fact backend_wanted)"; replica="$(fact replica)"
[ -n "$term" ] || die "cannot read the term of the VM's database (is bridge-pg running? bridge-pg.sh was not found or the database is down)"
epoch="${term%%|*}"; site="${term##*|}"
say "   the database's own term: epoch $epoch, site $site; the backend is wanted at ${wanted:-?}; $(fact size | tr '|' ' ')"
[ "$epoch" = 0 ] || die "the VM's database has its own term epoch $epoch (site $site): it has been, or is, the leader, and holds writes that exist nowhere else. It is not a copy any more — refreshing it would throw them away."

if [ "${PUBLIC_SITE_CHECK:-}" = skip ]; then
  # Only infra/failover/switch-to-vm.sh sets this: it has stopped white's backend itself (so the public name answers with no site header) and has checked the term and the record before.
  say "   the public-name check is skipped: the caller has stopped the home's backend itself (PUBLIC_SITE_CHECK=skip)"
else
hdr="$(curl -s -D - -o /dev/null --max-time 10 "$PUBLIC_URL" 2>/dev/null || true)"
case "$(printf '%s' "$hdr" | tr -d '\r' | sed -n 's/^[Xx]-[Pp]ipe-[Ss]ite: *//p' | head -1)" in
  pi) say "   the public name is answered by the home (X-Pipe-Site: pi)";;
  vm) die "the public name is answered by the VM (X-Pipe-Site: vm): the VM leads. Never refresh the leader's database.";;
  *) die "cannot tell who answers on $PUBLIC_URL (no X-Pipe-Site header) — refusing to guess who leads";;
esac
fi

rstate="$(printf '%s' "$replica" | cut -d'|' -f3)"; rlag="$(printf '%s' "$replica" | cut -d'|' -f4)"
[ "$rstate" = streaming ] || die "the replica on red is not streaming (state: ${rstate:-none}) — the refresh reaches red through the WAL; fix the replica first (cloud-pg.sh status / replica)"
[ "${rlag:-0}" -le "$MAX_LAG_BYTES" ] || die "the replica on red is $rlag bytes behind (limit $MAX_LAG_BYTES) — let it catch up first"
say "   the replica on red streams, lag ${rlag:-0} bytes"

say "== white"
white_ssh 'docker exec $(docker ps -q -f name=bridge_postgres | head -1) pg_isready -U bridge -d ntlstl-db' >/dev/null 2>&1 || die "white's database does not answer — there is nothing to copy from"
say "   white's database answers (it is only read)"

if [ "$DRY" = 1 ]; then
  say
  say "dry run: every check passed. A real run would: dump white into ntlstl-db_new on the VM; then scale the VM's backend to 0 (${wanted:-?} now), swap the names, put the term $epoch/$site back, scale it back;"
  say "keep the previous copy as ntlstl-db_prev_<time>; check the replica, compare VM and red (--deep) and run cloud-stack.sh verify. Nothing was changed."
  exit 0
fi

# ---- 2. the new bridge-pg.sh on the VM, then the staged copy
say "== bridge-pg.sh on the VM"
vm_ssh "sudo install -d -m 755 $LIB && sudo tee $LIB/bridge-pg.sh >/dev/null && sudo chmod 755 $LIB/bridge-pg.sh" < "$HERE/bridge-pg.sh" || die "could not install bridge-pg.sh on the VM — nothing was changed"
say "== a fresh dump of white → ntlstl-db_new on the VM (the live copy is not touched)"
white_ssh 'docker exec $(docker ps -q -f name=bridge_postgres | head -1) pg_dump -U bridge -Fc --no-owner --no-acl ntlstl-db' \
  | vm_ssh "sudo $LIB/bridge-pg.sh refresh-load" || die "the staged copy failed (white and the live copy on the VM were not changed): see above, then run this again"

# ---- 3. the swap: backend off, names swapped, term kept, backend back — also when the swap failed
say "== the swap (the VM's backend is stopped for a few seconds)"
vm_ssh 'sudo bash -s' <<REMOTE || die "the swap step reported a failure — see above. The live database is the one it was (the swap rolls its renames back); check the backend: sudo docker service ls"
# SWAP
trap '' HUP
n="\$(docker service inspect bridge_backend --format '{{.Spec.Mode.Replicated.Replicas}}' 2>/dev/null || echo 0)"
case "\$n" in ''|*[!0-9]*) n=0;; esac
[ "\$n" -gt 0 ] && docker service scale bridge_backend=0 >/dev/null
$LIB/bridge-pg.sh refresh-swap; rc=\$?
[ "\$n" -gt 0 ] && docker service scale bridge_backend=\$n >/dev/null
exit \$rc
REMOTE

# ---- 4. checks
say "== the replica and the content"
rc=0
"$CLOUD_PG" status || rc=1
"$CLOUD_PG" compare --deep || rc=1
if [ "${wanted:-0}" -gt 0 ] 2>/dev/null; then say "== the backend"; "$CLOUD_STACK" verify || rc=1; fi
say
if [ "$rc" = 0 ]; then say "done: the VM's copy of the database is fresh, its own term ($epoch/$site) is kept, the replica on red agrees with it. The previous copy stays on the VM as ntlstl-db_prev_<time> (the way back; drop it with: sudo docker exec bridge-pg dropdb -p 5433 -U bridge <name>)."
else echo "the refresh is done, but a check above failed — read it before relying on the copy. The previous copy is still on the VM (ntlstl-db_prev_<time>)." >&2; fi
exit $rc
