#!/usr/bin/env bash
#
# bridge's database on the cloud VM and its test replica on red, from a workstation (CLOUD-FIRST-PLAN Stage 4). The tunnel comes first: wg-link.sh.
#
#   cloud-pg.sh primary          # installs bridge-pg.sh on the VM, creates the container `bridge-pg`, the replication role and the slot (idempotent)
#   cloud-pg.sh load [--replace] # a fresh pg_dump of white's database streamed into bridge-pg on the VM (ssh → ssh, nothing stored on this machine); refuses a non-empty database without --replace
#   cloud-pg.sh replica          # REPLICATION_PASSWORD VM → red (unprinted), then vm-standby.sh on red: base backup over the tunnel, stack `bridgevm`
#   cloud-pg.sh compare [--deep] # exact row counts (--deep: an md5 over the content of every table, not just its size): VM against red (must be equal once the replica has caught up) and, for information, white against the VM
#   cloud-pg.sh status           # streaming? lag? slot? — exit 1 when the replica is not streaming or lags by more than MAX_LAG_BYTES (default 1 MB)
#
# WHITE STAYS THE PRIMARY. The copy on the VM is taken once (`load`) and then lives on its own; nothing here writes to white or to its replica on red (`bridgesb`).
# A fresh `load --replace` + a new `replica` is how the copy is refreshed before Stage 8.
# Targets: WHITE (pi@192.168.50.11), VM (bmazur@89.169.132.49, VM_SSH_OPTS «-i ~/.ssh/pipe_cloud_vm»), RED (pi@192.168.50.12).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WHITE="${WHITE:-pi@192.168.50.11}"
VM="${VM:-bmazur@89.169.132.49}"
RED="${RED:-pi@192.168.50.12}"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
WHITE_SSH_OPTS="${WHITE_SSH_OPTS:-}"
RED_SSH_OPTS="${RED_SSH_OPTS:-}"
MAX_LAG_BYTES="${MAX_LAG_BYTES:-1048576}"
RETRY_PAUSE="${RETRY_PAUSE:-10}"
LIB=/usr/local/lib/pipe-bridge-cloud
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=30)

die() { echo "$*" >&2; exit 1; }
vm_ssh() { # shellcheck disable=SC2086
  ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }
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
red_ssh() { # shellcheck disable=SC2086
  ssh "${SSH_BASE[@]}" $RED_SSH_OPTS "$RED" "$@"; }

counts_sql="select format('select %L::text || chr(124) || count(*) from %I', tablename, tablename) from pg_tables where schemaname = 'public' order by tablename \\gexec"
# --deep: not only how many rows but WHAT is in them — an md5 over every row's text, per table, ordered (the two sides read the same pages with different CPUs: x86-64 and aarch64)
deep_sql="select format('select %L::text || chr(124) || coalesce(md5(string_agg(t::text, chr(1) order by t::text)), %L) from %I t', tablename, 'empty', tablename) from pg_tables where schemaname = 'public' order by tablename \\gexec"
SQL_MODE="${SQL_MODE:-$counts_sql}"
counts_white() { printf '%s\n' "$SQL_MODE" | white_ssh 'docker exec -i $(docker ps -q -f name=bridge_postgres | head -1) psql -U bridge -d ntlstl-db -At'; }
counts_vm() { if [ "$SQL_MODE" = "$counts_sql" ]; then vm_retry "sudo $LIB/bridge-pg.sh counts"; else vm_retry "sudo $LIB/bridge-pg.sh counts --deep"; fi; }
counts_red() { printf '%s\n' "$SQL_MODE" | red_ssh 'docker exec -i $(docker ps -q -f name=bridgevm_standby | head -1) psql -U bridge -d ntlstl-db -At'; }

cmd_primary() {
  echo "== installing bridge-pg.sh on the VM"
  vm_retry_in "sudo install -d -m 755 $LIB && sudo tee $LIB/bridge-pg.sh >/dev/null && sudo chmod 755 $LIB/bridge-pg.sh" < "$HERE/bridge-pg.sh"
  echo "== bridge-pg"; vm_retry "sudo $LIB/bridge-pg.sh init"
  echo "== replication role and slot"; vm_retry "sudo $LIB/bridge-pg.sh replication"
}

cmd_load() {
  local flag="${1:-}"; case "$flag" in ''|--replace) ;; *) die "usage: $0 load [--replace]";; esac
  echo "== dumping white's database into bridge-pg on the VM (white is only read)"
  set -o pipefail
  white_ssh 'docker exec $(docker ps -q -f name=bridge_postgres | head -1) pg_dump -U bridge -Fc --no-owner --no-acl ntlstl-db' \
    | vm_ssh "sudo $LIB/bridge-pg.sh load $flag" || die "the load failed (nothing on white was changed); fix the reason above and run it again"
  echo "== counts on the VM"; counts_vm | wc -l | tr -d ' ' | sed 's/$/ tables/'
}

cmd_replica() {
  echo "== the replication password: VM → red (not shown)"
  vm_retry "sudo sed -n 's/^REPLICATION_PASSWORD=//p' /etc/pipe-bridge-pg.env" > /dev/null || die "cannot read the password on the VM — run primary first"
  vm_retry "sudo sed -n 's/^REPLICATION_PASSWORD=//p' /etc/pipe-bridge-pg.env" | red_ssh 'umask 077; mkdir -p ~/.pipe && { printf "REPLICATION_PASSWORD="; cat; } > ~/.pipe/vmstandby.env'
  echo "== vm-standby.sh on red"
  tar -C "$HERE" -c vm-standby.sh vm-standby.yml | red_ssh 'mkdir -p ~/bridge-cloud && tar -x -C ~/bridge-cloud'
  red_ssh 'bash ~/bridge-cloud/vm-standby.sh'
}

cmd_compare() {
  [ "${1:-}" != --deep ] || SQL_MODE="$deep_sql"
  local a b c rc=0
  a="$(mktemp)"; b="$(mktemp)"; c="$(mktemp)"; trap 'rm -f "$a" "$b" "$c"' RETURN
  counts_vm > "$a"; counts_red > "$b"; counts_white > "$c"
  [ -s "$a" ] && [ -s "$b" ] || die "the VM or red answered nothing — cannot compare"
  if diff -u --label VM --label red "$a" "$b"; then echo "VM and red: equal ($(wc -l < "$a" | tr -d ' ') tables)"; else rc=1; echo "VM and red DIFFER (the replica may still be catching up)" >&2; fi
  if diff -u --label white --label VM "$c" "$a" > /dev/null; then echo "white and the VM: equal"; else echo "white and the VM differ — expected when white has been written to since the copy was taken (the worker's heartbeat writes every ~10 s)"; fi
  return $rc
}

cmd_status() {
  local line state lag rec
  echo "VM (bridge-pg):"; vm_retry "sudo $LIB/bridge-pg.sh status" | sed 's/^/  /'
  line="$(vm_retry "sudo $LIB/bridge-pg.sh status" | grep '^replica|' | head -1 || true)"
  echo "red (bridgevm_standby):"
  rec="$(printf '%s\n' "select pg_is_in_recovery(), coalesce(round(extract(epoch from now()-pg_last_xact_replay_timestamp())::numeric,1)::text,'n/a')" | red_ssh 'c=$(docker ps -q -f name=bridgevm_standby | head -1); [ -n "$c" ] && docker exec -i "$c" psql -U bridge -d ntlstl-db -At -F "|"' || true)"
  echo "  in_recovery|seconds since the last replayed transaction: ${rec:-<not running>}"
  state="$(echo "$line" | cut -d'|' -f3)"; lag="$(echo "$line" | cut -d'|' -f4)"
  [ "$state" = streaming ] || { echo "NOT STREAMING" >&2; exit 1; }
  [ "${lag:-0}" -le "$MAX_LAG_BYTES" ] || { echo "LAG $lag bytes > $MAX_LAG_BYTES" >&2; exit 1; }
  echo "ok: streaming, lag ${lag} bytes"
}

case "${1:-}" in
  primary) cmd_primary;;
  load) shift; cmd_load "$@";;
  replica) cmd_replica;;
  compare) shift; cmd_compare "$@";;
  status) cmd_status;;
  *) sed -n '3,10p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac
