#!/usr/bin/env bash
#
# Keeps ONE tracking issue per scanner (S2): opened when the scanner reports something, rewritten (and commented on, once) only when what it reports
# changes, closed when it reports nothing. An unchanged night is silent. Used by .github/workflows/security-scan.yml.
#
#   upsert-issue.sh <key> <title> <body-file> [loop]
#     key        audit | secrets | images  — the issue is found by its label `scan:<key>`
#     body-file  the report; EMPTY (or missing) means "nothing found": an open issue is closed
#     loop       as a 4th argument adds the `loop` label, so the self-improvement loop picks the issue up (only for what a code change can fix)
# Environment: GH_REPO (owner/name), RUN_URL (linked from the issue), TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID (optional, best-effort),
# GH (the gh binary, default `gh`).
set -uo pipefail

KEY="${1:?key}"; TITLE="${2:?title}"; BODY_FILE="${3:?body file}"; LOOP="${4:-}"
GH="${GH:-gh}"
LABEL="scan:$KEY"

say() { # Telegram is optional and never fails the run
  [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ] || return 0
  curl -s -m 15 -o /dev/null "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" --data-urlencode "text=$1" || true
}

open="$("$GH" issue list --label "$LABEL" --state open --json number --jq '.[0].number // empty' 2>/dev/null || true)"

if [ ! -s "$BODY_FILE" ]; then
  if [ -n "$open" ]; then
    "$GH" issue close "$open" --comment "The scan reports nothing any more — ${RUN_URL:-}" > /dev/null
    say "🟢 ${TITLE}: больше ничего не найдено"
  fi
  exit 0
fi

marker="scan-digest:$( (command -v sha256sum > /dev/null && sha256sum "$BODY_FILE" || shasum -a 256 "$BODY_FILE") | cut -c1-16)"
body="$(cat "$BODY_FILE")

Run: ${RUN_URL:-}

<!-- ${marker} -->"

if [ -z "$open" ]; then
  "$GH" label create security --color D93F0B --description "Security findings" > /dev/null 2>&1 || true
  "$GH" label create "$LABEL" --color FBCA04 --description "Tracking issue of the nightly $KEY scan (S2)" > /dev/null 2>&1 || true
  labels="security,$LABEL"
  if [ "$LOOP" = loop ]; then "$GH" label create loop --color 0E8A16 --description "For the self-improvement loop" > /dev/null 2>&1 || true; labels="$labels,loop"; fi
  "$GH" issue create --title "$TITLE" --label "$labels" --body "$body" > /dev/null
  say "🔴 ${TITLE}"
  exit 0
fi

current="$("$GH" issue view "$open" --json body --jq .body 2>/dev/null || true)"
case "$current" in
  *"<!-- ${marker} -->"*) ;; # same findings as last night: stay silent
  *)
    "$GH" issue edit "$open" --body "$body" > /dev/null
    "$GH" issue comment "$open" --body "The findings changed — ${RUN_URL:-}" > /dev/null
    say "🟠 ${TITLE}: список изменился"
    ;;
esac
