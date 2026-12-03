#!/usr/bin/env bash
#
# Moves the DATA of places (its database and its files) from the cloud VM to the board's `places` stack. Run on a workstation that can ssh to both; nothing is installed anywhere:
#
#   ./places-data.sh export  <vm>    <dir>    # reads the VM only: pg_dump of the database `places` and a stream of the files (covers, slides, avatars, …)
#   ./places-data.sh import  <board> <dir>    # on the primary board: the files first, then the API is stopped, the database restored, the API started again
#   ./places-data.sh restore-db <board> <dump>   # only the database, from a pg_dump custom file (e.g. a decrypted backup: age -d -i KEY db.dump.age > places.dump)
#   ./places-data.sh compare <vm> <board>     # exact row counts per table and object counts per bucket on both sides, side by side — «equal» or the difference
#
#   <vm> / <board> are ssh targets, e.g. bmazur@89.169.132.49 and pi@192.168.50.11. Keys: VM_SSH_OPTS (default «-i ~/.ssh/pipe_cloud_vm»), BOARD_SSH_OPTS.
#
# Both are repeatable: an export writes a new dump next to nothing it could damage (a half-written file never replaces a good one), an import overwrites what it finds (objects
# are put again, the dump restored with --clean). So the rehearsal and the real move are the same two commands; the real one is run after the VM's API has been stopped, so that
# nothing changes between the export and the switch.
# The files travel through the API's own container (it already has the minio client and the store's address): places-buckets.js is sent in on the command line.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
BOARD_SSH_OPTS="${BOARD_SSH_OPTS:-}"
VM_DOCKER="${VM_DOCKER:-sudo docker}"
BOARD_DOCKER="${BOARD_DOCKER:-docker}"
VM_PG_CONTAINER="${VM_PG_CONTAINER:-postgres}"
VM_DB_USER="${VM_DB_USER:-postgres}"
STACK=places
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=30)

die() { echo "$*" >&2; exit 1; }
vm_ssh() { local t="$1"; shift; # shellcheck disable=SC2086
  ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$t" "$@"; }
board_ssh() { local t="$1"; shift; # shellcheck disable=SC2086
  ssh "${SSH_BASE[@]}" $BOARD_SSH_OPTS "$t" "$@"; }
# `docker exec` of the places-buckets.js in the API's container, whose name is looked up on the host: <docker> <name filter> <mode> [-i]
# When no such container is running (the API was stopped so that nothing changes during the move), a throwaway container from the SERVICE's own image runs the same script with the
# service's MINIO_* settings (read from the service spec through an env file, never on a command line); it starts node only, not the API: nothing is written anywhere but to stdout.
js_exec() { # docker filter mode interactive
  local docker="$1" filter="$2" mode="$3" i="${4:-}" b64 svc
  b64="$(base64 < "$HERE/places-buckets.js" | tr -d '\n')"
  svc="${filter%%.*}"
  # shellcheck disable=SC2016
  printf 'c=$(%s ps -q -f name=%s | head -1); code="eval(Buffer.from('"'"'%s'"'"','"'"'base64'"'"').toString())"; if [ -n "$c" ]; then %s exec %s -e PLACES_MODE=%s -e PLACES_RUN=1 "$c" node -e "$code"; else img=$(%s service inspect %s --format "{{.Spec.TaskTemplate.ContainerSpec.Image}}") || { echo "no running container %s and no service of that name" >&2; exit 1; }; ef=$(umask 077; mktemp); %s service inspect %s --format "{{range .Spec.TaskTemplate.ContainerSpec.Env}}{{println .}}{{end}}" | grep "^MINIO_" > "$ef"; %s run --rm %s --network host --env-file "$ef" -e PLACES_MODE=%s -e PLACES_RUN=1 --entrypoint node "${img%%@*}" -e "$code"; r=$?; rm -f "$ef"; exit $r; fi' \
    "$docker" "$filter" "$b64" "$docker" "$i" "$mode" "$docker" "$svc" "$filter" "$docker" "$svc" "$docker" "$i" "$mode"
}
# the VM's sshd drops connections now and then (a banner timeout): a read-only step is simply tried again, from the start, into a fresh file
retry() { # outfile command...
  local out="$1" n; shift
  for n in 1 2 3 4; do
    if "$@" > "$out"; then return 0; fi
    [ "$n" = 4 ] || { echo "attempt $n failed — trying again in ${RETRY_PAUSE:-15}s" >&2; sleep "${RETRY_PAUSE:-15}"; }
  done
  return 1
}
sql_counts='select format($$select %L, count(*) from %I$$, tablename, tablename) from pg_tables where schemaname = $$public$$ order by tablename \gexec'

cmd_export() {
  local vm="${1:?usage: places-data.sh export <vm> <dir>}" dir="${2:?usage: places-data.sh export <vm> <dir>}"
  mkdir -p "$dir"
  echo "== database"
  retry "$dir/places.dump.part" vm_ssh "$vm" "$VM_DOCKER exec $VM_PG_CONTAINER pg_dump -U $VM_DB_USER -Fc --no-owner --no-acl places" || { rm -f "$dir/places.dump.part"; die "could not read the database from $vm"; }
  [ "$(head -c 5 "$dir/places.dump.part")" = PGDMP ] || { rm -f "$dir/places.dump.part"; die "the output is not a pg_dump custom archive — nothing written"; }
  mv "$dir/places.dump.part" "$dir/places.dump"; echo "places.dump: $(wc -c < "$dir/places.dump") bytes"
  echo "== files"
  retry "$dir/files.stream.part" vm_ssh "$vm" "$(js_exec "$VM_DOCKER" places_backend export)" || { rm -f "$dir/files.stream.part"; die "could not read the files from $vm"; }
  [ -s "$dir/files.stream.part" ] || { rm -f "$dir/files.stream.part"; die "the file stream is empty — nothing written"; }
  mv "$dir/files.stream.part" "$dir/files.stream"; echo "files.stream: $(wc -c < "$dir/files.stream") bytes (its last line says how many objects)"
  echo "exported to $dir"
}

cmd_import() {
  local board="${1:?usage: places-data.sh import <board> <dir>}" dir="${2:?usage: places-data.sh import <board> <dir>}"
  [ -s "$dir/places.dump" ] && [ -s "$dir/files.stream" ] || die "$dir has no places.dump / files.stream — run export first"
  board_ssh "$board" "$BOARD_DOCKER service ls --format '{{.Name}}' | grep -qx ${STACK}_places-back" || die "the stack $STACK is not running on $board — ./deploy-places.sh up first"
  echo "== files"
  board_ssh "$board" "$(js_exec "$BOARD_DOCKER" ${STACK}_places-back import -i)" < "$dir/files.stream"
  restore_db "$board" "$dir/places.dump"
  echo "imported. Check: ./places-data.sh compare <vm> $board"
}

restore_db() { # board dumpfile
  local board="$1" dump="$2" code=0
  echo "== database (the API is stopped while it is restored)"
  board_ssh "$board" "$BOARD_DOCKER service scale ${STACK}_places-back=0 >/dev/null"
  board_ssh "$board" "$BOARD_DOCKER exec -i \$($BOARD_DOCKER ps -q -f name=${STACK}_places-db | head -1) pg_restore -U places -d places --clean --if-exists --no-owner --no-acl --exit-on-error" < "$dump" || code=$?
  board_ssh "$board" "$BOARD_DOCKER service scale ${STACK}_places-back=1 >/dev/null"
  [ "$code" = 0 ] || die "pg_restore failed (exit $code) — the API was started again; the database may be half restored, run it again"
}

cmd_restore_db() {
  local board="${1:?usage: places-data.sh restore-db <board> <dump>}" dump="${2:?usage: places-data.sh restore-db <board> <dump>}"
  [ -s "$dump" ] && [ "$(head -c 5 "$dump")" = PGDMP ] || die "$dump is not a pg_dump custom archive (an encrypted backup must be decrypted first: age -d -i KEY db.dump.age > places.dump)"
  board_ssh "$board" "$BOARD_DOCKER service ls --format '{{.Name}}' | grep -qx ${STACK}_places-back" || die "the stack $STACK is not running on $board — ./deploy-places.sh up first"
  restore_db "$board" "$dump"
  echo "restored."
}

cmd_compare() {
  local vm="${1:?usage: places-data.sh compare <vm> <board>}" board="${2:?usage: places-data.sh compare <vm> <board>}" a b rc=0
  a="$(mktemp)"; b="$(mktemp)"; trap 'rm -f "$a" "$b"' RETURN
  { vm_ssh "$vm" "printf '%s\\n' '$sql_counts' | $VM_DOCKER exec -i $VM_PG_CONTAINER psql -U $VM_DB_USER -d places -At" | sed 's/^/db     /';
    vm_ssh "$vm" "$(js_exec "$VM_DOCKER" places_backend list)" | sed 's/^/files  /'; } | sort > "$a"
  { board_ssh "$board" "printf '%s\\n' '$sql_counts' | $BOARD_DOCKER exec -i \$($BOARD_DOCKER ps -q -f name=${STACK}_places-db | head -1) psql -U places -d places -At" | sed 's/^/db     /';
    board_ssh "$board" "$(js_exec "$BOARD_DOCKER" ${STACK}_places-back list)" | sed 's/^/files  /'; } | sort > "$b"
  [ -s "$a" ] && [ -s "$b" ] || die "one side answered nothing — cannot compare"
  if diff -u --label "VM" --label "board" "$a" "$b"; then echo "equal: $(grep -c '^db' "$a") tables, $(grep -c '^files' "$a") buckets"; else rc=1; echo "DIFFERENT (the lines starting with - are on the VM only, + on the board only)" >&2; fi
  return $rc
}

case "${1:-}" in
  export) shift; cmd_export "$@";;
  import) shift; cmd_import "$@";;
  restore-db) shift; cmd_restore_db "$@";;
  compare) shift; cmd_compare "$@";;
  *) sed -n '3,9p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac
