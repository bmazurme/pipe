#!/usr/bin/env bash
#
# Starts the throwaway Postgres a CI job needs on localhost:5432 and waits until it answers. Replaces the workflow `services:` block: that one
# can only pull from Docker Hub, with no fallback (see pull-postgres.sh for why that is not enough).
#
#   POSTGRES_DB=ntlstl-db-test bash infra/ci/start-postgres.sh
#
# POSTGRES_USER / POSTGRES_PASSWORD / POSTGRES_DB  default postgres / postgres / ntlstl-db-test (what bridge's e2e suite expects)
# PG_WAIT_SEC  how long to wait for it to accept connections (default 60)
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

PG_TAG="${PG_TAG:-postgres:16-alpine}"
USER_="${POSTGRES_USER:-postgres}"
PASS_="${POSTGRES_PASSWORD:-postgres}"
DB_="${POSTGRES_DB:-ntlstl-db-test}"
WAIT="${PG_WAIT_SEC:-60}"
NAME="${PG_CONTAINER:-ci-postgres}"

bash "$HERE/pull-postgres.sh" || exit 1

docker rm -f "$NAME" >/dev/null 2>&1
docker run -d --name "$NAME" -p 5432:5432 \
  -e POSTGRES_USER="$USER_" -e POSTGRES_PASSWORD="$PASS_" -e POSTGRES_DB="$DB_" \
  "$PG_TAG" >/dev/null || { echo "start-postgres: docker run failed (is port 5432 taken?)"; exit 1; }

for _ in $(seq 1 "$WAIT"); do
  if docker exec "$NAME" pg_isready -U "$USER_" -d "$DB_" >/dev/null 2>&1; then
    echo "start-postgres: $NAME is ready on localhost:5432 (db $DB_)"
    exit 0
  fi
  sleep 1
done

echo "start-postgres: $NAME did not become ready in ${WAIT}s. Its log:"
docker logs "$NAME" 2>&1 | tail -20
exit 1
