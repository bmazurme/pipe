#!/usr/bin/env bash
#
# The daily dump of bridge's database from the VM and its copy on red, from a workstation (CLOUD-FIRST-PLAN §6). Why and how: vm-backup-install.sh, vm-backup-pull-install.sh, backup-follow.sh.
#
#   cloud-backup.sh install       # the VM: infra/backup's backup.sh pointed at bridge-pg, encrypted to the owner's age PUBLIC key (read from white's backup settings), timers, a first dump
#   cloud-backup.sh red-install   # red: the pull of the VM's dumps (/srv/backups-vm, 03:35) and backup-follow.sh; prints what it needs from the VM
#   cloud-backup.sh authorize     # adds red's pull key to the VM's authorized_keys: READ-ONLY on /srv/backups (rrsync -ro), from red's tunnel address only, no shell, no writes. Idempotent.
#   cloud-backup.sh now           # a dump on the VM, then red pulls it; prints both ages
#   cloud-backup.sh status        # the VM's last dump, red's copy of it, and which site the canonical copy follows
#   cloud-backup.sh follow vm|white   # backup-follow.sh on red (switch-to-vm.sh does `vm` after the switch)
#
# Proof that a dump RESTORES is not here (the private age key is not on the boards): AGE_IDENTITY=~/Documents/pipe-backup-key.txt BACKUP_PATH=/srv/backups-vm/latest infra/backup/verify-from-workstation.sh
# One ssh attempt per step to each host; a failure is reported, not repeated. Targets: WHITE (pi@192.168.50.11), RED (pi@192.168.50.12), VM (bmazur@89.169.132.49, VM_SSH_OPTS «-i ~/.ssh/pipe_cloud_vm»).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
BACKUP_DIR_SRC="${BACKUP_SRC:-$HERE/../backup}"
WHITE="${WHITE:-pi@192.168.50.11}"
RED="${RED:-pi@192.168.50.12}"
VM="${VM:-bmazur@89.169.132.49}"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
RED_TUNNEL_IP="${RED_TUNNEL_IP:-10.77.0.2}"
LIB=/usr/local/lib/pipe-backup
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=60)
die() { echo "$*" >&2; exit 1; }
# shellcheck disable=SC2086
vm_ssh() { ssh -n "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }
# shellcheck disable=SC2086
vm_ssh_in() { ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }
white_ssh() { ssh -n "${SSH_BASE[@]}" "$WHITE" "$@"; }
red_ssh() { ssh -n "${SSH_BASE[@]}" "$RED" "$@"; }
red_ssh_in() { ssh "${SSH_BASE[@]}" "$RED" "$@"; }

cmd_install() {
  echo "== the owner's age PUBLIC key, from white's backup settings (it is not a secret; the private key stays with the owner)"
  recipient="$(white_ssh "sudo sed -n 's/^AGE_RECIPIENT=//p' /etc/pipe-backup.env | head -1")" || die "white did not answer"
  case "$recipient" in age1*) ;; *) die "white's /etc/pipe-backup.env has no AGE_RECIPIENT (age1…) — the VM's dump would have to be stored unencrypted; not doing that";; esac
  echo "recipient: ${recipient:0:12}…"
  echo "== on the VM: backup.sh + the installer, the settings (the database password is not shown), the timers, a first dump"
  tar -C "$BACKUP_DIR_SRC" -c backup.sh restore-check.sh install.sh 2>/dev/null > /dev/null || die "infra/backup is not where I expect it ($BACKUP_DIR_SRC)"
  { tar -C "$BACKUP_DIR_SRC" -c backup.sh restore-check.sh install.sh; tar -C "$HERE" -c vm-backup-install.sh; } 2>/dev/null \
    | vm_ssh_in "d=\$(mktemp -d) && cat > \$d/in.tar && sudo mkdir -p \$d/x && sudo tar -x -i -C \$d/x -f \$d/in.tar && sudo chmod 755 \$d \$d/x && sudo AGE_RECIPIENT='$recipient' bash \$d/x/vm-backup-install.sh --now; r=\$?; sudo rm -rf \$d; exit \$r"
}

cmd_red_install() {
  echo "== on red: the pull of the VM's dumps and backup-follow.sh"
  { tar -C "$BACKUP_DIR_SRC" -c pull.sh backup.sh; tar -C "$HERE" -c vm-backup-pull-install.sh backup-follow.sh; } 2>/dev/null \
    | red_ssh_in "d=\$(mktemp -d) && cat > \$d/in.tar && mkdir -p \$d/backup \$d/bridge-cloud && tar -x -i -C \$d -f \$d/in.tar && mv \$d/pull.sh \$d/backup.sh \$d/backup/ && mv \$d/vm-backup-pull-install.sh \$d/backup-follow.sh \$d/bridge-cloud/ && sudo bash \$d/bridge-cloud/vm-backup-pull-install.sh; r=\$?; rm -rf \$d; exit \$r"
}

cmd_authorize() {
  echo "== red's pull key → the VM's authorized_keys (read-only on /srv/backups, from $RED_TUNNEL_IP only)"
  pub="$(red_ssh "sudo cat /root/.ssh/pull_backups_vm.pub")" || die "cannot read red's key — run red-install first"
  printf '%s' "$pub" | grep -Eq '^ssh-ed25519 [A-Za-z0-9+/=]+ pipe-backup-vm-pull@[A-Za-z0-9._-]+$' || die "that is not the key red-install makes: «${pub:0:60}…»"
  line="restrict,from=\"$RED_TUNNEL_IP\",command=\"sudo --preserve-env=SSH_ORIGINAL_COMMAND rrsync -ro /srv/backups\" $pub"
  printf '%s\n' "$line" | vm_ssh_in 'l=$(cat); f=$HOME/.ssh/authorized_keys; if grep -qxF "$l" "$f"; then echo "line already present"; else printf "%s\n" "$l" >> "$f" && echo "line added"; fi'
  echo "== red: a first pull and the timers"
  red_ssh "sudo systemctl start pipe-backup-vm-pull.service && sudo systemctl enable --now pipe-backup-vm-pull.timer pipe-backup-vm-pull-check.timer >/dev/null && sudo /usr/local/lib/pipe-backup/backup-follow.sh status"
}

cmd_now() {
  echo "== the VM dumps its database"
  vm_ssh "sudo systemctl start pipe-backup.service && sudo cat /srv/backups/latest/meta.env | grep -E '^(CREATED|RAW_BYTES|ENCRYPTED)='" || die "the dump on the VM failed (journalctl -u pipe-backup.service there)"
  echo "== red pulls it"
  red_ssh "sudo systemctl start pipe-backup-vm-pull.service && sudo /usr/local/lib/pipe-backup/backup-follow.sh status" || die "the pull on red failed (journalctl -u pipe-backup-vm-pull.service there)"
}

cmd_status() {
  echo "VM:"
  # as root: /srv/backups is mode 700 (a plain `[ -f /srv/backups/last-success ]` as the login user says «no dump yet» about a perfectly good dump)
  vm_ssh_in 'sudo bash -s' <<'REMOTE' || echo "  (the VM did not answer)"
if [ -f /srv/backups/last-success ]; then echo "  last dump: $(( ( $(date +%s) - $(cat /srv/backups/last-success) ) / 3600 )) h ago ($(grep ^CREATED= /srv/backups/latest/meta.env | cut -d= -f2), encrypted: $(grep ^ENCRYPTED= /srv/backups/latest/meta.env | cut -d= -f2))"; else echo "  no dump yet"; fi
echo "  timers: $(systemctl is-enabled pipe-backup.timer pipe-backup-check.timer 2>/dev/null | tr '\n' ' ')"
REMOTE
  echo "red:"
  red_ssh "sudo /usr/local/lib/pipe-backup/backup-follow.sh status; echo \"  timers: \$(systemctl is-enabled pipe-backup-vm-pull.timer pipe-backup-vm-pull-check.timer 2>/dev/null | tr '\n' ' ')\"" || echo "  (red did not answer, or red-install was not run)"
}

cmd_follow() {
  case "${1:-}" in vm|white) ;; *) die "usage: $0 follow vm|white";; esac
  red_ssh "sudo /usr/local/lib/pipe-backup/backup-follow.sh $1 --now"
}

case "${1:-}" in
  install) cmd_install;;
  red-install) cmd_red_install;;
  authorize) cmd_authorize;;
  now) cmd_now;;
  status) cmd_status;;
  follow) shift; cmd_follow "$@";;
  *) sed -n '3,12p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac
