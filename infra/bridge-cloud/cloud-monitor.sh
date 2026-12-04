#!/usr/bin/env bash
#
# The «Облако (VM)» tile for the VM as a LEADER candidate, from a workstation (CLOUD-FIRST-PLAN Stage 8 «lag tile and alerts for the new direction»):
#
#   cloud-monitor.sh install   # puts the current cloud agent (infra/cloudagent) on the VM and tells it about the bridge stack (vm-agent-config.sh): the replica and its lag, who leads, the stack as critical, the leader's backup
#   cloud-monitor.sh status    # what the agent would report right now: leader, replication, backups, probes — without sending anything and without the owner's key
#
# One ssh attempt per step: a failure is reported, not retried. Target: VM (bmazur@89.169.132.49, VM_SSH_OPTS «-i ~/.ssh/pipe_cloud_vm»). The agent's key in /etc/pipe-cloudagent.env is never read here.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
AGENT="${AGENT_DIR:-$HERE/../cloudagent}"
VM="${VM:-bmazur@89.169.132.49}"
VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"
SSH_BASE=(-o BatchMode=yes -o ConnectTimeout=60)
vm_ssh() { # shellcheck disable=SC2086
  ssh "${SSH_BASE[@]}" $VM_SSH_OPTS "$VM" "$@"; }

case "${1:-}" in
  install)
    [ -f "$AGENT/collect.py" ] && [ -f "$AGENT/install.sh" ] || { echo "no cloud agent next to this directory ($AGENT)" >&2; exit 1; }
    { tar -C "$AGENT" -c collect.py report.sh install.sh; tar -C "$HERE" -c vm-agent-config.sh; } 2>/dev/null \
      | vm_ssh "d=\$(mktemp -d) && cat > \$d/in.tar && tar -x -i -C \$d -f \$d/in.tar && sudo bash \$d/install.sh && sudo bash \$d/vm-agent-config.sh; r=\$?; rm -rf \$d; exit \$r"
    vm_ssh "sudo systemctl start pipe-cloudagent.service; sleep 3; sudo journalctl -u pipe-cloudagent.service -n 3 --no-pager 2>/dev/null | tail -3";;
  status)
    # the agent's own collect.py with the agent's own settings, printed instead of posted; the key stays in the file (only the lines the tile reads are exported)
    vm_ssh 'sudo bash -c '"'"'set -a; . /etc/pipe-cloudagent.env; set +a; python3 /usr/local/lib/pipe-cloudagent/collect.py'"'"' | python3 -c "
import json, sys
d = json.load(sys.stdin)
print(\"leader     :\", d.get(\"leader\"))
print(\"replication:\", d.get(\"replication\"))
print(\"backups    :\", d.get(\"backups\"))
print(\"probes     :\", [(p[\"name\"], p[\"ok\"]) for p in d.get(\"probes\", [])])
print(\"services   :\", [(s[\"name\"], \"%s/%s\" % (s[\"running\"], s[\"desired\"]), s.get(\"critical\")) for s in d.get(\"services\", []) if s[\"name\"].startswith(\"bridge\")])
"';;
  *) sed -n '3,6p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;;
esac
