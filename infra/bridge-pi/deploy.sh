#!/usr/bin/env bash
#
# Deploys the Pi stack. Run on white (the node labelled bridge-primary), from this directory:
#
#   ./deploy.sh ghcr <tag>   # pulls the images from GHCR; the tag is always named: a commit sha, `stable` (what autodeploy runs) or `latest`
#   ./deploy.sh local        # the images build-images.sh left on this node (the tag in ~/.pipe/image-tag): the fallback when GitHub is
#                            # unreachable. Deliberately NOT the default: a bare run once put a months-old local tag over a newer release.
#   ./deploy.sh status       # services, replicas, health
# Anything else (no argument, or `ghcr` without a tag) prints this and does nothing.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="$HOME/.pipe/bridge.env"
STACK=bridge

if [ "${1:-}" = status ]; then
  docker stack services "$STACK"
  docker stack ps "$STACK" --no-trunc --format '{{.Name}}\t{{.CurrentState}}\t{{.Error}}' | head -20
  exit 0
fi

# The source of the images must be named: a bare `./deploy.sh` used to mean "whatever tag build-images.sh left here", and did put an old
# local build over the running release (2026-11-21: about twenty minutes of a rolled-back bridge).
# `ghcr` needs its tag too (R3): «the newest» is a guess, and `latest` is not what the board runs (`stable`, after the soak).
case "${1:-}" in
  ghcr) [ -n "${2:-}" ] || { sed -n '3,12p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; } ;;
  local) ;;
  *)
    sed -n '3,12p' "$0" | sed 's/^# \{0,1\}//' >&2
    exit 2
    ;;
esac

# A failover to ANOTHER board is active (infra/failover labels it `failover=active`): this board must not redeploy the
# stack — that would bring the old primary and its diverged database back next to the promoted one.
other="$(docker node ls -q 2>/dev/null | xargs -r docker node inspect --format '{{.Description.Hostname}} {{index .Spec.Labels "failover"}}' 2>/dev/null | awk -v me="$(hostname)" '$2=="active" && $1!=me {print $1}' | head -1 || true)"
[ -z "$other" ] || { echo "a failover to $other is active — refusing to deploy from $(hostname). Failback is a deliberate procedure: infra/failover/README.md" >&2; exit 1; }

# The CLOUD VM leads (infra/failover/switch-to-vm.sh puts the label `leader-site=vm` on a node): this stack must not come back next to it — two leaders. Gone with
# `docker node update --label-rm leader-site <node>` after a deliberate switch back (the marker «leader-site» is what switch-to-vm.sh checks for before it switches).
site_leads="$(docker node ls -q 2>/dev/null | xargs -r docker node inspect --format '{{.Description.Hostname}} {{index .Spec.Labels "leader-site"}}' 2>/dev/null | awk '$2 != "" && $2 != "pi" {print $2; exit}' || true)"
[ -z "$site_leads" ] || { echo "the site «${site_leads}» leads (node label leader-site) — refusing to deploy from $(hostname): that would start a second leader. Switching back is a deliberate procedure: infra/failover/README.md" >&2; exit 1; }

[ -f "$ENV_FILE" ] || { echo "no $ENV_FILE — run ./secrets.sh init" >&2; exit 1; }
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

missing=()
for k in POSTGRES_PASSWORD JWT_SECRET REFRESH_JWT_SECRET CREDENTIALS_ENC_KEY EMAILS; do
  [ -n "${!k:-}" ] || missing+=("$k")
done
[ ${#missing[@]} -eq 0 ] || { echo "missing in $ENV_FILE: ${missing[*]} (./secrets.sh set KEY)" >&2; exit 1; }
[ -n "${YANDEX_ID:-}" ] || echo "WARNING: YANDEX_ID is empty — nobody will be able to sign in" >&2

# The Caddyfile imports a snippet named by APPS_MODE; a name that is neither of the two makes Caddy refuse its config and restart in a loop — the
# whole public entry of bridge would be down. So an unknown value stops the deploy here, before anything is touched. Empty/unset = apps_off.
case "${APPS_MODE:-apps_off}" in
  apps_off|apps_on) ;;
  *) echo "APPS_MODE in $ENV_FILE is '$APPS_MODE': it must be apps_off or apps_on (Caddy would not start otherwise) — nothing deployed" >&2; exit 1 ;;
esac
# Same for HOME_LAB_MODE (the home-lab landing page): a name other than the two snippets would stop Caddy from starting.
case "${HOME_LAB_MODE:-home_lab_off}" in
  home_lab_off|home_lab_on) ;;
  *) echo "HOME_LAB_MODE in $ENV_FILE is '$HOME_LAB_MODE': it must be home_lab_off or home_lab_on (Caddy would not start otherwise) — nothing deployed" >&2; exit 1 ;;
esac

RESOLVE=never
if [ "${1:-}" = ghcr ]; then
  # Images from GitHub Container Registry (public packages — see infra/bridge-pi/README.md); the swarm resolves the tag to a digest.
  IMAGE_TAG="$2"
  IMAGE_BACKEND=ghcr.io/bmazurme/pipe-bridge-backend
  IMAGE_FRONTEND=ghcr.io/bmazurme/pipe-bridge-frontend
  export IMAGE_BACKEND IMAGE_FRONTEND
  RESOLVE=always
else
  IMAGE_TAG="${IMAGE_TAG:-$(cat "$HOME/.pipe/image-tag" 2>/dev/null || true)}"
  [ -n "$IMAGE_TAG" ] || { echo "no image tag — run build-images.sh from your workstation" >&2; exit 1; }
  echo "deploying the LOCAL images tagged $IMAGE_TAG (not a GHCR release)" >&2
  for img in bridge-backend bridge-frontend; do
    docker image inspect "localhost/pipe/$img:$IMAGE_TAG" >/dev/null 2>&1 || { echo "image localhost/pipe/$img:$IMAGE_TAG is not on this node" >&2; exit 1; }
  done
fi
export IMAGE_TAG
CADDYFILE_HASH="$(sha256sum "$HERE/Caddyfile" | cut -c1-12)"
export CADDYFILE_HASH

# shared by backend and vpn-client (Telegram goes out through the VPN proxy); idempotent
docker network inspect telegram-proxy-net >/dev/null 2>&1 || docker network create -d overlay --attachable telegram-proxy-net >/dev/null

# shared by Caddy and the stack `apps` (galkina, places: infra/pi-apps); idempotent. Caddy joins it whether or not the sites are switched on
# (APPS_MODE), so a stack that declares it external needs it to exist.
docker network inspect apps-net >/dev/null 2>&1 || docker network create -d overlay --attachable apps-net >/dev/null

node="$(hostname)"
docker node update --label-add bridge-primary=true "$node" >/dev/null

cd "$HERE"
docker stack deploy --resolve-image "$RESOLVE" -c bridge-pi.yml "$STACK"
echo "deployed tag $IMAGE_TAG; watch with: ./deploy.sh status"
