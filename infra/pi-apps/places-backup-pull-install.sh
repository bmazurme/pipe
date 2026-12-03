#!/usr/bin/env bash
#
# The COPY of the places database backup, on the second board (run as root on red):
#
#   scp -r infra/pi-apps infra/backup pi@192.168.50.12:/tmp/ && ssh -t pi@192.168.50.12 'sudo bash /tmp/pi-apps/places-backup-pull-install.sh'
#
# Red pulls (so a compromised primary cannot reach the copy), with the key it already uses for bridge's backup: that key is restricted to `rrsync -ro /srv/backups` on the primary, and the places backup
# sits in /srv/backups/places there, so nothing new is allowed. pull.sh verifies the pulled copy (checksum, meta, not older than what is here) before it replaces anything.
#   env       /etc/pipe-places-backup-pull.env
#   copies    /srv/backups-places/{snapshots,latest}  (a directory of its own, apart from bridge's copy), KEEP=7
#   timers    pipe-places-backup-pull.timer 03:40 Moscow (after the primary's 03:10 and bridge's pull at 03:30), pipe-places-backup-pull-check.timer hourly
# Environment: PRIMARY (default 192.168.50.11), PRIMARY_USER (default pi).
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
# the paths can be moved (the tests do); on a board the defaults are right
LIB="${PIPE_LIB:-/usr/local/lib/pipe-backup}"
ETC="${PIPE_ETC:-/etc}"
UNITS="${PIPE_SYSTEMD:-/etc/systemd/system}"
PRIMARY="${PRIMARY:-192.168.50.11}"
PRIMARY_USER="${PRIMARY_USER:-pi}"
KEY="${PIPE_PULL_KEY:-/root/.ssh/pull_backups}"
ENV="$ETC/pipe-places-backup-pull.env"
DIR="${PIPE_PLACES_COPY:-/srv/backups-places}"

[ -f "$KEY" ] || { echo "no $KEY — run infra/backup/install-pull.sh first (it creates the key and prints the line the primary needs)" >&2; exit 1; }
if [ ! -x "$LIB/pull.sh" ] || [ ! -x "$LIB/backup.sh" ]; then
  [ -f "$SRC/../backup/pull.sh" ] || { echo "no $LIB/pull.sh — copy infra/backup next to infra/pi-apps" >&2; exit 1; }
  install -d -m 755 "$LIB"; install -m 755 "$SRC/../backup/pull.sh" "$SRC/../backup/backup.sh" "$LIB/"
fi
install -d -m 700 "$DIR"

if [ ! -f "$ENV" ]; then
  alert=""; [ -r "$ETC/pipe-backup-pull.env" ] && alert="$(sed -n 's/^ALERT_CMD=//p' "$ETC/pipe-backup-pull.env" | head -1)"
  install -m 600 /dev/null "$ENV"
  cat > "$ENV" <<CONF
SOURCE=$PRIMARY_USER@$PRIMARY:places/latest/
BACKUP_DIR=$DIR
SSH_KEY=$KEY
KEEP=7
${alert:+ALERT_CMD=$alert}
CONF
  echo "created $ENV"
else
  echo "$ENV exists — left alone"
fi

cat > $UNITS/pipe-places-backup-pull.service <<UNIT
[Unit]
Description=Pull the latest verified places database backup from the primary
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
EnvironmentFile=$ENV
ExecStart=$LIB/pull.sh
Nice=10
UNIT
cat > $UNITS/pipe-places-backup-pull.timer <<'UNIT'
[Unit]
Description=Daily places backup pull at 03:40 Moscow time

[Timer]
OnCalendar=*-*-* 03:40:00 Europe/Moscow
RandomizedDelaySec=3min
Persistent=true

[Install]
WantedBy=timers.target
UNIT
cat > $UNITS/pipe-places-backup-pull-check.service <<UNIT
[Unit]
Description=Is the pulled places database backup recent enough?

[Service]
Type=oneshot
EnvironmentFile=$ENV
ExecStart=$LIB/backup.sh --check
UNIT
cat > $UNITS/pipe-places-backup-pull-check.timer <<'UNIT'
[Unit]
Description=Hourly pulled places backup freshness check

[Timer]
OnCalendar=hourly
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now pipe-places-backup-pull.timer pipe-places-backup-pull-check.timer
echo "installed and enabled. Pull now (after the primary has made its first backup): sudo systemctl start pipe-places-backup-pull.service  (then: ls -l $DIR/latest/)"
