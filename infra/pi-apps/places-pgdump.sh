#!/usr/bin/env bash
#
# Runs pg_dump / pg_restore INSIDE the current places-db container, so infra/backup/backup.sh can back up the database of the stack `places` (it has no published port, and its
# container's name changes with every task). backup.sh calls it as PG_DUMP and PG_RESTORE:
#
#   places-pgdump.sh pg_dump --format=custom --no-owner --dbname=postgresql://places@localhost:5432/places > db.dump
#   places-pgdump.sh pg_restore --list < db.dump
#
# No password is needed or stored: inside the container Postgres trusts its own loopback. Only these two tools can be run through it.
set -euo pipefail
tool="${1:-}"; shift || true
case "$tool" in pg_dump|pg_restore) ;; *) echo "usage: $0 pg_dump|pg_restore [args]" >&2; exit 2;; esac
c="$(docker ps -q -f name=places_places-db | head -1)"
[ -n "$c" ] || { echo "no running places-db container (stack places) on this board" >&2; exit 1; }
exec docker exec -i "$c" "$tool" "$@"
