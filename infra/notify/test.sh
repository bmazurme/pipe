#!/usr/bin/env bash
#
# Tests for notify-telegram with a fake docker (no network):  bash infra/notify/test.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
PASS=0; FAILED=0
mkdir -p "$T/bin"
export PATH="$T/bin:$PATH"

cat > "$T/bin/docker" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$FAKE_DIR/argv"
printf '%s' "${NOTIFY_TEXT:-}" > "$FAKE_DIR/text"
printf '%s|%s' "${TELEGRAM_BOT_TOKEN:-}" "${TELEGRAM_CHAT_ID:-}" > "$FAKE_DIR/secrets"
echo x >> "$FAKE_DIR/calls"
printf '%s' "${FAKE_OUT:-{\"ok\":true,\"result\":{}}}"
SH
chmod +x "$T/bin/docker"
export FAKE_DIR="$T"
printf 'TELEGRAM_BOT_TOKEN=123456:SECRET-token_abc\nTELEGRAM_CHAT_ID=42\n' > "$T/notify.env"
export NOTIFY_ENV_FILE="$T/notify.env"
# The clock must not decide these tests: quiet hours are off except where a test turns them on with a fixed time.
export NOTIFY_QUIET_HOURS=off
export NOTIFY_QUEUE_DIR="$T/queue"
# No bridge way unless a test sets one up (a real /etc/pipe-boardagent.env on the machine running the tests must not count).
export NOTIFY_RELAY_ENV="$T/no-relay.env"
cat > "$T/bin/curl" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$FAKE_DIR/curl-argv"
cat > "$FAKE_DIR/curl-stdin"
for a in "$@"; do case "$a" in '{'*) printf '%s' "$a" > "$FAKE_DIR/curl-body";; esac; done
echo x >> "$FAKE_DIR/curl-calls"
printf '%s' "${FAKE_RELAY_OUT:-{\"delivered\":true}}"
SH
chmod +x "$T/bin/curl"
printf 'BRIDGE_API_URL=https://api.bridge.example/\nBRIDGE_API_KEY=brb_SECRET-relay-key\n' > "$T/relay.env"

run() { "$HERE/notify-telegram" "$@" > "$T/stdout" 2> "$T/stderr"; echo $? > "$T/code"; }
check() { if [ "$2" -eq 0 ]; then PASS=$((PASS + 1)); echo "ok   $1"; else FAILED=$((FAILED + 1)); echo "FAIL $1"; sed 's/^/     | /' "$T/stderr"; fi; }
fresh() { rm -f "$T/calls" "$T/argv" "$T/text" "$T/secrets" "$T/curl-calls" "$T/curl-argv" "$T/curl-stdin" "$T/curl-body"; rm -rf "$T/queue"; }
calls() { if [ -f "$T/calls" ]; then wc -l < "$T/calls" | tr -d " "; else echo 0; fi; }
relays() { if [ -f "$T/curl-calls" ]; then wc -l < "$T/curl-calls" | tr -d " "; else echo 0; fi; }
held() { find "$T/queue" -type f -name "q-*" 2>/dev/null | wc -l | tr -d " "; }

fresh; run "hello"
[ "$(cat "$T/code")" = 0 ] && [ ! -s "$T/stderr" ]; check "a delivered message: exit 0, nothing on stderr" $?
[ "$(cat "$T/secrets")" = '123456:SECRET-token_abc|42' ]; check "the token and chat id reach the container as environment variables" $?
! grep -q 'SECRET-token' "$T/argv"; check "the token is NOT on the docker command line" $?
grep -qx 'telegram-proxy-net' "$T/argv" && grep -q 'NOTIFY_PROXY=http://vpn-client:1080' "$T/argv"; check "it joins the shared network and uses the VPN proxy" $?

fresh; msg=$'multi\nline "quoted" $HOME `ls` ✅ кириллица'; run "$msg"
[ "$(cat "$T/text")" = "$msg" ]; check "newlines, quotes, \$ and backticks, emoji and Cyrillic arrive unchanged" $?

fresh; long="$(head -c 6000 /dev/zero | tr '\0' 'a')"; run "$long"
[ "$(wc -c < "$T/text" | tr -d ' ')" = 4000 ]; check "a text longer than Telegram's limit is cut to 4000 characters" $?

fresh; FAKE_OUT='{"ok":false,"description":"chat not found"}' run "x"
[ "$(cat "$T/code")" = 0 ]; check "a rejected message still exits 0 (an alert must not break its caller)" $?
grep -q 'not delivered' "$T/stderr"; check "…and says so on stderr" $?

fresh; FAKE_OUT='curl: (7) Failed to connect to https://api.telegram.org/bot123456:SECRET-token_abc/sendMessage' run "x"
! grep -q 'SECRET-token' "$T/stderr" && grep -q 'bot<token>' "$T/stderr"; check "a token echoed back in an error is masked in the log" $?

fresh; NOTIFY_ENV_FILE="$T/missing.env" run "x"
[ "$(cat "$T/code")" = 0 ] && grep -q 'cannot read' "$T/stderr" && [ ! -f "$T/calls" ]; check "no settings file: says so, exit 0, no container started" $?

fresh; printf 'TELEGRAM_BOT_TOKEN=abc\n' > "$T/partial.env"; NOTIFY_ENV_FILE="$T/partial.env" run "x"
[ "$(cat "$T/code")" = 0 ] && grep -q 'missing' "$T/stderr" && [ ! -f "$T/calls" ]; check "a missing chat id is reported, nothing sent" $?

fresh; run
[ "$(cat "$T/code")" = 0 ] && grep -q usage "$T/stderr" && [ ! -f "$T/calls" ]; check "no text: usage, nothing sent" $?

# --- quiet hours (23:00-08:00 by default; the time is injected with NOTIFY_NOW)
fresh; NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=03:15 run "deployed at night"
[ "$(cat "$T/code")" = 0 ] && [ "$(calls)" = 0 ] && [ "$(held)" = 1 ]; check "in the quiet hours a message is held, not sent" $?

fresh; for now in 23:00 23:59 00:00 07:59; do NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=$now run "m $now"; done
[ "$(calls)" = 0 ] && [ "$(held)" = 4 ]; check "the window wraps midnight: 23:00, 23:59, 00:00 and 07:59 are all quiet" $?

fresh; NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=08:00 run "morning"
[ "$(calls)" = 1 ] && [ "$(cat "$T/text")" = morning ]; check "08:00 is already out of the quiet hours: sent at once" $?

fresh; NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=14:00 run "daytime"
[ "$(calls)" = 1 ]; check "daytime: sent at once" $?

fresh; NOTIFY_QUIET_HOURS=13:00-15:00 NOTIFY_NOW=14:00 run "inside a daytime window"; q1="$(held)"
NOTIFY_QUIET_HOURS=13:00-15:00 NOTIFY_NOW=12:00 run "outside it"
[ "$q1" = 1 ] && [ "$(calls)" = 2 ]; check "a window that does not wrap midnight works too (and flushes before the next message)" $?

fresh; NOTIFY_QUIET_HOURS=off NOTIFY_NOW=03:00 run "always"
[ "$(calls)" = 1 ] && [ "$(held)" = 0 ]; check "NOTIFY_QUIET_HOURS=off sends at any hour" $?

fresh; NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=02:00 run "first"; NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=03:00 run "second"
NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=09:00 run "after"
[ "$(calls)" = 2 ] && [ "$(held)" = 0 ]; check "the first message after the window sends ONE digest, then itself, and empties the queue" $?

fresh; NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=02:00 run "first one"; NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=03:00 run "second one"
NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=09:00 run --flush
grep -q 'тихие часы (2)' "$T/text" && grep -q 'first one' "$T/text" && grep -q 'second one' "$T/text" && [ "$(calls)" = 1 ]; check "--flush sends the held messages as one digest with a count" $?

fresh; NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=02:00 run "kept"
NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=03:00 run --flush
[ "$(calls)" = 0 ] && [ "$(held)" = 1 ]; check "--flush inside the quiet hours does nothing" $?

fresh; NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=02:00 run "kept until it can go"
FAKE_OUT='{"ok":false}' NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=09:00 run --flush
[ "$(held)" = 1 ]; check "a digest that did not go out stays queued for the next try" $?

# --- urgent: goes out through the quiet hours, and leaves the held digest where it is
fresh; NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=03:15 run --urgent "leader is down"
[ "$(calls)" = 1 ] && [ "$(cat "$T/text")" = "leader is down" ] && [ "$(held)" = 0 ]; check "--urgent in the quiet hours is sent at once, not held" $?

fresh; NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=03:15 NOTIFY_URGENT=1 run "leader is down"
[ "$(calls)" = 1 ] && [ "$(cat "$T/text")" = "leader is down" ] && [ "$(held)" = 0 ]; check "NOTIFY_URGENT=1 does the same (how monitor-lib passes it on)" $?

fresh; NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=02:00 run "ordinary, held"
NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=03:00 run --urgent "urgent"
[ "$(calls)" = 1 ] && [ "$(cat "$T/text")" = "urgent" ] && [ "$(held)" = 1 ]; check "an urgent message does not drag the held digest along: the ordinary one still waits for the morning" $?

fresh; NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=03:15 NOTIFY_URGENT=0 run "ordinary"
[ "$(calls)" = 0 ] && [ "$(held)" = 1 ]; check "NOTIFY_URGENT=0 (or unset) leaves the quiet hours in force" $?

fresh; FAKE_OUT='{"ok":false}' NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=03:15 run --urgent "not delivered"
[ "$(cat "$T/code")" = 0 ] && grep -q 'not delivered' "$T/stderr"; check "an urgent message that cannot be delivered still exits 0 and says so" $?

fresh; run --urgent
[ "$(cat "$T/code")" = 0 ] && grep -q 'usage' "$T/stderr" && [ "$(calls)" = 0 ]; check "--urgent with no text is a usage error, nothing sent" $?

fresh; mkdir -p "$T/ro" && chmod 500 "$T/ro"
NOTIFY_QUEUE_DIR="$T/ro/queue" NOTIFY_QUIET_HOURS=23:00-08:00 NOTIFY_NOW=03:00 run "cannot be queued"
chmod 700 "$T/ro"
[ "$(calls)" = 1 ] && [ "$(cat "$T/text")" = "cannot be queued" ]; check "a queue that cannot be written to never loses the message: it is sent at once" $?


# --- the second way: through bridge
fresh; NOTIFY_RELAY_ENV="$T/relay.env" run "hello"
[ "$(relays)" = 0 ] && [ "$(calls)" = 1 ]; check "the direct way works: bridge is not asked" $?

fresh; NOTIFY_RELAY_ENV="$T/relay.env" FAKE_OUT='curl: (28) Connection timed out after 25002 milliseconds' run "backup failed"
[ "$(cat "$T/code")" = 0 ] && [ "$(relays)" = 1 ] && ! grep -q 'not delivered through bridge' "$T/stderr"; check "the VPN proxy does not answer: the message goes through bridge" $?
grep -qx 'https://api.bridge.example/api/v1/boards/agent/alert' "$T/curl-argv"; check "…to the board agent's alert endpoint" $?
python3 -c 'import json,sys; b=json.load(open(sys.argv[1])); sys.exit(not (b["text"]=="backup failed" and b["urgent"] is False and b["host"]))' "$T/curl-body"; check "…with the text, the board's name and «not urgent»" $?
! grep -q 'SECRET-relay-key' "$T/curl-argv" && grep -q 'Bearer brb_SECRET-relay-key' "$T/curl-stdin"; check "…the key on stdin as curl config, never on the command line" $?

fresh; NOTIFY_RELAY_ENV="$T/relay.env" FAKE_OUT='curl: (7) refused' run --urgent "the leader does not answer"
python3 -c 'import json,sys; sys.exit(json.load(open(sys.argv[1]))["urgent"] is not True)' "$T/curl-body"; check "an urgent message stays urgent through bridge" $?

fresh; NOTIFY_RELAY_ENV="$T/relay.env" FAKE_OUT='curl: (7) refused' FAKE_RELAY_OUT='{"statusCode":401}' run "x"
[ "$(cat "$T/code")" = 0 ] && grep -q 'not delivered: curl: (7)' "$T/stderr" && grep -q 'not delivered through bridge' "$T/stderr"; check "both ways fail: exit 0, both reasons on stderr" $?

fresh; NOTIFY_RELAY_ENV="$T/relay.env" NOTIFY_ENV_FILE="$T/missing.env" run "only bridge"
[ "$(cat "$T/code")" = 0 ] && [ "$(calls)" = 0 ] && [ "$(relays)" = 1 ]; check "no Telegram settings on this board: bridge alone carries it" $?

fresh; printf 'BRIDGE_API_URL=https://x\n' > "$T/nokey.env"; NOTIFY_RELAY_ENV="$T/nokey.env" FAKE_OUT='x' run "x"
[ "$(relays)" = 0 ] && grep -q 'no BRIDGE_API_URL / BRIDGE_API_KEY' "$T/stderr"; check "a bridge settings file without a key: said, not tried" $?

fresh; mkdir -p "$T/queue"; echo "05:12 held one" > "$T/queue/q-1-1"; echo "05:17 held two" > "$T/queue/q-2-2"
NOTIFY_RELAY_ENV="$T/relay.env" FAKE_OUT='curl: (28) timeout' run "--flush"
[ "$(held)" = 0 ] && grep -q 'held one' "$T/curl-body" && grep -q 'held two' "$T/curl-body"; check "the quiet-hours digest goes through bridge too, and the queue is emptied only then" $?
fresh; mkdir -p "$T/queue"; echo "05:12 held" > "$T/queue/q-1-1"
NOTIFY_RELAY_ENV="$T/relay.env" FAKE_OUT='x' FAKE_RELAY_OUT='{"delivered":false}' run "--flush"
[ "$(held)" = 1 ]; check "…and a digest neither way delivered stays queued" $?

echo; echo "passed $PASS, failed $FAILED"
[ "$FAILED" -eq 0 ]
