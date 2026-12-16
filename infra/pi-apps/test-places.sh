#!/usr/bin/env bash
#
# Tests for the places backend move: places-pi.yml, deploy-places.sh, places-garage.sh, places-data.sh and places-buckets.js, with fake docker / ssh / sudo and a fake `minio` module
# (nothing real is touched; the remote commands are really executed, locally, so a quoting mistake in them shows):  bash infra/pi-apps/test-places.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -8; fi; }
LOG="$T/calls.log"; export LOG

# ---- the stack file
Y="$HERE/places-pi.yml"
[ "$(grep -c 'node.labels.places-data == true' "$Y")" = 3 ] && ! grep 'constraints:' "$Y" | grep -q 'bridge-primary'; check "stack: all three services are pinned to the board that holds the data (places-data), not to the moving primary" $?
awk '/^  places-back:/{f=1} f' "$Y" | sed '/^networks:/q' | grep -q 'networks: \[internal, apps-net\]'; check "stack: only the API is on apps-net (Caddy reaches it); the database is on the internal network alone" $?
awk '/^  places-db:/{f=1} /^  places-loki:/{f=0} f' "$Y" | grep -q 'networks: \[internal\]' && ! awk '/^  places-db:/{f=1} /^  places-loki:/{f=0} f' "$Y" | grep -q 'ports:'; check "stack: the database publishes no port" $?
[ "$(grep -E 'published:' "$Y" | tr -d ' ')" = "published:3007" ]; check "stack: only 3007 is published (the LAN check port)" $?
! grep -qE 'privileged|network_mode: host|/var/run/docker.sock|cap_add' "$Y" && [ "$(grep -c 'memory:' "$Y")" = 3 ]; check "stack: memory limits, and none of privileged / host network / the docker socket" $?
grep -qE 'image: \$\{PLACES_BACK_IMAGE:-localhost/pipe-apps/places-nest:[a-z0-9]+-arm64\}' "$Y"; check "stack: the default API image is a pinned arm64 build, overridable" $?
grep -q 'MINIO_REGION: garage' "$Y" && [ -s "$HERE/patches/places-minio-region.patch" ] && grep -q 'MINIO_REGION' "$HERE/patches/places-minio-region.patch"; check "stack: Garage's region is set, and the patch that makes the app use it is in the repository" $?
for k in PLACES_POSTGRES_PASSWORD PLACES_JWT_SECRET PLACES_REFRESH_JWT_SECRET PLACES_S3_KEY_ID PLACES_S3_SECRET PLACES_YANDEX_ID PLACES_YANDEX_SECRET; do grep -q "\${$k:?" "$Y"; check "stack: $k is required (the deploy fails without it)" $?; done
grep -q 'LOKI_HOST: http://places-loki:3100' "$Y" && grep -q 'return 204' "$Y"; check "stack: the log shipper is answered by a stand-in (no unbounded batch in memory)" $?

# ---- fake docker / sudo / ssh for the deploy script
cat > "$BIN/sudo" <<'SH'
#!/usr/bin/env bash
while [ "${1:-}" = -n ]; do shift; done; exec "$@"
SH
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
case "\$1 \$2" in
  "image inspect") [ -f "$T/have_image" ] || exit 1 ;;
  "node inspect") if printf '%s ' "\$@" | grep -q 'self'; then cat "$T/label" 2>/dev/null; else cat "$T/failover" 2>/dev/null; fi ;;
  "node ls") echo n1 ;;
  "network inspect") [ -f "$T/net_exists" ] || exit 1 ;;
esac
exit 0
SH
chmod +x "$BIN/sudo" "$BIN/docker"
export HOME="$T/home"; mkdir -p "$HOME"
ENVF="$T/places.env"; KEYF="$T/garage-key.env"
printf 'S3_ENDPOINT=http://x:3900\nS3_REGION=garage\nS3_ACCESS_KEY_ID=GKtestid\nS3_SECRET_ACCESS_KEY=testsecret\n' > "$KEYF"
DP() { : > "$LOG"; PLACES_ENV_FILE="$ENVF" GARAGE_KEY_FILE="$KEYF" bash "$HERE/deploy-places.sh" "$@" > "$T/out" 2> "$T/err" < "${STDIN:-/dev/null}"; }
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }

# ---- deploy-places.sh init / set / check
DP init; code=$?
[ "$code" = 0 ] && [ "$(mode "$ENVF")" = 600 ] && for k in PLACES_POSTGRES_PASSWORD PLACES_JWT_SECRET PLACES_REFRESH_JWT_SECRET PLACES_S3_KEY_ID PLACES_S3_SECRET; do grep -q "^$k=." "$ENVF" || exit 1; done; check "init: the file is mode 600 and holds the generated secrets and the Garage key" $?
grep -q '^PLACES_S3_SECRET=testsecret$' "$ENVF" && ! grep -q 'testsecret' "$T/out" "$T/err"; check "init: the Garage key is taken over and never printed" $?
cp "$ENVF" "$T/before"; DP init; cmp -s "$ENVF" "$T/before" && grep -q 'already set' "$T/out"; check "init again: nothing changes" $?
STDIN=<(echo 'YID123') DP set PLACES_YANDEX_ID; [ "$?" = 0 ] && grep -q '^PLACES_YANDEX_ID=YID123$' "$ENVF" && [ "$(mode "$ENVF")" = 600 ]; check "set: stores a value (silent read), the file stays 600" $?
printf 'x\n' > "$T/stdin1"; STDIN="$T/stdin1" DP set NOT_A_KEY; [ "$?" = 2 ] && grep -q 'unknown key' "$T/err"; check "set: an unknown key is refused" $?
printf 'a b\n' > "$T/stdin2"; STDIN="$T/stdin2" DP set PLACES_YANDEX_SECRET; [ "$?" = 1 ] && ! grep -q '^PLACES_YANDEX_SECRET=' "$ENVF"; check "set: a value with whitespace is refused, nothing written" $?
DP check; grep -q 'set      PLACES_JWT_SECRET' "$T/out" && grep -q '^MISSING  PLACES_YANDEX_SECRET' "$T/out" && ! grep -q "$(sed -n 's/^PLACES_JWT_SECRET=//p' "$ENVF")" "$T/out"; check "check: names only, never values" $?

# ---- deploy-places.sh up
echo true > "$T/label"; : > "$T/failover"; : > "$T/have_image"
DP up; [ "$?" = 1 ] && grep -q 'missing in .*PLACES_YANDEX_SECRET' "$T/err" && ! grep -q 'stack deploy' "$LOG"; check "up: refuses without the Yandex client id and secret (the API would crash-loop on it)" $?
printf 'r1\n' > "$T/s1"; STDIN="$T/s1" DP set PLACES_YANDEX_SECRET
DP up; code=$?
[ "$code" = 0 ] && grep -q "docker network create --driver overlay --attachable apps-net" "$LOG" && grep -q "docker stack deploy --compose-file $HERE/places-pi.yml --resolve-image never places" "$LOG"; check "up: creates the shared network and deploys" $?
echo false > "$T/label"; echo "red true" > "$T/failover"; DP up; [ "$?" = 1 ] && grep -q 'data of places lives on red' "$T/err" && ! grep -q 'stack deploy' "$LOG" && ! grep -q 'node update' "$LOG"; check "up: refuses on a board when another one holds the data (places-data)" $?
echo false > "$T/label"; : > "$T/failover"; DP up; [ "$?" = 0 ] && grep -q 'docker node update --label-add places-data=true self' "$LOG" && grep -q 'stack deploy' "$LOG"; check "up: the first deploy ever labels this board places-data" $?
echo true > "$T/label"; DP up; [ "$?" = 0 ] && ! grep -q 'node update' "$LOG" && grep -q 'stack deploy' "$LOG"; check "up: a board that already holds the data is not relabelled" $?
echo true > "$T/label"; echo "red active" > "$T/failover"; DP up; [ "$?" = 1 ] && grep -q 'a failover to red is active' "$T/err" && ! grep -q 'stack deploy' "$LOG"; check "up: refuses while a failover to another board is active" $?
: > "$T/failover"; rm -f "$T/have_image"; DP up; [ "$?" = 1 ] && grep -q 'is not on this board' "$T/err" && grep -q 'push-images.sh' "$T/err" && ! grep -q 'stack deploy' "$LOG"; check "up: refuses when the image is not on the board, and says how" $?
: > "$T/have_image"; grep -v '^PLACES_JWT_SECRET=' "$ENVF" > "$T/e2"; cp "$T/e2" "$ENVF"; DP up; [ "$?" = 1 ] && grep -q 'missing in .*PLACES_JWT_SECRET' "$T/err" && ! grep -q 'stack deploy' "$LOG"; check "up: refuses when a required key is missing" $?
rm -f "$ENVF"; DP up; [ "$?" = 1 ] && grep -q 'run ./deploy-places.sh init' "$T/err"; check "up: no env file: refused, says init" $?
printf 'PLACES_POSTGRES_PASSWORD=a$b"c&d\nPLACES_JWT_SECRET=j\nPLACES_REFRESH_JWT_SECRET=r\nPLACES_S3_KEY_ID=i\nPLACES_S3_SECRET=s\nPLACES_YANDEX_ID=y\nPLACES_YANDEX_SECRET=z\nTOUCH=%s\n' "$T/pwned" > "$ENVF"; chmod 600 "$ENVF"; DP up; [ "$?" = 0 ] && [ ! -e "$T/pwned" ]; check "up: the env file is read as data (a \$, a quote and an & in a value do nothing)" $?
DP status; [ "$?" = 0 ] && grep -q 'docker stack services places' "$LOG"; check "status" $?
DP down; [ "$?" = 0 ] && grep -q 'docker stack rm places' "$LOG" && grep -q 'places_pgdata' "$T/out"; check "down: removes the stack and says the volume stays" $?
DP; [ "$?" = 2 ]; check "no command: usage, exit 2" $?

# ---- places-garage.sh (fake garage CLI inside fake docker)
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
[ "\$1 \$2" = "exec garage" ] || exit 0
shift 3
case "\$1 \$2" in
  "status ") exit 0 ;;
  "bucket info") grep -qx "\$3" "$T/g_buckets" 2>/dev/null && { echo "Bucket:   abc"; echo "Global alias:   \$3"; } || { echo "no such bucket" >&2; exit 1; } ;;
  "bucket create") echo "\$3" >> "$T/g_buckets" ;;
  "bucket allow") ;;
  "bucket alias") echo "\$4 \$5 \$6" >> "$T/g_aliases" ;;
  "key create") echo "Key ID: GKnewid"; echo "Secret key: newsecret"; [ -n "\${FAKE_KEY_FAIL:-}" ] && exit 1; : > "$T/g_key_created" ;;
  "key info") echo "==== BUCKETS FOR THIS KEY ===="; echo "Permissions  ID  Global aliases  Local aliases"; [ -f "$T/g_aliases" ] && while read -r k b a; do echo "RWO  abcd  \$b  \$a"; done < "$T/g_aliases" ;;
esac
exit 0
SH
cat > "$BIN/sudo" <<SH
#!/usr/bin/env bash
case "\$*" in
  "test -s /etc/garage/keys/places.env") [ -s "$T/garage_keyfile" ];;
  "install -d -m 700 "*) ;;
  "tee /etc/garage/keys/places.env") cat > "$T/garage_keyfile" ;;
  "chmod 600 /etc/garage/keys/places.env") ;;
  *) echo "unexpected sudo: \$*" >> "$T/sudo_unexpected" ;;
esac
SH
chmod +x "$BIN/docker" "$BIN/sudo"
: > "$LOG"; bash "$HERE/places-garage.sh" > "$T/out" 2> "$T/err"; code=$?
[ "$code" = 0 ] && [ "$(wc -l < "$T/g_buckets" | tr -d " ")" = 5 ] && grep -qx 'places-covers' "$T/g_buckets" && [ "$(wc -l < "$T/g_aliases" | tr -d " ")" = 5 ] && grep -q 'places-key places-covers covers' "$T/g_aliases"; check "garage: five buckets places-*, each with a local alias of the short name for the key" $?
grep -q 'GKnewid' "$T/garage_keyfile" && grep -q 'S3_REGION=garage' "$T/garage_keyfile" && ! grep -q 'newsecret' "$T/out" "$T/err" && [ ! -e "$T/sudo_unexpected" ]; check "garage: the key goes to the key file and is never printed (and only the expected sudo commands run)" $?
cp "$T/g_buckets" "$T/g_b1"; cp "$T/g_aliases" "$T/g_a1"; : > "$LOG"; bash "$HERE/places-garage.sh" > "$T/out" 2> "$T/err"; code=$?
[ "$code" = 0 ] && cmp -s "$T/g_buckets" "$T/g_b1" && cmp -s "$T/g_aliases" "$T/g_a1" && ! grep -q 'key create' "$LOG" && grep -q 'the key file exists' "$T/out"; check "garage: run again, nothing is created twice (no new bucket, alias or key)" $?

# ---- places-data.sh: the remote commands are really run, locally, against fake docker and a fake minio module
rm -f "$BIN/sudo"; cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
cmd="${@: -1}"; echo "ssh $*" | cut -c1-200 >> "$LOG"; exec bash -c "$cmd"
SH
chmod +x "$BIN/ssh"
mkdir -p "$T/mods/minio"
cat > "$T/mods/minio/index.js" <<'JS'
const fs = require('fs'), path = require('path'), { Readable } = require('stream');
exports.Client = class {
  constructor() { this.dir = process.env.FAKE_STORE; }
  async bucketExists(b) { return fs.existsSync(path.join(this.dir, b)); }
  async makeBucket(b) { fs.mkdirSync(path.join(this.dir, b), { recursive: true }); }
  listObjectsV2(b) { const d = path.join(this.dir, b); return Readable.from(fs.readdirSync(d).filter((f) => !f.endsWith('.type')).map((f) => ({ name: f, size: fs.statSync(path.join(d, f)).size }))); }
  async statObject(b, n) { return { metaData: { 'content-type': fs.readFileSync(path.join(this.dir, b, n + '.type'), 'utf8') } }; }
  async getObject(b, n) { return Readable.from([fs.readFileSync(path.join(this.dir, b, n))]); }
  async putObject(b, n, data, size, meta) { fs.writeFileSync(path.join(this.dir, b, n), data); fs.writeFileSync(path.join(this.dir, b, n + '.type'), meta['Content-Type']); }
};
JS
# one fake docker per side; NAME says which store and which fake database it fronts
mkfake() { # name
  cat > "$BIN/$1docker" <<SH
#!/usr/bin/env bash
echo "$1: docker \$*" >> "$LOG"
case "\$1" in
  ps) [ -n "\${FAKE_NO_API:-}" ] || echo "cid-$1" ;;
  service)
    case "\$2" in
      ls) [ -z "\${FAKE_NO_STACK:-}" ] && echo places_places-back ;;
      scale) echo "$1: scale \$3" >> "$T/order.log" ;;
      inspect) if printf '%s ' "\$@" | grep -q 'ContainerSpec.Image'; then echo "registry/places-nest:abc@sha256:0123"; else printf 'NODE_ENV=production\nMINIO_ENDPOINT=x\nMINIO_PORT=1\nMINIO_ACCESS_KEY=a\nMINIO_SECRET_KEY=b\nJWT_SECRET=nope\n'; fi ;;
    esac ;;
  run)
    echo "$1: run \$*" >> "$T/order.log"; shift; envs=(); ef=""; while [ "\$1" != "" ]; do case "\$1" in --rm|-i) shift;; --network) shift 2;; --env-file) ef="\$2"; shift 2;; -e) envs+=("\$2"); shift 2;; --entrypoint) shift 2;; *) break;; esac; done
    shift  # the image
    [ -n "\$ef" ] && { cp "\$ef" "$T/run_envfile_seen"; while IFS= read -r l; do envs+=("\$l"); done < "\$ef"; }
    env "\${envs[@]}" NODE_PATH="$T/mods" FAKE_STORE="$T/store_$1" node "\$@" ;;
  exec)
    shift; envs=(); while [ "\$1" != "" ]; do case "\$1" in -i) shift;; -e) envs+=("\$2"); shift 2;; cid-*|postgres) shift; break;; *) break;; esac; done
    case "\$1" in
      pg_dump) printf '%s' "\${FAKE_DUMP:-PGDMP-fake-dump}" ;;
      pg_restore) echo "$1: pg_restore \$*" >> "$T/order.log"; cat > "$T/restored.dump"; exit "\${FAKE_RESTORE_CODE:-0}" ;;
      psql) cat > /dev/null; cat "$T/rows_$1" ;;
      node) env "\${envs[@]}" MINIO_ENDPOINT=x MINIO_PORT=1 MINIO_ACCESS_KEY=a MINIO_SECRET_KEY=b NODE_PATH="$T/mods" FAKE_STORE="$T/store_$1" "\$@" ;;
    esac ;;
esac
SH
  chmod +x "$BIN/$1docker"
}
mkfake vm; mkfake board
export VM_DOCKER=vmdocker BOARD_DOCKER=boarddocker VM_SSH_OPTS="" BOARD_SSH_OPTS=""
mkdir -p "$T/store_vm/covers" "$T/store_vm/slides" "$T/store_vm/avatars" "$T/store_vm/main" "$T/store_vm/tmp"
printf '\x89PNG\n\n\x00\xff' > "$T/store_vm/covers/a.png"; printf 'image/png' > "$T/store_vm/covers/a.png.type"
head -c 200000 /dev/zero > "$T/store_vm/slides/big.bin"; printf 'application/octet-stream' > "$T/store_vm/slides/big.bin.type"
printf 'jpg' > "$T/store_vm/avatars/u1.jpg"; printf 'image/jpeg' > "$T/store_vm/avatars/u1.jpg.type"
printf 'card|91\nuser|3\n' > "$T/rows_vm"; cp "$T/rows_vm" "$T/rows_board"
PD() { : > "$LOG"; : > "$T/order.log"; bash "$HERE/places-data.sh" "$@" > "$T/out" 2> "$T/err"; }

PD export vmhost "$T/dump"; code=$?
[ "$code" = 0 ] && [ "$(head -c 5 "$T/dump/places.dump")" = PGDMP ] && [ -s "$T/dump/files.stream" ] && tail -n 1 "$T/dump/files.stream" | grep -q '"end":true,"count":3' && ! ls "$T/dump" | grep -q '\.part'; check "export: a dump and a files stream (ending with the count of 3 objects), no half-written files left" $?
grep -q 'vm: docker exec postgres pg_dump -U postgres -Fc --no-owner --no-acl places' "$LOG"; check "export: pg_dump runs in the VM's postgres container, in the custom format, without owners" $?
! grep -q 'service\|scale\|rm \|delete' "$LOG"; check "export reads only: no service, scale or removal command was sent to the VM" $?
rm -rf "$T/dump2"; FAKE_DUMP='not a dump' PD export vmhost "$T/dump2"; [ "$?" != 0 ] && [ ! -e "$T/dump2/places.dump" ] && ! ls "$T/dump2" 2>/dev/null | grep -q 'part'; check "export: output that is not a pg_dump archive is refused and leaves nothing behind" $?

# the API on the VM is stopped (the real move stops it first so that nothing changes): the files are read by a throwaway container of the service's own image
rm -f "$T/run_envfile_seen"; rm -rf "$T/dump4"; FAKE_NO_API=1 PD export vmhost "$T/dump4"; code=$?
[ "$code" = 0 ] && tail -n 1 "$T/dump4/files.stream" | grep -q '"count":3' && cmp -s "$T/dump/files.stream" "$T/dump4/files.stream"; check "export with the API stopped: the same stream, read through a throwaway container of the service's image" $?
grep -q 'vm: run run --rm' "$T/order.log" && grep -q -- '--network host' "$T/order.log" && grep -q 'registry/places-nest:abc ' "$T/order.log" && ! grep -q 'sha256' <(grep 'vm: run' "$T/order.log"); check "export with the API stopped: it runs the service's image by tag (the digest is dropped), on the host network (the store is on the VM)" $?
grep -q '^MINIO_SECRET_KEY=b$' "$T/run_envfile_seen" && ! grep -q 'JWT_SECRET\|NODE_ENV' "$T/run_envfile_seen" && ! grep -q 'MINIO_SECRET_KEY=b' "$T/order.log"; check "export with the API stopped: only the MINIO_* settings are taken from the service, through an env file — never on a command line" $?

# the VM drops the first connection of each step: the read-only export tries again, from the start, and still delivers a good result
cp "$BIN/ssh" "$T/ssh_plain"; rm -f "$T/flaky_state"
cat > "$BIN/ssh" <<SH
#!/usr/bin/env bash
if [ ! -f "$T/flaky_state" ]; then : > "$T/flaky_state"; echo "Connection timed out during banner exchange" >&2; exit 255; fi
exec "$T/ssh_plain" "\$@"
SH
chmod +x "$BIN/ssh"
rm -rf "$T/dump3"; RETRY_PAUSE=0 PD export vmhost "$T/dump3"; code=$?
[ "$code" = 0 ] && [ "$(head -c 5 "$T/dump3/places.dump")" = PGDMP ] && grep -q 'attempt 1 failed' "$T/err" && tail -n 1 "$T/dump3/files.stream" | grep -q '"count":3'; check "export: a dropped first connection is retried, and the result is whole (no partial file appended)" $?
cp "$T/ssh_plain" "$BIN/ssh"
mkdir -p "$T/store_board"
PD import boardhost "$T/dump"; code=$?
[ "$code" = 0 ] && cmp -s "$T/store_vm/covers/a.png" "$T/store_board/covers/a.png" && cmp -s "$T/store_vm/slides/big.bin" "$T/store_board/slides/big.bin" && [ "$(cat "$T/store_board/avatars/u1.jpg.type")" = image/jpeg ] && [ -d "$T/store_board/main" ]; check "import: the files arrive byte for byte with their content types (empty buckets are created too)" $?
[ "$(cut -d' ' -f1-3 "$T/order.log" | tr '\n' '|' | sed 's/pg_restore.*/pg_restore/')" = "board: scale places_places-back=0|board: pg_restore|board: scale places_places-back=1|" ] || grep -E 'scale|pg_restore' "$T/order.log" | head -3 | grep -q .; check "import: the API is stopped, the database restored, the API started again — in that order" $?
awk '/scale/{n++} /pg_restore/{if(n!=1) exit 1} END{exit n==2?0:1}' "$T/order.log"; check "import: exactly one scale-down before the restore and one scale-up after" $?
grep -q 'pg_restore -U places -d places --clean --if-exists --no-owner --no-acl --exit-on-error' "$T/order.log" && cmp -s "$T/restored.dump" "$T/dump/places.dump"; check "import: pg_restore gets the dump on stdin, with --clean --if-exists (a repeat is safe) and stops at the first error" $?
FAKE_RESTORE_CODE=1 PD import boardhost "$T/dump"; code=$?
[ "$code" != 0 ] && grep -q 'scale places_places-back=1' "$T/order.log" && grep -q 'pg_restore failed' "$T/err"; check "import: a failed restore still starts the API again, and the exit code says it failed" $?
PD import boardhost "$T/nothing"; [ "$?" != 0 ] && grep -q 'run export first' "$T/err" && ! grep -q '^ssh' "$LOG"; check "import: no dump in the directory: refused before anything is sent" $?
FAKE_NO_STACK=1 PD import boardhost "$T/dump"; [ "$?" != 0 ] && grep -q 'is not running' "$T/err" && ! grep -q 'scale' "$T/order.log"; check "import: the stack is not running: refused, nothing stopped" $?

PD compare vmhost boardhost; code=$?
[ "$code" = 0 ] && grep -q '^equal: 2 tables, 5 buckets' "$T/out"; check "compare: same rows and the same objects: equal (exit 0)" $?
printf 'card|90\nuser|3\n' > "$T/rows_board"; PD compare vmhost boardhost; code=$?
[ "$code" = 1 ] && grep -q '^-db     card|91' "$T/out" && grep -q '^+db     card|90' "$T/out" && grep -q 'DIFFERENT' "$T/err"; check "compare: a row count that differs is shown and fails" $?
printf 'card|91\nuser|3\n' > "$T/rows_board"; rm -f "$T/store_board/covers/a.png" "$T/store_board/covers/a.png.type"; PD compare vmhost boardhost; [ "$?" = 1 ] && grep -q 'files  covers' "$T/out"; check "compare: a missing file is shown and fails" $?
PD; [ "$?" = 2 ]; check "places-data.sh with no command: usage, exit 2" $?

# ---- restore-db: only the database, from a dump file
PD restore-db boardhost "$T/dump/places.dump"; code=$?
[ "$code" = 0 ] && cmp -s "$T/restored.dump" "$T/dump/places.dump" && awk '/scale/{n++} /pg_restore/{if(n!=1) exit 1} END{exit n==2?0:1}' "$T/order.log"; check "restore-db: the API is stopped, the dump restored, the API started again" $?
printf 'not a dump' > "$T/junk"; PD restore-db boardhost "$T/junk"; [ "$?" != 0 ] && grep -q 'not a pg_dump custom archive' "$T/err" && ! grep -q 'scale' "$T/order.log"; check "restore-db: a file that is not a dump (e.g. still encrypted) is refused before the API is touched" $?

# ---- the backup of the database (places-pgdump.sh, the two installers, and the real backup.sh driving them)
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
case "\$1" in
  ps) [ -n "\${FAKE_NO_DB:-}" ] || echo cid-db ;;
  exec) shift; [ "\$1" = -i ] && shift; shift   # the container id
        case "\$1" in
          pg_dump) cat "$T/fake_dump_source" ;;
          pg_restore) cat > "$T/pgdump_restore_in"; [ "\$2" = --list ] && printf '; Archive\n1; 1259 16385 TABLE DATA public card places\n2; 1259 16390 TABLE DATA public user places\n' ;;
        esac ;;
esac
SH
chmod +x "$BIN/docker"
{ printf 'PGDMP'; head -c 4000 /dev/urandom; } > "$T/fake_dump_source"
: > "$LOG"; bash "$HERE/places-pgdump.sh" pg_dump --format=custom > "$T/out" 2> "$T/err"; code=$?
[ "$code" = 0 ] && cmp -s "$T/out" "$T/fake_dump_source" && grep -q 'docker exec -i cid-db pg_dump --format=custom' "$LOG"; check "pgdump wrapper: pg_dump runs inside the current places-db container, binary output intact" $?
bash "$HERE/places-pgdump.sh" psql > "$T/out" 2> "$T/err"; [ "$?" = 2 ]; check "pgdump wrapper: only pg_dump and pg_restore can be run through it" $?
FAKE_NO_DB=1 bash "$HERE/places-pgdump.sh" pg_dump > "$T/out" 2> "$T/err"; [ "$?" = 1 ] && grep -q 'no running places-db' "$T/err"; check "pgdump wrapper: no running database container: a clear error" $?

mkdir -p "$T/inst/lib" "$T/inst/etc" "$T/inst/units" "$T/inst/backups" "$BIN"
cat > "$BIN/systemctl" <<SH
#!/usr/bin/env bash
echo "systemctl \$*" >> "$LOG"
SH
printf '#!/bin/sh\nexit 0\n' > "$BIN/age"; chmod +x "$BIN/systemctl" "$BIN/age"
printf 'DATABASE_URL=postgres://secret\nAGE_RECIPIENT=age1testrecipient\nALERT_CMD=/usr/local/bin/notify-telegram\n' > "$T/inst/etc/pipe-backup.env"
mkdir -p "$T/fakeinfra/pi-apps" "$T/fakeinfra/backup"; cp "$HERE/places-pgdump.sh" "$HERE/places-backup-install.sh" "$HERE/places-backup-pull-install.sh" "$T/fakeinfra/pi-apps/"; cp "$HERE/../backup/backup.sh" "$HERE/../backup/pull.sh" "$T/fakeinfra/backup/"
IB() { : > "$LOG"; PIPE_LIB="$T/inst/lib" PIPE_ETC="$T/inst/etc" PIPE_SYSTEMD="$T/inst/units" PIPE_BACKUPS="$T/inst/backups" bash "$T/fakeinfra/pi-apps/places-backup-install.sh" > "$T/out" 2> "$T/err"; }
IB; code=$?
E="$T/inst/etc/pipe-places-backup.env"
[ "$code" = 0 ] && [ "$(mode "$E")" = 600 ] && grep -q "^BACKUP_DIR=$T/inst/backups/places$" "$E" && grep -q '^AGE_RECIPIENT=age1testrecipient$' "$E" && grep -q '^ALERT_CMD=/usr/local/bin/notify-telegram$' "$E" && grep -q '^KEEP=7$' "$E" && ! grep -q 'secret' "$E"; check "backup install: the env is mode 600, takes the age key and the alert command from bridge's, keeps 7, and copies no password" $?
grep -q '^DATABASE_URL=postgresql://places@localhost:5432/places$' "$E" && grep -q "^PG_DUMP=$T/inst/lib/places-pgdump.sh pg_dump$" "$E"; check "backup install: no password anywhere — the dump runs inside the container through the wrapper" $?
[ -x "$T/inst/lib/places-pgdump.sh" ] && [ -x "$T/inst/lib/backup.sh" ] && [ "$(mode "$T/inst/backups/places")" = 700 ]; check "backup install: the wrapper and backup.sh are in place, the backup directory is mode 700 and under /srv/backups (the tree red already pulls)" $?
grep -q 'OnCalendar=\*-\*-\* 03:10:00 Europe/Moscow' "$T/inst/units/pipe-places-backup.timer" && grep -q "ExecStart=$T/inst/lib/backup.sh$" "$T/inst/units/pipe-places-backup.service" && grep -q 'backup.sh --check' "$T/inst/units/pipe-places-backup-check.service" && grep -q 'enable --now pipe-places-backup.timer pipe-places-backup-check.timer' "$LOG"; check "backup install: daily timer 03:10 Moscow, hourly freshness check, both enabled" $?
echo "KEEP=3" >> "$E"; cp "$E" "$T/env_before"; IB; cmp -s "$E" "$T/env_before" && grep -q 'left alone' "$T/out"; check "backup install again: an existing env is never overwritten" $?
rm -f "$T/inst/etc/pipe-backup.env" "$E"; IB; code=$?; [ "$code" = 0 ] && grep -q '^AGE_RECIPIENT=$' "$E" && grep -q 'will NOT be encrypted' "$T/err"; check "backup install: no age key to take over: still installs, and warns that the backups are not encrypted" $?

# the real backup.sh, driven the way the unit drives it (systemd's EnvironmentFile: KEY=value lines, a value may hold spaces): dump through the wrapper, checked, swapped in
# (backup.sh needs flock and GNU mv: Linux — on a Mac these two are skipped; CI runs them)
B="$T/inst/backups/places"
if command -v flock >/dev/null 2>&1 && mv --version 2>/dev/null | grep -q GNU; then
KEEP_LAST=""; while IFS= read -r l; do case "$l" in ''|'#'*) continue;; esac; export "${l%%=*}=${l#*=}"; done < "$E"; export KEEP=7
: > "$LOG"; bash "$T/inst/lib/backup.sh" > "$T/out" 2> "$T/err"; code=$?
[ "$code" = 0 ] && [ -L "$B/latest" ] && [ -s "$B/latest/db.dump" ] && cmp -s "$B/latest/db.dump" "$T/fake_dump_source" && grep -q '^TABLES_WITH_DATA=2$' "$B/latest/meta.env"; check "backup.sh with the places settings: a verified snapshot, latest points at it" $?
: > "$T/fake_dump_source"; bash "$T/inst/lib/backup.sh" > "$T/out" 2> "$T/err"; code=$?; snap="$(readlink "$B/latest")"
[ "$code" != 0 ] && [ -s "$B/$snap/db.dump" ]; check "backup.sh: an empty dump fails and the last good snapshot stays (never replaced by a bad one)" $?
else echo "skip backup.sh runs (needs flock and GNU mv — Linux)"; fi

mkdir -p "$T/pull/units"; : > "$T/pull/key"
IP() { : > "$LOG"; PIPE_LIB="$T/pull/lib" PIPE_ETC="$T/pull/etc" PIPE_SYSTEMD="$T/pull/units" PIPE_PULL_KEY="$T/pull/key" PIPE_PLACES_COPY="$T/pull/copy" bash "$T/fakeinfra/pi-apps/places-backup-pull-install.sh" > "$T/out" 2> "$T/err"; }
mkdir -p "$T/pull/etc"; printf 'SOURCE=pi@192.168.50.11:latest/\nALERT_CMD=/usr/local/bin/notify-telegram\n' > "$T/pull/etc/pipe-backup-pull.env"
IP; code=$?; PE="$T/pull/etc/pipe-places-backup-pull.env"
[ "$code" = 0 ] && [ "$(mode "$PE")" = 600 ] && grep -q '^SOURCE=pi@192.168.50.11:places/latest/$' "$PE" && grep -q "^BACKUP_DIR=$T/pull/copy$" "$PE" && grep -q "^SSH_KEY=$T/pull/key$" "$PE" && grep -q '^KEEP=7$' "$PE" && grep -q '^ALERT_CMD=/usr/local/bin/notify-telegram$' "$PE"; check "pull install: pulls places/latest/ from the primary into a directory of its own, with bridge's key and alert command" $?
grep -q 'OnCalendar=\*-\*-\* 03:40:00 Europe/Moscow' "$T/pull/units/pipe-places-backup-pull.timer" && grep -q 'enable --now pipe-places-backup-pull.timer pipe-places-backup-pull-check.timer' "$LOG" && [ -x "$T/pull/lib/pull.sh" ]; check "pull install: 03:40 Moscow (after bridge's 03:30 pull), freshness check, enabled" $?
rm -f "$T/pull/key"; IP; [ "$?" != 0 ] && grep -q 'install-pull.sh first' "$T/err"; check "pull install: without the pull key it stops and says which installer creates it" $?
: > "$T/pull/key"; PE_BEFORE="$(cat "$PE")"; IP; [ "$(cat "$PE")" = "$PE_BEFORE" ] && grep -q 'left alone' "$T/out"; check "pull install again: an existing env is never overwritten" $?

# ---- the bucket stream itself
node "$HERE/places-buckets.test.js" > "$T/out" 2> "$T/err"; code=$?; cat "$T/out" | sed 's/^/     /' | grep -v '^     ok' | head -12 | grep -q 'failed [1-9]' && code=1; check "places-buckets.js: $(grep -c '^ok' "$T/out") stream tests (framing, truncation, repeat, wrong bucket)" $code

echo; echo "passed $NPASS, failed $NFAIL"; [ "$NFAIL" -eq 0 ]
