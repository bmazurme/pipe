#!/usr/bin/env bash
#
# Installs the weekly rehearsal of the move (rehearse.sh) on your Mac as a launchd agent (run as yourself, not root):
#
#   bash infra/failover/install-rehearse-mac.sh [install|uninstall|status]
#
# launchd runs it every Monday 10:30 (and at the next wake-up if the Mac was asleep); the script does the rehearsal only when the last fully good one is 6+ days old,
# and skips quietly when white does not answer over ssh (a laptop off the home network is not a broken failover — the Dashboard's «not rehearsed for N days» is what
# notices a rehearsal that never gets to run). It changes nothing anywhere: it only runs the dry runs of switch-to-*.sh and prepare-red.sh.
#
# Settings: ~/.config/pipe/rehearsal.env (mode 600, never overwritten):
#   BRIDGE_URL, BRIDGE_API_KEY (a personal key with scope «boards»), AGE_IDENTITY (optional: also proves red's copy of the secrets opens with your key),
#   and, only when they differ from the defaults, WHITE / RED / VM / VM_SSH_OPTS / PUBLIC_URL.
# The failover scripts it calls are NOT copied: the agent runs them from this checkout (REPO_DIR in the plist), so a script that changes is rehearsed as changed.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
LABEL=lt.pipe.rehearse
CONF_DIR="$HOME/.config/pipe"
CONF="$CONF_DIR/rehearsal.env"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
STATE="$HOME/.local/state/pipe-rehearsal"
LOG="$STATE/rehearse.log"

case "${1:-install}" in
  install)
    mkdir -p "$CONF_DIR" "$STATE" "$(dirname "$PLIST")"
    if [ ! -f "$CONF" ]; then
      install -m 600 /dev/null "$CONF"
      cat > "$CONF" <<'CONF'
# Settings for the weekly rehearsal of the move on this Mac. Plain KEY=value lines.
# Where to report: bridge, and a personal API key with scope «boards» (Profile → API keys):
BRIDGE_URL=
BRIDGE_API_KEY=
# Optional: your private age key file — then the rehearsal also checks that red's copy of the secrets opens with it:
AGE_IDENTITY=
CONF
      echo "created $CONF — fill in BRIDGE_URL and BRIDGE_API_KEY (AGE_IDENTITY is optional)"
    fi
    cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>$SRC/rehearse.sh</string><string>--if-due</string><string>6</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StartCalendarInterval</key><dict><key>Weekday</key><integer>1</integer><key>Hour</key><integer>10</integer><key>Minute</key><integer>30</integer></dict>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PLIST
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    echo "installed: $PLIST (Mondays 10:30, runs $SRC/rehearse.sh). Try it now:  bash $SRC/rehearse.sh   (log: $LOG)"
    ;;
  uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "removed the agent (settings in $CONF and the state in $STATE are kept)"
    ;;
  status)
    launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | sed -n '1,12p' || echo "not installed"
    if [ -f "$STATE/last-ok" ]; then echo "last fully good rehearsal: $(date -r "$(cat "$STATE/last-ok")")"; else echo "no fully good rehearsal yet"; fi
    [ -f "$STATE/pending.json" ] && echo "a report is waiting to be delivered: $STATE/pending.json"
    ;;
  *) echo "usage: $0 [install|uninstall|status]" >&2; exit 64;;
esac
