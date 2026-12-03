#!/usr/bin/env bash
#
# The daily copy of the VM's uploaded files on red (CLOUD-FIRST-PLAN D8; run as root on red):
#
#   scp -r infra/backup infra/bridge-cloud pi@192.168.50.12:/tmp/ && ssh -t pi@192.168.50.12 'sudo bash /tmp/bridge-cloud/vm-uploads-pull-install.sh'
#
# When the VM leads and then dies, the files people uploaded to it live only on the VM. red keeps a copy over the WireGuard tunnel, so that
# promote-pi-red.sh can merge it into the home volume. It is the twin of infra/backup/install-uploads.sh (white → red): the same uploads-pull.sh (a deleted file
# goes to deleted/<date>/, a run that would delete most of the copy is refused, a freshness check), a different key, source, directory and timer:
#
#   key          /root/.ssh/pull_uploads_vm              (a separate key: the one for white must not open the VM, and the other way round)
#   settings     /etc/pipe-uploads-vm.env                (SOURCE=bmazur@10.77.0.1:./, BACKUP_DIR=/srv/uploads-mirror-vm)
#   timer        pipe-uploads-vm-pull.timer   04:40 Moscow (after white's 04:10 copy); pipe-uploads-vm-check.timer hourly
#   no Garage mirror: this copy is for the promote, not a third place to keep files
#
# It prints the ONE line to add to the VM's authorized_keys: the key may only read the uploads volume (rrsync -ro), only from red's tunnel address, no shell.
# Add the line, then run the pull by hand once. Do it AFTER `uploads-sync.sh to-vm` (or once the VM has led): before that the volume on the VM does not exist
# and the pull fails — correctly, but the freshness alert would then fire.
#
# Environment: VM_USER (default bmazur), VM_TUNNEL_IP (10.77.0.1), RED_TUNNEL_IP (10.77.0.2), VOLUME_PATH (default /var/lib/docker/volumes/bridge_bridge_uploads/_data),
#              ROOT (tests: a directory the files are written under; nothing is started, no package is installed).
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
ROOT="${ROOT:-}"
LIB="$ROOT/usr/local/lib/pipe-backup"
VM_USER="${VM_USER:-bmazur}"
VM_TUNNEL_IP="${VM_TUNNEL_IP:-10.77.0.1}"
RED_TUNNEL_IP="${RED_TUNNEL_IP:-10.77.0.2}"
VOLUME_PATH="${VOLUME_PATH:-/var/lib/docker/volumes/bridge_bridge_uploads/_data}"
PULL="$SRC/../backup/uploads-pull.sh"
[ -f "$PULL" ] || PULL="$SRC/uploads-pull.sh"
[ -f "$PULL" ] || { echo "uploads-pull.sh not found next to or in ../backup — copy infra/backup along with infra/bridge-cloud" >&2; exit 1; }
KEY="$ROOT/root/.ssh/pull_uploads_vm"
ENVF="$ROOT/etc/pipe-uploads-vm.env"
UNITS="$ROOT/etc/systemd/system"

if [ -z "$ROOT" ]; then command -v rsync >/dev/null || { apt-get update -qq || true; apt-get install -y -qq rsync; }; fi
install -d -m 755 "$LIB"
install -m 755 "$PULL" "$LIB/uploads-pull.sh"
install -d -m 700 "$ROOT/srv/uploads-mirror-vm" "$ROOT/root/.ssh"
[ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N '' -C "pipe-uploads-vm-pull@$(hostname)" -f "$KEY"
if [ -z "$ROOT" ]; then ssh-keyscan -H "$VM_TUNNEL_IP" >> /root/.ssh/known_hosts 2>/dev/null || true; fi

if [ ! -f "$ENVF" ]; then
  install -d -m 755 "$(dirname "$ENVF")"
  install -m 600 /dev/null "$ENVF"
  cat > "$ENVF" <<CONF
SOURCE=$VM_USER@$VM_TUNNEL_IP:./
BACKUP_DIR=/srv/uploads-mirror-vm
SSH_KEY=${KEY#"$ROOT"}
# the files of the VM change rarely (a mailbox); a small floor of deletions per day is normal, see uploads-pull.sh
CONF
  # the same alert channel as white's copy, when there is one
  if [ -f "$ROOT/etc/pipe-uploads.env" ] && grep -q '^ALERT_CMD=' "$ROOT/etc/pipe-uploads.env"; then grep '^ALERT_CMD=' "$ROOT/etc/pipe-uploads.env" >> "$ENVF"; fi
fi

install -d -m 755 "$UNITS"
cat > "$UNITS/pipe-uploads-vm-pull.service" <<UNIT
[Unit]
Description=Copy the cloud VM's uploaded files to this board (for a promote)
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
EnvironmentFile=/etc/pipe-uploads-vm.env
ExecStart=/usr/local/lib/pipe-backup/uploads-pull.sh
Nice=10
UNIT
cat > "$UNITS/pipe-uploads-vm-pull.timer" <<'UNIT'
[Unit]
Description=Daily copy of the VM's uploaded files at 04:40 Moscow time

[Timer]
OnCalendar=*-*-* 04:40:00 Europe/Moscow
RandomizedDelaySec=5min
Persistent=true

[Install]
WantedBy=timers.target
UNIT
cat > "$UNITS/pipe-uploads-vm-check.service" <<UNIT
[Unit]
Description=Is the copy of the VM's uploaded files recent enough?

[Service]
Type=oneshot
EnvironmentFile=/etc/pipe-uploads-vm.env
ExecStart=/usr/local/lib/pipe-backup/uploads-pull.sh --check
UNIT
cat > "$UNITS/pipe-uploads-vm-check.timer" <<'UNIT'
[Unit]
Description=Hourly freshness check of the copy of the VM's uploaded files

[Timer]
OnCalendar=hourly
Persistent=true

[Install]
WantedBy=timers.target
UNIT
[ -n "$ROOT" ] || systemctl daemon-reload

echo
echo "Add this ONE line to $VM_USER@<the VM>:~/.ssh/authorized_keys (read-only access to the uploads volume, from red's tunnel address only):"
echo
echo "restrict,from=\"$RED_TUNNEL_IP\",command=\"sudo --preserve-env=SSH_ORIGINAL_COMMAND rrsync -ro $VOLUME_PATH\" $(cat "$KEY.pub")"
echo
echo "(the VM needs rsync and rrsync, and $VM_USER must be allowed to run rrsync with sudo without a password.)"
echo "Then: sudo systemctl start pipe-uploads-vm-pull.service, and enable the timers:"
echo "  sudo systemctl enable --now pipe-uploads-vm-pull.timer pipe-uploads-vm-check.timer"
