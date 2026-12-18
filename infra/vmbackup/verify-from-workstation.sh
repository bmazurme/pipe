#!/usr/bin/env bash
#
# Proves from YOUR machine that the NAS's latest backup of notes and places restores — the only place that can, because the private age key lives
# with you, not on the NAS and not on the VM.
#
#   AGE_IDENTITY=~/Documents/pipe-backup-key.txt infra/vmbackup/verify-from-workstation.sh [--if-due DAYS]
#
# Copies the latest snapshot off the NAS (read-only), checks SHA256SUMS, decrypts each file, restores every database into a throw-away Postgres
# (docker) and lists what is in it, and checks that the files and the configuration are readable archives. Needs ssh to the NAS (NAS_KEY), docker
# and `age` (brew install age). Works on macOS and Linux. Nothing is written outside a temporary directory (and the small state directory below).
#
# Reporting (optional): with BRIDGE_URL and BRIDGE_API_KEY (a personal key with scope «boards») the result is posted to the same restore-drill route
# the bridge database's drill uses, under the source name `nas` — so the Dashboard says «восстановление «nas» проверено N дней назад» and Telegram
# says so when it has not been proved for 35 days. A failed run is reported too; a run that could not start (no Docker, the NAS out of reach —
# a laptop away from home) is not: it exits 3 and the next run tries again. A report that cannot be delivered is kept and sent first next time.
#   --if-due DAYS   do it only when the last SUCCESSFUL run is DAYS+ old (what the weekly launchd trigger passes: 30)
# Settings may live in DRILL_ENV (default ~/.config/pipe/restore-drill-nas.env): plain KEY=value lines.
#   NAS_HOST NAS_KEY NAS_USER NAS_VM_DIR PG_IMAGE AGE_IDENTITY BRIDGE_URL BRIDGE_API_KEY STATE_DIR DRILL_HOST CURL SSH DOCKER (the last three: tests)
# Exit: 0 = restored and verified; 1 = it failed (and was reported); 2 = it passed but the report could not be delivered; 3 = skipped.
set -uo pipefail

for conf in "${DRILL_ENV:-}" "$HOME/.config/pipe/restore-drill-nas.env"; do
  # shellcheck disable=SC1090
  if [ -n "$conf" ] && [ -r "$conf" ]; then set -a; . "$conf"; set +a; break; fi
done

NAS_HOST="${NAS_HOST:-192.168.50.216}"
NAS_KEY="${NAS_KEY:-$HOME/.ssh/nas_ed25519}"
NAS_USER="${NAS_USER:-sshd}"
NAS_VM_DIR="${NAS_VM_DIR:-/mnt/HD/HD_a2/Nas_Prog/pipe-backup-pull/vm-backups}"
PG_IMAGE="${PG_IMAGE:-postgres:13-alpine}"
DOCKER="${DOCKER:-docker}"
SSH="${SSH:-ssh}"
CURL="${CURL:-curl}"
STATE_DIR="${STATE_DIR:-$HOME/.local/state/pipe-restore-drill-nas}"
DRILL_HOST="${DRILL_HOST:-$(hostname -s 2>/dev/null | tr -c 'A-Za-z0-9._\n-' '-' | sed 's/^[^A-Za-z0-9]*//' | cut -c1-60)}"
[ -n "$DRILL_HOST" ] || DRILL_HOST=drill
: "${AGE_IDENTITY:?AGE_IDENTITY (path to your private age key) is required}"

IF_DUE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --if-due) IF_DUE="${2:?--if-due needs a number of days}"; shift 2;;
    -h|--help) sed -n '2,19p' "$0"; exit 0;;
    *) echo "unknown argument: $1" >&2; exit 64;;
  esac
done

mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR" 2>/dev/null || true
log() { echo "[$(date -u +%FT%TZ)] $*"; }

# ---------------------------------------------------------------- report delivery (the same shape as infra/backup/restore-drill.sh)
json_str() { printf '%s' "$1" | tr '\n\r\t' '   ' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | cut -c1-480; }

deliver() { # file ; 0 = delivered (or never acceptable), 1 = not
  [ -n "${BRIDGE_URL:-}" ] && [ -n "${BRIDGE_API_KEY:-}" ] || return 1
  local code
  code=$($CURL -sS -o /dev/null -w '%{http_code}' --max-time 30 -X POST \
    -H 'Content-Type: application/json' -H "X-Api-Key: $BRIDGE_API_KEY" \
    --data-binary "@$1" "${BRIDGE_URL%/}/api/v1/boards/agent/restore-drill" 2>/dev/null) || return 1
  case "$code" in
    2??) return 0;;
    400) log "bridge refused the report as malformed (400) — dropping it"; return 0;;
    *) log "bridge answered $code"; return 1;;
  esac
}

REPORTED=""
report() { # file ; 0 delivered or printed-only, 2 kept for later
  REPORTED=1
  if [ -z "${BRIDGE_URL:-}" ] || [ -z "${BRIDGE_API_KEY:-}" ]; then log "BRIDGE_URL / BRIDGE_API_KEY not set — the result is not reported"; return 0; fi
  if deliver "$1"; then return 0; fi
  cp "$1" "$STATE_DIR/pending.json"
  log "could not deliver the report — kept in $STATE_DIR/pending.json, it goes out on the next run"
  return 2
}

if [ -f "$STATE_DIR/pending.json" ] && deliver "$STATE_DIR/pending.json"; then rm -f "$STATE_DIR/pending.json"; log "delivered the report kept from an earlier run"; fi

if [ -n "$IF_DUE" ] && [ -f "$STATE_DIR/last-ok" ]; then
  last="$(cat "$STATE_DIR/last-ok" 2>/dev/null || echo 0)"
  age_days=$(( ( $(date +%s) - last ) / 86400 ))
  if [ "$age_days" -lt "$IF_DUE" ]; then log "not due: the last good verification was $age_days day(s) ago (every $IF_DUE)"; exit 0; fi
fi

TMP="$(mktemp -d)"
NAME="pipe-vm-verify-$$"
CREATED=""
ERR=""
cleanup() {
  local rc=$?
  $DOCKER rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$TMP"
  # A run that stopped without saying why is still a result worth reporting — unless it was a deliberate skip (exit 3) or it already reported.
  if [ "$rc" -ne 0 ] && [ "$rc" -ne 3 ] && [ -z "$REPORTED" ]; then
    local f
    f="$(mktemp)"
    {
      printf '{"host":"%s","source":"nas","ok":false' "$(json_str "$DRILL_HOST")"
      [ -z "$CREATED" ] || printf ',"backupCreatedAt":"%s"' "$(json_str "$CREATED")"
      printf ',"error":"%s"}\n' "$(json_str "${ERR:-the verification stopped unexpectedly}")"
    } > "$f"
    report "$f" || true
    rm -f "$f"
  fi
}
trap cleanup EXIT
# The first thing that went wrong is what the report names (the later ones are usually its consequence); every one is printed.
note_fail() { [ -n "$ERR" ] || ERR="$1"; echo "FAIL $1" >&2; bad=1; }
die() { ERR="$1"; echo "$1" >&2; exit 1; }
skip() { log "skipped: $1 — nothing reported, the next run tries again"; exit 3; }
sha_check() { if command -v sha256sum >/dev/null; then sha256sum -c "$1" >/dev/null; else shasum -a 256 -c "$1" >/dev/null; fi; }

$DOCKER info >/dev/null 2>&1 || skip "Docker is not running"
command -v age >/dev/null 2>&1 || die "age is not installed (brew install age / apt install age)"

echo "fetching the latest snapshot from the NAS"
{ $SSH -i "$NAS_KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 "$NAS_USER@$NAS_HOST" "tar -C '$NAS_VM_DIR/latest' -c ." | tar -x -C "$TMP"; } 2>/dev/null \
  || skip "cannot fetch the latest snapshot from the NAS $NAS_HOST (off the home network?)"
# meta.env is read as data, never sourced (an older snapshot has DBS=notes-db places, which a shell would try to run).
CREATED="$(sed -n 's/^CREATED=//p' "$TMP/meta.env" | head -1)"
DBS="$(sed -n 's/^DBS=//p' "$TMP/meta.env" | head -1 | tr -d '"')"
[ -n "$CREATED" ] && [ -n "$DBS" ] || die "meta.env of the snapshot is unreadable"
echo "snapshot $CREATED (databases: $DBS)"
(cd "$TMP" && sha_check SHA256SUMS) || die "checksum mismatch — the copy on the NAS is damaged"
echo "ok   checksums"

started="$(date +%s)"
$DOCKER run -d --rm --name "$NAME" -e POSTGRES_PASSWORD=check "$PG_IMAGE" >/dev/null 2>&1 || die "cannot start the throwaway Postgres ($PG_IMAGE)"
ready=0
for _ in $(seq 1 "${READY_TRIES:-120}"); do $DOCKER exec "$NAME" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && { ready=1; break; }; sleep "${READY_SLEEP:-1}"; done
[ "$ready" = 1 ] || die "the verification Postgres did not start"

bad=0
total_tables=0
total_rows=0
counts=""
for db in $DBS; do
  case "$db" in *[!A-Za-z0-9_-]*|'') die "meta.env names a database that is not a plain name: '$db'";; esac
  age -d -i "$AGE_IDENTITY" -o "$TMP/$db.dump" "$TMP/$db.dump.age" 2>/dev/null || { note_fail "age could not decrypt $db with this key"; continue; }
  $DOCKER exec "$NAME" createdb -U postgres "$db"
  if $DOCKER exec -i "$NAME" pg_restore -U postgres -d "$db" --no-owner < "$TMP/$db.dump"; then
    tables="$($DOCKER exec "$NAME" psql -U postgres -d "$db" -Atc "select count(*) from pg_stat_user_tables")"
    rows="$($DOCKER exec "$NAME" psql -U postgres -d "$db" -Atc "select coalesce(sum((xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', schemaname, relname), false, true, '')))[1]::text::bigint), 0) from pg_stat_user_tables")"
    case "$tables$rows" in *[!0-9]*|'') note_fail "unreadable counts for $db"; continue;; esac
    echo "ok   $db restores: $tables tables, $rows rows (counted)"
    [ "$tables" -gt 0 ] || note_fail "$db has no tables"
    total_tables=$((total_tables + tables)); total_rows=$((total_rows + rows))
    key="$(printf '%s' "$db" | tr 'A-Z-' 'a-z_')"
    counts="${counts:+$counts,}\"$key\":$rows"
  else
    note_fail "$db did not restore"
  fi
done

for part in files:files.tar.age config:config.tar.age; do
  name="${part%%:*}"; file="${part#*:}"
  if age -d -i "$AGE_IDENTITY" -o "$TMP/$name.tar" "$TMP/$file" 2>/dev/null && tar -tf "$TMP/$name.tar" >/dev/null 2>&1; then
    echo "ok   $name: $(tar -tf "$TMP/$name.tar" | wc -l | tr -d ' ') entries"
  else
    note_fail "$name is not a readable archive"
  fi
done

restore_seconds=$(( $(date +%s) - started ))
f="$TMP/report.json"
if [ "$bad" = 0 ]; then
  printf '{"host":"%s","source":"nas","ok":true,"backupCreatedAt":"%s","restoreSeconds":%s,"tables":%s,"rows":%s,"counts":{%s}}\n' \
    "$(json_str "$DRILL_HOST")" "$(json_str "$CREATED")" "$restore_seconds" "$total_tables" "$total_rows" "$counts" > "$f"
  # Only a verified run moves the clock: a failed one must not postpone the next attempt.
  date +%s > "$STATE_DIR/last-ok"
  report "$f"
  rc=$?
  echo "the latest backup of notes and places restores"
  exit "$rc"
fi

printf '{"host":"%s","source":"nas","ok":false,"backupCreatedAt":"%s","error":"%s"}\n' "$(json_str "$DRILL_HOST")" "$(json_str "$CREATED")" "$(json_str "${ERR:-the backup does not fully restore}")" > "$f"
report "$f" || true
echo "THE BACKUP DOES NOT FULLY RESTORE" >&2
exit 1
