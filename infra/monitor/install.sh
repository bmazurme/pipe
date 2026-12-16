#!/usr/bin/env bash
#
# Installs the monitoring on THIS board (sudo, idempotent):
#
#   scp -r infra/monitor pi@HOST:/tmp/ && ssh -t pi@HOST 'sudo bash /tmp/monitor/install.sh [--watch-primary [--offer-promote]] [--dry-run]'
#
#   every board:   pipe-resource-check.timer  (every 5 min)   — load, memory, disk, heat/throttling, Swarm membership → Telegram
#   --watch-primary (blue only):  pipe-primary-watch.timer (every minute) — watches the board that holds the stack; tells you, with the
#                                 command, when it stops answering. Do NOT enable it on white (it cannot see its own death) or on red.
#                                 It also puts white and red in root's known_hosts (the watch reads the replica's lag over ssh).
#   --offer-promote (blue, with --watch-primary): stage B — promote-offer.sh + promote-pi.sh (copy infra/failover next to infra/monitor:
#                                 `scp -r infra/monitor infra/failover pi@HOST:/tmp/`), /etc/pipe-promote-offer.env if missing, and root's ssh key
#                                 (/root/.ssh/id_ed25519, made if missing; its public half is printed — add it to pi@white and pi@red). Without the flag
#                                 both scripts are removed, so the watch offers nothing.
# Needs /usr/local/bin/notify-telegram (infra/notify). Messages only on a confirmed problem and on recovery.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="${ROOT:-}"   # test hook: a directory standing in for /
WATCH=0; DRY=0; OFFER=0
for a in "$@"; do case "$a" in --watch-primary) WATCH=1;; --offer-promote) OFFER=1;; --dry-run) DRY=1;; *) echo "unknown argument: $a" >&2; exit 2;; esac; done
[ "$OFFER" = 0 ] || [ "$WATCH" = 1 ] || { echo "--offer-promote needs --watch-primary (the watch is what calls it)" >&2; exit 2; }
BOARDS="${BOARDS:-192.168.50.11 192.168.50.12}"   # white, red: the watch and the promotion reach them over ssh as root
log() { echo "[$(date +%T)] $*"; }
run() { if [ "$DRY" = 1 ]; then echo "  would: $*"; else "$@"; fi; }
put() { if [ "$DRY" = 1 ]; then echo "  would write $1"; else mkdir -p "$(dirname "$1")"; printf '%s' "$2" > "$1"; fi; }

[ "$DRY" = 1 ] || [ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 1; }
if [ -z "$ROOT" ] && [ ! -x /usr/local/bin/notify-telegram ]; then
  echo "WARNING: /usr/local/bin/notify-telegram is missing — alerts would only go to the journal (install infra/notify first)" >&2
fi

LIB="$ROOT/usr/local/lib/pipe-monitor"
run mkdir -p "$LIB"
run install -m 755 "$HERE/monitor-lib.sh" "$HERE/resource-check.sh" "$HERE/primary-watch.sh" "$LIB/"
run mkdir -p "$ROOT/var/lib/pipe-monitor"

unit() { # name description script interval
  put "$ROOT/etc/systemd/system/$1.service" $'[Unit]\nDescription='"$2"$'\n\n[Service]\nType=oneshot\nExecStart=/usr/local/lib/pipe-monitor/'"$3"$'\n'
  put "$ROOT/etc/systemd/system/$1.timer" $'[Unit]\nDescription='"$2"$'\n\n[Timer]\nOnBootSec=3min\nOnUnitActiveSec='"$4"$'\nAccuracySec=10s\n\n[Install]\nWantedBy=timers.target\n'
}
unit pipe-resource-check "Is this board healthy (load, memory, disk, heat, Swarm)" resource-check.sh 5min
run systemctl daemon-reload
run systemctl enable --now pipe-resource-check.timer
log "resource check: every 5 minutes"

if [ "$WATCH" = 1 ]; then
  unit pipe-primary-watch "Does the board holding the bridge stack still answer" primary-watch.sh 1min
  run systemctl daemon-reload
  run systemctl enable --now pipe-primary-watch.timer
  log "primary watch: every minute (this board is the observer)"
  known="$ROOT/root/.ssh/known_hosts"
  run mkdir -p "$ROOT/root/.ssh"
  for b in $BOARDS; do
    if [ -f "$known" ] && ssh-keygen -F "$b" -f "$known" >/dev/null 2>&1; then continue; fi
    if [ "$DRY" = 1 ]; then echo "  would add $b to $known"; else ssh-keyscan -T 5 "$b" 2>/dev/null >> "$known" || true; fi
  done
  if [ "$OFFER" = 1 ]; then
    FAILOVER_DIR="$HERE/../failover"
    [ -f "$FAILOVER_DIR/promote-pi.sh" ] || { echo "--offer-promote: $FAILOVER_DIR/promote-pi.sh is missing — copy infra/failover next to infra/monitor" >&2; exit 1; }
    run install -m 755 "$HERE/promote-offer.sh" "$FAILOVER_DIR/promote-pi.sh" "$LIB/"
    conf="$ROOT/etc/pipe-promote-offer.env"
    if [ -f "$conf" ]; then log "$conf kept as it is"
    else put "$conf" $'# stage B (infra/monitor/promote-offer.sh). OWNER_GITHUB: the GitHub login whose comment PROMOTE-PI confirms (empty = Telegram only).
OWNER_GITHUB=
GITHUB_REPO=bmazurme/pipe
# OWNER_TELEGRAM_ID: your Telegram user id, needed only when TELEGRAM_CHAT_ID is a group.
OWNER_TELEGRAM_ID=
# NTFY_URL: a push to the phone that needs neither the home VPN nor the VM: https://ntfy.sh/<a topic nobody can guess: openssl rand -hex 16>, subscribed to in the ntfy app. A SECRET (this file is mode 600).
NTFY_URL=
# CONFIRM_URL: a standing issue to comment PROMOTE-PI on; the link goes into the offer.
CONFIRM_URL=
'; fi
    [ "$DRY" = 1 ] || chmod 600 "$conf"
    key="$ROOT/root/.ssh/id_ed25519"
    [ -f "$key" ] || run ssh-keygen -q -t ed25519 -N '' -C "promote-offer@$(hostname)" -f "$key"
    [ "$DRY" = 1 ] || { log "root's public key — add it to ~pi/.ssh/authorized_keys on white and red:"; cat "$key.pub"; }
    log "stage B: the watch offers the switch to the home when the VM is gone; set OWNER_GITHUB in $conf for the GitHub way to confirm"
  else
    run rm -f "$LIB/promote-offer.sh" "$LIB/promote-pi.sh"
  fi
else
  run systemctl disable --now pipe-primary-watch.timer 2>/dev/null || true
fi
