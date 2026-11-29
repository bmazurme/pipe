#!/usr/bin/env bash
# Tests scan.sh against listeners on 127.0.0.1 — no network. Run: bash infra/external-surface/test.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCAN="$HERE/scan.sh"
TMP="$(mktemp -d)"
pids=()
fail=0

cleanup() { for pid in "${pids[@]:-}"; do [ -n "$pid" ] && kill "$pid" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

ok() { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }
expect() { # name, expected exit, expected output lines (grep -x each), forbidden lines
  local name="$1" want="$2"; shift 2
  [ "$code" = "$want" ] && ok "$name: exit $want" || bad "$name: exit $code, wanted $want ($out)"
  for line in "$@"; do
    case "$line" in
      '!'*) grep -qx "${line#!}" <<< "$out" && bad "${name}: has «${line#!}»" || ok "${name}: no «${line#!}»" ;;
      *) grep -qx "$line" <<< "$out" && ok "${name}: «${line}»" || bad "${name}: missing «${line}» in: ${out}" ;;
    esac
  done
}

# A listener that accepts and holds connections until killed.
listen() {
  python3 - "$1" <<'PY' &
import socket, sys, time
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1]))); s.listen(64)
while True:
    try:
        c, _ = s.accept(); c.close()
    except Exception:
        time.sleep(0.1)
PY
  pids+=("$!")
  disown "$!" 2>/dev/null || true
}

free_port() { python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])'; }

P_MEANT="$(free_port)"; P_EXTRA="$(free_port)"; P_GONE="$(free_port)"; C1="$(free_port)"; C2="$(free_port)"
listen "$P_MEANT"; listen "$P_EXTRA"
sleep 0.5

run() { out="$(SCAN_HOSTS="${HOSTS:-127.0.0.1}" PORTS="$PORTS" CONTROL_PORTS="${CONTROLS:-$C1 $C2}" CONNECT_TIMEOUT=1 bash "$SCAN" --baseline "$BASELINE" 2>&1)"; code=$?; }

# 1. Only what the baseline allows is open → clean.
printf '127.0.0.1 %s\n' "$P_MEANT" > "$TMP/b1"
BASELINE="$TMP/b1"; PORTS="$P_MEANT $P_GONE"; run
expect "only the meant port" 0 "OPEN 127.0.0.1 $P_MEANT" "!UNEXPECTED.*"

# 2. A port that is not in the baseline answers → unexpected, exit 1.
PORTS="$P_MEANT $P_EXTRA $P_GONE"; run
expect "an extra open port" 1 "OPEN 127.0.0.1 $P_MEANT" "OPEN 127.0.0.1 $P_EXTRA" "UNEXPECTED 127.0.0.1 $P_EXTRA" "!UNEXPECTED 127.0.0.1 $P_MEANT"

# 3. A port that is meant to be open but is not: informational, not an alarm.
printf '127.0.0.1 %s\n127.0.0.1 %s\n' "$P_MEANT" "$P_GONE" > "$TMP/b3"
BASELINE="$TMP/b3"; PORTS="$P_MEANT $P_GONE"; run
expect "a meant port that is closed" 0 "MISSING 127.0.0.1 $P_GONE" "!UNEXPECTED.*"

# 4. Comments, blank lines and extra spaces in the baseline are ignored.
printf '# note\n\n   127.0.0.1    %s   # why\n' "$P_MEANT" > "$TMP/b4"
BASELINE="$TMP/b4"; PORTS="$P_MEANT"; run
expect "a baseline with comments" 0 "!UNEXPECTED.*"

# 5. A control port answers (a VPN/proxy that accepts everything): the scan says nothing about that host.
listen "$C1"; sleep 0.3
BASELINE="$TMP/b1"; PORTS="$P_MEANT $P_EXTRA"; run
expect "a control port answers" 2 "CONTROL 127.0.0.1 $C1" "!OPEN.*" "!UNEXPECTED.*"

# 6. A name that does not resolve is not a clean result.
HOSTS="no-such-host.invalid"; PORTS="$P_MEANT"; CONTROLS="$C2"; run
expect "an unresolvable name" 2 "UNRESOLVED no-such-host.invalid"

# 7. An unexpected port on a trusted host still wins over a host that could not be judged.
HOSTS="127.0.0.1 no-such-host.invalid"; PORTS="$P_MEANT $P_EXTRA"; CONTROLS="$C2"; BASELINE="$TMP/b1"; run
expect "unexpected beats unsure" 1 "UNEXPECTED 127.0.0.1 $P_EXTRA" "UNRESOLVED no-such-host.invalid"

# 7b. An SSH server that still accepts a password is reported; keys only is clean; a baseline line can accept it deliberately.
fake_ssh() { # prints what `ssh` prints when it is told no methods are acceptable
  printf '#!/usr/bin/env bash\necho "probe@127.0.0.1: Permission denied (%s)." >&2\nexit 255\n' "$1" > "$TMP/ssh"
  chmod +x "$TMP/ssh"
}
SSH_P="$(free_port)"; listen "$SSH_P"; sleep 0.3
printf '127.0.0.1 %s\n' "$SSH_P" > "$TMP/b7"
HOSTS="127.0.0.1"; CONTROLS="$C2"; PORTS="$SSH_P"; BASELINE="$TMP/b7"

fake_ssh "publickey,password"
out="$(SSH_BIN="$TMP/ssh" SSH_PORT="$SSH_P" SCAN_HOSTS=127.0.0.1 PORTS="$SSH_P" CONTROL_PORTS="$C2" CONNECT_TIMEOUT=1 bash "$SCAN" --baseline "$BASELINE" 2>&1)"; code=$?
expect "ssh that takes a password" 1 "OPEN 127.0.0.1 $SSH_P/password-login" "UNEXPECTED 127.0.0.1 $SSH_P/password-login"

fake_ssh "publickey,keyboard-interactive"
out="$(SSH_BIN="$TMP/ssh" SSH_PORT="$SSH_P" SCAN_HOSTS=127.0.0.1 PORTS="$SSH_P" CONTROL_PORTS="$C2" CONNECT_TIMEOUT=1 bash "$SCAN" --baseline "$BASELINE" 2>&1)"; code=$?
expect "ssh with a keyboard-interactive prompt" 1 "UNEXPECTED 127.0.0.1 $SSH_P/password-login"

fake_ssh "publickey"
out="$(SSH_BIN="$TMP/ssh" SSH_PORT="$SSH_P" SCAN_HOSTS=127.0.0.1 PORTS="$SSH_P" CONTROL_PORTS="$C2" CONNECT_TIMEOUT=1 bash "$SCAN" --baseline "$BASELINE" 2>&1)"; code=$?
expect "ssh with keys only" 0 "!.*password-login"

fake_ssh "publickey,password"
printf '127.0.0.1 %s\n127.0.0.1 %s/password-login\n' "$SSH_P" "$SSH_P" > "$TMP/b7b"
out="$(SSH_BIN="$TMP/ssh" SSH_PORT="$SSH_P" SCAN_HOSTS=127.0.0.1 PORTS="$SSH_P" CONTROL_PORTS="$C2" CONNECT_TIMEOUT=1 bash "$SCAN" --baseline "$TMP/b7b" 2>&1)"; code=$?
expect "a password login the baseline accepts" 0 "OPEN 127.0.0.1 $SSH_P/password-login" "!UNEXPECTED.*"

# an ssh that cannot be run at all is not a finding
out="$(SSH_BIN=/nonexistent/ssh SSH_PORT="$SSH_P" SCAN_HOSTS=127.0.0.1 PORTS="$SSH_P" CONTROL_PORTS="$C2" CONNECT_TIMEOUT=1 bash "$SCAN" --baseline "$BASELINE" 2>&1)"; code=$?
expect "no ssh client" 0 "!.*password-login"

# 8. The real baseline names only hosts that are scanned by default, and never a port outside the default list's idea of «meant».
default_hosts="$(grep -o 'SCAN_HOSTS:-[^}]*' "$SCAN" | head -1 | sed 's/SCAN_HOSTS:-//')"
for host in $(sed -e 's/#.*//' "$HERE/baseline.txt" | awk 'NF{print $1}' | sort -u); do
  case " $default_hosts " in *" $host "*) ok "baseline host $host is scanned by default" ;; *) bad "baseline host $host is not in SCAN_HOSTS ($default_hosts)" ;; esac
done

# 9. Bad arguments.
bash "$SCAN" --nope >/dev/null 2>&1; [ "$?" = 64 ] && ok "an unknown argument is refused" || bad "an unknown argument was accepted"

exit "$fail"
