#!/usr/bin/env bash
#
# Tests for upsert-issue.sh with a fake gh and curl (no network):  bash infra/security-scan/test.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
PASS=0; FAILED=0
mkdir -p "$T/bin"

# the fake gh logs every call; the "open issue" is OPEN (its number) with its body in $T/open-body
cat > "$T/bin/gh" <<'SH'
#!/usr/bin/env bash
echo "$*" >> "$CALLS"
case "$1 $2" in
  "issue list") [ -z "${OPEN:-}" ] || echo "$OPEN" ;;
  "issue view") cat "$OPEN_BODY" 2> /dev/null ;;
esac
exit 0
SH
cat > "$T/bin/curl" <<'SH'
#!/usr/bin/env bash
echo "curl $*" >> "$CALLS"
SH
chmod +x "$T/bin/gh" "$T/bin/curl"
export PATH="$T/bin:$PATH" CALLS="$T/calls" OPEN_BODY="$T/open-body" RUN_URL="https://run/1"

ok() { PASS=$((PASS + 1)); echo "ok   $1"; }
bad() { FAILED=$((FAILED + 1)); echo "FAIL $1"; }
calls() { cat "$CALLS" 2> /dev/null; }
reset() { rm -f "$CALLS" "$OPEN_BODY"; unset OPEN TELEGRAM_BOT_TOKEN TELEGRAM_CHAT_ID; }
has() { calls | grep -q -- "$1"; }

printf 'finding A\nfinding B\n' > "$T/body"
: > "$T/empty"

# --- nothing found
reset; bash "$HERE/upsert-issue.sh" audit "Audit" "$T/empty"
has "issue create" && bad "clean, nothing open: opened an issue" || ok "clean, nothing open: nothing happens"
reset; OPEN=7 bash "$HERE/upsert-issue.sh" audit "Audit" "$T/empty"
has "issue close 7" && ok "clean, one open: it is closed" || bad "clean, one open: not closed"
reset; bash "$HERE/upsert-issue.sh" audit "Audit" "$T/does-not-exist"
has "issue create" && bad "missing body file: opened an issue" || ok "a missing body file counts as nothing found"

# --- findings, nothing open
reset; bash "$HERE/upsert-issue.sh" images "Images" "$T/body"
has "issue create --title Images --label security,scan:images --body" && ok "findings: issue created with its labels" || { bad "findings: issue created with its labels"; calls; }
has "loop" && bad "no loop label unless asked" || ok "no loop label unless asked"
reset; bash "$HERE/upsert-issue.sh" audit "Audit" "$T/body" loop
has "security,scan:audit,loop" && ok "the loop label is added when asked" || bad "the loop label is added when asked"
has "Run: https://run/1" && ok "the run is linked in the body" || bad "the run is linked in the body"
has "scan-digest:" && ok "the body carries a digest marker" || bad "the body carries a digest marker"

# --- findings, an issue is open
reset; bash "$HERE/upsert-issue.sh" audit "Audit" "$T/body"
# the open issue's body is what the first run wrote (its marker), so the same findings are silent
marker="$(grep -o 'scan-digest:[0-9a-f]*' "$CALLS" | head -1)"
reset; echo "old text <!-- $marker -->" > "$OPEN_BODY"; OPEN=9 bash "$HERE/upsert-issue.sh" audit "Audit" "$T/body"
if has "issue edit" || has "issue comment" || has "issue create"; then bad "same findings: stayed silent"; calls; else ok "same findings: stays silent"; fi
reset; echo "old text <!-- scan-digest:0000000000000000 -->" > "$OPEN_BODY"; OPEN=9 bash "$HERE/upsert-issue.sh" audit "Audit" "$T/body"
has "issue edit 9" && has "issue comment 9" && ok "changed findings: body rewritten and one comment" || bad "changed findings: body rewritten and one comment"
has "issue create" && bad "changed findings: did not open a second issue" || ok "changed findings: no second issue"

# --- Telegram
reset; TELEGRAM_BOT_TOKEN=t TELEGRAM_CHAT_ID=c bash "$HERE/upsert-issue.sh" secrets "Secrets" "$T/body"
has "curl .*api.telegram.org/bott/sendMessage" && ok "Telegram on a new issue" || bad "Telegram on a new issue"
reset; bash "$HERE/upsert-issue.sh" secrets "Secrets" "$T/body"
has "curl" && bad "no Telegram without the secrets" || ok "no Telegram without the secrets"
reset; echo "x <!-- $marker -->" > "$OPEN_BODY"; OPEN=9 TELEGRAM_BOT_TOKEN=t TELEGRAM_CHAT_ID=c bash "$HERE/upsert-issue.sh" audit "Audit" "$T/body"
has "curl" && bad "no Telegram when nothing changed" || ok "no Telegram when nothing changed"

# --- usage
bash "$HERE/upsert-issue.sh" 2> /dev/null && bad "no arguments should fail" || ok "no arguments is an error"

# --- sla.py: a finding must have a way out or a date
command -v python3 > /dev/null || { echo "python3 is needed"; exit 1; }
sla() { python3 "$HERE/sla.py" "$T/issues.json" --today 2026-12-24 "$@"; }
issue() { # number title labels(comma) createdAt [comments-json]
  python3 - "$@" <<'PY'
import json, sys
n, title, labels, created = sys.argv[1:5]
comments = json.loads(sys.argv[5]) if len(sys.argv) > 5 else []
print(json.dumps({"number": int(n), "title": title, "createdAt": created + "T00:00:00Z", "comments": comments,
                  "labels": [{"name": l} for l in labels.split(",") if l]}))
PY
}
owner() { printf '[{"authorAssociation":"OWNER","createdAt":"2026-12-20T00:00:00Z","body":"%s"}]' "$1"; }
slaset() { printf '[%s]' "$(IFS=,; echo "$*")" > "$T/issues.json"; }

slaset "$(issue 1 'secret in history' security,scan:secrets 2026-12-04)"
out="$(sla)"
echo "$out" | grep -q '^- #1 secret in history' && echo "$out" | grep -q 'ЧТО СДЕЛАТЬ' && echo "$out" | grep -q 'РЕШЕНИЕ' && ok "sla: an old finding with no loop and no decision is reported, with what to do" || bad "sla: an old finding is reported"

slaset "$(issue 2 'new' security,scan:images 2026-12-22)"
[ -z "$(sla)" ] && ok "sla: a finding inside the grace period is fine" || bad "sla: grace period"

slaset "$(issue 3 'audit' security,scan:audit,loop 2026-12-18)"
[ -z "$(sla)" ] && ok "sla: a finding the loop has is fine for two weeks" || bad "sla: loop within two weeks"
slaset "$(issue 3 'audit' security,scan:audit,loop 2026-12-01)"
sla | grep -q 'не справился' && ok "sla: …and reported when the loop has not coped for longer" || bad "sla: loop gave up"

slaset "$(issue 4 'port' exposure 2026-12-03 "$(owner 'РЕШЕНИЕ: порт нужен, внесём в baseline ДО 2027-01-15')")"
[ -z "$(sla)" ] && ok "sla: an owner decision with a date in the future is fine" || bad "sla: decision in the future"
slaset "$(issue 4 'port' exposure 2026-12-03 "$(owner 'decision: keep until 2026-12-20')")"
sla | grep -q 'срок вашего решения прошёл' && ok "sla: a decision whose date passed is reported" || bad "sla: decision overdue"
slaset "$(issue 4 'port' exposure 2026-12-03 '[{"authorAssociation":"CONTRIBUTOR","createdAt":"2026-12-20T00:00:00Z","body":"РЕШЕНИЕ: ничего ДО 2027-01-15"}]')"
sla | grep -q '^- #4' && ok "sla: a «decision» of someone who is not the owner does not count" || bad "sla: stranger's decision"
slaset "$(issue 4 'port' exposure 2026-12-03 "$(owner 'РЕШЕНИЕ: подумаем')")"
sla | grep -q '^- #4' && ok "sla: a decision with no date does not count" || bad "sla: decision without date"

slaset "$(issue 5 'permanent thing' security,permanent 2026-11-01)" "$(issue 6 'the report itself' security,scan:sla 2026-11-01)" "$(issue 7 'incidents' incidents 2026-11-01)" "$(issue 8 'chore' '' 2026-11-01)"
[ -z "$(sla)" ] && ok "sla: permanent, the report itself and issues that are not findings are left alone" || bad "sla: skipped issues"

slaset "$(issue 9 'second' security 2026-12-01)" "$(issue 10 'first' exposure 2026-12-01)"
[ "$(sla | grep -c '^- #')" = 2 ] && [ "$(sla | grep '^- #' | head -1 | cut -c1-5)" = '- #9 ' ] && ok "sla: every unresolved finding is listed, by number" || bad "sla: listing"

echo
echo "$PASS passed, $FAILED failed"
[ "$FAILED" -eq 0 ]
