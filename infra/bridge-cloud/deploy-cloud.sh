#!/usr/bin/env bash
#
# The bridge stack on the cloud VM (stack `bridge`, bridge-cloud.yml). Run as root ON the VM; cloud-stack.sh drives it from a workstation.
#
#   deploy-cloud.sh init            # creates /etc/pipe-bridge-cloud.env (mode 600): the database password of bridge-pg, JWT secrets of THIS site, a placeholder encryption key
#   deploy-cloud.sh set KEY         # stores one value read from stdin (EMAILS — the sign-in allowlist — comes from white this way; never printed)
#   deploy-cloud.sh load-secrets    # KEY=VALUE lines on stdin (white's sign-in, Telegram, alert and GitHub values + its JWT/encryption keys, sent by switch-to-vm.sh): stored, nothing printed but the names
#   deploy-cloud.sh check           # which keys are set (names only)
#   deploy-cloud.sh up              # IMAGE_BACKEND and IMAGE_FRONTEND (pinned by digest) in the environment; deploys the FENCED stack
#   deploy-cloud.sh up --as-leader  # return-to-vm.sh: the same stack, for a database whose own term already says «this VM leads» (site vm, epoch ≥ 1) — refused for any other term
#   deploy-cloud.sh status | down
#
# `up` refuses unless: bridge-pg is running; both images are pinned by digest (the very ones white runs); this database's own term is epoch 0 — i.e. older than any leader record, so the
# backend starts fenced and cannot become a second leader (the term is set by cloud-stack.sh; becoming the leader is Stage 8 and is NOT something this script does).
# The file is read as data (KEY=VALUE lines), never executed. Environment (tests): PIPE_ETC, STACK_FILE.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ETC="${PIPE_ETC:-/etc}"
ENV_FILE="$ETC/pipe-bridge-cloud.env"
PG_ENV="$ETC/pipe-bridge-pg.env"
STACK=bridge
STACK_FILE="${STACK_FILE:-$HERE/bridge-cloud.yml}"
PG_SCRIPT="${PG_SCRIPT:-$HERE/bridge-pg.sh}"
# what `load-secrets` may carry over from white (everything else — the database password, SITE_ID, the Garage keys, the vpn-client proxy — is THIS site's own)
LEADER_KEYS=(JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY CREDENTIALS_ENC_KEY_CURRENT CREDENTIALS_ENC_KEY_V2 CREDENTIALS_ENC_KEY_V3 CREDENTIALS_ENC_KEY_V4 EMAILS YANDEX_ID YANDEX_SECRET GITHUB_ID GITHUB_SECRET
  TELEGRAM_BOT_TOKEN TELEGRAM_CHAT_ID ALERT_WEBHOOK_URL ALERT_WEBHOOK_TOKEN ALERT_WEBHOOK_FORMAT ALERT_SMTP_URL ALERT_EMAIL_TO ALERT_EMAIL_FROM LOOP_GITHUB_TOKEN REPORTS_RELEASE_SIGNING_KEYS GITHUB_WEBHOOK_SECRET GITHUB_REPO GITHUB_BASE_BRANCH)
KNOWN=(POSTGRES_PASSWORD API_HOST APP_HOST LANDING_HOST TELEGRAM_POLLING "${LEADER_KEYS[@]}")
REQUIRED=(POSTGRES_PASSWORD JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY EMAILS)

usage() { sed -n '3,14p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
[ "$(id -u)" = 0 ] || [ -n "${DEPLOY_ALLOW_NONROOT:-}" ] || { echo "run as root (sudo)" >&2; exit 1; }
has() { [ -f "$ENV_FILE" ] && grep -q "^$1=." "$ENV_FILE"; }
put() {
  local tmp; tmp="$(mktemp "$(dirname "$ENV_FILE")/.env.XXXXXX")"
  { [ -f "$ENV_FILE" ] && grep -v "^$1=" "$ENV_FILE" || true; } > "$tmp"
  printf '%s=%s\n' "$1" "$2" >> "$tmp"; mv "$tmp" "$ENV_FILE"; chmod 600 "$ENV_FILE"
}
load_env() {
  local line key value
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue;; esac
    key="${line%%=*}"; value="${line#*=}"
    case " ${KNOWN[*]} " in *" $key "*) ;; *) continue;; esac
    [ -n "${!key:-}" ] || export "$key=$value"
  done < "$ENV_FILE"
}

case "${1:-}" in
  init)
    umask 077; touch "$ENV_FILE"; chmod 600 "$ENV_FILE"
    if has POSTGRES_PASSWORD; then echo "POSTGRES_PASSWORD: already set"; else
      pw="$(sed -n 's/^POSTGRES_PASSWORD=//p' "$PG_ENV" 2>/dev/null | head -1)"
      [ -n "$pw" ] || { echo "no POSTGRES_PASSWORD in $PG_ENV — bridge-pg is not set up (cloud-pg.sh primary)" >&2; exit 1; }
      put POSTGRES_PASSWORD "$pw"; echo "POSTGRES_PASSWORD: taken from bridge-pg (not shown)"
    fi
    for k in JWT_SECRET REFRESH_JWT_SECRET; do
      if has "$k"; then echo "$k: already set"; else put "$k" "$(openssl rand -hex 48)"; echo "$k: generated (this site's own — sessions of white are not valid here, by design, until Stage 8)"; fi
    done
    if has CREDENTIALS_ENC_KEY; then echo "CREDENTIALS_ENC_KEY: already set"; else put CREDENTIALS_ENC_KEY "$(openssl rand -base64 32)"; echo "CREDENTIALS_ENC_KEY: a PLACEHOLDER (nothing stored on white can be decrypted here until Stage 8)"; fi
    echo "next: the sign-in allowlist: ssh white 'grep ^EMAILS= ~/.pipe/bridge.env' | …  deploy-cloud.sh set EMAILS   (cloud-stack.sh does it)"
    exit 0;;
  set)
    key="${2:?usage: deploy-cloud.sh set KEY}"
    case " ${KNOWN[*]} " in *" $key "*) ;; *) echo "unknown key $key" >&2; exit 2;; esac
    IFS= read -r value || true
    [ -n "$value" ] || { echo "empty value, nothing changed" >&2; exit 1; }
    case "$value" in *[[:space:]]*) echo "value contains whitespace — the file is KEY=value lines" >&2; exit 1;; esac
    umask 077; touch "$ENV_FILE"; put "$key" "$value"; echo "$key: stored"; exit 0;;
  load-secrets)
    # All lines are read and judged BEFORE any key is written: one bad line stores nothing. Values are never echoed.
    pairs=(); bad=0
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in ''|'#'*) continue;; esac
      key="${line%%=*}"; value="${line#*=}"
      case " ${LEADER_KEYS[*]} " in *" $key "*) ;; *) echo "REFUSED: «${key}» is not a key that may be carried over — nothing stored" >&2; bad=1; continue;; esac
      [ -n "$value" ] || { echo "REFUSED: «${key}» has an empty value — nothing stored" >&2; bad=1; continue; }
      case "$value" in *[[:space:]]*) echo "REFUSED: «${key}» contains whitespace (the file is KEY=value lines) — nothing stored" >&2; bad=1; continue;; esac
      pairs+=("$key=$value")
    done
    [ "$bad" = 0 ] || exit 1
    [ ${#pairs[@]} -gt 0 ] || { echo "REFUSED: no KEY=VALUE lines on stdin" >&2; exit 1; }
    umask 077; touch "$ENV_FILE"; chmod 600 "$ENV_FILE"
    for pair in "${pairs[@]}"; do put "${pair%%=*}" "${pair#*=}"; done
    echo "stored ${#pairs[@]} keys: $(for pair in "${pairs[@]}"; do printf '%s ' "${pair%%=*}"; done)"
    exit 0;;
  check)
    for k in "${REQUIRED[@]}"; do has "$k" && echo "set      $k" || echo "MISSING  $k"; done; exit 0;;
  status) docker stack services "$STACK"; docker stack ps "$STACK" --no-trunc --format '{{.Name}}\t{{.CurrentState}}\t{{.Error}}' | head -12; exit 0;;
  down) docker stack rm "$STACK"; echo "removed the stack $STACK (volumes bridge_bridge_uploads, bridge_landing_site stay)"; exit 0;;
  up) ;;
  *) usage;;
esac

[ -f "$ENV_FILE" ] || { echo "REFUSED: no $ENV_FILE — run init" >&2; exit 1; }
load_env
missing=(); for k in "${REQUIRED[@]}"; do [ -n "${!k:-}" ] || missing+=("$k"); done
[ ${#missing[@]} -eq 0 ] || { echo "REFUSED: missing in $ENV_FILE: ${missing[*]}" >&2; exit 1; }
for v in IMAGE_BACKEND IMAGE_FRONTEND; do
  img="${!v:-}"
  [ -n "$img" ] || { echo "REFUSED: $v is not set — cloud-stack.sh passes the images white runs" >&2; exit 1; }
  case "$img" in *@sha256:*) ;; *) [ -n "${ALLOW_UNPINNED:-}" ] || { echo "REFUSED: $v=$img is not pinned by digest (…@sha256:…): both sites must run the same code" >&2; exit 1; };; esac
done
docker ps -q -f 'name=^bridge-pg$' | grep -q . || { echo "REFUSED: bridge-pg is not running on this VM" >&2; exit 1; }
term="$(bash "$PG_SCRIPT" own-term 2>/dev/null | tail -1)"
if [ "${2:-}" = --as-leader ]; then
  # the leader's own term: the backend starts UNfenced, so the term must say that this very site leads (return-to-vm.sh writes it before this runs)
  { printf '%s' "${term%%|*}" | grep -Eq '^[0-9]+$' && [ "${term%%|*}" -ge 1 ] && [ "${term##*|}" = vm ]; } || { echo "REFUSED: --as-leader needs this database's own term to be «epoch ≥ 1, site vm» (it is '$term') — the backend would start as a leader that nobody made one" >&2; exit 1; }
  export IMAGE_BACKEND IMAGE_FRONTEND
  docker stack deploy --compose-file "$STACK_FILE" --with-registry-auth --resolve-image always "$STACK"
  echo "deployed as the LEADER (term $term). Check: curl -s http://127.0.0.1:3300/api/v1/health/leader (200) and /api/v1/health (200)"
  exit 0
fi
[ "${term%%|*}" = 0 ] || { echo "REFUSED: this database's own term is '$term', not epoch 0 — the backend would not start fenced and could become a second leader. cloud-stack.sh sets the term; the VM becomes the leader only in Stage 8" >&2; exit 1; }
export IMAGE_BACKEND IMAGE_FRONTEND
docker stack deploy --compose-file "$STACK_FILE" --with-registry-auth --resolve-image always "$STACK"
echo "deployed FENCED (term $term). Check: curl -s http://127.0.0.1:3300/api/v1/health/leader (503, superseded) and /api/v1/health (200)"
