#!/usr/bin/env bash
#
# S12 — what answers on this deployment's public addresses, seen from the internet. Run from GitHub Actions (external-surface.yml), NOT from a
# machine behind the owner's VPN: a VPN/proxy interface (utun) accepts every connection, so a laptop reports every port «open» — which is how an
# earlier check wrongly said the cloud VM was wide open (DEVELOPMENT-PLAN.md §8.3). Two control ports that nothing should listen on guard against
# that: if either answers, the scan says nothing about that host (exit 2) instead of crying wolf.
#
#   scan.sh [--baseline FILE]      scans SCAN_HOSTS (default: the deployment's public names) for PORTS, compares with the baseline
#
# Output, one line each:
#   OPEN host port          every port that answered (and `host 22/password-login` when sshd there still accepts a password)
#   UNEXPECTED host port    answered and is not in the baseline          → exit 1
#   MISSING host port       in the baseline and did not answer (informational — external-probe.yml is what watches 443)
#   CONTROL host port       a control port answered: this host's result is not to be trusted → exit 2
#   UNRESOLVED host         the name did not resolve                     → exit 2
# Exit: 0 nothing unexpected · 1 something unexpected is open · 2 the scan could not tell (a control port answered, a name did not resolve).
# Unexpected wins over «could not tell» only for hosts that WERE trusted.
#
# Baseline file: `host port` per line, `#` comments. Settings: SCAN_HOSTS, PORTS, CONTROL_PORTS, CONNECT_TIMEOUT (3 s), PARALLEL (40).
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASELINE="$HERE/baseline.txt"
while [ $# -gt 0 ]; do
  case "$1" in
    --baseline) BASELINE="${2:?--baseline needs a file}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 64 ;;
  esac
done

SCAN_HOSTS="${SCAN_HOSTS:-bridge.ntlstl.dev ntlstl.dev}"
# What a careless install tends to publish: remote access, databases, caches, search, queues, the Docker/Swarm/Kubernetes control planes, admin
# panels and the usual development ports. Not a full scan — the point is «a new service went public», and these are the ones that matter.
PORTS="${PORTS:-21 22 23 25 53 80 81 110 111 135 139 143 389 443 445 465 587 631 873 993 995 1080 1194 1433 1521 1723 1883 2049 2053 2181 2375 2376 2377 3000 3001 3100 3128 3200 3300 3306 3389 3450 4369 4789 5000 5432 5601 5672 5900 5984 6379 6443 7946 8000 8080 8081 8086 8088 8443 8888 9000 9090 9100 9200 9300 10000 10250 11211 15672 27017}"
CONTROL_PORTS="${CONTROL_PORTS:-12345 54321}"
CONNECT_TIMEOUT="${CONNECT_TIMEOUT:-3}"
SSH_BIN="${SSH_BIN:-ssh}"
SSH_PORT="${SSH_PORT:-22}"
PARALLEL="${PARALLEL:-40}"

resolve() {
  if [[ "$1" =~ ^[0-9.]+$ ]]; then echo "$1"; return; fi
  getent ahostsv4 "$1" 2>/dev/null | awk 'NR==1{print $1}' || true
}

# One connection attempt: exit 0 when something answers.
probe() {
  if command -v timeout >/dev/null 2>&1; then
    timeout "$CONNECT_TIMEOUT" bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null
  else # a Mac has no `timeout`; perl is there
    perl -e 'alarm shift; exec @ARGV' "$CONNECT_TIMEOUT" bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null
  fi
}

check_port() { # host ip port → prints "host port" when open
  if probe "$2" "$3"; then echo "$1 $3"; fi
}
export -f probe check_port
export CONNECT_TIMEOUT

# The baseline without comments and blank lines, each line `host port` — plain text, so no bash 4 features are needed.
EXPECTED="$(if [ -f "$BASELINE" ]; then sed -e 's/#.*//' -e 's/[[:space:]]\{1,\}/ /g' -e 's/^ //' -e 's/ $//' "$BASELINE" | grep -v '^$' | cut -d' ' -f1,2; fi)"

status=0
unexpected=0
unsure=0

for host in $SCAN_HOSTS; do
  ip="$(resolve "$host")"
  if [ -z "$ip" ]; then
    echo "UNRESOLVED $host"
    unsure=1
    continue
  fi

  trusted=1
  for control in $CONTROL_PORTS; do
    if probe "$ip" "$control"; then
      echo "CONTROL $host $control"
      trusted=0
    fi
  done
  if [ "$trusted" = 0 ]; then
    unsure=1
    continue
  fi

  open="$(for port in $PORTS; do echo "$port"; done | xargs -P "$PARALLEL" -I{} bash -c 'check_port "$0" "$1" "$2"' "$host" "$ip" {} | sort -k2,2n)"

  while read -r h port; do
    [ -n "${port:-}" ] || continue
    echo "OPEN $h $port"
    if ! grep -qxF "$h $port" <<< "$EXPECTED"; then
      echo "UNEXPECTED $h $port"
      unexpected=1
    fi
  done <<< "$open"

  while read -r h port; do
    [ "${h:-}" = "$host" ] && [ -n "${port:-}" ] || continue
    grep -qxF "$host $port" <<< "$open" || echo "MISSING $host $port"
  done <<< "$EXPECTED"

  # SSH that still takes a password (or a keyboard-interactive prompt) is open to guessing; keys only is the goal (CLOUD-FIRST-PLAN.md S9).
  # Asking with no credentials makes the server list the methods it would accept: «Permission denied (publickey,password).»
  if grep -qx "$SSH_PORT" <<< "$(cut -d' ' -f2 <<< "$open")"; then
    methods="$("$SSH_BIN" -o BatchMode=yes -o PreferredAuthentications=none -o ConnectTimeout="$CONNECT_TIMEOUT" \
      -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -p "$SSH_PORT" "probe@$ip" true 2>&1 \
      | grep -o 'Permission denied ([^)]*)' | head -1)"
    case "$methods" in
      *password*|*keyboard-interactive*)
        echo "OPEN $host $SSH_PORT/password-login"
        if ! grep -qxF "$host $SSH_PORT/password-login" <<< "$EXPECTED"; then
          echo "UNEXPECTED $host $SSH_PORT/password-login"
          unexpected=1
        fi ;;
    esac
  fi
done

if [ "$unexpected" = 1 ]; then status=1; elif [ "$unsure" = 1 ]; then status=2; fi
exit "$status"
