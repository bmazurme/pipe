#!/usr/bin/env bash
#
# Tests for verify.sh with fake ssh / curl / dig / openssl (nothing outside a temp directory is touched):  bash infra/recovery/test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "${T:?}"' EXIT
PASS=0; FAILED=0; BIN="$T/bin"; FIX="$T/fix"; mkdir -p "$BIN" "$FIX"; export PATH="$BIN:$PATH" FIX
check() { if [ "$2" -eq 0 ]; then PASS=$((PASS + 1)); echo "ok   $1"; else FAILED=$((FAILED + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" 2>/dev/null | head -"${TEST_OUT_LINES:-14}"; fi; }

# ---- fakes: every answer comes from a file in $FIX, so a test changes one fact at a time
cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
host=""; for a in "$@"; do case "$a" in *@*) host="$a";; esac; done
cmd="${@: -1}"; h="${host#*@}"
echo "$h :: $cmd" >> "$FIX/ssh.log"
[ -f "$FIX/down-$h" ] && exit 255
if [ "$h" = vm ]; then cat "$FIX/vm.out"; exit 0; fi
case "$cmd" in
  "echo up") echo up ;;
  *"docker node inspect"*) cat "$FIX/labels" ;;
  *"docker node ls --format"*) cat "$FIX/nodes" ;;
  *"docker service ls"*) cat "$FIX/services" ;;
  *bridgevm_standby*) cat "$FIX/vmrep" 2>/dev/null ;;
  *bridgesb_postgres-standby*) cat "$FIX/hrep" 2>/dev/null ;;
  *"wg show wg0"*) echo "$(date +%s) $(( $(date +%s) - $(cat "$FIX/hs-age" 2>/dev/null || echo 30) ))" ;;
  *"sudo cat /srv/"*)
      f="$(printf '%s' "$cmd" | sed -n 's/.*sudo cat \([^ ]*\) .*/\1/p')"; k="$(printf '%s' "$f" | tr / _)"
      if [ -f "$FIX/age$k-$h" ]; then echo "$(date +%s) $(( $(date +%s) - $(cat "$FIX/age$k-$h") ))"
      elif [ -f "$FIX/age$k" ]; then echo "$(date +%s) $(( $(date +%s) - $(cat "$FIX/age$k") ))"
      elif [ -f "$FIX/ts-missing" ]; then echo "$(date +%s) "
      else echo "$(date +%s) $(( $(date +%s) - 7200 ))"; fi ;;
  "for t in "*)
      list="$(printf '%s' "$cmd" | sed -n 's/^for t in \(.*\); do.*/\1/p')"
      for t in $list; do if [ -f "$FIX/timer-down-$h-$t" ]; then echo "$t=inactive"; else echo "$t=active"; fi; done ;;
  *"vpn-sync.sh --dry-run"*) cat "$FIX/vpnsync" ;;
  *"df --output=pcent"*) cat "$FIX/disk-$h" 2>/dev/null || echo 31 ;;
  *"test -f ~/.pipe/bridge.env"*) if [ -f "$FIX/plain-env" ]; then echo yes; else echo no; fi ;;
  *"docker ps --filter name=pipe-worker"*) if [ -f "$FIX/worker-$h" ]; then cat "$FIX/worker-$h"; else echo "pipe-worker-pi-$h Up 2 hours"; fi ;;
esac
exit 0
SH
cat > "$BIN/curl" <<'SH'
#!/usr/bin/env bash
case "$*" in
  *"/health/leader"*) [ -f "$FIX/pub-down" ] && exit 7; cat "$FIX/pub" ;;
  *"/api/v1/health"*) [ -f "$FIX/health-bad" ] && echo '{"database":false}' || echo '{"status":"ok","database":true}' ;;
esac
SH
cat > "$BIN/dig" <<'SH'
#!/usr/bin/env bash
ns="${@: -1}"; ns="${ns#@}"; ns="${ns%%.*}"
case "$*" in
  *" TXT "*) cat "$FIX/txt-$ns" 2>/dev/null ;;
  *" A bridge.ntlstl.dev "*) cat "$FIX/a-bridge" 2>/dev/null ;;
  *" A api.bridge.ntlstl.dev "*) cat "$FIX/a-api" 2>/dev/null ;;
esac
SH
cat > "$BIN/openssl" <<'SH'
#!/usr/bin/env bash
case "$1" in
  s_client) echo CERT ;;
  x509) cat > /dev/null   # read the pipe like the real one: otherwise s_client sometimes dies of SIGPIPE and pipefail turns it into a flaky failure
        case "$*" in *-checkend*) [ -f "$FIX/cert-bad" ] && exit 1 || exit 0 ;; *-enddate*) [ -f "$FIX/cert-none" ] || echo "notAfter=Mar  3 10:00:00 2027 GMT" ;; esac ;;
esac
SH
chmod +x "$BIN"/*

export WHITE=pi@white RED=pi@red BLUE=pi@blue GREEN=pi@green VM=u@vm VM_SSH_OPTS=""
export NAMESERVERS="ns1.reg.ru ns2.reg.ru"

# ---- two states of the world, each fully healthy
home_leads() { rm -rf "${FIX:?}"/*; : > "$FIX/ssh.log"
  printf 'ubuntu-blue Ready Leader\nubuntu-green Ready \nubuntu-red Ready Reachable\nubuntu-white Ready Reachable\n' > "$FIX/nodes"
  printf 'ubuntu-blue primary= failover= leader-site=\nubuntu-green primary= failover= leader-site=\nubuntu-red primary=true failover=active leader-site=\nubuntu-white primary= failover= leader-site=\n' > "$FIX/labels"
  printf 'bridge_backend 1/1\nbridge_caddy 1/1\nbridge_frontend 1/1\nbridgew_vpn-client 1/1\nbridgew_worker 0/0\n' > "$FIX/services"
  printf 'f|n/a|none\n' > "$FIX/vmrep"
  for ns in ns1 ns2; do echo '"epoch=4;site=pi;ts=2026-12-11T11:58:29Z"' > "$FIX/txt-$ns"; done
  printf 'HTTP/2 200\r\nx-pipe-site: pi\r\n\r\n' > "$FIX/pub"
  echo 89.207.218.46 > "$FIX/a-bridge"; echo 89.207.218.46 > "$FIX/a-api"
  echo 'bridgew: up to date (1 links, xray_client_config_0d8d94982e95)' > "$FIX/vpnsync"
  printf 'bridge_backend 0/0\nbridge_frontend 1/1\n---\npipe-worker-vm Up 3 hours\n---\n41\n---\nactive active \n' > "$FIX/vm.out"
}
vm_leads() { home_leads
  printf 'ubuntu-blue primary= failover= leader-site=\nubuntu-green primary= failover= leader-site=\nubuntu-red primary= failover= leader-site=\nubuntu-white primary=true failover= leader-site=vm\n' > "$FIX/labels"
  printf 'bridge_backend 0/0\nbridge_caddy 0/0\nbridge_frontend 0/0\nbridgew_vpn-client 1/1\n' > "$FIX/services"
  printf 't|12|streaming\n' > "$FIX/vmrep"; printf 't|1|streaming\n' > "$FIX/hrep"
  for ns in ns1 ns2; do echo '"epoch=2;site=vm;ts=2026-12-04T17:59:38Z"' > "$FIX/txt-$ns"; done
  printf 'HTTP/2 200\r\nx-pipe-site: vm\r\n\r\n' > "$FIX/pub"
  echo 89.169.132.49 > "$FIX/a-bridge"; echo 89.169.132.49 > "$FIX/a-api"
  printf 'bridge_backend 1/1\nbridge_frontend 1/1\n---\npipe-worker-vm Up 3 hours (healthy)\n---\n41\n---\nactive active \n' > "$FIX/vm.out"
}
# The state of 2026-12-25 (failback-vm.sh, then return-to-vm.sh): the VM leads; red is still the home's primary board (bridge-primary, failover=active) AND carries leader-site=vm; white has no labels; the home
# database is 0/0, so white's nightly dump is skipped on purpose and its timestamp is old.
vm_leads_home_on_red() { vm_leads
  printf 'ubuntu-blue primary= failover= leader-site=\nubuntu-green primary= failover= leader-site=\nubuntu-red primary=true failover=active leader-site=vm\nubuntu-white primary= failover= leader-site=\n' > "$FIX/labels"
  printf 'bridge_backend 0/0\nbridge_caddy 1/1\nbridge_frontend 1/1\nbridge_postgres 0/0\nbridgew_vpn-client 1/1\nbridgew_worker 0/0\n' > "$FIX/services"
  echo $(( 343 * 3600 )) > "$FIX/age_srv_backups_last-success-white"
}
V() { bash "$HERE/verify.sh" "$@" > "$T/out" 2>&1; }
rows() { grep -E "$1" "$T/out"; }
bad() { grep -E '^BAD' "$T/out" | grep -q -F "$1"; }

# ---------------------------------------------------------------- healthy worlds
home_leads; V; code=$?
[ "$code" = 0 ] && grep -q 'итого: OK [0-9]* · BAD 0' "$T/out" && ! grep -q '^BAD' "$T/out"; check "home leads after a switch (red primary, failover=active, VM stopped): everything OK, exit 0" $?
grep -q '^OK   лидер: запись на ns1.reg.ru .*epoch=4 site=pi' "$T/out" && grep -q '^OK   публичное имя: /health/leader .*pi' "$T/out" && grep -q '^OK   БД: bridgevm на red' "$T/out"; check "…it says who leads (TXT at both name servers, the public name) and that red's replica was promoted" $?
vm_leads; V; code=$?
[ "$code" = 0 ] && ! grep -q '^BAD' "$T/out" && grep -q '^OK   БД: реплика VM на red .*streaming' "$T/out" && grep -q '^OK  *VM: bridge_backend  *1/1' "$T/out"; check "the VM leads (white labelled leader-site=vm, backend 0/0 at home): everything OK, the replica streams, exit 0" $?

# ---------------------------------------------------------------- it changes nothing, reads no secret
home_leads; V
! grep -E 'docker (service (update|scale|rm|create)|node update|stack|secret create|run)|systemctl (start|stop|restart|enable|disable)|rm -|mv |iptables|promote|pg_promote|UPDATE |INSERT |DELETE |tee |>>? ?/etc|kill' "$FIX/ssh.log" | grep -v 'vpn-sync.sh --dry-run' | grep -q .; check "read-only: not one ssh command changes anything (the only vpn-sync call is its --dry-run)" $?
! grep -v 'test -f ~/.pipe/bridge.env' "$FIX/ssh.log" | grep -q -i -E 'bridge\.env|\.env|\.age |age -d|AGE_IDENTITY|token|password|secret'; check "it never reads a secret: no .env, no key, no password, no token in any command" $?
grep -q 'sudo cat /srv/backups/last-success' "$FIX/ssh.log" && ! grep -q 'cat /srv/backups/latest' "$FIX/ssh.log"; check "backups are judged by the timestamp file only, never by opening a dump" $?

# ---------------------------------------------------------------- a host that does not answer is UNK, never a crash
home_leads; touch "$FIX/down-blue"; V; code=$?
[ "$code" = 0 ] && grep -q '^UNK  ssh blue' "$T/out" && grep -q '^UNK  таймеры blue' "$T/out" && grep -q 'итого' "$T/out"; check "blue down: UNK for what lives there, the run completes, exit 0 (nothing BAD)" $?
home_leads; touch "$FIX/down-white" "$FIX/down-red" "$FIX/down-blue"; V; code=$?
[ "$code" = 0 ] && grep -q '^UNK  swarm .*ни один менеджер' "$T/out" && grep -q 'итого' "$T/out"; check "no manager answers: said so (UNK), still completes — the first minutes of a real outage" $?
home_leads; touch "$FIX/down-white"; V; grep -q '^OK   swarm: кворум' "$T/out"; check "white down: the quorum is read from another manager (red)" $?
home_leads; touch "$FIX/pub-down"; V; code=$?; grep -q '^UNK  публичное имя' "$T/out" && [ "$code" = 0 ]; check "the public name does not answer from here: UNK with what to try, not a crash" $?

# ---------------------------------------------------------------- labels, leadership, DNS
home_leads; printf 'ubuntu-red primary=true failover=active leader-site=\nubuntu-white primary=true failover= leader-site=\nubuntu-blue primary= failover= leader-site=\n' > "$FIX/labels"; V; code=$?
[ "$code" = 1 ] && bad 'метка bridge-primary' && grep -q 'ровно один' "$T/out"; check "two nodes labelled bridge-primary → BAD, exit 1" $?
home_leads; printf 'ubuntu-red primary=true failover=active leader-site=vm\nubuntu-white primary= failover= leader-site=\n' > "$FIX/labels"; V
bad 'метки leader-site и failover' && grep -q 'label-rm leader-site' "$T/out"; check "leader-site AND failover=active together (the 2026-12-11 drill's trap) → BAD, with the command that fixes it" $?
# the same labels judged by WHO LEADS (the check used to be blind: `head -1` of the empty captures hid the label, and a rule that was only right for «home leads» was in the code)
vm_leads_home_on_red; V; code=$?
[ "$code" = 0 ] && ! grep -q '^BAD' "$T/out" && grep -q '^OK   метки leader-site и failover .*VM.*резерв на ubuntu-red' "$T/out"; check "the VM leads and red (the home's primary board) holds leader-site=vm AND failover=active on the SAME node (what return-to-vm.sh leaves) → OK, nothing BAD, exit 0" $?
grep -q '^OK   метка bridge-primary .*failover=active на ubuntu-red; leader-site=vm' "$T/out"; check "…and the bridge-primary row now shows the leader-site label too (it was always empty before)" $?
vm_leads_home_on_red; printf 'ubuntu-blue primary= failover= leader-site=\nubuntu-green primary= failover= leader-site=\nubuntu-red primary=true failover=active leader-site=\nubuntu-white primary= failover= leader-site=vm\n' > "$FIX/labels"; V; code=$?
[ "$code" = 1 ] && bad 'метки leader-site и failover' && grep -q 'на разных узлах' "$T/out"; check "the VM leads but leader-site sits on white and failover=active on red → BAD (two stories about who is main)" $?
home_leads; printf 'ubuntu-blue primary= failover= leader-site=\nubuntu-green primary= failover= leader-site=\nubuntu-red primary=true failover=active leader-site=vm\nubuntu-white primary= failover= leader-site=\n' > "$FIX/labels"; V
bad 'метки leader-site и failover' && grep -q 'label-rm leader-site ubuntu-red' "$T/out"; check "the home leads and the labels are listed with empty ones FIRST (blue, green): still BAD — the trap is seen, and the command names the node" $?
home_leads; echo '"epoch=3;site=vm;ts=x"' > "$FIX/txt-ns2"; V; bad 'лидер: серверы имён согласны' ; check "the two name servers disagree → BAD" $?
home_leads; printf 'HTTP/2 200\r\nx-pipe-site: vm\r\n\r\n' > "$FIX/pub"; V; bad 'публичное имя: /health/leader' && grep -q 'два лидера' "$T/out"; check "the public name answers as the VM while the record says pi → BAD (resolver cache or two leaders)" $?
home_leads; printf 'HTTP/2 503\r\nx-pipe-site: pi\r\n\r\n' > "$FIX/pub"; V; bad 'HTTP 503'; check "/health/leader 503 → BAD" $?
home_leads; touch "$FIX/health-bad"; V; bad 'bridge: /health'; check "/health without \"database\":true → BAD" $?
home_leads; echo 89.169.132.49 > "$FIX/a-bridge"; V; bad 'DNS: bridge.ntlstl.dev' && grep -q 'flip.sh pi' "$T/out"; check "the A record still points at the VM while the home leads → BAD, flip.sh named" $?
vm_leads; printf 'bridge_backend 1/1\nbridge_caddy 1/1\nbridge_frontend 1/1\nbridgew_vpn-client 1/1\n' > "$FIX/services"; V; bad 'сервис bridge_backend' && grep -q 'два лидера' "$T/out"; check "the VM leads but the home backend runs → BAD (two leaders)" $?
home_leads; printf 'bridge_backend 0/0\nbridge_caddy 1/1\nbridge_frontend 1/1\nbridgew_vpn-client 1/1\n' > "$FIX/services"; V; bad 'сервис bridge_backend'; check "home leads but its backend is at 0 → BAD" $?

# ---------------------------------------------------------------- replicas
vm_leads; printf 't|2000|none\n' > "$FIX/vmrep"; V; bad 'БД: реплика VM на red' && grep -q 'потеряет данные' "$T/out"; check "the VM leads and its replica on red is not streaming and old → BAD" $?
home_leads; printf 't|5|streaming\n' > "$FIX/vmrep"; V; bad 'БД: bridgevm на red'; check "home leads but red's database is still a replica → BAD" $?
vm_leads; printf 'f|n/a|none\n' > "$FIX/vmrep"; V; bad 'БД: bridgevm на red' && grep -q 'Не запускайте стек VM' "$T/out"; check "the VM leads but red's replica was promoted → BAD (a promotion that must not be kept)" $?
home_leads; rm "$FIX/vmrep"; V; grep -q '^UNK  БД: реплика базы VM' "$T/out"; check "no replica container on red → UNK with how to rebuild" $?
home_leads; printf 'ubuntu-red primary= failover= leader-site=\nubuntu-white primary=true failover= leader-site=\n' > "$FIX/labels"; printf 't|5|streaming\n' > "$FIX/vmrep"; printf 't|1|streaming\n' > "$FIX/hrep"; V; code=$?
! grep -q '^BAD' "$T/out" && grep -q '^OK  *БД: bridgevm на red .*дом лидирует с white' "$T/out" && grep -q '^OK  *БД: реплика white на red' "$T/out"; check "the usual home state (white primary, red replicates both): replicas streaming → OK, nothing BAD" $?

# ---------------------------------------------------------------- backups, timers, vpn-client, certificates, disks, workers
home_leads; echo $(( 40 * 3600 )) > "$FIX/age_srv_backups_last-success"; V; bad 'бэкап: дамп white' || bad 'бэкап: копия white на red'; check "a backup older than 30 h → BAD (white's and red's pulled copy are both read)" $?
# white's dump is skipped ON PURPOSE while the VM leads and the home database is exactly 0/0 (backup.sh says «skipped»): an old timestamp there is not a failure
vm_leads_home_on_red; V; code=$?
grep -q '^OK   бэкап: дамп white .*не снимается намеренно' "$T/out" && ! bad 'бэкап: дамп white'; check "the VM leads, bridge_postgres 0/0, white's dump is 343 h old → OK, said to be skipped on purpose (it was a false BAD)" $?
grep -q '^OK   бэкап: копия дампа VM на red' "$T/out"; check "…and the VM's dump pulled to red, the real backup, is still judged by its age" $?
vm_leads_home_on_red; echo $(( 40 * 3600 )) > "$FIX/age_srv_backups-vm_last-success"; V; bad 'бэкап: копия дампа VM на red'; check "…so when THAT one is old it is BAD" $?
vm_leads_home_on_red; printf 'bridge_backend 0/0\nbridge_caddy 1/1\nbridge_frontend 1/1\nbridge_postgres 1/1\nbridgew_vpn-client 1/1\n' > "$FIX/services"; V; bad 'бэкап: дамп white'; check "the home database RUNS (1/1) and white's dump is old → still BAD (the skip is only for an explicit 0/0)" $?
home_leads; printf 'bridge_backend 1/1\nbridge_caddy 1/1\nbridge_frontend 1/1\nbridge_postgres 0/0\nbridgew_vpn-client 1/1\n' > "$FIX/services"; echo $(( 343 * 3600 )) > "$FIX/age_srv_backups_last-success-white"; V; bad 'бэкап: дамп white'; check "the HOME leads with its database at 0/0 and an old dump → BAD (not a state in which the skip is right)" $?
home_leads; touch "$FIX/ts-missing"; V; code=$?; grep -q '^UNK  бэкап: дамп white' "$T/out" && ! bad 'бэкап' && [ "$code" = 0 ]; check "a backup timestamp that cannot be read → UNK (not a «999999 h old» BAD)" $?
home_leads; echo $(( 3 * 3600 )) > "$FIX/age_srv_backups-vm_last-success"; V; grep -q '^OK   бэкап: копия дампа VM на red .*3 ч' "$T/out"; check "a fresh backup is OK and says its age" $?
home_leads; touch "$FIX/timer-down-red-pipe-backup-pull"; V; bad 'таймеры red' && grep -q 'infra/backup/install-pull.sh' "$T/out"; check "an inactive timer → BAD, naming the installer that puts it back" $?
home_leads; touch "$FIX/timer-down-blue-pipe-primary-watch"; V; bad 'таймеры blue' && grep -q 'infra/monitor/install.sh' "$T/out"; check "the watch on blue not active → BAD, install.sh named" $?
home_leads; echo 'bridgew: would swap xray_client_config_aaa → xray_client_config_bbb (2 links)' > "$FIX/vpnsync"; V; bad 'vpn-client = страница VPN'; check "vpn-client behind the VPN page (vpn-sync --dry-run would swap) → BAD" $?
home_leads; : > "$FIX/vpnsync"; V; grep -q '^UNK  vpn-client = страница VPN .*не установлен' "$T/out"; check "vpn-sync not installed → UNK pointing at its installer" $?
home_leads; echo 'bridge did not answer (curl: (7)) — every vpn-client keeps the config it has' > "$FIX/vpnsync"; V; grep -q '^UNK  vpn-client' "$T/out" && ! bad 'vpn-client'; check "bridge not answering the pool → UNK, not BAD (the proxy keeps its last config)" $?
home_leads; touch "$FIX/cert-bad"; V; bad 'сертификат' && grep -q 'certs.sh' "$T/out"; check "a certificate that expires within 14 days → BAD" $?
home_leads; touch "$FIX/cert-none"; V; grep -q '^UNK  сертификат' "$T/out"; check "a certificate that cannot be read → UNK" $?
home_leads; echo 91 > "$FIX/disk-red"; V; bad 'диск red' && grep -q 'docker system df' "$T/out"; check "a disk at 91 % → BAD" $?
home_leads; echo 'pipe-worker-pi-green Exited (1) 2 hours ago' > "$FIX/worker-green"; V; bad 'воркер на green'; check "a worker container that is not Up → BAD" $?
home_leads; echo 'pipe-worker-pi-green Up 2 hours' > "$FIX/worker-green"; V; grep -q '^OK   воркер на green' "$T/out"; check "a running worker is OK" $?

home_leads; touch "$FIX/plain-env"; V; grep -q '^OK  *секреты на red .*red сейчас основная' "$T/out"; check "red primary + plain bridge.env on it → OK (it needs it to run)" $?
vm_leads; touch "$FIX/plain-env"; V; bad 'секреты на red' && grep -q 'shred -u' "$T/out"; check "the plain bridge.env left on red while it is NOT primary → BAD, shred hint" $?
home_leads; V; grep -q '^OK  *секреты на red .*bridge.env.age' "$T/out"; check "only the encrypted copy on red → OK" $?
home_leads; V; ! grep -E 'cat .*bridge\.env' "$FIX/ssh.log" | grep -q .; check "…and the secrets file is only tested for existence, never read" $?

# ---------------------------------------------------------------- the VM and the tunnel
home_leads; touch "$FIX/down-vm"; V; code=$?; grep -q '^UNK  VM: ssh' "$T/out" && [ "$code" = 0 ]; check "the VM does not answer ssh: one attempt, UNK (and it says to read §Г if the public name is down too)" $?
[ "$(grep -c '^vm ::' "$FIX/ssh.log")" = 1 ]; check "…and the VM was asked exactly ONCE (its sshd drops connections; no retry loop)" $?
home_leads; SKIP_VM=1 V; ! grep -q '^vm ::' "$FIX/ssh.log" && grep -q 'SKIP_VM=1' "$T/out"; check "SKIP_VM=1: the VM is not contacted at all" $?
home_leads; printf 'bridge_backend 1/1\nbridge_frontend 1/1\n---\npipe-worker-vm Up 3 hours\n---\n41\n---\nactive active \n' > "$FIX/vm.out"; V; bad 'VM: bridge_backend' && grep -q 'Не поднимайте стек VM' "$T/out"; check "the VM's backend runs while the home leads → BAD, «do not start the VM's stack»" $?
home_leads; printf 'bridge_backend 0/0\n---\n---\n77\n---\ninactive active \n' > "$FIX/vm.out"; V; bad 'VM: воркер' && bad 'VM: таймеры'; check "the VM's worker down and a timer inactive → BAD" $?
home_leads; printf 'bridge_backend 0/0\n---\npipe-worker-vm Up 1 hour\n---\n93\n---\nactive active \n' > "$FIX/vm.out"; V; bad 'диск VM'; check "the VM's disk at 93 % → BAD" $?
vm_leads; echo 900 > "$FIX/hs-age"; V; bad 'WireGuard red↔VM'; check "the VM leads and the tunnel's handshake is old → BAD" $?
home_leads; echo 900 > "$FIX/hs-age"; V; grep -q '^UNK  WireGuard' "$T/out" && ! bad 'WireGuard'; check "the home leads and the tunnel is quiet → UNK (normal while the VM is off)" $?

# ---------------------------------------------------------------- the report
home_leads; echo $(( 40 * 3600 )) > "$FIX/age_srv_backups_last-success"; V; code=$?
[ "$code" = 1 ] && grep -q '^ЧТО ДЕЛАТЬ' "$T/out" && grep -q -E '^\[BAD\] бэкап' "$T/out" && grep -q -E '^      → ' "$T/out"; check "a BAD row is repeated under «ЧТО ДЕЛАТЬ» with its arrow-hint, exit 1" $?
home_leads; echo $(( 40 * 3600 )) > "$FIX/age_srv_backups_last-success"; V --brief; ! grep -q '^OK ' "$T/out" && grep -q '^BAD' "$T/out"; check "--brief: only the rows that are not OK" $?
home_leads; V; ! grep -q 'ЧТО ДЕЛАТЬ' "$T/out"; check "a healthy run has no «ЧТО ДЕЛАТЬ» section" $?
V --nonsense; [ "$?" = 2 ]; check "an unknown argument is refused (exit 2)" $?

echo; echo "$PASS passed, $FAILED failed"; [ "$FAILED" -eq 0 ]
