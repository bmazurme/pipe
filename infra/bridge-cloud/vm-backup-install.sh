#!/usr/bin/env bash
#
# The daily dump of bridge's database ON THE VM (CLOUD-FIRST-PLAN §6; run as root on the VM, by cloud-backup.sh install):
#
#   AGE_RECIPIENT=age1… vm-backup-install.sh [--now]
#
# It is infra/backup/backup.sh — the very script white runs — pointed at `bridge-pg` instead of white's Postgres: «dump → check (size, readable TOC, table data, not < 50 % of the previous) → age
# encryption → checksum → atomic swap of `latest`», 03:00 Moscow, an hourly freshness check. The dump comes out of a postgres:16-alpine container on the host network (the same image as `bridge-pg`),
# reading the database at 127.0.0.1:5433 — the password is taken from /etc/pipe-bridge-pg.env and goes only into /etc/pipe-backup.env (mode 600), never onto a command line or the screen.
# NOTHING is stored unencrypted: with no AGE_RECIPIENT it refuses (the key is the owner's PUBLIC age key, the same recipient white's backup uses; the private key stays with the owner).
#
# Why this exists: while white leads, white's own backup is the leader's backup. After the switch (infra/failover/switch-to-vm.sh) the VM's database is the live one and white's dump would be of a stale
# copy — this is the dump that takes over. Red pulls it over the tunnel (vm-backup-pull-install.sh) and, after the switch, `backup-follow.sh vm` points the usual chain (Garage, NAS) at it.
# The dump runs now too: it is a dump of the VM's COPY until the switch, which is what makes the chain testable before it matters.
#
# Environment: AGE_RECIPIENT (required), BACKUP_INSTALL (infra/backup/install.sh), PIPE_ETC (/etc), SYSTEMCTL (systemctl; tests), WITH_NOW via --now.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
ETC="${PIPE_ETC:-/etc}"
BACKUP_INSTALL="${BACKUP_INSTALL:-$SRC/../backup/install.sh}"
[ -f "$BACKUP_INSTALL" ] || BACKUP_INSTALL="$SRC/install.sh"   # when the files were copied flat
ENV_FILE="$ETC/pipe-backup.env"
PG_ENV="$ETC/pipe-bridge-pg.env"
SYSTEMCTL="${SYSTEMCTL:-systemctl}"
NOW=0; [ "${1:-}" = --now ] && NOW=1

[ "$(id -u)" = 0 ] || [ -n "${PG_ALLOW_NONROOT:-}" ] || { echo "run as root (sudo)" >&2; exit 1; }
case "${AGE_RECIPIENT:-}" in age1*) ;; *) echo "REFUSED: AGE_RECIPIENT (an age PUBLIC key, age1…) is required — the dump is never stored unencrypted" >&2; exit 1;; esac
[ -f "$BACKUP_INSTALL" ] || { echo "REFUSED: the backup installer ($BACKUP_INSTALL) is not here — copy infra/backup along" >&2; exit 1; }
pw="$(sed -n 's/^POSTGRES_PASSWORD=//p' "$PG_ENV" 2>/dev/null | head -1 || true)"   # `|| true`: a missing file must reach the message below, not end the script silently under pipefail
[ -n "$pw" ] || { echo "REFUSED: no POSTGRES_PASSWORD in $PG_ENV — bridge-pg is not set up here (cloud-pg.sh primary)" >&2; exit 1; }
if [ -z "${PG_ALLOW_NONROOT:-}" ]; then
  docker ps -q -f 'name=^bridge-pg$' | grep -q . || { echo "REFUSED: bridge-pg is not running on this VM" >&2; exit 1; }
fi

# the stock installer: scripts → /usr/local/lib/pipe-backup, /srv/backups, the units (timers installed, not enabled), a settings TEMPLATE if there is none
bash "$BACKUP_INSTALL"

# the settings: the keys this host needs, set in place; the rest of the template stays; mode 600 before a secret goes in
touch "$ENV_FILE"; chmod 600 "$ENV_FILE"
setkey() { # key value — a shell builtin writes the value: it never appears in a process list
  local tmp; tmp="$(mktemp "$(dirname "$ENV_FILE")/.pipe-backup.XXXXXX")"
  { grep -v "^$1=" "$ENV_FILE" || true; } > "$tmp"; printf '%s=%s\n' "$1" "$2" >> "$tmp"; chmod 600 "$tmp"; mv "$tmp" "$ENV_FILE"
}
setkey DATABASE_URL "postgres://bridge:${pw}@127.0.0.1:5433/ntlstl-db"
setkey BACKUP_DIR /srv/backups
setkey AGE_RECIPIENT "$AGE_RECIPIENT"
grep -q '^PG_DUMP=' "$ENV_FILE" || setkey PG_DUMP 'docker run --rm --network host postgres:16-alpine pg_dump'
grep -q '^PG_RESTORE=' "$ENV_FILE" || setkey PG_RESTORE 'docker run --rm -i postgres:16-alpine pg_restore'
echo "settings: $ENV_FILE (mode 600): DATABASE_URL → bridge-pg at 127.0.0.1:5433 (password not shown), AGE_RECIPIENT set, BACKUP_DIR /srv/backups"

"$SYSTEMCTL" daemon-reload
"$SYSTEMCTL" enable --now pipe-backup.timer pipe-backup-check.timer
echo "timers enabled: pipe-backup.timer (03:00 Moscow), pipe-backup-check.timer (hourly)"
if [ "$NOW" = 1 ]; then
  echo "== a dump now"
  "$SYSTEMCTL" start pipe-backup.service
  echo "done: $(cat /srv/backups/last-success 2>/dev/null | xargs -I{} date -u -d @{} +%FT%TZ 2>/dev/null || echo 'no last-success yet')"
fi
