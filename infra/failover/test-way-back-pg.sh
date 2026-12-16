#!/usr/bin/env bash
#
# The DATA path of switch-to-pi.sh against two REAL Postgres 16 containers (throwaway, removed at the end):  bash infra/failover/test-way-back-pg.sh
# «the VM» (container `bridge-pg`-like, port 5433, term N/vm, newer data) → pg_dump → «white» (a swarm-task-like name, port 5432, the old data and term 1/pi) through bridge-pg.sh refresh-load /
# refresh-swap / counts / own-term, with exactly the environment switch-to-pi.sh gives it (PG_CONTAINER, PG_PORT=5432, PG_ALLOW_NONROOT). The fakes of test-switch-pi.sh cannot say whether this works. Skipped (exit 0) without docker.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
BP="$HERE/../bridge-cloud/bridge-pg.sh"
if ! docker info >/dev/null 2>&1; then echo "skipped: no docker here"; exit 0; fi
T="$(mktemp -d)"; VMC="bridge-pg-wb-vm-$$"; WC="bridge_postgres.1.wbtest$$"
cleanup() { docker rm -f "$VMC" "$WC" >/dev/null 2>&1; rm -rf "$T"; }
trap cleanup EXIT
NPASS=0; NFAIL=0
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -8; fi; }

docker run -d --name "$VMC" -e POSTGRES_USER=bridge -e POSTGRES_PASSWORD=x -e POSTGRES_DB=ntlstl-db postgres:16-alpine postgres -c port=5433 >/dev/null || { echo "cannot start postgres"; exit 1; }
docker run -d --name "$WC" -e POSTGRES_USER=bridge -e POSTGRES_PASSWORD=x -e POSTGRES_DB=ntlstl-db postgres:16-alpine >/dev/null || { echo "cannot start postgres"; exit 1; }
for _ in $(seq 1 60); do docker exec "$VMC" pg_isready -p 5433 -U bridge -d ntlstl-db >/dev/null 2>&1 && docker exec "$WC" pg_isready -p 5432 -U bridge -d ntlstl-db >/dev/null 2>&1 && break; sleep 1; done
sleep 3
vq() { docker exec -i "$VMC" psql -p 5433 -U bridge -d "${DB:-ntlstl-db}" -Atq -F '|' "$@" < /dev/null; }
wq() { docker exec -i "$WC" psql -p 5432 -U bridge -d "${DB:-ntlstl-db}" -Atq -F '|' "$@" < /dev/null; }
# what switch-to-pi.sh runs on white, and on the VM
PGW() { PG_CONTAINER="$WC" PG_PORT=5432 PG_ALLOW_NONROOT=1 PIPE_ETC="$T/etc" bash "$BP" "$@"; }
PGV() { PG_CONTAINER="$VMC" PG_PORT=5433 PG_ALLOW_NONROOT=1 PIPE_ETC="$T/etc" bash "$BP" "$@"; }
mkdir -p "$T/etc"

SCHEMA="create table site_leader (id int primary key, epoch int not null, site text not null, \"updatedAt\" timestamptz default now()); create table users (id int primary key, name text); create table jobs (id int primary key, state text)"
# white: the OLD data, its own term 1/pi
wq -c "$SCHEMA" -c "insert into site_leader values (1, 1, 'pi')" -c "insert into users select g, 'old-' || g from generate_series(1, 3) g" -c "insert into jobs values (1, 'done')" >/dev/null
# the VM: the leader — term 2/vm, MORE data, and a table white does not have yet (a newer migration)
vq -c "$SCHEMA" -c "insert into site_leader values (1, 2, 'vm')" -c "insert into users select g, 'new-' || g from generate_series(1, 7) g" -c "insert into jobs select g, 'run' from generate_series(1, 40) g" \
   -c "create table boards (id int primary key)" -c "insert into boards values (1), (2)" >/dev/null

# the path of step 2: the dump of the VM streams into white's refresh-load, then refresh-swap, then the counts of both sides
docker exec "$VMC" pg_dump -p 5433 -U bridge -Fc --no-owner --no-acl ntlstl-db | PGW refresh-load > "$T/out" 2> "$T/err"; code=$?
[ "$code" = 0 ] && grep -q 'staged: 4 tables in ntlstl-db_new' "$T/out"; check "refresh-load on white (swarm-style container name, port 5432, no root): the VM's dump is staged" $?
[ "$(wq -c 'select count(*) from users')" = 3 ]; check "…and white's live database is untouched until the swap" $?
PGW refresh-swap > "$T/out" 2> "$T/err"; code=$?
[ "$code" = 0 ] && grep -q 'kept as ntlstl-db_prev_' "$T/out"; check "refresh-swap on white succeeds and names the kept previous database" $?
kept="$(sed -n 's/.*kept as \(ntlstl-db_prev_[0-9T]*\).*/\1/p' "$T/out" | head -1)"
[ -n "$kept" ]; check "the kept name is parseable the way switch-to-pi.sh parses it ($kept)" $?
[ "$(wq -c 'select count(*) from users')" = 7 ] && [ "$(wq -c 'select count(*) from boards')" = 2 ]; check "white's live name now holds the VM's data (7 users, the new table)" $?
[ "$(wq -c 'select epoch || site from site_leader')" = "1pi" ]; check "the swap keeps white's OWN term (1/pi) — the VM's 2/vm does not arrive with the data" $?
a="$(PGV counts)"; b="$(PGW counts)"
[ -n "$a" ] && [ "$a" = "$b" ] && [ "$(printf '%s\n' "$a" | wc -l | tr -d ' ')" = 4 ]; check "counts: every table has the same number of rows on both sides (the check switch-to-pi.sh makes)" $?
wq -c "delete from jobs where id = 1" >/dev/null; a="$(PGV counts)"; b="$(PGW counts)"; [ "$a" != "$b" ]; check "counts: a single missing row IS seen as a difference" $?
PGW own-term set pi 3 > "$T/out" 2> "$T/err"; [ "$(cat "$T/out")" = "3|pi" ] && [ "$(wq -c 'select epoch || site from site_leader')" = "3pi" ]; check "own-term set pi 3 on white writes the new term and prints «3|pi» (what the script greps)" $?
# white's previous database is intact and is the way back
DB=postgres wq -c "alter database \"$kept\" with allow_connections true" >/dev/null
[ "$(DB="$kept" wq -c 'select count(*) from users')" = 3 ] && [ "$(DB="$kept" wq -c "select name from users where id = 1")" = old-1 ]; check "white's previous database holds exactly the old data (3 users) — the 7-day way back" $?

echo; echo "$NPASS passed, $NFAIL failed"; [ "$NFAIL" = 0 ]
