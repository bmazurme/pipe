#!/usr/bin/env bash
#
# Tests for vm-agent-config.sh and cloud-monitor.sh (fake ssh; nothing real is touched):  bash infra/bridge-cloud/test-monitor.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
NPASS=0; NFAIL=0; BIN="$T/bin"; mkdir -p "$BIN" "$T/etc"; export PATH="$BIN:$PATH"
check() { if [ "$2" -eq 0 ]; then NPASS=$((NPASS + 1)); echo "ok   $1"; else NFAIL=$((NFAIL + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/out" "$T/err" 2>/dev/null | head -8; fi; }
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
A="$T/etc/pipe-cloudagent.env"
# what the live VM's file looks like (the key is a placeholder)
fresh() { cat > "$A" <<'ENV'
# Settings of the cloud VM agent
BRIDGE_API_URL=https://api.bridge.ntlstl.dev
BRIDGE_API_KEY=brk_SECRET-KEY-xyz
CONTAINERS="postgres coi-grafana-1:opt coi-loki-1:opt prometheus:opt minio:opt"
CRITICAL_REGEX='^(notes_|places_|ntlstl_|galkina_)'
PROBES="https://notes.ntlstl.dev|1 https://place.ntlstl.dev|1 https://ntlstl.dev|1"
BACKUP_FILES="relay-drill=/var/lib/pipe-yc-relay/last-ok release=/var/lib/pipe-vm-autodeploy/last-current"
ENV
chmod 600 "$A"; }
CFG() { PIPE_ETC="$T/etc" bash "$HERE/vm-agent-config.sh" > "$T/out" 2> "$T/err" < /dev/null; }
# the file as the agent reads it: sourced by a shell
val() { ( set -a; . "$A"; set +a; printf '%s' "${!1-}" ); }

fresh; CFG; code=$?
[ "$code" = 0 ] && [ "$(val REPL_CONTAINER)" = bridge-pg ] && [ "$(val REPL_USER)" = bridge ] && [ "$(val REPL_PORT)" = 5433 ] && [ "$(val REPL_DB)" = ntlstl-db ]; check "config: the replica settings (bridge-pg, user bridge, port 5433, database ntlstl-db)" $?
[ "$(val LEADER_URL)" = "http://127.0.0.1:3300/api/v1/health/leader" ]; check "config: the leader URL is bridge's own on this VM" $?
[ "$(val CRITICAL_REGEX)" = '^(notes_|places_|ntlstl_|galkina_|bridge_|bridge-pg)' ]; check "config: bridge_ and bridge-pg join the CRITICAL_REGEX, the existing alternatives stay" $?
echo "bridge_backend" | grep -Eq "$(val CRITICAL_REGEX)" && echo "bridge-pg" | grep -Eq "$(val CRITICAL_REGEX)" && echo "notes_client" | grep -Eq "$(val CRITICAL_REGEX)" && ! echo "other_thing" | grep -Eq "$(val CRITICAL_REGEX)"; check "config: …and the regex really matches what it should (and nothing else)" $?
case " $(val PROBES) " in *" http://127.0.0.1:3300/api/v1/health|1 "*) c=0;; *) c=1;; esac; case " $(val PROBES) " in *" https://notes.ntlstl.dev|1 "*) d=0;; *) d=1;; esac
[ "$c" = 0 ] && [ "$d" = 0 ]; check "config: bridge's readiness is a CRITICAL probe, the existing probes stay" $?
case " $(val BACKUP_FILES) " in *" bridge-dump=/srv/backups/last-success "*) c=0;; *) c=1;; esac; case " $(val BACKUP_FILES) " in *" release=/var/lib/pipe-vm-autodeploy/last-current "*) d=0;; *) d=1;; esac
[ "$c" = 0 ] && [ "$d" = 0 ]; check "config: the leader's dump is a backup entry (bridge-dump), the existing entries stay" $?
grep -q '^BRIDGE_API_KEY=brk_SECRET-KEY-xyz$' "$A" && ! grep -q 'SECRET' "$T/out" "$T/err" && [ "$(mode "$A")" = 600 ]; check "config: the owner's key is kept, never printed, the file stays 600" $?
grep -q '^CONTAINERS="postgres coi-grafana-1:opt' "$A" && grep -q '^BRIDGE_API_URL=https://api.bridge.ntlstl.dev$' "$A"; check "config: lines it does not own are not touched" $?
cp "$A" "$T/before"; CFG; cmp -s "$A" "$T/before"; check "config again: nothing changes, nothing is added twice" $?
[ "$(val CONTAINERS)" = "postgres coi-grafana-1:opt coi-loki-1:opt prometheus:opt minio:opt" ]; check "config: the file still parses as a shell file with its quoted values intact" $?

# a regex that is not of the form ^(a|b): left alone, said so
fresh; sed -i.bak "s/^CRITICAL_REGEX=.*/CRITICAL_REGEX='notes_|places_'/" "$A"; rm -f "$A.bak"; CFG
[ "$(val CRITICAL_REGEX)" = 'notes_|places_' ] && grep -q 'left alone' "$T/out"; check "config: a CRITICAL_REGEX of another shape is left alone, with a message" $?
# a regex that already covers the stack: untouched
fresh; sed -i.bak "s/^CRITICAL_REGEX=.*/CRITICAL_REGEX='^(bridge_|bridge-pg|notes_)'/" "$A"; rm -f "$A.bak"; CFG
[ "$(val CRITICAL_REGEX)" = '^(bridge_|bridge-pg|notes_)' ]; check "config: a regex that already covers the stack is not changed" $?
# no regex at all: the agent's own default already covers it
fresh; sed -i.bak '/^CRITICAL_REGEX=/d' "$A"; rm -f "$A.bak"; CFG
[ -z "$(val CRITICAL_REGEX)" ] && grep -q '^REPL_CONTAINER=bridge-pg$' "$A"; check "config: no CRITICAL_REGEX → none is invented (the agent's default is ^(bridge_|bridge-pg))" $?
# a file with no trailing newline / no entries yet
printf 'BRIDGE_API_KEY=k' > "$A"; chmod 600 "$A"; CFG; code=$?
[ "$code" = 0 ] && [ "$(val REPL_PORT)" = 5433 ] && [ "$(val BRIDGE_API_KEY)" = k ] && [ -n "$(val PROBES)" ]; check "config: a minimal file (no PROBES, no BACKUP_FILES, no newline at the end) gets them" $?
rm -f "$A"; CFG; [ "$?" = 1 ] && grep -q 'not installed' "$T/err"; check "config: no agent on the VM → refused with a pointer" $?

# ---- the workstation driver
cat > "$BIN/ssh" <<'SH'
#!/usr/bin/env bash
cmd="${@: -1}"; echo "ssh :: $(printf '%s' "$cmd" | cut -c1-200)" >> "$LOG"
if [ ! -t 0 ]; then tar -t 2>/dev/null | sed 's/^/tar: /' >> "$LOG"; fi
exit 0
SH
chmod +x "$BIN/ssh"; LOG="$T/log"; export LOG
CM() { : > "$LOG"; bash "$HERE/cloud-monitor.sh" "$@" > "$T/out" 2> "$T/err" < /dev/null; }
CM install; code=$?
[ "$code" = 0 ] && grep -q 'vm-agent-config.sh' "$LOG" && grep -q 'install.sh' "$LOG" && [ "$(grep -c '^ssh' "$LOG")" = 2 ]; check "cloud-monitor install: one session for the files and the config, one to start the agent (no retry loop)" $?
CM status; code=$?
[ "$code" = 0 ] && grep -q 'collect.py' "$LOG" && ! grep -q 'cat /etc/pipe-cloudagent.env\|BRIDGE_API_KEY' "$LOG" && [ "$(grep -c '^ssh' "$LOG")" = 1 ]; check "cloud-monitor status: one session, runs the agent's own collector, never reads the key out" $?
AGENT_DIR="$T/none" CM install; [ "$?" = 1 ] && grep -q 'no cloud agent' "$T/err" && ! grep -q '^ssh' "$LOG"; check "cloud-monitor install: refuses before any ssh when the agent files are missing" $?
CM bogus; [ "$?" = 2 ]; check "cloud-monitor: no/unknown command is usage, exit 2" $?

echo; echo "passed $NPASS, failed $NFAIL"; [ "$NFAIL" -eq 0 ]
