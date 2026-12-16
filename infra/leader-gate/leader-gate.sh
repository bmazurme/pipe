#!/usr/bin/env bash
#
# pipe-leader-gate (R8, CLOUD-FIRST-PLAN §5.3): before the bridge stack starts on a site, read the authoritative TXT record
# `_leader.ntlstl.dev` (`epoch=N;site=pi;ts=…`). If it names ANOTHER site as the leader, the stack must not start — a machine that
# came back after a failure would otherwise run a second backend on a second writable database (split-brain). Failback is a
# procedure: the record is set back to this site first, then the stack is started by hand.
#
#   leader-gate.sh            exit 0 = start allowed, 3 = another site leads (do NOT start), 4 = could not read and STRICT=1
#
# Environment (usually /etc/pipe-leader-gate.env):
#   SITE_ID           this site's name (vm | pi)               — required
#   LEADER_TXT_NAME   the record            default _leader.ntlstl.dev
#   LEADER_DNS_SERVERS  name servers to ask  default "ns1.reg.ru ns2.reg.ru"  (the zone's own, never a caching resolver)
#   LEADER_GATE_STRICT  1 = refuse when no server answered (default 0: allow, with a warning — a DNS outage must not
#                       keep a healthy site down; the backend fences itself later from the same record)
set -uo pipefail

SITE_ID="${SITE_ID:-}"
NAME="${LEADER_TXT_NAME:-_leader.ntlstl.dev}"
SERVERS="${LEADER_DNS_SERVERS:-ns1.reg.ru ns2.reg.ru}"
STRICT="${LEADER_GATE_STRICT:-0}"
log() { echo "pipe-leader-gate: $*"; }

[ -n "$SITE_ID" ] || { log "SITE_ID is not set"; exit 2; }

answered=0
best_epoch=-1
best_site=""

for server in $SERVERS; do
  out="$(dig +short +time=3 +tries=1 TXT "$NAME" "@$server" 2>/dev/null)" || continue
  # dig prints nothing for «no such record» and for a dead server alike; a live answer carries at least the status line, so ask again with it.
  if ! dig +time=3 +tries=1 TXT "$NAME" "@$server" 2>/dev/null | grep -q 'status: '; then continue; fi
  answered=1

  while IFS= read -r line; do
    text="${line//\"/}"
    epoch="$(sed -n 's/.*epoch=\([0-9][0-9]*\).*/\1/p' <<<"$text")"
    site="$(sed -n 's/.*site=\([A-Za-z0-9_-][A-Za-z0-9_-]*\).*/\1/p' <<<"$text")"
    [ -n "$epoch" ] && [ -n "$site" ] || continue
    if [ "$epoch" -gt "$best_epoch" ]; then best_epoch="$epoch"; best_site="$site"; fi
  done <<<"$out"

  break
done

if [ "$answered" -eq 0 ]; then
  if [ "$STRICT" = "1" ]; then log "no name server answered and LEADER_GATE_STRICT=1: not starting"; exit 4; fi
  log "WARNING: no name server answered; starting (the backend fences itself from the same record once DNS is back)"
  exit 0
fi

if [ "$best_epoch" -lt 0 ]; then
  log "no leader record yet: starting"
  exit 0
fi

if [ "$best_site" != "$SITE_ID" ]; then
  log "the record says site=$best_site epoch=$best_epoch leads, this is $SITE_ID: NOT starting. Fail back by the procedure (docs/failover-drill.md) first."
  exit 3
fi

log "the record says this site leads (epoch $best_epoch): starting"
exit 0
