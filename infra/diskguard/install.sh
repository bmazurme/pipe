#!/usr/bin/env bash
#
# Installs the disk guard on THIS machine (sudo, idempotent) — the cloud VM or a board:
#
#   scp -r infra/diskguard USER@HOST:/tmp/ && ssh -t USER@HOST 'sudo bash /tmp/diskguard/install.sh [--dry-run] [--remove]'
#
#   /usr/local/lib/pipe-diskguard/disk-guard.sh
#   /etc/pipe-diskguard.env              settings (mode 600), created only if missing; ALERT_CMD is filled in when notify-telegram is installed
#   pipe-diskguard.timer                 5 minutes after boot, then hourly → pipe-diskguard.service (a oneshot)
# Needs nothing but bash, df and systemd; docker / journalctl / apt-get are used when present.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="${ROOT:-}"   # test hook: a directory standing in for /
DRY=0; REMOVE=0
for a in "$@"; do case "$a" in --dry-run) DRY=1;; --remove) REMOVE=1;; *) echo "unknown argument: $a" >&2; exit 2;; esac; done
log() { echo "[$(date +%T)] $*"; }
run() { if [ "$DRY" = 1 ]; then echo "  would: $*"; else "$@"; fi; }
put() { if [ "$DRY" = 1 ]; then echo "  would write $1"; else mkdir -p "$(dirname "$1")"; printf '%s' "$2" > "$1"; fi; }

[ "$DRY" = 1 ] || [ -n "$ROOT" ] || [ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 1; }

LIB="$ROOT/usr/local/lib/pipe-diskguard"
ENVF="$ROOT/etc/pipe-diskguard.env"
UNITS="$ROOT/etc/systemd/system"
# A systemd unit cannot read a file's mode; this is the path the guard sees on the real machine.
REAL_LIB=/usr/local/lib/pipe-diskguard

if [ "$REMOVE" = 1 ]; then
  run systemctl disable --now pipe-diskguard.timer 2>/dev/null || true
  run rm -f "$UNITS/pipe-diskguard.service" "$UNITS/pipe-diskguard.timer"
  run rm -rf "${LIB:?}"
  run systemctl daemon-reload
  log "removed (the settings file $ENVF and the state in /var/lib/pipe-diskguard are left)"
  exit 0
fi

run mkdir -p "$LIB"
run install -m 755 "$HERE/disk-guard.sh" "$LIB/disk-guard.sh"

if [ ! -e "$ENVF" ]; then
  alert_line='# ALERT_CMD=/usr/local/bin/notify-telegram'
  if [ -x "$ROOT/usr/local/bin/notify-telegram" ]; then alert_line='ALERT_CMD=/usr/local/bin/notify-telegram'; fi
  put "$ENVF" $'# Settings of the disk guard (infra/diskguard). One KEY=value per line, no quotes (systemd EnvironmentFile).\n#WARN_PCT=80\n#CRIT_PCT=90\n#KEEP_IMAGE_HOURS=48\n#KEEP_IMAGE_HOURS_TIGHT=6\n#JOURNAL_MAX=300M\n#REPEAT_HOURS=6\n'"$alert_line"$'\n'
  [ "$DRY" = 1 ] || chmod 600 "$ENVF"
  log "created $ENVF"
else
  log "$ENVF exists — left as it is"
fi

put "$UNITS/pipe-diskguard.service" $'[Unit]\nDescription=Free disk space (unused Docker images, build cache, old journal) before the disk fills up\nAfter=docker.service\n\n[Service]\nType=oneshot\nEnvironmentFile=-/etc/pipe-diskguard.env\nExecStart='"$REAL_LIB"$'/disk-guard.sh\nNice=10\nIOSchedulingClass=idle\n'
put "$UNITS/pipe-diskguard.timer" $'[Unit]\nDescription=Check the disk and clean when it is getting full, every hour\n\n[Timer]\nOnBootSec=5min\nOnUnitActiveSec=1h\nAccuracySec=1min\n\n[Install]\nWantedBy=timers.target\n'

run systemctl daemon-reload
run systemctl enable --now pipe-diskguard.timer
log "disk guard: hourly; look at it with: sudo journalctl -u pipe-diskguard.service -n 30; try it with: sudo DRY_RUN=1 $REAL_LIB/disk-guard.sh"
