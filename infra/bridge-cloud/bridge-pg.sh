#!/usr/bin/env bash
#
# `bridge-pg` — bridge's OWN Postgres 16 on the cloud VM (CLOUD-FIRST-PLAN D1/D2). Run as root ON the VM (pg-up.sh drives it from a workstation).
#
#   bridge-pg.sh init          # creates the secrets file, the data volume and the container; idempotent (an existing container is left alone)
#   bridge-pg.sh replication   # the role `replicator` (REPLICATION only) and the physical slot `standby_red_vm`; idempotent
#   bridge-pg.sh load [--replace]   # pg_restore of a pg_dump custom archive from stdin into the database; refuses a database that already has tables unless --replace
#   bridge-pg.sh counts [--deep]  # exact row count per table, «table|n» (--deep: «table|md5 of all rows») — to compare with the source
#   bridge-pg.sh standby-from <host> <port> <slot>   # failback: this VM's database becomes a STANDBY of the primary at host:port (the home, after it took the lead): the old, diverged data is kept aside,
#                              # a new volume gets a base backup (pg_basebackup -R, the slot), and a new container `bridge-pg` starts as the standby. Refuses unless the old container is stopped by it.
#   bridge-pg.sh own-term [set <site> <epoch>]   # this database's own term in `site_leader` (what the bridge backend compares with the leader record); `set` changes it
#   bridge-pg.sh status        # container, replication, slot, size
#
# Why it is a separate container and not the VM's old `postgres` (D1): physical replication copies a WHOLE cluster, and that old Postgres is 13.2, shared with notes and places, and
# was found reachable from the internet. This one is version 16 like white's, holds only bridge, and is bound to 127.0.0.1 and the WireGuard address 10.77.0.1 — never 0.0.0.0 (D2).
# Port 5433, because the old container already has 5432 on every address of the host. `--network host` so that Postgres itself decides what it listens on (nothing is published through
# docker's NAT, which would bypass the host firewall rules); the firewall lets 5433 in on the tunnel interface only (wg-node.sh).
# pg_hba lets in: the container's own unix socket, 127.0.0.1 with a password, and the replication role from the tunnel address of red only.
# Secrets: /etc/pipe-bridge-pg.env (root, mode 600) — the superuser password (for the bridge backend that will run on this VM) and the replication password. Never printed.
# Environment (tests): PIPE_ETC (/etc), PG_IMAGE (postgres:16-alpine), PG_PORT (5433), PG_MEMORY (384m), WG_ADDR (10.77.0.1), RED_ADDR (10.77.0.2).
set -euo pipefail

CMD="${1:-}"
ETC="${PIPE_ETC:-/etc}"
ENV_FILE="$ETC/pipe-bridge-pg.env"
CONF_DIR="$ETC/pipe-bridge-pg"
NAME=bridge-pg
# the data volume: bridge_pg_data until a failback gave this database a new one (the name is then kept in $CONF_DIR/volume, so `init` reruns use it)
VOLUME=bridge_pg_data
[ -s "$CONF_DIR/volume" ] && VOLUME="$(cat "$CONF_DIR/volume")"
IMAGE="${PG_IMAGE:-postgres:16-alpine}"
PORT="${PG_PORT:-5433}"
MEMORY="${PG_MEMORY:-384m}"
WG_ADDR="${WG_ADDR:-10.77.0.1}"
RED_ADDR="${RED_ADDR:-10.77.0.2}"
SLOT="${SLOT:-standby_red_vm}"
PG_USER=bridge
PG_DB=ntlstl-db

usage() { sed -n '3,10p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
case "$CMD" in init|replication|load|counts|status|own-term|standby-from) ;; *) usage;; esac
[ "$(id -u)" = 0 ] || [ -n "${PG_ALLOW_NONROOT:-}" ] || { echo "run as root (sudo)" >&2; exit 1; }

running() { [ -n "$(docker ps -q -f "name=^${NAME}\$")" ]; }
exists() { [ -n "$(docker ps -aq -f "name=^${NAME}\$")" ]; }
# psql_ reads the SQL from stdin (the heredoc of `replication`); q_ is for a -c query and gets NO stdin — `load` has the dump on its stdin, and a `docker exec -i` that inherited it would swallow
# part of the dump before pg_restore reads it
psql_() { docker exec -i "$NAME" psql -v ON_ERROR_STOP=1 -p "$PORT" -U "$PG_USER" -d "$PG_DB" -Atq "$@"; }
q_() { psql_ "$@" < /dev/null; }
envval() { sed -n "s/^$1=//p" "$ENV_FILE" | head -1; }

run_container() { # volume
  docker run -d --name "$NAME" --restart unless-stopped --network host --memory "$MEMORY" \
    --env-file "$ENV_FILE" -v "$1":/var/lib/postgresql/data -v "$CONF_DIR/pg_hba.conf":/etc/pg/pg_hba.conf:ro \
    --log-driver json-file --log-opt max-size=10m --log-opt max-file=3 \
    "$IMAGE" postgres -c "port=$PORT" -c "listen_addresses=127.0.0.1,$WG_ADDR" -c hba_file=/etc/pg/pg_hba.conf \
    -c wal_level=replica -c max_wal_senders=5 -c max_replication_slots=5 -c max_slot_wal_keep_size=2GB \
    -c shared_buffers=96MB -c effective_cache_size=256MB -c max_connections=60 >/dev/null
}

case "$CMD" in
  init)
    install -d -m 755 "$CONF_DIR"
    if [ ! -s "$ENV_FILE" ]; then
      ( umask 077; printf 'POSTGRES_USER=%s\nPOSTGRES_DB=%s\nPOSTGRES_PASSWORD=%s\nREPLICATION_PASSWORD=%s\n' "$PG_USER" "$PG_DB" "$(openssl rand -hex 24)" "$(openssl rand -hex 24)" > "$ENV_FILE" )
      chmod 600 "$ENV_FILE"; echo "created $ENV_FILE (not shown)"
    else echo "$ENV_FILE exists — left alone"; fi
    cat > "$CONF_DIR/pg_hba.conf" <<HBA
# bridge-pg (infra/bridge-cloud/bridge-pg.sh): who may connect. Nothing else is listed, so nothing else gets in.
local   all          all                            trust
host    all          all          127.0.0.1/32      scram-sha-256
# the bridge backend runs in a swarm container: its connection to 10.77.0.1:5433 leaves through docker_gwbridge and arrives from a Docker range. Only this one database and this one role, and
# only addresses that exist inside this host (Postgres listens on 127.0.0.1 and the tunnel address, so nothing outside can send a packet from these ranges).
host    $PG_DB       $PG_USER     172.16.0.0/12     scram-sha-256
host    replication  replicator   $RED_ADDR/32      scram-sha-256
HBA
    chmod 644 "$CONF_DIR/pg_hba.conf"
    docker volume inspect "$VOLUME" >/dev/null 2>&1 || docker volume create "$VOLUME" >/dev/null
    if exists; then
      running || docker start "$NAME" >/dev/null
      echo "$NAME exists — left alone ($(docker inspect -f '{{.State.Status}}' "$NAME"))"
      # a changed pg_hba.conf (this run may have written a new one) is picked up without a restart
      running && q_ -c "select pg_reload_conf()" >/dev/null 2>&1 || true
    else
      run_container "$VOLUME"
      echo "$NAME started (listens on 127.0.0.1:$PORT and $WG_ADDR:$PORT)"
    fi
    ;;
  replication)
    running || { echo "$NAME is not running — init first" >&2; exit 1; }
    pw="$(envval REPLICATION_PASSWORD)"; [ -n "$pw" ] || { echo "no REPLICATION_PASSWORD in $ENV_FILE" >&2; exit 1; }
    # the password goes in on stdin, never on a command line
    psql_ <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replicator') THEN
    CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD '$pw';
  ELSE
    ALTER ROLE replicator WITH REPLICATION LOGIN PASSWORD '$pw';
  END IF;
END
\$\$;
SQL
    echo "role replicator: ok"
    q_ -c "SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_replication_slots WHERE slot_name='$SLOT') THEN 'slot exists: $SLOT' ELSE (SELECT 'slot created: ' || slot_name FROM pg_create_physical_replication_slot('$SLOT')) END"
    ;;
  load)
    running || { echo "$NAME is not running — init first" >&2; exit 1; }
    replace=0; [ "${2:-}" = --replace ] && replace=1
    tables="$(q_ -c "select count(*) from information_schema.tables where table_schema='public'")"
    if [ "$tables" -gt 0 ] && [ "$replace" = 0 ]; then
      echo "REFUSED: the database already has $tables tables — pass --replace to overwrite them" >&2; exit 1
    fi
    flags=(--no-owner --no-acl --exit-on-error); [ "$replace" = 1 ] && flags+=(--clean --if-exists)
    docker exec -i "$NAME" pg_restore -p "$PORT" -U "$PG_USER" -d "$PG_DB" "${flags[@]}"
    echo "loaded: $(q_ -c "select count(*) from information_schema.tables where table_schema='public'") tables"
    ;;
  counts)
    running || { echo "$NAME is not running" >&2; exit 1; }
    if [ "${2:-}" = --deep ]; then
      sql="select format('select %L::text || chr(124) || coalesce(md5(string_agg(t::text, chr(1) order by t::text)), %L) from %I t', tablename, 'empty', tablename) from pg_tables where schemaname = 'public' order by tablename \\gexec"
    else
      sql="select format('select %L::text || chr(124) || count(*) from %I', tablename, tablename) from pg_tables where schemaname = 'public' order by tablename \\gexec"
    fi
    printf '%s\n' "$sql" | docker exec -i "$NAME" psql -p "$PORT" -U "$PG_USER" -d "$PG_DB" -At
    ;;
  standby-from)
    host="${2:-}"; port="${3:-}"; slot="${4:-}"
    printf '%s' "$host" | grep -Eq '^[A-Za-z0-9.-]+$' && printf '%s' "$port" | grep -Eq '^[0-9]{2,5}$' && printf '%s' "$slot" | grep -Eq '^[a-z0-9_]{1,40}$' || { echo "usage: standby-from <host> <port> <slot>" >&2; exit 2; }
    pw="$(envval REPLICATION_PASSWORD)"; [ -n "$pw" ] || { echo "no REPLICATION_PASSWORD in $ENV_FILE" >&2; exit 1; }
    stamp="$(date -u +%Y%m%dT%H%M%SZ)"; newvol="${NAME//-/_}_${stamp}"
    # the old database is NEVER deleted: its container is stopped and renamed, its volume stays (it holds what the VM wrote after the home took the lead's last message — evidence, not garbage)
    if exists; then docker stop "$NAME" >/dev/null; docker rename "$NAME" "${NAME}-diverged-${stamp}"; echo "the old $NAME is kept as ${NAME}-diverged-${stamp} (volume $VOLUME untouched)"; fi
    docker volume create "$newvol" >/dev/null
    docker run --rm -v "$newvol":/d "$IMAGE" sh -c 'chown 70:70 /d && chmod 700 /d'
    echo "base backup from ${host}:${port} (slot ${slot}) into ${newvol}..."
    PGPASSWORD="$pw" docker run --rm --user postgres --network host -e PGPASSWORD -v "$newvol":/var/lib/postgresql/data "$IMAGE" \
      pg_basebackup -h "$host" -p "$port" -U replicator -D /var/lib/postgresql/data -R -X stream -S "$slot" -P -c fast
    install -d -m 755 "$CONF_DIR"; ( umask 022; printf '%s\n' "$newvol" > "$CONF_DIR/volume" )
    VOLUME="$newvol"; run_container "$VOLUME"
    echo "$NAME started as a STANDBY of $host:$port on $newvol (volume name kept in $CONF_DIR/volume)"
    ;;
  own-term)
    running || { echo "$NAME is not running" >&2; exit 1; }
    if [ "${2:-}" = set ]; then
      site="${3:-}"; epoch="${4:-}"
      printf '%s' "$site" | grep -Eq '^[a-z0-9_-]{1,16}$' || { echo "usage: own-term set <site> <epoch> (site: letters, digits, - _)" >&2; exit 2; }
      printf '%s' "$epoch" | grep -Eq '^[0-9]{1,9}$' || { echo "usage: own-term set <site> <epoch> (epoch: a whole number)" >&2; exit 2; }
      q_ -c "update site_leader set epoch = $epoch, site = '$site', \"updatedAt\" = now() where id = 1" >/dev/null
    fi
    q_ -F '|' -c "select epoch, site from site_leader where id = 1"
    ;;
  status)
    docker ps -a -f "name=^${NAME}\$" --format 'container: {{.Names}} {{.Status}}'
    running || exit 1
    q_ -F '|' -c "select 'version', split_part(version(), ' ', 2)" -c "select 'in_recovery', pg_is_in_recovery()" \
      -c "select 'replica', application_name, state, coalesce(pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn), -1)::bigint from pg_stat_replication" \
      -c "select 'slot', slot_name, active from pg_replication_slots" -c "select 'size', pg_size_pretty(pg_database_size('$PG_DB'))"
    ;;
esac
