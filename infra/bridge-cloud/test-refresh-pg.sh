#!/usr/bin/env bash
#
# bridge-pg.sh refresh-load / refresh-swap against a REAL Postgres 16 (a throwaway container, removed at the end):  bash infra/bridge-cloud/test-refresh-pg.sh
# The fake-docker tests cannot say whether a database rename, a terminated session or a restore of a cut-off dump behave — this does. Skipped (exit 0) where there is no docker.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
if ! docker info >/dev/null 2>&1; then echo "skipped: no docker here"; exit 0; fi
T="$(mktemp -d)"; C="bridge-pg-itest-$$"
cleanup() { docker rm -f "$C" >/dev/null 2>&1; rm -rf "$T"; }
trap cleanup EXIT
NPASS=0; NFAIL=0
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -8; fi; }

docker run -d --name "$C" -e POSTGRES_USER=bridge -e POSTGRES_PASSWORD=x -e POSTGRES_DB=ntlstl-db postgres:16-alpine postgres -c port=5433 >/dev/null || { echo "cannot start postgres"; exit 1; }
for _ in $(seq 1 60); do docker exec "$C" pg_isready -p 5433 -U bridge -d ntlstl-db >/dev/null 2>&1 && break; sleep 1; done
sleep 2
q() { docker exec -i "$C" psql -p 5433 -U bridge -d "${DB:-ntlstl-db}" -Atq -F '|' "$@" < /dev/null; }
RF() { PG_CONTAINER="$C" PG_ALLOW_NONROOT=1 PIPE_ETC="$T/etc" bash "$HERE/bridge-pg.sh" "$@" > "$T/out" 2> "$T/err" < "${STDIN:-/dev/null}"; }
mkdir -p "$T/etc"
dbs() { DB=postgres q -c "select datname from pg_database where not datistemplate order by 1" | tr '\n' ' '; }

# the VM's copy (live): its own term epoch 0 / site vm, three users
q -c "create table site_leader (id int primary key, epoch int not null, site text not null, \"updatedAt\" timestamptz default now())" \
  -c "insert into site_leader values (1, 0, 'vm')" -c "create table users (id int primary key, name text)" -c "insert into users select g, 'old-' || g from generate_series(1, 3) g" >/dev/null
# white's database, dumped: its term is epoch 1 / pi, five users, a table the copy does not have yet
DB=postgres q -c 'create database white' >/dev/null
DB=white q -c "create table site_leader (id int primary key, epoch int not null, site text not null, \"updatedAt\" timestamptz default now())" \
  -c "insert into site_leader values (1, 1, 'pi')" -c "create table users (id int primary key, name text)" -c "insert into users select g, 'new-' || g from generate_series(1, 5) g" \
  -c "create table boards (id int primary key)" -c "insert into boards values (1)" >/dev/null
docker exec "$C" pg_dump -p 5433 -U bridge -Fc --no-owner --no-acl white > "$T/white.dump"
[ -s "$T/white.dump" ]; check "setup: a custom-format dump of «white» exists" $?

# ---- refresh-load: staged next to the live database
STDIN="$T/white.dump" RF refresh-load; code=$?
[ "$code" = 0 ] && grep -q 'staged: 3 tables in ntlstl-db_new' "$T/out" && [ "$(dbs)" = "ntlstl-db ntlstl-db_new postgres white " ]; check "refresh-load: the dump lands in ntlstl-db_new" $?
[ "$(q -c 'select count(*) from users')" = 3 ] && [ "$(q -c 'select name from users order by id limit 1')" = old-1 ] && [ "$(q -c 'select epoch || site from site_leader')" = "0vm" ]; check "refresh-load: the LIVE database is untouched (3 old users, term 0/vm)" $?
[ "$(DB=ntlstl-db_new q -c 'select count(*) from users')" = 5 ]; check "refresh-load: the staged database has white's 5 users" $?

# ---- a cut-off dump
head -c $(( $(wc -c < "$T/white.dump") / 2 )) "$T/white.dump" > "$T/cut.dump"
STDIN="$T/cut.dump" RF refresh-load; code=$?
[ "$code" = 1 ] && grep -q 'restore failed' "$T/err" && [ "$(dbs)" = "ntlstl-db postgres white " ] && [ "$(q -c 'select count(*) from users')" = 3 ]; check "refresh-load: a truncated dump is an error, the staging database is removed (the previous staged one too), the live one is untouched" $?
printf 'this is not a dump' > "$T/junk"; STDIN="$T/junk" RF refresh-load; code=$?
[ "$code" = 1 ] && [ "$(dbs)" = "ntlstl-db postgres white " ]; check "refresh-load: garbage on stdin is an error and leaves nothing behind" $?
# a dump of a database that is not bridge's (no site_leader)
DB=postgres q -c 'create database other' >/dev/null; DB=other q -c 'create table t (a int)' >/dev/null
docker exec "$C" pg_dump -p 5433 -U bridge -Fc --no-owner --no-acl other > "$T/other.dump"
STDIN="$T/other.dump" RF refresh-load; code=$?
[ "$code" = 1 ] && grep -q 'no site_leader' "$T/err" && [ "$(dbs)" = "ntlstl-db other postgres white " ]; check "refresh-load: a dump without site_leader is refused (not a bridge database)" $?

# ---- refresh-swap needs a staged database
RF refresh-swap; [ "$?" = 1 ] && grep -q 'no staged database' "$T/err" && [ "$(q -c 'select count(*) from users')" = 3 ]; check "refresh-swap: nothing staged → refused, nothing changed" $?

# ---- the swap, with a session held open in the live database
STDIN="$T/white.dump" RF refresh-load
docker exec -d "$C" psql -p 5433 -U bridge -d ntlstl-db -c 'select pg_sleep(300)' >/dev/null 2>&1; sleep 1
[ "$(q -c "select count(*) from pg_stat_activity where datname = 'ntlstl-db' and query like 'select pg_sleep%'")" = 1 ]; check "setup: a session is open in the live database" $?
RF refresh-swap; code=$?
[ "$code" = 0 ] && grep -q '^swapped: the new database is live (term 0|vm kept)' "$T/out"; check "refresh-swap: succeeds although a session was connected (it is ended)" $?
[ "$(q -c 'select count(*) from users')" = 5 ] && [ "$(q -c 'select name from users order by id limit 1')" = new-1 ] && [ "$(q -c 'select count(*) from boards')" = 1 ]; check "refresh-swap: the live name now holds white's data" $?
[ "$(q -c 'select epoch || site from site_leader')" = "0vm" ]; check "refresh-swap: the OWN TERM of this database is kept (0/vm), not white's (1/pi)" $?
prev="$(DB=postgres q -c "select datname from pg_database where datname like 'ntlstl-db_prev_%'")"
[ "$(printf '%s\n' "$prev" | grep -c .)" = 1 ] && [ "$(DB="$prev" q -c 'select count(*) from users' 2>&1 | head -1)" != 3 ] || true
[ "$(printf '%s\n' "$prev" | grep -c .)" = 1 ]; check "refresh-swap: exactly one previous copy is kept ($prev)" $?
DB=postgres q -c "alter database \"$prev\" with allow_connections true" >/dev/null; [ "$(DB="$prev" q -c 'select count(*) from users')" = 3 ] && [ "$(DB="$prev" q -c 'select name from users order by id limit 1')" = old-1 ]; check "refresh-swap: the previous copy holds the OLD data (3 users) — the way back" $?
DB=postgres q -c "alter database \"$prev\" with allow_connections false" >/dev/null
[ "$(DB=postgres q -c "select count(*) from pg_database where datname = 'ntlstl-db_new'")" = 0 ]; check "refresh-swap: the staging name is gone" $?
[ "$(DB=postgres q -c "select datallowconn from pg_database where datname = 'ntlstl-db'")" = t ]; check "refresh-swap: the live database accepts connections again" $?

# ---- a second cycle: the older previous copy goes, one is kept
sleep 1
STDIN="$T/white.dump" RF refresh-load && RF refresh-swap; code=$?
[ "$code" = 0 ] && grep -q "dropped the older copy $prev" "$T/out" && [ "$(DB=postgres q -c "select count(*) from pg_database where datname like 'ntlstl-db_prev_%'")" = 1 ]; check "second refresh: the older previous copy is dropped, one remains" $?
[ "$(q -c 'select epoch || site from site_leader')" = "0vm" ]; check "second refresh: the term is still this database's own" $?

# ---- a term other than 0/vm is carried over too (a database that has led)
q -c "update site_leader set epoch = 3, site = 'pi'" >/dev/null
STDIN="$T/white.dump" RF refresh-load && RF refresh-swap
[ "$(q -c 'select epoch || site from site_leader')" = "3pi" ]; check "refresh-swap: whatever term the live database had is the term the new one has" $?

echo; echo "$NPASS passed, $NFAIL failed"; [ "$NFAIL" = 0 ]
