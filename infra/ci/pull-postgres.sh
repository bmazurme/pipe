#!/usr/bin/env bash
#
# Gets the Postgres image CI needs from the first registry that answers, and tags it `postgres:16-alpine`, so everything after this
# (`docker run postgres:16-alpine`, the infra scripts' own tests) finds it locally and pulls nothing.
#
# Why: Docker Hub rate-limits anonymous pulls per IP, and GitHub's runners share IPs — «429 Too Many Requests» from auth.docker.io then
# stopped every job that pulled `postgres:16-alpine` from Hub, whatever the change was (2026-12-16: bridge backend, regen, infra scripts on
# three PRs at once). A dependency with one source is a defect (CLAUDE.md, «A pool, never a single choice»): the pool is the mirrors first,
# Docker Hub last. A mirror serving a stale copy is harmless here — it is a throwaway test database, `16-alpine` is a moving tag either way.
#
#   bash infra/ci/pull-postgres.sh
#
# PG_IMAGES  space-separated candidates, tried in order (default below)
# PG_TAG     the local name the image gets (default postgres:16-alpine)
# PG_PULL_ROUNDS / PG_PULL_PAUSE  how many passes over the list, and the pause between them in seconds (default 2 / 5)
set -uo pipefail

PG_TAG="${PG_TAG:-postgres:16-alpine}"
PG_IMAGES="${PG_IMAGES:-mirror.gcr.io/library/postgres:16-alpine public.ecr.aws/docker/library/postgres:16-alpine docker.io/library/postgres:16-alpine}"
ROUNDS="${PG_PULL_ROUNDS:-2}"
PAUSE="${PG_PULL_PAUSE:-5}"

# already here (a runner that keeps images, a previous step): nothing to fetch
if docker image inspect "$PG_TAG" >/dev/null 2>&1; then
  echo "pull-postgres: $PG_TAG is already present"
  exit 0
fi

failed=()
for round in $(seq 1 "$ROUNDS"); do
  for image in $PG_IMAGES; do
    if docker pull "$image" >/dev/null 2>&1; then
      [ "$image" = "$PG_TAG" ] || docker tag "$image" "$PG_TAG" || continue
      echo "pull-postgres: $PG_TAG comes from $image"
      # the first choice did not work: say so in the run's summary, so a dead mirror is seen and not silently relied on
      [ "${#failed[@]}" -eq 0 ] || echo "::warning title=Postgres image::pulled from $image after: ${failed[*]}"
      exit 0
    fi
    failed+=("$image")
    echo "pull-postgres: $image did not answer (round $round of $ROUNDS)"
  done
  [ "$round" -lt "$ROUNDS" ] && sleep "$PAUSE"
done

echo "pull-postgres: no registry gave the Postgres image. Tried: $PG_IMAGES"
echo "pull-postgres: WHAT TO DO — open the failed job's log above: «429» is a rate limit (re-run the job in a few minutes); anything else is a registry outage — add another mirror to PG_IMAGES in infra/ci/pull-postgres.sh"
exit 1
