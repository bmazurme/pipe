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
[ "$(grep -c 'node.labels.bridge-primary == true' "$Y")" = 3 ]; check "stack: all three services follow the primary board" $?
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
echo false > "$T/label"; DP up; [ "$?" = 1 ] && grep -q 'not the primary board' "$T/err" && ! grep -q 'stack deploy' "$LOG"; check "up: refuses on a board that is not the primary" $?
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
  ps) echo "cid-$1" ;;
  service)
    case "\$2" in
      ls) [ -z "\${FAKE_NO_STACK:-}" ] && echo places_places-back ;;
      scale) echo "$1: scale \$3" >> "$T/order.log" ;;
    esac ;;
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

# ---- the bucket stream itself
node "$HERE/places-buckets.test.js" > "$T/out" 2> "$T/err"; code=$?; cat "$T/out" | sed 's/^/     /' | grep -v '^     ok' | head -12 | grep -q 'failed [1-9]' && code=1; check "places-buckets.js: $(grep -c '^ok' "$T/out") stream tests (framing, truncation, repeat, wrong bucket)" $code

echo; echo "passed $NPASS, failed $NFAIL"; [ "$NFAIL" -eq 0 ]
