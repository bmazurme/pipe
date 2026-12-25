#!/usr/bin/env bash
#
# Tests for autodeploy.sh with fake curl / docker / deploy scripts (no network, no Swarm). Linux only (flock):
#   docker run --rm -v "$PWD/../..":/r debian:bookworm-slim bash -c 'apt-get update -qq && apt-get install -y -qq python3 && bash /r/infra/autodeploy/test.sh'
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
PASS=0; FAILED=0
FIX="$T/fix"; BIN="$T/bin"; BRIDGE="$T/bridge-pi"; STATE="$T/state"
mkdir -p "$FIX/files" "$BIN" "$BRIDGE" "$STATE"
export PATH="$BIN:$PATH" FIX BRIDGE_DIR="$BRIDGE" STATE_DIR="$STATE" MAX_WAIT_SECONDS=1 SOAK_MINUTES=30 VERIFY_SIGNATURES=off API_URL=http://api.test NOTIFY_CMD="$T/notify" NOTIFY_LEVEL=all

printf '#!/usr/bin/env bash\nexit 0\n' > "$BIN/sleep"
cat > "$T/notify" <<'SH'
#!/usr/bin/env bash
echo "$1" >> "$FIX/notified"
SH

# ---- fake curl
cat > "$BIN/curl" <<'SH'
#!/usr/bin/env bash
[ -z "${FIX_DOWN:-}" ] || exit 6
out=""; head_only=0; url=""; data=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2;;
    -K) cat > "$FIX/last_stdin"; shift 2;;
    -X) shift 2;;
    --data) data="$2"; shift 2;;
    -I|-fsSI) head_only=1; shift;;
    -H|--max-time) shift 2;;
    -*) case "$1" in *I*) head_only=1;; esac; shift;;
    *) url="$1"; shift;;
  esac
done
case "$url" in
  https://ghcr.io/token*) echo '{"token":"t"}';;
  https://ghcr.io/v2/*/manifests/stable)
    img="$(echo "$url" | sed -E 's#.*/v2/[^/]+/([^/]+)/manifests.*#\1#')"
    [ -f "$FIX/digest-$img" ] || exit 22
    printf 'HTTP/2 200\r\ndocker-content-digest: %s\r\n\r\n' "$(cat "$FIX/digest-$img")";;
  https://api.github.com/repos/*/actions/*) printf '{"workflow_runs":[{"head_sha":"%s"}]}' "$(cat "$FIX/sha")";;
  https://api.github.com/repos/*/compare/*) [ -f "$FIX/compare.json" ] && cat "$FIX/compare.json" || exit 22;;
  https://api.github.com/repos/*/commits/*) [ -f "$FIX/commit.json" ] && cat "$FIX/commit.json" || exit 22;;
  https://api.github.com/repos/*/issues/*) n="${url##*/}"; [ -f "$FIX/issue-$n.json" ] && cat "$FIX/issue-$n.json" || exit 22;;
  https://raw.githubusercontent.com/*)
    name="${url##*/}"; [ -f "$FIX/files/$name" ] || exit 22
    if [ -n "$out" ]; then cp "$FIX/files/$name" "$out"; else cat "$FIX/files/$name"; fi;;
  http://api.test/api/v1/loop/deploys)
    [ -z "${FIX_REPORT_DOWN:-}" ] || exit 22
    echo "$data" >> "$FIX/reports"; echo '{}';;
  http://api.test/api/v1/health)
    [ ! -f "$FIX/health_fail" ] || exit 22
    echo '{"status":"ok","database":true,"pendingMigrations":false}';;
  *) echo "unexpected curl $url" >&2; exit 22;;
esac
SH

# ---- fake docker
cat > "$BIN/docker" <<'SH'
#!/usr/bin/env bash
case "$1 $2" in
  "stack services") [ "$3" = bridge ] && printf 'bridge_backend\nbridge_frontend\nbridge_caddy\n' || printf 'bridgew_worker\nbridgew_vpn-client\n';;
  "service inspect")
    name="$3"
    case "$*" in
      *Version.Index*) cat "$FIX/index-$name";;
      *ContainerSpec.Image*) cat "$FIX/image-$name";;
      *TaskTemplate*) cat "$FIX/image-$name";;                       # the task template differs when the image does
      *UpdateStatus.StartedAt*) cat "$FIX/started-$name" 2>/dev/null;;
      # Swarm's own view: "updating" at first; in swarm-late-rollback it then gives up, goes back to the previous image by itself and says rollback_completed
      *UpdateStatus.State*)
        if [ "${FIX_DEPLOY_MODE:-}" = swarm-late-rollback ] && [ "$(cat "$FIX/state-$name" 2>/dev/null)" = updating ]; then
          c=$(cat "$FIX/polls-$name" 2>/dev/null || echo 0); echo $((c + 1)) > "$FIX/polls-$name"
          if [ "$c" -ge 1 ]; then cp "$FIX/prev-$name" "$FIX/image-$name"; echo rollback_completed > "$FIX/state-$name"; echo $(( $(cat "$FIX/index-$name") + 1 )) > "$FIX/index-$name"; fi
        fi
        cat "$FIX/state-$name" 2>/dev/null;;
    esac;;
  "node ls") if [ -f "$FIX/failover" ] || [ -f "$FIX/leadersite" ]; then printf 'n1\nn2\n'; fi;;
  "node inspect") case "$*" in *leader-site*) cat "$FIX/leadersite" 2>/dev/null;; *) cat "$FIX/failover" 2>/dev/null;; esac;;
  "service ls") cat "$FIX/replicas";;
  "service rollback") echo "$3" >> "$FIX/rollbacks";;
  *) echo "unexpected docker $*" >&2; exit 1;;
esac
SH
# ---- fake cosign: records what it was asked to verify; FIX_COSIGN=fail makes every verification fail
cat > "$BIN/cosign" <<'SH'
#!/usr/bin/env bash
echo "$*" >> "$FIX/cosign-calls"
[ "${FIX_COSIGN:-ok}" != fail ] || { echo 'Error: no matching signatures: none of the expected identities matched what was in the certificate' >&2; exit 1; }
SH
chmod +x "$BIN/curl" "$BIN/docker" "$BIN/sleep" "$T/notify" "$BIN/cosign"

# ---- fake deploy scripts: what a stack deploy does to the (fake) Swarm, chosen by FIX_DEPLOY_MODE
cat > "$BRIDGE/deploy.sh" <<'SH'
#!/usr/bin/env bash
echo "deploy.sh $*" >> "$FIX/calls"
[ "${FIX_DEPLOY_MODE:-ok}" != fail ] || exit 1
bump_update() { echo $(( $(cat "$FIX/started-$1" 2>/dev/null || echo 0) + 1 )) > "$FIX/started-$1"; case "${FIX_DEPLOY_MODE:-ok}" in swarm-late-rollback|stuck) echo updating > "$FIX/state-$1";; *) echo completed > "$FIX/state-$1";; esac; }
for pair in "bridge_backend 1" "bridge_frontend 2"; do set -- $pair
  echo $(( $(cat "$FIX/index-$1") + 1 )) > "$FIX/index-$1"
  [ "${FIX_DEPLOY_MODE:-ok}" = swarm-rollback ] || { cp "$FIX/image-$1" "$FIX/prev-$1"; echo "repo:stable@$(cat "$FIX/digest-$(echo $1 | sed 's/bridge_/pipe-bridge-/')")" > "$FIX/image-$1"; bump_update "$1"; }
done
# a stack-level change that leaves the task template alone (a label, update_config): the version moves, no tasks are replaced, Swarm writes no UpdateStatus
[ "${FIX_DEPLOY_MODE:-ok}" != labels ] || echo $(( $(cat "$FIX/index-bridge_caddy") + 1 )) > "$FIX/index-bridge_caddy"
[ "${FIX_DEPLOY_MODE:-ok}" != bad ] || printf 'bridge_backend 0/1\nbridge_frontend 1/1\nbridge_caddy 1/1\nbridgew_worker 1/1\nbridgew_vpn-client 1/1\n' > "$FIX/replicas"
SH
cat > "$BRIDGE/deploy-worker.sh" <<'SH'
#!/usr/bin/env bash
echo "deploy-worker.sh $*" >> "$FIX/calls"
echo $(( $(cat "$FIX/index-bridgew_worker") + 1 )) > "$FIX/index-bridgew_worker"
[ "${FIX_DEPLOY_MODE:-ok}" = swarm-rollback ] || {
  cp "$FIX/image-bridgew_worker" "$FIX/prev-bridgew_worker"; echo "repo:stable@$(cat "$FIX/digest-pipe-worker")" > "$FIX/image-bridgew_worker"
  echo $(( $(cat "$FIX/started-bridgew_worker" 2>/dev/null || echo 0) + 1 )) > "$FIX/started-bridgew_worker"
  case "${FIX_DEPLOY_MODE:-ok}" in swarm-late-rollback|stuck) echo updating > "$FIX/state-bridgew_worker";; *) echo completed > "$FIX/state-bridgew_worker";; esac
}
SH
chmod +x "$BRIDGE/deploy.sh" "$BRIDGE/deploy-worker.sh"

set_published() { # sha d1 d2 d3
  echo "$1" > "$FIX/sha"
  echo "sha256:$2" > "$FIX/digest-pipe-bridge-backend"
  echo "sha256:$3" > "$FIX/digest-pipe-bridge-frontend"
  echo "sha256:$4" > "$FIX/digest-pipe-worker"
}
fresh_swarm() {
  rm -f "$FIX/calls" "$FIX/rollbacks" "$FIX/notified" "$FIX/health_fail" "$FIX"/started-* "$FIX"/state-* "$FIX"/prev-* "$FIX"/polls-*
  for n in bridge_backend bridge_frontend bridge_caddy bridgew_worker bridgew_vpn-client; do echo 5 > "$FIX/index-$n"; echo "repo:stable@sha256:old-$n" > "$FIX/image-$n"; done
  printf 'bridge_backend 1/1\nbridge_frontend 1/1\nbridge_caddy 1/1\nbridgew_worker 1/1\nbridgew_vpn-client 1/1\n' > "$FIX/replicas"
}
yml() { printf 'version: "3.8"\nservices:\n  x: %s\n' "$1"; }
files() { yml "$1" > "$FIX/files/bridge-pi.yml"; yml "$1" > "$FIX/files/worker-pi.yml"; yml "$1" > "$FIX/files/worker-managed-pi.yml"; echo "caddy $1" > "$FIX/files/Caddyfile"; }
run() { "$HERE/autodeploy.sh" "$@" > "$T/out" 2>&1; }
check() { if [ "$2" -eq 0 ]; then PASS=$((PASS + 1)); echo "ok   $1"; else FAILED=$((FAILED + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out"; fi; }
calls() { cat "$FIX/calls" 2>/dev/null | tr '\n' ';'; }

# the release id the script computes: "<sha> <d1> <d2> <d3>" hashed (the script's digest list has a leading space — keep it byte-for-byte identical)
rid() { printf '%s %s' "$(cat "$FIX/sha")" " $(cat "$FIX/digest-pipe-bridge-backend") $(cat "$FIX/digest-pipe-bridge-frontend") $(cat "$FIX/digest-pipe-worker")" | sha256sum | cut -c1-16; }

echo "# up to date"
fresh_swarm; set_published aaaaaaaa1111 b1 f1 w1; files v1
echo "$(rid) aaaaaaaa $(date -u +%FT%TZ)" > "$STATE/deployed.txt"
echo "repo:stable@sha256:b1" > "$FIX/image-bridge_backend"; echo "repo:stable@sha256:f1" > "$FIX/image-bridge_frontend"; echo "repo:stable@sha256:w1" > "$FIX/image-bridgew_worker"   # and it really runs
run; check "up to date: exit 0" $?
[ -z "$(calls)" ] && [ ! -s "$T/out" ]; check "up to date: nothing deployed, nothing said" $?

echo "# new release, healthy"
fresh_swarm; set_published bbbbbbbb2222 b2 f2 w2; files v2; echo old > "$BRIDGE/bridge-pi.yml"
run; check "new release: exit 0" $?
[ "$(calls)" = "deploy.sh ghcr stable;deploy-worker.sh ghcr stable;" ]; check "new release: both deploy scripts, from GHCR, tag stable" $?
grep -q 'x: v2' "$BRIDGE/bridge-pi.yml" && grep -q 'x: v2' "$BRIDGE/worker-pi.yml" && grep -q 'x: v2' "$BRIDGE/worker-managed-pi.yml" && grep -q 'caddy v2' "$BRIDGE/Caddyfile"; check "new release: the stack files of that commit were put in place" $?
cut -d' ' -f1,2 "$STATE/deployed.txt" | grep -q "^$(rid) bbbbbbbb$"; check "new release: recorded as deployed" $?
grep -q '✅ Pi: развёрнута версия bbbbbbbb' "$FIX/notified"; check "new release: the owner is told" $?
grep -q 'ЧТО СДЕЛАТЬ: ничего' "$FIX/notified"; check "new release: …and the message says what to do (nothing)" $?
[ ! -s "$FIX/rollbacks" ]; check "new release: nothing rolled back" $?

echo "# quiet by default: a good release is logged, a bad one still reaches the owner"
fresh_swarm; set_published eeeeeeee5555 b5 f5 w5; files v5; echo old > "$BRIDGE/bridge-pi.yml"; rm -f "$FIX/notified"
NOTIFY_LEVEL=alarms run; code=$?
[ "$code" -eq 0 ] && cut -d' ' -f1,2 "$STATE/deployed.txt" | grep -q "^$(rid) eeeeeeee$"; check "default level: the release is deployed" $?
[ ! -e "$FIX/notified" ]; check "default level: …and Telegram hears nothing about a good release" $?
grep -q '✅ Pi: развёрнута версия eeeeeeee' "$T/out"; check "default level: …it is in the log" $?

echo "# unhealthy: roll back what this deploy touched"
fresh_swarm; set_published cccccccc3333 b3 f3 w3; files v3; echo "previous" > "$BRIDGE/bridge-pi.yml"; echo "previous" > "$BRIDGE/worker-pi.yml"; echo "previous" > "$BRIDGE/Caddyfile"
rm -f "$STATE/failed.txt"; FIX_DEPLOY_MODE=bad NOTIFY_LEVEL=alarms run; code=$?
[ "$code" -eq 1 ]; check "unhealthy: exit 1 (the unit shows as failed)" $?
sort "$FIX/rollbacks" | tr '\n' ' ' | grep -q '^bridge_backend bridge_frontend bridgew_worker $'; check "unhealthy: exactly the services the deploy touched are rolled back" $?
[ "$(cat "$BRIDGE/bridge-pi.yml")" = previous ] && [ "$(cat "$BRIDGE/Caddyfile")" = previous ]; check "unhealthy: the previous stack files are back" $?
cut -d' ' -f1 "$STATE/failed.txt" | grep -q "^$(rid)$"; check "unhealthy: the release is remembered as failed" $?
cut -d' ' -f1 "$STATE/deployed.txt" | grep -qv "^$(rid)$"; check "unhealthy: the deployed record is not moved" $?
grep -q '🔴 Pi: версия cccccccc не поднялась' "$FIX/notified"; check "unhealthy: the owner is told" $?
grep -q 'ЧТО СДЕЛАТЬ' "$FIX/notified"; check "unhealthy: …and what to do" $?

echo "# the same failed release is not retried"
fresh_swarm; run; check "failed release: exit 0" $?
[ -z "$(calls)" ]; check "failed release: no deploy attempt" $?

echo "# a newer release is tried again and clears the failure"
fresh_swarm; set_published dddddddd4444 b4 f4 w4; files v4
run; check "newer release: deploys" $?
[ ! -f "$STATE/failed.txt" ]; check "newer release: failure record cleared" $?

echo "# swarm rolled back by itself"
fresh_swarm; set_published eeeeeeee5555 b5 f5 w5; files v5
FIX_DEPLOY_MODE=swarm-rollback run; code=$?
[ "$code" -eq 1 ]; check "swarm rollback: exit 1" $?
[ ! -s "$FIX/rollbacks" ]; check "swarm rollback: we do NOT roll back again (that would go forward to the bad version)" $?
cut -d' ' -f1 "$STATE/failed.txt" | grep -q "^$(rid)$"; check "swarm rollback: remembered as failed" $?
grep -q 'сам откатил' "$FIX/notified"; check "swarm rollback: the owner is told Swarm did it" $?
grep -q 'ЧТО СДЕЛАТЬ' "$FIX/notified"; check "swarm rollback: …and what to do (the owner's rule of 2026-12-11)" $?

echo "# Swarm rolls the update back LATER (2026-12-25: the pass wrote «deployed», Swarm rolled the backend back minutes after)"
fresh_swarm; set_published a1a1a1a11111 b21 f21 w21; files v21; echo "previous" > "$BRIDGE/bridge-pi.yml"; echo "previous" > "$BRIDGE/worker-pi.yml"; echo "previous" > "$BRIDGE/Caddyfile"
rm -f "$STATE/failed.txt" "$STATE/deployed.txt"; echo "oldoldid oldold1 $(date -u +%FT%TZ)" > "$STATE/deployed.txt"
MAX_WAIT_SECONDS=30 FIX_DEPLOY_MODE=swarm-late-rollback NOTIFY_LEVEL=alarms run; code=$?
[ "$code" -eq 1 ]; check "late Swarm rollback: exit 1" $?
cut -d' ' -f1 "$STATE/failed.txt" | grep -q "^$(rid)$" && ! cut -d' ' -f1 "$STATE/deployed.txt" | grep -q "^$(rid)$"; check "late Swarm rollback: remembered as failed, NOT recorded as deployed" $?
[ ! -s "$FIX/rollbacks" ]; check "late Swarm rollback: we do NOT roll back again (that would put the bad release back)" $?
grep -q 'сам откатил' "$FIX/notified" && grep -q 'ЧТО СДЕЛАТЬ' "$FIX/notified" && grep -q 'docker service ps bridge_backend' "$FIX/notified" && grep -q 'rollback_completed' "$FIX/notified"; check "late Swarm rollback: the owner is told what Swarm did, with the commands to see why" $?
[ "$(cat "$BRIDGE/bridge-pi.yml")" = previous ] && [ "$(cat "$BRIDGE/Caddyfile")" = previous ]; check "late Swarm rollback: the previous stack files are back" $?
grep -q 'repo:stable@sha256:old-bridge_backend' "$FIX/image-bridge_backend"; check "late Swarm rollback: the previous image is what runs" $?
fresh_swarm; run; code=$?
[ "$code" -eq 0 ] && [ -z "$(calls)" ]; check "late Swarm rollback: the same release is not tried again" $?

echo "# an update that is still going when the time is out"
fresh_swarm; set_published a2a2a2a22222 b22 f22 w22; files v22; echo "previous" > "$BRIDGE/bridge-pi.yml"; rm -f "$STATE/failed.txt"
MAX_WAIT_SECONDS=30 FIX_DEPLOY_MODE=stuck run; code=$?
[ "$code" -eq 1 ] && sort "$FIX/rollbacks" | tr '\n' ' ' | grep -q '^bridge_backend bridge_frontend bridgew_worker $'; check "still updating at the timeout: not deployed, the touched services are rolled back by hand" $?
cut -d' ' -f1 "$STATE/failed.txt" | grep -q "^$(rid)$"; check "still updating at the timeout: remembered as failed" $?

echo "# a change that leaves the task template alone is not waited for"
fresh_swarm; set_published a3a3a3a33333 b23 f23 w23; files v23; rm -f "$STATE/failed.txt"
FIX_DEPLOY_MODE=labels run; code=$?
[ "$code" -eq 0 ] && cut -d' ' -f1,2 "$STATE/deployed.txt" | grep -q "^$(rid) a3a3a3a3$" && [ ! -s "$FIX/rollbacks" ]; check "a service whose version moved but whose tasks did not change (no UpdateStatus): the release deploys, nothing is waited for or rolled back" $?

echo "# the record lies: «deployed» was written, then Swarm took the release back"
fresh_swarm; set_published a4a4a4a44444 b24 f24 w24; files v24; rm -f "$STATE/failed.txt"
run; code=$?
[ "$code" -eq 0 ] && cut -d' ' -f1 "$STATE/deployed.txt" | grep -q "^$(rid)$"; check "(the release is recorded as deployed first)" $?
for n in bridge_backend bridge_frontend bridgew_worker; do echo "repo:stable@sha256:old-$n" > "$FIX/image-$n"; done; rm -f "$FIX/calls" "$FIX/notified"
NOTIFY_LEVEL=alarms run; code=$?
[ "$code" -eq 1 ] && cut -d' ' -f1 "$STATE/failed.txt" | grep -q "^$(rid)$" && [ ! -f "$STATE/deployed.txt" ]; check "a record that says «deployed» while other images run: corrected (failed, record dropped)" $?
grep -q 'записана как развёрнутая' "$FIX/notified" && grep -q 'ЧТО СДЕЛАТЬ' "$FIX/notified" && grep -q 'docker service ps bridge_backend' "$FIX/notified"; check "…the owner is told, with what to do" $?
[ -z "$(calls)" ]; check "…without deploying anything" $?
run; code=$?
[ "$code" -eq 0 ] && grep -q 'already failed here' "$T/out" && [ -z "$(calls)" ]; check "…and it is not tried again" $?
run status; grep -q '^swarm update state: bridge_backend: ' "$T/out"; check "status shows what Swarm says about the last update" $?

echo "# a deploy script that fails"
fresh_swarm; set_published ffffffff6666 b6 f6 w6; files v6
FIX_DEPLOY_MODE=fail run; code=$?
[ "$code" -eq 1 ]; check "deploy script failure: exit 1" $?
[ ! -s "$FIX/rollbacks" ]; check "deploy script failure: nothing to roll back when nothing changed" $?
cut -d' ' -f1 "$STATE/failed.txt" | grep -q "^$(rid)$"; check "deploy script failure: remembered as failed" $?

echo "# things that must not deploy"
fresh_swarm; rm -f "$STATE/failed.txt"; set_published 11111111aaaa b7 f7 w7; files v7
FIX_DOWN=1 run; code=$?
[ "$code" -eq 0 ] && [ -z "$(calls)" ]; check "registry unreachable: quiet exit 0, nothing deployed" $?

rm -f "$FIX/digest-pipe-worker"; run; code=$?
[ "$code" -eq 0 ] && [ -z "$(calls)" ]; check "no stable tag for an image yet: nothing deployed" $?

set_published 22222222bbbb b8 f8 w8; echo 'broken: true' > "$FIX/files/bridge-pi.yml"
run; code=$?
[ "$code" -eq 0 ] && [ -z "$(calls)" ]; check "a stack file without services: is refused, nothing deployed" $?
grep -q 'bad-stack-files' "$STATE/failed.txt"; check "…and remembered, so it is not fetched again every five minutes" $?

echo "# status"
run status; check "status runs" $?
grep -q 'deployed:' "$T/out" && grep -q 'published: 22222222bbbb' "$T/out"; check "status shows the deployed and the published release" $?

echo "# the soak: a risky change made by the bot waits; everything else goes at once"
# a release made of the given squash commits: "<pr> <minutes ago>" pairs; labels per PR in issue-<n>.json
commits_of() { # "n:minutes_ago" ...
  python3 - "$@" > "$FIX/compare.json" <<PY
import json, sys, time
commits = []
for arg in sys.argv[1:]:
    n, ago = arg.split(":")
    t = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - int(ago) * 60))
    commits.append({"sha": "c" + n, "commit": {"message": "Some change (#%s)\n\nbody" % n, "committer": {"date": t}}})
print(json.dumps({"commits": commits}))
PY
}
labels() { # n label...
  n="$1"; shift
  python3 -c 'import json,sys; print(json.dumps({"labels":[{"name":l} for l in sys.argv[1:]]}))' "$@" > "$FIX/issue-$n.json"
}
soak_reset() { fresh_swarm; rm -f "$STATE/failed.txt" "$STATE/soak.txt" "$FIX/compare.json" "$FIX/commit.json" "$FIX"/issue-*.json; echo "oldoldid oldold1 $(date -u +%FT%TZ)" > "$STATE/deployed.txt"; }

soak_reset; set_published 1010101010aa s1 sf1 sw1; files s1
commits_of 501:5; labels 501 loop risk:high
run; check "risk:high bot PR merged 5 min ago: exit 0" $?
[ -z "$(calls)" ]; check "risk:high bot PR merged 5 min ago: NOT deployed yet" $?
grep -q '⏳ Pi: версия 10101010 ждёт выдержки ещё ~25 мин' "$FIX/notified" && grep -q '#501(risk:high)' "$FIX/notified"; check "...the owner is told how long and which pull request" $?
rm -f "$FIX/notified"; run
[ -z "$(calls)" ] && [ ! -e "$FIX/notified" ]; check "...the next pass still waits, and does not say it again" $?
awk '{print ($2>0 && $3==1) ? "ok" : "bad"}' "$STATE/soak.txt" | grep -q ok; check "...the decision is kept (not asked from GitHub every five minutes)" $?
run status; grep -q 'soak:      release .* waits' "$T/out"; check "...status says it is waiting" $?
rm -f "$FIX/compare.json"; run
[ -z "$(calls)" ]; check "...a kept decision does not need GitHub again" $?

# time passes: the soak is over
python3 - "$STATE/soak.txt" <<'PY'
import sys
p = sys.argv[1]; f = open(p).read().split()
f[1] = "1"  # long ago
open(p, "w").write(" ".join(f) + "\n")
PY
run
[ "$(calls)" = "deploy.sh ghcr stable;deploy-worker.sh ghcr stable;" ]; check "...after the soak the release goes live" $?

soak_reset; set_published 2020202020bb s2 sf2 sw2; files s2
commits_of 502:5; labels 502 loop risk:medium
run; [ -z "$(calls)" ]; check "risk:medium bot PR: waits too" $?

soak_reset; set_published 3030303030cc s3 sf3 sw3; files s3
commits_of 503:5; labels 503 loop risk:low
run; [ -n "$(calls)" ]; check "risk:low bot PR (docs, tests, styling): deployed at once" $?

soak_reset; set_published 4040404040dd s4 sf4 sw4; files s4
commits_of 504:5; labels 504 risk:high
run; [ -n "$(calls)" ]; check "a risky change a PERSON merged (no bot label): deployed at once" $?

soak_reset; set_published 5050505050ee s5 sf5 sw5; files s5
commits_of 505:90; labels 505 loop risk:high
run; [ -n "$(calls)" ]; check "a risky bot PR merged 90 minutes ago: soak is over, deployed" $?

soak_reset; set_published 6060606060ff s6 sf6 sw6; files s6
commits_of 506:5 507:100; labels 506 loop risk:low; labels 507 loop risk:high
run; [ -n "$(calls)" ]; check "a release of several PRs: only the risky one counts, by ITS merge time (old one: no wait)" $?

soak_reset; set_published 7070707070aa s7 sf7 sw7; files s7
commits_of 508:100 509:10; labels 508 loop risk:high; labels 509 loop risk:medium
run; [ -z "$(calls)" ]; check "a release of several risky PRs waits for the NEWEST one" $?
grep -q '#508(risk:high) #509(risk:medium)' "$FIX/notified"; check "...and names all of them" $?

soak_reset; set_published 8080808080bb s8 sf8 sw8; files s8
rm -f "$STATE/deployed.txt"
python3 - > "$FIX/commit.json" <<'PY'
import json, time
t = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 300))
print(json.dumps({"sha": "x", "commit": {"message": "First one (#510)", "committer": {"date": t}}}))
PY
labels 510 loop risk:high
run; [ -z "$(calls)" ]; check "the first release ever (nothing deployed before): looks at that one commit" $?

soak_reset; set_published 9090909090cc s9 sf9 sw9; files s9
commits_of 511:5; labels 511 loop risk:high
SOAK_MINUTES=0 run; [ -n "$(calls)" ]; check "SOAK_MINUTES=0 turns the soak off" $?

soak_reset; set_published a0a0a0a0a0dd sa sfa swa; files sa
commits_of 512:5; labels 512 loop risk:high
run now; [ -n "$(calls)" ]; check "autodeploy.sh now: goes at once" $?
SOAK_MINUTES=lots run; check "a SOAK_MINUTES that is not a number falls back to 30, and says so" $?

soak_reset; set_published b0b0b0b0b0ee sb sfb swb; files sb
# no compare.json / issue files: GitHub does not answer
run; [ -n "$(calls)" ]; check "GitHub not answering never holds a release back (the soak is a margin, not a gate)" $?

soak_reset; set_published c0c0c0c0c0ff sc sfc swc; files sc
commits_of 513:5; rm -f "$FIX/issue-513.json"
run; [ -n "$(calls)" ]; check "a pull request whose labels cannot be read does not hold the release back" $?

soak_reset; set_published d0d0d0d0d0aa sd sfd swd; files sd
python3 -c 'import json,time; print(json.dumps({"commits":[{"sha":"x","commit":{"message":"Direct push, no PR","committer":{"date":time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}}}]}))' > "$FIX/compare.json"
run; [ -n "$(calls)" ]; check "a commit without a pull request number does not wait" $?

echo "# a failover to another board is active"
fresh_swarm; rm -f "$STATE/failed.txt"; set_published 33333333cccc b9 f9 w9; files v9
printf 'ubuntu-white \nubuntu-red active\n' > "$FIX/failover"
run; code=$?
[ "$code" -eq 0 ] && [ -z "$(calls)" ]; check "failover active elsewhere: nothing is deployed (the old primary must not come back)" $?
grep -q 'failover to ubuntu-red is active' "$T/out"; check "failover active elsewhere: it says why" $?
rm -f "$FIX/failover"
run; check "no failover label: deploys again" $?
[ -n "$(calls)" ]; check "no failover label: the deploy scripts ran" $?

echo "# the cloud VM leads (node label leader-site)"
fresh_swarm; rm -f "$STATE/failed.txt"; set_published 44444444dddd b8 f8 w8; files v8
printf 'ubuntu-white vm\nubuntu-red \n' > "$FIX/leadersite"
run; code=$?
[ "$code" -eq 0 ] && [ -z "$(calls)" ]; check "leader-site=vm on a node: nothing is deployed (this board must not start a second leader)" $?
grep -q 'the site «vm» leads' "$T/out"; check "leader-site=vm: it says why" $?
printf 'ubuntu-white pi\nubuntu-red \n' > "$FIX/leadersite"
run; [ -n "$(calls)" ]; check "leader-site=pi is the normal state: it deploys" $?
printf 'ubuntu-white \nubuntu-red \n' > "$FIX/leadersite"
run; [ -n "$(calls)" ]; check "no leader-site label at all: it deploys" $?
rm -f "$FIX/leadersite"

echo "# reporting to bridge"
export BRIDGE_API_KEY=brk_test
reports_ok() { # <line number> <result> <sha prefix> <previous>  → the nth report has those fields
  sed -n "$1p" "$FIX/reports" | RESULT="$2" SHA="$3" PREVIOUS="$4" python3 -c '
import json, os, sys
body = json.load(sys.stdin)
ok = body["result"] == os.environ["RESULT"] and body["sha"].startswith(os.environ["SHA"]) and body.get("previousSha", "") == os.environ["PREVIOUS"]
sys.exit(0 if ok else 1)'
}
fresh_swarm; rm -f "$FIX/reports" "$FIX/last_stdin" "$STATE/failed.txt" "$STATE/deploy-report.pending"; set_published 44444444dddd b10 f10 w10; files v10
previous="$(cut -d' ' -f2 "$STATE/deployed.txt")"
run; check "reported release: deploys" $?
reports_ok 1 deployed 44444444dddd "$previous"; check "a release that went out is reported, with the release it replaced" $?
grep -q 'Authorization: Bearer brk_test' "$FIX/last_stdin"; check "the key goes to curl on stdin" $?

fresh_swarm; set_published 55555555eeee b11 f11 w11; files v11; previous="$(cut -d' ' -f2 "$STATE/deployed.txt")"
FIX_DEPLOY_MODE=bad run; code=$?
[ "$code" -eq 1 ]; check "unhealthy release: exit 1 as before" $?
reports_ok 2 rolled_back 55555555eeee "$previous"; check "a release rolled back for health is reported as rolled back" $?

fresh_swarm; set_published 66666666ffff b12 f12 w12; files v12
FIX_DEPLOY_MODE=swarm-rollback run
reports_ok 3 rolled_back 66666666ffff "$previous"; check "a release Swarm rolled back by itself is reported as rolled back" $?

fresh_swarm; set_published 77777777aaaa b13 f13 w13; echo 'broken: true' > "$FIX/files/bridge-pi.yml"; rm -f "$STATE/failed.txt"
run
reports_ok 4 failed 77777777aaaa "$previous"; check "a release that was refused (bad stack files) is reported as failed" $?

echo "# bridge is down when a release is rolled back"
fresh_swarm; rm -f "$FIX/reports"; set_published 88888888bbbb b14 f14 w14; files v14
FIX_REPORT_DOWN=1 FIX_DEPLOY_MODE=bad run; code=$?
[ "$code" -eq 1 ] && [ ! -e "$FIX/reports" ]; check "bridge down: the deploy outcome is unchanged and nothing was delivered" $?
[ "$(wc -l < "$STATE/deploy-report.pending")" -eq 1 ]; check "bridge down: the report is kept for later" $?
run; code=$?
[ -s "$FIX/reports" ] && [ ! -e "$STATE/deploy-report.pending" ]; check "the next pass delivers the kept report and clears the file" $?
reports_ok 1 rolled_back 88888888bbbb "$previous"; check "…and it is the rolled-back release" $?

echo "# no key: nothing is reported"
unset BRIDGE_API_KEY
fresh_swarm; rm -f "$FIX/reports" "$STATE/failed.txt"; set_published 99999999cccc b15 f15 w15; files v15
run; check "no key: deploys as before" $?
[ ! -e "$FIX/reports" ] && [ ! -e "$STATE/deploy-report.pending" ]; check "no key: nothing sent, nothing kept" $?

echo "# S9: signatures of the images (VERIFY_SIGNATURES)"
sig_release() { fresh_swarm; rm -f "$FIX/cosign-calls" "$STATE/failed.txt" "$STATE/signature.txt"; set_published "$1" "$2" "$3" "$4"; files "$5"; }
told() { grep -c "$1" "$FIX/notified" 2>/dev/null || true; }

sig_release aaaa00000001 s1b s1f s1w s1
VERIFY_SIGNATURES=warn run; code=$?
[ "$code" -eq 0 ] && [ "$(calls)" = "deploy.sh ghcr stable;deploy-worker.sh ghcr stable;" ]; check "warn, signatures good: deploys" $?
[ "$(wc -l < "$FIX/cosign-calls")" -eq 3 ]; check "warn, signatures good: all three images are verified" $?
grep -q 'verify --certificate-identity https://github.com/bmazurme/pipe/.github/workflows/publish-images.yml@refs/heads/main --certificate-oidc-issuer https://token.actions.githubusercontent.com ghcr.io/bmazurme/pipe-bridge-backend@sha256:s1b' "$FIX/cosign-calls" \
  && grep -q 'pipe-bridge-frontend@sha256:s1f' "$FIX/cosign-calls" && grep -q 'pipe-worker@sha256:s1w' "$FIX/cosign-calls"; check "…against the identity and issuer of publish-images.yml, by the digest stable points at" $?
grep -q 'подписи образов проверены' "$FIX/notified"; check "warn, signatures good: the deployed message says they were verified" $?

sig_release aaaa00000002 s2b s2f s2w s2
FIX_COSIGN=fail VERIFY_SIGNATURES=warn run; code=$?
[ "$code" -eq 0 ] && [ "$(calls)" = "deploy.sh ghcr stable;deploy-worker.sh ghcr stable;" ]; check "warn, signatures bad: deploys anyway" $?
[ "$(told '⚠️ Pi: подпись образов')" -eq 1 ] && grep -q 'pipe-bridge-backend: Error: no matching signatures' "$FIX/notified"; check "warn, signatures bad: said once, with the first image and the reason" $?
grep -q 'БЕЗ проверки подписей' "$FIX/notified"; check "warn, signatures bad: the deployed message says it went out unchecked" $?
[ ! -f "$STATE/failed.txt" ] && [ "$(wc -l < "$FIX/cosign-calls")" -eq 1 ]; check "warn, signatures bad: it stops at the first bad image and the release is not «failed»" $?

sig_release aaaa00000003 s3b s3f s3w s3
mv "$BIN/cosign" "$T/cosign.away"
VERIFY_SIGNATURES=warn run; code=$?
[ "$code" -eq 0 ] && [ -n "$(calls)" ] && grep -q 'cosign is not installed' "$FIX/notified"; check "warn, no cosign on the board: deploys and says why it could not check" $?

sig_release aaaa00000004 s4b s4f s4w s4
VERIFY_SIGNATURES=enforce run; code=$?
[ "$code" -eq 1 ] && [ -z "$(calls)" ]; check "enforce, no cosign: refused (exit 1), nothing deployed" $?
mv "$T/cosign.away" "$BIN/cosign"

sig_release aaaa00000005 s5b s5f s5w s5
before_deployed="$(cat "$STATE/deployed.txt")"
FIX_COSIGN=fail VERIFY_SIGNATURES=enforce run; code=$?
[ "$code" -eq 1 ] && [ -z "$(calls)" ] && [ ! -s "$FIX/rollbacks" ]; check "enforce, signatures bad: exit 1, nothing deployed, nothing rolled back" $?
[ ! -f "$STATE/failed.txt" ] && [ "$(cat "$STATE/deployed.txt")" = "$before_deployed" ]; check "enforce, signatures bad: not recorded as failed or deployed (nothing was changed)" $?
[ "$(told '🔒 Pi: версия aaaa0000')" -eq 1 ]; check "enforce, signatures bad: the owner is told" $?
FIX_COSIGN=fail VERIFY_SIGNATURES=enforce run; code=$?
[ "$code" -eq 1 ] && [ "$(told '🔒 Pi: версия aaaa0000')" -eq 1 ] && [ -z "$(calls)" ]; check "enforce: asked again on the next pass, but told only once per release" $?
VERIFY_SIGNATURES=enforce run; code=$?
[ "$code" -eq 0 ] && [ -n "$(calls)" ] && cut -d' ' -f2 "$STATE/deployed.txt" | grep -q '^aaaa0000$'; check "enforce: once the signatures verify, the same release goes out" $?

sig_release aaaa00000006 s6b s6f s6w s6
FIX_COSIGN=fail VERIFY_SIGNATURES=enforce run now; code=$?
[ "$code" -eq 1 ] && [ -z "$(calls)" ]; check "enforce: «now» skips the soak, not the signature check" $?
FIX_COSIGN=fail VERIFY_SIGNATURES=warn run now; code=$?
[ "$code" -eq 0 ] && [ -n "$(calls)" ]; check "…and VERIFY_SIGNATURES=warn with «now» is the way round it for one pass" $?

sig_release aaaa00000007 s7b s7f s7w s7
FIX_COSIGN=fail VERIFY_SIGNATURES=off run; code=$?
[ "$code" -eq 0 ] && [ -n "$(calls)" ] && [ ! -e "$FIX/cosign-calls" ]; check "off: cosign is not even run" $?

sig_release aaaa00000008 s8b s8f s8w s8
FIX_COSIGN=fail VERIFY_SIGNATURES=strict run; code=$?
[ "$code" -eq 0 ] && [ -n "$(calls)" ] && grep -q 'must be off, warn or enforce' "$T/out"; check "an unknown mode is treated as warn, with a line about it" $?

VERIFY_SIGNATURES=enforce run status
grep -q '^signatures: enforce' "$T/out"; check "status shows the mode" $?

echo; echo "passed $PASS, failed $FAILED"
[ "$FAILED" -eq 0 ]
