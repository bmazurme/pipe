#!/usr/bin/env bash
#
# Sends arm64 images from this machine (where they were built) to the boards, with no registry in between:
#
#   TARGETS="pi@192.168.50.11 pi@192.168.50.12" ./push-images.sh localhost/pipe-apps/galkina:ea97618-arm64 localhost/pipe-apps/front-places:33b1114-arm64
#
# TARGETS defaults to white and red — a service placed on the primary must find its image on whichever board becomes the primary.
# An image that is not arm64 is REFUSED: the boards are aarch64, and an amd64 image loads without complaint and then dies on start (that is why the sites could
# not simply be copied from the cloud VM).
set -euo pipefail
TARGETS="${TARGETS:-pi@192.168.50.11 pi@192.168.50.12}"
[ $# -gt 0 ] || { sed -n '3,9p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }

for image in "$@"; do
  arch="$(docker image inspect --format '{{.Architecture}}' "$image" 2>/dev/null)" || { echo "no such image here: $image" >&2; exit 1; }
  [ "$arch" = arm64 ] || { echo "REFUSED: $image is $arch, the boards are arm64 — build it with: docker build --platform linux/arm64 …" >&2; exit 1; }
done
for target in $TARGETS; do
  echo "→ $target: $*"
  docker save "$@" | gzip | ssh -o BatchMode=yes -o ConnectTimeout=10 "$target" 'gunzip | docker load'
done
echo "done. On the primary board: infra/pi-apps/deploy-apps.sh up"
