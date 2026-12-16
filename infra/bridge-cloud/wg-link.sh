#!/usr/bin/env bash
#
# Brings the WireGuard link VM <-> red up, from a workstation that can ssh (with sudo) to both. Idempotent; run it again after anything fails.
#
#   infra/bridge-cloud/wg-link.sh            # keys, configs, firewall, interface, then waits for the first handshake and pings through the tunnel
#   infra/bridge-cloud/wg-link.sh status     # handshake age and a ping, nothing changed
#
# Targets: VM (default bmazur@89.169.132.49, key VM_SSH_OPTS «-i ~/.ssh/pipe_cloud_vm»), RED (pi@192.168.50.12).
# Only PUBLIC keys cross this script (each node makes its own private key and keeps it). The VM's ssh drops connections now and then (banner timeout): steps that are safe to
# repeat are retried.
#
# If the handshake never comes: the cloud's own firewall (a Yandex «security group» on the VM's network interface) must let UDP 51820 in from 89.207.218.46. The VM's ufw rule is
# added here, the cloud-side group is not something this script can see or change — it is the first thing to check.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
VM="${VM:-bmazur@89.169.132.49}"
RED="${RED:-pi@192.168.50.12}"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
RED_SSH_OPTS="${RED_SSH_OPTS:-}"
HANDSHAKE_WAIT="${HANDSHAKE_WAIT:-60}"
RETRY_PAUSE="${RETRY_PAUSE:-10}"
PASS_ENV="HOME_IP=${HOME_IP:-89.207.218.46} VM_ENDPOINT=${VM_ENDPOINT:-89.169.132.49:51820} WG_PORT=${WG_PORT:-51820} DB_PORT=${DB_PORT:-5433}"
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=30)

die() { echo "$*" >&2; exit 1; }
vm_do() { # remote command (as written for the remote shell)
  local n; for n in 1 2 3 4; do
    # shellcheck disable=SC2086
    if ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; then return 0; fi
    [ "$n" = 4 ] || { echo "vm: attempt $n failed — again in ${RETRY_PAUSE}s" >&2; sleep "$RETRY_PAUSE"; }
  done; return 1
}
red_do() { # shellcheck disable=SC2086
  ssh "${SSH_BASE[@]}" $RED_SSH_OPTS "$RED" "$@"; }
node_script() { # which role args... — the script is piped in, nothing is copied to the node
  local which="$1"; shift
  if [ "$which" = vm ]; then vm_do "sudo env $PASS_ENV bash -s -- vm $*" < "$HERE/wg-node.sh"
  else red_do "sudo env $PASS_ENV bash -s -- red $*" < "$HERE/wg-node.sh"; fi
}
pubkey() { node_script "$1" pubkey | tail -1; }

handshake_age() { # seconds since the last handshake on red, or -1
  local t; t="$(red_do "sudo wg show wg0 latest-handshakes" 2>/dev/null | awk '{print $2}' | head -1)"
  [ -n "$t" ] && [ "$t" != 0 ] || { echo -1; return; }
  echo $(( $(date +%s) - t ))
}
report() {
  local age; age="$(handshake_age)"
  if [ "$age" -ge 0 ]; then echo "handshake: ${age}s ago"; else echo "handshake: none yet"; fi
  if red_do "ping -c 2 -W 3 10.77.0.1 >/dev/null 2>&1"; then echo "ping 10.77.0.1 from red: ok"; return 0; fi
  echo "ping 10.77.0.1 from red: no answer"; return 1
}

if [ "${1:-}" = status ]; then report; exit $?; fi
[ -z "${1:-}" ] || die "usage: $0 [status]"

echo "== keys"
vm_key="$(pubkey vm)"; red_key="$(pubkey red)"
[ -n "$vm_key" ] && [ -n "$red_key" ] || die "could not read a public key from a node"
[ "$vm_key" != "$red_key" ] || die "both nodes report the same key — something is wrong"
echo "vm  public key: $vm_key"; echo "red public key: $red_key"
echo "== vm"; node_script vm up "$red_key"
echo "== red"; node_script red up "$vm_key"

echo "== waiting for the handshake (up to ${HANDSHAKE_WAIT}s)"
end=$(( $(date +%s) + HANDSHAKE_WAIT ))
while [ "$(date +%s)" -lt "$end" ]; do
  if [ "$(handshake_age)" -ge 0 ]; then break; fi
  sleep 3
done
if report; then echo "the link is up"; exit 0; fi
die "no handshake: the keys and configs are in place. Most likely the cloud's own firewall (Yandex security group of the VM) does not let UDP ${WG_PORT:-51820} in from ${HOME_IP:-89.207.218.46}; allow it there and run this again."
