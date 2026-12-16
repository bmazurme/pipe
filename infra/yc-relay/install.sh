#!/usr/bin/env bash
#
# R5: runs the relay (config from make-config.sh) on this VM as a container that restarts by itself, and opens its port in ufw.
# Needs root. The VM already has `ufw` (INPUT policy DROP) and a DOCKER-USER rule that drops published container ports from outside, so the
# container uses the host network and the port is opened in ufw explicitly (DEVELOPMENT-PLAN §8.3). The Yandex Cloud security group
# (the outer filter) must allow the port too — that is set in the cloud console / `yc vpc security-group update-rules`, not here.
#
#   sudo ./install.sh                 # start (or replace) the relay
#   sudo ./install.sh --dry-run       # say what would be done
#   sudo ./install.sh --uninstall     # stop and remove it, close the port
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${OUT_DIR:-/etc/pipe-yc-relay}"
NAME="${NAME:-pipe-yc-relay}"
XRAY_IMAGE="${XRAY_IMAGE:-$(cat "$HERE/XRAY_IMAGE")}"
MEMORY="${MEMORY:-128m}"
DRY=0; UNINSTALL=0
for a in "$@"; do case "$a" in --dry-run) DRY=1;; --uninstall) UNINSTALL=1;; *) echo "unknown option $a" >&2; exit 1;; esac; done
run() { if [ "$DRY" = 1 ]; then echo "would: $*"; else "$@"; fi; }

port_of() { python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['inbounds'][0]['port'])" "$1"; }

if [ "$UNINSTALL" = 1 ]; then
  PORT="$(port_of "$OUT_DIR/config.json" 2>/dev/null || true)"
  run docker rm -f "$NAME" >/dev/null 2>&1 || true
  [ -n "$PORT" ] && run ufw delete allow "$PORT/tcp" || true
  echo "removed $NAME (the config in $OUT_DIR is kept; delete it by hand if you are done)"
  exit 0
fi

[ "$DRY" = 1 ] || [ "$(id -u)" = 0 ] || { echo "run as root (sudo)" >&2; exit 1; }
[ -f "$OUT_DIR/config.json" ] || { echo "no $OUT_DIR/config.json — run make-config.sh first" >&2; exit 1; }
PORT="$(port_of "$OUT_DIR/config.json")"

# make-config.sh writes config.json as root, mode 600 — but the Xray image runs as an unprivileged user (65532), so the container could not read it
# («permission denied», found on the real VM 2026-12-02). Hand the file to the image's own user; the mode stays 600.
IMG_UID=""; [ "$DRY" = 1 ] || IMG_UID="$(docker image inspect --format '{{.Config.User}}' "$XRAY_IMAGE" 2>/dev/null || true)"; IMG_UID="${IMG_UID%%:*}"
case "$IMG_UID" in ''|*[!0-9]*) IMG_UID=65532;; esac
run chown "$IMG_UID:$IMG_UID" "$OUT_DIR/config.json"

# The config must be valid BEFORE the old relay (if any) is replaced.
run docker run --rm -v "$OUT_DIR/config.json:/etc/xray/config.json:ro" "$XRAY_IMAGE" run -test -config /etc/xray/config.json

if [ "$DRY" = 0 ] && ss -ltn "sport = :$PORT" 2>/dev/null | grep -q LISTEN && ! docker ps --format '{{.Names}}' | grep -qx "$NAME"; then
  echo "port $PORT is already used by something else — pick another PORT (make-config.sh) and run again" >&2; exit 1
fi

run docker rm -f "$NAME" >/dev/null 2>&1 || true
run docker run -d --name "$NAME" --restart always --network host --memory "$MEMORY" --cap-drop ALL --security-opt no-new-privileges \
  --read-only -v "$OUT_DIR/config.json:/etc/xray/config.json:ro" "$XRAY_IMAGE" run -config /etc/xray/config.json
run ufw allow "$PORT/tcp" comment "pipe-yc-relay"

echo "relay $NAME is up on :$PORT. Next: open $PORT/tcp in the Yandex Cloud security group, check it from home (README), then add the link in bridge."
