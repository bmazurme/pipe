#!/usr/bin/env bash
#
# Installs the monthly restore drill (R7) on your Mac — where the backup's private age key lives — as a launchd agent (run as yourself):
#
#   bash infra/backup/install-drill-mac.sh [install|uninstall|status] [main|vm|nas]
#
# The second word says WHAT is drilled (default main — the bridge database's canonical dump). Each kind is its own launchd agent with its own
# settings file and its own «last good drill» clock, and is reported to bridge under its own name, so the Dashboard says per source when it was last
# proved and Telegram says so when one has not been for 35 days:
#   main  restore-drill.sh                       the canonical dump              ~/.config/pipe/restore-drill.env
#   vm    restore-drill.sh, DRILL_SOURCE=vm      the OTHER site's dump (on red   ~/.config/pipe/restore-drill-vm.env
#                                                /srv/backups-vm/latest — the one a move will have to restore)
#   nas   vmbackup/verify-from-workstation.sh    notes and places on the NAS     ~/.config/pipe/restore-drill-nas.env
#
# launchd runs it every Monday 10:00 (and at the next wake-up if the Mac was asleep); the script does the drill only when the last good one is
# 30+ days old, and skips quietly when Docker Desktop is not running or the home network is out of reach (nothing is reported then — the
# 35-day alert on the Dashboard / in Telegram is what notices a drill that never gets to run).
#
# Settings: ~/.config/pipe/restore-drill.env (mode 600, never overwritten):
#   SOURCE_HOST (default 192.168.50.12), AGE_IDENTITY (your private key file), BRIDGE_URL, BRIDGE_API_KEY (a key with scope «boards»).
# Needs: docker (Docker Desktop), age (brew install age), ssh access to the board (pi@HOST, passwordless sudo tar — the same as verify-from-workstation.sh).
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
KIND="${2:-main}"
case "$KIND" in
  main) NAME=restore-drill; PROG="$SRC/restore-drill.sh";;
  vm)   NAME=restore-drill-vm; PROG="$SRC/restore-drill.sh";;
  nas)  NAME=restore-drill-nas; PROG="$SRC/../vmbackup/verify-from-workstation.sh";;
  *) echo "usage: $0 [install|uninstall|status] [main|vm|nas]" >&2; exit 64;;
esac
LABEL="lt.pipe.$NAME"
DIR="$HOME/.local/share/pipe-$NAME"
CONF_DIR="$HOME/.config/pipe"
CONF="$CONF_DIR/$NAME.env"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
STATE="$HOME/.local/state/pipe-$NAME"
LOG="$STATE/drill.log"

case "${1:-install}" in
  install)
    command -v docker >/dev/null || { echo "docker is required (Docker Desktop)" >&2; exit 1; }
    command -v age >/dev/null || { echo "age is required: brew install age" >&2; exit 1; }
    mkdir -p "$DIR" "$CONF_DIR" "$(dirname "$LOG")" "$(dirname "$PLIST")"
    [ -r "$PROG" ] || { echo "cannot read $PROG" >&2; exit 1; }
    RUN="$DIR/$(basename "$PROG")"
    install -m 755 "$PROG" "$RUN"
    if [ ! -f "$CONF" ]; then
      install -m 600 /dev/null "$CONF"
      {
        echo "# Settings for the '$KIND' restore drill on this Mac. Plain KEY=value lines."
        case "$KIND" in
          main) echo "SOURCE_HOST=192.168.50.12";;
          vm)   printf '%s\n' "SOURCE_HOST=192.168.50.12" "# What is restored here is the other site's dump, reported under its own name:" "SOURCE_DIR=/srv/backups-vm/latest" "DRILL_SOURCE=vm";;
          nas)  printf '%s\n' "NAS_HOST=192.168.50.216" "NAS_KEY=$HOME/.ssh/nas_ed25519";;
        esac
        printf '%s\n' "# Your private age key file (the backups are encrypted to its public half):" "AGE_IDENTITY=" "# Where to report: bridge, and a personal API key with scope «boards» (Profile → API keys):" "BRIDGE_URL=" "BRIDGE_API_KEY="
      } > "$CONF"
      echo "created $CONF — fill in AGE_IDENTITY, BRIDGE_URL, BRIDGE_API_KEY"
    fi
    cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>$RUN</string><string>--if-due</string><string>30</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>DRILL_ENV</key><string>$CONF</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/Applications/Docker.app/Contents/Resources/bin</string>
  </dict>
  <key>StartCalendarInterval</key><dict><key>Weekday</key><integer>1</integer><key>Hour</key><integer>10</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PLIST
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    echo "installed: $PLIST (Mondays 10:00). Try it now:  DRILL_ENV=$CONF bash $RUN   (log: $LOG)"
    ;;
  uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "removed the agent (settings in $CONF and the script in $DIR are kept)"
    ;;
  status)
    launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | sed -n '1,12p' || echo "not installed"
    [ -f "$STATE/last-ok" ] && echo "last good drill: $(date -r "$(cat "$STATE/last-ok")")" || echo "no good drill yet"
    ;;
  *) echo "usage: $0 [install|uninstall|status] [main|vm|nas]" >&2; exit 64;;
esac
