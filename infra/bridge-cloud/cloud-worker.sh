#!/usr/bin/env bash
#
# The restricted worker on the cloud VM, from a workstation (CLOUD-FIRST-PLAN Stage 7, D9). Needs nothing of Stage 6's stack: the worker talks to the ACTIVE bridge by name.
#
#   cloud-worker.sh install      # worker-vm.sh, a boot unit (the firewall rules again after a reboot) and the update timer (worker-update.sh) on the VM
#   cloud-worker.sh start        # the container, hardened and limited (worker-vm.sh header says exactly how); pins the image by digest
#   cloud-worker.sh selftest     # the restrictions proven from INSIDE the container: cannot reach the host, bridge-pg, the tunnel or a Docker socket; can reach the internet
#   cloud-worker.sh enroll       # the one-time code from the Worker page (Worker'ы → Добавить, brn_…, valid 30 minutes) is read from stdin — never typed as an argument — and sent through ssh
#   cloud-worker.sh update       # one update pass now (the timer does it every 10 minutes): a newer `stable` worker image is pulled, proven and restarted when the worker is idle; otherwise nothing
#   cloud-worker.sh update-status  # what the update timer sees: pinned and published digest, the last failure and alerts
#   cloud-worker.sh status | stop | remove
#
# Enrolment is the one step that needs YOU: the code is made in bridge's UI by a signed-in owner (the worker page, with a TOTP step-up). Then:
#   pbpaste | infra/bridge-cloud/cloud-worker.sh enroll          (or: read -rs c; echo "$c" | infra/bridge-cloud/cloud-worker.sh enroll)
# The worker then appears in the list; set its models/pins there (light jobs here, heavy ones on a Pi), and its VPN (it follows the active connection by default; the VM's address must be
# allowed on the VPN servers and on :443 of both — owner's panels, not here).
# Target: VM (bmazur@89.169.132.49, VM_SSH_OPTS «-i ~/.ssh/pipe_cloud_vm»).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
VM="${VM:-bmazur@89.169.132.49}"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
RETRY_PAUSE="${RETRY_PAUSE:-10}"
LIB=/usr/local/lib/pipe-bridge-cloud
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=30)

vm_ssh() { # shellcheck disable=SC2086
  ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }
# retried only when SSH itself failed (255); a command that ran and failed is not run again
_vm_retry() { # <input file> command… — one ssh attempt, repeated only when ssh itself failed (exit 255); every attempt gets the SAME input
  local in="$1" n rc; shift
  for n in 1 2 3 4; do vm_ssh "$@" < "$in" && return 0; rc=$?; [ "$rc" = 255 ] || return "$rc"; [ "$n" = 4 ] || { echo "vm: attempt $n failed — again in ${RETRY_PAUSE}s" >&2; sleep "$RETRY_PAUSE"; }; done
  return 255
}
vm_retry() { _vm_retry /dev/null "$@"; }   # no input: NOTHING is read from this script's stdin (a script run from a shell whose stdin never closes must not wait for it)
vm_retry_in() { # the input (a pipe, a file, a heredoc) is read ONCE and given to every attempt: a retry with an empty stdin would make «bash -s» run nothing and report success, or «tee» write an empty file
  local in rc; in="$(mktemp)"; cat > "$in"; _vm_retry "$in" "$@"; rc=$?; rm -f "$in"; return "$rc"
}

case "${1:-}" in
  install)
    tar -C "$HERE" -c worker-vm.sh worker-update.sh 2>/dev/null | vm_retry_in "sudo install -d -m 755 $LIB && sudo tar -x --no-same-owner -C $LIB 2>/dev/null; sudo chmod 755 $LIB/worker-vm.sh $LIB/worker-update.sh"
    vm_retry_in "sudo tee /etc/systemd/system/pipe-worker-vm-fw.service >/dev/null" <<UNIT
[Unit]
Description=Firewall rules of the restricted worker's network (cloud VM, Stage 7)
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$LIB/worker-vm.sh fw

[Install]
WantedBy=multi-user.target
UNIT
    # the update timer: the VM worker follows `stable` by itself (worker-update.sh says when it waits and when it rolls back). EnvironmentFile is optional: the bridge release timer's settings
    # (NOTIFY_CMD, VERIFY_SIGNATURES) are shared when that timer is installed.
    vm_retry_in "sudo tee /etc/systemd/system/pipe-worker-update.service >/dev/null" <<UNIT
[Unit]
Description=Keep the restricted worker on the newest stable worker image (cloud VM)
Wants=network-online.target docker.service
After=network-online.target docker.service

[Service]
Type=oneshot
EnvironmentFile=-/etc/pipe-vm-autodeploy.env
ExecStart=$LIB/worker-update.sh
Nice=10
UNIT
    vm_retry_in "sudo tee /etc/systemd/system/pipe-worker-update.timer >/dev/null" <<'UNIT'
[Unit]
Description=Worker image check of the cloud VM every 10 minutes

[Timer]
OnBootSec=5min
OnUnitActiveSec=10min

[Install]
WantedBy=timers.target
UNIT
    vm_retry "sudo systemctl daemon-reload && sudo systemctl enable pipe-worker-vm-fw.service >/dev/null 2>&1; sudo systemctl enable --now pipe-worker-update.timer >/dev/null 2>&1; echo installed";;
  update) vm_retry "sudo $LIB/worker-update.sh";;
  update-status) vm_retry "sudo $LIB/worker-update.sh status";;
  start) vm_retry "sudo $LIB/worker-vm.sh start";;
  selftest) vm_retry "sudo $LIB/worker-vm.sh selftest";;
  enroll)
    IFS= read -r code || true
    case "$code" in brn_*) ;; *) echo "stdin does not hold an enrollment code (it starts with brn_)" >&2; exit 2;; esac
    # the code travels on stdin all the way into the worker process; it is never an argument of ssh, sudo or docker
    printf '%s\n' "$code" | vm_ssh "sudo $LIB/worker-vm.sh enroll";;
  status|stop|remove) vm_retry "sudo $LIB/worker-vm.sh $1";;
  *) sed -n '3,11p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac
