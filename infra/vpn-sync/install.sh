#!/usr/bin/env bash
#
# Installs vpn-sync on THIS Swarm manager (sudo, idempotent) — see vpn-sync.sh for what it does:
#
#   scp -r infra/vpn-sync infra/bridge-pi/vless-to-xray.sh infra/monitor/monitor-lib.sh pi@HOST:/tmp/ && ssh -t pi@HOST 'sudo bash /tmp/vpn-sync/install.sh [--dry-run]'
#
# Put it on EVERY manager (white, red, blue): the passes are idempotent, so a board that is down or fenced does not stop the others from following the VPN page.
# Needs the board agent's settings (/etc/pipe-boardagent.env) — the managers have them. Nothing else to configure.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="${ROOT:-}"   # test hook: a directory standing in for /
DRY=0
for a in "$@"; do case "$a" in --dry-run) DRY=1;; *) echo "unknown argument: $a" >&2; exit 2;; esac; done
log() { echo "[$(date +%T)] $*"; }
run() { if [ "$DRY" = 1 ]; then echo "  would: $*"; else "$@"; fi; }
put() { if [ "$DRY" = 1 ]; then echo "  would write $1"; else mkdir -p "$(dirname "$1")"; printf '%s' "$2" > "$1"; fi; }

[ "$DRY" = 1 ] || [ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 1; }
XRAYSCRIPT="$HERE/vless-to-xray.sh"
[ -f "$XRAYSCRIPT" ] || XRAYSCRIPT="$HERE/../bridge-pi/vless-to-xray.sh"
[ -f "$XRAYSCRIPT" ] || { echo "vless-to-xray.sh not found next to the installer (scp infra/bridge-pi/vless-to-xray.sh with it)" >&2; exit 1; }
if [ -z "$ROOT" ]; then
  [ -r /etc/pipe-boardagent.env ] || echo "WARNING: /etc/pipe-boardagent.env is missing — the board agent's key is how vpn-sync asks bridge (install infra/boardagent first)" >&2
  [ -x /usr/local/lib/pipe-monitor/monitor-lib.sh ] || echo "NOTE: infra/monitor is not installed here — alerts fall back to stderr (journal) only" >&2
fi

LIB="$ROOT/usr/local/lib/pipe-vpn-sync"
run mkdir -p "$LIB"
run install -m 755 "$HERE/vpn-sync.sh" "$XRAYSCRIPT" "$LIB/"
run mkdir -p "$ROOT/var/lib/pipe-vpn-sync"

put "$ROOT/etc/systemd/system/pipe-vpn-sync.service" $'[Unit]\nDescription=Keep the stack vpn-client on the links of bridge\'s VPN page\nAfter=docker.service network-online.target\n\n[Service]\nType=oneshot\nExecStart=/usr/local/lib/pipe-vpn-sync/vpn-sync.sh\nNice=10\n'
put "$ROOT/etc/systemd/system/pipe-vpn-sync.timer" $'[Unit]\nDescription=Follow the VPN page (every minute)\n\n[Timer]\nOnBootSec=2min\nOnUnitActiveSec=1min\nAccuracySec=10s\n\n[Install]\nWantedBy=timers.target\n'
run systemctl daemon-reload
run systemctl enable --now pipe-vpn-sync.timer
log "vpn-sync: every minute on this manager"
