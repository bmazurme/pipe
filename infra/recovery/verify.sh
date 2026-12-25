#!/usr/bin/env bash
#
# One read-only pass over the whole system from a workstation: is every layer where docs/runbook-recovery.md says it should be?
#
#   infra/recovery/verify.sh              # a table, then «что делать» for every row that is not OK; exit 1 when something is BAD
#   infra/recovery/verify.sh --brief      # only the rows that are not OK
#
# Nothing here changes anything: ssh runs read-only commands (docker ... ls/inspect, systemctl is-active, cat of a timestamp, df, wg show, a psql SELECT,
# `vpn-sync.sh --dry-run`), curl/dig/openssl only read. A host that does not answer is UNK («неизвестно»), never a failure of the script: the point is to
# see the state in the first minutes of an outage, when half of the hosts are exactly the ones that do not answer.
#
# Status: OK · BAD (the runbook's expectation is not met — the hint says what to do) · UNK (could not be asked; the hint says how to find out).
#
# Settings (environment, all optional): WHITE RED BLUE GREEN (pi@192.168.50.11 … .14), VM (bmazur@89.169.132.49), VM_SSH_OPTS («-i ~/.ssh/pipe_cloud_vm»), SKIP_VM=1 (do not
# ask the VM at all), API_HOST, LEADER_NAME, NAMESERVERS, SITE_IP_PI, SITE_IP_VM, SSH_TIMEOUT (8), MAX_BACKUP_AGE_H (30), MAX_LAG_S (900), MIN_CERT_DAYS (14), MAX_DISK_PCT (85).
# The per-board facts (reach_white …, the host of a board) are read through eval on a composed name, which shellcheck cannot follow.
# shellcheck disable=SC2034,SC2154
set -uo pipefail

BRIEF=0
case "${1:-}" in "") ;; --brief) BRIEF=1;; *) echo "usage: $0 [--brief]" >&2; exit 2;; esac

WHITE="${WHITE:-pi@192.168.50.11}"; RED="${RED:-pi@192.168.50.12}"; BLUE="${BLUE:-pi@192.168.50.13}"; GREEN="${GREEN:-pi@192.168.50.14}"
VM="${VM:-bmazur@89.169.132.49}"; VM_SSH_OPTS="${VM_SSH_OPTS:--i $HOME/.ssh/pipe_cloud_vm}"; SKIP_VM="${SKIP_VM:-0}"
API_HOST="${API_HOST:-api.bridge.ntlstl.dev}"; LEADER_NAME="${LEADER_NAME:-_leader.ntlstl.dev}"; NAMESERVERS="${NAMESERVERS:-ns1.reg.ru ns2.reg.ru}"
SITE_IP_PI="${SITE_IP_PI:-89.207.218.46}"; SITE_IP_VM="${SITE_IP_VM:-89.169.132.49}"
SSH_TIMEOUT="${SSH_TIMEOUT:-8}"; MAX_BACKUP_AGE_H="${MAX_BACKUP_AGE_H:-30}"; MAX_LAG_S="${MAX_LAG_S:-900}"; MIN_CERT_DAYS="${MIN_CERT_DAYS:-14}"; MAX_DISK_PCT="${MAX_DISK_PCT:-85}"

T="$(mktemp -d)"; trap 'rm -rf "${T:?}"' EXIT
ROWS="$T/rows"; : > "$ROWS"
row() { printf '%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" >> "$ROWS"; }   # status check detail hint

# ssh with no stdin, no password prompt, a short timeout. rc 255 = unreachable. The VM gets exactly ONE attempt per question (its sshd drops connections now and then).
rssh() { local host="$1"; shift; ssh -n -o BatchMode=yes -o ConnectTimeout="$SSH_TIMEOUT" "$host" "$@" 2>/dev/null; }
# shellcheck disable=SC2086
vmssh() { ssh -n -o BatchMode=yes -o ConnectTimeout="$SSH_TIMEOUT" $VM_SSH_OPTS "$VM" "$@" 2>/dev/null; }
have() { command -v "$1" >/dev/null 2>&1; }
name_of() { case "$1" in "$WHITE") echo white;; "$RED") echo red;; "$BLUE") echo blue;; "$GREEN") echo green;; *) echo "$1";; esac; }

# ---------------------------------------------------------------- 0. who answers
reach_white=0; reach_red=0; reach_blue=0; reach_green=0
for h in WHITE RED BLUE GREEN; do
  eval "host=\$$h"; lc="$(printf '%s' "$h" | tr 'A-Z' 'a-z')"
  if [ "$(rssh "$host" 'echo up' 2>/dev/null)" = up ]; then eval "reach_$lc=1"; row OK "ssh $lc" "отвечает" ""
  else row UNK "ssh $lc" "не отвечает по ssh (питание, сеть, ключ?)" "Проверьте питание и кабель платы $lc, затем ssh -v $host. Если плата мертва — регламент §Г («Потеря платы»)."; fi
done
manager=""; for pick in WHITE RED BLUE; do
  lc="$(printf '%s' "$pick" | tr 'A-Z' 'a-z')"; eval "ok=\$reach_$lc"; eval "host=\$$pick"
  [ "$ok" = 1 ] && { manager="$host"; break; }
done

# ---------------------------------------------------------------- 1. Swarm: quorum, nodes, labels
primary_node=""; failover_node=""; leader_site_label=""; leader_site_node=""; label_dump=""; svc=""
if [ -z "$manager" ]; then
  row UNK "swarm" "ни один менеджер (white, red, blue) не отвечает" "Без двух менеджеров из трёх Swarm не принимает изменений. Верните питание/сеть хотя бы двум платам (регламент §Г «Потеря платы»)."
else
  nodes="$(rssh "$manager" "docker node ls --format '{{.Hostname}} {{.Status}} {{.ManagerStatus}}'")"
  if [ -z "$nodes" ]; then row UNK "swarm" "docker node ls на $(name_of "$manager") ничего не вернул" "Зайдите на плату: docker info | grep -i swarm. Нет кворума — регламент §Г «Swarm потерял кворум»."
  else
    total="$(printf '%s\n' "$nodes" | grep -c .)"; ready="$(printf '%s\n' "$nodes" | grep -c ' Ready')"
    mgr_ok="$(printf '%s\n' "$nodes" | grep -c -E ' (Leader|Reachable)$')"; leader="$(printf '%s\n' "$nodes" | grep -c ' Leader$')"
    if [ "$mgr_ok" -ge 2 ] && [ "$leader" -ge 1 ]; then row OK "swarm: кворум" "менеджеров на связи: $mgr_ok из 3, узлов Ready: $ready из $total" ""
    else row BAD "swarm: кворум" "менеджеров на связи: $mgr_ok (нужно ≥ 2 из 3), лидер Swarm: $leader" "Верните питание/сеть платам-менеджерам white/red/blue (регламент §Г «Swarm потерял кворум»)."; fi
    [ "$ready" -eq "$total" ] || row BAD "swarm: узлы" "Ready $ready из $total" "docker node ls на менеджере; плата вне Swarm — docker swarm join (регламент §В шаг 2)."
  fi
  label_dump="$(rssh "$manager" 'for n in $(docker node ls -q); do docker node inspect "$n" --format "{{.Description.Hostname}} primary={{index .Spec.Labels \"bridge-primary\"}} failover={{index .Spec.Labels \"failover\"}} leader-site={{index .Spec.Labels \"leader-site\"}}"; done')"
  if [ -n "$label_dump" ]; then
    pc="$(printf '%s\n' "$label_dump" | grep -c 'primary=true')"
    primary_node="$(printf '%s\n' "$label_dump" | awk '/primary=true/ {print $1; exit}')"
    failover_node="$(printf '%s\n' "$label_dump" | awk '/failover=active/ {print $1; exit}')"
    # the first NON-EMPTY value: a node without the label prints «leader-site=» too, and `head -1` of the empty captures used to hide the label of every node listed after it (2026-12-25)
    leader_site_label="$(printf '%s\n' "$label_dump" | sed -n 's/.*leader-site=\([a-z][a-z]*\).*/\1/p' | head -1)"
    leader_site_node="$(printf '%s\n' "$label_dump" | awk '/leader-site=[a-z]/ {print $1; exit}')"
    if [ "$pc" = 1 ]; then row OK "метка bridge-primary" "на $primary_node${failover_node:+; failover=active на $failover_node}${leader_site_label:+; leader-site=$leader_site_label}" ""
    else row BAD "метка bridge-primary" "узлов с меткой: $pc (должен быть ровно один)" "docker node update --label-rm bridge-primary <лишний> / --label-add bridge-primary=true <нужный> (регламент §Г «Метки Swarm»)."; fi
    # leader-site together with failover=active is judged below, once it is known who leads
  fi
fi

# ---------------------------------------------------------------- 2. who leads: the TXT record at both name servers, and what the public name says
txt_sites=""; txt_epochs=""
if have dig; then
  for ns in $NAMESERVERS; do
    rec="$(dig +short +time=4 +tries=1 TXT "$LEADER_NAME" "@$ns" 2>/dev/null | tr -d '"' | head -1)"
    if [ -z "$rec" ]; then row UNK "лидер: запись на $ns" "нет ответа или пусто" "dig TXT $LEADER_NAME @$ns; если пусто — запись пропала: flip.sh <site> --epoch N --apply (регламент §Г «DNS»)."
    else
      e="$(printf '%s' "$rec" | sed -n 's/.*epoch=\([0-9]*\).*/\1/p')"; s="$(printf '%s' "$rec" | sed -n 's/.*site=\([a-z]*\).*/\1/p')"
      txt_sites="$txt_sites $s"; txt_epochs="$txt_epochs $e"; row OK "лидер: запись на $ns" "epoch=$e site=$s" ""
    fi
  done
  if [ "$(printf '%s\n' $txt_epochs | sort -u | grep -c .)" -gt 1 ] || [ "$(printf '%s\n' $txt_sites | sort -u | grep -c .)" -gt 1 ]; then
    row BAD "лидер: серверы имён согласны" "ns расходятся: эпохи [$txt_epochs ] сайты [$txt_sites ]" "Запись не доехала до обоих. Подождите 5–10 минут (reg.ru), затем повторите; не пишите новую эпоху, пока не совпали."
  fi
else row UNK "лидер: запись TXT" "нет dig на этой машине" "Поставьте dig (brew install bind) или смотрите записи в панели reg.ru."; fi
leader_site="$(printf '%s\n' $txt_sites | grep -v '^$' | head -1)"

pub="$(curl -sS -m 12 -o /dev/null -D - "https://$API_HOST/api/v1/health/leader" 2>/dev/null | tr -d '\r')"
pub_code="$(printf '%s\n' "$pub" | sed -n 's/^HTTP[^ ]* \([0-9]*\).*/\1/p' | head -1)"; pub_site="$(printf '%s\n' "$pub" | awk -F': *' 'tolower($1)=="x-pipe-site" {print $2; exit}')"
if [ -z "$pub_code" ]; then row UNK "публичное имя: /health/leader" "https://$API_HOST не ответил с этой машины" "Проверьте интернет/DNS здесь; затем curl --resolve $API_HOST:443:<IP лидера> https://$API_HOST/api/v1/health/leader (регламент §Е)."
else
  [ -n "$leader_site" ] || leader_site="$pub_site"
  if [ "$pub_code" = 200 ] && { [ -z "$leader_site" ] || [ "$pub_site" = "$leader_site" ]; }; then row OK "публичное имя: /health/leader" "200, отвечает сайт $pub_site" ""
  elif [ "$pub_code" = 200 ]; then row BAD "публичное имя: /health/leader" "отвечает сайт $pub_site, а запись говорит $leader_site" "Кэш DNS у резолвера (до 10 минут) или два лидера. Проверьте curl --resolve к обоим адресам; два 200 одновременно — остановите старого лидера (регламент §Г)."
  else row BAD "публичное имя: /health/leader" "HTTP $pub_code (сайт $pub_site)" "Лидера нет или он «заменён»: смотрите регламент §Г «Упала VM → дом» / «Упал white → red»."; fi
fi
if curl -sS -m 12 "https://$API_HOST/api/v1/health" 2>/dev/null | grep -q '"database":true'; then row OK "bridge: /health" "база отвечает" ""
else row BAD "bridge: /health" "нет \"database\":true" "docker service ps bridge_backend на лидере; логи: docker service logs bridge_backend --tail 50 (регламент §Е)."; fi

# Labels that mean «who is the main one»: leader-site=vm («the VM leads, do not start the home stack») and failover=active («the home stack was moved to this board, no other board may start it»).
# Together they are a TRAP while the HOME leads (deploy.sh refuses to start the home stack next to a «leader» it still believes in — the 2026-12-11 drill). While the VM leads they are the normal
# result of failover → return-to-vm.sh (infra/failover/README.md, «return-to-vm»): red, the home's primary board, is labelled leader-site=vm and keeps failover=active — then BOTH sit on the SAME node
# and say the same thing (the home stack stays off). Different nodes are two stories about who is main.
if [ -n "$leader_site_label" ] && [ -n "$failover_node" ]; then
  if [ "$leader_site" = pi ]; then
    row BAD "метки leader-site и failover" "одновременно leader-site=$leader_site_label (на $leader_site_node) и failover=active на $failover_node, а лидирует дом" "Две версии «кто главный». Дом лидирует — снимите leader-site: docker node update --label-rm leader-site $leader_site_node (регламент §Г)."
  elif [ "$leader_site" = vm ] && [ "$leader_site_node" = "$failover_node" ]; then
    row OK "метки leader-site и failover" "лидирует VM, дом — резерв на $failover_node: leader-site=$leader_site_label и failover=active на одном узле (так оставляет return-to-vm.sh)" ""
  elif [ "$leader_site" = vm ]; then
    row BAD "метки leader-site и failover" "leader-site=$leader_site_label на $leader_site_node, а failover=active на $failover_node — на разных узлах" "Две версии «кто главный». Домашний стек живёт там, где bridge-primary: верните обе метки на этот узел или снимите лишнюю (регламент §Г «Метки Swarm»)."
  else
    row UNK "метки leader-site и failover" "обе метки есть, но неизвестно, кто лидер" "Сначала выясните лидера (строки выше)."
  fi
fi

if have dig && [ -n "$leader_site" ]; then
  want="$SITE_IP_PI"; [ "$leader_site" = vm ] && want="$SITE_IP_VM"
  for n in bridge api.bridge; do
    ns1="${NAMESERVERS%% *}"; a="$(dig +short +time=4 +tries=1 A "$n.ntlstl.dev" "@$ns1" 2>/dev/null | head -1)"
    if [ -z "$a" ]; then row UNK "DNS: $n.ntlstl.dev" "нет ответа от $ns1" "dig A $n.ntlstl.dev @$ns1"
    elif [ "$a" = "$want" ]; then row OK "DNS: $n.ntlstl.dev" "$a (адрес сайта $leader_site)" ""
    else row BAD "DNS: $n.ntlstl.dev" "$a, а лидер $leader_site → должен быть $want" "Записи не переехали за лидером: flip.sh $leader_site --epoch <N> --apply на white (регламент §Г «DNS»)."; fi
  done
fi

# ---------------------------------------------------------------- 3. services on the leader
if [ -n "$manager" ]; then
  svc="$(rssh "$manager" "docker service ls --format '{{.Name}} {{.Replicas}}'")"
  if [ -n "$svc" ]; then
    be="$(printf '%s\n' "$svc" | awk '$1=="bridge_backend" {print $2}')"; want_be="1"; [ "$leader_site" = vm ] && want_be="0"
    if [ -z "$leader_site" ]; then row UNK "сервис bridge_backend" "реплики: ${be:-нет}, но неизвестно, кто лидер" "Сначала выясните лидера (строки выше)."
    elif [ "$want_be" = 0 ] && [ "$be" = "0/0" ]; then row OK "сервис bridge_backend" "0/0 — домашний backend остановлен, лидирует VM" ""
    elif [ "$want_be" = 1 ] && [ "${be%%/*}" != "0" ] && [ "${be%%/*}" = "${be##*/}" ] && [ -n "$be" ]; then row OK "сервис bridge_backend" "$be — домашний стек работает" ""
    else row BAD "сервис bridge_backend" "реплики ${be:-нет}; лидер $leader_site" "Лидирует дом, а backend не поднят — deploy.sh ghcr stable на плате с bridge-primary; лидирует VM, а дома backend жив — docker service scale bridge_backend=0 (иначе два лидера)."; fi
    for s in bridge_caddy bridge_frontend bridgew_vpn-client; do
      r="$(printf '%s\n' "$svc" | awk -v s="$s" '$1==s {print $2}')"
      if [ "$leader_site" = vm ] && [ "$s" != bridgew_vpn-client ]; then continue; fi
      if [ -n "$r" ] && [ "${r%%/*}" = "${r##*/}" ] && [ "${r%%/*}" != 0 ]; then row OK "сервис $s" "$r" ""; else row BAD "сервис $s" "${r:-нет такого сервиса}" "docker service ps $s --no-trunc на менеджере; redeploy: ./deploy.sh ghcr stable / ./deploy-worker.sh ghcr stable (регламент §В шаги 3–4)."; fi
    done
  fi
fi

# ---------------------------------------------------------------- 4. databases on red: the replica of the VM's database / of white's
if [ "$reach_red" = 1 ]; then
  q="SELECT pg_is_in_recovery(), COALESCE(round(extract(epoch FROM now()-pg_last_xact_replay_timestamp())::numeric,0)::text,'n/a'), COALESCE((SELECT status FROM pg_stat_wal_receiver LIMIT 1),'none')"
  vmrep="$(rssh "$RED" "c=\$(docker ps --filter name=bridgevm_standby -q | head -1); [ -n \"\$c\" ] && echo \"$q\" | docker exec -i \"\$c\" psql -U bridge -At -F '|' postgres")"
  if [ -z "$vmrep" ]; then row UNK "БД: реплика базы VM (red)" "контейнер bridgevm_standby не найден или не отвечает" "На red: docker ps | grep standby. Нет — пересоздать: infra/bridge-cloud/cloud-pg.sh replica (регламент §В шаг 7)."
  else
    rec="${vmrep%%|*}"; rest="${vmrep#*|}"; lag="${rest%%|*}"; recv="${rest#*|}"
    if [ "$rec" = f ]; then
      if [ "$leader_site" = pi ]; then row OK "БД: bridgevm на red" "повышена до основной (дом лидирует после переключения с VM)" ""
      else row BAD "БД: bridgevm на red" "уже основная (не реплика), а лидер: ${leader_site:-неизвестен}" "Реплика была повышена, а лидером остаётся/стал не дом. Не запускайте стек VM. Регламент §Г «Упала VM → дом» (проверить эпоху и DNS)."; fi
    elif [ "$leader_site" = vm ]; then
      if [ "$recv" = streaming ] && { [ "$lag" = "n/a" ] || [ "$lag" -le "$MAX_LAG_S" ]; }; then row OK "БД: реплика VM на red" "streaming, последняя транзакция ${lag}s назад" ""
      else row BAD "БД: реплика VM на red" "приёмник WAL: $recv, возраст ${lag}s (порог ${MAX_LAG_S}s)" "Проверьте туннель: infra/bridge-cloud/wg-link.sh status; затем cloud-pg.sh status. Если реплика мертва — переключение на дом потеряет данные (регламент §Г «Упала VM → дом»)."; fi
    elif [ "$leader_site" = pi ] && [ -n "$failover_node" ]; then
      row BAD "БД: bridgevm на red" "red — основная плата дома (failover=active), а её база всё ещё реплика ($recv, ${lag}s)" "Переключение на дом не дошло до promote: на red ~/failover/promote-pi-red.sh <эпоха> (или promote-pi.sh — он продолжит с места остановки; регламент §Г «Упала VM → дом»)."
    elif [ "$leader_site" = pi ]; then row OK "БД: bridgevm на red" "дом лидирует с white; реплика копии VM ($recv, ${lag}s) — запасная" ""
    else row UNK "БД: bridgevm на red" "реплика ($recv, ${lag}s), лидер: ${leader_site:-неизвестен}" "Сначала выясните лидера (строки выше)."; fi
  fi
  if [ "$leader_site" = pi ] && [ -z "$failover_node" ]; then
    hrep="$(rssh "$RED" "c=\$(docker ps --filter name=bridgesb_postgres-standby -q | head -1); [ -n \"\$c\" ] && echo \"$q\" | docker exec -i \"\$c\" psql -U bridge -At -F '|' postgres")"
    if [ -z "$hrep" ]; then row UNK "БД: реплика white на red" "контейнер bridgesb_postgres-standby не найден" "Регламент §В шаг 5: infra/standby/setup-standby.sh на red."
    else
      recv="${hrep##*|}"; if [ "$recv" = streaming ]; then row OK "БД: реплика white на red" "streaming" ""; else row BAD "БД: реплика white на red" "приёмник WAL: $recv" "infra/standby/status.sh; пересоздать: регламент §В шаг 5 (setup-standby.sh)."; fi
    fi
  fi
else row UNK "БД: реплики на red" "red не отвечает" "Сначала верните red (регламент §Г «Потеря платы»)."; fi

# red holds white's secrets only ENCRYPTED (bridge.env.age); the plain ~/.pipe/bridge.env appears there when it takes over (promote-pi-red / failover-red) and is needed while it leads
if [ "$reach_red" = 1 ]; then
  plain="$(rssh "$RED" 'test -f ~/.pipe/bridge.env && echo yes || echo no')"
  case "$plain" in
    yes) if [ -n "$failover_node" ] && [ "$failover_node" != "${failover_node#*red}" ]; then row OK "секреты на red" "расшифрованный bridge.env лежит — red сейчас основная, он нужен" ""
         else row BAD "секреты на red" "расшифрованный ~/.pipe/bridge.env лежит на запасной плате (должен быть только bridge.env.age)" "Если red не лидирует: shred -u ~/.pipe/bridge.env на red (зашифрованная копия .age остаётся; регламент §Б)."; fi;;
    no) row OK "секреты на red" "только зашифрованная копия (bridge.env.age)" "";;
    *) row UNK "секреты на red" "не удалось проверить" "";;
  esac
fi

# ---------------------------------------------------------------- 5. backups: how old is the last SUCCESS of each link of the chain
age_check() { # label host file hint
  local label="$1" host="$2" file="$3" hint="$4" out now ts age
  out="$(rssh "$host" "echo \"\$(date +%s) \$(sudo cat $file 2>/dev/null)\"")"
  now="${out%% *}"; ts="$(printf '%s' "$out" | awk '{print $2}')"
  case "$now" in ''|*[!0-9]*) row UNK "бэкап: $label" "хост не ответил" "$hint"; return;; esac
  case "$ts" in ''|*[!0-9]*) row UNK "бэкап: $label" "не удалось прочитать $file (нет файла или нет прав)" "$hint"; return;; esac
  age=$(( (now - ts) / 3600 ))
  if [ "$age" -le "$MAX_BACKUP_AGE_H" ]; then row OK "бэкап: $label" "последний успех ${age} ч назад" ""; else row BAD "бэкап: $label" "последний успех ${age} ч назад (порог ${MAX_BACKUP_AGE_H} ч)" "$hint"; fi
}
# While the VM leads and the home database is scaled to exactly 0/0, backup.sh on white SKIPS the dump on purpose («the VM leads, its own dump pulled to red is the main backup now», last-success is left as it
# was): a stale timestamp there is not a failure, the VM's dump below is the backup. Anything else — the home leads, or its database is running — is judged by the age as before.
home_pg="$(printf '%s\n' "${svc:-}" | awk '$1=="bridge_postgres" {print $2}')"
if [ "$reach_white" != 1 ]; then row UNK "бэкап: дамп white" "white не отвечает" ""
elif [ "$leader_site" = vm ] && [ "$home_pg" = "0/0" ]; then row OK "бэкап: дамп white" "не снимается намеренно: лидирует VM, домашняя база остановлена (bridge_postgres 0/0); главный бэкап — «копия дампа VM на red» ниже" ""
else age_check "дамп white (03:00; при лидере VM — устаревшей базы)" "$WHITE" /srv/backups/last-success "journalctl -u pipe-backup.service -n 30 на white; вручную: systemctl start pipe-backup.service (регламент §В шаг 5)."; fi
if [ "$reach_red" = 1 ]; then
  age_check "копия white на red (03:30)" "$RED" /srv/backups/last-success "journalctl -u pipe-backup-pull.service -n 30 на red (регламент §В шаг 5)."
  age_check "копия дампа VM на red (лидер VM → это главный бэкап)" "$RED" /srv/backups-vm/last-success "journalctl -u pipe-backup-vm-pull.service -n 30 на red; на VM: sudo systemctl status pipe-vm-backup.timer (регламент §В шаг 7)."
  age_check "зеркало в Garage (03:45)" "$RED" /srv/backups/last-mirror "journalctl -u pipe-backup-mirror.service -n 30 на red; docker exec garage /garage status."
else row UNK "бэкап: копии на red" "red не отвечает" ""; fi

# ---------------------------------------------------------------- 6. timers that must be running, per board
# pipe-standby-check (red, the old home-replica check) is retired and switched off on purpose; pipe-vm-standby-check is the one that watches the replica now.
timers_of() { case "$1" in
  white) echo "pipe-autodeploy pipe-backup pipe-backup-check pipe-boardagent-report pipe-boardagent-apply pipe-resource-check pipe-notify-flush pipe-scriptcheck pipe-vpn-sync pipe-swarm-heal";;
  red) echo "pipe-backup-pull pipe-backup-mirror pipe-uploads-pull pipe-vm-standby-check pipe-boardagent-report pipe-boardagent-apply pipe-resource-check pipe-notify-flush pipe-scriptcheck pipe-vpn-sync pipe-swarm-heal";;
  blue) echo "pipe-primary-watch pipe-vpn-sync pipe-boardagent-report pipe-boardagent-apply pipe-resource-check pipe-scriptcheck pipe-router-agent pipe-ups-report pipe-swarm-heal";;
  green) echo "pipe-boardagent-report pipe-boardagent-apply pipe-resource-check pipe-scriptcheck pipe-swarm-heal pipe-worker-egress";;
esac; }
timer_hint() { case "$1" in
  pipe-backup|pipe-backup-check) echo "infra/backup/install.sh";; pipe-backup-pull|pipe-backup-pull-check) echo "infra/backup/install-pull.sh";; pipe-backup-mirror) echo "infra/backup/install-mirror.sh";;
  pipe-uploads-*) echo "infra/backup/install-uploads.sh";; pipe-standby-check) echo "infra/standby/install-check.sh";; pipe-vm-standby-check) echo "infra/bridge-cloud/vm-standby-check-install.sh";;
  pipe-boardagent-*) echo "infra/boardagent/install.sh";; pipe-resource-check|pipe-primary-watch) echo "infra/monitor/install.sh";; pipe-notify-flush) echo "infra/notify/install.sh";;
  pipe-scriptcheck) echo "infra/scriptcheck/install.sh";; pipe-vpn-sync) echo "infra/vpn-sync/install.sh";; pipe-swarm-heal) echo "infra/pi/swarm-heal.sh (см. infra/pi/README.md)";;
  pipe-autodeploy) echo "infra/autodeploy/install.sh";; pipe-router-agent) echo "infra/router/install.sh";; pipe-ups-report) echo "infra/ups/install.sh";; pipe-worker-egress) echo "infra/worker-egress/install.sh";;
  *) echo "infra/<каталог>/install.sh";; esac; }
for b in white red blue green; do
  eval "ok=\$reach_$b"; eval "host=\$$(printf '%s' "$b" | tr 'a-z' 'A-Z')"
  if [ "$ok" != 1 ]; then row UNK "таймеры $b" "плата не отвечает" ""; continue; fi
  list="$(timers_of "$b")"
  out="$(rssh "$host" "for t in $list; do printf '%s=%s\n' \"\$t\" \"\$(systemctl is-active \$t.timer 2>/dev/null)\"; done")"
  if [ -z "$out" ]; then row UNK "таймеры $b" "не удалось спросить systemctl" "ssh $host 'systemctl list-timers pipe-*'"; continue; fi
  down="$(printf '%s\n' "$out" | grep -v '=active$' | sed 's/=.*//' | tr '\n' ' ')"
  if [ -z "$down" ]; then row OK "таймеры $b" "все $(printf '%s\n' "$out" | grep -c .) активны" ""
  else first="$(printf '%s' "$down" | awk '{print $1}')"; row BAD "таймеры $b" "не активны: $down" "Установить/включить: $(timer_hint "$first") на $b (sudo systemctl enable --now $first.timer); полный список — регламент §В."; fi
done

# ---------------------------------------------------------------- 7. the home vpn-client follows the VPN page (infra/vpn-sync)
syncer=""; for pick in BLUE WHITE RED; do lc="$(printf '%s' "$pick" | tr 'A-Z' 'a-z')"; eval "ok=\$reach_$lc"; eval "host=\$$pick"; [ "$ok" = 1 ] && { syncer="$host"; break; }; done
if [ -n "$syncer" ]; then
  vs="$(rssh "$syncer" 'sudo /usr/local/lib/pipe-vpn-sync/vpn-sync.sh --dry-run 2>&1 | tail -3')"
  case "$vs" in
    *"up to date"*) row OK "vpn-client = страница VPN" "$(printf '%s' "$vs" | grep -o 'up to date ([^)]*)' | head -1)" "";;
    *"would swap"*) row BAD "vpn-client = страница VPN" "конфиг отстаёт от страницы: $(printf '%s' "$vs" | grep 'would swap' | head -1 | cut -c1-120)" "Подождите минуту (таймер pipe-vpn-sync); не сменилось — sudo systemctl start pipe-vpn-sync.service на менеджере, смотрите journalctl -u pipe-vpn-sync.";;
    *"did not answer"*|*"cannot ask"*) row UNK "vpn-client = страница VPN" "bridge не отдал пул (лежит или нет доступа)" "Проверьте /health; vpn-client держит последний конфиг, это нормально на время аварии.";;
    *"not a Swarm manager"*|*"no vpn-client"*) row UNK "vpn-client = страница VPN" "$(printf '%s' "$vs" | head -1)" "";;
    "") row UNK "vpn-client = страница VPN" "vpn-sync не установлен на $(name_of "$syncer")" "infra/vpn-sync/install.sh (регламент §В шаг 4).";;
    *) row UNK "vpn-client = страница VPN" "$(printf '%s' "$vs" | head -1 | cut -c1-120)" "sudo /usr/local/lib/pipe-vpn-sync/vpn-sync.sh --dry-run на $(name_of "$syncer")";;
  esac
else row UNK "vpn-client = страница VPN" "нет доступного менеджера" ""; fi

# ---------------------------------------------------------------- 8. certificates, disks, workers
cert_check() { # label host ip
  local label="$1" host="$2" ip="$3" end
  end="$(echo | openssl s_client -servername "$host" -connect "$ip:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | sed 's/notAfter=//')"
  if [ -z "$end" ]; then row UNK "сертификат: $label" "не удалось прочитать с $ip:443" "openssl s_client -servername $host -connect $ip:443"; return; fi
  if echo | openssl s_client -servername "$host" -connect "$ip:443" 2>/dev/null | openssl x509 -noout -checkend $((MIN_CERT_DAYS * 86400)) >/dev/null 2>&1; then row OK "сертификат: $label" "действует до $end" ""
  else row BAD "сертификат: $label" "истекает $end (порог ${MIN_CERT_DAYS} дн.)" "Дом: Caddy продлевает сам (80/443 должны доходить до платы); VM: infra/bridge-cloud/certs.sh status / issue / push (регламент §Г «Сертификаты»)."; fi
}
pub_ip="$SITE_IP_PI"; [ "$leader_site" = vm ] && pub_ip="$SITE_IP_VM"
cert_check "$API_HOST (адрес лидера)" "$API_HOST" "$pub_ip"

for b in white red blue green; do
  eval "ok=\$reach_$b"; eval "host=\$$(printf '%s' "$b" | tr 'a-z' 'A-Z')"; [ "$ok" = 1 ] || continue
  pct="$(rssh "$host" "df --output=pcent / | tail -1 | tr -dc 0-9")"
  case "$pct" in ''|*[!0-9]*) row UNK "диск $b" "df не ответил" "";; *) if [ "$pct" -lt "$MAX_DISK_PCT" ]; then row OK "диск $b" "занято ${pct}%" ""; else row BAD "диск $b" "занято ${pct}% (порог ${MAX_DISK_PCT}%)" "docker system df; docker image prune -f; ротация логов; для red — /srv/backups*, /srv/garage (регламент §Е)."; fi;; esac
  if [ "$b" != white ]; then
    w="$(rssh "$host" "docker ps --filter name=pipe-worker --format '{{.Names}} {{.Status}}'" | head -1)"
    case "$w" in *" Up "*) row OK "воркер на $b" "$w" "";; "") row UNK "воркер на $b" "контейнера pipe-worker нет (или docker не ответил)" "Страница Worker в bridge — онлайн ли он; поставить: регламент §В шаг 9.";; *) row BAD "воркер на $b" "$w" "docker logs --tail 30 ${w%% *}; перезапуск: docker restart ${w%% *} (регламент §В шаг 9).";; esac
  fi
done
if [ "$reach_red" = 1 ]; then
  hs="$(rssh "$RED" 'echo "$(date +%s) $(sudo wg show wg0 latest-handshakes 2>/dev/null | awk "{print \$2}" | head -1)"')"
  now="${hs%% *}"; ts="$(printf '%s' "$hs" | awk '{print $2}')"
  case "$now:$ts" in *[!0-9:]*|:*|*:) row UNK "WireGuard red↔VM" "wg show не ответил" "На red: sudo wg show; поднять: infra/bridge-cloud/wg-link.sh (регламент §В шаг 7).";;
    *) a=$(( now - ts )); if [ "$ts" != 0 ] && [ "$a" -le 180 ]; then row OK "WireGuard red↔VM" "рукопожатие ${a}s назад" ""; elif [ "$leader_site" = vm ]; then row BAD "WireGuard red↔VM" "рукопожатие ${a}s назад, а VM лидер (реплика теряется)" "infra/bridge-cloud/wg-link.sh status; в облачной группе безопасности UDP 51820 с домашнего адреса (регламент §В шаг 7)."; else row UNK "WireGuard red↔VM" "рукопожатие ${a}s назад" "Нормально, если VM выключена. Иначе wg-link.sh status."; fi;; esac
fi

# ---------------------------------------------------------------- 9. the cloud VM (one attempt; skipped on request)
if [ "$SKIP_VM" = 1 ]; then row UNK "VM" "пропущено (SKIP_VM=1)" ""
else
  vm="$(vmssh "sudo docker service ls --format '{{.Name}} {{.Replicas}}'; echo ---; sudo docker ps --format '{{.Names}} {{.Status}}' | grep pipe-worker-vm; echo ---; df --output=pcent / | tail -1 | tr -dc 0-9; echo; echo ---; systemctl is-active pipe-vm-autodeploy.timer pipe-worker-update.timer | tr '\n' ' '")"
  if [ -z "$vm" ]; then row UNK "VM: ssh" "не ответила с одной попытки (sshd у неё иногда сбрасывает баннер)" "Повторите verify.sh через минуту. Нет ответа и публичное имя тоже — VM недоступна: регламент §Г «Упала VM → дом»."
  else
    row OK "VM: ssh" "отвечает" ""
    vbe="$(printf '%s\n' "$vm" | awk '$1=="bridge_backend" {print $2}')"
    if [ "$leader_site" = vm ]; then
      if [ -n "$vbe" ] && [ "${vbe%%/*}" != 0 ]; then row OK "VM: bridge_backend" "$vbe (лидер)" ""; else row BAD "VM: bridge_backend" "${vbe:-нет} — а VM лидер" "На VM: docker service ps bridge_backend; cloud-stack.sh verify (регламент §Г)."; fi
    elif [ "$leader_site" = pi ]; then
      if [ "$vbe" = "0/0" ]; then row OK "VM: bridge_backend" "0/0 — VM остановлена, дом лидирует" ""; else row BAD "VM: bridge_backend" "${vbe:-нет} при лидере дом" "Не поднимайте стек VM рядом с лидером-домом. Если backend жив — он сам «заменён» по эпохе; остановить: docker service scale bridge_backend=0 на VM (регламент §Г «Возврат на VM»)."; fi
    fi
    case "$vm" in *"pipe-worker-vm Up"*|*"pipe-worker-vm "*"Up "*) row OK "VM: воркер pipe-worker-vm" "работает" "";; *) row BAD "VM: воркер pipe-worker-vm" "не запущен" "infra/bridge-cloud/cloud-worker.sh status / start (регламент §В шаг 7).";; esac
    vp="$(printf '%s\n' "$vm" | awk '/^---$/ {n++; next} n==2 && NF {print; exit}')"
    case "$vp" in ''|*[!0-9]*) row UNK "диск VM" "df не ответил" "";; *) if [ "$vp" -lt "$MAX_DISK_PCT" ]; then row OK "диск VM" "занято ${vp}%" ""; else row BAD "диск VM" "занято ${vp}%" "На VM: docker system df; docker image prune -a -f --filter until=720h; логи nginx/journal (регламент §Е)."; fi;; esac
    case "$(printf '%s\n' "$vm" | tail -1)" in *inactive*|*failed*) row BAD "VM: таймеры автодеплоя/воркера" "$(printf '%s\n' "$vm" | tail -1)" "infra/bridge-cloud/cloud-autodeploy.sh status; cloud-worker.sh install (регламент §В шаг 7).";; *active*) row OK "VM: таймеры автодеплоя/воркера" "активны" "";; esac
    cert_check "VM nginx ($SITE_IP_VM)" "$API_HOST" "$SITE_IP_VM"
  fi
fi

# ---------------------------------------------------------------- the table
n_bad="$(grep -c '^BAD' "$ROWS")"; n_unk="$(grep -c '^UNK' "$ROWS")"; n_ok="$(grep -c '^OK' "$ROWS")"
echo "pipe: проверка системы по регламенту (только чтение) — $(date '+%F %T')"
echo
if have python3; then
  BRIEF="$BRIEF" python3 - "$ROWS" <<'PYEOF'
import os, sys
rows = [l.rstrip("\n").split("\t") for l in open(sys.argv[1], encoding="utf-8")]
brief = os.environ.get("BRIEF") == "1"
width = min(max([len(r[1]) for r in rows] + [10]), 58)
for status, check, detail, _ in rows:
    if brief and status == "OK":
        continue
    print("%-3s  %s  %s" % (status, check.ljust(width), detail))
PYEOF
else
  awk -F'\t' -v brief="$BRIEF" '{ if (brief == 1 && $1 == "OK") next; printf "%-3s  %-52s  %s\n", $1, $2, $3 }' "$ROWS"
fi
if [ "$(awk -F'\t' '$1 != "OK" && $4 != "" {n++} END {print n+0}' "$ROWS")" -gt 0 ]; then
  echo; echo "ЧТО ДЕЛАТЬ"
  awk -F'\t' '$1 != "OK" && $4 != "" { printf "[%s] %s\n      → %s\n", $1, $2, $4 }' "$ROWS"
fi
echo; echo "итого: OK $n_ok · BAD $n_bad · UNK $n_unk"
[ "$n_bad" -eq 0 ]
