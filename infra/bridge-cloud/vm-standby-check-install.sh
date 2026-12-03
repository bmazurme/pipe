#!/usr/bin/env bash
#
# Schedules the replica health check for the TEST replica of the cloud VM's database, every 5 minutes (run as root on red, after vm-standby.sh):
#   scp -r infra/standby infra/bridge-cloud pi@192.168.50.12:~/ && ssh -t pi@192.168.50.12 'sudo bash ~/bridge-cloud/vm-standby-check-install.sh'
# It is the same check.sh as the home replica's (a second timer beside pipe-standby-check, not a replacement): the WAL receiver must be `streaming` and the VM silent for less than
# 180 s. A failing run shows in `systemctl --failed` / the journal and goes to ALERT_CMD, taken over from /etc/pipe-standby.env when that exists.
# Environment (tests): PIPE_LIB, PIPE_ETC, PIPE_SYSTEMD.
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
CHECK="$SRC/../standby/check.sh"
[ -f "$CHECK" ] || CHECK="$SRC/../check.sh"
[ -f "$CHECK" ] || { echo "no check.sh next to this directory — copy infra/standby too" >&2; exit 1; }
LIB="${PIPE_LIB:-/usr/local/lib/pipe-backup}"
ETC="${PIPE_ETC:-/etc}"
UNITS="${PIPE_SYSTEMD:-/etc/systemd/system}"
ENV="$ETC/pipe-vm-standby.env"

install -d -m 755 "$LIB"
install -m 755 "$CHECK" "$LIB/vm-standby-check.sh"
if [ ! -f "$ENV" ]; then
  alert=""; [ -r "$ETC/pipe-standby.env" ] && alert="$(sed -n 's/^ALERT_CMD=//p' "$ETC/pipe-standby.env" | head -1)"
  install -m 600 /dev/null "$ENV"
  printf 'CONTAINER_FILTER=bridgevm_standby\nDB_USER=bridge\nMAX_SILENT_SECONDS=180\n%s' "${alert:+ALERT_CMD=$alert
}" > "$ENV"
  echo "created $ENV"
else echo "$ENV exists — left alone"; fi

cat > "$UNITS/pipe-vm-standby-check.service" <<UNIT
[Unit]
Description=Is the test replica of the cloud VM's database still streaming?
Wants=docker.service
After=docker.service

[Service]
Type=oneshot
EnvironmentFile=$ENV
ExecStart=$LIB/vm-standby-check.sh
UNIT
cat > "$UNITS/pipe-vm-standby-check.timer" <<'UNIT'
[Unit]
Description=Cloud-VM replica health check every 5 minutes

[Timer]
OnBootSec=3min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now pipe-vm-standby-check.timer >/dev/null
echo "installed: pipe-vm-standby-check.timer (every 5 min)"
