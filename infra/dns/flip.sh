#!/usr/bin/env bash
#
# Stage 9: move the public names to the site that now leads, and publish the new leader term. Run where REG.API answers (white).
#
#   flip.sh <vm|pi> --epoch N            # show what would change (nothing is written)
#   flip.sh <vm|pi> --epoch N --apply    # do it
#   flip.sh pi --epoch N --test --apply  # the same on the TEST names (flip-test / _leader-flip-test): the rehearsal, never the live names
#
# What it writes, in this order — the TXT first, so the old site is told to stop BEFORE traffic moves:
#   1. TXT  _leader  =  epoch=N;site=<site>;ts=<UTC>          (bridge reads it every 15 s from ns1/ns2.reg.ru and fences itself when it is not the leader)
#   2. A    bridge, api.bridge  →  the site's address         (VM 89.169.132.49, Pi 89.207.218.46)
# then waits until ns1 and ns2 both answer the new values (WAIT_SECS, 120).
#
# It does NOT fence the old site, promote a database or start a stack — that is what has to happen before it (docs/failover-drill.md: «the old site is
# fenced first, then the database is promoted, then the record is written»). The epoch is given by the caller (the one written into site_leader), never invented here.
#
# Guards: the new epoch must be higher than the highest one in the record now (the same epoch for the same site is accepted — a repeated run); the record
# must be readable from the name servers (an unreadable one means «cannot check the order», so it refuses; --force overrides both, an emergency only);
# the zone is saved to $DNS_BACKUP_DIR before anything is changed.
# Environment: SITE_IP_VM, SITE_IP_PI, BRIDGE_NAMES ("bridge api.bridge"), LEADER_NAME (_leader), WAIT_SECS, DNS_BACKUP_DIR (~/.local/state/pipe-dns), REGRU_SH (the client)
# Exit: 0 done · 1 a REG.API call failed (the zone may be half-changed: the backup file is named) · 2 usage · 3 refused by a guard · 5 written, but a name server does not show it yet
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REGRU="${REGRU_SH:-$HERE/regru.sh}"
SITE_IP_VM="${SITE_IP_VM:-89.169.132.49}"
SITE_IP_PI="${SITE_IP_PI:-89.207.218.46}"
BRIDGE_NAMES="${BRIDGE_NAMES:-bridge api.bridge}"
LEADER_NAME="${LEADER_NAME:-_leader}"
WAIT_SECS="${WAIT_SECS:-120}"
BACKUP_DIR="${DNS_BACKUP_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/pipe-dns}"

usage() { sed -n '3,9p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
SITE=""; EPOCH=""; APPLY=0; TEST=0; FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    vm|pi) SITE="$1";;
    --epoch) EPOCH="${2:-}"; shift;;
    --apply) APPLY=1;;
    --test) TEST=1;;
    --force) FORCE=1;;
    *) usage;;
  esac
  shift
done
[ -n "$SITE" ] || usage
case "$EPOCH" in ''|*[!0-9]*|0) echo "--epoch N is required: the term written into site_leader (a positive integer)" >&2; exit 2;; esac

if [ "$SITE" = vm ]; then IP="$SITE_IP_VM"; else IP="$SITE_IP_PI"; fi
if [ "$TEST" = 1 ]; then NAMES="flip-test"; LEADER="${LEADER_NAME}-flip-test"; else NAMES="$BRIDGE_NAMES"; LEADER="$LEADER_NAME"; fi
DOMAIN="${REGRU_DOMAIN:-ntlstl.dev}"
TS="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
RECORD="epoch=$EPOCH;site=$SITE;ts=$TS"

# --- guard: the highest term in the record now, read from the zone's own name servers
current=""; unreadable=0
if rows="$("$REGRU" query "$LEADER.$DOMAIN" TXT 2>/dev/null)"; then
  current="$(printf '%s\n' "$rows" | awk -F'\t' '{print $2}' | sed -n 's/.*epoch=\([0-9][0-9]*\).*/\1/p' | sort -n | tail -1)"
else
  unreadable=1
fi
if [ "$FORCE" = 0 ]; then
  if [ "$unreadable" = 1 ]; then
    echo "REFUSED: cannot read $LEADER.$DOMAIN from the name servers, so the order of terms cannot be checked (--force overrides)" >&2; exit 3
  fi
  if [ -n "$current" ] && [ "$EPOCH" -lt "$current" ]; then
    echo "REFUSED: epoch $EPOCH is lower than the one in the record now ($current) — terms only go up (--force overrides)" >&2; exit 3
  fi
  if [ -n "$current" ] && [ "$EPOCH" -eq "$current" ]; then
    same="$(printf '%s\n' "$rows" | awk -F'\t' '{print $2}' | grep -c "epoch=$EPOCH;site=$SITE;" || true)"
    [ "$same" -ge 1 ] || { echo "REFUSED: epoch $EPOCH is already taken by another site in the record — a new term needs a higher number (--force overrides)" >&2; exit 3; }
  fi
fi

echo "site:    $SITE ($IP)"
[ "$TEST" = 1 ] && echo "mode:    TEST names (the live bridge names are not touched)"
echo "record:  $LEADER.$DOMAIN  TXT  $RECORD    (the highest term there now: ${current:-none})"
for n in $NAMES; do echo "address: $n.$DOMAIN  A  → $IP"; done

if [ "$APPLY" = 0 ]; then
  echo "dry run — nothing was written. Add --apply to do it."
  exit 0
fi

mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
BACKUP="$BACKUP_DIR/zone-$(date -u +%Y%m%dT%H%M%SZ).json"
"$REGRU" backup "$BACKUP" || { echo "could not save the zone first — nothing was changed" >&2; exit 1; }

START="$(date +%s)"
fail() { echo "FAILED: $1 — the zone may be half-changed; the copy from before is $BACKUP (the panel at reg.ru fixes it by hand)" >&2; exit 1; }
"$REGRU" set-txt "$LEADER" "$RECORD" || fail "writing the leader record"
for n in $NAMES; do "$REGRU" set-a "$n" "$IP" || fail "writing the address of $n"; done

# the TTL of the zone decides how long resolvers may keep the old address
ttl="$("$REGRU" soa 2>/dev/null | sed -n 's/^ttl=\([^ ]*\).*/\1/p' || true)"
secs=""; case "$ttl" in *m) secs=$(( ${ttl%m} * 60 ));; *h) secs=$(( ${ttl%h} * 3600 ));; *s) secs="${ttl%s}";; *[!0-9]*|'') ;; *) secs="$ttl";; esac
if [ -n "$secs" ] && [ "$secs" -gt 300 ]; then
  echo "NOTE: the zone's TTL is $ttl — resolvers that cached the old address may keep it up to that long (the plan wants 120 s: set the TTL in the reg.ru panel)"
fi

late=0
"$REGRU" wait "$LEADER.$DOMAIN" TXT "$RECORD" "$WAIT_SECS" >/dev/null || late=1
for n in $NAMES; do "$REGRU" wait "$n.$DOMAIN" A "$IP" "$WAIT_SECS" >/dev/null || late=1; done
ELAPSED=$(( $(date +%s) - START ))
if [ "$late" = 1 ]; then
  echo "WRITTEN in ${ELAPSED}s, but ns1/ns2 did not all show the new values within ${WAIT_SECS}s — check: regru.sh query $LEADER.$DOMAIN TXT" >&2
  exit 5
fi
echo "done in ${ELAPSED}s: the name servers show epoch $EPOCH, site $SITE, $IP (zone copy: $BACKUP)"
