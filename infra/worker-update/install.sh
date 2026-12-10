#!/usr/bin/env bash
#
# Installs worker-update.sh on a board (red/blue/green — any machine running a worker container from the Worker page's «Add worker»): the script, its settings file, a systemd timer.
#   sudo bash install.sh            install or update (the settings file is never overwritten)
#   sudo bash install.sh --remove   timer and script gone; the settings and the state stay
# Environment (tests): PIPE_LIB, PIPE_ETC, PIPE_SYSTEMD.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
LIB="${PIPE_LIB:-/usr/local/lib/pipe-worker-update}"
ETC="${PIPE_ETC:-/etc}"
UNITS="${PIPE_SYSTEMD:-/etc/systemd/system}"
ENV_FILE="$ETC/pipe-worker-update.env"

if [ "${1:-}" = --remove ]; then
  systemctl disable --now pipe-worker-update.timer 2>/dev/null || true
  rm -f "$UNITS/pipe-worker-update.timer" "$UNITS/pipe-worker-update.service" "$LIB/worker-update.sh"
  systemctl daemon-reload
  echo "removed (settings in $ENV_FILE and state in /var/lib/pipe-worker-update kept)"; exit 0
fi

for tool in docker python3 curl flock; do command -v "$tool" >/dev/null || { echo "$tool is needed" >&2; exit 1; }; done

install -d -m 755 "$LIB"
install -m 755 -o root -g root "$HERE/worker-update.sh" "$LIB/worker-update.sh" 2>/dev/null || install -m 755 "$HERE/worker-update.sh" "$LIB/worker-update.sh"

if [ -f "$ENV_FILE" ]; then
  echo "$ENV_FILE is there — left alone"
else
  notify=""
  [ -x /usr/local/bin/notify-telegram ] && notify=/usr/local/bin/notify-telegram
  umask 077
  cat > "$ENV_FILE" <<ENV
# infra/worker-update/worker-update.sh — see its header
OWNER=bmazurme
# who tells the owner about an update / a failed one (empty = only the journal and /var/lib/pipe-worker-update/alerts.log)
NOTIFY_CMD=$notify
# off | warn | enforce (enforce needs cosign: infra/autodeploy/install-cosign.sh)
VERIFY_SIGNATURES=warn
ENV
  chmod 600 "$ENV_FILE"
  echo "wrote $ENV_FILE${notify:+ (alerts through $notify)}"
fi

cat > "$UNITS/pipe-worker-update.service" <<UNIT
[Unit]
Description=Keep the worker containers on the newest stable worker image (infra/worker-update)
Wants=network-online.target docker.service
After=network-online.target docker.service

[Service]
Type=oneshot
ExecStart=$LIB/worker-update.sh
UNIT
cat > "$UNITS/pipe-worker-update.timer" <<UNIT
[Unit]
Description=Worker image update pass every 15 minutes

[Timer]
OnBootSec=10min
OnUnitActiveSec=15min
# boards installed the same day do not restart their workers at the same moment
RandomizedDelaySec=10min

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now pipe-worker-update.timer
echo "installed: $LIB/worker-update.sh, timer pipe-worker-update.timer (every 15 min). Now: sudo $LIB/worker-update.sh status"
