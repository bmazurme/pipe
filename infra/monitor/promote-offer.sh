#!/usr/bin/env bash
#
# Stage B of «the cloud VM is gone, the home takes the lead» (CLOUD-FIRST-PLAN D7: A → B → C): the watch on blue OFFERS the switch and runs it once
# YOU say yes — no workstation, no age key. Called by primary-watch.sh every minute while the VM leads:
#
#   promote-offer.sh 1       the VM does not answer at all, and that has been confirmed (primary-watch's 3 bad minutes)
#   promote-offer.sh 0       the VM answers again (even if sick) — an open offer is withdrawn, and said so
#   promote-offer.sh reset   the home leads — forget everything, silently
#
# 1. No open offer: `promote-pi.sh --dry-run` (SECRETS_FROM=white) must pass — the VM silent on every path (public name, tunnel handshake, its ssh server),
#    the replica no older than the plan's 15 minutes, red and white ready. Then ONE urgent message: «switch? reply PROMOTE-PI». A refusal is said once per outage
#    (with promote-pi's reasons) and re-checked every REFUSED_RECHECK seconds, not every minute.
# 2. An open offer (OFFER_TTL, 60 min; offered again after that if the VM is still gone): the word PROMOTE-PI, sent AFTER the offer, from either of two channels —
#    a pool, so a dead home VPN (Telegram is blocked from here) does not take the confirmation with it:
#      - Telegram: a message in the bot's chat with you (getUpdates through the home vpn-client; updates are read, never acknowledged — a bridge that comes back still gets them).
#        Only a private chat counts, or a sender whose id is OWNER_TELEGRAM_ID;
#      - GitHub: a comment on any issue of GITHUB_REPO by OWNER_GITHUB (public API, no token; at most every GITHUB_EVERY seconds — 60 requests/hour is the anonymous limit).
# 3. Confirmed: promote-pi.sh runs for real (SECRETS_FROM=white PROMOTE_CONFIRMED=PROMOTE-PI) — it repeats every check first, so a VM that came back meanwhile is not
#    promoted over. ONE attempt per outage: a failure is reported with the log's tail and the command to finish by hand; nothing is retried automatically.
#
# Settings: /etc/pipe-promote-offer.env (OWNER_GITHUB, GITHUB_REPO, OWNER_TELEGRAM_ID, NTFY_URL — a secret topic on ntfy.sh, CONFIRM_URL — the issue to comment on, OFFER_TTL, WHITE, RED …), bot settings from /etc/pipe-notify.env.
# Every message (the offer, its withdrawal, the start, the result) also goes to NTFY_URL when set: Telegram from the home depends on one VPN link and, as a second way, on the VM's own bridge.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# run by a systemd service: no HOME (promote-pi.sh needs one, and so does ssh)
HOME="${HOME:-$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6 || true)}"; HOME="${HOME:-/root}"; export HOME
CONF="${PROMOTE_OFFER_ENV:-/etc/pipe-promote-offer.env}"
# shellcheck disable=SC1090
[ -r "$CONF" ] && { set -a; . "$CONF"; set +a; }

OFFER_DIR="${OFFER_DIR:-${STATE_DIR:-/var/lib/pipe-monitor}/promote-offer}"
OFFER_TTL="${OFFER_TTL:-3600}"
REFUSED_RECHECK="${REFUSED_RECHECK:-60}"
GITHUB_EVERY="${GITHUB_EVERY:-120}"
GITHUB_REPO="${GITHUB_REPO:-bmazurme/pipe}"
OWNER_GITHUB="${OWNER_GITHUB:-}"
OWNER_TELEGRAM_ID="${OWNER_TELEGRAM_ID:-}"
NTFY_URL="${NTFY_URL:-}"
CONFIRM_URL="${CONFIRM_URL:-}"
PROMOTE_CMD="${PROMOTE_CMD:-$HERE/promote-pi.sh}"
PROMOTE_TIMEOUT="${PROMOTE_TIMEOUT:-2400}"
NOTIFY_CMD="${NOTIFY_CMD:-/usr/local/bin/notify-telegram}"
NOTIFY_ENV="${NOTIFY_ENV_FILE:-/etc/pipe-notify.env}"
TG_NETWORK="${NOTIFY_NETWORK:-telegram-proxy-net}"
TG_PROXY="${NOTIFY_PROXY:-http://vpn-client:1080}"
TG_IMAGE="${NOTIFY_CURL_IMAGE:-curlimages/curl:8.10.1}"
WORD=PROMOTE-PI

OFFER="$OFFER_DIR/offer"; ATTEMPTED="$OFFER_DIR/attempted"; REFUSED="$OFFER_DIR/refused"; GH_LAST="$OFFER_DIR/github-last"
now="$(date +%s)"

# One urgent message through EVERY channel that is set up — a pool, since the home path to Telegram is a single VPN link and the second one goes through the very bridge this is about:
# Telegram (direct, then through bridge) and ntfy (a push to the phone that needs neither the home VPN nor the VM). The ntfy topic is a secret: it goes to curl on stdin, never a command line.
ntfy() {
  [ -n "$NTFY_URL" ] || return 1
  local args=(-fsS -m 20 -K - -H "Title: Переключение лидера на дом" -H "Priority: urgent" -H "Tags: rotating_light")
  [ -z "$CONFIRM_URL" ] || args+=(-H "Click: $CONFIRM_URL")
  printf 'url = "%s"\n' "$NTFY_URL" | curl "${args[@]}" -d "$1" >/dev/null 2>&1
}
say() {
  if [ -x "$NOTIFY_CMD" ]; then NOTIFY_URGENT=1 "$NOTIFY_CMD" "$1" || true; else echo "ALERT: $1" >&2; fi
  ntfy "$1" || { [ -z "$NTFY_URL" ] || echo "promote-offer: ntfy did not take the message" >&2; }
}

# Prints who confirmed («Telegram 12:34 UTC») when a private message PROMOTE-PI arrived after $1 (unix time).
telegram_confirmed() {
  [ -r "$NOTIFY_ENV" ] || return 1
  local token chat out
  # shellcheck disable=SC1090
  token="$(set -a; . "$NOTIFY_ENV" >/dev/null 2>&1; printf '%s' "${TELEGRAM_BOT_TOKEN:-}")"
  # shellcheck disable=SC1090
  chat="$(set -a; . "$NOTIFY_ENV" >/dev/null 2>&1; printf '%s' "${TELEGRAM_CHAT_ID:-}")"
  [ -n "$token" ] && [ -n "$chat" ] || return 1
  out="$(TELEGRAM_BOT_TOKEN="$token" docker run --rm --network "$TG_NETWORK" -e TELEGRAM_BOT_TOKEN -e TG_PROXY="$TG_PROXY" --entrypoint sh "$TG_IMAGE" -c \
    'curl -sS -m 20 -x "$TG_PROXY" "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getUpdates?timeout=0&limit=100"' 2>/dev/null)" || return 1
  printf '%s' "$out" | SINCE="$1" CHAT="$chat" OWNER="$OWNER_TELEGRAM_ID" WORD="$WORD" python3 -c '
import json, os, sys, time
try:
    updates = json.load(sys.stdin).get("result") or []
except ValueError:
    sys.exit(1)
since, chat, owner, word = int(os.environ["SINCE"]), os.environ["CHAT"], os.environ["OWNER"], os.environ["WORD"]
for u in updates:
    m = u.get("message") or {}
    c, sender = m.get("chat") or {}, m.get("from") or {}
    if str(c.get("id")) != chat or int(m.get("date", 0)) < since:
        continue
    if not ((owner and str(sender.get("id")) == owner) or (not owner and c.get("type") == "private")):
        continue
    if (m.get("text") or "").strip().upper().split()[:1] == [word]:
        print("Telegram " + time.strftime("%H:%M UTC", time.gmtime(m["date"])))
        sys.exit(0)
sys.exit(1)'
}

# Prints who confirmed («GitHub bmazurme 12:34 UTC <url>») when OWNER_GITHUB commented PROMOTE-PI on any issue after $1.
github_confirmed() {
  [ -n "$OWNER_GITHUB" ] || return 1
  local last since out
  last="$(cat "$GH_LAST" 2>/dev/null || echo 0)"
  [ $((now - last)) -ge "$GITHUB_EVERY" ] || return 1
  echo "$now" > "$GH_LAST"
  since="$(python3 -c 'import sys, time; print(time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(int(sys.argv[1]))))' "$1")"
  out="$(curl -fsS -m 15 -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/$GITHUB_REPO/issues/comments?since=$since&per_page=100")" || return 1
  printf '%s' "$out" | SINCE="$1" OWNER="$OWNER_GITHUB" WORD="$WORD" python3 -c '
import calendar, json, os, sys, time
try:
    comments = json.load(sys.stdin)
except ValueError:
    sys.exit(1)
since, owner, word = int(os.environ["SINCE"]), os.environ["OWNER"].lower(), os.environ["WORD"]
for c in comments if isinstance(comments, list) else []:
    if ((c.get("user") or {}).get("login") or "").lower() != owner:
        continue
    created = calendar.timegm(time.strptime(c.get("created_at", "1970-01-01T00:00:00Z"), "%Y-%m-%dT%H:%M:%SZ"))
    if created < since:
        continue
    if (c.get("body") or "").strip().upper().split()[:1] == [word]:
        print("GitHub %s %s %s" % (c["user"]["login"], time.strftime("%H:%M UTC", time.gmtime(created)), c.get("html_url", "")))
        sys.exit(0)
sys.exit(1)'
}

mode="${1:-}"
case "$mode" in 0|1|reset) ;; *) echo "usage: $0 0|1|reset" >&2; exit 2;; esac
mkdir -p "$OFFER_DIR"

if [ "$mode" = reset ]; then rm -f "$OFFER" "$ATTEMPTED" "$REFUSED" "$GH_LAST"; exit 0; fi
if [ "$mode" = 0 ]; then
  [ -f "$OFFER" ] && say "✅ VM снова отвечает — предложение переключить лидера на дом снято, ничего не менялось.

ЧТО СДЕЛАТЬ: ничего. Отвечать PROMOTE-PI теперь не нужно (если уже ответили — переключение всё равно не начнётся: все проверки повторяются, VM жива)."
  rm -f "$OFFER" "$ATTEMPTED" "$REFUSED" "$GH_LAST"
  exit 0
fi

if [ -f "$ATTEMPTED" ]; then echo "already attempted in this outage ($(cat "$ATTEMPTED")) — nothing more is done automatically"; exit 0; fi

# --- an open offer: is there a yes?
if [ -f "$OFFER" ]; then
  read -r since < "$OFFER"
  if [ $((now - since)) -lt "$OFFER_TTL" ]; then
    by="$(telegram_confirmed "$since")" || by="$(github_confirmed "$since")" || by=""
    if [ -z "$by" ]; then echo "offer open since $since, no confirmation yet"; exit 0; fi
    printf '%s\n' "$by" > "$ATTEMPTED"; rm -f "$OFFER"
    say "▶️ Переключение лидера на дом подтверждено ($by). Начинаю: все проверки заново → забор VM → секреты с white на red → promote на red → DNS. Займёт 3–15 минут.

ЧТО СДЕЛАТЬ: ничего, дождитесь следующего сообщения («Дом стал лидером» или «остановилось»). Сайт на это время может быть недоступен."
    log="$OFFER_DIR/promote-$(date -u +%Y%m%dT%H%M%SZ).log"
    SECRETS_FROM=white PROMOTE_CONFIRMED="$WORD" PROMOTE_CONFIRMED_BY="$by" timeout "$PROMOTE_TIMEOUT" "$PROMOTE_CMD" > "$log" 2>&1 < /dev/null
    rc=$?
    if [ "$rc" = 0 ]; then
      say "✅ Дом стал лидером: $(grep -m1 'DONE' "$log")"$'\n\n'"ЧТО СДЕЛАТЬ:"$'\n'"1. Через ~10 минут (DNS доходит до всех резолверов) откройте https://bridge.ntlstl.dev и войдите — страница должна открыться с домашнего адреса."$'\n'"2. VM НЕ запускайте и не поднимайте на ней bridge_backend: её база устарела."$'\n'"3. Когда VM снова будет доступна — вернуть её в строй: infra/failover/failback-vm.sh (она станет резервом дома); вернуть лидерство ей: затем switch-to-vm.sh. Оба спросят у вас слово подтверждения."
    else
      say "❌ Переключение на дом остановилось (код $rc), повторять само не буду. Последние строки:"$'\n'"$(tail -n 8 "$log")"$'\n\n'"ЧТО СДЕЛАТЬ (сайт может быть недоступен, действуйте):"$'\n'"1. Прочитайте причину выше; полный журнал: ssh pi@$(hostname), sudo less $log"$'\n'"2. Если причину можно устранить — продолжить с места остановки (повторный запуск безопасен) на $(hostname): sudo env HOME=/root SECRETS_FROM=white PROMOTE_CONFIRMED=PROMOTE-PI /usr/local/lib/pipe-monitor/promote-pi.sh"$'\n'"3. Либо с Mac: AGE_IDENTITY=<ваш ключ age> infra/failover/promote-pi.sh (продолжит с места остановки)."$'\n'"4. Не получается — откройте сессию Claude и вставьте это сообщение."
    fi
    exit 0
  fi
  rm -f "$OFFER"
fi

# --- no open offer: may the switch be offered at all?
if [ -f "$REFUSED" ] && [ $((now - $(cat "$REFUSED" 2>/dev/null || echo 0))) -lt "$REFUSED_RECHECK" ]; then echo "refused recently — re-checked later"; exit 0; fi
out="$(SECRETS_FROM=white "$PROMOTE_CMD" --dry-run 2>&1 < /dev/null)"; rc=$?
if [ "$rc" != 0 ]; then
  reasons="$(printf '%s\n' "$out" | grep -E 'REFUSED|^  - |: line [0-9]+:|rror' | head -8)"
  [ -n "$reasons" ] || reasons="$(printf '%s\n' "$out" | tail -n 3)"
  # every refusal is in the journal (the drill: the first three were unexplained), the message goes out once per outage
  echo "refused (promote-pi.sh exit $rc): $(printf '%s' "$reasons" | tr '\n' ' ')"
  [ -f "$REFUSED" ] || say "ℹ️ Переключение лидера на дом НЕ предлагаю — проверки promote-pi.sh отказали:"$'\n'"$reasons"$'\n\n'"ЧТО СДЕЛАТЬ: если VM работает или вы выключили её сами — ничего. Если VM действительно мертва, а причина выше выглядит неверной или это ошибка скрипта — проверка повторяется каждую минуту; увидеть её самому: на $(hostname) sudo env HOME=/root SECRETS_FROM=white /usr/local/lib/pipe-monitor/promote-pi.sh --dry-run; не получается — откройте сессию Claude и вставьте это сообщение."
  echo "$now" > "$REFUSED"
  exit 0
fi
rm -f "$REFUSED"
echo "$now" > "$OFFER"
epoch="$(printf '%s\n' "$out" | sed -n 's/.*the new term will be \([0-9][0-9]*\).*/\1/p' | head -1)"
lag="$(printf '%s\n' "$out" | sed -n 's/.*last replayed transaction is \([0-9n/a]*\)s old.*/\1/p' | head -1)"
how="ответьте боту в этом чате одним сообщением: $WORD"
if [ -n "$OWNER_GITHUB" ]; then
  how="$how — или, если Telegram не доходит, комментарием $WORD от $OWNER_GITHUB в любой issue $GITHUB_REPO"
  [ -z "$CONFIRM_URL" ] || how="$how (удобно здесь: $CONFIRM_URL)"
fi
say "🟠 Предлагаю переключить лидера на дом (эпоха ${epoch:-?}): облачная VM не отвечает ни по одному пути (публичное имя, туннель, ssh). Реплика на red отстаёт на ${lag:-?} с.

ЧТО СДЕЛАТЬ
• Переключить на дом: $how.
• НЕ переключать (VM выключена вами или это плановая работа): ничего не отвечайте — предложение само погаснет через $((OFFER_TTL / 60)) мин, ничего не изменится.
Перед действием все проверки повторятся: если VM оживёт, переключения не будет. Переключение занимает около 3 минут, DNS доходит до всех до 10 минут."
echo "offered (epoch ${epoch:-?})"
