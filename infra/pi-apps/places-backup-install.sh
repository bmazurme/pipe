#!/usr/bin/env bash
#
# The daily backup of the database of places, on the PRIMARY board (run as root on white):
#
#   scp -r infra/pi-apps infra/backup pi@192.168.50.11:/tmp/ && ssh -t pi@192.168.50.11 'sudo bash /tmp/pi-apps/places-backup-install.sh'
#
# It is the same backup.sh that protects bridge's database (dump → check → age encryption → checksum → atomic swap of `latest`; a bad dump never replaces a good one), a second instance of it:
#   env       /etc/pipe-places-backup.env (mode 600, never overwritten; the age public key and the alert command are taken from /etc/pipe-backup.env)
#   copies    /srv/backups/places/{snapshots,latest}  — under the directory red already pulls with its read-only key, so no new access is opened; KEEP=7 days (the data is tiny)
#   timers    pipe-places-backup.timer 03:10 Moscow (after bridge's 03:00), pipe-places-backup-check.timer hourly (fails and alerts when the last success is older than 26 h)
# Red pulls it with infra/pi-apps/places-backup-pull-install.sh.
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
# the paths can be moved (the tests do); on a board the defaults are right
LIB="${PIPE_LIB:-/usr/local/lib/pipe-backup}"
ETC="${PIPE_ETC:-/etc}"
UNITS="${PIPE_SYSTEMD:-/etc/systemd/system}"
ROOT="${PIPE_BACKUPS:-/srv/backups}"
ENV="$ETC/pipe-places-backup.env"
DIR="$ROOT/places"
BRIDGE_ENV="$ETC/pipe-backup.env"

if [ ! -x "$LIB/backup.sh" ]; then
  [ -f "$SRC/../backup/backup.sh" ] || { echo "no $LIB/backup.sh and no $SRC/../backup/backup.sh — copy infra/backup next to infra/pi-apps" >&2; exit 1; }
  install -d -m 755 "$LIB"; install -m 755 "$SRC/../backup/backup.sh" "$LIB/"
fi
command -v age >/dev/null || { apt-get update -qq || true; apt-get install -y -qq age; }
install -d -m 755 "$LIB"
install -m 755 "$SRC/places-pgdump.sh" "$LIB/"
install -d -m 700 "$ROOT" "$DIR"

if [ ! -f "$ENV" ]; then
  recipient=""; alert=""
  if [ -r "$BRIDGE_ENV" ]; then
    recipient="$(sed -n 's/^AGE_RECIPIENT=//p' "$BRIDGE_ENV" | head -1)"; alert="$(sed -n 's/^ALERT_CMD=//p' "$BRIDGE_ENV" | head -1)"
  fi
  [ -n "$recipient" ] || echo "WARNING: no AGE_RECIPIENT found in $BRIDGE_ENV — the backups will NOT be encrypted until you set it in $ENV" >&2
  install -m 600 /dev/null "$ENV"
  cat > "$ENV" <<CONF
# Settings for the places database backup (backup.sh). Read by systemd (EnvironmentFile): no quotes, no \`export\`, one KEY=value per line.
# pg_dump / pg_restore run inside the places-db container; its loopback is trusted, so there is no password in this file.
DATABASE_URL=postgresql://places@localhost:5432/places
BACKUP_DIR=$DIR
PG_DUMP=$LIB/places-pgdump.sh pg_dump
PG_RESTORE=$LIB/places-pgdump.sh pg_restore
KEEP=7
AGE_RECIPIENT=$recipient
${alert:+ALERT_CMD=$alert}
CONF
  echo "created $ENV"
else
  echo "$ENV exists — left alone"
fi

cat > $UNITS/pipe-places-backup.service <<UNIT
[Unit]
Description=Daily backup of the places database (verify first, replace after)
Wants=network-online.target docker.service
After=network-online.target docker.service

[Service]
Type=oneshot
EnvironmentFile=$ENV
ExecStart=$LIB/backup.sh
Nice=10
UNIT
cat > $UNITS/pipe-places-backup.timer <<'UNIT'
[Unit]
Description=Daily places database backup at 03:10 Moscow time

[Timer]
OnCalendar=*-*-* 03:10:00 Europe/Moscow
RandomizedDelaySec=3min
Persistent=true

[Install]
WantedBy=timers.target
UNIT
cat > $UNITS/pipe-places-backup-check.service <<UNIT
[Unit]
Description=Is the last places database backup recent enough?

[Service]
Type=oneshot
EnvironmentFile=$ENV
ExecStart=$LIB/backup.sh --check
UNIT
cat > $UNITS/pipe-places-backup-check.timer <<'UNIT'
[Unit]
Description=Hourly places backup freshness check

[Timer]
OnCalendar=hourly
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now pipe-places-backup.timer pipe-places-backup-check.timer
echo "installed and enabled. First backup now: sudo systemctl start pipe-places-backup.service  (then: ls -l $DIR/latest/)"
