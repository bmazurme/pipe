#!/usr/bin/env bash
#
# The weekly REHEARSAL of the move: runs every dry run the failover scripts already have, from your workstation, and reports what is missing to bridge —
# so «the switch would be refused» is learned on a Monday morning, not at 3 a.m. while the leader is down. Changes nothing anywhere.
#
#   infra/failover/rehearse.sh [--if-due DAYS]
#
# What it runs (each is a read-only check of an existing script):
#   switch      the PLANNED switch away from the current leader — `switch-to-vm.sh check` when the home leads (X-Pipe-Site: pi), `switch-to-pi.sh check` when the VM leads.
#               It refuses on: a host that does not answer over ssh, a leader record that disagrees, images not pinned by digest, no secrets file or flip.sh on white, a replica that is not streaming…
#   red-secrets `prepare-red.sh --check` — red's encrypted copy of the secrets is still the current one (white's bridge.env did not change since).
#   age-key     `prepare-red.sh --verify` — red's copy really decrypts with YOUR age key (only when AGE_IDENTITY is set and readable).
# The unplanned moves (failover.sh / promote-pi.sh) are not rehearsed here: their dry run needs the other side to be DOWN and refuses with a living one, which would be a false alarm every week.
#
# Settings (first readable: $REHEARSE_ENV, ~/.config/pipe/rehearsal.env), plain KEY=value, mode 600:
#   BRIDGE_URL, BRIDGE_API_KEY (a personal key with scope «boards»), AGE_IDENTITY (optional), and whatever the failover scripts read: WHITE, RED, VM, VM_SSH_OPTS, PUBLIC_URL.
# A report that cannot be delivered is kept in STATE_DIR/pending.json and sent first thing on the next run. Without BRIDGE_URL the result is only printed.
# `--if-due DAYS`: do nothing when the last fully good rehearsal is younger than that (launchd starts it every week, a Mac asleep on Monday is simply caught up).
#
# Exit: 0 = every check passed; 1 = something would block the move (reported); 2 = the checks ran but the report could not be delivered;
#       3 = skipped, nothing reported: white does not answer from here (a laptop off the home network is not a broken failover — the Dashboard says «not rehearsed for N days»).
# Written for bash 3.2 (a Mac's) as well as Linux.
set -uo pipefail

for conf in "${REHEARSE_ENV:-}" "$HOME/.config/pipe/rehearsal.env"; do
  # shellcheck disable=SC1090
  if [ -n "$conf" ] && [ -r "$conf" ]; then set -a; . "$conf"; set +a; break; fi
done

HERE="$(cd "$(dirname "$0")" && pwd)"
CURL="${CURL:-curl}"
SSH="${SSH:-ssh}"
SWITCH_TO_VM="${SWITCH_TO_VM:-$HERE/switch-to-vm.sh}"
SWITCH_TO_PI="${SWITCH_TO_PI:-$HERE/switch-to-pi.sh}"
PREPARE_RED="${PREPARE_RED:-$HERE/prepare-red.sh}"
WHITE="${WHITE:-pi@192.168.50.11}"
PUBLIC_URL="${PUBLIC_URL:-https://api.bridge.ntlstl.dev/api/v1/health/leader}"
export WHITE PUBLIC_URL
STATE_DIR="${STATE_DIR:-$HOME/.local/state/pipe-rehearsal}"
HOST_LABEL="${REHEARSE_HOST:-$(hostname -s 2>/dev/null | tr -c 'A-Za-z0-9._\n-' '-' | sed 's/^[^A-Za-z0-9]*//' | cut -c1-60)}"
[ -n "$HOST_LABEL" ] || HOST_LABEL=workstation

log() { echo "[$(date -u +%FT%TZ)] $*"; }

IF_DUE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --if-due) IF_DUE="${2:?--if-due needs a number of days}"; shift 2;;
    -h|--help) sed -n '2,24p' "$0"; exit 0;;
    *) echo "unknown argument: $1" >&2; exit 64;;
  esac
done

mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR" 2>/dev/null || true

# ---------------------------------------------------------------- report delivery
json_str() { printf '%s' "$1" | tr '\n\r\t' '   ' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | cut -c1-300; }

deliver() { # file ; 0 = delivered, 1 = not (or no bridge configured)
  [ -n "${BRIDGE_URL:-}" ] && [ -n "${BRIDGE_API_KEY:-}" ] || return 1
  local code
  code=$($CURL -sS -o /dev/null -w '%{http_code}' --max-time 30 -X POST \
    -H 'Content-Type: application/json' -H "X-Api-Key: $BRIDGE_API_KEY" \
    --data-binary "@$1" "${BRIDGE_URL%/}/api/v1/boards/agent/rehearsal" 2>/dev/null) || return 1
  case "$code" in
    2??) return 0;;
    # A report bridge refuses as malformed will never be accepted — keeping it would block every later one.
    400) log "bridge refused the report as malformed (400) — dropping it"; return 0;;
    *) log "bridge answered $code"; return 1;;
  esac
}

flush_pending() {
  [ -f "$STATE_DIR/pending.json" ] || return 0
  if deliver "$STATE_DIR/pending.json"; then rm -f "$STATE_DIR/pending.json"; log "delivered the report kept from an earlier run"; fi
}

report() { # file ; 0 delivered / printed-only, 2 kept for later
  if [ -z "${BRIDGE_URL:-}" ] || [ -z "${BRIDGE_API_KEY:-}" ]; then log "BRIDGE_URL / BRIDGE_API_KEY not set — result is not reported"; return 0; fi
  if deliver "$1"; then return 0; fi
  cp "$1" "$STATE_DIR/pending.json"
  log "could not deliver the report — kept in $STATE_DIR/pending.json, it goes out on the next run"
  return 2
}

flush_pending

# ---------------------------------------------------------------- due?
if [ -n "$IF_DUE" ] && [ -f "$STATE_DIR/last-ok" ]; then
  last="$(cat "$STATE_DIR/last-ok" 2>/dev/null || echo 0)"
  age_days=$(( ( $(date +%s) - last ) / 86400 ))
  if [ "$age_days" -lt "$IF_DUE" ]; then log "not due: the last good rehearsal was $age_days day(s) ago (every $IF_DUE)"; exit 0; fi
fi

# ---------------------------------------------------------------- reachable at all?
# Off the home network every ssh check would «fail» — that is where the laptop is, not a defect of the failover.
# shellcheck disable=SC2086
if ! $SSH -n -o BatchMode=yes -o ConnectTimeout=8 "$WHITE" true >/dev/null 2>&1; then
  log "white ($WHITE) does not answer over ssh from here — skipped, nothing reported"
  exit 3
fi

# ---------------------------------------------------------------- who leads
leader="$($CURL -s -D - -o /dev/null --max-time 10 "$PUBLIC_URL" 2>/dev/null | tr -d '\r' | sed -n 's/^[Xx]-[Pp]ipe-[Ss]ite: *//p' | head -1 || true)"
case "$leader" in
  pi) direction=to-vm; switch_script="$SWITCH_TO_VM";;
  vm) direction=to-pi; switch_script="$SWITCH_TO_PI";;
  *) log "the public name names no leader (X-Pipe-Site: '${leader:-none}') — nothing to rehearse a PLANNED switch from; skipped, nothing reported"; exit 3;;
esac

# ---------------------------------------------------------------- the checks
START="$(date +%s)"
CHECKS=""
FAILED=0

run_check() { # name, command...
  local name="$1"; shift
  local out err rc detail
  out="$(mktemp)"; err="$(mktemp)"
  "$@" >"$out" 2>"$err" </dev/null; rc=$?
  if [ "$rc" -eq 0 ]; then
    detail=""
  else
    FAILED=1
    # the script says WHY on a «REFUSED:» / «STALE:» / «ERROR:» line; failing that, the last thing it said
    detail="$(grep -h -m1 -E '^(REFUSED|STALE|ERROR):' "$err" "$out" 2>/dev/null | head -1)"
    [ -n "$detail" ] || detail="$(cat "$err" "$out" 2>/dev/null | grep -v '^[[:space:]]*$' | tail -1)"
    [ -n "$detail" ] || detail="exit code $rc"
  fi
  log "$name: $([ "$rc" -eq 0 ] && echo ok || echo "FAILED — $detail")"
  [ -z "$CHECKS" ] || CHECKS="$CHECKS,"
  CHECKS="$CHECKS{\"name\":\"$name\",\"ok\":$([ "$rc" -eq 0 ] && echo true || echo false),\"detail\":\"$(json_str "$detail")\"}"
  rm -f "$out" "$err"
}

log "the home / the VM leads: $leader — rehearsing the planned $direction"
run_check switch bash "$switch_script" check
run_check red-secrets bash "$PREPARE_RED" --check
if [ -n "${AGE_IDENTITY:-}" ] && [ -r "${AGE_IDENTITY:-}" ]; then
  run_check age-key env AGE_IDENTITY="$AGE_IDENTITY" bash "$PREPARE_RED" --verify
else
  log "age-key: not run (AGE_IDENTITY is not set or not readable)"
fi

SECONDS_TAKEN=$(( $(date +%s) - START ))
OK=true; [ "$FAILED" -eq 0 ] || OK=false
REPORT="$STATE_DIR/report.json"
printf '{"host":"%s","ok":%s,"leader":"%s","direction":"%s","seconds":%s,"checks":[%s]}\n' \
  "$(json_str "$HOST_LABEL")" "$OK" "$leader" "$direction" "$SECONDS_TAKEN" "$CHECKS" > "$REPORT"

if [ "$FAILED" -eq 0 ]; then date +%s > "$STATE_DIR/last-ok"; fi

report "$REPORT"; rc=$?
[ "$rc" -eq 0 ] || exit "$rc"
[ "$FAILED" -eq 0 ] || exit 1
exit 0
