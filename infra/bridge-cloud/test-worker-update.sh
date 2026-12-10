#!/usr/bin/env bash
#
# Tests for worker-update.sh (fake docker / curl / flock, a stub worker-vm.sh; nothing real is touched):  bash infra/bridge-cloud/test-worker-update.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN" "$T/lib" "$T/etc" "$T/state"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -8; fi; }
LOG="$T/calls.log"; export LOG
command -v python3 >/dev/null || { echo "python3 is needed"; exit 1; }

printf '#!/usr/bin/env bash\nexit 0\n' > "$BIN/flock"
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
case "\$1" in
  ps) if printf '%s ' "\$@" | grep -q -- '-aq'; then [ -f "$T/ctr" ] && echo cid; else [ -f "$T/run" ] && echo cid; fi ;;
  top) case "\$*" in *pid,args*) ;; *) echo "Error response from daemon: Couldn't find PID field in ps output" >&2; exit 1;; esac
       [ -z "\${FAKE_TOP_FAIL:-}" ] || exit 1
       echo "PID                 COMMAND"; sed 's/^/4242                /' "$T/top" 2>/dev/null ;;
  logs) [ -n "\${FAKE_NO_READY:-}" ] || echo '{"msg":"pipe-worker ready"}' ;;
esac
exit 0
SH
cat > "$BIN/curl" <<SH
#!/usr/bin/env bash
url=""; for a in "\$@"; do case "\$a" in http*) url="\$a";; esac; done
echo "curl \$url" >> "$LOG"
[ -z "\${FAKE_GHCR_DOWN:-}" ] || exit 22
case "\$url" in
  https://ghcr.io/token*) echo '{"token":"t"}' ;;
  https://ghcr.io/v2/*/manifests/stable) printf 'HTTP/2 200\r\ndocker-content-digest: sha256:%s\r\n\r\n' "\$(cat $T/published)" ;;
esac
exit 0
SH
# the stub of worker-vm.sh: start re-pins what it is given (UPDATE=1 + WORKER_IMAGE), selftest fails for the digest in FAKE_BAD
cat > "$T/lib/worker-vm.sh" <<SH
#!/usr/bin/env bash
echo "worker-vm \$1 WORKER_IMAGE=\${WORKER_IMAGE:-} UPDATE=\${UPDATE:-}" >> "$LOG"
case "\$1" in
  start) [ -z "\${FAKE_START_FAIL:-}" ] || { echo "pull failed" >&2; exit 1; }
         printf 'WORKER_IMAGE_PINNED=%s\n' "\$WORKER_IMAGE" > "$T/etc/pipe-worker-vm.env"; : > "$T/ctr"; : > "$T/run" ;;
  selftest) if [ -n "\${FAKE_BAD:-}" ] && grep -q "\$FAKE_BAD" "$T/etc/pipe-worker-vm.env"; then echo "FAIL the host's own address, sshd (22): expected blocked, got 'open'"; exit 1; fi; echo "ok   all" ;;
esac
SH
cat > "$BIN/cosign" <<SH
#!/usr/bin/env bash
echo "cosign \$*" >> "$LOG"; [ -z "\${FAKE_COSIGN_FAIL:-}" ] || { echo "no matching signatures" >&2; exit 1; }
SH
command -v timeout >/dev/null || printf '#!/usr/bin/env bash\nshift\nexec "$@"\n' > "$BIN/timeout"   # macOS has none; the VM and CI do
chmod +x "$BIN"/* "$T/lib/worker-vm.sh"
NOCOSIGN=1   # cosign is only on PATH for the tests that ask for it

OLD=sha256:old1; NEW=sha256:new2
reset() { rm -rf "$T/state" "$T/top"; mkdir -p "$T/state"; : > "$LOG"; : > "$T/ctr"; : > "$T/run"; printf 'node dist/index.js\nxray run -config /app/.worker-state/xray-tunnel.json\n' > "$T/top"
  printf 'WORKER_IMAGE_PINNED=ghcr.io/o/pipe-worker@%s\n' "$OLD" > "$T/etc/pipe-worker-vm.env"; echo "$NEW" | sed 's/^sha256://' > "$T/published"; rm -f "$BIN/cosign.on"; }
WU() { : > "$LOG"; OWNER=o WORKER_UPDATE_STATE="$T/state" LIB="$T/lib" PIPE_ETC="$T/etc" READY_WAIT_SECONDS=2 READY_POLL_SECONDS=1 READY_SETTLE_SECONDS=0 VERIFY_SIGNATURES="${VERIFY_SIGNATURES:-off}" bash "$HERE/worker-update.sh" "$@" > "$T/out" 2> "$T/err"; }
pinned() { sed -n 's/^WORKER_IMAGE_PINNED=//p' "$T/etc/pipe-worker-vm.env"; }
mv "$BIN/cosign" "$T/cosign.off"; cosign_on() { cp "$T/cosign.off" "$BIN/cosign"; chmod +x "$BIN/cosign"; }; cosign_off() { rm -f "$BIN/cosign"; }

reset; rm -f "$T/etc/pipe-worker-vm.env"; WU; code=$?
[ "$code" = 0 ] && ! grep -q 'worker-vm start' "$LOG" && ! grep -q '^curl' "$LOG"; check "no pinned worker yet: nothing done, the registry is not even asked" $?

reset; rm -f "$T/ctr" "$T/run"; WU; code=$?
[ "$code" = 0 ] && ! grep -q 'worker-vm start' "$LOG"; check "a pin but no container: nothing done" $?

reset; echo "${OLD#sha256:}" > "$T/published"; WU; code=$?
[ "$code" = 0 ] && ! grep -q 'worker-vm start' "$LOG" && [ -f "$T/state/last-checked" ]; check "the pinned digest is the published one: nothing to do, the check is recorded" $?

reset; FAKE_GHCR_DOWN=1 WU; code=$?
[ "$code" = 0 ] && ! grep -q 'worker-vm start' "$LOG" && grep -q 'GHCR unreachable' "$T/out" && [ ! -f "$T/state/last-checked" ]; check "GHCR down: nothing done (exit 0), the worker stays on its digest, the check is NOT recorded" $?

reset; WU; code=$?
[ "$code" = 0 ] && grep -q "worker-vm start WORKER_IMAGE=ghcr.io/o/pipe-worker@$NEW UPDATE=1" "$LOG" && grep -q 'worker-vm selftest' "$LOG" && [ "$(pinned)" = "ghcr.io/o/pipe-worker@$NEW" ] && [ ! -f "$T/state/failed.txt" ] && grep -q 'updated to' "$T/state/alerts.log"; check "idle worker, newer image: restarted on EXACTLY that digest (not the tag), selftest run, alert says updated" $?
! grep -q 'docker \(stop\|rm\|kill\)' "$LOG"; check "the update goes only through worker-vm.sh start (no docker stop/rm of its own)" $?

reset; printf 'node dist/index.js\nxray run -config /app/.worker-state/xray-tunnel.json\nclaude -p --dangerously-skip-permissions\n' > "$T/top"; WU; code=$?
[ "$code" = 0 ] && ! grep -q 'worker-vm start' "$LOG" && [ -f "$T/state/busy-since" ] && grep -q 'busy' "$T/out" && [ "$(pinned)" = "ghcr.io/o/pipe-worker@$OLD" ]; check "a job (claude) is running: the worker is NOT restarted, the pin is unchanged" $?
printf 'node dist/index.js\nxray run -config /x\nnpm ci\n' > "$T/top"; WU; ! grep -q 'worker-vm start' "$LOG"; check "any other process (npm ci) counts as busy" $?
printf 'node dist/index.js\n' > "$T/top"; FAKE_TOP_FAIL=1 WU; ! grep -q 'worker-vm start' "$LOG" && grep -q 'busy' "$T/out"; check "docker top does not answer: counts as busy, never restarted blind" $?
grep -q 'docker top pipe-worker-vm -eo pid,args' "$LOG"; check "…and it is asked with a PID column (docker refuses -eo args alone)" $?
printf 'node dist/index.js\nxray run -config /x\nnpm ci\n' > "$T/top"
: > "$T/state/alerts.log"; echo $(( $(date +%s) - 25 * 3600 )) > "$T/state/busy-since"; WU; WU; [ "$(grep -c 'busy the whole time' "$T/state/alerts.log")" = 1 ] && ! grep -q 'worker-vm start' "$LOG"; check "busy for 24 h: told once, still not forced" $?
printf 'node dist/index.js\nxray run -config /app/.worker-state/xray-tunnel.json\n' > "$T/top"; WU; [ "$(pinned)" = "ghcr.io/o/pipe-worker@$NEW" ] && [ ! -f "$T/state/busy-since" ]; check "idle again: it updates, and the busy marker is cleared" $?

reset; FAKE_BAD=new2 WU; code=$?
[ "$code" = 1 ] && [ "$(pinned)" = "ghcr.io/o/pipe-worker@$OLD" ] && grep -q "worker-vm start WORKER_IMAGE=ghcr.io/o/pipe-worker@$OLD" "$LOG" && grep -q "^$NEW " "$T/state/failed.txt" && grep -q 'rolled back' "$T/state/alerts.log" && grep -q 'sshd' "$T/state/alerts.log"; check "a new image that fails the selftest: rolled back to the previous digest, remembered as failed, the owner told why" $?
WU; code=$?
[ "$code" = 0 ] && ! grep -q 'worker-vm start' "$LOG" && grep -q 'already failed' "$T/out"; check "the same failed image is not tried again" $?
echo new3 > "$T/published"; FAKE_BAD=zzz WU; code=$?
[ "$code" = 0 ] && [ "$(pinned)" = "ghcr.io/o/pipe-worker@sha256:new3" ] && [ ! -f "$T/state/failed.txt" ]; check "a NEWER image after a failure is tried, and a good one clears the failure" $?

reset; FAKE_NO_READY=1 WU; code=$?
[ "$code" = 1 ] && grep -q 'rolled back\|did not come up' "$T/state/alerts.log"; check "a worker that never logs «ready»: counted as failed" $?
reset; FAKE_START_FAIL=1 WU; code=$?
[ "$code" = 1 ] && grep -q 'did not come up proven AND the rollback' "$T/state/alerts.log"; check "the pull/start itself fails, and so does the rollback: the alert says the worker needs a hand" $?

reset; VERIFY_SIGNATURES=enforce WU; code=$?
[ "$code" = 1 ] && ! grep -q 'worker-vm start' "$LOG" && grep -q 'NOT deployed' "$T/state/alerts.log"; check "enforce without cosign: not updated, the owner told" $?
reset; cosign_on; VERIFY_SIGNATURES=enforce FAKE_COSIGN_FAIL=1 WU; code=$?
[ "$code" = 1 ] && ! grep -q 'worker-vm start' "$LOG"; check "enforce, signature does not verify: not updated" $?
reset; VERIFY_SIGNATURES=enforce WU; code=$?
[ "$code" = 0 ] && grep -q "cosign verify .*ghcr.io/o/pipe-worker@$NEW" "$LOG" && [ "$(pinned)" = "ghcr.io/o/pipe-worker@$NEW" ]; check "enforce, signature verifies: updated; the digest that was checked is the digest that runs" $?
reset; VERIFY_SIGNATURES=warn FAKE_COSIGN_FAIL=1 WU; code=$?
[ "$code" = 0 ] && [ "$(pinned)" = "ghcr.io/o/pipe-worker@$NEW" ] && grep -q 'updating anyway' "$T/out"; check "warn: a failing signature is logged and the update goes ahead (the same default as the bridge release timer)" $?
cosign_off

reset; rm -f "$T/run"; WU; code=$?
[ "$code" = 0 ] && ! grep -q 'worker-vm start' "$LOG" && grep -q 'stopped on purpose' "$T/out"; check "a worker the owner stopped stays stopped" $?

reset; WU status; code=$?
[ "$code" = 0 ] && grep -q '^pinned:' "$T/out" && grep -q '^published: sha256:new2' "$T/out" && ! grep -q 'worker-vm start' "$LOG"; check "status shows the pinned and the published digest and changes nothing" $?
WU bogus; [ "$?" = 2 ]; check "an unknown argument is usage, exit 2" $?

echo; echo "$NPASS passed, $NFAIL failed"; [ "$NFAIL" = 0 ]
