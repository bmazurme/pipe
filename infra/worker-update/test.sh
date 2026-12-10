#!/usr/bin/env bash
#
# Tests for worker-update.sh and install.sh (a fake docker that keeps its containers in a JSON file, fake curl / flock / systemctl; nothing real is touched):  bash infra/worker-update/test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN" "$T/etc" "$T/state"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -12; fi; }
LOG="$T/calls.log"; export LOG FAKE_DOCKER="$T/docker.json"
command -v python3 >/dev/null || { echo "python3 is needed"; exit 1; }

printf '#!/usr/bin/env bash\nexit 0\n' > "$BIN/flock"
printf '#!/usr/bin/env bash\necho "systemctl $*" >> "$LOG"\n' > "$BIN/systemctl"
printf '#!/usr/bin/env bash\necho "notify $*" >> "%s/notified"\n' "$T" > "$T/notify"
cp "$HERE/fake-docker.py" "$BIN/docker"
cat > "$BIN/curl" <<SH
#!/usr/bin/env bash
url=""; for a in "\$@"; do case "\$a" in http*) url="\$a";; esac; done
echo "curl \$url" >> "$LOG"
[ -z "\${FAKE_GHCR_DOWN:-}" ] || exit 22
case "\$url" in
  https://ghcr.io/token*) echo '{"token":"t"}' ;;
  https://ghcr.io/v2/*/manifests/stable) printf 'HTTP/2 200\r\ndocker-content-digest: %s\r\n\r\n' "\$(cat $T/published)" ;;
esac
SH
cat > "$T/cosign" <<SH
#!/usr/bin/env bash
echo "cosign \$*" >> "$LOG"; [ -z "\${FAKE_COSIGN_FAIL:-}" ] || { echo "no matching signatures" >&2; exit 1; }
SH
command -v timeout >/dev/null || printf '#!/usr/bin/env bash\nshift\nexec "$@"\n' > "$BIN/timeout"   # macOS has none; the boards and CI do
chmod +x "$BIN"/* "$T/notify" "$T/cosign"

OLD=sha256:old1; NEW=sha256:new2; NEWER=sha256:new3; R=ghcr.io/o/pipe-worker
# one worker as the «Add worker» dialog makes it, plus things that must be left alone: the stack's Swarm worker, the VM's restricted one, an unrelated container
reset() {
  rm -rf "$T/state" "$T/notified"; mkdir -p "$T/state"; : > "$LOG"; echo "$NEW" > "$T/published"
  python3 - "$FAKE_DOCKER" <<PY
import json, sys
img = lambda d: {"digests": ["$R@" + d], "env": ["PATH=/usr/bin", "NODE_VERSION=22"], "cmd": ["node", "dist/index.js"]}
worker = lambda: {"image": "$R:stable", "image_id": "img-$OLD", "running": True, "restart": "unless-stopped", "stop_timeout": 900,
                  "env": ["PATH=/usr/bin", "NODE_VERSION=22", "WORKER_SHUTDOWN_GRACE_SEC=840", "BRIDGE_API_URL=https://api.bridge.example", "WORKER_ENROLL_CODE=brn_used"],
                  "host": {"NanoCpus": 2000000000, "Memory": 4294967296, "CpuShares": 512},
                  "mounts": [{"Type": "volume", "Name": "pipe-worker-pi-red-state", "Destination": "/app/.worker-state", "RW": True}]}
json.dump({"images": {"img-$OLD": img("$OLD"), "img-other": {"digests": ["nginx@sha256:x"], "env": []}},
           "containers": {"pipe-worker-pi-red": worker(),
                          "bridgew_worker.1.abc": dict(worker(), labels={"com.docker.swarm.service.name": "bridgew_worker"}),
                          "pipe-worker-vm": worker(),
                          "web": {"image": "nginx:1", "image_id": "img-other", "running": True}}}, open(sys.argv[1], "w"))
PY
}
edit() { python3 - "$FAKE_DOCKER" "$1" <<'PY'
import json, sys
db = json.load(open(sys.argv[1])); exec(sys.argv[2]); json.dump(db, open(sys.argv[1], "w"))
PY
}
ctr() { python3 -c 'import json,sys; c=json.load(open(sys.argv[1]))["containers"].get(sys.argv[2]); print(json.dumps(c) if c else "")' "$FAKE_DOCKER" "$1"; }
WU() { : > "$LOG"; OWNER=o WORKER_UPDATE_STATE="$T/state" PIPE_ETC="$T/etc" NOTIFY_CMD="$T/notify" READY_WAIT_SECONDS=2 READY_POLL_SECONDS=1 READY_SETTLE_SECONDS=0 VERIFY_SIGNATURES="${VERIFY_SIGNATURES:-off}" bash "$HERE/worker-update.sh" "$@" > "$T/out" 2> "$T/err"; }

reset; edit 'db["containers"] = {k: v for k, v in db["containers"].items() if k != "pipe-worker-pi-red"}'; WU; code=$?
[ "$code" = 0 ] && grep -q 'no worker container' "$T/out" && ! grep -q '^curl' "$LOG" && [ -n "$(ctr bridgew_worker.1.abc)" ]; check "only the Swarm worker, the VM's and others: nothing done, the registry is not even asked" $?

reset; WU; code=$?; c="$(ctr pipe-worker-pi-red)"; run="$(cat "$LOG.run" 2>/dev/null)"
[ "$code" = 0 ] && printf '%s' "$c" | grep -q "\"image\": \"$R@$NEW\"" && printf '%s' "$c" | grep -q '"running": true' && [ -z "$(ctr pipe-worker-pi-red-prev)" ]; check "an idle worker on an older image is recreated on the published digest, the old container removed" $?
printf '%s\n' "$run" | grep -qx 'pipe-worker-pi-red-state:/app/.worker-state' && printf '%s\n' "$run" | grep -qx 'BRIDGE_API_URL=https://api.bridge.example' && printf '%s\n' "$run" | grep -qx 'WORKER_SHUTDOWN_GRACE_SEC=840' \
  && printf '%s\n' "$run" | grep -qx 'unless-stopped' && printf '%s\n' "$run" | grep -qx 900 && printf '%s\n' "$run" | grep -qx 2 && printf '%s\n' "$run" | grep -qx 4294967296 && printf '%s\n' "$run" | grep -qx 512; check "…with the same state volume (its key), the owner's environment, restart policy, stop timeout, cpus, memory, cpu shares" $?
! printf '%s\n' "$run" | grep -q 'WORKER_ENROLL_CODE' && ! printf '%s\n' "$run" | grep -q 'NODE_VERSION=22\|PATH='; check "…but not the used enrolment code, nor the old image's own environment (the new image brings its own)" $?
grep -q "updated to ${NEW:0:19}" "$T/notified" && grep -q "pipe-worker-pi-red" "$T/notified"; check "…and the owner is told" $?
c="$(ctr bridgew_worker.1.abc)$(ctr pipe-worker-vm)"; printf '%s' "$c" | grep -q "img-$OLD" && ! grep -q 'rename bridgew\|rename pipe-worker-vm ' "$LOG"; check "the Swarm task and the VM's restricted worker are never touched" $?

WU; code=$?; [ "$code" = 0 ] && ! grep -q 'docker pull\|docker run' "$LOG"; check "already on the published digest: nothing pulled, nothing restarted" $?
reset; edit 'db["containers"]["bridgew_worker.1.abc"]["image_id"] = "img-x"; db["containers"]["pipe-worker-vm"]["image_id"] = "img-x"; db["images"]["img-x"] = db["images"]["img-other"]'; WU
python3 -c 'import json,sys; sys.exit("img-'"$OLD"'" in json.load(open(sys.argv[1]))["images"])' "$FAKE_DOCKER"; check "after an update the previous image is removed (small disks)" $?
reset; WU; python3 -c 'import json,sys; sys.exit("img-'"$OLD"'" not in json.load(open(sys.argv[1]))["images"])' "$FAKE_DOCKER"; check "…but not while another container still runs it" $?

reset; FAKE_GHCR_DOWN=1 WU; code=$?
[ "$code" = 0 ] && grep -q 'GHCR unreachable' "$T/out" && ctr pipe-worker-pi-red | grep -q "img-$OLD"; check "GHCR does not answer: the worker keeps its image and keeps running" $?

reset; edit 'db["containers"]["pipe-worker-pi-red"]["top"] = ["node dist/index.js", "xray run -config x", "claude -p fix"]'; WU; code=$?
[ "$code" = 0 ] && grep -q 'busy' "$T/out" && ! grep -q 'docker rename\|docker pull' "$LOG" && [ -f "$T/state/busy-since-pipe-worker-pi-red" ]; check "a worker with a job in it is not restarted; the update waits" $?
echo $(( $(date +%s) - 25 * 3600 )) > "$T/state/busy-since-pipe-worker-pi-red"; WU; WU
[ "$(grep -c 'busy the whole time' "$T/notified")" = 1 ]; check "busy for 24 h: the owner is told once, nothing is forced" $?

reset; FAKE_TOP_FAIL=1 WU; code=$?
[ "$code" = 0 ] && grep -q 'busy' "$T/out" && ! grep -q 'docker rename\|docker pull' "$LOG" && ctr pipe-worker-pi-red | grep -q "img-$OLD"; check "docker top does not answer: the worker counts as busy, never restarted blind" $?
grep -q 'docker top pipe-worker-pi-red -eo pid,args' "$LOG"; check "…and it is asked with a PID column (docker refuses -eo args alone)" $?

reset; edit 'db["containers"]["pipe-worker-pi-red"]["top"] = ["node dist/index.js", "xray run -config /app/.worker-state/xray-tunnel.json"]'; WU
ctr pipe-worker-pi-red | grep -q "$R@$NEW"; check "the worker process and its xray tunnel alone count as idle" $?

reset; FAKE_BAD="$NEW" WU; code=$?; c="$(ctr pipe-worker-pi-red)"
[ "$code" = 1 ] && printf '%s' "$c" | grep -q "img-$OLD" && printf '%s' "$c" | grep -q '"running": true' && printf '%s' "$c" | grep -q '"restart": "unless-stopped"' && [ -z "$(ctr pipe-worker-pi-red-prev)" ]; check "a new image that does not log «ready»: the previous container is back under its name, running, with its restart policy" $?
grep -q "$NEW" "$T/state/failed.txt" && grep -q 'did not come up ready' "$T/notified"; check "…the failed digest is remembered and the owner told" $?
FAKE_BAD="$NEW" WU; code=$?; [ "$code" = 0 ] && grep -q 'already failed' "$T/out" && ! grep -q 'docker rename' "$LOG"; check "…and it is not tried again" $?
echo "$NEWER" > "$T/published"; WU; ctr pipe-worker-pi-red | grep -q "$R@$NEWER"; check "…but a newer one is" $?

reset; FAKE_PULL_FAIL=1 WU; code=$?; [ "$code" = 0 ] && ctr pipe-worker-pi-red | grep -q "img-$OLD" && ! grep -q 'docker rename' "$LOG"; check "the pull fails: the worker is not stopped at all" $?

reset; edit 'db["containers"]["pipe-worker-pi-red"]["host"]["CapAdd"] = ["NET_ADMIN"]'; WU; WU; code=$?
[ "$code" = 0 ] && ctr pipe-worker-pi-red | grep -q "img-$OLD" && ! grep -q 'docker rename' "$LOG" && [ "$(grep -c 'cap-add NET_ADMIN' "$T/notified")" = 1 ]; check "a container made with something it cannot reproduce (cap-add) is not touched; the owner is told once" $?
reset; edit 'db["containers"]["pipe-worker-pi-red"]["host"]["PortBindings"] = {"80/tcp": [{}]}'; WU; ctr pipe-worker-pi-red | grep -q "img-$OLD" && grep -q 'published ports' "$T/notified"; check "…nor one with published ports" $?

reset; edit 'db["containers"]["pipe-worker-pi-red"]["running"] = False'; WU; code=$?
[ "$code" = 0 ] && grep -q 'not running' "$T/out" && ! grep -q 'docker start\|docker run' "$LOG"; check "a stopped worker stays stopped" $?

reset; edit 'db["containers"]["pipe-worker-pi-blue"] = dict(db["containers"]["pipe-worker-pi-red"], mounts=[{"Type": "volume", "Name": "pipe-worker-pi-blue-state", "Destination": "/app/.worker-state", "RW": True}])'; WU
ctr pipe-worker-pi-red | grep -q "$R@$NEW" && ctr pipe-worker-pi-blue | grep -q "$R@$NEW" && ctr pipe-worker-pi-blue | grep -q 'pipe-worker-pi-blue-state'; check "two workers on one machine: both updated, each with its own state volume" $?

reset; edit 'db["containers"]["pipe-worker-pi-red-prev"] = db["containers"].pop("pipe-worker-pi-red"); db["containers"]["pipe-worker-pi-red-prev"]["running"] = False; db["containers"]["pipe-worker-pi-red-prev"]["restart"] = "no"'; WU
c="$(ctr pipe-worker-pi-red)"; printf '%s' "$c" | grep -q '"running": true' && [ -z "$(ctr pipe-worker-pi-red-prev)" ] && grep -q 'cut off half-way' "$T/notified"; check "a pass cut off half-way (only <name>-prev left): the previous container is put back and started first" $?

reset; cp "$T/cosign" "$BIN/cosign"; FAKE_COSIGN_FAIL=1 VERIFY_SIGNATURES=enforce WU; code=$?
[ "$code" = 1 ] && ctr pipe-worker-pi-red | grep -q "img-$OLD" && grep -q 'signature does not verify' "$T/notified"; check "enforce + a signature that does not verify: nothing deployed, the owner told" $?
reset; FAKE_COSIGN_FAIL=1 VERIFY_SIGNATURES=warn WU; ctr pipe-worker-pi-red | grep -q "$R@$NEW" && grep -q "cosign verify --certificate-identity https://github.com/o/pipe/" "$LOG"; check "warn: checked against publish-images.yml's identity, updated anyway" $?
rm -f "$BIN/cosign"

reset; WU status; grep -q "published: $NEW" "$T/out" && grep -q 'container: pipe-worker-pi-red running=true' "$T/out" && ! grep -q 'bridgew_worker\|pipe-worker-vm' "$T/out"; check "status: what is published and which workers it keeps" $?

# --- install.sh
I() { : > "$LOG"; PIPE_LIB="$T/i/lib" PIPE_ETC="$T/i/etc" PIPE_SYSTEMD="$T/i/units" bash "$HERE/install.sh" "$@" > "$T/out" 2> "$T/err"; }
mkdir -p "$T/i/etc" "$T/i/units"; I; code=$?
[ "$code" = 0 ] && [ -x "$T/i/lib/worker-update.sh" ] && grep -q '^VERIFY_SIGNATURES=warn' "$T/i/etc/pipe-worker-update.env" && grep -q 'enable --now pipe-worker-update.timer' "$LOG"; check "install: the script, the settings, the timer enabled" $?
grep -q 'OnUnitActiveSec=15min' "$T/i/units/pipe-worker-update.timer" && grep -q 'RandomizedDelaySec=' "$T/i/units/pipe-worker-update.timer" && grep -q "ExecStart=$T/i/lib/worker-update.sh" "$T/i/units/pipe-worker-update.service"; check "install: every 15 min with a random delay, so boards do not restart their workers together" $?
echo 'NOTIFY_CMD=/x' >> "$T/i/etc/pipe-worker-update.env"; cp "$T/i/etc/pipe-worker-update.env" "$T/before"; I; cmp -s "$T/before" "$T/i/etc/pipe-worker-update.env"; check "install again: the settings are never overwritten" $?
I --remove; code=$?; [ "$code" = 0 ] && [ ! -e "$T/i/units/pipe-worker-update.timer" ] && [ ! -e "$T/i/lib/worker-update.sh" ] && [ -f "$T/i/etc/pipe-worker-update.env" ]; check "remove: timer and script gone, settings kept" $?

echo; echo "passed $NPASS, failed $NFAIL"; [ "$NFAIL" -eq 0 ]
