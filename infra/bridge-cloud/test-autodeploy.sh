#!/usr/bin/env bash
#
# Tests for vm-autodeploy.sh, vm-autodeploy-install.sh and cloud-autodeploy.sh (fake docker / curl / flock / systemctl / ssh; nothing real is touched):  bash infra/bridge-cloud/test-autodeploy.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -8; fi; }
LOG="$T/calls.log"; export LOG
ord() { grep -n "$1" "$LOG" | head -1 | cut -d: -f1; }
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
command -v python3 >/dev/null || { echo "python3 is needed"; exit 1; }

# ---- fakes
printf '#!/usr/bin/env bash\nexit 0\n' > "$BIN/flock"
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
S="$T/svc"
case "\$1 \$2" in
  "service ls") [ -f "\$S/none" ] && exit 0
     echo "bridge_backend \$(cat \$S/running_b 2>/dev/null || echo 1)/\$(cat \$S/wanted_b 2>/dev/null || echo 1)"
     echo "bridge_frontend 1/1"; echo "other_service 1/1" ;;
  "service inspect") n="\$3"; k=f; [ "\$n" = bridge_backend ] && k=b
     case "\$*" in
       *UpdateStatus.StartedAt*) cat "\$S/started_\$k" 2>/dev/null ;;
       # Swarm's own view of the update: the state is "updating" at first; with FAKE_SWARM_ROLLBACK it then gives up, goes back to the previous image by itself and says rollback_completed
       *UpdateStatus.State*)
          if [ -n "\${FAKE_SWARM_ROLLBACK:-}" ] && [ "\$(cat "\$S/state_\$k" 2>/dev/null)" = updating ]; then
            c=\$(cat "\$S/polls_\$k" 2>/dev/null || echo 0); echo \$((c + 1)) > "\$S/polls_\$k"
            if [ "\$c" -ge 1 ]; then cp "\$S/prev_\$k" "\$S/img_\$k"; echo rollback_completed > "\$S/state_\$k"; fi
          fi
          cat "\$S/state_\$k" 2>/dev/null ;;
       *) case "\$n" in bridge_backend) cat "\$S/img_b";; bridge_frontend) cat "\$S/img_f";; esac ;;
     esac ;;
  "service update") img=""; name=""; while [ \$# -gt 0 ]; do case "\$1" in --image) img="\$2"; shift 2;; bridge_*) name="\$1"; shift;; *) shift;; esac; done
     [ -z "\${FAKE_UPDATE_FAIL:-}" ] || exit 1
     k=f; [ "\$name" = bridge_backend ] && k=b
     # an update to the image the service already has changes nothing (no new UpdateStatus), like the real one
     if [ "\$(cat "\$S/img_\$k")" != "\$img" ]; then
       cp "\$S/img_\$k" "\$S/prev_\$k"; printf '%s' "\$img" > "\$S/img_\$k"
       echo \$(( \$(cat "\$S/started_\$k" 2>/dev/null || echo 0) + 1 )) > "\$S/started_\$k"
       if [ -n "\${FAKE_UPDATE_STUCK:-}\${FAKE_SWARM_ROLLBACK:-}" ]; then echo updating > "\$S/state_\$k"; else echo completed > "\$S/state_\$k"; fi
     fi ;;
  # a manual rollback swaps the current and the previous spec, like the real one (so a second one would put the failed release BACK)
  "service rollback") k=f; [ "\$3" = bridge_backend ] && k=b
     if [ -f "\$S/prev_\$k" ]; then cur="\$(cat "\$S/img_\$k")"; cp "\$S/prev_\$k" "\$S/img_\$k"; printf '%s' "\$cur" > "\$S/prev_\$k"; fi
     echo rollback_completed > "\$S/state_\$k" ;;
  # the worker container: it exists when \$W/running does; \$W/procs is what is inside it (FAKE_TOP_FAIL: docker top does not answer)
  "ps -q") [ -f "$T/worker/running" ] && echo abc123 ;;
  "top pipe-worker-vm") [ -z "\${FAKE_TOP_FAIL:-}" ] || exit 1; echo "PID ARGS"; cat "$T/worker/procs" 2>/dev/null || echo "1 node dist/index.js" ;;
  "stop --time") [ -z "\${FAKE_STOP_FAIL:-}" ] || exit 1; rm -f "$T/worker/running" ;;
  "start pipe-worker-vm") [ -z "\${FAKE_START_FAIL:-}" ] || exit 1; : > "$T/worker/running" ;;
esac
exit 0
SH
cat > "$BIN/curl" <<SH
#!/usr/bin/env bash
url=""; for a in "\$@"; do case "\$a" in http*) url="\$a";; esac; done
echo "curl \$url" >> "$LOG"
if [ "\$url" != "\${url%/api/v1/loop/deploys}" ]; then   # a deploy report: the body is the --data argument, the key arrives on stdin (-K -)
  body=""; prev=""; for a in "\$@"; do [ "\$prev" = --data ] && body="\$a"; prev="\$a"; done
  stdin="\$(cat)"; echo "POST \$url" >> "$T/posts"
  case "\$url" in https://*) [ -z "\${FAKE_PUBLIC_DOWN:-}" ] || exit 22;; *) [ -z "\${FAKE_LOCAL_DOWN:-}" ] || exit 22;; esac
  printf '%s\n' "\$body" >> "$T/reports"; printf '%s' "\$stdin" > "$T/last_stdin"; exit 0
fi
case "\$url" in
  https://ghcr.io/token*) echo '{"token":"t"}' ;;
  https://ghcr.io/v2/*/manifests/stable) img="\$(echo "\$url" | sed 's|.*/\\(pipe-[a-z-]*\\)/manifests.*|\\1|')"; printf 'HTTP/2 200\r\ndocker-content-digest: sha256:%s-%s\r\n\r\n' "\$img" "\$(cat $T/ver)" ;;
  *"/actions/workflows/publish-images.yml/runs"*) [ -n "\${FAKE_GH_DOWN:-}" ] && exit 22; echo '{"workflow_runs":[{"head_sha":"abcdef0123456789abcdef0123456789abcdef01"}]}' ;;
  */compare/*|*/commits/*) cat "$T/commits.json" 2>/dev/null || echo '{"commits":[]}' ;;
  */issues/7) echo '{"labels":[{"name":"loop"},{"name":"risk:high"}]}' ;;
  http://127.0.0.1:3300/api/v1/health) [ -n "\${FAKE_UNHEALTHY:-}" ] && exit 22; echo '{"database":true}' ;;
  http://127.0.0.1:3300/api/v1/reports-release/signing) [ -f "$T/signing" ] || exit 22; cat "$T/signing" ;;
  http://127.0.0.1:3300/api/v1/health/leader) if [ -n "\${FAKE_LEADER_TRUE:-}" ]; then echo '{"leader":true}'; else echo '{"leader":false}'; fi ;;
  http://127.0.0.1:3305/) : ;;
esac
exit 0
SH
chmod +x "$BIN/flock" "$BIN/docker" "$BIN/curl"
# bridge-pg.sh stub: this database's own term
mkdir -p "$T/lib" "$T/svc" "$T/state"; printf '#!/usr/bin/env bash\ncat "%s/term"\n' "$T" > "$T/lib/bridge-pg.sh"; chmod +x "$T/lib/bridge-pg.sh"; echo "0|vm" > "$T/term"
SHA8=abcdef01
digests() { echo "sha256:pipe-bridge-backend-$(cat "$T/ver")" "sha256:pipe-bridge-frontend-$(cat "$T/ver")"; }
reset() { rm -rf "$T/state"; rm -f "$T/signing" "$T/posts" "$T/reports" "$T/last_stdin"; mkdir -p "$T/state"; rm -f "$T/svc/none" "$T/commits.json"; echo "0|vm" > "$T/term"; echo v1 > "$T/ver"; printf 'ghcr.io/o/pipe-bridge-backend:stable@sha256:old-b' > "$T/svc/img_b"; printf 'ghcr.io/o/pipe-bridge-frontend:stable@sha256:old-f' > "$T/svc/img_f"; echo 1 > "$T/svc/wanted_b"; echo 1 > "$T/svc/running_b"; rm -f "$T"/svc/{prev,started,state,polls}_*; : > "$LOG"; }
AD() { STATE_DIR="$T/state" LIB="$T/lib" MAX_WAIT_SECONDS=2 POLL_SECONDS=1 SETTLE_SECONDS=0 VERIFY_SIGNATURES="${VERIFY_SIGNATURES:-off}" SOAK_MINUTES="${SOAK_MINUTES:-0}" bash "$HERE/vm-autodeploy.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
updates() { grep -c 'docker service update' "$LOG" | tr -d ' '; }

# ---- nothing to do
reset; : > "$T/svc/none"; AD; code=$?; [ "$code" = 0 ] && grep -q 'no stack' "$T/out" && [ "$(updates)" = 0 ]; check "no stack «bridge» on the VM yet: nothing done (cloud-stack.sh deploys the first one)" $?
reset; echo 0 > "$T/svc/wanted_b"; AD; [ "$?" = 0 ] && grep -q 'wanted at 0 replicas' "$T/out" && [ "$(updates)" = 0 ] && ! grep -q ghcr.io "$LOG"; check "bridge_backend wanted at 0 (fenced / following the home): not deploying, GHCR is not even asked" $?
reset; FAKE_GH_DOWN=1 AD; [ "$?" = 0 ] && grep -q 'GitHub unreachable' "$T/out" && [ "$(updates)" = 0 ]; check "GitHub unreachable: nothing done, nothing changed" $?

# ---- up to date: what runs is the published release
reset; set -- $(digests); printf 'ghcr.io/o/pipe-bridge-backend:stable@%s' "$1" > "$T/svc/img_b"; printf 'ghcr.io/o/pipe-bridge-frontend:stable@%s' "$2" > "$T/svc/img_f"
AD; code=$?
[ "$code" = 0 ] && [ "$(updates)" = 0 ] && grep -q "^$SHA8 " "$T/state/version" && [ -f "$T/state/last-current" ] && grep -q "$SHA8" "$T/state/deployed.txt"; check "up to date (deployed by hand or from white's digests): recorded, the version file says the commit, «last-current» is touched, no update" $?
AD; [ "$?" = 0 ] && [ "$(updates)" = 0 ] && [ -z "$(cat "$T/out")" ]; check "a second pass says nothing and changes nothing" $?

# ---- a new release
reset; AD; code=$?
set -- $(digests)
[ "$code" = 0 ] && [ "$(updates)" = 2 ] && grep -q "docker service update --with-registry-auth --image ghcr.io/bmazurme/pipe-bridge-backend:stable@$1 --detach=true bridge_backend" "$LOG" && grep -q "pipe-bridge-frontend:stable@$2 --detach=true bridge_frontend" "$LOG"; check "a new release: backend and frontend are updated IN PLACE to the published digests (pinned), with the registry auth" $?
[ "$(ord 'bridge_backend$')" -lt "$(ord 'bridge_frontend$')" ] 2>/dev/null; check "the backend first, then the frontend" $?
! grep -q 'stack deploy' "$LOG"; check "the stack file is NOT reapplied (the fence lives there and changes only through cloud-stack.sh)" $?
grep -q "$SHA8" "$T/state/deployed.txt" && grep -q "^$SHA8 " "$T/state/version" && [ -f "$T/state/last-current" ]; check "success: deployed.txt, the version file and «last-current» are written" $?
grep -q 'deployed (still fenced, healthy)' "$T/state/alerts.log"; check "success is logged for the owner (alerts.log)" $?
printf '#!/usr/bin/env bash\nprintf "%%s\\n--\\n" "$1" >> "%s/sent"\n' "$T" > "$T/notify"; chmod +x "$T/notify"
reset; NOTIFY_LEVEL=all NOTIFY_CMD="$T/notify" AD; grep -q 'deployed (still fenced, healthy)' "$T/sent" && grep -q 'ЧТО СДЕЛАТЬ: ничего' "$T/sent"; check "the message that reaches Telegram says what to do (the owner's rule of 2026-12-11); the log keeps the message alone" $?
! grep -q 'ЧТО СДЕЛАТЬ' "$T/state/alerts.log"; check "…and alerts.log stays one line per message" $?
rm -f "$T/sent"; reset; NOTIFY_CMD="$T/notify" AD; [ ! -e "$T/sent" ] && grep -q 'deployed (still fenced, healthy)' "$T/state/alerts.log"; check "default level (alarms): a good release is in alerts.log, and Telegram hears nothing" $?
rm -f "$T/sent"; reset; FAKE_UPDATE_FAIL=1 NOTIFY_CMD="$T/notify" AD; grep -q 'did not' "$T/sent" && grep -q 'ЧТО СДЕЛАТЬ' "$T/sent"; check "default level (alarms): a release that did not hold still reaches Telegram, with what to do" $?
! grep -q 'loop/deploys' "$LOG"; check "no BRIDGE_API_KEY: nothing is reported to bridge (silent, the deploy is unaffected)" $?
! grep -qE 'docker (rm|run|pull|restart|kill|update)[^|]*pipe-worker|worker-vm.sh' "$LOG"; check "the worker container is never replaced here (that would kill a running job; worker-update.sh does it)" $?

# ---- a release that does not come up
reset; FAKE_UNHEALTHY=1 AD; code=$?
[ "$code" = 1 ] && grep -q 'docker service rollback bridge_backend' "$LOG" && grep -q 'docker service rollback bridge_frontend' "$LOG" && [ -s "$T/state/failed.txt" ] && [ ! -f "$T/state/last-current" ] && grep -q 'rolled back' "$T/state/alerts.log"; check "unhealthy: both services rolled back, the release remembered as failed, the alert logged, and «last-current» is NOT touched (the drift shows)" $?
grep -q 'ghcr.io/o/pipe-bridge-backend:stable@sha256:old-b' "$T/svc/img_b"; check "after the rollback the previous images are what runs" $?
AD; [ "$?" = 0 ] && grep -q 'already failed here' "$T/out" && [ "$(updates)" = 2 ]; check "the same failed release is not tried again on the next pass" $?
echo v2 > "$T/ver"; AD; [ "$(updates)" -ge 4 ]; check "a NEWER release is tried" $?
reset; FAKE_UPDATE_FAIL=1 AD; [ "$?" = 1 ] && grep -q 'docker service rollback' "$LOG" && [ -s "$T/state/failed.txt" ]; check "a service update that fails outright: rolled back, remembered" $?

KEY=SECRETKEY-xyz
rep() { sed -n "$1p" "$T/reports"; }
# ---- Swarm's own verdict (2026-12-25: the pass said «deployed (healthy)», Swarm rolled the backend back 2.5 minutes later)
reset; FAKE_SWARM_ROLLBACK=1 AD; code=$?
[ "$code" = 1 ] && [ -s "$T/state/failed.txt" ] && [ ! -f "$T/state/deployed.txt" ] && [ ! -f "$T/state/last-current" ] && grep -q 'Swarm rolled the update back' "$T/state/alerts.log"; check "Swarm rolls the update back by itself: NOT deployed, failed.txt is written, the owner is told" $?
! grep -q 'docker service rollback' "$LOG"; check "…and a second «docker service rollback» is NOT issued (it would swap the failed release back in)" $?
grep -q 'ghcr.io/o/pipe-bridge-backend:stable@sha256:old-b' "$T/svc/img_b" && grep -q 'ghcr.io/o/pipe-bridge-frontend:stable@sha256:old-f' "$T/svc/img_f"; check "…the previous images are what runs" $?
AD; [ "$?" = 0 ] && grep -q 'already failed here' "$T/out" && [ "$(updates)" = 2 ]; check "…and that release is not retried" $?
rm -f "$T/sent"; reset; FAKE_SWARM_ROLLBACK=1 NOTIFY_CMD="$T/notify" AD; grep -q 'ЧТО СДЕЛАТЬ' "$T/sent" && grep -q 'docker service ps bridge_backend' "$T/sent" && grep -q 'rollback_completed' "$T/sent"; check "…the Telegram message says what Swarm did and the exact commands to see why" $?
reset; BRIDGE_API_KEY=$KEY FAKE_SWARM_ROLLBACK=1 AD; rep 1 | grep -q '"result": "rolled_back"' && rep 1 | grep -q 'Swarm rolled the update back'; check "…and it is reported to bridge as rolled_back (not deployed)" $?
reset; FAKE_UPDATE_STUCK=1 AD; code=$?
[ "$code" = 1 ] && grep -q 'docker service rollback bridge_backend' "$LOG" && grep -q 'docker service rollback bridge_frontend' "$LOG" && [ -s "$T/state/failed.txt" ] && [ ! -f "$T/state/deployed.txt" ]; check "an update that is still «updating» when the time is out: not deployed, rolled back by hand" $?
# only the frontend changes: the backend's digest is already running, there is no update of ours to wait for
reset; set -- $(digests); printf 'ghcr.io/o/pipe-bridge-backend:stable@%s' "$1" > "$T/svc/img_b"; AD; code=$?
[ "$code" = 0 ] && grep -q "$SHA8" "$T/state/deployed.txt" && ! grep -q 'docker service rollback' "$LOG"; check "a release that changes only the frontend deploys (nothing to wait for on the unchanged backend)" $?
# the record lies: «deployed» was written, then Swarm took the release back
reset; AD; code=$?
[ "$code" = 0 ] && grep -q "$SHA8" "$T/state/deployed.txt"; check "(the release is recorded as deployed first)" $?
printf 'ghcr.io/o/pipe-bridge-backend:stable@sha256:old-b' > "$T/svc/img_b"; printf 'ghcr.io/o/pipe-bridge-frontend:stable@sha256:old-f' > "$T/svc/img_f"; : > "$LOG"
BRIDGE_API_KEY=$KEY AD; code=$?
[ "$code" = 1 ] && [ -s "$T/state/failed.txt" ] && [ ! -f "$T/state/deployed.txt" ] && [ ! -f "$T/state/version" ] && grep -q 'recorded as deployed, but the services run other images' "$T/state/alerts.log"; check "a record that says «deployed» while other images run is corrected on the next pass (failed, version dropped, owner told)" $?
rep 1 | grep -q '"result": "rolled_back"'; check "…and bridge is told it did not hold" $?
[ "$(updates)" = 0 ]; check "…without touching the services" $?
AD; [ "$?" = 0 ] && grep -q 'already failed here' "$T/out" && [ "$(updates)" = 0 ]; check "…and it is not tried again" $?
AD status; grep -q '^swarm update state: bridge_backend: ' "$T/out"; check "status shows what Swarm says about the last update" $?

# ---- the safety no other deploy has: the fence
reset; FAKE_LEADER_TRUE=1 AD; code=$?
[ "$code" = 1 ] && grep -q 'ROLLED BACK' "$T/state/alerts.log" && grep -q 'claim leadership' "$T/state/alerts.log" && grep -q 'docker service rollback bridge_backend' "$LOG" && [ -s "$T/state/failed.txt" ] && ! grep -q "$SHA8" "$T/state/deployed.txt" 2>/dev/null; check "a release that makes the standby VM say leader:true while its term is epoch 0 is ROLLED BACK and never «deployed»" $?
reset; echo "4|vm" > "$T/term"; FAKE_LEADER_TRUE=1 AD; [ "$?" = 0 ] && grep -q "$SHA8" "$T/state/deployed.txt"; check "when the VM really leads (its term is not 0) leader:true is right and the release goes out" $?

# ---- the soak (same decision as white's)
reset; now=$(date +%s); printf '{"commits":[{"commit":{"message":"feat: x (#7)","committer":{"date":"%s"}}}]}' "$(date -u -r $((now - 60)) +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$((now - 60))" +%Y-%m-%dT%H:%M:%SZ)" > "$T/commits.json"
SOAK_MINUTES=30 AD; [ "$?" = 0 ] && [ "$(updates)" = 0 ] && grep -q 'waits for its soak' "$T/state/alerts.log" && grep -q '#7(risk:high)' "$T/state/alerts.log"; check "a risky bot change merged a minute ago: the release WAITS (the VM stays in step with white), the owner is told once" $?
SOAK_MINUTES=30 AD; [ "$(grep -c 'waits for its soak' "$T/state/alerts.log")" = 1 ]; check "…and only once" $?
SOAK_MINUTES=30 AD now; [ "$(updates)" = 2 ]; check "now skips the soak for that pass" $?

# ---- signatures
reset; VERIFY_SIGNATURES=enforce AD; [ "$?" = 1 ] && grep -q 'NOT deployed' "$T/state/alerts.log" && [ "$(updates)" = 0 ]; check "VERIFY_SIGNATURES=enforce without cosign: NOT deployed, nothing changed" $?
reset; VERIFY_SIGNATURES=warn AD; [ "$?" = 0 ] && grep -q 'deploying anyway' "$T/out" && [ "$(updates)" = 2 ]; check "VERIFY_SIGNATURES=warn (the default): says so and deploys" $?

# ---- status
AD status; [ "$?" = 0 ] && grep -q '^deployed:' "$T/out" && grep -q '^published:' "$T/out" && grep -q 'up to date as of' "$T/out"; check "status: deployed / failed / published / the age of «up to date»" $?

# ---- reporting to bridge (site vm)
KEY=SECRETKEY-xyz
rep() { sed -n "$1p" "$T/reports"; }
reset; BRIDGE_API_KEY=$KEY AD; code=$?
[ "$code" = 0 ] && [ "$(wc -l < "$T/reports" | tr -d ' ')" = 1 ] && rep 1 | grep -q '"result": "deployed"' && rep 1 | grep -q '"sha": "abcdef0123456789abcdef0123456789abcdef01"' && rep 1 | grep -q '"site": "vm"'; check "a release that came up is reported: result deployed, the full sha, site vm" $?
[ "$(head -1 "$T/posts")" = "POST https://api.bridge.ntlstl.dev/api/v1/loop/deploys" ]; check "…to the public name first (it follows the leader)" $?
grep -q 'Authorization: Bearer SECRETKEY-xyz' "$T/last_stdin" && ! grep -q 'SECRETKEY' "$LOG" "$T/out" "$T/err"; check "…the key travels on curl's stdin, never in an argument, the log or the output" $?
reset; echo v1 > "$T/ver"; echo "oldrel 0123abcd 2026-01-01T00:00:00Z" > "$T/state/deployed.txt"; BRIDGE_API_KEY=$KEY AD
rep 1 | grep -q '"previousSha": "0123abcd"'; check "the release it replaced is sent as previousSha (bridge lists the PRs in between)" $?
reset; BRIDGE_API_KEY=$KEY FAKE_PUBLIC_DOWN=1 AD; code=$?
[ "$code" = 0 ] && [ "$(grep -c '^POST' "$T/posts")" = 2 ] && [ "$(tail -1 "$T/posts")" = "POST http://127.0.0.1:3300/api/v1/loop/deploys" ] && [ "$(wc -l < "$T/reports" | tr -d ' ')" = 1 ] && [ ! -e "$T/state/deploy-report.pending" ]; check "the public name does not answer from the VM: this VM's own backend takes the report (a second way, not a single one)" $?
reset; BRIDGE_API_KEY=$KEY FAKE_PUBLIC_DOWN=1 FAKE_LOCAL_DOWN=1 AD; code=$?
[ "$code" = 0 ] && grep -q "$SHA8" "$T/state/deployed.txt" && [ ! -s "$T/reports" ] && [ -s "$T/state/deploy-report.pending" ] && grep -q 'keeping it for later' "$T/out"; check "neither way takes it: the deploy is unaffected and the report is kept for later" $?
BRIDGE_API_KEY=$KEY AD; [ "$(wc -l < "$T/reports" | tr -d ' ')" = 1 ] && rep 1 | grep -q '"result": "deployed"' && [ ! -e "$T/state/deploy-report.pending" ]; check "the next pass sends the kept report and forgets it" $?
reset; BRIDGE_API_KEY=$KEY FAKE_UNHEALTHY=1 AD; code=$?
[ "$code" = 1 ] && rep 1 | grep -q '"result": "rolled_back"' && rep 1 | grep -q 'did not become healthy'; check "a release that never came up healthy is reported rolled_back (this is what pauses the automation on the serving site)" $?
reset; BRIDGE_API_KEY=$KEY FAKE_UPDATE_FAIL=1 AD; rep 1 | grep -q '"result": "failed"'; check "a service update that fails outright is reported failed" $?
reset; FAKE_LEADER_TRUE=1 BRIDGE_API_KEY=$KEY AD; code=$?
[ "$code" = 1 ] && rep 1 | grep -q '"result": "rolled_back"' && rep 1 | grep -q 'fence broke'; check "a release that broke the fence is reported rolled_back" $?
reset; echo "4|vm" > "$T/term"; BRIDGE_API_KEY=$KEY AD
grep -q 'deployed (leader, healthy)' "$T/state/alerts.log" && ! grep -q 'still fenced' "$T/state/alerts.log"; check "on a leading VM the alert no longer says «still fenced»" $?
reset; BRIDGE_API_KEY=$KEY SITE_ID=vm2 AD; rep 1 | grep -q '"site": "vm2"'; check "the site name is a setting (SITE_ID), not code" $?

# ---- the signing of reports releases (signing_check)
sig() { printf '{"enabled":%s,"keyIds":[%s],"invalid":%s}' "$1" "$2" "${3:-0}" > "$T/signing"; }
reset; sig true '"7caf9990"'; AD; [ "$?" = 0 ] && [ "$(cat "$T/state/signing-seen")" = 7caf9990 ] && ! grep -q 'signing' "$T/state/alerts.log"; check "signing on: the key ids are remembered as the reference, nothing is said" $?
reset; sig false ''; AD; [ "$?" = 0 ] && ! grep -qi 'signing' "$T/state/alerts.log" && [ ! -e "$T/state/signing-seen" ]; check "a bridge that never signed: silent (not a fault)" $?
rm -f "$T/sent"; reset; echo 7caf9990 > "$T/state/signing-seen"; sig false ''; NOTIFY_CMD="$T/notify" AD
grep -q 'OFF' "$T/state/alerts.log" && grep -q 'ЧТО СДЕЛАТЬ' "$T/sent" && grep -q 'deploy-cloud.sh set REPORTS_RELEASE_SIGNING_KEYS' "$T/sent" && [ "$(updates)" = 2 ] && grep -q "$SHA8" "$T/state/deployed.txt"; check "signing was on and is off: the owner is told with the commands — and the deploy still stands (a missing key never rolls a release back)" $?
AD; [ "$(grep -c 'OFF' "$T/state/alerts.log")" = 1 ]; check "…told once, not on every pass" $?
sig true '"7caf9990"'; AD; grep -q 'in order again' "$T/state/alerts.log" && [ ! -e "$T/state/signing-told" ]; check "…and when it is back, once: it is in order again" $?
reset; echo 7caf9990 > "$T/state/signing-seen"; sig true '"7caf9990"' 1; AD; grep -q '1 key(s)' "$T/state/alerts.log" && grep -q 'working: 7caf9990' "$T/state/alerts.log"; check "a key that does not read: told, with the keys that work" $?
reset; echo 7caf9990,895ad03f > "$T/state/signing-seen"; sig true '"7caf9990"'; AD; grep -q 'is gone from REPORTS_RELEASE_SIGNING_KEYS (895ad03f)' "$T/state/alerts.log" && [ "$(cat "$T/state/signing-seen")" = 7caf9990 ]; check "a key of the pool is gone: told once, and what works now becomes the reference" $?
AD; [ "$(grep -c 'is gone' "$T/state/alerts.log")" = 1 ]; check "…and not repeated" $?
reset; AD; ! grep -qi 'signing' "$T/state/alerts.log" && [ ! -e "$T/state/signing-seen" ]; check "an older backend (the route is unknown) or no answer: nothing is said" $?
reset; echo 7caf9990 > "$T/state/signing-seen"; sig true '"7caf9990"'; set -- $(digests); printf 'ghcr.io/o/pipe-bridge-backend:stable@%s' "$1" > "$T/svc/img_b"; printf 'ghcr.io/o/pipe-bridge-frontend:stable@%s' "$2" > "$T/svc/img_f"; AD; sig false ''; AD
grep -q 'OFF' "$T/state/alerts.log"; check "it is also checked on a pass where the VM is already up to date (no deploy needed)" $?
reset; sig true '"7caf9990"'; AD; ! grep -rq '7caf9990' "$T/out" "$T/err"; check "key ids are not printed to the pass's output" $?

# ---- the worker is paused while a new backend starts (2026-12-25: the new backend printed nothing for 150 s while the kernel killed the worker for memory three times)
W() { rm -rf "$T/worker"; mkdir -p "$T/worker"; [ "${1:-}" = off ] || : > "$T/worker/running"; }
wreset() { reset; W; }
wasrunning() { [ -f "$T/worker/running" ]; }
wreset; AD; code=$?
[ "$code" = 0 ] && grep -q 'docker stop --time 30 pipe-worker-vm' "$LOG" && grep -q 'docker start pipe-worker-vm' "$LOG" && wasrunning && [ ! -e "$T/state/worker-paused" ]; check "a new release: the IDLE worker is stopped, and started again after the update" $?
[ "$(ord 'docker stop --time')" -lt "$(ord 'docker service update')" ] && [ "$(ord 'docker service update')" -lt "$(ord 'docker start pipe-worker-vm')" ]; check "…stopped BEFORE the backend is updated, started AFTER it settled" $?
wreset; printf '1 node dist/index.js\n2 xray run -c /x\n3 claude -p task\n' > "$T/worker/procs"; AD
! grep -q 'docker stop' "$LOG" && wasrunning && grep -q 'the worker is busy' "$T/out" && [ "$(updates)" = 2 ]; check "a BUSY worker (a claude inside) is left running, and the release still deploys" $?
wreset; FAKE_TOP_FAIL=1 AD; ! grep -q 'docker stop' "$LOG" && wasrunning && [ "$(updates)" = 2 ]; check "when docker top does not answer the worker counts as busy: never stop what cannot be seen" $?
reset; W off; AD; ! grep -q 'docker stop' "$LOG" && ! grep -q 'docker start' "$LOG" && [ "$(updates)" = 2 ]; check "no worker container on the VM: nothing is stopped or started, the release deploys" $?
wreset; FAKE_STOP_FAIL=1 AD; code=$?
[ "$code" = 0 ] && [ "$(updates)" = 2 ] && grep -q 'could not pause the worker' "$T/out" && [ ! -e "$T/state/worker-paused" ] && ! grep -q 'docker start' "$LOG"; check "a stop that fails is only logged: the release deploys, nothing is started that was not stopped" $?
wreset; PAUSE_WORKER=off AD; ! grep -q 'docker stop' "$LOG" && [ "$(updates)" = 2 ]; check "PAUSE_WORKER=off: the worker is never touched" $?
wreset; FAKE_UNHEALTHY=1 AD; code=$?
[ "$code" = 1 ] && wasrunning && [ ! -e "$T/state/worker-paused" ]; check "a release that does not come up: the worker is started again anyway" $?
wreset; FAKE_SWARM_ROLLBACK=1 AD; code=$?
[ "$code" = 1 ] && wasrunning && [ ! -e "$T/state/worker-paused" ]; check "Swarm rolled the update back: the worker is started again anyway" $?
wreset; FAKE_UPDATE_FAIL=1 AD; code=$?
[ "$code" = 1 ] && wasrunning && [ ! -e "$T/state/worker-paused" ]; check "a service update that fails outright: the worker is started again anyway" $?
wreset; set -- $(digests); printf 'ghcr.io/o/pipe-bridge-backend:stable@%s' "$1" > "$T/svc/img_b"; AD
! grep -q 'docker stop' "$LOG" && [ "$(updates)" = 2 ]; check "a release that changes only the frontend does not pause the worker (only a new backend is heavy to start)" $?
rm -f "$T/sent"; wreset; FAKE_START_FAIL=1 NOTIFY_CMD="$T/notify" AD
[ -f "$T/state/worker-paused" ] && ! wasrunning && grep -q "$SHA8" "$T/state/deployed.txt" && grep -q 'ЧТО СДЕЛАТЬ' "$T/sent" && grep -q 'sudo docker start pipe-worker-vm' "$T/sent"; check "a worker that does not start again: the release stays deployed, the owner is told what to type, the marker stays" $?
FAKE_START_FAIL=1 AD; [ "$(grep -c 'did not start again' "$T/state/alerts.log")" = 1 ]; check "…told once, not on every pass" $?
AD status; grep -q '^worker:    PAUSED by a deploy' "$T/out"; check "…and status shows the worker as paused" $?
FAKE_START_FAIL=1 AD; code=$?; [ "$code" = 0 ] && ! wasrunning && [ -f "$T/state/worker-paused" ]; check "…the next pass tries again, the start still fails: the worker stays down, the marker stays, the pass still works" $?
AD; wasrunning && [ ! -e "$T/state/worker-paused" ] && grep -q 'the worker is started again' "$T/out"; check "…and when the start works, the next pass brings the worker back (this is also how a pass killed outright is repaired: its trap never ran)" $?
wreset; AD >/dev/null; : > "$LOG"; AD; ! grep -q 'docker stop' "$LOG"; check "a pass with nothing new does not touch the worker" $?

# ---- the installer
mkdir -p "$T/ins/lib" "$T/ins/etc" "$T/ins/units"
cat > "$BIN/systemctl" <<'SH'
#!/usr/bin/env bash
echo "systemctl $*" >> "$LOG"
SH
chmod +x "$BIN/systemctl"
printf 'BRIDGE_API_URL=https://x\nBRIDGE_API_KEY=SECRETKEY-abc\nBACKUP_FILES="bridge=/srv/backups/bridge/latest/meta.env"\n#CERT_FILES="x=/y"\n' > "$T/ins/etc/pipe-cloudagent.env"
IN() { : > "$LOG"; PIPE_LIB="$T/ins/lib" PIPE_ETC="$T/ins/etc" PIPE_SYSTEMD="$T/ins/units" PIPE_STATE="$T/ins/state" bash "$HERE/vm-autodeploy-install.sh" > "$T/out" 2> "$T/err" < /dev/null; }
IN; code=$?
[ "$code" = 0 ] && [ -x "$T/ins/lib/vm-autodeploy.sh" ] && [ "$(mode "$T/ins/etc/pipe-vm-autodeploy.env")" = 600 ] && grep -q 'OnUnitActiveSec=5min' "$T/ins/units/pipe-vm-autodeploy.timer" && grep -q "ExecStart=$T/ins/lib/vm-autodeploy.sh" "$T/ins/units/pipe-vm-autodeploy.service" && grep -q 'enable --now pipe-vm-autodeploy.timer' "$LOG"; check "install: the script, a 600 env, a 5-minute timer (a oneshot service), enabled" $?
A="$T/ins/etc/pipe-cloudagent.env"
grep -q "^VERSION_FILE=$T/ins/state/version$" "$A" && grep -q "release=$T/ins/state/last-current" "$A" && grep -q 'bridge=/srv/backups/bridge/latest/meta.env' "$A" && grep -q 'bridge-cert=/etc/pipe-certs/bridge-names/fullchain.pem' "$A"; check "install: the Dashboard tile is told the version file, the «up to date» age and the certificate — added next to what was there" $?
grep -q '^BRIDGE_API_KEY=SECRETKEY-abc$' "$A" && ! grep -q 'SECRETKEY' "$T/out" "$T/err" && [ "$(mode "$A")" = 600 ]; check "install: the owner's key in that file is kept, never printed, the file stays 600" $?
cp "$A" "$T/agent_before"; IN; cmp -s "$A" "$T/agent_before" && grep -q 'left alone' "$T/out"; check "install again: nothing is added twice, the env is not overwritten" $?
E="$T/ins/etc/pipe-vm-autodeploy.env"
[ "$(grep -c '^BRIDGE_API_KEY=SECRETKEY-abc$' "$E")" = 1 ] && [ "$(mode "$E")" = 600 ] && ! grep -q 'SECRETKEY' "$T/out" "$T/err"; check "install: the cloud agent's key is copied into the release timer's env for the reports to bridge, never printed, the env stays 600, copied once" $?
printf 'BRIDGE_API_KEY=OTHER\n' > "$E"; IN; [ "$(grep -c '^BRIDGE_API_KEY=' "$E")" = 1 ] && grep -q '^BRIDGE_API_KEY=OTHER$' "$E" && grep -q 'already in' "$T/out"; check "install: a key already set there is left alone" $?
rm -f "$E"; sed -i.bak '/^BRIDGE_API_KEY=/d' "$A" 2>/dev/null; IN; ! grep -q '^BRIDGE_API_KEY=' "$E" && grep -q 'no key for the release reports\|no BRIDGE_API_KEY' "$T/out"; check "install: no key anywhere: says what to set, installs the timer anyway" $?
rm -f "$A" "$A.bak"; IN; [ "$?" = 0 ] && grep -q 'not touched' "$T/out"; check "install: no cloudagent on the VM: says so and installs the timer anyway" $?

# ---- the workstation driver
cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
cmd="${@: -1}"; echo "ssh :: $cmd" | cut -c1-300 >> "$LOG"; cat > /dev/null
SH
chmod +x "$BIN/ssh"
CA() { : > "$LOG"; bash "$HERE/cloud-autodeploy.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
CA install; [ "$?" = 0 ] && grep -q 'vm-autodeploy-install.sh' "$LOG" && [ "$(grep -c '^ssh' "$LOG")" = 1 ]; check "cloud-autodeploy install: one ssh session, one attempt (no retry loop)" $?
CA status; grep -q 'vm-autodeploy.sh status' "$LOG"; check "cloud-autodeploy status" $?
CA now; grep -q 'vm-autodeploy.sh now' "$LOG"; check "cloud-autodeploy now" $?
CA bogus; [ "$?" = 2 ]; check "cloud-autodeploy: no/unknown command is usage, exit 2" $?

echo; echo "passed $NPASS, failed $NFAIL"; [ "$NFAIL" -eq 0 ]
