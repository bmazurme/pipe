#!/usr/bin/env bash
#
# Tells the cloud VM's reporting agent (infra/cloudagent) about the BRIDGE STACK (run as root ON the VM; cloud-monitor.sh drives it from a workstation). Idempotent.
# The agent was set up when the VM carried notes/places only; with the bridge stack on it (and the VM possibly leading) the «Облако (VM)» tile must see:
#   - the replica of bridge's database:  REPL_CONTAINER=bridge-pg REPL_USER=bridge REPL_PORT=5433 REPL_DB=ntlstl-db  (bridge-pg listens on 5433 and its user's own database does not exist,
#     so the agent's query had no way to reach it) — «no standby streaming» is a PROBLEM on the tile, lag from 60 s a remark, from 10 min a problem;
#   - who leads:  LEADER_URL=http://127.0.0.1:3300/api/v1/health/leader — the tile says «лидер: эта VM» or «запасная · лидер: pi» from bridge's own answer, not from a guess;
#   - the stack is CRITICAL:  `bridge_` and `bridge-pg` join CRITICAL_REGEX (a bridge_backend with fewer replicas than wanted is a problem; one scaled to 0 on purpose is ignored by the agent),
#     and bridge's own readiness `http://127.0.0.1:3300/api/v1/health` is a critical probe (200 on a fenced standby too — it asks the database, not the leader);
#   - the leader's backup:  a `bridge-dump` entry in BACKUP_FILES — the age of /srv/backups/last-success (the VM's daily dump): remark > 26 h, problem > 50 h.
# Only those lines of /etc/pipe-cloudagent.env are touched (the file holds the owner's key: nothing is printed from it, the mode stays 600), an entry already there is not added twice, and
# a CRITICAL_REGEX that is not of the form ^(a|b|…) is left alone and said so.
# Environment (tests): PIPE_ETC.
set -euo pipefail

ETC="${PIPE_ETC:-/etc}"
AGENT_ENV="$ETC/pipe-cloudagent.env"
[ -f "$AGENT_ENV" ] || { echo "no $AGENT_ENV — infra/cloudagent is not installed here (cloud-monitor.sh install does it)" >&2; exit 1; }

AGENT_ENV="$AGENT_ENV" python3 - <<'PY'
import os, re
path = os.environ["AGENT_ENV"]
lines = open(path).read().split("\n")
def get(key):
    for i, l in enumerate(lines):
        m = re.match(r'^' + key + r'=(.*)$', l)
        if m: return i, m.group(1).strip().strip('"').strip("'")
    return None, None
def put(key, value):
    i, _ = get(key)
    row = f"{key}='{value}'" if re.search(r"[\s|^()$]", value) else f"{key}={value}"
    if i is None:
        if lines and lines[-1] == "": lines.insert(len(lines) - 1, row)
        else: lines.append(row)
    else: lines[i] = row
def add_entry(key, entry, marker):
    _, cur = get(key)
    cur = cur or ""
    if any(marker in e for e in cur.split()): return False
    put(key, (cur + " " if cur else "") + entry)
    return True
for key, value in (("REPL_CONTAINER", "bridge-pg"), ("REPL_USER", "bridge"), ("REPL_PORT", "5433"), ("REPL_DB", "ntlstl-db"),
                   ("LEADER_URL", "http://127.0.0.1:3300/api/v1/health/leader")):
    put(key, value)
added = []
if add_entry("PROBES", "http://127.0.0.1:3300/api/v1/health|1", "127.0.0.1:3300/api/v1/health"): added.append("probe")
if add_entry("BACKUP_FILES", "bridge-dump=/srv/backups/last-success", "bridge-dump="): added.append("backup")
_, regex = get("CRITICAL_REGEX")
if regex is None:
    pass  # the agent's own default (^(bridge_|bridge-pg)) already covers the stack
elif "bridge_" in regex and "bridge-pg" in regex:
    pass
else:
    m = re.match(r'^\^\(([^()]*)\)$', regex)
    if m:
        put("CRITICAL_REGEX", "^(" + m.group(1) + "|bridge_|bridge-pg)")
        added.append("critical")
    else:
        print("CRITICAL_REGEX is not of the form ^(a|b) — left alone; add bridge_ and bridge-pg to it by hand")
open(path, "w").write("\n".join(lines))
print("the tile is told about the bridge stack: replica (bridge-pg:5433), leader URL" + "".join(", " + a for a in added))
PY
chmod 600 "$AGENT_ENV"
