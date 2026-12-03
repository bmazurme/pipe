#!/usr/bin/env bash
#
# Red's side of the VM's database backup (CLOUD-FIRST-PLAN §6; run as root on red, by cloud-backup.sh red-install):
#
#   scp -r infra/backup infra/bridge-cloud pi@192.168.50.12:/tmp/ && ssh -t pi@192.168.50.12 'sudo bash /tmp/bridge-cloud/vm-backup-pull-install.sh'
#
# Two things:
#   1. a SECOND pull — the twin of infra/backup/install-pull.sh (white → red) for the VM → red: the same pull.sh (checksum, meta, «not older than what is here»), its own key
#      (/root/.ssh/pull_backups_vm), its own directory (/srv/backups-vm), its own units (pipe-backup-vm-pull.timer 03:35 Moscow, pipe-backup-vm-pull-check.timer hourly), /etc/pipe-backup-vm-pull.env.
#      Until the switch this copy is a dump of the VM's COPY of the database — it proves the chain works (and restores: verify-from-workstation.sh), and nothing downstream reads it.
#   2. backup-follow.sh — the switch between the two sources of the CANONICAL directory /srv/backups, the one the Garage mirror, the NAS and the restore drill read: `status`, `vm`, `white`.
#      The switch-over (switch-to-vm.sh) points it at the VM; going back points it at white.
# It prints the ONE line to add to the VM's authorized_keys: the key may only read the VM's backup directory (rrsync -ro /srv/backups), only from red's tunnel address, no shell, no writes.
#
# Environment: VM_USER (bmazur), VM_TUNNEL_IP (10.77.0.1), RED_TUNNEL_IP (10.77.0.2), ROOT (tests: a directory everything is written under; nothing is started, nothing installed).
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
ROOT="${ROOT:-}"
LIB="$ROOT/usr/local/lib/pipe-backup"
VM_USER="${VM_USER:-bmazur}"
VM_TUNNEL_IP="${VM_TUNNEL_IP:-10.77.0.1}"
RED_TUNNEL_IP="${RED_TUNNEL_IP:-10.77.0.2}"
PULL="$SRC/../backup/pull.sh"; [ -f "$PULL" ] || PULL="$SRC/pull.sh"
BACKUP="$SRC/../backup/backup.sh"; [ -f "$BACKUP" ] || BACKUP="$SRC/backup.sh"
FOLLOW="$SRC/backup-follow.sh"
for f in "$PULL" "$BACKUP" "$FOLLOW"; do [ -f "$f" ] || { echo "$f not found — copy infra/backup along with infra/bridge-cloud" >&2; exit 1; }; done
KEY="$ROOT/root/.ssh/pull_backups_vm"
ENVF="$ROOT/etc/pipe-backup-vm-pull.env"
UNITS="$ROOT/etc/systemd/system"

if [ -z "$ROOT" ]; then command -v rsync >/dev/null || { apt-get update -qq || true; apt-get install -y -qq rsync; }; fi
install -d -m 755 "$LIB"
install -m 755 "$PULL" "$BACKUP" "$FOLLOW" "$LIB/"
install -d -m 700 "$ROOT/srv/backups-vm" "$ROOT/root/.ssh"
[ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N '' -C "pipe-backup-vm-pull@$(hostname)" -f "$KEY"
if [ -z "$ROOT" ]; then ssh-keyscan -H "$VM_TUNNEL_IP" >> /root/.ssh/known_hosts 2>/dev/null || true; fi

if [ ! -f "$ENVF" ]; then
  install -d -m 755 "$(dirname "$ENVF")"; install -m 600 /dev/null "$ENVF"
  cat > "$ENVF" <<CONF
SOURCE=$VM_USER@$VM_TUNNEL_IP:latest/
BACKUP_DIR=/srv/backups-vm
SSH_KEY=${KEY#"$ROOT"}
CONF
  if [ -f "$ROOT/etc/pipe-backup-pull.env" ] && grep -q '^ALERT_CMD=' "$ROOT/etc/pipe-backup-pull.env"; then grep '^ALERT_CMD=' "$ROOT/etc/pipe-backup-pull.env" >> "$ENVF"; fi
fi

install -d -m 755 "$UNITS"
cat > "$UNITS/pipe-backup-vm-pull.service" <<UNIT
[Unit]
Description=Pull the latest verified database backup from the cloud VM
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
EnvironmentFile=/etc/pipe-backup-vm-pull.env
ExecStart=/usr/local/lib/pipe-backup/pull.sh
Nice=10
UNIT
cat > "$UNITS/pipe-backup-vm-pull.timer" <<'UNIT'
[Unit]
Description=Daily pull of the VM's database backup at 03:35 Moscow time

[Timer]
OnCalendar=*-*-* 03:35:00 Europe/Moscow
RandomizedDelaySec=5min
Persistent=true

[Install]
WantedBy=timers.target
UNIT
cat > "$UNITS/pipe-backup-vm-pull-check.service" <<UNIT
[Unit]
Description=Is the pulled copy of the VM's database backup recent enough?

[Service]
Type=oneshot
EnvironmentFile=/etc/pipe-backup-vm-pull.env
ExecStart=/usr/local/lib/pipe-backup/backup.sh --check
UNIT
cat > "$UNITS/pipe-backup-vm-pull-check.timer" <<'UNIT'
[Unit]
Description=Hourly freshness check of the pulled copy of the VM's database backup

[Timer]
OnCalendar=hourly
Persistent=true

[Install]
WantedBy=timers.target
UNIT
[ -n "$ROOT" ] || systemctl daemon-reload

echo
echo "Add this ONE line to $VM_USER@<the VM>:~/.ssh/authorized_keys (read-only access to the VM's backup directory, from red's tunnel address only):"
echo
echo "restrict,from=\"$RED_TUNNEL_IP\",command=\"sudo --preserve-env=SSH_ORIGINAL_COMMAND rrsync -ro /srv/backups\" $(cat "$KEY.pub")"
echo
echo "(the VM needs rsync and rrsync, and $VM_USER must be allowed to run rrsync with sudo without a password.)"
echo "Then: sudo systemctl start pipe-backup-vm-pull.service, and enable the timers:"
echo "  sudo systemctl enable --now pipe-backup-vm-pull.timer pipe-backup-vm-pull-check.timer"
