#!/usr/bin/env bash
#
# Watches the board that holds the bridge stack (the node labelled bridge-primary — white, or red after a failover) from ANOTHER board.
# Run by pipe-primary-watch.timer every minute on blue (a manager that carries no load and is not the primary, not the replica).
#
# After CONFIRM_RUNS (3) bad minutes in a row it sends Telegram: what it saw (host down or only the service), how old the replica is,
# and the exact command to switch over — it does NOT switch by itself: that needs your age key and your typed word (docs/ha-dr-plan.md §8). The one exception is
# stage B while the VM leads (promote-offer.sh, installed with --offer-promote): it OFFERS the switch to the home and runs it after your PROMOTE-PI in Telegram or on GitHub.
# Repeats every 30 min while it lasts, says so when the primary is back.
#
# When the VM leads (infra/failover/switch-to-vm.sh labels white's node `leader-site=vm` and stops its backend) the home board is a STANDBY: its API is down on purpose, and judging it would
# call a planned state «the primary is dead» and advise failover.sh next to a live leader. Then this watches the LEADER instead — the VM, from the home, through its own address over the real
# certificate (`--resolve`): the API must say the database is healthy AND /health/leader must say 200. After 3 bad minutes the advice is promote-pi.sh (which itself refuses while the VM answers on any path).
#
# Both alerts («the leader / the primary does not answer» and its «answers again») are URGENT: they go out through the notifier's quiet hours
# (23:00–08:00), not into the morning digest — the one thing worth waking up for.
#
# It refuses to judge when IT is the one cut off: if this board cannot reach the gateway or any other board, nothing is said about the primary.
#
# Environment: PRIMARY_FALLBACK (192.168.50.11, used when the Swarm cannot say who is primary), GATEWAY (192.168.50.1),
#              PEERS (other boards to prove this board's own network: "192.168.50.12 192.168.50.14"), REPLICA_HOST (192.168.50.12),
#              HEALTH_PORT (3300), SSH_USER (pi), VM_IP (89.169.132.49), API_HOST (api.bridge.ntlstl.dev), VM_REPLICA_FILTER (bridgevm_standby).
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CONFIRM_RUNS="${CONFIRM_RUNS:-3}"
REPEAT_SECONDS="${REPEAT_SECONDS:-1800}"
# shellcheck source=monitor-lib.sh
. "$HERE/monitor-lib.sh"

PRIMARY_FALLBACK="${PRIMARY_FALLBACK:-192.168.50.11}"
GATEWAY="${GATEWAY:-192.168.50.1}"
PEERS="${PEERS:-192.168.50.12 192.168.50.14}"
REPLICA_HOST="${REPLICA_HOST:-192.168.50.12}"
HEALTH_PORT="${HEALTH_PORT:-3300}"
SSH_USER="${SSH_USER:-pi}"
VM_IP="${VM_IP:-89.169.132.49}"
API_HOST="${API_HOST:-api.bridge.ntlstl.dev}"
VM_REPLICA_FILTER="${VM_REPLICA_FILTER:-bridgevm_standby}"
ME="$(hostname)"

up() { ping -c 1 -W 2 "$1" >/dev/null 2>&1; }
# install.sh --offer-promote puts both next to this script; without them the watch only tells.
offer_installed() { [ -x "$HERE/promote-offer.sh" ] && [ -x "$HERE/promote-pi.sh" ]; }

# 1. who is the primary? (the label is the truth; the fallback only when the Swarm cannot answer)
primary_ip="$PRIMARY_FALLBACK"; primary_name="$PRIMARY_FALLBACK"; failed_over=0; leader_site=""
for node in $(docker node ls -q 2>/dev/null); do
  if [ -n "$(docker node inspect "$node" --format '{{index .Spec.Labels "bridge-primary"}}' 2>/dev/null)" ]; then
    primary_name="$(docker node inspect "$node" --format '{{.Description.Hostname}}' 2>/dev/null)"
    primary_ip="$(docker node inspect "$node" --format '{{.Status.Addr}}' 2>/dev/null)"
    [ -n "$(docker node inspect "$node" --format '{{index .Spec.Labels "failover"}}' 2>/dev/null)" ] && failed_over=1
    leader_site="$(docker node inspect "$node" --format '{{index .Spec.Labels "leader-site"}}' 2>/dev/null || true)"
    break
  fi
done

# 2. is THIS board connected? Otherwise stay silent.
reach=0
up "$GATEWAY" && reach=1
for peer in $PEERS; do [ "$peer" != "$primary_ip" ] && up "$peer" && reach=1; done
if [ "$reach" = 0 ]; then
  echo "this board ($ME) cannot reach the gateway or any other board — not judging $primary_name"
  exit 0
fi

# 3a. the VM leads: the home board is a standby on purpose — watch the leader (the VM) instead of the board
if [ -n "$leader_site" ] && [ "$leader_site" != pi ]; then
  transition "primary" 0 "" "ℹ️ Лидер сейчас $leader_site, плата $primary_name — запасная: слежение за ней как за основной закончено."$'\n\n'"ЧТО СДЕЛАТЬ: ничего. Теперь следим за лидером ($leader_site); если он перестанет отвечать, придёт отдельное сообщение."
  vm_health="$(curl -fsS -m 8 --resolve "$API_HOST:443:$VM_IP" "https://$API_HOST/api/v1/health" 2>/dev/null || true)"
  vm_leader="$(curl -s -o /dev/null -w '%{http_code}' -m 8 --resolve "$API_HOST:443:$VM_IP" "https://$API_HOST/api/v1/health/leader" 2>/dev/null || true)"
  bad=1; case "$vm_health" in *'"database":true'*) [ "$vm_leader" = 200 ] && bad=0;; esac
  if [ "$bad" = 1 ]; then
    case "$vm_health" in
      *'"database":true'*) what="отвечает, но не считает себя лидером (/health/leader: ${vm_leader:-нет ответа}) — сейчас НЕ ЛИДЕР НИ ОДИН САЙТ (дом остановлен меткой leader-site=$leader_site)";;
      '') what="облачная VM не отвечает (ни API, ни ${vm_leader:-/health/leader})";;
      *) what="API на VM отвечает, но база не здорова";;
    esac
    lag=""
    seconds="$(ssh -o BatchMode=yes -o ConnectTimeout=5 "$SSH_USER@$REPLICA_HOST" 'c=$(docker ps --filter name='"$VM_REPLICA_FILTER"' -q | head -1); [ -n "$c" ] && docker exec "$c" psql -U bridge -Atc "select round(extract(epoch from now()-pg_last_xact_replay_timestamp()))" postgres' 2>/dev/null || true)"
    [ -n "$seconds" ] && lag=" Реплика БД VM на red: последняя применённая транзакция ${seconds} с назад."
    advice=$'ЧТО СДЕЛАТЬ:\n1. Сначала убедитесь, что VM не выключена случайно или вами: консоль облака или ssh на '"$VM_IP"$'.\n2. Если пришло отдельное сообщение «предложение переключить на дом» — достаточно ответить в нём PROMOTE-PI, остальное сделается само.\n3. Иначе, если VM действительно недоступна, с вашей машины:\n  AGE_IDENTITY=<ваш ключ age> infra/failover/promote-pi.sh --dry-run\nпотом то же без --dry-run и слово PROMOTE-PI. Скрипт откажется, пока VM отвечает по любому из путей (имя, туннель, ssh).\n4. Если VM жива, а нужен просто возврат домой: infra/failover/switch-to-pi.sh check.'
    problem="🔴 Лидер — облачная VM ($VM_IP): $what — уже ${CONFIRM_RUNS} проверки подряд (наблюдает $ME).${lag}"$'\n'"$advice"
  else
    problem=""
  fi
  transition "vm-leader" "$bad" "$problem" "✅ Облачная VM снова лидер и отвечает, база здорова."$'\n\n'"ЧТО СДЕЛАТЬ: ничего. Если вы начинали переключение на дом вручную (promote-pi.sh) — остановитесь: VM отвечает, скрипт всё равно откажется." urgent
  # stage B (installed with --offer-promote): a VM silent on the API, confirmed by the alert above, is offered to be replaced by the home; one that answers at all withdraws the offer
  if offer_installed; then
    runs=0; read -r runs _ < "$STATE_DIR/vm-leader" 2>/dev/null || true
    if [ "$bad" = 1 ] && [ -z "$vm_health" ]; then
      [ "${runs:-0}" -ge "$CONFIRM_RUNS" ] && "$HERE/promote-offer.sh" 1
    else
      "$HERE/promote-offer.sh" 0
    fi
  fi
  [ "$bad" = 0 ] && echo "ok: the VM ($VM_IP) leads and is healthy" || echo "bad: the VM ($VM_IP) leads but is not healthy"
  exit 0
fi
# the home leads (or no label): whatever was said about the VM as the leader is over
transition "vm-leader" 0 "" "ℹ️ Лидером снова стал дом: слежение за VM как за лидером закончено."$'\n\n'"ЧТО СДЕЛАТЬ: ничего. Когда VM снова будет доступна — вернуть её резервом дома: infra/failover/failback-vm.sh (спросит слово FAILBACK-VM)."
offer_installed && "$HERE/promote-offer.sh" reset

# 3. the primary: the API must say the database is healthy
health="$(curl -fsS -m 6 "http://$primary_ip:$HEALTH_PORT/api/v1/health" 2>/dev/null || true)"
bad=1; case "$health" in *'"database":true'*) bad=0;; esac

if [ "$bad" = 1 ]; then
  if up "$primary_ip"; then what="плата отвечает на ping, но API/база не здоровы"; else what="плата не отвечает (ни ping, ни API)"; fi
  lag=""
  seconds="$(ssh -o BatchMode=yes -o ConnectTimeout=5 "$SSH_USER@$REPLICA_HOST" 'c=$(docker ps --filter name=bridgesb_postgres-standby -q | head -1); [ -n "$c" ] && docker exec "$c" psql -U bridge -Atc "select round(extract(epoch from now()-pg_last_xact_replay_timestamp()))::int" postgres' 2>/dev/null || true)"
  [ -n "$seconds" ] && lag=" Реплика на red: последняя применённая транзакция ${seconds} с назад."

  if [ "$failed_over" = 1 ]; then
    advice=$'ЧТО СДЕЛАТЬ: основная роль сейчас на '"$primary_name"$' (после переключения), автоматического решения нет:\n1. Проверьте питание и сеть платы '"$primary_name"$' (светятся ли индикаторы, отвечает ли ping '"$primary_ip"$').\n2. ssh pi@'"$primary_ip"$' и docker service ps bridge_backend --no-trunc | head -5 — почему не стартует.\n3. Дальше по infra/failover/README.md; не получается — откройте сессию Claude и вставьте это сообщение.'
  else
    advice=$'ЧТО СДЕЛАТЬ:\n1. Сначала проверьте, не выключена ли плата случайно (питание, сеть, индикаторы).\n2. Если плата действительно недоступна (питание, сеть, диск), с вашей машины:\n  AGE_IDENTITY=<ваш ключ age> infra/failover/failover.sh --dry-run\nпотом то же без --dry-run и слово FAILOVER. Скрипт откажется, пока плата отвечает.'
  fi
  problem="🔴 Основная плата $primary_name ($primary_ip): $what — уже ${CONFIRM_RUNS} проверки подряд (наблюдает $ME).${lag}"$'\n'"$advice"
else
  problem=""
fi

transition "primary" "$bad" "$problem" "✅ Основная плата $primary_name снова отвечает, база здорова."$'\n\n'"ЧТО СДЕЛАТЬ: ничего. Если вы уже начали переключение на запасную плату (failover.sh) — остановитесь: скрипт откажется, пока плата отвечает." urgent
[ "$bad" = 0 ] && echo "ok: $primary_name ($primary_ip) healthy" || echo "bad: $primary_name ($primary_ip) not healthy"
exit 0
