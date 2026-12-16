#!/usr/bin/env bash
#
# Runs the `apps` stack (galkina, places-front) on the primary board. Run on white, from this directory:
#
#   ./deploy-apps.sh up       # creates the shared network if it is missing, then deploys
#   ./deploy-apps.sh status   # services and their tasks
#   ./deploy-apps.sh down     # removes the stack (the network and the images stay)
#
# The images come from push-images.sh (they are not in any registry). `up` refuses when an image is not on this board, when this board is not the
# primary, or when a failover to another board is active (the same rule as bridge's deploy.sh: do not bring a stack back next to the promoted one).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
STACK=apps
NETWORK=apps-net
ME="$(hostname)"

case "${1:-}" in
  status) docker stack services "$STACK"; docker stack ps "$STACK" --no-trunc --format '{{.Name}}\t{{.CurrentState}}\t{{.Error}}' | head -20; exit 0;;
  down) docker stack rm "$STACK"; echo "removed the stack $STACK (the network $NETWORK and the images are left)"; exit 0;;
  up) ;;
  *) sed -n '3,9p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac

label="$(docker node inspect self --format '{{index .Spec.Labels "bridge-primary"}}' 2>/dev/null || true)"
[ "$label" = true ] || { echo "REFUSED: $ME is not the primary board (label bridge-primary=true) — the sites follow the primary" >&2; exit 1; }
other="$(docker node ls -q 2>/dev/null | xargs -r docker node inspect --format '{{.Description.Hostname}} {{index .Spec.Labels "failover"}}' 2>/dev/null | awk -v me="$ME" '$2=="active" && $1!=me {print $1}' | head -1 || true)"
[ -z "$other" ] || { echo "REFUSED: a failover to $other is active — deploy from there (infra/failover/README.md)" >&2; exit 1; }

# the images this stack will use: the defaults in the stack file, unless the environment overrides them
GALKINA_IMAGE="${GALKINA_IMAGE:-$(sed -n 's/^ *image: \${GALKINA_IMAGE:-\(.*\)}$/\1/p' "$HERE/apps-pi.yml")}"
PLACES_FRONT_IMAGE="${PLACES_FRONT_IMAGE:-$(sed -n 's/^ *image: \${PLACES_FRONT_IMAGE:-\(.*\)}$/\1/p' "$HERE/apps-pi.yml")}"
for image in "$GALKINA_IMAGE" "$PLACES_FRONT_IMAGE"; do
  docker image inspect "$image" >/dev/null 2>&1 || { echo "REFUSED: the image $image is not on this board — load it from where it was built: infra/pi-apps/push-images.sh" >&2; exit 1; }
done
export GALKINA_IMAGE PLACES_FRONT_IMAGE

docker network inspect "$NETWORK" >/dev/null 2>&1 || { docker network create --driver overlay --attachable "$NETWORK" >/dev/null; echo "created the network $NETWORK"; }
docker stack deploy --compose-file "$HERE/apps-pi.yml" --resolve-image never "$STACK"
echo "deployed. Check on the LAN: curl -sI http://$(hostname -I 2>/dev/null | awk '{print $1}'):3006/ and :3005/"
