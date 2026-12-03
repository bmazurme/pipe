#!/usr/bin/env bash
#
# One end of the WireGuard link between the cloud VM and the home board red (CLOUD-FIRST-PLAN Stage 4): the private network 10.77.0.0/24, VM = 10.77.0.1, red = 10.77.0.2.
# Run as root ON the node; wg-link.sh drives it from a workstation (start there). Idempotent.
#
#   wg-node.sh vm  pubkey                 # make this node's key if it has none, print the PUBLIC key
#   wg-node.sh red pubkey
#   wg-node.sh vm  up <red-public-key>    # VM: listen on UDP 51820, accept only red; firewall: that port ONLY from the home address, the database port ONLY on wg0
#   wg-node.sh red up <vm-public-key>     # red: connect out to the VM (it keeps the tunnel alive from behind the home router)
#   wg-node.sh <vm|red> status            # interface, last handshake
#
# Why it is built like this
# - The VM is the public end; home connects out, so the home router needs nothing. The VM's UDP port is open to ONE address (HOME_IP, 89.207.218.46) — not the world: a scanner
#   gets no answer, WireGuard being silent to unknown peers, and the port is not even reachable from elsewhere.
# - AllowedIPs is the peer's single address (/32), never the whole subnet and never 0.0.0.0/0: the tunnel carries traffic to that one address and nothing else of this machine's.
# - The private key never leaves the node (/etc/wireguard/pipe.key, mode 600); only public keys are exchanged. wg0.conf holds the key too and is mode 600.
# - Nothing here touches Docker or the existing firewall helper (pipe-firewall-lockdown): ufw rules are added, none removed.
# Environment (for tests; the defaults are right on a node): WG_DIR, WG_PORT (51820), HOME_IP, VM_ENDPOINT (red only: the VM's address:port), DB_PORT (5433).
set -euo pipefail

ROLE="${1:-}"; CMD="${2:-}"; PEER_KEY="${3:-}"
WG_DIR="${WG_DIR:-/etc/wireguard}"
WG_PORT="${WG_PORT:-51820}"
HOME_IP="${HOME_IP:-89.207.218.46}"
VM_ENDPOINT="${VM_ENDPOINT:-89.169.132.49:51820}"
DB_PORT="${DB_PORT:-5433}"
IFACE=wg0
VM_ADDR=10.77.0.1; RED_ADDR=10.77.0.2

case "$ROLE" in vm|red) ;; *) sed -n '3,12p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;; esac
case "$CMD" in pubkey|up|status) ;; *) sed -n '3,12p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;; esac
[ "$(id -u)" = 0 ] || [ -n "${WG_ALLOW_NONROOT:-}" ] || { echo "run as root (sudo)" >&2; exit 1; }

ensure_tools() {
  command -v wg >/dev/null 2>&1 && return 0
  echo "installing wireguard-tools"
  apt-get update -qq >/dev/null 2>&1 || true
  apt-get install -y -qq wireguard-tools >/dev/null
  command -v wg >/dev/null 2>&1 || { echo "wireguard-tools did not install" >&2; exit 1; }
}
ensure_key() {
  install -d -m 700 "$WG_DIR"
  if [ ! -s "$WG_DIR/pipe.key" ]; then ( umask 077; wg genkey > "$WG_DIR/pipe.key" ); fi
  chmod 600 "$WG_DIR/pipe.key"
}
valid_key() { printf '%s' "$1" | grep -Eq '^[A-Za-z0-9+/]{43}=$'; }

ensure_tools
ensure_key
case "$CMD" in
  pubkey) wg pubkey < "$WG_DIR/pipe.key"; exit 0;;
  status) wg show "$IFACE" 2>&1 || { echo "$IFACE is not up" >&2; exit 1; }; exit 0;;
esac

valid_key "$PEER_KEY" || { echo "the peer's public key is missing or not a WireGuard key (44 characters ending in =)" >&2; exit 2; }
[ "$PEER_KEY" != "$(wg pubkey < "$WG_DIR/pipe.key")" ] || { echo "that is THIS node's own public key — pass the other end's" >&2; exit 2; }

priv="$(cat "$WG_DIR/pipe.key")"
conf="$WG_DIR/$IFACE.conf"
new="$(mktemp "$WG_DIR/.wg0.XXXXXX")"
trap 'rm -f "$new"' EXIT
chmod 600 "$new"
if [ "$ROLE" = vm ]; then
  cat > "$new" <<CONF
# pipe: WireGuard, VM end (infra/bridge-cloud/wg-node.sh). Do not edit by hand — rerun the script.
[Interface]
Address = $VM_ADDR/24
ListenPort = $WG_PORT
PrivateKey = $priv

[Peer]
# red, at home
PublicKey = $PEER_KEY
AllowedIPs = $RED_ADDR/32
CONF
else
  cat > "$new" <<CONF
# pipe: WireGuard, red end (infra/bridge-cloud/wg-node.sh). Do not edit by hand — rerun the script.
[Interface]
Address = $RED_ADDR/24
PrivateKey = $priv

[Peer]
# the cloud VM
PublicKey = $PEER_KEY
Endpoint = $VM_ENDPOINT
AllowedIPs = $VM_ADDR/32
PersistentKeepalive = 25
CONF
fi

changed=1
if [ -f "$conf" ] && cmp -s "$conf" "$new"; then changed=0; fi
if [ "$changed" = 1 ]; then mv "$new" "$conf"; trap - EXIT; chmod 600 "$conf"; echo "wrote $conf"; else echo "$conf is already right"; fi

if [ "$ROLE" = vm ] && command -v ufw >/dev/null 2>&1; then
  # additions only: UDP from the home address, and the database port on the tunnel interface
  ufw allow from "$HOME_IP" to any port "$WG_PORT" proto udp comment 'pipe-wg: home only' >/dev/null
  ufw allow in on "$IFACE" to any port "$DB_PORT" proto tcp comment 'pipe-wg: bridge-pg on the tunnel only' >/dev/null
  echo "ufw: UDP $WG_PORT from $HOME_IP only; TCP $DB_PORT on $IFACE only"
fi

if systemctl is-active --quiet "wg-quick@$IFACE"; then
  [ "$changed" = 0 ] || systemctl restart "wg-quick@$IFACE"
else
  systemctl enable --now "wg-quick@$IFACE" >/dev/null
fi
echo "$IFACE is up ($ROLE, $( [ "$ROLE" = vm ] && echo $VM_ADDR || echo $RED_ADDR ))"
