#!/usr/bin/env python3
"""A finding of the security scanners must not hang without an owner and a date (S-rule of 2026-12-24).

Reads the open issues as `gh issue list --json number,title,labels,createdAt,comments` and prints a Markdown report of the ones that have
neither a way out nor a date; prints NOTHING when all is in order (upsert-issue.sh then closes the tracking issue).

An open issue labelled `security` or `exposure` is in order when ONE of these holds:
  - it is younger than --grace days (the scanner and the owner have just seen it);
  - it carries the label `loop`: the self-improvement loop takes it (a code or lockfile change can fix it) — until --loop-days, after that the
    loop is not coping and the owner is asked;
  - the owner has decided: a comment of the repository OWNER that starts with «РЕШЕНИЕ» (or «decision») and holds «ДО YYYY-MM-DD» (or «until
    YYYY-MM-DD») with a date that has not passed yet. The newest such comment counts.
Everything else is reported, with what to do. Issues labelled `permanent` or `scan:sla` (this report itself) are skipped.

  sla.py issues.json [--today YYYY-MM-DD] [--grace 7] [--loop-days 14]
"""
import argparse
import datetime as dt
import json
import re
import sys

WATCHED = {"security", "exposure"}
SKIPPED = {"permanent", "scan:sla"}
DECISION = re.compile(r"^\s*(РЕШЕНИЕ|decision)\b", re.IGNORECASE)
UNTIL = re.compile(r"\b(?:ДО|until)\s+(\d{4}-\d{2}-\d{2})\b", re.IGNORECASE)

WHAT_TO_DO = (
    "напишите в этом issue комментарий `РЕШЕНИЕ: <что делаем> ДО ГГГГ-ММ-ДД` (дата — когда вернёмся к вопросу), "
    "или добавьте метку `loop`, если поправить может помощник (правка кода или зависимостей)"
)


def parse_day(text):
    return dt.datetime.strptime(text[:10], "%Y-%m-%d").date()


def latest_decision(issue):
    """The date of the newest owner decision comment, or None."""
    found = None
    for comment in issue.get("comments") or []:
        if comment.get("authorAssociation") != "OWNER":
            continue
        body = comment.get("body") or ""
        if not DECISION.match(body):
            continue
        until = UNTIL.search(body)
        if not until:
            continue
        stamp = comment.get("createdAt") or ""
        if found is None or stamp >= found[0]:
            found = (stamp, parse_day(until.group(1)))
    return found[1] if found else None


def problem(issue, today, grace, loop_days):
    """Why this issue is not in order, or None."""
    labels = {label["name"] for label in issue.get("labels") or []}
    if not labels & WATCHED or labels & SKIPPED:
        return None

    age = (today - parse_day(issue["createdAt"])).days
    until = latest_decision(issue)

    if until is not None:
        if until >= today:
            return None
        return f"срок вашего решения прошёл ({until.isoformat()})"
    if "loop" in labels:
        return None if age <= loop_days else f"помощник (`loop`) не справился за {loop_days} дн."
    if age <= grace:
        return None

    return f"нет ни метки `loop`, ни решения владельца с датой (открыт с {parse_day(issue['createdAt']).isoformat()})"


def main(argv):
    parser = argparse.ArgumentParser()
    parser.add_argument("issues")
    parser.add_argument("--today", default=dt.date.today().isoformat())
    parser.add_argument("--grace", type=int, default=7)
    parser.add_argument("--loop-days", type=int, default=14)
    args = parser.parse_args(argv)

    with open(args.issues, encoding="utf-8") as handle:
        issues = json.load(handle)
    today = parse_day(args.today)

    lines = []
    for issue in sorted(issues, key=lambda item: item["number"]):
        why = problem(issue, today, args.grace, args.loop_days)
        if why:
            lines.append(f"- #{issue['number']} {issue['title']} — {why}")
    if not lines:
        return 0

    print("Находки безопасности без владельца или срока:\n")
    print("\n".join(lines))
    print(f"\n**ЧТО СДЕЛАТЬ:** по каждому пункту — {WHAT_TO_DO}.")

    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
