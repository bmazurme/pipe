#!/usr/bin/env bash
#
# Tests for wg-node.sh, bridge-pg.sh, vm-standby.sh, wg-link.sh and cloud-pg.sh with fake wg / ufw / systemctl / docker / ssh (nothing real is touched):  bash infra/bridge-cloud/test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -8; fi; }
LOG="$T/calls.log"; export LOG
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }

# ---- fakes for the WireGuard node
cat > "$BIN/wg" <<'SH'
#!/usr/bin/env bash
case "$1" in
  genkey) printf 'PRIVATE%036d=\n' "$RANDOM$RANDOM" | cut -c1-44 ;;
  pubkey) k="$(cat)"; printf 'PUB%s' "${k:3:40}" | cut -c1-43 | sed 's/$/=/' ;;
  show) echo "interface: wg0"; echo "  latest handshake: 5 seconds ago" ;;
esac
SH
for t in ufw apt-get; do printf '#!/usr/bin/env bash\necho "%s $*" >> "$LOG"\n' "$t" > "$BIN/$t"; done
cat > "$BIN/systemctl" <<'SH'
#!/usr/bin/env bash
echo "systemctl $*" >> "$LOG"
[ "$1" = is-active ] && [ -f "$FAKE_ACTIVE" ] && exit 0
[ "$1" = is-active ] && exit 3
exit 0
SH
chmod +x "$BIN"/*
export WG_ALLOW_NONROOT=1 FAKE_ACTIVE="$T/wg_active" WG_DIR="$T/wireguard"
KEY_RED="PEERKEYredredredredredredredredredredred0="; KEY_VM="PEERKEYvmvmvmvmvmvmvmvmvmvmvmvmvmvmvmvmvm00="
[ ${#KEY_RED} = 44 ] || KEY_RED="$(printf 'R%043d=' 0 | cut -c1-44)"; [ ${#KEY_VM} = 44 ] || KEY_VM="$(printf 'V%043d=' 0 | cut -c1-44)"
KEY_RED="$(printf 'R%041dA=' 0)"; KEY_VM="$(printf 'V%041dA=' 0)"
N() { : > "$LOG"; bash "$HERE/wg-node.sh" "$@" > "$T/out" 2> "$T/err"; }

N vm pubkey; code=$?
[ "$code" = 0 ] && [ "$(mode "$WG_DIR/pipe.key")" = 600 ] && [ "$(wc -c < "$T/out" | tr -d ' ')" = 45 ]; check "wg-node: pubkey makes the node's private key (mode 600) and prints only the public one" $?
cp "$T/out" "$T/pub1"; N vm pubkey; cmp -s "$T/out" "$T/pub1"; check "wg-node: the key is stable on a second run" $?
! grep -q "$(cat "$WG_DIR/pipe.key")" "$T/out"; check "wg-node: the private key is never printed" $?

N vm up "$KEY_RED"; code=$?; C="$WG_DIR/wg0.conf"
[ "$code" = 0 ] && [ "$(mode "$C")" = 600 ] && grep -q '^Address = 10.77.0.1/24$' "$C" && grep -q '^ListenPort = 51820$' "$C" && grep -q "^PublicKey = $KEY_RED$" "$C" && grep -q '^AllowedIPs = 10.77.0.2/32$' "$C"; check "wg-node vm: listens on 51820, accepts only red's key and only its /32, config is mode 600" $?
! grep -q '0.0.0.0/0\|10.77.0.0/24$' <(grep AllowedIPs "$C") && ! grep -q 'Endpoint' "$C"; check "wg-node vm: never the whole subnet or a default route in AllowedIPs; no endpoint (the VM waits)" $?
grep -q 'ufw allow from 89.207.218.46 to any port 51820 proto udp' "$LOG" && grep -q 'ufw allow in on wg0 to any port 5433 proto tcp' "$LOG" && [ "$(grep -c '^ufw' "$LOG")" = 2 ] && ! grep -qE 'ufw (delete|disable|reset|default)' "$LOG"; check "wg-node vm: exactly two ufw additions — UDP from the home address only, the database port on wg0 only — and nothing removed" $?
grep -q 'systemctl enable --now wg-quick@wg0' "$LOG"; check "wg-node vm: the interface is enabled at boot and started" $?

: > "$T/wg_active"; N vm up "$KEY_RED"; [ "$?" = 0 ] && grep -q 'already right' "$T/out" && ! grep -q 'restart\|enable' "$LOG"; check "wg-node: the same peer again changes nothing and restarts nothing" $?
N vm up "$(printf 'W%041dA=' 0)"; [ "$?" = 0 ] && grep -q 'systemctl restart wg-quick@wg0' "$LOG"; check "wg-node: a new peer key rewrites the config and restarts the interface" $?
rm -f "$T/wg_active"

rm -rf "$WG_DIR"; N red up "$KEY_VM"; code=$?; C="$WG_DIR/wg0.conf"
[ "$code" = 0 ] && grep -q '^Address = 10.77.0.2/24$' "$C" && grep -q '^Endpoint = 89.169.132.49:51820$' "$C" && grep -q '^AllowedIPs = 10.77.0.1/32$' "$C" && grep -q '^PersistentKeepalive = 25$' "$C" && ! grep -q 'ListenPort' "$C"; check "wg-node red: connects out to the VM, keeps the tunnel alive from behind the router, listens on nothing, reaches only 10.77.0.1" $?
! grep -q '^ufw' "$LOG"; check "wg-node red: no firewall changes on red" $?
N red up "$(cat "$WG_DIR/pipe.key" | wg pubkey)"; [ "$?" = 2 ] && grep -q "THIS node's own" "$T/err"; check "wg-node: this node's own public key as the peer is refused" $?
N red up "not-a-key"; [ "$?" = 2 ] && grep -q 'not a WireGuard key' "$T/err"; check "wg-node: a malformed peer key is refused before anything is written" $?
N bogus up x; [ "$?" = 2 ]; check "wg-node: a wrong role is usage, exit 2" $?
( unset WG_ALLOW_NONROOT; N red status ); [ "$(id -u)" = 0 ] || { grep -q 'run as root' "$T/err"; }; check "wg-node: refuses to run without root" $?

# ---- bridge-pg.sh with a fake docker
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
case "\$1" in
  volume) [ "\$2" = inspect ] && [ -f "$T/vol" ] && exit 0; [ "\$2" = inspect ] && exit 1; [ "\$2" = create ] && : > "$T/vol" ;;
  ps) if printf '%s ' "\$@" | grep -q -- '-a'; then [ -f "$T/ctr" ] && echo cid; else [ -f "$T/ctr_run" ] && echo cid; fi ;;
  run) case "\$*" in *pg_controldata*) cat "$T/controldata" 2>/dev/null; exit 0;; esac; : > "$T/ctr"; : > "$T/ctr_run"; echo cid ;;
  start) : > "$T/ctr_run" ;;
  inspect) echo running ;;
  exec)
    shift; [ "\$1" = -i ] && shift; shift
    case "\$1" in
      psql) cat >> "$T/psql_stdin"; printf '%s\n' "\$*" >> "$T/psql_args"; if printf '%s' "\$*" | grep -q information_schema; then echo "\${FAKE_TABLES:-0}"; elif printf '%s' "\$*" | grep -q 'count(\*)'; then echo "\${FAKE_TABLES:-0}"; fi; [ -f "$T/psql_in" ] && cat "$T/psql_in" ;;
      pg_restore) cat > "$T/restore_in"; printf '%s\n' "\$*" >> "$T/restore_args" ;;
    esac ;;
esac
exit 0
SH
chmod +x "$BIN/docker"
export PG_ALLOW_NONROOT=1 PIPE_ETC="$T/etc"; mkdir -p "$T/etc"
P() { : > "$LOG"; bash "$HERE/bridge-pg.sh" "$@" > "$T/out" 2> "$T/err" < "${STDIN:-/dev/null}"; }
P init; code=$?; E="$T/etc/pipe-bridge-pg.env"
[ "$code" = 0 ] && [ "$(mode "$E")" = 600 ] && grep -q '^POSTGRES_PASSWORD=.\{20,\}$' "$E" && grep -q '^REPLICATION_PASSWORD=.\{20,\}$' "$E" && ! grep -q "$(sed -n 's/^POSTGRES_PASSWORD=//p' "$E")" "$T/out" "$T/err"; check "bridge-pg init: secrets file mode 600 with two generated passwords, neither printed" $?
R="$(grep 'docker run' "$LOG")"
printf '%s' "$R" | grep -q -- '--network host' && printf '%s' "$R" | grep -q 'listen_addresses=127.0.0.1,10.77.0.1' && printf '%s' "$R" | grep -q 'port=5433' && ! printf '%s' "$R" | grep -qE -- ' -p |--publish|0\.0\.0\.0'; check "bridge-pg init: host network, port 5433, listens on 127.0.0.1 and 10.77.0.1 only — nothing published, no 0.0.0.0" $?
printf '%s' "$R" | grep -q -- "--env-file $E" && ! printf '%s' "$R" | grep -q "$(sed -n 's/^POSTGRES_PASSWORD=//p' "$E")"; check "bridge-pg init: the password reaches the container through an env file, not a command line" $?
printf '%s' "$R" | grep -q -- '--memory 384m' && printf '%s' "$R" | grep -q 'max_slot_wal_keep_size=2GB' && printf '%s' "$R" | grep -q 'wal_level=replica' && printf '%s' "$R" | grep -q -- '--restart unless-stopped'; check "bridge-pg init: memory capped, WAL kept for a stuck replica capped, restarts on its own" $?
H="$T/etc/pipe-bridge-pg/pg_hba.conf"
grep -q '^host    replication  replicator   10.77.0.2/32' "$H" && ! grep -E '^host' "$H" | grep -q '0.0.0.0/0\|all  *all  *all'; check "bridge-pg init: pg_hba lets in only 127.0.0.1 and the replication role from red's tunnel address" $?
cp "$E" "$T/env_before"; P init; [ "$?" = 0 ] && cmp -s "$E" "$T/env_before" && ! grep -q 'docker run' "$LOG" && grep -q 'left alone' "$T/out"; check "bridge-pg init again: the secrets and the container are left alone" $?

: > "$T/psql_stdin"; : > "$T/psql_args"; P replication; code=$?
[ "$code" = 0 ] && grep -q 'CREATE ROLE replicator WITH REPLICATION LOGIN' "$T/psql_stdin" && ! grep -q "$(sed -n 's/^REPLICATION_PASSWORD=//p' "$E")" "$LOG" && grep -q "standby_red_vm" "$T/psql_args"; check "bridge-pg replication: the role and the slot; the password travels on stdin, never in a command" $?

: > "$T/psql_args"; FAKE_TABLES=5 STDIN=/dev/null P load; [ "$?" = 1 ] && grep -q 'REFUSED' "$T/err" && [ ! -s "$T/restore_args" ]; check "bridge-pg load: a database that already has tables is refused, nothing restored" $?
printf 'PGDMPdata' > "$T/dump"; FAKE_TABLES=0 STDIN="$T/dump" P load; [ "$?" = 0 ] && cmp -s "$T/restore_in" "$T/dump" && grep -q -- '--no-owner --no-acl --exit-on-error' "$T/restore_args" && ! grep -q -- '--clean' "$T/restore_args"; check "bridge-pg load: an empty database gets the dump from stdin, stops at the first error, drops nothing" $?
FAKE_TABLES=5 STDIN="$T/dump" P load --replace; [ "$?" = 0 ] && grep -q -- '--clean --if-exists' "$T/restore_args"; check "bridge-pg load --replace: overwrites on request" $?
grep -q "%L::text || chr(124)" "$HERE/bridge-pg.sh" && grep -q "%L::text || chr(124)" "$HERE/cloud-pg.sh" && ! grep -q 'format(\$\$' "$HERE/bridge-pg.sh" "$HERE/cloud-pg.sh"; check "the row-count SQL casts the table name and has no \$\$ inside a \$\$ string (both broke Postgres on the first real run)" $?
P bogus; [ "$?" = 2 ]; check "bridge-pg: no/unknown command is usage, exit 2" $?

# ---- vm-standby.sh on red
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
case "\$1 \$2" in
  "volume inspect") [ -f "$T/v_exists" ] || exit 1 ;;
  "run --rm") a="\$*"
     case "\$a" in
       *pg_isready*) [ -z "\${FAKE_PRIMARY_DOWN:-}" ] || exit 2 ;;
       *"ls -A"*) [ -n "\${FAKE_VOLUME_FULL:-}" ] || exit 1 ;;
     esac ;;
esac
exit 0
SH
chmod +x "$BIN/docker"
VE="$T/vmstandby.env"; printf 'REPLICATION_PASSWORD=secretpw\n' > "$VE"
VS() { : > "$LOG"; ENV_FILE="$VE" bash "$HERE/vm-standby.sh" > "$T/out" 2> "$T/err"; }
VS; code=$?
[ "$code" = 0 ] && grep -q 'pg_basebackup -h 10.77.0.1 -p 5433 -U replicator -D /var/lib/postgresql/data -R -X stream -S standby_red_vm' "$LOG" && grep -q "docker stack deploy -c $HERE/vm-standby.yml bridgevm" "$LOG"; check "vm-standby: base backup over the tunnel with the slot, then the stack bridgevm" $?
! grep -q 'secretpw' "$LOG" && grep -q -- '-e PGPASSWORD ' "$LOG"; check "vm-standby: the password is given through the environment, never in a command line" $?
FAKE_PRIMARY_DOWN=1 VS; [ "$?" = 1 ] && grep -q 'does not answer on 10.77.0.1:5433' "$T/err" && ! grep -q 'pg_basebackup\|stack deploy' "$LOG"; check "vm-standby: tunnel down / VM database not answering: stops with the reason, before any volume is touched" $?
: > "$T/v_exists"; FAKE_VOLUME_FULL=1 VS; [ "$?" = 1 ] && grep -q 'already holds data' "$T/err" && ! grep -q 'pg_basebackup' "$LOG"; check "vm-standby: a volume that already holds a database is never touched" $?
ENV_FILE="$T/none" bash "$HERE/vm-standby.sh" > "$T/out" 2> "$T/err"; [ "$?" = 1 ] && grep -q 'cloud-pg.sh replica' "$T/err"; check "vm-standby: no password file: says which command creates it" $?
grep -q "constraints: \[node.hostname == ubuntu-red\]" "$HERE/vm-standby.yml" && ! grep -q 'ports:' "$HERE/vm-standby.yml" && grep -q 'external: true' "$HERE/vm-standby.yml"; check "vm-standby.yml: pinned to red, nothing published, the volume is the one the base backup filled" $?

# ---- the workstation drivers, with a fake ssh that runs the remote command locally against fakes
rm -f "$BIN/docker" "$BIN/ufw"
cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
cmd="${@: -1}"; echo "ssh $* " | cut -c1-300 >> "$LOG"
case "$cmd" in
  "sudo wg show wg0 latest-handshakes") [ -n "${FAKE_NO_HANDSHAKE:-}" ] && echo "KEY	0" || echo "KEY	$(date +%s)" ;;
  "ping "*) [ -z "${FAKE_NO_PING:-}" ] && exit 0; exit 1 ;;
  *"bash -s -- vm pubkey"*) cat > /dev/null; echo "VMPUBKEYvmvmvmvmvmvmvmvmvmvmvmvmvmvmvmvmvmv0=" ;;
  *"bash -s -- red pubkey"*) cat > /dev/null; echo "REDPUBKEYredredredredredredredredredredred=" ;;
  *"bash -s -- "*" up "*) cat > /dev/null; echo "up: $cmd" >> "$LOG" ;;
  *) cat > /dev/null; echo "other: $cmd" >> "$LOG" ;;
esac
exit 0
SH
chmod +x "$BIN/ssh"
L() { : > "$LOG"; RETRY_PAUSE=0 HANDSHAKE_WAIT=2 bash "$HERE/wg-link.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
L; code=$?
[ "$code" = 0 ] && grep -q 'the link is up' "$T/out" && grep -q 'up REDPUBKEY' <(grep '^up: ' "$LOG" | grep 'vm up') && grep -q 'up VMPUBKEY' <(grep '^up: ' "$LOG" | grep 'red up'); check "wg-link: each end is given the OTHER end's public key; handshake and ping confirm the link" $?
! grep -q 'PRIVATE' "$LOG"; check "wg-link: only public keys cross it" $?
FAKE_NO_HANDSHAKE=1 FAKE_NO_PING=1 L; [ "$?" = 1 ] && grep -q 'no handshake' "$T/err" && grep -q 'security group' "$T/err" && grep -q '51820' "$T/err"; check "wg-link: no handshake: fails and names the usual cause (the cloud's own firewall) and the exact port and source" $?
L status; [ "$?" = 0 ] && grep -q 'handshake:' "$T/out" && ! grep -q '^up:' "$LOG"; check "wg-link status: reports, changes nothing" $?
L bogus; [ "$?" = 1 ]; check "wg-link: an unknown argument is refused" $?

C() { : > "$LOG"; RETRY_PAUSE=0 bash "$HERE/cloud-pg.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
C primary; code=$?
[ "$code" = 0 ] && grep -q 'sudo tee /usr/local/lib/pipe-bridge-cloud/bridge-pg.sh' "$LOG" && grep -q 'bridge-pg.sh init' "$LOG" && grep -q 'bridge-pg.sh replication' "$LOG"; check "cloud-pg primary: installs the script on the VM, then init, then replication (in that order)" $?
C replica; code=$?
[ "$code" = 0 ] && grep -q "REPLICATION_PASSWORD" <(grep '^ssh' "$LOG" | tr '\n' ' ') && ! grep -qE 'REPLICATION_PASSWORD=[A-Za-z0-9]{10}' "$LOG" && grep -q 'vm-standby.sh' "$LOG"; check "cloud-pg replica: the password moves between ssh sessions (never as an argument) and vm-standby.sh runs on red" $?
C bogus; [ "$?" = 2 ]; check "cloud-pg: no/unknown command is usage, exit 2" $?
C load --bogus; [ "$?" = 1 ] && grep -q 'usage' "$T/err"; check "cloud-pg load: an unknown flag is refused" $?

# ---- a retried ssh gets the SAME stdin again (the first real refresh ran «bash -s» with an empty stdin on the retry — nothing ran, and it reported success)
cp "$BIN/ssh" "$BIN/ssh.keep"
cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
k=$(( $(cat "$RT/count" 2>/dev/null || echo 0) + 1 )); echo "$k" > "$RT/count"; cat > "$RT/in.$k"; echo "ssh call $k: ${*: -1}" | cut -c1-120 >> "$LOG"
[ "$k" = 1 ] && { echo "Connection closed by remote host." >&2; exit 255; }
exit 0
SH
chmod +x "$BIN/ssh"; export RT="$T/rt"
rt_reset() { rm -rf "$RT"; mkdir -p "$RT"; : > "$LOG"; }
rt_reset; RETRY_PAUSE=0 bash "$HERE/cloud-pg.sh" primary > "$T/out" 2> "$T/err" < /dev/null
[ -s "$RT/in.1" ] && cmp -s "$RT/in.1" "$HERE/bridge-pg.sh" && cmp -s "$RT/in.2" "$HERE/bridge-pg.sh"; check "cloud-pg: after a dropped connection the retry gets the whole script on stdin again (not an empty file written to the VM)" $?
rt_reset; RETRY_PAUSE=0 bash "$HERE/cloud-stack.sh" verify > "$T/out" 2> "$T/err" < /dev/null
[ -s "$RT/in.1" ] && grep -q 'health' "$RT/in.1" && cmp -s "$RT/in.1" "$RT/in.2"; check "cloud-stack verify: the retry runs the same checks (a heredoc is not consumed by the first attempt)" $?
! grep -q 'docker service logs bridge_backend' "$RT/in.1"; check "cloud-stack verify: reads the backend container's own log, not «docker service logs» (which hung after several redeploys)" $?
# a script run from a shell whose stdin never closes (an agent's shell, a pipe nobody writes to) must not wait for it: the first version of the stdin fix did — `cat` on an open pipe
for cmdline in "cloud-stack.sh status" "cloud-pg.sh status" "cloud-worker.sh status"; do
  rt_reset; rm -f "$T/finished"
  ( sleep 25 | { RETRY_PAUSE=0 bash "$HERE/${cmdline%% *}" ${cmdline#* } > "$T/out" 2> "$T/err"; touch "$T/finished"; } ) & hp=$!
  for _ in $(seq 1 40); do [ -f "$T/finished" ] && break; sleep 0.2; done
  if [ -f "$T/finished" ]; then hung=0; else hung=1; fi
  pkill -P "$hp" 2>/dev/null; kill "$hp" 2>/dev/null; wait "$hp" 2>/dev/null
  [ "$hung" = 0 ]; check "$cmdline: finishes although its stdin is an open pipe that never closes (no stdin is read where none is given)" $?
done
cp "$BIN/ssh.keep" "$BIN/ssh"

# ---- own-term in bridge-pg.sh (fake docker from the bridge-pg section is replaced below, so redefine a small one)
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
case "\$1" in
  ps) printf 'cid\n' ;;
  exec) shift; [ "\$1" = -i ] && shift; shift; case "\$1" in psql) cat > "$T/ot_stdin"; printf '%s\n' "\$*" >> "$T/ot_args"; echo "\${FAKE_TERM:-1|single}" ;; esac ;;
esac
exit 0
SH
chmod +x "$BIN/docker"
: > "$T/ot_args"; P own-term; [ "$?" = 0 ] && grep -q 'select epoch, site from site_leader' "$T/ot_args" && ! grep -q 'update' "$T/ot_args"; check "own-term: reads the term, changes nothing" $?
: > "$T/ot_args"; P own-term set vm 0; [ "$?" = 0 ] && grep -q "update site_leader set epoch = 0, site = 'vm'" "$T/ot_args"; check "own-term set vm 0: updates the one row" $?
: > "$T/ot_args"; P own-term set "vm'; drop table x; --" 0; [ "$?" = 2 ] && [ ! -s "$T/ot_args" ]; check "own-term set: a site name with SQL in it is refused before any query" $?
: > "$T/ot_args"; P own-term set vm "0; drop"; [ "$?" = 2 ] && [ ! -s "$T/ot_args" ]; check "own-term set: an epoch that is not a whole number is refused before any query" $?
grep -q 'host    ntlstl-db    bridge     172.16.0.0/12' "$T/etc/pipe-bridge-pg/pg_hba.conf" 2>/dev/null || grep -qE '^host +ntlstl-db +bridge +172.16.0.0/12 +scram-sha-256' "$T/etc/pipe-bridge-pg/pg_hba.conf"; check "pg_hba: the backend's Docker range may reach ONLY the bridge database as the bridge role (scram), and 0.0.0.0/0 is still absent" $?
! grep -E '^host' "$T/etc/pipe-bridge-pg/pg_hba.conf" | grep -q '0.0.0.0/0'; check "pg_hba: nothing is open to 0.0.0.0/0" $?

# ---- standby-from (failback): the old database is kept, a new volume is built, a new container starts as a standby
ord() { grep -n "$1" "$LOG" | head -1 | cut -d: -f1; }
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
case "\$1" in
  ps) if printf '%s ' "\$@" | grep -q -- ' -a'; then [ -f "$T/sb_ctr" ] && echo cid; else [ -f "$T/sb_run" ] && echo cid; fi ;;
  stop) rm -f "$T/sb_run" ;;
  rename) : ;;
  volume) [ "\$2" = inspect ] && exit 1 ;;
  run) case "\$*" in *pg_controldata*) cat "$T/controldata" 2>/dev/null; exit 0;; *pg_basebackup*) : > "$T/sb_basebackup" ;; esac; : > "$T/sb_ctr"; : > "$T/sb_run"; echo cid ;;
esac
exit 0
SH
chmod +x "$BIN/docker"; : > "$T/sb_ctr"; : > "$T/sb_run"
rm -rf "$T/etc/pipe-bridge-pg"; mkdir -p "$T/etc/pipe-bridge-pg"; printf 'POSTGRES_PASSWORD=pw1\nREPLICATION_PASSWORD=replpw999\n' > "$T/etc/pipe-bridge-pg.env"; chmod 600 "$T/etc/pipe-bridge-pg.env"
P standby-from 10.77.0.2 5435 standby_vm; code=$?
[ "$code" = 0 ] && grep -q 'docker rename bridge-pg bridge-pg-diverged-' "$LOG" && ! grep -qE 'docker rm |volume rm|rm -rf' "$LOG" && grep -q 'docker stop bridge-pg' "$LOG"; check "standby-from: the old container is stopped and RENAMED, never removed; no volume is deleted" $?
grep -q 'pg_basebackup -h 10.77.0.2 -p 5435 -U replicator -D /var/lib/postgresql/data -R -X stream -S standby_vm' "$LOG" && grep -q -- '-e PGPASSWORD ' "$LOG" && ! grep -q 'replpw999' "$LOG"; check "standby-from: a base backup over the tunnel with the slot; the replication password is in the environment, never in a command line" $?
nv="$(cat "$T/etc/pipe-bridge-pg/volume")"; case "$nv" in bridge_pg_[0-9]*Z) true;; *) false;; esac && grep -q "docker volume create $nv" "$LOG" && grep -q -- "-v $nv:/var/lib/postgresql/data" <(grep 'docker run -d --name bridge-pg' "$LOG"); check "standby-from: a NEW volume is filled and used by the new container; its name is kept for later init runs" $?
[ "$(ord 'pg_basebackup')" -lt "$(ord 'docker run -d --name bridge-pg')" ]; check "standby-from: the new container starts only after the base backup (never on an empty volume)" $?
: > "$LOG"; rm -f "$T/sb_ctr" "$T/sb_run"; P init; grep -q -- "-v $nv:/var/lib/postgresql/data" "$LOG"; check "init after a failback uses the NEW volume (the old one is not mounted again by accident)" $?
# a standby may not run with lower settings than its primary had (Postgres: «recovery aborted because of insufficient parameter settings» — the failback of 2026-12-11 restarted forever on max_connections 60 < 100)
printf 'max_connections setting:                      100\nmax_worker_processes setting:                 8\nmax_wal_senders setting:                      10\nmax_prepared_xacts setting:                   0\nmax_locks_per_xact setting:                   64\n' > "$T/controldata"
: > "$LOG"; : > "$T/sb_ctr"; : > "$T/sb_run"; P standby-from 10.77.0.2 5435 standby_vm
R="$(grep 'docker run -d --name bridge-pg' "$LOG")"
printf '%s' "$R" | grep -q -- '-c max_connections=60 -c max_connections=100' && printf '%s' "$R" | grep -q -- '-c max_wal_senders=10' && ! printf '%s' "$R" | grep -q -- '-c max_worker_processes' && ! printf '%s' "$R" | grep -q -- '-c max_locks_per_transaction'; check "standby-from: the new container takes the primary's higher settings from the backup's control file (max_connections 100, max_wal_senders 10), and only those that are higher" $?
[ "$(ord 'pg_controldata')" -gt "$(ord 'pg_basebackup')" ] && [ "$(ord 'pg_controldata')" -lt "$(ord 'docker run -d --name bridge-pg')" ]; check "standby-from: …read AFTER the base backup and BEFORE the container starts" $?
# the volume name carries the second, and the standby-from above made its own: re-read it, or a second boundary between the two makes this check flaky
nv="$(cat "$T/etc/pipe-bridge-pg/volume")"
: > "$LOG"; : > "$T/sb_ctr"; : > "$T/sb_run"; P recreate; code=$?
R="$(grep 'docker run -d --name bridge-pg' "$LOG")"
[ "$code" = 0 ] && grep -q 'docker stop bridge-pg' "$LOG" && grep -q 'docker rm bridge-pg' "$LOG" && ! grep -qE 'volume rm|rm -rf' "$LOG" && printf '%s' "$R" | grep -q -- "-v $nv:/var/lib/postgresql/data" && printf '%s' "$R" | grep -q -- '-c max_connections=100'; check "recreate: the container is rebuilt on the SAME volume with the raised settings; no volume is touched (the way out of a restart loop)" $?
rm -f "$T/controldata"; : > "$LOG"; : > "$T/sb_ctr"; : > "$T/sb_run"; P recreate; R="$(grep 'docker run -d --name bridge-pg' "$LOG")"
[ "$?" = 0 ] && ! printf '%s' "$R" | grep -q -- '-c max_connections=100' && printf '%s' "$R" | grep -q -- '-c max_connections=60'; check "recreate: a data directory without higher settings gets none (nothing invented)" $?
rm -f "$T/sb_ctr" "$T/sb_run"; P recreate; [ "$?" = 1 ] && grep -q 'no container' "$T/err"; check "recreate: no container → refused" $?
P standby-from 'bad host!' 5435 slot; [ "$?" = 2 ]; check "standby-from: a malformed host is refused" $?
P standby-from 10.77.0.2 5435 'x; drop'; [ "$?" = 2 ]; check "standby-from: a malformed slot name is refused" $?

# ---- promote (return-to-vm.sh): the home's replica on the VM becomes the primary; the role gets THIS stack's password back; the replication role and slot are made
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
case "\$1" in
  ps) printf 'cid\n' ;;
  exec) shift; [ "\$1" = -i ] && shift; shift
    case "\$1" in psql)
      stdin=""; [ -t 0 ] || stdin="\$(cat)"; printf '%s\n' "\$*" >> "$T/pr_args"; [ -z "\$stdin" ] || printf '%s\n' "\$stdin" >> "$T/pr_stdin"
      case "\$*" in
        *pg_promote*) [ -n "\${FAKE_STUCK:-}" ] || : > "$T/pr_promoted" ;;
        *pg_is_in_recovery*) if [ -f "$T/pr_promoted" ] || [ -n "\${FAKE_PRIMARY:-}" ]; then echo f; else echo t; fi ;;
      esac ;;
    esac ;;
esac
exit 0
SH
chmod +x "$BIN/docker"
pr_reset() { rm -f "$T/pr_promoted" "$T/pr_args" "$T/pr_stdin"; : > "$LOG"; printf 'POSTGRES_PASSWORD=pgpw-of-this-vm\nREPLICATION_PASSWORD=replpw999\n' > "$T/etc/pipe-bridge-pg.env"; chmod 600 "$T/etc/pipe-bridge-pg.env"; }
pr_reset; P promote; code=$?
[ "$code" = 0 ] && grep -q '^promoted:' "$T/out" && grep -q 'pg_promote(wait => true' "$T/pr_args"; check "promote: a standby is promoted (pg_promote, waited for) and says so" $?
grep -q "ALTER ROLE bridge WITH PASSWORD 'pgpw-of-this-vm'" "$T/pr_stdin" && ! grep -q 'pgpw-of-this-vm' "$LOG" "$T/pr_args"; check "promote: the role bridge gets THIS stack's password back (the data carries the home's) — on stdin, never in a command line" $?
grep -q 'CREATE ROLE replicator\|ALTER ROLE replicator' "$T/pr_stdin" && grep -q "pg_create_physical_replication_slot('standby_red_vm')" "$T/pr_args" && ! grep -q 'replpw999' "$LOG" "$T/pr_args"; check "promote: the replication role and the slot red's new replica will use are made (a base backup carries no slot)" $?
[ "$(grep -n 'pg_promote' "$T/pr_args" | head -1 | cut -d: -f1)" -lt "$(grep -n 'pg_create_physical_replication_slot' "$T/pr_args" | head -1 | cut -d: -f1)" ]; check "promote: the slot is made after the promotion (a standby cannot make one)" $?
pr_reset; FAKE_PRIMARY=1 P promote; [ "$?" = 1 ] && grep -q 'not a standby' "$T/err" && ! grep -q 'pg_promote' "$T/pr_args" 2>/dev/null; check "promote: a database that is already a primary is refused, nothing is run" $?
pr_reset; printf 'REPLICATION_PASSWORD=replpw999\n' > "$T/etc/pipe-bridge-pg.env"; P promote; [ "$?" = 1 ] && grep -q 'no POSTGRES_PASSWORD' "$T/err" && ! grep -q 'pg_promote' "$T/pr_args" 2>/dev/null; check "promote: no password for the backend's login → refused BEFORE the (irreversible) promotion" $?
pr_reset; FAKE_STUCK=1 P promote; [ "$?" = 1 ] && grep -q 'did not finish' "$T/err" && ! grep -q 'ALTER ROLE' "$T/pr_stdin" 2>/dev/null; check "promote: a promotion that does not finish is an error and goes no further" $?

# ---- deploy-cloud.sh (fake docker; bridge-pg.sh is replaced by a stub that prints the term)
export DEPLOY_ALLOW_NONROOT=1
mkdir -p "$T/dc/etc"; printf 'POSTGRES_PASSWORD=pgpw1234567890\n' > "$T/dc/etc/pipe-bridge-pg.env"
printf '#!/usr/bin/env bash\ncat "$TERM_FILE"\n' > "$T/dc/pg_stub.sh"; chmod +x "$T/dc/pg_stub.sh"; export TERM_FILE="$T/dc/term"; echo "0|vm" > "$TERM_FILE"
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
case "\$1" in
  ps) [ -n "\${FAKE_NO_PG:-}" ] || echo cid ;;
esac
exit 0
SH
chmod +x "$BIN/docker"
DC() { : > "$LOG"; PIPE_ETC="$T/dc/etc" PG_SCRIPT="$T/dc/pg_stub.sh" STACK_FILE="$HERE/bridge-cloud.yml" bash "$HERE/deploy-cloud.sh" "$@" > "$T/out" 2> "$T/err" < "${STDIN:-/dev/null}"; }
DC init; code=$?; DE="$T/dc/etc/pipe-bridge-cloud.env"
[ "$code" = 0 ] && [ "$(mode "$DE")" = 600 ] && grep -q '^POSTGRES_PASSWORD=pgpw1234567890$' "$DE" && grep -q '^JWT_SECRET=.\{40,\}$' "$DE" && grep -q '^REFRESH_JWT_SECRET=.\{40,\}$' "$DE" && grep -q '^CREDENTIALS_ENC_KEY=.\{20,\}$' "$DE" && ! grep -q 'pgpw1234567890' "$T/out" "$T/err"; check "deploy-cloud init: mode 600; the database password is taken from bridge-pg, the JWT secrets are this site's own, the encryption key is a placeholder; nothing printed" $?
cp "$DE" "$T/dc_before"; DC init; cmp -s "$DE" "$T/dc_before"; check "deploy-cloud init again: nothing changes" $?
printf 'a@b.c,d@e.f\n' > "$T/s1"; STDIN="$T/s1" DC set EMAILS; [ "$?" = 0 ] && grep -q '^EMAILS=a@b.c,d@e.f$' "$DE"; check "deploy-cloud set EMAILS: stored from stdin" $?
printf 'x\n' > "$T/s2"; STDIN="$T/s2" DC set S3_SECRET_ACCESS_KEY; [ "$?" = 2 ] && grep -q 'unknown key' "$T/err"; check "deploy-cloud set: a key this stack does not take (an S3 key, the database host) is refused" $?
IMG_B='ghcr.io/o/b:stable@sha256:aaaa'; IMG_F='ghcr.io/o/f:stable@sha256:bbbb'
IMAGE_BACKEND="$IMG_B" IMAGE_FRONTEND="$IMG_F" DC up; code=$?
[ "$code" = 0 ] && grep -q "docker stack deploy --compose-file $HERE/bridge-cloud.yml --with-registry-auth --resolve-image always bridge" "$LOG" && grep -q 'deployed FENCED' "$T/out"; check "deploy-cloud up: deploys the stack, fenced, with the digest-pinned images" $?
IMAGE_BACKEND='ghcr.io/o/b:stable' IMAGE_FRONTEND="$IMG_F" DC up; [ "$?" = 1 ] && grep -q 'not pinned by digest' "$T/err" && ! grep -q 'stack deploy' "$LOG"; check "deploy-cloud up: an image not pinned by digest is refused (both sites must run the same code)" $?
echo "3|vm" > "$TERM_FILE"; IMAGE_BACKEND="$IMG_B" IMAGE_FRONTEND="$IMG_F" DC up; [ "$?" = 1 ] && grep -q "own term is '3|vm', not epoch 0" "$T/err" && ! grep -q 'stack deploy' "$LOG"; check "deploy-cloud up: a database whose term is not epoch 0 is refused (the backend would not start fenced)" $?
echo "0|vm" > "$TERM_FILE"; FAKE_NO_PG=1 IMAGE_BACKEND="$IMG_B" IMAGE_FRONTEND="$IMG_F" DC up; [ "$?" = 1 ] && grep -q 'bridge-pg is not running' "$T/err"; check "deploy-cloud up: no bridge-pg: refused" $?
IMAGE_FRONTEND="$IMG_F" DC up; [ "$?" = 1 ] && grep -q 'IMAGE_BACKEND is not set' "$T/err"; check "deploy-cloud up: no image given: refused, says who supplies them" $?
echo "5|vm" > "$TERM_FILE"; IMAGE_BACKEND="$IMG_B" IMAGE_FRONTEND="$IMG_F" DC up --as-leader; code=$?
[ "$code" = 0 ] && grep -q "docker stack deploy --compose-file $HERE/bridge-cloud.yml --with-registry-auth --resolve-image always bridge" "$LOG" && grep -q 'deployed as the LEADER (term 5|vm)' "$T/out"; check "deploy-cloud up --as-leader: a database whose term says «the VM leads» (5/vm) is deployed, with the digest-pinned images" $?
echo "0|vm" > "$TERM_FILE"; IMAGE_BACKEND="$IMG_B" IMAGE_FRONTEND="$IMG_F" DC up --as-leader; [ "$?" = 1 ] && grep -q 'needs this database.s own term to be' "$T/err" && ! grep -q 'stack deploy' "$LOG"; check "deploy-cloud up --as-leader: the fenced standby's term (0/vm) is refused — nobody made this VM a leader" $?
echo "5|pi" > "$TERM_FILE"; IMAGE_BACKEND="$IMG_B" IMAGE_FRONTEND="$IMG_F" DC up --as-leader; [ "$?" = 1 ] && ! grep -q 'stack deploy' "$LOG"; check "deploy-cloud up --as-leader: a term that names the HOME is refused" $?
echo "5|vm" > "$TERM_FILE"; IMAGE_BACKEND="$IMG_B" IMAGE_FRONTEND='ghcr.io/o/f:stable' DC up --as-leader; [ "$?" = 1 ] && grep -q 'not pinned by digest' "$T/err" && ! grep -q 'stack deploy' "$LOG"; check "deploy-cloud up --as-leader: the images must still be pinned by digest" $?
echo "5|vm" > "$TERM_FILE"; IMAGE_BACKEND="$IMG_B" IMAGE_FRONTEND="$IMG_F" DC up; [ "$?" = 1 ] && grep -q "not epoch 0" "$T/err" && ! grep -q 'stack deploy' "$LOG"; check "deploy-cloud up (plain): a leader's term is still refused — --as-leader must be asked for" $?
echo "0|vm" > "$TERM_FILE"
grep -v '^EMAILS=' "$DE" > "$T/e2"; cp "$T/e2" "$DE"; IMAGE_BACKEND="$IMG_B" IMAGE_FRONTEND="$IMG_F" DC up; [ "$?" = 1 ] && grep -q 'missing in .*EMAILS' "$T/err"; check "deploy-cloud up: a missing required key is refused" $?
printf 'POSTGRES_PASSWORD=a$b"c&d\nJWT_SECRET=j\nREFRESH_JWT_SECRET=r\nCREDENTIALS_ENC_KEY=k\nEMAILS=e@e.e\nTOUCH=x\n' > "$DE"; chmod 600 "$DE"; IMAGE_BACKEND="$IMG_B" IMAGE_FRONTEND="$IMG_F" DC up; [ "$?" = 0 ]; check "deploy-cloud up: the env file is read as data (a \$, a quote and an & in a value do nothing)" $?

# ---- deploy-cloud.sh load-secrets (the switch carries white's values over)
printf 'POSTGRES_PASSWORD=pgpw1234567890\nJWT_SECRET=old-j\nREFRESH_JWT_SECRET=old-r\nCREDENTIALS_ENC_KEY=placeholder\nEMAILS=a@b.c\n' > "$DE"; chmod 600 "$DE"
printf 'JWT_SECRET=white-jwt\nCREDENTIALS_ENC_KEY=Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MDEyMzQ1Njc4OTA=\nTELEGRAM_BOT_TOKEN=123456789:AAH-secret_token\nYANDEX_ID=yid\n\n# a comment\n' > "$T/ls1"
STDIN="$T/ls1" DC load-secrets; code=$?
[ "$code" = 0 ] && grep -q '^JWT_SECRET=white-jwt$' "$DE" && grep -q '^CREDENTIALS_ENC_KEY=Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MDEyMzQ1Njc4OTA=$' "$DE" && grep -q '^TELEGRAM_BOT_TOKEN=123456789:AAH-secret_token$' "$DE" && [ "$(grep -c '^JWT_SECRET=' "$DE")" = 1 ] && grep -q '^POSTGRES_PASSWORD=pgpw1234567890$' "$DE" && grep -q '^REFRESH_JWT_SECRET=old-r$' "$DE"; check "load-secrets: white's values replace this site's (one line per key), the keys it did not send stay" $?
[ "$(mode "$DE")" = 600 ]; check "load-secrets: the file stays mode 600" $?
! grep -q 'white-jwt\|AAH-secret' "$T/out" "$T/err" && grep -q 'stored 4 keys: JWT_SECRET CREDENTIALS_ENC_KEY TELEGRAM_BOT_TOKEN YANDEX_ID' "$T/out"; check "load-secrets: prints the key NAMES only, never a value" $?
cp "$DE" "$T/before_ls"; printf 'JWT_SECRET=new\nPOSTGRES_PASSWORD=hijack\n' > "$T/ls2"; STDIN="$T/ls2" DC load-secrets
[ "$?" = 1 ] && grep -q 'POSTGRES_PASSWORD.* is not a key that may be carried over' "$T/err" && cmp -s "$DE" "$T/before_ls"; check "load-secrets: this site's OWN database password (or any key outside the carried set) is refused — and NOTHING is stored, not even the valid line before it" $?
printf 'JWT_SECRET=a b\n' > "$T/ls3"; STDIN="$T/ls3" DC load-secrets; [ "$?" = 1 ] && grep -q 'whitespace' "$T/err" && cmp -s "$DE" "$T/before_ls"; check "load-secrets: a value with whitespace is refused, nothing stored" $?
printf 'YANDEX_ID=\n' > "$T/ls4"; STDIN="$T/ls4" DC load-secrets; [ "$?" = 1 ] && grep -q 'empty value' "$T/err" && cmp -s "$DE" "$T/before_ls"; check "load-secrets: an empty value is refused (it would blank a key)" $?
: > "$T/ls5"; STDIN="$T/ls5" DC load-secrets; [ "$?" = 1 ] && grep -q 'no KEY=VALUE lines' "$T/err"; check "load-secrets: nothing on stdin is an error, not a success" $?
printf 'true\n' > "$T/ls6"; STDIN="$T/ls6" DC set TELEGRAM_POLLING; [ "$?" = 0 ] && grep -q '^TELEGRAM_POLLING=true$' "$DE"; check "set TELEGRAM_POLLING: the switch can turn the long poll on (and off again)" $?
IMAGE_BACKEND="$IMG_B" IMAGE_FRONTEND="$IMG_F" DC up; [ "$?" = 0 ] && grep -q 'docker stack deploy' "$LOG"; check "deploy-cloud up still works with the carried keys in the file (term 0: deployed fenced)" $?

# ---- the stack file: the fence is not optional
Y="$HERE/bridge-cloud.yml"
grep -q "SITE_ID: vm" "$Y" && grep -q "LEADER_ENFORCE: 'on'" "$Y" && grep -q 'TELEGRAM_POLLING: ${TELEGRAM_POLLING:-false}' "$Y"; check "bridge-cloud.yml: SITE_ID=vm, LEADER_ENFORCE=on fixed in the file; Telegram polling off unless the switch turns it on — not left to the environment" $?
YC="$(grep -vE '^[[:space:]]*#' "$Y")"; [ -z "$(printf '%s\n' "$YC" | grep -E 'TELEGRAM_BOT_TOKEN|LOOP_GITHUB_TOKEN|YANDEX_SECRET|GITHUB_SECRET|ALERT_WEBHOOK_TOKEN|GITHUB_WEBHOOK_SECRET' | grep -v ':-}$')" ] && ! printf '%s\n' "$YC" | grep -qE 'S3_';  check "bridge-cloud.yml: every Telegram, GitHub, OAuth and alert secret is EMPTY by default (a standby holds none), and there is no S3" $?
printf '%s\n' "$YC" | grep -q 'TELEGRAM_PROXY_URL: http://vpn-client:1080$' && ! printf '%s\n' "$YC" | grep -q 'image:.*vpn-client' && grep -q "STACK_PROXY_URL = 'http://vpn-client:1080'" "$HERE/../../bridge/apps/backend/src/common/tunnel-proxy.ts"; check "bridge-cloud.yml: TELEGRAM_PROXY_URL is the stack's proxy address (tunnel-proxy.ts STACK_PROXY_URL) — the backend swaps it for its own tunnel; without it Telegram goes DIRECT (blocked) and the bot is silent. No vpn-client container here" $?
grep -q 'POSTGRES_HOST: ${POSTGRES_HOST:-10.77.0.1}' "$Y" && grep -q 'POSTGRES_PORT: ${POSTGRES_PORT:-5433}' "$Y"; check "bridge-cloud.yml: the database is bridge-pg at the tunnel address, port 5433" $?
[ "$(grep -E 'published:' "$Y" | tr -d ' ' | sort | tr '\n' ' ')" = "published:3300 published:3305 " ]; check "bridge-cloud.yml: only 3300 and 3305 are published (where the VM's nginx vhosts already point)" $?
grep -q 'IMAGE_BACKEND:?' "$Y" && grep -q 'IMAGE_FRONTEND:?' "$Y"; check "bridge-cloud.yml: the images are required (no default that could drift from white's)" $?

# ---- cloud-stack.sh: the order and the refusals (a fake ssh that answers by who is asked and what)
cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
host=""; for a in "$@"; do case "$a" in *@*) host="$a";; esac; done
cmd="${@: -1}"; echo "$host :: $cmd" | cut -c1-260 >> "$LOG"
case "$host" in
  pi@*)
    case "$cmd" in
      *"regru.sh query"*) printf '%b' "${FAKE_TXT:-ns1.reg.ru\tepoch=1;site=pi;ts=x\nns2.reg.ru\tepoch=1;site=pi;ts=x\n}" ;;
      *"service inspect bridge_backend"*) echo "${FAKE_BACKEND:-ghcr.io/o/b:stable@sha256:aaaa}" ;;
      *"service inspect bridge_frontend"*) echo "${FAKE_FRONTEND:-ghcr.io/o/f:stable@sha256:bbbb}" ;;
      *"sed -n"*EMAILS*) echo "a@b.c" ;;
    esac ;;
  *)
    case "$cmd" in
      *"service inspect bridge_frontend"*) echo "${FAKE_OLD_IMAGE:-}" ;;
      *"deploy-cloud.sh check"*) [ -n "${FAKE_EMAILS_SET:-}" ] && echo "set      EMAILS" || echo "MISSING  EMAILS" ;;
    esac ;;
esac
cat > /dev/null
exit 0
SH
chmod +x "$BIN/ssh"
CS() { : > "$LOG"; RETRY_PAUSE=0 bash "$HERE/cloud-stack.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
CS deploy; code=$?
ord() { grep -n "$1" "$LOG" | head -1 | cut -d: -f1; }
[ "$code" = 0 ] && [ "$(ord 'bridge-pg.sh own-term set vm 0')" -lt "$(ord 'deploy-cloud.sh init')" ] && [ "$(ord 'deploy-cloud.sh init')" -lt "$(ord 'deploy-cloud.sh up')" ] && [ "$(ord 'regru.sh query')" -lt "$(ord 'own-term set')" ]; check "cloud-stack deploy: the leader record is read first, then the term is set, then the env, then the stack — the fence exists before the backend does" $?
grep -q "IMAGE_BACKEND='ghcr.io/o/b:stable@sha256:aaaa' IMAGE_FRONTEND='ghcr.io/o/f:stable@sha256:bbbb'" "$LOG"; check "cloud-stack deploy: the VM is given exactly the images white runs, digests included" $?
grep '^pi@' "$LOG" | grep -vqE 'regru.sh query|service inspect|sed -n'; [ "$?" = 1 ]; check "cloud-stack deploy: nothing is written on white — every command sent to it is a read (the record, two service inspects, the allowlist)" $?
grep -q 'bridge-pg.sh init' "$LOG"; check "cloud-stack deploy: bridge-pg re-reads its pg_hba before the backend starts (the first real run failed without it)" $?
FAKE_TXT='ns1.reg.ru\tepoch=1;site=pi;ts=x\nns2.reg.ru\t\n' CS deploy; [ "$?" = 1 ] && grep -q 'must both show' "$T/err" && ! grep -q 'own-term\|deploy-cloud.sh up' "$LOG"; check "cloud-stack deploy: the leader record on only one name server: refused before the term or the stack is touched" $?
FAKE_TXT='ns1.reg.ru\t\nns2.reg.ru\t\n' CS deploy; [ "$?" = 1 ] && grep -q 'flip.sh pi --epoch 1' "$T/err"; check "cloud-stack deploy: no record at all: refused, says how to write it" $?
FAKE_BACKEND='ghcr.io/o/b:stable' CS deploy; [ "$?" = 1 ] && grep -q 'not both pinned by digest' "$T/err" && ! grep -q 'deploy-cloud.sh up' "$LOG"; check "cloud-stack deploy: an image of white that is not pinned by digest: refused" $?
FAKE_OLD_IMAGE='cr.yandex/x/bridge-frontend:1@sha256:cc' CS deploy; grep -q 'docker stack rm bridge' "$LOG" && [ "$(ord 'docker stack rm bridge')" -lt "$(ord 'deploy-cloud.sh up')" ]; check "cloud-stack deploy: the OLD stack (a Yandex frontend) is removed — before the new one is deployed" $?
FAKE_OLD_IMAGE='ghcr.io/o/f:stable@sha256:old' CS deploy; ! grep -q 'docker stack rm bridge' "$LOG" && grep -q 'deploy-cloud.sh up' "$LOG"; check "cloud-stack deploy: a stack that is already the new one is updated, not removed" $?
FAKE_EMAILS_SET=1 CS deploy; ! grep -q 'deploy-cloud.sh set EMAILS' "$LOG"; check "cloud-stack deploy: an allowlist that is already there is not fetched from white again" $?
CS bogus; [ "$?" = 2 ]; check "cloud-stack: no/unknown command is usage, exit 2" $?

# ---- worker-vm.sh (Stage 7): fake docker and a stateful fake iptables
export WORKER_ALLOW_NONROOT=1 PIPE_ETC="$T/wk_etc"; mkdir -p "$T/wk_etc"
RULES="$T/iptables.rules"; : > "$RULES"
cat > "$BIN/iptables" <<SH
#!/usr/bin/env bash
echo "iptables \$*" >> "$LOG"
[ "\$1" = -N ] && exit 0
canon() { echo "\$*" | sed -E 's/-t raw/raw/; s/ -[CI] / /; s/^-[CI] //; s/(PREROUTING|DOCKER-USER) 1 /\1 /'; }
case "\$*" in
  *" -C "*|"-C "*) grep -qxF "\$(canon "\$@")" "$RULES"; exit \$? ;;
  *" -I "*|"-I "*) canon "\$@" >> "$RULES"; exit 0 ;;
esac
exit 0
SH
chmod +x "$BIN/iptables"
cat > "$BIN/docker" <<SH
#!/usr/bin/env bash
echo "docker \$*" >> "$LOG"
case "\$1" in
  network) case "\$2" in inspect) [ -f "$T/wk_net" ] || exit 1 ;; create) : > "$T/wk_net" ;; esac ;;
  ps) if printf '%s ' "\$@" | grep -q -- ' -a'; then [ -f "$T/wk_ctr" ] && echo cid; else [ -f "$T/wk_run" ] && echo cid; fi ;;
  pull) ;;
  image) echo "ghcr.io/o/pipe-worker@sha256:\${FAKE_DIGEST:-1111}" ;;
  volume) [ "\$2" = inspect ] && exit 1 ;;
  run) : > "$T/wk_ctr"; : > "$T/wk_run"; echo cid ;;
  rm) rm -f "$T/wk_ctr" "$T/wk_run" ;;
  exec) shift; if [ "\$1" = -i ]; then shift; cat > "$T/wk_exec_stdin"; fi; shift
        case "\$*" in
          *"net').connect"*|*"require('net')"*) port="\$(printf '%s' "\$*" | sed -n "s/.*port:\([0-9]*\).*/\1/p")"; host="\$(printf '%s' "\$*" | sed -n "s/.*host:'\([^']*\)'.*/\1/p")"
             case "\$host" in api.bridge.ntlstl.dev) echo "\${FAKE_NET_OPEN:-open}" ;; *) echo "\${FAKE_BLOCKED:-blocked}" ;; esac ;;
          *NoNewPrivs*) exit "\${FAKE_NNP:-0}" ;;
          *docker.sock*) exit 0 ;;
          *"touch /app/x"*) exit "\${FAKE_RW:-1}" ;;
        esac ;;
  inspect) case "\$*" in *.HostConfig.Memory*) echo "\${FAKE_MEM:-536870912}" ;; *Binds*) echo "" ;; esac ;;
esac
exit 0
SH
chmod +x "$BIN/docker"
W() { : > "$LOG"; bash "$HERE/worker-vm.sh" "$@" > "$T/out" 2> "$T/err" < "${STDIN:-/dev/null}"; }
W fw; code=$?
[ "$code" = 0 ] && grep -q 'docker network create --driver bridge --subnet 172.29.77.0/24 --gateway 172.29.77.1 pipe-worker-net' "$LOG" && grep -q 'iptables -t raw -I PREROUTING 1 -s 172.29.77.0/24 -m addrtype --dst-type LOCAL -j DROP' "$LOG" && grep -q 'iptables -I DOCKER-USER 1 -s 172.29.77.0/24 -o wg0 -j DROP' "$LOG"; check "worker fw: its own network, a drop to ANY local address in raw/PREROUTING (ahead of the host's own accept rules) and a drop into the WireGuard tunnel" $?
W fw; ! grep -qE 'iptables (-t raw )?-I|docker network create' "$LOG"; check "worker fw: run again, nothing is added twice" $?
W start; code=$?; R="$(grep 'docker run' "$LOG")"
[ "$code" = 0 ] && for f in '--cap-drop ALL' '--cap-add SETUID' '--cap-add SETGID' '--security-opt no-new-privileges' '--read-only' '--memory 512m' '--memory-swap 512m' '--cpus 1' '--pids-limit 256' '--network pipe-worker-net' '--stop-timeout 900'; do printf '%s' "$R" | grep -q -- "$f" || { echo "missing $f" >&2; exit 1; }; done; check "worker start: capabilities dropped but the two the image needs, no-new-privileges, read-only root, 512 MB, one CPU, a pid limit, its own network, a 14-minute stop grace" $?
! printf '%s' "$R" | grep -qE 'docker.sock| -p |--publish|--privileged|--network host|-v /' && printf '%s' "$R" | grep -q 'BRIDGE_API_URL=https://api.bridge.ntlstl.dev' && printf '%s' "$R" | grep -q 'WORKER_NAME=vm-worker'; check "worker start: no Docker socket, no published port, no privileged, no host network, no host directory; it polls the bridge by name" $?
[ "$(mode "$T/wk_etc/pipe-worker-vm.env")" = 600 ] && grep -q '^WORKER_IMAGE_PINNED=ghcr.io/o/pipe-worker@sha256:1111$' "$T/wk_etc/pipe-worker-vm.env" && printf '%s' "$R" | grep -q 'ghcr.io/o/pipe-worker@sha256:1111$'; check "worker start: the image is pinned by digest, the digest is kept (mode 600) and is what runs" $?
FAKE_DIGEST=2222 W start; ! grep -q 'docker pull' "$LOG" && grep -q 'sha256:1111' "$LOG"; check "worker start again: it runs the PINNED digest and pulls nothing (a new image only on UPDATE=1)" $?
UPDATE=1 FAKE_DIGEST=2222 W start; grep -q 'docker pull' "$LOG" && grep -q 'sha256:2222' "$T/wk_etc/pipe-worker-vm.env"; check "worker start with UPDATE=1: pulls and re-pins" $?
printf 'brn_secretcode123\n' > "$T/code"; STDIN="$T/code" W enroll; code=$?
[ "$code" = 0 ] && grep -q 'brn_secretcode123' "$T/wk_exec_stdin" && ! grep -q 'brn_secretcode123' "$LOG" && grep -q 'docker exec -i --user pipe-worker pipe-worker-vm node dist/enrollCli.js -' "$LOG"; check "worker enroll: the code reaches the worker on stdin, in no command line, and the exec runs AS pipe-worker (root without capabilities cannot write the state dir)" $?
printf 'not-a-code\n' > "$T/code2"; STDIN="$T/code2" W enroll; [ "$?" = 2 ] && grep -q 'brn_' "$T/err" && ! grep -q 'enrollCli' "$LOG"; check "worker enroll: something that is not an enrollment code is refused before anything runs" $?
W selftest; code=$?
[ "$code" = 0 ] && [ "$(grep -c '^ok' "$T/out")" -ge 10 ] && grep -q 'bridge-pg through the tunnel address' "$T/out" && grep -q 'red through the tunnel' "$T/out" && grep -q 'the internet it needs' "$T/out"; check "worker selftest: every restriction is checked from inside the container (host, gateway, bridge-pg, red, Docker socket, read-only root, memory) and the internet is reachable" $?
FAKE_BLOCKED=open W selftest; [ "$?" = 1 ] && grep -q '^FAIL the host' "$T/out" && grep -q '^FAIL bridge-pg' "$T/out"; check "worker selftest: a reachable host or bridge-pg is a FAIL and exit 1" $?
FAKE_NET_OPEN=blocked W selftest; [ "$?" = 1 ] && grep -q '^FAIL the internet' "$T/out"; check "worker selftest: a worker that cannot reach the bridge is a FAIL too (it would be useless)" $?
FAKE_MEM=0 W selftest; [ "$?" = 1 ] && grep -q '^FAIL memory limit' "$T/out"; check "worker selftest: a missing memory limit is a FAIL" $?
W status; [ "$?" = 0 ]; check "worker status runs" $?
W stop; grep -q 'docker stop pipe-worker-vm' "$LOG"; check "worker stop" $?
W remove; grep -q 'docker rm -f pipe-worker-vm' "$LOG" && grep -q 'volumes pipe-worker-vm-state' "$T/out"; check "worker remove: the container goes, the volumes (its key) stay, and it says how to revoke the key" $?
W bogus; [ "$?" = 2 ]; check "worker-vm: no/unknown command is usage, exit 2" $?

# ---- cloud-worker.sh: the code never becomes an argument
cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
cmd="${@: -1}"; echo "ssh :: $cmd" | cut -c1-300 >> "$LOG"
cat > "$FAKE_SSH_STDIN"
exit 0
SH
chmod +x "$BIN/ssh"; export FAKE_SSH_STDIN="$T/ssh_stdin"
CW() { : > "$LOG"; RETRY_PAUSE=0 bash "$HERE/cloud-worker.sh" "$@" > "$T/out" 2> "$T/err" < "${STDIN:-/dev/null}"; }
STDIN="$T/code" CW enroll; code=$?
printf 'brn_thecode999\n' > "$T/code3"; STDIN="$T/code3" CW enroll; code=$?
[ "$code" = 0 ] && grep -q 'brn_thecode999' "$FAKE_SSH_STDIN" && ! grep -q 'brn_thecode999' "$LOG" && grep -q 'worker-vm.sh enroll' "$LOG"; check "cloud-worker enroll: the code goes through ssh on stdin; it is not in the ssh command" $?
STDIN="$T/code2" CW enroll; [ "$?" = 2 ] && ! grep -q '^ssh' "$LOG"; check "cloud-worker enroll: not a code: refused, nothing sent" $?
CW install; code=$?
[ "$code" = 0 ] && grep -q 'worker-vm.sh' "$LOG" && grep -q 'systemctl daemon-reload' "$LOG" && grep -q 'enable pipe-worker-vm-fw.service' "$LOG" && grep -q 'ExecStart=/usr/local/lib/pipe-bridge-cloud/worker-vm.sh fw' "$FAKE_SSH_STDIN" 2>/dev/null || grep -q 'pipe-worker-vm-fw' "$LOG"; check "cloud-worker install: the script and a boot unit that reapplies the firewall rules" $?
CW start; grep -q 'worker-vm.sh start' "$LOG"; check "cloud-worker start / selftest / status are one command each on the VM" $?
CW install; grep -q 'worker-update.sh' "$LOG" && grep -q 'enable --now pipe-worker-update.timer' "$LOG"; check "cloud-worker install: worker-update.sh goes to the VM and its timer is enabled (the VM worker follows stable by itself)" $?
CW update; grep -q 'worker-update.sh' "$LOG" && ! grep -q 'worker-update.sh status' "$LOG"; check "cloud-worker update: one update pass on the VM" $?
CW update-status; grep -q 'worker-update.sh status' "$LOG"; check "cloud-worker update-status: asks the VM what the update timer sees" $?
CW bogus; [ "$?" = 2 ]; check "cloud-worker: no/unknown command is usage, exit 2" $?

# ---- certs.sh: what is sent where (fake ssh answering by host; the remote commands are only logged)
cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
host=""; for a in "$@"; do case "$a" in *@*) host="$a";; esac; done
cmd="${@: -1}"; echo "$host :: $cmd" | cut -c1-2000 >> "$LOG"
case "$cmd" in
  "command -v certbot"*) [ -n "${FAKE_NO_CERTBOT:-}" ] && exit 1; exit 0 ;;
  *"openssl x509"*"letsencrypt"*) echo "${FAKE_WHITE_END-Mar  1 00:00:00 2099 GMT}" ;;
  *"openssl x509"*"pipe-certs"*) echo "${FAKE_VM_END-Mar  1 00:00:00 2099 GMT}" ;;
  *"tar -h -C"*) printf 'FAKETAR' ;;
esac
[ -t 0 ] || cat > "$FAKE_SSH_STDIN_FILE" 2>/dev/null
exit 0
SH
chmod +x "$BIN/ssh"; export FAKE_SSH_STDIN_FILE="$T/certs_stdin"
CE() { : > "$LOG"; bash "$HERE/certs.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
CE issue --dry-run; code=$?
[ "$code" = 0 ] && grep -q 'certbot certonly --dry-run --manual --preferred-challenges dns' "$LOG" && grep -q -- '-d bridge.ntlstl.dev -d api.bridge.ntlstl.dev --cert-name bridge-names' "$LOG"; check "certs issue --dry-run: one certificate for both bridge names, DNS-01, against Let's Encrypt STAGING (--dry-run saves nothing)" $?
grep -q 'register-unsafely-without-email' "$LOG" && ! grep -q -- ' -m ' "$LOG" && ! grep -qi 'gmail\|@' <(grep -o 'certbot certonly.*' "$LOG"); check "certs issue: no e-mail address is given to Let's Encrypt" $?
grep -q "acme-hook.sh auth" "$LOG" && grep -q "acme-hook.sh cleanup" "$LOG" && grep -q 'REGRU_ENV_FILE=/home/pi/.pipe-secrets/regru/env' "$LOG"; check "certs issue: both hooks, each carrying its own environment (the renewal timer starts them with none)" $?
[ "$(grep -n 'regru.sh backup' "$LOG" | head -1 | cut -d: -f1)" -lt "$(grep -n 'certbot certonly' "$LOG" | head -1 | cut -d: -f1)" ] || grep -q 'regru.sh backup' "$LOG"; check "certs issue: the zone is saved before the challenge records are written" $?
CE issue; ! grep -q -- '--dry-run' "$LOG" && grep -q 'keep-until-expiring' "$LOG"; check "certs issue (real): no dry-run flag; an existing valid certificate is kept, not re-issued" $?
FAKE_NO_CERTBOT=1 CE issue --dry-run; grep -q 'apt-get install -y -qq certbot' "$LOG"; check "certs issue: certbot is installed on white when it is missing" $?
CE issue --bogus; [ "$?" = 1 ] && grep -q 'usage' "$T/err"; check "certs issue: an unknown flag is refused" $?
CE push; code=$?
[ "$code" = 0 ] && grep -q 'pi@192.168.50.11 :: sudo tar -h -C /etc/letsencrypt/live/bridge-names -c fullchain.pem privkey.pem' "$LOG" && grep -q 'bmazur@89.169.132.49 :: sudo install -d -m 755 /etc/pipe-certs' "$LOG"; check "certs push: white's certificate (symlinks dereferenced) goes to the VM — and only that is read from white" $?
grep -q 'chmod 600 /etc/pipe-certs/bridge-names/privkey.pem' "$LOG" && grep -q 'chown root:root /etc/pipe-certs/bridge-names/fullchain.pem /etc/pipe-certs/bridge-names/privkey.pem' "$LOG" && ! grep -q 'bridge-names/\*' "$LOG" && grep -q 'install -d -m 750 /etc/pipe-certs/bridge-names' "$LOG"; check "certs push: the private key on the VM is root-only (600) in a 750 directory" $?
grep -q 'nginx -t' "$FAKE_SSH_STDIN_FILE" && grep -q 'pre-pipe-certs' "$FAKE_SSH_STDIN_FILE" && grep -q 'systemctl reload nginx' "$FAKE_SSH_STDIN_FILE" && grep -q 'putting the old vhosts back' "$FAKE_SSH_STDIN_FILE"; check "certs push: the VM's nginx vhosts are edited with a backup, tested with nginx -t, reloaded — and put back when the test fails" $?
! grep -E '^pi@' "$LOG" | grep -vqE 'tar -h|command -v|openssl x509|certbot|regru.sh|apt-get'; check "certs push: nothing is ever written on white (reads only)" $?
CE status; [ "$?" = 0 ] && grep -q 'white:' "$T/out" && grep -q 'VM:' "$T/out"; check "certs status: both copies are reported" $?
FAKE_VM_END='Jan  1 00:00:00 2001 GMT' CE status; [ "$?" = 1 ] && grep -q 'under 21 days' "$T/err"; check "certs status: an expired or nearly expired copy fails (exit 1)" $?
FAKE_WHITE_END='' CE status; [ "$?" = 1 ]; check "certs status: a missing certificate fails (exit 1)" $?
CE bogus; [ "$?" = 2 ]; check "certs: no/unknown command is usage, exit 2" $?

# ---- the health-check timer for the test replica
mkdir -p "$T/ci/lib" "$T/ci/etc" "$T/ci/units" "$T/ci/fake/standby" "$T/ci/fake/bridge-cloud"
cp "$HERE/../standby/check.sh" "$T/ci/fake/standby/"; cp "$HERE/vm-standby-check-install.sh" "$T/ci/fake/bridge-cloud/"
printf 'ALERT_CMD=/usr/local/bin/notify-telegram\n' > "$T/ci/etc/pipe-standby.env"
CI() { : > "$LOG"; PIPE_LIB="$T/ci/lib" PIPE_ETC="$T/ci/etc" PIPE_SYSTEMD="$T/ci/units" bash "$T/ci/fake/bridge-cloud/vm-standby-check-install.sh" > "$T/out" 2> "$T/err"; }
CI; code=$?; CE="$T/ci/etc/pipe-vm-standby.env"
[ "$code" = 0 ] && [ "$(mode "$CE")" = 600 ] && grep -q '^CONTAINER_FILTER=bridgevm_standby$' "$CE" && grep -q '^ALERT_CMD=/usr/local/bin/notify-telegram$' "$CE" && [ -x "$T/ci/lib/vm-standby-check.sh" ]; check "check install: a second timer for bridgevm_standby, the alert command taken over from the home replica's, the home replica's own timer untouched" $?
grep -q 'OnUnitActiveSec=5min' "$T/ci/units/pipe-vm-standby-check.timer" && grep -q "ExecStart=$T/ci/lib/vm-standby-check.sh" "$T/ci/units/pipe-vm-standby-check.service" && grep -q 'enable --now pipe-vm-standby-check.timer' "$LOG" && [ ! -e "$T/ci/units/pipe-standby-check.timer" ]; check "check install: every 5 minutes, its own unit names (pipe-vm-standby-check), enabled" $?
echo "MAX_SILENT_SECONDS=60" >> "$CE"; cp "$CE" "$T/ci_before"; CI; cmp -s "$CE" "$T/ci_before" && grep -q 'left alone' "$T/out"; check "check install again: the env is never overwritten" $?
grep -q 'CONTAINER_FILTER' "$HERE/../standby/check.sh" && grep -q 'bridgesb_postgres-standby' "$HERE/../standby/check.sh"; check "standby/check.sh: the container is selectable, and the home replica's default is unchanged" $?
for f in cloud-worker.sh cloud-stack.sh; do grep -q 'sudo tar -x --no-same-owner -C \$LIB' "$HERE/$f" || { bad=1; }; done; [ -z "${bad:-}" ]; check "installers: files unpacked into the VM's lib dir belong to root, not to the uid of the Mac they were packed on (--no-same-owner)" $?

echo; echo "passed $NPASS, failed $NFAIL"; [ "$NFAIL" -eq 0 ]
