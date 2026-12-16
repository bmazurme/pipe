# Failover without split-brain: what is built and the drill (R8)

Source: `CLOUD-FIRST-PLAN.md` §5.2–§5.4, Stage 5 and Stage 10. This page is what exists **in the repository** and the checklist to prove it. The DNS half of the switch-over (the leader record and the addresses) is written now — `infra/dns/` (`flip.sh`, rehearsed on a test name, see its README);
`promote` and failback **between sites** (Stage 9 step 2) are not, because the second site they need does not exist yet. Until it does, nothing moves traffic automatically.
(`LEADER_ENFORCE` is on at home since 2026-12-02 — see the drill entry in `docs/incidents/`.)

## Switching it on at home (step by step)
On white the backend gets its settings from `~/.pipe/bridge.env` (`infra/bridge-pi/bridge-pi.yml` passes `SITE_ID`, `LEADER_ENFORCE`, `LEADER_TXT_NAME` through).
1. Add `SITE_ID=pi` to `~/.pipe/bridge.env` (the home site is `pi`; a cloud site would be `vm`), leave `LEADER_ENFORCE` empty, redeploy the core stack (`./deploy.sh ghcr stable`, or wait for autodeploy).
2. `curl -s https://api.bridge.ntlstl.dev/api/v1/health/leader` → `"site":"pi"`, `"leader":true`, `"enforce":false`, `"record":null`, `"unreadable":false`. `unreadable:true` = the backend cannot reach `ns1/ns2.reg.ru` over UDP 53.
3. Rehearse on a TEST name, never the live one: set `LEADER_TXT_NAME=_leader-test.ntlstl.dev` in `bridge.env`, redeploy, publish a TXT there `epoch=2;site=vm;ts=…` (reg.ru panel → DNS), wait ≤ 30 s → `superseded:true`, `leader:true` (enforcement is off, so it only reports). Delete the TXT → `superseded:false`.
4. Only then follow «The drill» below with `LEADER_ENFORCE=on` on the test name, and put the live name back (remove `LEADER_TXT_NAME`) when done.

## The rule
One leader. A site is the leader while no authoritative TXT record `_leader.ntlstl.dev` of the form `epoch=N;site=<other>;ts=…` has an epoch **higher** than the
`epoch` in that site's own `site_leader` row. A higher epoch of another site means «you were replaced»: stop. Anything unreadable means «no verdict»:
change nothing (a DNS outage must not stop a layer that works).

## What is built
| Part | Where | What it does |
|---|---|---|
| The term | table `site_leader` (one row: `epoch`, `site`), `leader/site-leader.entity.ts` | created at the first start with epoch 1 and `SITE_ID`; changed only by `promote` |
| The check | `leader/leader.service.ts`, `dns-txt.ts` | every 15 s reads the TXT from `ns1/ns2.reg.ru` directly; highest epoch of several records wins |
| The stop | `leader/leader-state.ts`, `leader-only.decorator.ts`, `leader.middleware.ts` | schedulers (29 jobs) skip, the Telegram poll waits, non-GET requests get 503 |
| The signal | `GET /api/v1/health/leader`, header `X-Pipe-Site` | 200 leading / 503 replaced; the watchers read the same |
| The boot gate | `infra/leader-gate/` (`pipe-leader-gate`, a systemd unit before docker) | a machine that comes back after the other site took over does not start the stack |

`LEADER_ENFORCE=off` (the default) only reports: `/health/leader` shows `superseded: true` and a warning is logged, nothing is stopped. That is the way to
watch it in production before enforcing it.

## Writing a new term (what `promote` will do; by hand until it exists)
On the new primary, after `pg_ctl promote`:
```sql
UPDATE site_leader SET epoch = epoch + 1, site = 'pi', "updatedAt" = now() WHERE id = 1;
```
and the TXT record `_leader.ntlstl.dev` = `epoch=<same number>;site=pi;ts=<UTC time>` (REG.API: `infra/dns/flip.sh <site> --epoch <that number> --apply`). The old site sees it within about 15 s **of the record reaching the name servers, which takes minutes, not seconds** (measured, `infra/dns/README.md`).
Order matters: **the old site is fenced first (stop its stack or scale the backend to 0), then the database is promoted, then the record is written.**

## The drill (quarterly, and after any change to this code)
Do it with enforcement on **on the test pair** (or on a `flip-test` zone name via `LEADER_TXT_NAME`), never first on the live names.

1. **Shadow.** `LEADER_ENFORCE` off on the live backend: `curl -s https://api.bridge.ntlstl.dev/api/v1/health/leader` → `leader: true`, `enforce: false`, `record` shows the TXT (or `null`).
2. **Fence.** Enforcement on, `LEADER_TXT_NAME` a test name. Publish `epoch=<own+1>;site=other`. Within 30 s: `/health/leader` is 503; a `POST` anywhere is 503; `GET /api/v1/health` is still 200; the app log has «was replaced»; no scheduled job and no Telegram poll runs (nothing new in `improve_runs`, the bot gets no 409).
3. **Unreadable record.** Block DNS to `ns1/ns2.reg.ru` from the backend: the state does not change (a working site keeps working, a fenced one stays fenced); `unreadable: true` in `/health/leader`.
4. **Back.** Publish `epoch=<own>;site=<own>` (or delete the record): within 30 s `/health/leader` is 200 and the schedulers run again.
5. **Boot gate.** With the record naming another site: `systemctl restart pipe-leader-gate` → exit 3, stack not started; set the record to this site → exit 0.
6. **Two backends, one database** (the acceptance of Stage 5): start a second backend on the same database with a different `SITE_ID` and a higher epoch in the record: the first stops its schedulers within 30 s and only one site's jobs run.
7. Write the result (date, what was seen, anything unexpected) in `docs/incidents/` as a drill entry, and the next date.

The drill is **not** the same as the real failover drill (Stage 10: stack off → promote → DNS → measure RTO/RPO); that waits for the cross-site `promote` (Stage 9 step 2) and a second site.

## Known remainder (from the plan)
A site that is alive but cut off from DNS and from our checks does not see the record; clients with a cached DNS answer may still write to it for up to the TTL (120 s).
That is the price of not turning «the network failed» into «fail over».
