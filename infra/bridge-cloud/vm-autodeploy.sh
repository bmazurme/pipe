#!/usr/bin/env bash
#
# Keeps the bridge stack on the CLOUD VM on the newest `stable` release — pull model, run on the VM by a systemd timer (CLOUD-FIRST-PLAN Stage 6 item 3, decision D3). It is infra/autodeploy's
# release logic for a stack with two services; the same release id (commit + the three image digests) as white's, so «the two layers run the same code» is a fact one can compare.
#
#   vm-autodeploy.sh            one pass: deploy a new release when there is one; roll back when it does not come up healthy
#   vm-autodeploy.sh now        the same without waiting for the soak
#   vm-autodeploy.sh status     what is deployed, what is published, the last failure, the age of «up to date»
#
# What a pass does, and what it deliberately does not:
#   - a RELEASE is what publish-images.yml marked `stable` after publishing all three images of a commit. When its id differs from the deployed one, the VM's `bridge_backend` and
#     `bridge_frontend` are updated IN PLACE to the new digests (`docker service update --image …@sha256:…`, start-first, Swarm's own rollback on a failing health check). The stack file is NOT reapplied: the
#     fence (SITE_ID, LEADER_ENFORCE, the Telegram switch) lives there and changes only through cloud-stack.sh;
#   - the soak (S3) is the same as white's: a release carrying a risky change made by the bot waits SOAK_MINUTES after its merge, so the two layers stay in step;
#   - the SAFETY check no other deploy has: while this database's own term is epoch 0 (this site is not the leader), the new backend must still report `leader:false` on /health/leader. A release that
#     makes the VM claim leadership is a failure, rolled back, never «deployed»;
#   - it does nothing while `bridge_backend` is wanted at 0 replicas (the VM was fenced or is following the home after a failback) and when there is no stack yet (cloud-stack.sh deploys the first one);
#   - the worker container (`pipe-worker-vm`) is NOT touched here: replacing it would kill a running job. It has its own timer, worker-update.sh, which waits for an idle worker, proves the new image (ready + selftest) and rolls back;
#   - it REPORTS every release's outcome to bridge (POST /api/v1/loop/deploys, site `vm`), like white's does: a release that came up is recorded and lifts a pause that an earlier failed release set; one that did not come up
#     stops the automation (only when this VM's bridge is the one that serves — the endpoint ignores a standby's failure for the pause) and tells the owner which PRs were in it. Needs BRIDGE_API_KEY (the owner's boards-only key,
#     the same one the cloud agent uses; the installer copies it, never printing it); without it nothing is reported. Two ways to reach bridge, tried in this order (API_URLS): the public name (which follows the leader —
#     the home bridge when the home leads) and this VM's own backend (127.0.0.1:3300, when the public name does not answer from here). A report bridge cannot take is kept in STATE_DIR/deploy-report.pending and sent on a later pass.
#     The «Облако (VM)» tile (infra/cloudagent) shows the running commit (VERSION_FILE) and the age of `last-current` — touched on every pass where the VM is up to date, so a VM that has fallen behind (a failed or held release,
#     a stuck timer) turns into a remark after 26 h and a problem after 50 h.
#   - it asks this VM's own backend whether reports releases are still signed (SIGNING_URL, no key needed) after every deploy and on every up-to-date pass, and tells the owner once when signing vanished, a key does not read or a key is gone (signing_check);
# Settings (/etc/pipe-vm-autodeploy.env): OWNER, REPO, STATE_DIR (/var/lib/pipe-vm-autodeploy), MAX_WAIT_SECONDS (420; POLL_SECONDS 10 and SETTLE_SECONDS 8 are test hooks), SOAK_MINUTES (30), VERIFY_SIGNATURES (off|warn|enforce, default warn; needs cosign), NOTIFY_CMD (optional), BRIDGE_API_KEY (optional, see above), SITE_ID (vm), API_URLS (space-separated, tried in order), LIB.
set -euo pipefail

OWNER="${OWNER:-bmazurme}"
REPO="${REPO:-pipe}"
STATE_DIR="${STATE_DIR:-/var/lib/pipe-vm-autodeploy}"
LIB="${LIB:-/usr/local/lib/pipe-bridge-cloud}"
MAX_WAIT_SECONDS="${MAX_WAIT_SECONDS:-420}"
POLL_SECONDS="${POLL_SECONDS:-10}"        # how often health is asked while waiting (a test hook)
SETTLE_SECONDS="${SETTLE_SECONDS:-8}"      # the old tasks are still counted for a moment after an update starts: ask twice, this far apart
SOAK_MINUTES="${SOAK_MINUTES:-30}"
VERIFY_SIGNATURES="${VERIFY_SIGNATURES:-warn}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3300/api/v1/health}"
LEADER_URL="${LEADER_URL:-http://127.0.0.1:3300/api/v1/health/leader}"
FRONT_URL="${FRONT_URL:-http://127.0.0.1:3305/}"
SIGNING_URL="${SIGNING_URL:-http://127.0.0.1:3300/api/v1/reports-release/signing}"
SIGN_IDENTITY="${SIGN_IDENTITY:-https://github.com/$OWNER/$REPO/.github/workflows/publish-images.yml@refs/heads/main}"
SIGN_ISSUER="${SIGN_ISSUER:-https://token.actions.githubusercontent.com}"
IMAGES=(pipe-bridge-backend pipe-bridge-frontend pipe-worker)
SITE_ID="${SITE_ID:-vm}"
API_URLS="${API_URLS:-https://api.bridge.ntlstl.dev http://127.0.0.1:3300}"

log() { echo "[$(date -u +%FT%TZ)] $*"; }
# alert "message" "what the owner does" — the second argument is the «ЧТО СДЕЛАТЬ» block (the owner's rule of 2026-12-11: always, also «ничего»); the log keeps the message alone
alert() { log "$1"; echo "[$(date -u +%FT%TZ)] $1" >> "$STATE_DIR/alerts.log"; if [ -n "${NOTIFY_CMD:-}" ]; then $NOTIFY_CMD "$1"$'\n\n'"ЧТО СДЕЛАТЬ: ${2:-ничего.}" || true; fi; }
# inform: a message that is NOT a problem (a release went out, one is waiting for its soak) — always logged and kept in alerts.log, sent to NOTIFY_CMD only with NOTIFY_LEVEL=all. The default is «alarms» (the owner's rule of 2026-12-24): Telegram is for what needs a look, not for every release.
inform() { if [ "${NOTIFY_LEVEL:-alarms}" = all ]; then alert "$@"; else log "$1"; echo "[$(date -u +%FT%TZ)] $1" >> "$STATE_DIR/alerts.log"; fi; }
mkdir -p "$STATE_DIR"

# Tells bridge how a release went: report_deploy <deployed|rolled_back|failed> <full sha> [detail]. Never fails the deploy: no key = silent, bridge not reachable by any of API_URLS = kept for the next pass.
# The key goes to curl on stdin, never in argv.
report_body() { # result sha previous detail
  RESULT="$1" SHA="$2" PREVIOUS="$3" DETAIL="$4" SITE="$SITE_ID" python3 -c '
import json, os
body = {"result": os.environ["RESULT"], "sha": os.environ["SHA"], "site": os.environ["SITE"]}
if os.environ.get("PREVIOUS"):
    body["previousSha"] = os.environ["PREVIOUS"]
if os.environ.get("DETAIL"):
    body["detail"] = os.environ["DETAIL"][:500]
print(json.dumps(body))
'
}
send_report() { # json-body → success when bridge took it (the first of API_URLS that does)
  local url
  for url in $API_URLS; do
    printf 'header = "Authorization: Bearer %s"\n' "$BRIDGE_API_KEY" \
      | curl -K - -fsS --max-time 10 -X POST -H 'Content-Type: application/json' --data "$1" "$url/api/v1/loop/deploys" >/dev/null 2>&1 && return 0
  done
  return 1
}
report_deploy() {
  [ -n "${BRIDGE_API_KEY:-}" ] || return 0
  local body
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
  token="$(curl -fsS --max-time 20 "https://ghcr.io/token?scope=repository:$OWNER/$image:pull&service=ghcr.io" | python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])')" || return 1
  curl -fsSI --max-time 20 -H "Authorization: Bearer $token" \
    -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' \
    "https://ghcr.io/v2/$OWNER/$image/manifests/stable" | tr -d '\r' | awk -F': ' 'tolower($1)=="docker-content-digest"{print $2}'
}
release_sha() {
  curl -fsS --max-time 20 "https://api.github.com/repos/$OWNER/$REPO/actions/workflows/publish-images.yml/runs?branch=main&status=success&per_page=1" \
    | python3 -c 'import sys,json; r=json.load(sys.stdin)["workflow_runs"]; print(r[0]["head_sha"] if r else "")'
}
verify_signatures() { # digests in IMAGES order; prints why on failure
  command -v cosign >/dev/null 2>&1 || { echo "cosign is not installed on this VM"; return 1; }
  local ds=("$@") i out
  for i in "${!IMAGES[@]}"; do
    out="$(timeout 90 cosign verify --certificate-identity "$SIGN_IDENTITY" --certificate-oidc-issuer "$SIGN_ISSUER" "ghcr.io/$OWNER/${IMAGES[$i]}@${ds[$i]}" 2>&1 >/dev/null)" \
      || { echo "${IMAGES[$i]}: $(printf '%s' "$out" | awk 'NF {last=$0} END {print substr(last, 1, 160)}')"; return 1; }
  done
}
# «<epoch the release may go live, 0 = now> <the pull requests that hold it>» — the same decision as infra/autodeploy's (labels `loop` + `risk:medium|high`). Never fails.
soak_decision() { # sha previous-sha
  local sha="$1" previous="$2" base="https://api.github.com/repos/$OWNER/$REPO" commits lines ready=0 held="" n merged labels hold
  if [ -n "$previous" ]; then commits="$(curl -fsS --max-time 20 "$base/compare/$previous...$sha?per_page=100")" || { echo "0 -"; return; }
  else commits="$(curl -fsS --max-time 20 "$base/commits/$sha")" || { echo "0 -"; return; }; fi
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

wanted() { docker service ls --format '{{.Name}} {{.Replicas}}' | awk -v n="$1" '$1==n {split($2,a,"/"); print a[2]}'; }
healthy() {
  local bad; bad="$(docker service ls --format '{{.Name}} {{.Replicas}}' | awk '$1 ~ /^bridge_(backend|frontend)$/ {split($2,a,"/"); if (a[1] != a[2]) print $1}')"
  [ -z "$bad" ] || return 1
  curl -fsS --max-time 10 "$HEALTH_URL" | grep -q '"database":true' && curl -fsS --max-time 10 -o /dev/null "$FRONT_URL"
}
wait_healthy() {
  local waited=0
  while [ "$waited" -lt "$MAX_WAIT_SECONDS" ]; do
    if healthy; then sleep "$SETTLE_SECONDS"; healthy && return 0; fi
    sleep "$POLL_SECONDS"; waited=$((waited + POLL_SECONDS))
  done
  return 1
}
running_matches_release() { # backend digest, frontend digest
  local spec
  for pair in "bridge_backend $1" "bridge_frontend $2"; do
    # shellcheck disable=SC2086
    set -- $pair
    spec="$(docker service inspect "$1" --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null)"
    case "$spec" in *"@$2"*) ;; *) return 1;; esac
  done
}
# this site is NOT the leader while its database's own term is epoch 0 (cloud-stack.sh set it): then the backend must say so
fenced_by_term() { local t; t="$(bash "$LIB/bridge-pg.sh" own-term 2>/dev/null | tail -1)"; [ "${t%%|*}" = 0 ]; }
fence_holds() { fenced_by_term || return 0; local body; body="$(curl -s --max-time 10 "$LEADER_URL" || true)"; case "$body" in *'"leader":true'*) return 1;; *) return 0;; esac; }

write_version() { # sha release_id
  printf '%s %s %s\n' "$1" "$2" "$(date -u +%FT%TZ)" > "$STATE_DIR/version.tmp" && mv "$STATE_DIR/version.tmp" "$STATE_DIR/version"
}
current() { touch "$STATE_DIR/last-current"; }   # the VM is up to date with what is published — the age of this file is the drift the Dashboard shows

# The signing of reports releases (bridge/apps/backend/src/reports-release): right after a release is deployed — and on every pass where the VM is up to date — this VM's own backend is asked, without a key, whether
# it still signs (`GET /api/v1/reports-release/signing` → {enabled, keyIds, invalid}). What the owner is told, once per change (STATE_DIR/signing-seen holds the key ids last seen working, signing-told what was said):
#   - signing was on and is now off (typically a deploy or a move without REPORTS_RELEASE_SIGNING_KEYS: reports with trusted keys would refuse every unsigned release);
#   - a configured key does not read;
#   - a key that signed is gone from the pool.
# It never fails or rolls back a deploy (a release without signing still runs), never prints a key (the answer holds key ids only), says nothing on a backend that does not know the route (an older image) or does not answer.
signing_check() {
  local body parsed enabled ids invalid seen told cur missing k
  body="$(curl -fsS --max-time 10 "$SIGNING_URL" 2>/dev/null)" || return 0
  parsed="$(printf '%s' "$body" | python3 -c '
import json, sys
d = json.load(sys.stdin)
ids = d["keyIds"]
if not isinstance(d["enabled"], bool) or not isinstance(ids, list) or not all(isinstance(i, str) and i.isalnum() for i in ids):
    raise SystemExit(1)
print("1" if d["enabled"] else "0", ",".join(sorted(ids)) or "-", int(d.get("invalid", 0)))
' 2>/dev/null)" || return 0
  read -r enabled ids invalid <<<"$parsed"
  [ -n "${enabled:-}" ] || return 0
  seen="$(cat "$STATE_DIR/signing-seen" 2>/dev/null || true)"
  told="$(cat "$STATE_DIR/signing-told" 2>/dev/null || true)"
  cur=ok; missing=""
  if [ "$invalid" -gt 0 ]; then cur="invalid:$invalid:$ids"
  elif [ "$enabled" = 0 ]; then [ -n "$seen" ] && cur=off || return 0
  else
    for k in ${seen//,/ }; do case ",$ids," in *",$k,"*) ;; *) missing="$missing $k";; esac; done
    [ -z "$missing" ] || cur="lost:${missing# }"
  fi
  case "$cur" in
    ok)
      printf '%s' "$ids" > "$STATE_DIR/signing-seen"
      if [ -n "$told" ]; then rm -f "$STATE_DIR/signing-told"; alert "VM: the signing of reports releases is in order again (keys: $ids)" "ничего."; fi ;;
    lost:*)
      # told once: what is working now becomes the reference, so the next pass is «ok»
      printf '%s' "$ids" > "$STATE_DIR/signing-seen"
      alert "VM: a key that signed reports releases is gone from REPORTS_RELEASE_SIGNING_KEYS (${cur#lost:}); still signing with: $ids" "если ключ убрали намеренно (ротация) — ничего. Если нет: верните его — sudo /usr/local/lib/pipe-bridge-cloud/deploy-cloud.sh set REPORTS_RELEASE_SIGNING_KEYS (значения через запятую, со stdin; приватные строки — в менеджере паролей или ~/.pipe-release-keys/*.private на Mac), затем deploy-cloud.sh up --as-leader с теми же образами." ;;
    *)
      [ "$cur" != "$told" ] || return 0
      printf '%s' "$cur" > "$STATE_DIR/signing-told"
      if [ "$cur" = off ]; then
        alert "VM: the signing of reports releases was on (keys: ${seen:-?}) and is now OFF — bridge has no readable key in REPORTS_RELEASE_SIGNING_KEYS; reports with trusted keys will refuse unsigned releases" "1) возьмите active.private из менеджера паролей (или ~/.pipe-release-keys/active.private на Mac); 2) на VM: sudo /usr/local/lib/pipe-bridge-cloud/deploy-cloud.sh set REPORTS_RELEASE_SIGNING_KEYS (значение со stdin), затем deploy-cloud.sh up --as-leader с теми же образами; 3) проверьте: curl -s http://127.0.0.1:3300/api/v1/reports-release/signing — enabled должен стать true."
      else
        alert "VM: ${invalid} key(s) in REPORTS_RELEASE_SIGNING_KEYS do not read (Ed25519, PKCS#8 DER in base64 is needed); working: $ids" "исправьте строку: sudo /usr/local/lib/pipe-bridge-cloud/deploy-cloud.sh set REPORTS_RELEASE_SIGNING_KEYS (значения через запятую, со stdin), затем deploy-cloud.sh up --as-leader; проверьте curl -s http://127.0.0.1:3300/api/v1/reports-release/signing — invalid должен стать 0."
      fi ;;
  esac
  return 0
}

if [ "${1:-}" = status ]; then
  echo "deployed:  $(cat "$STATE_DIR/deployed.txt" 2>/dev/null || echo '<nothing recorded>')"
  echo "failed:    $(cat "$STATE_DIR/failed.txt" 2>/dev/null || echo '<none>')"
  echo "published: $(release_sha 2>/dev/null || echo '<unreachable>')"
  if [ -f "$STATE_DIR/last-current" ]; then echo "up to date as of: $(( ($(date +%s) - $(date -r "$STATE_DIR/last-current" +%s)) / 60 )) min ago"; else echo "up to date as of: never recorded"; fi
  [ -s "$STATE_DIR/alerts.log" ] && { echo "last alerts:"; tail -3 "$STATE_DIR/alerts.log" | sed 's/^/  /'; }
  docker service ls --format '  {{.Name}} {{.Replicas}} {{.Image}}' | sed -E 's/@sha256:[a-f0-9]+//' | grep -E '  bridge_' | sort || true
  exit 0
fi
[ "${1:-}" != now ] || SOAK_MINUTES=0
case "$SOAK_MINUTES" in ''|*[!0-9]*) log "SOAK_MINUTES must be a number of minutes — using 30"; SOAK_MINUTES=30;; esac
case "$VERIFY_SIGNATURES" in off|warn|enforce) ;; *) log "VERIFY_SIGNATURES must be off, warn or enforce — using warn"; VERIFY_SIGNATURES=warn;; esac

exec 9>"$STATE_DIR/lock"
flock -n 9 || { log "another pass is running"; exit 0; }

# --- is there a stack to keep current, and does anyone want it running?
w_back="$(wanted bridge_backend)"
[ -n "$w_back" ] || { log "no stack «bridge» on this VM yet (cloud-stack.sh deploy makes the first one) — nothing done"; exit 0; }
[ "$w_back" != 0 ] || { log "bridge_backend is wanted at 0 replicas (fenced, or following the home) — not deploying"; exit 0; }

previous_sha="$(cut -d' ' -f2 "$STATE_DIR/deployed.txt" 2>/dev/null || true)"
flush_pending_reports
sha="$(release_sha)" || { log "GitHub unreachable — nothing done"; exit 0; }
[ -n "$sha" ] || { log "no successful publication yet"; exit 0; }
digests=""
for image in "${IMAGES[@]}"; do
  d="$(registry_digest "$image")" || { log "GHCR unreachable — nothing done"; exit 0; }
  [ -n "$d" ] || { log "no stable tag for $image yet"; exit 0; }
  digests="$digests $d"
done
release_id="$(printf '%s %s' "$sha" "$digests" | sha256sum | cut -c1-16)"
# shellcheck disable=SC2086
set -- $digests; backend_d="$1"; frontend_d="$2"

if [ "$release_id" = "$(cut -d' ' -f1 "$STATE_DIR/deployed.txt" 2>/dev/null || true)" ]; then current; signing_check; exit 0; fi
# what runs is already this release (deployed by hand, or by cloud-stack.sh from white's digests): record it, no change
if running_matches_release "$backend_d" "$frontend_d" 2>/dev/null; then
  echo "$release_id ${sha:0:8} $(date -u +%FT%TZ)" > "$STATE_DIR/deployed.txt"; write_version "${sha:0:8}" "$release_id"; current
  log "the VM already runs release $release_id (${sha:0:8}) — recorded"; signing_check; exit 0
fi
if [ "$release_id" = "$(cut -d' ' -f1 "$STATE_DIR/failed.txt" 2>/dev/null || true)" ]; then log "release $release_id (${sha:0:8}) already failed here — waiting for a newer one"; exit 0; fi

# --- the soak
if [ "$SOAK_MINUTES" -gt 0 ]; then
  soak_file="$STATE_DIR/soak.txt"
  if [ "$(cut -d' ' -f1 "$soak_file" 2>/dev/null || true)" != "$release_id" ]; then
    decision="$(soak_decision "$sha" "$previous_sha")"; echo "$release_id ${decision%% *} 0 ${decision#* }" > "$soak_file"
  fi
  read -r _ soak_ready soak_told soak_prs < "$soak_file"
  if [ "${soak_ready:-0}" -gt "$(date +%s)" ]; then
    [ "${soak_told:-0}" != 0 ] || { inform "VM: release ${sha:0:8} waits for its soak (~$(( (soak_ready - $(date +%s) + 59) / 60 )) min): ${soak_prs}" "ничего — версия развернётся сама после выдержки; если она не нужна, откатите (откат станет следующим релизом)."; echo "$release_id $soak_ready 1 $soak_prs" > "$soak_file"; }
    exit 0
  fi
fi
log "new release $release_id (commit ${sha:0:8})"

# --- signatures
if [ "$VERIFY_SIGNATURES" != off ]; then
  # shellcheck disable=SC2086
  if why="$(verify_signatures $digests)"; then log "the signatures of release $release_id verify"
  elif [ "$VERIFY_SIGNATURES" = enforce ]; then alert "VM: release ${sha:0:8} NOT deployed — the image signatures do not verify ($why)" "ничего срочного — на VM остаётся прежняя версия, повтор на следующем проходе. Если подпись не проходит часами — вставьте это сообщение в сессию Claude."; exit 1
  else log "release ${sha:0:8}: signature check failed ($why) — deploying anyway (VERIFY_SIGNATURES=warn)"; fi
fi

# --- deploy in place, remembering what to go back to
old_backend="$(docker service inspect bridge_backend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}')"
old_frontend="$(docker service inspect bridge_frontend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}')"
b_ref="ghcr.io/$OWNER/pipe-bridge-backend:stable@$backend_d"; f_ref="ghcr.io/$OWNER/pipe-bridge-frontend:stable@$frontend_d"
deploy_failed=0
docker service update --with-registry-auth --image "$b_ref" --detach=true bridge_backend >/dev/null || deploy_failed=1
[ "$deploy_failed" = 1 ] || docker service update --with-registry-auth --image "$f_ref" --detach=true bridge_frontend >/dev/null || deploy_failed=1

if [ "$deploy_failed" = 0 ] && wait_healthy; then
  if ! running_matches_release "$backend_d" "$frontend_d"; then
    echo "$release_id ${sha:0:8} $(date -u +%FT%TZ)" > "$STATE_DIR/failed.txt"
    report_deploy rolled_back "$sha" 'Swarm rolled the services back to the previous images'
    alert "VM: release ${sha:0:8} did not hold — Swarm rolled the services back to the previous images" "ничего срочного — VM работает на прежней версии, этот релиз не повторяется. Вставьте это сообщение в сессию Claude: релиз нужно исправить новым PR."; exit 1
  fi
  if ! fence_holds; then
    log "the new backend reports leader:true while this database's term is epoch 0 — the fence is broken"
    docker service rollback bridge_backend >/dev/null 2>&1 || true; docker service rollback bridge_frontend >/dev/null 2>&1 || true
    echo "$release_id ${sha:0:8} $(date -u +%FT%TZ)" > "$STATE_DIR/failed.txt"
    report_deploy rolled_back "$sha" 'the new backend made the standby VM claim leadership (the fence broke)'
    alert "VM: release ${sha:0:8} ROLLED BACK — it made the standby VM claim leadership (the fence broke). Do not retry until it is fixed." "1) проверьте, что лидер один: curl -s https://api.bridge.ntlstl.dev/api/v1/health/leader и на VM docker service ls; 2) вручную ничего не запускайте; 3) вставьте это сообщение в сессию Claude — это ошибка релиза, чинится новым PR."; exit 1
  fi
  echo "$release_id ${sha:0:8} $(date -u +%FT%TZ)" > "$STATE_DIR/deployed.txt"; rm -f "$STATE_DIR/failed.txt"
  write_version "${sha:0:8}" "$release_id"; current
  report_deploy deployed "$sha"
  if fenced_by_term; then inform "VM: release ${sha:0:8} deployed (still fenced, healthy)" "ничего."; else inform "VM: release ${sha:0:8} deployed (leader, healthy)" "ничего."; fi
  signing_check
  exit 0
fi

log "release $release_id did not come up healthy — rolling back"
docker service rollback bridge_backend >/dev/null 2>&1 || log "could not roll back bridge_backend (back to $old_backend)"
docker service rollback bridge_frontend >/dev/null 2>&1 || log "could not roll back bridge_frontend (back to $old_frontend)"
echo "$release_id ${sha:0:8} $(date -u +%FT%TZ)" > "$STATE_DIR/failed.txt"
if [ "$deploy_failed" = 1 ]; then report_deploy failed "$sha" 'docker service update failed'; else report_deploy rolled_back "$sha" 'the services did not become healthy in time'; fi
alert "VM: release ${sha:0:8} did not come up healthy — rolled back to the previous one; the next release will be tried" "ничего срочного — VM работает на прежней версии. Причина: sudo journalctl -u pipe-vm-autodeploy -n 60 на VM; вставьте это сообщение в сессию Claude."
exit 1
