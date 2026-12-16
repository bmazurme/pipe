#!/usr/bin/env bash
#
# Installs the daily end-to-end check of the relay (drill.sh) on THIS machine (sudo, idempotent):
#
#   sudo ./install-drill.sh [--dry-run] [--remove]
#
#   /usr/local/lib/pipe-yc-relay/        drill.sh + XRAY_IMAGE
#   /etc/pipe-yc-relay-drill.env         settings (mode 600), created only if missing: NOTIFY_CMD, PROBE_URLS, …
#   pipe-yc-relay-drill.timer            daily ≈ 04:20 (random delay up to 10 min) → drill.sh; a failure shows in the journal and through NOTIFY_CMD
# To see it in the Dashboard's «Облако (VM)» tile add this to /etc/pipe-cloudagent.env (a remark after 26 h without a success, a problem after 50 h):
#   BACKUP_FILES="relay-drill=/var/lib/pipe-yc-relay/last-ok"
# The check is read-only for the relay and the VM: it starts and removes a throwaway client container, see drill.sh.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="${ROOT:-}"   # test hook: a directory standing in for /
DRY=0; REMOVE=0
for a in "$@"; do case "$a" in --dry-run) DRY=1;; --remove) REMOVE=1;; *) echo "unknown argument: $a" >&2; exit 2;; esac; done
log() { echo "[$(date +%T)] $*"; }
run() { if [ "$DRY" = 1 ]; then echo "  would: $*"; else "$@"; fi; }
put() { if [ "$DRY" = 1 ]; then echo "  would write $1"; else mkdir -p "$(dirname "$1")"; printf '%s' "$2" > "$1"; fi; }

[ "$DRY" = 1 ] || [ -n "$ROOT" ] || [ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 1; }

LIB="$ROOT/usr/local/lib/pipe-yc-relay"
ENVF="$ROOT/etc/pipe-yc-relay-drill.env"

if [ "$REMOVE" = 1 ]; then
  run systemctl disable --now pipe-yc-relay-drill.timer 2>/dev/null || true
  run rm -f "$ROOT/etc/systemd/system/pipe-yc-relay-drill.service" "$ROOT/etc/systemd/system/pipe-yc-relay-drill.timer"
  run rm -rf "$LIB"
  run systemctl daemon-reload
  log "removed (the settings file $ENVF and the state in /var/lib/pipe-yc-relay are left)"
  exit 0
fi

if [ -z "$ROOT" ]; then
  for tool in docker curl python3; do command -v "$tool" >/dev/null || { echo "$tool is missing" >&2; exit 1; }; done
fi

run mkdir -p "$LIB"
run install -m 755 "$HERE/drill.sh" "$LIB/"
run install -m 644 "$HERE/XRAY_IMAGE" "$LIB/"

if [ ! -e "$ENVF" ]; then
  put "$ENVF" $'# Settings of the daily relay check (infra/yc-relay/drill.sh). Every line is optional.\n#\n# A command that takes ONE argument (the text) and sends it to the owner. The VM has no Telegram path of its own, so by default nothing is sent:\n# the result is in `journalctl -u pipe-yc-relay-drill` and in /var/lib/pipe-yc-relay/last.json, and — with BACKUP_FILES in /etc/pipe-cloudagent.env —\n# in the Dashboard tile «Облако (VM)».\n#NOTIFY_CMD=/usr/local/bin/notify-owner\n#PROBE_URLS="https://www.gstatic.com/generate_204 https://api.anthropic.com/"\n#CLIENT_PORT=10809\n'
  [ "$DRY" = 1 ] || chmod 600 "$ENVF"
  log "created $ENVF (everything in it is optional)"
else
  log "$ENVF exists — left as it is"
fi

put "$ROOT/etc/systemd/system/pipe-yc-relay-drill.service" $'[Unit]\nDescription=End-to-end check of the yc relay (through it to the foreign exits)\nAfter=docker.service network-online.target\n\n[Service]\nType=oneshot\nEnvironmentFile=-/etc/pipe-yc-relay-drill.env\nExecStart=/usr/local/lib/pipe-yc-relay/drill.sh\nNice=10\n'
put "$ROOT/etc/systemd/system/pipe-yc-relay-drill.timer" $'[Unit]\nDescription=Daily end-to-end check of the yc relay\n\n[Timer]\nOnCalendar=*-*-* 04:20:00\nRandomizedDelaySec=10min\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n'

run systemctl daemon-reload
run systemctl enable --now pipe-yc-relay-drill.timer
log "relay check: daily → journal, /var/lib/pipe-yc-relay/last.json, and last-ok for the Dashboard tile (see the header of this script)"
