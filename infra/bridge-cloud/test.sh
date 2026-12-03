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
  run) : > "$T/ctr"; : > "$T/ctr_run"; echo cid ;;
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

echo; echo "passed $NPASS, failed $NFAIL"; [ "$NFAIL" -eq 0 ]
