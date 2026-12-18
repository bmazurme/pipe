#!/usr/bin/env bash
#
# Tests for verify-from-workstation.sh with a fake docker / ssh / age / curl: no Postgres, no NAS, nothing outside a temp directory.
#   bash infra/vmbackup/test-verify.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
PASS=0; FAILED=0
sum() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

mkdir -p "$T/bin"
cat > "$T/bin/docker" <<'SH'
#!/usr/bin/env bash
echo "$*" >> "$DOCKER_LOG"
case "$1" in
  info) [ -z "${FAKE_DOCKER_DOWN:-}" ];;
  run|rm) exit 0;;
  exec)
    shift; [ "$1" = -i ] && shift; shift
    case "$1" in
      pg_isready|createdb) exit 0;;
      pg_restore) cat > /dev/null; [ -z "${FAKE_RESTORE_FAIL:-}" ] || { echo "pg_restore: error: boom" >&2; exit 1; }; exit 0;;
      psql)
        sql="${*: -1}"
        case "$sql" in
          *query_to_xml*) echo "${FAKE_ROWS:-100}";;
          *pg_stat_user_tables*) echo "${FAKE_TABLES:-4}";;
        esac;;
    esac;;
esac
SH
cat > "$T/bin/ssh" <<'SH'
#!/usr/bin/env bash
[ -z "${FAKE_SSH_DOWN:-}" ] || exit 255
tar -C "$FAKE_SNAPSHOT" -c .
SH
cat > "$T/bin/age" <<'SH'
#!/usr/bin/env bash
[ -z "${FAKE_AGE_FAIL:-}" ] || exit 1
out=""; in=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -i) shift 2;; -d) shift;; *) in="$1"; shift;; esac; done
cp "$in" "$out"
SH
cat > "$T/bin/curl" <<'SH'
#!/usr/bin/env bash
[ -z "${FAKE_CURL_FAIL:-}" ] || exit 7
echo "$*" >> "$CURL_LOG"
for a in "$@"; do case "$a" in @*) cat "${a#@}" > "$POSTED";; esac; done
echo "${FAKE_HTTP:-204}"
SH
chmod +x "$T/bin/"*

export PATH="$T/bin:$PATH"
export DOCKER_LOG="$T/docker.log" CURL_LOG="$T/curl.log" POSTED="$T/posted.json"
export STATE_DIR="$T/state" DRILL_ENV="$T/none.env" DRILL_HOST=testhost AGE_IDENTITY="$T/key.txt" HOME="$T/home"
export BRIDGE_URL="http://bridge.test" BRIDGE_API_KEY="boards-key" READY_SLEEP=0 NAS_KEY="$T/nas_key"
mkdir -p "$HOME"; : > "$T/key.txt"; : > "$T/nas_key"
export FAKE_SNAPSHOT="$T/snap"

make_snapshot() {
  rm -rf "$FAKE_SNAPSHOT"; mkdir -p "$FAKE_SNAPSHOT"
  for db in notes-db places; do echo "dump of $db" > "$FAKE_SNAPSHOT/$db.dump.age"; done
  echo "files" > "$FAKE_SNAPSHOT/files.tar.age"; echo "config" > "$FAKE_SNAPSHOT/config.tar.age"
  # age is faked as a copy, so the «archives» must really be tarballs.
  ( cd "$T" && mkdir -p tarsrc && echo x > tarsrc/a && tar -cf "$FAKE_SNAPSHOT/files.tar.age" -C tarsrc a && tar -cf "$FAKE_SNAPSHOT/config.tar.age" -C tarsrc a )
  printf 'CREATED=20261210T030000Z\nDBS="notes-db places"\n' > "$FAKE_SNAPSHOT/meta.env"
  ( cd "$FAKE_SNAPSHOT" && sum meta.env notes-db.dump.age places.dump.age files.tar.age config.tar.age > SHA256SUMS )
}

reset() { rm -rf "$STATE_DIR" "$T/out" "$DOCKER_LOG" "$CURL_LOG" "$POSTED"; : > "$DOCKER_LOG"; : > "$CURL_LOG"; unset FAKE_DOCKER_DOWN FAKE_RESTORE_FAIL FAKE_ROWS FAKE_TABLES FAKE_SSH_DOWN FAKE_AGE_FAIL FAKE_CURL_FAIL FAKE_HTTP; }
run() { "$HERE/verify-from-workstation.sh" "$@" >"$T/out" 2>&1; }
check() { if [ "$2" -eq 0 ]; then PASS=$((PASS + 1)); echo "ok   $1"; else FAILED=$((FAILED + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out"; fi; }
posted_has() { grep -q "$1" "$POSTED" 2>/dev/null; }

make_snapshot

reset; run; check "a good run exits 0" $?
posted_has '"source":"nas"' && posted_has '"ok":true'; check "…and reports ok under the source «nas»" $?
posted_has '"backupCreatedAt":"20261210T030000Z"'; check "…naming the snapshot it restored" $?
posted_has '"tables":8,"rows":200'; check "…with the totals of both databases" $?
posted_has '"counts":{"notes_db":100,"places":100}'; check "…and per-database counts under plain table-like names" $?
posted_has '"host":"testhost"'; check "…and where it ran" $?
[ -f "$STATE_DIR/last-ok" ]; check "…and moves the last-ok clock" $?
grep -q "http://bridge.test/api/v1/boards/agent/restore-drill" "$CURL_LOG" && grep -q -- "-H X-Api-Key: boards-key" "$CURL_LOG"; check "…to the boards-agent route with the key" $?
if command -v python3 >/dev/null 2>&1; then python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$POSTED"; check "…and the payload is valid JSON" $?; fi

reset; FAKE_RESTORE_FAIL=1 run; [ $? -eq 1 ]; check "a database that does not restore fails the run" $?
posted_has '"ok":false' && posted_has 'did not restore'; check "…and says so to bridge" $?
[ ! -f "$STATE_DIR/last-ok" ]; check "…without moving the last-ok clock" $?

reset; FAKE_TABLES=0 run; [ $? -eq 1 ]; check "a database with no tables fails the run" $?

reset; FAKE_AGE_FAIL=1 run; [ $? -eq 1 ]; check "a wrong key fails the run" $?
posted_has 'could not decrypt'; check "…and the report says it could not decrypt" $?

reset; echo tampered >> "$FAKE_SNAPSHOT/notes-db.dump.age"; run; [ $? -eq 1 ]; check "a damaged snapshot fails on the checksum" $?
posted_has 'checksum mismatch'; check "…and says so" $?
make_snapshot

reset; FAKE_DOCKER_DOWN=1 run; [ $? -eq 3 ]; check "Docker not running → skipped (exit 3)" $?
[ ! -s "$CURL_LOG" ]; check "…and nothing is reported" $?
reset; FAKE_SSH_DOWN=1 run; [ $? -eq 3 ]; check "the NAS out of reach → skipped (exit 3), not a failed backup" $?
[ ! -s "$CURL_LOG" ]; check "…and nothing is reported" $?

reset; run --if-due 30; run --if-due 30; [ "$(grep -c '^run ' "$DOCKER_LOG")" = 1 ] && grep -q "not due" "$T/out"; check "--if-due does not repeat a run that is not due" $?
echo $(( $(date +%s) - 40 * 86400 )) > "$STATE_DIR/last-ok"; run --if-due 30; [ "$(grep -c '^run ' "$DOCKER_LOG")" = 2 ]; check "…and does it again after 40 days" $?

reset; FAKE_CURL_FAIL=1 run; [ $? -eq 2 ] && [ -f "$STATE_DIR/pending.json" ] && [ -f "$STATE_DIR/last-ok" ]; check "a report that cannot be delivered → exit 2, kept, and the good run still counts" $?
run --if-due 30; posted_has '"ok":true' && [ ! -f "$STATE_DIR/pending.json" ]; check "…and goes out first on the next run" $?

reset; FAKE_HTTP=400 run; [ $? -eq 0 ] && [ ! -f "$STATE_DIR/pending.json" ]; check "a 400 is dropped, not kept for ever" $?
reset; ( unset BRIDGE_URL BRIDGE_API_KEY; run ); [ $? -eq 0 ] && grep -q "not reported" "$T/out"; check "without BRIDGE_URL it still runs and only prints" $?

reset; sed -i.bak 's/^DBS=.*/DBS="notes-db; rm -rf x"/' "$FAKE_SNAPSHOT/meta.env"; ( cd "$FAKE_SNAPSHOT" && sum meta.env notes-db.dump.age places.dump.age files.tar.age config.tar.age > SHA256SUMS ); run; [ $? -eq 1 ]; check "a database name that is not a plain name is refused" $?
make_snapshot

echo; echo "passed $PASS, failed $FAILED"
[ "$FAILED" -eq 0 ]
