#!/usr/bin/env bash
#
# Puts the previous agent back when a freshly self-updated one crashed on its first run. Run by systemd (pipe-boardagent-rollback.service,
# the OnFailure of the apply service) — and by hand if an update went wrong: `sudo /usr/local/lib/pipe-boardagent/rollback.sh`.
#
# It is deliberately tiny and does not depend on the agent: a broken agent cannot break the thing that restores it. It is installed by
# install.sh with the agent, and a new version of it reaches a board through the agent's self-update only after `rollback.sh --selftest` of
# that very file passed (below) — so an update never swaps the net for one nobody has tried.
#
# What it needs: STATE_DIR/agent-update.pending (the marker the update leaves until the new agent has run once successfully) and
# STATE_DIR/agent-prev/{board-agent.sh,manifest.txt} (what was installed before). Without the marker it does nothing.
set -uo pipefail

# `rollback.sh --selftest`: does a real rollback in a throwaway directory (a marker, a kept old pair, a "broken" new pair in place) and checks that the
# old pair is back, the marker is gone and an alert was called; and that without a marker nothing is touched. Changes nothing outside that directory.
if [ "${1:-}" = --selftest ]; then
  bash -n "$0" || { echo "selftest: syntax error in $0" >&2; exit 1; }
  d="$(mktemp -d)" || { echo "selftest: no temporary directory" >&2; exit 1; }
  trap 'rm -rf "${d:?}"' EXIT
  mkdir -p "$d/state/agent-prev" "$d/lib"
  echo old-agent > "$d/state/agent-prev/board-agent.sh"; echo old-manifest > "$d/state/agent-prev/manifest.txt"
  echo new-agent > "$d/lib/board-agent.sh"; echo new-manifest > "$d/lib/manifest.txt"
  STATE_DIR="$d/state" LIB="$d/lib" ALERT_CMD=true bash "$0" > /dev/null 2>&1
  [ "$(cat "$d/lib/board-agent.sh")" = new-agent ] || { echo "selftest: it changed files although no update was pending" >&2; exit 1; }
  echo "1 1" > "$d/state/agent-update.pending"
  printf '#!/bin/sh\ntouch "%s/alerted"\n' "$d" > "$d/alert.sh"; chmod +x "$d/alert.sh"
  STATE_DIR="$d/state" LIB="$d/lib" ALERT_CMD="$d/alert.sh" bash "$0" > /dev/null 2>&1 || { echo "selftest: the rollback itself failed" >&2; exit 1; }
  [ "$(cat "$d/lib/board-agent.sh")" = old-agent ] && [ "$(cat "$d/lib/manifest.txt")" = old-manifest ] || { echo "selftest: the old pair did not come back" >&2; exit 1; }
  [ ! -e "$d/state/agent-update.pending" ] || { echo "selftest: the marker is still there" >&2; exit 1; }
  [ -e "$d/alerted" ] || { echo "selftest: no alert was sent" >&2; exit 1; }
  echo "selftest ok"; exit 0
fi

STATE_DIR="${STATE_DIR:-/var/lib/pipe-boardagent}"
LIB="${LIB:-/usr/local/lib/pipe-boardagent}"

[ -f "$STATE_DIR/agent-update.pending" ] || exit 0

if [ ! -s "$STATE_DIR/agent-prev/board-agent.sh" ] || [ ! -s "$STATE_DIR/agent-prev/manifest.txt" ]; then
  echo "agent update is pending but the old agent was not kept — nothing to put back" >&2
  exit 1
fi

for file in board-agent.sh manifest.txt; do
  cp -p "$STATE_DIR/agent-prev/$file" "$LIB/$file.rollback" && mv -f "$LIB/$file.rollback" "$LIB/$file" || { echo "could not restore $file" >&2; exit 1; }
done
rm -f "$STATE_DIR/agent-update.pending"

message="🔙 Агент плат $(hostname): новая версия не заработала, вернул предыдущую (infra/boardagent/rollback.sh)

ЧТО СДЕЛАТЬ: ничего срочного — плата работает на прежней версии агента. Причину можно посмотреть: sudo journalctl -u pipe-boardagent-apply -n 40; если новая версия ломается снова — вставьте вывод в сессию Claude."
echo "$message"
if [ -n "${ALERT_CMD:-}" ]; then $ALERT_CMD "$message" || true; fi
exit 0
