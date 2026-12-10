#!/usr/bin/env bash
#
# Is the replica still attached to the primary? Run on red (install-check.sh schedules it every 5 minutes):
#
#   ./check.sh            exit 1 and ALERT_CMD when the WAL receiver is not streaming, or the primary has been silent
#                         for more than MAX_SILENT_SECONDS (default 180). A node promoted on purpose (label failover=active, set
#                         by infra/failover) is not alerted about.
#
# Told once, not every 5 minutes: a problem is sent when it starts (or changes), then again every REMIND_HOURS (default 6) while it lasts,
# and «ok again» once it is over. The state is a small file in STATE_DIR (/var/lib/pipe-standby-check), one per CONTAINER_FILTER. Before
# this, a replica that was gone for good (the leader moved, the check stayed) queued the same line every 5 minutes for days.
#
# It asks the replica's WAL receiver, not the replay clock: the walsender sends keepalives every ~30 s, so
# last_msg_receipt_time stays fresh even when nobody writes — an idle database is not a broken replica.
set -euo pipefail

DB_USER="${DB_USER:-bridge}"
CONTAINER_FILTER="${CONTAINER_FILTER:-bridgesb_postgres-standby}"   # the test replica of the cloud VM's database is bridgevm_standby (infra/bridge-cloud)
MAX_SILENT_SECONDS="${MAX_SILENT_SECONDS:-180}"
REMIND_HOURS="${REMIND_HOURS:-6}"
STATE_DIR="${STATE_DIR:-/var/lib/pipe-standby-check}"
STATE_FILE="$STATE_DIR/state-${CONTAINER_FILTER//[^A-Za-z0-9_.-]/_}"
send() { if [ -n "${ALERT_CMD:-}" ]; then $ALERT_CMD "$1" || true; fi; }
now() { date +%s; }
# problem <kind> <text>: exit 1, telling the owner only when this kind of problem is new, or every REMIND_HOURS while it lasts
problem() {
  local kind="$1" text="$2" was="" since="" told=""
  echo "ALERT: $text" >&2
  [ -f "$STATE_FILE" ] && IFS='|' read -r was since told < "$STATE_FILE"
  if [ "$was" = "$kind" ] && [ -n "$told" ] && [ $(( $(now) - told )) -lt $(( REMIND_HOURS * 3600 )) ]; then
    echo "(already told $(( ($(now) - told) / 60 )) min ago — next reminder after ${REMIND_HOURS} h)" >&2; exit 1
  fi
  if [ "$was" = "$kind" ]; then send "$text (still, for $(( ($(now) - since) / 3600 )) h)"; else since="$(now)"; send "$text"; fi
  mkdir -p "$STATE_DIR" 2>/dev/null && printf '%s|%s|%s\n' "$kind" "$since" "$(now)" > "$STATE_FILE" 2>/dev/null || true
  exit 1
}
# fine: said once when a problem that had been told is over
fine() {
  local was="" since="" told=""
  if [ -f "$STATE_FILE" ] && IFS='|' read -r was since told < "$STATE_FILE" && [ -n "$was" ]; then
    send "standby ($CONTAINER_FILTER) is fine again: $1 (the problem lasted $(( ($(now) - since) / 60 )) min)"
  fi
  rm -f "$STATE_FILE" 2>/dev/null || true
  echo "ok: $1"
}

c="$(docker ps --filter "name=$CONTAINER_FILTER" -q | head -1)"
[ -n "$c" ] || problem missing "the standby container is not running ($CONTAINER_FILTER)"

out="$(docker exec "$c" psql -U "$DB_USER" -At -F '|' postgres -c "SELECT pg_is_in_recovery(), COALESCE((SELECT status FROM pg_stat_wal_receiver LIMIT 1),'none'), COALESCE((SELECT round(extract(epoch FROM now()-last_msg_receipt_time))::int FROM pg_stat_wal_receiver LIMIT 1),-1)" 2>&1)" \
  || problem query "cannot query the standby: $out"
IFS='|' read -r in_recovery status silent <<<"$out"

if [ "$in_recovery" != t ]; then
  # promoted ON PURPOSE (infra/failover labels the node failover=active): nothing to alert about
  if [ "$(docker node inspect self --format '{{index .Spec.Labels "failover"}}' 2>/dev/null || true)" = active ]; then
    fine "this node was promoted on purpose (failover=active)"; exit 0
  fi
  problem promoted "this node is NOT in recovery — it has been promoted (or is a primary)"
fi
[ "$status" = streaming ] || problem receiver "WAL receiver status is '$status', not streaming"
[ "$silent" -ge 0 ] && [ "$silent" -le "$MAX_SILENT_SECONDS" ] || problem silent "the primary has been silent for ${silent}s (limit ${MAX_SILENT_SECONDS}s)"
fine "streaming, last message from the primary ${silent}s ago"
