#!/usr/bin/env bash
#
# The release timer of the cloud VM, from a workstation (CLOUD-FIRST-PLAN Stage 6 item 3):
#
#   cloud-autodeploy.sh install     # puts vm-autodeploy.sh + the installer on the VM and runs it (the timer, the tile's settings)
#   cloud-autodeploy.sh status      # what the VM runs, what is published, the age of «up to date»
#   cloud-autodeploy.sh now         # one pass right now, without the soak
#
# One ssh attempt per step: a failure is reported, not retried. Target: VM (bmazur@89.169.132.49, VM_SSH_OPTS «-i ~/.ssh/pipe_cloud_vm»).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
VM="${VM:-bmazur@89.169.132.49}"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
LIB=/usr/local/lib/pipe-bridge-cloud
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=60)
vm_ssh() { # shellcheck disable=SC2086
  ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }

case "${1:-}" in
  install)
    tar -C "$HERE" -c vm-autodeploy.sh vm-autodeploy-install.sh 2>/dev/null | vm_ssh "d=\$(mktemp -d) && sudo tar -x -C \"\$d\" 2>/dev/null && sudo bash \"\$d/vm-autodeploy-install.sh\"; r=\$?; sudo rm -rf \"\$d\"; exit \$r";;
  status) vm_ssh "sudo $LIB/vm-autodeploy.sh status";;
  now) vm_ssh "sudo $LIB/vm-autodeploy.sh now";;
  *) sed -n '3,8p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac
