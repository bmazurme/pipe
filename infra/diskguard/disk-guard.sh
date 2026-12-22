#!/usr/bin/env bash
#
# Keeps the root filesystem from filling up. Run by pipe-diskguard.timer (hourly) on the cloud VM and on any board.
#
#   used < WARN_PCT (80)     nothing to do, silent.
#   used >= WARN_PCT         tier 1: unused Docker images older than KEEP_IMAGE_HOURS (48), old build cache, the journal down to JOURNAL_MAX, the apt cache.
#   still >= CRIT_PCT (90)   tier 2: the same, but images older than KEEP_IMAGE_HOURS_TIGHT (6).
#   still >= WARN_PCT        tells you (ALERT_CMD), with what to do; repeats every REPEAT_HOURS (6) while it lasts.
#   back under WARN_PCT      says so once, after it had told you about a problem.
#
# What it never touches: Docker volumes (that is the data), containers, any image a container — even a stopped one — still uses, the
# swap file, anything outside Docker's own cache, the journal and apt. Everything it removes is re-creatable: an image is pulled again
# from the registry the next time a release needs it. Routine cleaning is silent (it goes to the journal); a message means it was
# needed at tier 2, or it was not enough.
#
# Settings (environment, normally /etc/pipe-diskguard.env): WARN_PCT, CRIT_PCT, KEEP_IMAGE_HOURS, KEEP_IMAGE_HOURS_TIGHT, JOURNAL_MAX,
# REPEAT_HOURS, STATE_DIR, ALERT_CMD (a command that takes the text as its one argument, e.g. /usr/local/bin/notify-telegram), DRY_RUN=1
# (say what it would do, change nothing). A failed step never fails the run: the next hour tries again.
set -uo pipefail

WARN_PCT="${WARN_PCT:-80}"
CRIT_PCT="${CRIT_PCT:-90}"
KEEP_IMAGE_HOURS="${KEEP_IMAGE_HOURS:-48}"
KEEP_IMAGE_HOURS_TIGHT="${KEEP_IMAGE_HOURS_TIGHT:-6}"
JOURNAL_MAX="${JOURNAL_MAX:-300M}"
REPEAT_HOURS="${REPEAT_HOURS:-6}"
STATE_DIR="${STATE_DIR:-/var/lib/pipe-diskguard}"
ALERT_CMD="${ALERT_CMD:-}"
DRY_RUN="${DRY_RUN:-0}"
ME="$(hostname)"

log() { echo "[$(date +%T)] diskguard: $*"; }
used_pct() { df --output=pcent / 2>/dev/null | tail -1 | tr -dc '0-9'; }
free_mb() { df -Pm / 2>/dev/null | awk 'NR == 2 { print $4 }'; }
alert() { [ -n "$ALERT_CMD" ] && $ALERT_CMD "$1" >/dev/null 2>&1; return 0; }
# one cleaning step: logged, skipped under DRY_RUN, never fatal
step() {
  local what="$1"; shift
  if [ "$DRY_RUN" = 1 ]; then log "would: $what"; return 0; fi
  log "$what"
  "$@" 2>&1 | tail -2 | sed 's/^/    /'
  return 0
}

clean_tier() {
  local hours="$1"
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    step "docker image prune (unused, older than ${hours}h)" docker image prune -a -f --filter "until=${hours}h"
    step "docker builder prune (older than ${hours}h)" docker builder prune -f --filter "until=${hours}h"
  else
    log "docker does not answer — images are left alone"
  fi
  if command -v journalctl >/dev/null 2>&1; then step "journal vacuum to ${JOURNAL_MAX}" journalctl --vacuum-size="$JOURNAL_MAX"; fi
  if command -v apt-get >/dev/null 2>&1; then step "apt clean" apt-get clean; fi
}

mkdir -p "$STATE_DIR" 2>/dev/null || true
marker="$STATE_DIR/alerted"

before="$(used_pct)"; before="${before:-0}"
if [ "$before" -lt "$WARN_PCT" ]; then
  if [ -f "$marker" ] && [ "$DRY_RUN" != 1 ]; then
    rm -f "$marker"
    alert "✅ $ME: диск снова в норме — занято ${before}% (порог ${WARN_PCT}%)."$'\n\n'"ЧТО СДЕЛАТЬ: ничего."
  fi
  exit 0
fi

log "disk ${before}% (warn ${WARN_PCT}%, critical ${CRIT_PCT}%), free $(free_mb) MB — cleaning"
free_before="$(free_mb)"
clean_tier "$KEEP_IMAGE_HOURS"
after="$(used_pct)"; after="${after:-$before}"
tight=0
if [ "$after" -ge "$CRIT_PCT" ]; then
  tight=1
  log "still ${after}% — tighter: images older than ${KEEP_IMAGE_HOURS_TIGHT}h"
  clean_tier "$KEEP_IMAGE_HOURS_TIGHT"
  after="$(used_pct)"; after="${after:-$before}"
fi
log "disk ${before}% -> ${after}%, free ${free_before} -> $(free_mb) MB"
[ "$DRY_RUN" = 1 ] && exit 0

if [ "$after" -ge "$WARN_PCT" ]; then
  # not enough — say so, but not every hour
  if [ -f "$marker" ] && [ -n "$(find "$marker" -mmin "-$((REPEAT_HOURS * 60))" 2>/dev/null)" ]; then exit 0; fi
  : > "$marker"
  alert "💾 $ME: диск заполнен на ${after}% (порог ${WARN_PCT}%), автоочистка не помогла: образы, кэш сборки, журнал и кэш apt уже убраны (было ${before}%)."$'\n\n'"ЧТО СДЕЛАТЬ:"$'\n'"1. Посмотреть, что занимает место: ssh $ME, затем sudo docker system df и sudo du -xh --max-depth=1 /var/lib/docker /var/log /srv 2>/dev/null | sort -rh | head"$'\n'"2. Тома Docker и данные скрипт не трогает намеренно — большой том решается вручную (старые дампы, логи приложения, неиспользуемые тома: sudo docker volume ls)."$'\n'"3. Срочно освободить ещё: sudo docker image prune -a -f --filter until=1h"$'\n'"4. Если место кончилось по размеру диска — увеличить диск у провайдера и расширить файловую систему (growpart, resize2fs)."
  exit 0
fi

if [ "$tight" = 1 ]; then
  : > "$marker"
  alert "🧹 $ME: диск был заполнен на ${before}%, автоочистка довела до ${after}% (убрала неиспользуемые образы старше ${KEEP_IMAGE_HOURS_TIGHT} ч, кэш сборки и старый журнал)."$'\n\n'"ЧТО СДЕЛАТЬ: ничего. Образы скачаются заново из реестра, если понадобятся. Если это повторяется каждый день — диск мал для стека, стоит увеличить."
fi
exit 0
