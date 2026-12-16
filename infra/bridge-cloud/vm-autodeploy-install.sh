#!/usr/bin/env bash
#
# Installs the release timer on the cloud VM (run as root ON the VM; cloud-autodeploy.sh drives it from a workstation). Idempotent.
#
#   - vm-autodeploy.sh into /usr/local/lib/pipe-bridge-cloud, settings in /etc/pipe-vm-autodeploy.env (mode 600, never overwritten),
#   - pipe-vm-autodeploy.timer: 2 minutes after boot, then every 5 minutes (the service is a oneshot; a pass that finds nothing new says nothing),
#   - the «Облако (VM)» tile (infra/cloudagent) is told where to look: VERSION_FILE (the commit the stack runs), a `release` entry in BACKUP_FILES (the age of «up to date» — the drift),
#     and a `bridge-cert` entry in CERT_FILES (days left of the certificate of the bridge names). Only those three lines of /etc/pipe-cloudagent.env are touched, nothing is printed
#     (the file holds the owner's key), and an entry already there is not added twice.
#   - the release REPORTS to bridge need the same key: when this VM's env has no BRIDGE_API_KEY yet, the one in /etc/pipe-cloudagent.env is copied over (never printed, the env stays 600); one already there is not touched.
# Environment (tests): PIPE_LIB, PIPE_ETC, PIPE_SYSTEMD, PIPE_STATE.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
LIB="${PIPE_LIB:-/usr/local/lib/pipe-bridge-cloud}"
ETC="${PIPE_ETC:-/etc}"
UNITS="${PIPE_SYSTEMD:-/etc/systemd/system}"
STATE="${PIPE_STATE:-/var/lib/pipe-vm-autodeploy}"
ENV="$ETC/pipe-vm-autodeploy.env"
AGENT_ENV="$ETC/pipe-cloudagent.env"

install -d -m 755 "$LIB"
install -m 755 "$SRC/vm-autodeploy.sh" "$LIB/vm-autodeploy.sh"
install -d -m 755 "$STATE"
if [ ! -f "$ENV" ]; then
  install -m 600 /dev/null "$ENV"
  cat > "$ENV" <<CONF
# Settings of the release timer on the cloud VM (infra/bridge-cloud/vm-autodeploy.sh). One KEY=value per line, no quotes (systemd EnvironmentFile).
STATE_DIR=$STATE
SOAK_MINUTES=30
VERIFY_SIGNATURES=warn
# NOTIFY_CMD=
CONF
  echo "created $ENV"
else echo "$ENV exists — left alone"; fi

cat > "$UNITS/pipe-vm-autodeploy.service" <<UNIT
[Unit]
Description=Keep the cloud VM's bridge stack on the newest stable release
Wants=network-online.target docker.service
After=network-online.target docker.service

[Service]
Type=oneshot
EnvironmentFile=$ENV
ExecStart=$LIB/vm-autodeploy.sh
Nice=10
UNIT
cat > "$UNITS/pipe-vm-autodeploy.timer" <<'UNIT'
[Unit]
Description=Release check of the cloud VM every 5 minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
UNIT

if [ -f "$AGENT_ENV" ]; then
  AGENT_ENV="$AGENT_ENV" STATE="$STATE" python3 - <<'PY'
import os, re
path, state = os.environ["AGENT_ENV"], os.environ["STATE"]
lines = open(path).read().split("\n")
def get(key):
    for i, l in enumerate(lines):
        m = re.match(r'^' + key + r'=(.*)$', l)
        if m: return i, m.group(1).strip().strip('"').strip("'")
    return None, None
def put(key, value):
    i, _ = get(key)
    row = f'{key}="{value}"' if " " in value or "=" in value else f"{key}={value}"
    if i is None:
        if lines and lines[-1] == "": lines.insert(len(lines) - 1, row)
        else: lines.append(row)
    else: lines[i] = row
def add_entry(key, name, target):
    _, cur = get(key)
    cur = cur or ""
    if target in cur.split() or any(e.endswith("=" + target) for e in cur.split()): return
    put(key, (cur + " " if cur else "") + f"{name}={target}")
put("VERSION_FILE", f"{state}/version")
add_entry("BACKUP_FILES", "release", f"{state}/last-current")
add_entry("CERT_FILES", "bridge-cert", "/etc/pipe-certs/bridge-names/fullchain.pem")
open(path, "w").write("\n".join(lines))
PY
  chmod 600 "$AGENT_ENV"
  echo "the Dashboard tile is told: VERSION_FILE, release (age), bridge-cert (days left)"
else echo "no $AGENT_ENV — the tile's settings are not touched (infra/cloudagent is not installed here)"; fi

if [ -f "$AGENT_ENV" ] && ! grep -q '^BRIDGE_API_KEY=.' "$ENV"; then
  key="$(sed -n 's/^BRIDGE_API_KEY=//p' "$AGENT_ENV" | head -1)"
  if [ -n "$key" ]; then
    printf 'BRIDGE_API_KEY=%s\n' "$key" >> "$ENV"
    echo "the release reports to bridge are on: the cloud agent's key was copied into $ENV"
  else echo "no BRIDGE_API_KEY in $AGENT_ENV — releases will not be reported to bridge until one is set in $ENV"; fi
elif grep -q '^BRIDGE_API_KEY=.' "$ENV"; then echo "the release reports to bridge are on (BRIDGE_API_KEY already in $ENV)"
else echo "no key for the release reports: set BRIDGE_API_KEY in $ENV (the owner's boards-only key) to report releases to bridge"; fi

systemctl daemon-reload
systemctl enable --now pipe-vm-autodeploy.timer >/dev/null
echo "installed: pipe-vm-autodeploy.timer (every 5 min). First pass now: sudo systemctl start pipe-vm-autodeploy.service ; state: $LIB/vm-autodeploy.sh status"
