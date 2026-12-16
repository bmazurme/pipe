#!/usr/bin/env bash
#
# Is this board healthy? Run by pipe-resource-check.timer every 5 minutes on every board; sends Telegram only when something
# stays wrong (2 runs in a row = ~10 min), repeats every 6 h while it lasts, and says when it is fixed.
# Thresholds come from the capacity analysis (the boards idle at 1–3 % CPU, 7–9 % RAM, 9–28 % disk, 47–52 °C, so these mean "something changed"):
#   load     the 15-minute load average per core above LOAD_PER_CORE (0.6)
#   memory   less than MIN_MEM_AVAILABLE_PERCENT (25) of RAM available
#   disk     the root filesystem fuller than MAX_DISK_PERCENT (80)
#   heat     the SoC at or above MAX_TEMP_C (75), or the firmware reports throttling / under-voltage right now
#   swarm    this node is not an active member of the Swarm (the heal timer restarts Docker; this tells you it happened)
# Test hooks: LOADAVG_FILE, MEMINFO_FILE, THERMAL_FILE, and fake df/nproc/vcgencmd/docker in PATH.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=monitor-lib.sh
. "$HERE/monitor-lib.sh"

LOAD_PER_CORE="${LOAD_PER_CORE:-0.6}"
MIN_MEM_AVAILABLE_PERCENT="${MIN_MEM_AVAILABLE_PERCENT:-25}"
MAX_DISK_PERCENT="${MAX_DISK_PERCENT:-80}"
MAX_TEMP_C="${MAX_TEMP_C:-75}"
LOADAVG_FILE="${LOADAVG_FILE:-/proc/loadavg}"
MEMINFO_FILE="${MEMINFO_FILE:-/proc/meminfo}"
THERMAL_FILE="${THERMAL_FILE:-/sys/class/thermal/thermal_zone0/temp}"
ME="$(hostname)"

# 1. load (15-minute average, per core) — a short spike is not an alert, a sustained one is
cores="$(nproc 2>/dev/null || echo 1)"
load15="$(awk '{print $3}' "$LOADAVG_FILE" 2>/dev/null || echo 0)"
bad=0; awk -v l="$load15" -v c="$cores" -v t="$LOAD_PER_CORE" 'BEGIN{exit !(l / c > t)}' && bad=1
transition "load" "$bad" "🔥 $ME: нагрузка CPU держится высокой — load15 = $load15 на $cores ядрах (порог ${LOAD_PER_CORE} на ядро)."$'\n\n'"ЧТО СДЕЛАТЬ:"$'\n'"1. На плате: ssh pi@$ME, затем docker stats --no-stream — какой контейнер ест CPU."$'\n'"2. Если это очередь задач или сборка — подождать, обычно проходит само."$'\n'"3. Если держится часами: перезапустить виновника (docker service update --force <сервис>) или снять нагрузку; не получается — вставьте это сообщение в сессию Claude." "✅ $ME: нагрузка CPU в норме."$'\n\n'"ЧТО СДЕЛАТЬ: ничего."

# 2. memory
total="$(awk '/^MemTotal:/{print $2}' "$MEMINFO_FILE" 2>/dev/null || echo 0)"
avail="$(awk '/^MemAvailable:/{print $2}' "$MEMINFO_FILE" 2>/dev/null || echo 0)"
avail_pct=100; [ "${total:-0}" -gt 0 ] && avail_pct=$(( avail * 100 / total ))
bad=0; [ "$avail_pct" -lt "$MIN_MEM_AVAILABLE_PERCENT" ] && bad=1
transition "memory" "$bad" "🧠 $ME: свободной памяти осталось ${avail_pct}% (порог ${MIN_MEM_AVAILABLE_PERCENT}%). "$'\n\n'"ЧТО СДЕЛАТЬ:"$'\n'"1. ssh pi@$ME, затем docker stats --no-stream и free -h — кто занял память."$'\n'"2. Перезапустить виновника: docker service update --force <сервис>; поднять его лимит в stack-файле, если он упирается в потолок."$'\n'"3. Не получается — вставьте это сообщение в сессию Claude." "✅ $ME: памяти достаточно (${avail_pct}% свободно)."$'\n\n'"ЧТО СДЕЛАТЬ: ничего."

# 3. disk
used_pct="$(df --output=pcent / 2>/dev/null | tail -1 | tr -dc '0-9')"; used_pct="${used_pct:-0}"
bad=0; [ "$used_pct" -ge "$MAX_DISK_PERCENT" ] && bad=1
transition "disk" "$bad" "💾 $ME: диск заполнен на ${used_pct}% (порог ${MAX_DISK_PERCENT}%). "$'\n\n'"ЧТО СДЕЛАТЬ:"$'\n'"1. ssh pi@$ME, затем df -h / и sudo du -xh / --max-depth=2 2>/dev/null | sort -h | tail -15 — что заняло место."$'\n'"2. Освободить: docker image prune -af и docker builder prune -f; журналы: sudo journalctl --vacuum-size=200M."$'\n'"3. Если растёт снова — место нужно расширять или переносить данные; вставьте это сообщение в сессию Claude." "✅ $ME: места на диске достаточно (${used_pct}%)."$'\n\n'"ЧТО СДЕЛАТЬ: ничего."

# 4. heat and firmware throttling (right now, not "since boot")
temp_milli="$(cat "$THERMAL_FILE" 2>/dev/null || echo 0)"; temp_c=$(( temp_milli / 1000 ))
throttled="$(vcgencmd get_throttled 2>/dev/null | sed -n 's/.*=0x\([0-9a-fA-F]*\).*/\1/p')"
now_bits=0; [ -n "$throttled" ] && now_bits=$(( 16#$throttled & 0xF ))
bad=0; { [ "$temp_c" -ge "$MAX_TEMP_C" ] || [ "$now_bits" -ne 0 ]; } && bad=1
transition "heat" "$bad" "🌡 $ME: ${temp_c}°C (порог ${MAX_TEMP_C}), состояние питания/частоты 0x$(printf '%x' "$now_bits"). "$'\n\n'"ЧТО СДЕЛАТЬ:"$'\n'"1. Посмотрите на плату: вентилятор крутится, вентиляционные отверстия не закрыты, рядом нет источника тепла."$'\n'"2. Если в состоянии питания не 0 — блок питания слабый или кабель плохой: замените на родной 5V/5A (для Pi 5)."$'\n'"3. Подробности: ssh pi@$ME, затем vcgencmd get_throttled и vcgencmd measure_temp." "✅ $ME: температура и питание в норме (${temp_c}°C)."$'\n\n'"ЧТО СДЕЛАТЬ: ничего."

# 5. swarm membership
swarm="$(docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null || echo unknown)"
bad=0; [ "$swarm" != active ] && bad=1
transition "swarm" "$bad" "🕸 $ME: узел не в Swarm (состояние: $swarm). "$'\n\n'"ЧТО СДЕЛАТЬ:"$'\n'"1. Подождите 5–10 минут: таймер pipe-swarm-heal сам перезапустит Docker, если часы верны (придёт отдельное сообщение «перезапущен»)."$'\n'"2. Если не прошло: ssh pi@$ME, затем docker info | grep -A3 Swarm и timedatectl (часы должны быть синхронны); sudo systemctl restart docker."$'\n'"3. Всё ещё не в Swarm — вставьте вывод в сессию Claude." "✅ $ME: снова в Swarm."$'\n\n'"ЧТО СДЕЛАТЬ: ничего."

echo "ok: load15=$load15/${cores}c mem_avail=${avail_pct}% disk=${used_pct}% temp=${temp_c}C throttle=0x$(printf '%x' "$now_bits") swarm=$swarm"
