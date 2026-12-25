#!/usr/bin/env bash
#
# Keeps the Pi stacks on the newest `stable` release — pull model, run on white by a systemd timer:
# nothing reaches the board from outside, the board looks at GHCR itself.
#
#   autodeploy.sh            one pass: deploy a new release if there is one, roll back if it does not come up healthy
#   autodeploy.sh status     what is deployed, what is published, the last failure
#
# A "release" is what .github/workflows/publish-images.yml marks `stable` after it published ALL THREE images of
# a commit (backend, frontend, worker). Its id is the three image digests plus the commit; when it differs from
# the deployed one:
#   1. the stack files of THAT commit (infra/bridge-pi/{bridge-pi,worker-pi,worker-managed-pi}.yml, Caddyfile) are fetched — only the
#      declarative files; the shell scripts in ~/bridge-pi are updated by hand on purpose: whatever is merged to
#      main may change a stack, but should not be able to change what runs as the board's user without you
#   2. deploy.sh ghcr stable / deploy-worker.sh ghcr stable roll the services
#   3. it waits (MAX_WAIT_SECONDS) until Swarm reports the update `completed` for every service whose task template the deploy changed (not merely until the replicas are up and the
#      API answers: the old task does that while the new one starts), every service is at its replica count and the API reports a healthy database; if Swarm rolled the update back
#      by itself that is a failure (it is not rolled back a second time), and a record that says «deployed» while other images run is corrected on the next pass; if not, the services this deploy touched go back to their previous spec (`docker service rollback`),
#      the stack files go back too, and this release is remembered as failed so it is not retried every five
#      minutes — the next release (or `status` + a manual deploy) is
#
# The soak (S3): a release that carries a RISKY change made by the bot waits before it goes live — SOAK_MINUTES (30) after the merge of the newest such
# pull request — so a bad one has half an hour in which somebody can notice it and revert (the revert becomes the next release, which replaces the
# waiting one). «Risky» = the pull request has the label `loop` (made by bridge's Improve) and `risk:medium` or `risk:high` (bridge labels every
# pull request it opens by the paths it touches, improve/pr-risk.ts); docs, tests and interface styling are `risk:low` and go at once, and so does
# everything a person merged. The decision is made once per release and kept (STATE_DIR/soak.txt). GitHub not answering never holds a release back:
# the soak is a safety margin, not a gate that could lock a release out. `autodeploy.sh now` skips it for that pass; SOAK_MINUTES=0 turns it off.
#
# Signatures (S9): publish-images.yml signs every image keyless with cosign (the GitHub identity of THAT workflow on main). Before a release is deployed the
# board verifies all three `stable` digests against that identity — VERIFY_SIGNATURES: `warn` (the default: a failed check is said once per release and the
# release goes out anyway), `enforce` (a release whose images do not verify is NOT deployed, and it is retried on every pass — it is not «failed», nothing was
# changed), `off`. Needs `cosign` on the board (install-cosign.sh pins v3.1.5, the version CI signs with). `VERIFY_SIGNATURES=warn autodeploy.sh now` is the way
# round it for one pass when Sigstore is down and a fix must go out. A release that is already running is never re-checked.
#
# Database migrations run forward with the new backend and are NOT rolled back: keep them additive (a new column is
# harmless to the old code; a dropped one is not).
#
# Settings (/etc/pipe-autodeploy.env, read by the unit): OWNER, REPO, API_URL, BRIDGE_DIR, STATE_DIR,
# MAX_WAIT_SECONDS, SOAK_MINUTES, VERIFY_SIGNATURES (off|warn|enforce), NOTIFY_CMD (run with the message as $1: deployed / rolled back), BRIDGE_API_KEY (optional: the owner's boards-only key,
# the same one the board agent uses - with it every release's outcome is reported to bridge, which stops the automation when a release is
# rolled back and tells the owner which pull requests were in it; without it nothing is reported).
#
# A report that bridge cannot take (it may be exactly what is down) is kept in STATE_DIR/deploy-report.pending and sent on a later pass.
set -euo pipefail

OWNER="${OWNER:-bmazurme}"
REPO="${REPO:-pipe}"
API_URL="${API_URL:-https://api.bridge.ntlstl.dev}"
BRIDGE_DIR="${BRIDGE_DIR:-$HOME/bridge-pi}"
STATE_DIR="${STATE_DIR:-$HOME/.pipe/autodeploy}"
MAX_WAIT_SECONDS="${MAX_WAIT_SECONDS:-420}"
SOAK_MINUTES="${SOAK_MINUTES:-30}"
VERIFY_SIGNATURES="${VERIFY_SIGNATURES:-warn}"
SIGN_IDENTITY="${SIGN_IDENTITY:-https://github.com/$OWNER/$REPO/.github/workflows/publish-images.yml@refs/heads/main}"
SIGN_ISSUER="${SIGN_ISSUER:-https://token.actions.githubusercontent.com}"
VERIFY_TIMEOUT_SECONDS="${VERIFY_TIMEOUT_SECONDS:-90}"
IMAGES=(pipe-bridge-backend pipe-bridge-frontend pipe-worker)
SERVICES_FILE_GLOB=(bridge-pi.yml worker-pi.yml worker-managed-pi.yml Caddyfile)

log() { echo "[$(date -u +%FT%TZ)] $*"; }
# notify "message" "what the owner does" — the second argument is the «ЧТО СДЕЛАТЬ» block of the message (the owner's rule of 2026-12-11: always, also «ничего»); the log keeps the message alone
notify() { log "$1"; if [ -n "${NOTIFY_CMD:-}" ]; then $NOTIFY_CMD "$1"$'\n\n'"ЧТО СДЕЛАТЬ: ${2:-ничего.}" || true; fi; }
# inform: a message that is NOT a problem (a release went out, one is waiting for its soak) — always logged, sent to NOTIFY_CMD only with NOTIFY_LEVEL=all. The default is «alarms» (the owner's rule of 2026-12-24): Telegram is for what needs a look, not for every release.
inform() { if [ "${NOTIFY_LEVEL:-alarms}" = all ]; then notify "$@"; else log "$1"; fi; }

mkdir -p "$STATE_DIR"

# Tells bridge how a release went: report_deploy <deployed|rolled_back|failed> <full sha> [detail]. Never fails the deploy: no key = silent,
# an unreachable bridge = kept for the next pass. The key goes to curl on stdin, never in argv.
report_body() { # result sha previous detail
  RESULT="$1" SHA="$2" PREVIOUS="$3" DETAIL="$4" python3 -c '
import json, os
body = {"result": os.environ["RESULT"], "sha": os.environ["SHA"]}
if os.environ.get("PREVIOUS"):
    body["previousSha"] = os.environ["PREVIOUS"]
if os.environ.get("DETAIL"):
    body["detail"] = os.environ["DETAIL"][:500]
print(json.dumps(body))
'
}
send_report() { # json-body → success when bridge took it
  printf 'header = "Authorization: Bearer %s"\n' "$BRIDGE_API_KEY" \
    | curl -K - -fsS --max-time 20 -X POST -H 'Content-Type: application/json' --data "$1" "$API_URL/api/v1/loop/deploys" >/dev/null 2>&1
}
report_deploy() {
  [ -n "${BRIDGE_API_KEY:-}" ] || return 0
  local body
  # The release that was running BEFORE this pass: deployed.txt is already the new one by the time a success is reported.
  body="$(report_body "$1" "$2" "${previous_sha:-}" "${3:-}")" || return 0
  send_report "$body" || { log "bridge did not take the deploy report - keeping it for later"; echo "$body" >> "$STATE_DIR/deploy-report.pending"; }
}
flush_pending_reports() {
  local pending="$STATE_DIR/deploy-report.pending" kept="$STATE_DIR/deploy-report.kept" line
  [ -n "${BRIDGE_API_KEY:-}" ] && [ -s "$pending" ] || return 0
  : > "$kept"
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    send_report "$line" || echo "$line" >> "$kept"
  done < "$pending"
  mv "$kept" "$pending"
  [ -s "$pending" ] || rm -f "$pending"
}

registry_digest() { # image → the digest of its `stable` index, or nothing
  local image="$1" token
  token="$(curl -fsS --max-time 20 "https://ghcr.io/token?scope=repository:$OWNER/$image:pull&service=ghcr.io" \
    | python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])')" || return 1
  curl -fsSI --max-time 20 \
    -H "Authorization: Bearer $token" \
    -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' \
    "https://ghcr.io/v2/$OWNER/$image/manifests/stable" \
    | tr -d '\r' | awk -F': ' 'tolower($1)=="docker-content-digest"{print $2}'
}

# S9: do the three digests carry the signature CI made? Succeeds quietly; otherwise prints why, on one line, and fails. The digests are the ones `stable`
# points at (the image index), the same thing the promote job of publish-images.yml verifies.
verify_signatures() { # digests in IMAGES order
  command -v cosign >/dev/null 2>&1 || { echo "cosign is not installed on this board"; return 1; }
  local ds=("$@") i image out
  for i in "${!IMAGES[@]}"; do
    image="${IMAGES[$i]}"
    out="$(timeout "$VERIFY_TIMEOUT_SECONDS" cosign verify --certificate-identity "$SIGN_IDENTITY" --certificate-oidc-issuer "$SIGN_ISSUER" \
      "ghcr.io/$OWNER/$image@${ds[$i]}" 2>&1 >/dev/null)" \
      || { echo "$image: $(printf '%s' "$out" | awk 'NF {last=$0} END {print substr(last, 1, 160)}')"; return 1; }
  done
}

# The commit the last fully successful publication was made from.
release_sha() {
  curl -fsS --max-time 20 \
    "https://api.github.com/repos/$OWNER/$REPO/actions/workflows/publish-images.yml/runs?branch=main&status=success&per_page=1" \
    | python3 -c 'import sys,json; r=json.load(sys.stdin)["workflow_runs"]; print(r[0]["head_sha"] if r else "")'
}

# ---- the soak (S3): see the header. Prints "<epoch the release may go live, 0 = now> <the pull requests that hold it back>". Never fails.
soak_decision() { # sha previous-sha
  local sha="$1" previous="$2" base="https://api.github.com/repos/$OWNER/$REPO" commits lines ready=0 held="" n merged labels hold
  if [ -n "$previous" ]; then
    commits="$(curl -fsS --max-time 20 "$base/compare/$previous...$sha?per_page=100")" || { echo "0 -"; return; }
  else
    commits="$(curl -fsS --max-time 20 "$base/commits/$sha")" || { echo "0 -"; return; }
  fi
  # "<pr number> <epoch of the merge>" for every squash commit of the release ("... (#123)"); the commit's own date is the merge time
  lines="$(printf '%s' "$commits" | python3 -c '
import json, re, sys
from datetime import datetime
data = json.load(sys.stdin)
for c in (data.get("commits") if isinstance(data, dict) and "commits" in data else [data]):
    m = re.search(r"\(#(\d+)\)\s*$", (c["commit"]["message"].split("\n")[0]))
    if m:
        print(m.group(1), int(datetime.fromisoformat(c["commit"]["committer"]["date"].replace("Z", "+00:00")).timestamp()))
' 2>/dev/null)" || { echo "0 -"; return; }
  while read -r n merged; do
    [ -n "$n" ] || continue
    labels="$(curl -fsS --max-time 20 "$base/issues/$n" | python3 -c 'import sys,json; print(" ".join(l["name"] for l in json.load(sys.stdin)["labels"]))' 2>/dev/null)" || continue
    case " $labels " in *" loop "*) ;; *) continue;; esac
    hold=""
    case " $labels " in *" risk:high "*) hold="#$n(risk:high)";; *" risk:medium "*) hold="#$n(risk:medium)";; esac
    [ -n "$hold" ] || continue
    held="$held $hold"
    [ $((merged + SOAK_MINUTES * 60)) -gt "$ready" ] && ready=$((merged + SOAK_MINUTES * 60))
  done <<<"$lines"
  echo "$ready ${held# }"
}

services_snapshot() { # "<name> <version index>" for every service of both stacks
  for stack in bridge bridgew; do
    docker stack services "$stack" --format '{{.Name}}' 2>/dev/null | while read -r name; do
      echo "$name $(docker service inspect "$name" --format '{{.Version.Index}}')"
    done
  done
}

healthy() {
  local bad
  bad="$(docker service ls --format '{{.Name}} {{.Replicas}}' | awk '$1 ~ /^(bridge|bridgew)_/ {split($2,a,"/"); if (a[1] != a[2]) print $1}')"
  [ -z "$bad" ] || return 1
  curl -fsS --max-time 10 "$API_URL/api/v1/health" | grep -q '"database":true'
}

# Swarm rolls a failing backend back by itself (failure_action: rollback in the stack): then everything is
# "healthy" again — on the OLD version. The running images must be this release's, or it did not deploy.
running_matches_release() { # digests in IMAGES order
  local backend="$1" frontend="$2" worker="$3" spec
  for pair in "bridge_backend $backend" "bridge_frontend $frontend" "bridgew_worker $worker"; do
    set -- $pair
    spec="$(docker service inspect "$1" --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null)"
    case "$spec" in *"@$2"*) ;; *) return 1 ;; esac
  done
}

# What Swarm itself says about an update of one service: UpdateStatus.State is `updating` while it replaces the tasks, `completed` when the new ones took over and held, and `rollback_started` /
# `rollback_completed` / `paused` when it gave up (a failing health check, `failure_action: rollback` in the stack files). UpdateStatus.StartedAt tells OUR update from the one before it.
# Why this is asked (2026-12-25, found on the cloud VM, same script shape): with start-first the OLD task keeps the replica count and the health URL answering while the new one starts — minutes, with this backend's
# health check — and the service's SPEC names the new image from the moment of `docker stack deploy`. «Replicas are up, health answers, the spec has the new digest» was therefore true for a release that Swarm
# rolled back two and a half minutes later; the pass wrote «deployed» and the board stayed on the old version with a record that said the new one.
update_state() { docker service inspect "$1" --format '{{if .UpdateStatus}}{{.UpdateStatus.State}}{{end}}' 2>/dev/null || true; }
update_started() { docker service inspect "$1" --format '{{if .UpdateStatus}}{{.UpdateStatus.StartedAt}}{{end}}' 2>/dev/null || true; }
template_hash() { docker service inspect "$1" --format '{{json .Spec.TaskTemplate}}' 2>/dev/null | sha256sum | cut -c1-16; }
# "<name> <hash of the task template> <UpdateStatus.StartedAt or ->" for every service of both stacks. Only a change of the TASK TEMPLATE (image, env, resources, configs…) makes Swarm replace tasks and write an
# UpdateStatus; a change of a label or of update_config does not — such a service is not waited for (it would never show an update).
update_snapshot() {
  for stack in bridge bridgew; do
    docker stack services "$stack" --format '{{.Name}}' 2>/dev/null | while read -r name; do
      echo "$name $(template_hash "$name") $(update_started "$name" | grep . || echo -)"
    done
  done
}
# pending | ready | failed — over the services whose task template this deploy changed (a service that did not exist before is not in the snapshot: it has no update to read, the replica check covers it)
update_verdict() { # the snapshot taken before the deploy
  local name hash started now_hash now_started st verdict=ready
  while read -r name hash started; do
    [ -n "$name" ] || continue
    now_hash="$(template_hash "$name")"
    [ "$now_hash" != "$hash" ] || continue
    now_started="$(update_started "$name" | grep . || echo -)"
    if [ "$now_started" = "$started" ]; then verdict=pending; continue; fi     # Swarm has not begun our update yet: the state still belongs to the previous one
    st="$(update_state "$name")"
    case "$st" in
      completed) ;;
      rollback_started|rollback_completed|rollback_paused|paused) echo failed; return 0;;
      *) verdict=pending;;
    esac
  done <<<"$1"
  echo "$verdict"
}
# 0 = every changed service was replaced and the API answers, 1 = out of time, 2 = Swarm rolled one of them back by itself
wait_converged() { # the snapshot taken before the deploy
  local waited=0 v
  while [ "$waited" -lt "$MAX_WAIT_SECONDS" ]; do
    v="$(update_verdict "$1")"
    [ "$v" != failed ] || return 2
    if [ "$v" = ready ] && healthy; then
      sleep 8     # the old tasks are still counted for a moment after the update starts: ask twice, a few seconds apart
      v="$(update_verdict "$1")"
      [ "$v" != failed ] || return 2
      if [ "$v" = ready ] && healthy; then return 0; fi
    fi
    sleep 10
    waited=$((waited + 10))
  done
  return 1
}
swarm_says() {
  local name out=""
  for name in bridge_backend bridge_frontend bridgew_worker; do out="${out:+$out, }$name: $(update_state "$name" || true)"; done
  echo "$out"
}

if [ "${1:-}" = status ]; then
  echo "deployed:  $(cat "$STATE_DIR/deployed.txt" 2>/dev/null || echo '<nothing recorded>')"
  echo "failed:    $(cat "$STATE_DIR/failed.txt" 2>/dev/null || echo '<none>')"
  echo "published: $(release_sha 2>/dev/null || echo '<unreachable>')"
  echo "signatures: $VERIFY_SIGNATURES$(command -v cosign >/dev/null 2>&1 || echo ' (cosign is NOT installed here)')$([ -s "$STATE_DIR/signature.txt" ] && echo "; last: $(cat "$STATE_DIR/signature.txt")")"
  if [ -s "$STATE_DIR/soak.txt" ]; then
    read -r soak_id soak_ready _ soak_prs < "$STATE_DIR/soak.txt"
    if [ "${soak_ready:-0}" -gt "$(date +%s)" ]; then echo "soak:      release $soak_id waits $(( (soak_ready - $(date +%s) + 59) / 60 )) more min (${soak_prs:--})"; else echo "soak:      none pending (last decision for release $soak_id)"; fi
  fi
  echo "swarm update state: $(swarm_says)   (rollback_completed = Swarm took the last release back; the services run the previous one)"
  docker service ls --format '  {{.Name}} {{.Replicas}} {{.Image}}' | sed -E 's/@sha256:[a-f0-9]+//' | grep -E '  (bridge|bridgew)_' | sort || true
  exit 0
fi

# `now`: this pass does not wait for the soak.
[ "${1:-}" != now ] || SOAK_MINUTES=0
case "$SOAK_MINUTES" in ''|*[!0-9]*) log "SOAK_MINUTES must be a number of minutes — using 30"; SOAK_MINUTES=30;; esac

case "$VERIFY_SIGNATURES" in off|warn|enforce) ;; *) log "VERIFY_SIGNATURES must be off, warn or enforce — using warn"; VERIFY_SIGNATURES=warn;; esac

exec 9>"$STATE_DIR/lock"
flock -n 9 || { log "another pass is running"; exit 0; }

previous_sha="$(cut -d' ' -f2 "$STATE_DIR/deployed.txt" 2>/dev/null || true)"
flush_pending_reports

# --- a failover to another board is active: do nothing (the old primary must not be brought back by a routine deploy)
other="$(docker node ls -q 2>/dev/null | xargs -r docker node inspect --format '{{.Description.Hostname}} {{index .Spec.Labels "failover"}}' 2>/dev/null | awk -v me="$(hostname)" '$2=="active" && $1!=me {print $1}' | head -1 || true)"
if [ -n "$other" ]; then
  log "a failover to $other is active — not deploying from $(hostname)"
  exit 0
fi

# --- the cloud VM leads (node label leader-site, set by infra/failover/switch-to-vm.sh): this board must not bring the stack back next to it
site_leads="$(docker node ls -q 2>/dev/null | xargs -r docker node inspect --format '{{.Description.Hostname}} {{index .Spec.Labels "leader-site"}}' 2>/dev/null | awk '$2 != "" && $2 != "pi" {print $2; exit}' || true)"
if [ -n "$site_leads" ]; then
  log "the site «${site_leads}» leads (leader-site) — not deploying from $(hostname)"
  exit 0
fi

# --- what is published
sha="$(release_sha)" || { log "GitHub unreachable — nothing done"; exit 0; }
[ -n "$sha" ] || { log "no successful publication yet"; exit 0; }
digests=""
for image in "${IMAGES[@]}"; do
  d="$(registry_digest "$image")" || { log "GHCR unreachable — nothing done"; exit 0; }
  [ -n "$d" ] || { log "no stable tag for $image yet"; exit 0; }
  digests="$digests $d"
done
release_id="$(printf '%s %s' "$sha" "$digests" | sha256sum | cut -c1-16)"

if [ "$release_id" = "$(cut -d' ' -f1 "$STATE_DIR/deployed.txt" 2>/dev/null || true)" ]; then
  # shellcheck disable=SC2086
  if running_matches_release $digests 2>/dev/null; then
    exit 0   # up to date, say nothing
  fi
  # The record says this release is deployed, but the services run other images: an earlier pass wrote «deployed» and Swarm rolled the release back afterwards (or someone deployed another build by hand).
  # Left alone the board would say «up to date» for ever on the old version. The release is marked failed (not retried until a newer one is published), the record is dropped and the owner is told.
  echo "$release_id ${sha:0:8} $(date -u +%FT%TZ)" > "$STATE_DIR/failed.txt"; rm -f "$STATE_DIR/deployed.txt"
  report_deploy rolled_back "$sha" 'recorded as deployed, but the services run other images (Swarm rolled it back, or another build was deployed by hand)'
  notify "🔴 Pi: версия ${sha:0:8} записана как развёрнутая, но сервисы работают на других образах ($(swarm_says)) — она не удержалась" "ничего срочного — плата работает, эта версия не повторяется до выхода новой. 1) что откатил Swarm и почему: docker service ps bridge_backend --no-trunc | head -6 (колонка ERROR); 2) лог упавшей задачи: docker logs <имя задачи со статусом Failed> 2>&1 | tail -40; 3) вставьте это сообщение и вывод в сессию Claude — версия чинится новым PR. Если вы разворачивали сами (deploy.sh local) — ничего."
  exit 1
fi
if [ "$release_id" = "$(cut -d' ' -f1 "$STATE_DIR/failed.txt" 2>/dev/null || true)" ]; then
  log "release $release_id (${sha:0:8}) already failed here — waiting for a newer one"
  exit 0
fi

# --- the soak: a risky change made by the bot goes live only after SOAK_MINUTES (decided once per release, kept)
if [ "$SOAK_MINUTES" -gt 0 ]; then
  soak_file="$STATE_DIR/soak.txt"
  if [ "$(cut -d' ' -f1 "$soak_file" 2>/dev/null || true)" != "$release_id" ]; then
    decision="$(soak_decision "$sha" "$previous_sha")"
    echo "$release_id ${decision%% *} 0 ${decision#* }" > "$soak_file"
  fi
  read -r _ soak_ready soak_told soak_prs < "$soak_file"
  now_epoch="$(date +%s)"
  if [ "${soak_ready:-0}" -gt "$now_epoch" ]; then
    if [ "${soak_told:-0}" = 0 ]; then
      inform "⏳ Pi: версия ${sha:0:8} ждёт выдержки ещё ~$(( (soak_ready - now_epoch + 59) / 60 )) мин — в ней рискованные PR бота: ${soak_prs}." "ничего — версия развернётся сама после выдержки. Если версия не нужна — откатите (откат станет следующим релизом и заменит этот); если ждать не нужно — развернуть сразу: sudo /usr/local/lib/pipe-autodeploy/autodeploy.sh now"
      echo "$release_id $soak_ready 1 $soak_prs" > "$soak_file"
    fi
    exit 0
  fi
fi

log "new release $release_id (commit ${sha:0:8})"

# --- S9: the images must carry the signature of CI (see the header). Said once per release, whatever the mode.
sig_note=""
if [ "$VERIFY_SIGNATURES" != off ]; then
  sig_file="$STATE_DIR/signature.txt"
  # shellcheck disable=SC2086
  if why="$(verify_signatures $digests)"; then
    sig_note=", подписи образов проверены"
    log "the signatures of release $release_id verify"
  else
    told=0
    [ "$(cut -d' ' -f1 "$sig_file" 2>/dev/null || true)" = "$release_id" ] && told=1
    if [ "$VERIFY_SIGNATURES" = enforce ]; then
      log "release $release_id (${sha:0:8}): signature check failed ($why) — NOT deploying"
      if [ "$told" = 0 ]; then
        notify "🔒 Pi: версия ${sha:0:8} НЕ развёрнута — подпись образов не проверилась ($why). Ничего не менялось; повторю на следующем проходе." "ничего, если это короткий сбой Sigstore — следующий проход (раз в 5 минут) повторит сам. Если версия нужна срочно, а проверка не проходит: sudo VERIFY_SIGNATURES=warn /usr/local/lib/pipe-autodeploy/autodeploy.sh now; если подпись не проходит часами — вставьте это сообщение в сессию Claude."
        echo "$release_id enforce refused: $why" > "$sig_file"
      fi
      exit 1
    fi
    sig_note=", БЕЗ проверки подписей"
    log "release $release_id (${sha:0:8}): signature check failed ($why) — deploying anyway (VERIFY_SIGNATURES=warn)"
    if [ "$told" = 0 ]; then
      notify "⚠️ Pi: подпись образов версии ${sha:0:8} не проверилась ($why) — развёртываю, режим warn" "ничего срочного — версия развёртывается, это предупреждение. Если повторяется несколько релизов подряд — вставьте это сообщение в сессию Claude."
      echo "$release_id warn: $why" > "$sig_file"
    fi
  fi
fi

# --- the stack files of that commit
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
for file in "${SERVICES_FILE_GLOB[@]}"; do
  curl -fsSL --max-time 30 "https://raw.githubusercontent.com/$OWNER/$REPO/$sha/infra/bridge-pi/$file" -o "$work/$file" \
    || { log "could not fetch $file of ${sha:0:8} — nothing done"; exit 0; }
  [ -s "$work/$file" ] || { log "$file of ${sha:0:8} is empty — nothing done"; exit 0; }
done
grep -q '^services:' "$work/bridge-pi.yml" && grep -q '^services:' "$work/worker-pi.yml" && grep -q '^services:' "$work/worker-managed-pi.yml" \
  || { notify "⚠️ release ${sha:0:8}: the stack files look wrong — not deployed" "ничего срочного — сайт работает на прежней версии. Релиз с испорченными stack-файлами исправляется новым PR; вставьте это сообщение в сессию Claude, если нового релиза нет в течение дня."; echo "$release_id ${sha:0:8} bad-stack-files" > "$STATE_DIR/failed.txt"; report_deploy failed "$sha" 'the stack files look wrong'; exit 0; }

# --- deploy
before="$(services_snapshot)"
update_before="$(update_snapshot)"
backup="$STATE_DIR/previous-files"
rm -rf "$backup"; mkdir -p "$backup"
for file in "${SERVICES_FILE_GLOB[@]}"; do
  cp -p "$BRIDGE_DIR/$file" "$backup/$file" 2>/dev/null || true
  cp "$work/$file" "$BRIDGE_DIR/$file"
done

deploy_failed=0
( cd "$BRIDGE_DIR" && ./deploy.sh ghcr stable && ./deploy-worker.sh ghcr stable ) || deploy_failed=1

wait_rc=1
if [ "$deploy_failed" = 0 ]; then wait_converged "$update_before" && wait_rc=0 || wait_rc=$?; fi

if [ "$wait_rc" = 0 ] || [ "$wait_rc" = 2 ]; then
  # shellcheck disable=SC2086
  if [ "$wait_rc" = 0 ] && running_matches_release $digests; then
    echo "$release_id ${sha:0:8} $(date -u +%FT%TZ)" > "$STATE_DIR/deployed.txt"
    rm -f "$STATE_DIR/failed.txt"
    inform "✅ Pi: развёрнута версия ${sha:0:8} (релиз $release_id${sig_note})" "ничего."
    report_deploy deployed "$sha"
    exit 0
  fi

  # Swarm already rolled back (it said so while we waited, or the images are the old ones). Rolling back again would go FORWARD to the bad one.
  [ "$wait_rc" != 2 ] || log "release $release_id: Swarm rolled the update back by itself ($(swarm_says))"
  for file in "${SERVICES_FILE_GLOB[@]}"; do
    [ -f "$backup/$file" ] && cp "$backup/$file" "$BRIDGE_DIR/$file"
  done
  echo "$release_id ${sha:0:8} $(date -u +%FT%TZ)" > "$STATE_DIR/failed.txt"
  notify "🔴 Pi: версия ${sha:0:8} не прошла проверку Swarm — он сам откатил сервисы на предыдущую ($(swarm_says))" "ничего срочного — сайт работает на предыдущей версии, этот релиз больше не повторяется. Причину смотрите: docker service ps bridge_backend --no-trunc | head -6 (колонка ERROR) и docker logs <имя задачи со статусом Failed> 2>&1 | tail -40. Исправляется новым PR: вставьте это сообщение в сессию Claude; руками откатывать не нужно."
  report_deploy rolled_back "$sha" 'Swarm rolled the services back to the previous images'
  exit 1
fi

# --- not healthy: put back what this deploy touched
log "release $release_id did not come up healthy — rolling back"
after="$(services_snapshot)"
while read -r name index; do
  [ -n "$name" ] || continue
  old="$(printf '%s\n' "$before" | awk -v n="$name" '$1==n {print $2}')"
  if [ -n "$old" ] && [ "$old" != "$index" ]; then
    # a second `docker service rollback` swaps the previous and the current spec again — it would put the FAILED release back
    case "$(update_state "$name")" in rollback_*) log "$name was already rolled back by Swarm"; continue;; esac
    docker service rollback "$name" >/dev/null 2>&1 && log "rolled back $name" || log "could not roll back $name"
  fi
done <<<"$after"
for file in "${SERVICES_FILE_GLOB[@]}"; do
  [ -f "$backup/$file" ] && cp "$backup/$file" "$BRIDGE_DIR/$file"
done
echo "$release_id ${sha:0:8} $(date -u +%FT%TZ)" > "$STATE_DIR/failed.txt"
notify "🔴 Pi: версия ${sha:0:8} не поднялась (проверка здоровья) — откат на предыдущую; новый релиз попробуем, когда он появится" "ничего срочного — сайт работает на предыдущей версии. Причина: sudo journalctl -u pipe-autodeploy -n 60 на этой плате; вставьте это сообщение в сессию Claude — релиз нужно исправить новым PR."
report_deploy rolled_back "$sha" 'the services did not become healthy in time'
exit 1
