#!/usr/bin/env bash
#
# Which site's database dump feeds red's CANONICAL backup directory /srv/backups — the one the Garage mirror (and so the Dashboard's «Бэкапы» tile), the NAS and the restore drill read
# (run as root ON RED; installed by vm-backup-pull-install.sh; switch-to-vm.sh calls it):
#
#   backup-follow.sh status            # who it follows now, and how old each pulled copy is
#   backup-follow.sh vm [--now]        # follow the VM (after the switch: its database is the live one)
#   backup-follow.sh white [--now]     # follow white again (after a switch back)
#
# It changes ONE thing: the SOURCE and SSH_KEY lines of /etc/pipe-backup-pull.env, the settings of the usual pull (pipe-backup-pull.timer, 03:30 Moscow). pull.sh then does what it always does:
# checksum, meta, and «not older than what is here» — so a dump that is not NEWER than the last one pulled from the other site is refused and the old copy stays (it says so). `--now` runs the pull
# straight away. The pull of the VM's dump into /srv/backups-vm (pipe-backup-vm-pull) goes on either way: it is the standing proof that the VM's dump can be fetched.
# `vm` REFUSES unless /srv/backups-vm holds a verified dump younger than MAX_AGE_HOURS (26) — following a source nobody has seen working would leave the Garage copy to go stale unnoticed. The settings of
# white's pull are kept in /etc/pipe-backup-pull.env.white the first time and are what `white` restores.
#
# Environment (tests): PIPE_ETC (/etc), SYSTEMCTL (systemctl), CANON_DIR (/srv/backups), VM_DIR (/srv/backups-vm), MAX_AGE_HOURS.
set -euo pipefail

ETC="${PIPE_ETC:-/etc}"
SYSTEMCTL="${SYSTEMCTL:-systemctl}"
CANON_DIR="${CANON_DIR:-/srv/backups}"
VM_DIR="${VM_DIR:-/srv/backups-vm}"
MAX_AGE_HOURS="${MAX_AGE_HOURS:-26}"
CANON_ENV="$ETC/pipe-backup-pull.env"
VM_ENV="$ETC/pipe-backup-vm-pull.env"
WHITE_ENV="$ETC/pipe-backup-pull.env.white"
MODE="${1:-}"; NOW=0; [ "${2:-}" = --now ] && NOW=1
case "$MODE" in status|vm|white) ;; *) sed -n '3,9p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2;; esac
[ "$(id -u)" = 0 ] || [ -n "${PG_ALLOW_NONROOT:-}" ] || { echo "run as root (sudo)" >&2; exit 1; }

val() { sed -n "s/^$2=//p" "$1" 2>/dev/null | head -1; }
age_h() { # dir → hours since its last-success, or «none»
  if [ -f "$1/last-success" ]; then echo $(( ( $(date +%s) - $(cat "$1/last-success") ) / 3600 )); else echo none; fi
}
follows() { # → vm | white | unknown, by the host in SOURCE
  local s; s="$(val "$CANON_ENV" SOURCE)"; local v; v="$(val "$VM_ENV" SOURCE)"
  if [ -n "$s" ] && [ -n "$v" ] && [ "${s%%:*}" = "${v%%:*}" ]; then echo vm
  elif [ -f "$WHITE_ENV" ] && [ -n "$s" ] && [ "$s" = "$(val "$WHITE_ENV" SOURCE)" ]; then echo white
  elif [ -n "$s" ] && [ ! -f "$WHITE_ENV" ]; then echo white   # never switched: the install-pull default
  else echo unknown; fi
}
setkey() { # file key value (a shell builtin writes it)
  local tmp; tmp="$(mktemp "$(dirname "$1")/.follow.XXXXXX")"
  { grep -v "^$2=" "$1" || true; } > "$tmp"; printf '%s=%s\n' "$2" "$3" >> "$tmp"; chmod 600 "$tmp"; mv "$tmp" "$1"
}
pull_now() {
  echo "== pulling now"
  if "$SYSTEMCTL" start pipe-backup-pull.service; then echo "pulled: $(grep '^CREATED=' "$CANON_DIR/latest/meta.env" 2>/dev/null | cut -d= -f2)"
  else echo "the pull FAILED (journalctl -u pipe-backup-pull.service) — the previous copy in $CANON_DIR is unchanged. «older than the one here» means the source dump is not newer than the last one from the other site: take a fresh dump there first" >&2; return 1; fi
}

case "$MODE" in
  status)
    echo "the canonical copy ($CANON_DIR) follows: $(follows)   [SOURCE=$(val "$CANON_ENV" SOURCE)]"
    echo "  /srv/backups   last good dump: $(age_h "$CANON_DIR") h old"
    echo "  /srv/backups-vm (the VM's, pulled on its own): $(age_h "$VM_DIR") h old"
    ;;
  vm)
    [ -f "$CANON_ENV" ] || { echo "REFUSED: no $CANON_ENV — the usual pull is not installed here" >&2; exit 1; }
    [ -f "$VM_ENV" ] || { echo "REFUSED: no $VM_ENV — vm-backup-pull-install.sh has not been run here" >&2; exit 1; }
    a="$(age_h "$VM_DIR")"
    { [ "$a" != none ] && [ "$a" -le "$MAX_AGE_HOURS" ]; } || { echo "REFUSED: the VM's dump in $VM_DIR is not fresh (${a} h; limit ${MAX_AGE_HOURS} h) — nothing has been seen working on that source. Run the VM's dump and pull first (cloud-backup.sh now)" >&2; exit 1; }
    [ "$(follows)" = vm ] && { echo "already following the VM"; [ "$NOW" = 0 ] || pull_now; exit $?; }
    [ -f "$WHITE_ENV" ] || { cp -p "$CANON_ENV" "$WHITE_ENV"; echo "white's pull settings are kept in $WHITE_ENV"; }
    setkey "$CANON_ENV" SOURCE "$(val "$VM_ENV" SOURCE)"
    setkey "$CANON_ENV" SSH_KEY "$(val "$VM_ENV" SSH_KEY)"
    echo "now following the VM: SOURCE=$(val "$CANON_ENV" SOURCE)"
    [ "$NOW" = 0 ] || pull_now
    ;;
  white)
    [ -f "$WHITE_ENV" ] || { echo "REFUSED: no $WHITE_ENV — the canonical pull never followed the VM here, or its settings were lost" >&2; exit 1; }
    setkey "$CANON_ENV" SOURCE "$(val "$WHITE_ENV" SOURCE)"
    setkey "$CANON_ENV" SSH_KEY "$(val "$WHITE_ENV" SSH_KEY)"
    echo "now following white again: SOURCE=$(val "$CANON_ENV" SOURCE)"
    [ "$NOW" = 0 ] || pull_now
    ;;
esac
