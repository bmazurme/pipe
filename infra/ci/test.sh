#!/usr/bin/env bash
#
# Tests for pull-postgres.sh and start-postgres.sh with a fake `docker` (no network, no daemon):  bash infra/ci/test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
PASS=0; FAILED=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then PASS=$((PASS + 1)); echo "ok   $1"; else FAILED=$((FAILED + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out"; fi; }

# fake docker: logs every call to $LOG; a pull of an image named in $DEAD (space-separated) fails; `image inspect` succeeds when $HAVE is the tag;
# `exec ... pg_isready` fails the first $NOT_READY times
cat > "$BIN/docker" <<'SH'
#!/usr/bin/env bash
echo "$*" >> "$LOG"
case "$1" in
  image) [ "${HAVE:-}" = "$3" ]; exit $? ;;
  pull) case " ${DEAD:-} " in *" $2 "*) exit 1;; esac ;;
  exec) n=$(cat "$READY_COUNT" 2>/dev/null || echo 0); echo $((n + 1)) > "$READY_COUNT"; [ "$n" -ge "${NOT_READY:-0}" ]; exit $? ;;
  logs) echo "fake postgres log" ;;
  run) [ -z "${RUN_FAILS:-}" ]; exit $? ;;
esac
exit 0
SH
chmod +x "$BIN/docker"
export LOG="$T/log" READY_COUNT="$T/ready" PG_PULL_PAUSE=0 PG_WAIT_SEC=3
M=mirror.gcr.io/library/postgres:16-alpine; E=public.ecr.aws/docker/library/postgres:16-alpine; H=docker.io/library/postgres:16-alpine
reset() { : > "$LOG"; rm -f "$READY_COUNT"; unset DEAD HAVE NOT_READY RUN_FAILS; }
pull() { bash "$HERE/pull-postgres.sh" > "$T/out" 2>&1; }

reset; pull; c=$?; [ $c -eq 0 ] && grep -q "pull $M" "$LOG" && ! grep -q "pull $E" "$LOG" && grep -q "tag $M postgres:16-alpine" "$LOG"
check "the first mirror answers: its image is pulled and tagged postgres:16-alpine, nothing else is tried" $?

reset; DEAD="$M" pull; c=$?; [ $c -eq 0 ] && grep -q "tag $E postgres:16-alpine" "$LOG" && grep -q "::warning" "$T/out"
check "the first mirror is down: the second is used, and a warning says so" $?

reset; DEAD="$M $E" pull; c=$?; [ $c -eq 0 ] && grep -q "tag $H postgres:16-alpine" "$LOG"
check "both mirrors are down: Docker Hub is the last resort" $?

reset; DEAD="$M $E $H" pull; c=$?; [ $c -eq 1 ] && grep -q "WHAT TO DO" "$T/out" && [ "$(grep -c '^pull ' "$LOG")" -eq 6 ]
check "everything is down: exit 1 after two passes over all three, with a «what to do» line" $?

reset; HAVE=postgres:16-alpine pull; c=$?; [ $c -eq 0 ] && ! grep -q '^pull ' "$LOG"
check "the image is already there: nothing is pulled" $?

reset; PG_IMAGES="postgres:16-alpine" pull; c=$?; [ $c -eq 0 ] && ! grep -q '^tag ' "$LOG"
check "an image that already has the local name is not tagged onto itself" $?

reset; PG_PULL_ROUNDS=1 DEAD="$M $E $H" pull; c=$?; [ $c -eq 1 ] && [ "$(grep -c '^pull ' "$LOG")" -eq 3 ]
check "PG_PULL_ROUNDS=1: one pass only" $?

start() { bash "$HERE/start-postgres.sh" > "$T/out" 2>&1; }

reset; POSTGRES_DB=ntlstl-db-test start; c=$?; [ $c -eq 0 ] && grep -q "^run -d --name ci-postgres -p 5432:5432 -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=ntlstl-db-test postgres:16-alpine" "$LOG"
check "start: runs the container with the e2e suite's database and port, and is ready" $?

reset; NOT_READY=2 start; c=$?; [ $c -eq 0 ] && [ "$(grep -c '^exec ' "$LOG")" -eq 3 ]
check "start: waits until pg_isready answers (3rd try)" $?

reset; NOT_READY=99 start; c=$?; [ $c -eq 1 ] && grep -q "did not become ready" "$T/out" && grep -q "fake postgres log" "$T/out"
check "start: never ready: exit 1 with the container's log" $?

reset; PG_PULL_ROUNDS=1 DEAD="$M $E $H" start; c=$?; [ $c -eq 1 ] && ! grep -q '^run ' "$LOG"
check "start: no image: exit 1 and nothing is run" $?

reset; RUN_FAILS=1 start; c=$?; [ $c -eq 1 ] && grep -q "docker run failed" "$T/out"
check "start: docker run fails (port taken): exit 1 with the reason" $?

echo; echo "passed $PASS, failed $FAILED"; [ "$FAILED" -eq 0 ]
