# infra/dns — the project's DNS through REG.API (Stage 9, step 1)

The names that move when the leader moves (`bridge.ntlstl.dev`, `api.bridge.ntlstl.dev`) and the record that says **who leads**
(`_leader.ntlstl.dev` = `epoch=N;site=pi|vm;ts=…`, read by bridge's backend every 15 s — `docs/failover-drill.md`) are written by these scripts, from one place,
with guards. Source: `CLOUD-FIRST-PLAN.md` §5.5 and Stage 9.

| | |
|---|---|
| `regru.sh` / `regru.py` | the REG.API client for the zone (list, set A / TXT, add/remove a TXT or an A, save the zone) and a reader of what the zone's **own name servers** answer (`query`, `wait`) — no resolver and no cache in between |
| `flip.sh <vm\|pi> --epoch N [--apply] [--test]` | writes the leader record, then moves the addresses, then waits until ns1 and ns2 both show it. Dry run unless `--apply` |
| `acme-hook.sh auth\|cleanup` | certbot DNS-01 through REG.API (names whose port 80 does not reach the machine yet) |
| `fake_regru.py`, `test.sh` | a fake REG.API + a fake authoritative name server on 127.0.0.1; 61 tests (CI «infra scripts») |

## Where it runs, and the secrets
**REG.API answers only to the home address (89.207.218.46).** So the flipper lives on **white**; from a workstation it works through a tunnel
(`ssh -D 18080 pi@white`, then `ALL_PROXY=socks5h://127.0.0.1:18080 regru.sh …`). Settings: `/etc/pipe-dns.env` (or `~/.pipe-secrets/regru/env`), a plain
`KEY=VALUE` file read as **data** (never executed, so a password may hold `"`, `$`, `&`), mode 600 — a warning is printed if others can read it:

```
REGRU_USER=…        REGRU_PASS=…   (the older file calls it PASS: that works too)
REGRU_CERT=/etc/pipe-dns/pipe-dns.crt   REGRU_KEY=/etc/pipe-dns/pipe-dns.key    (the client certificate; when unset, pipe-dns.crt/.key next to the file are used)
```
The password goes to `curl` on stdin, never in argv, and is in no error message or log. **Whoever holds it controls the domain** — it is the most sensitive secret in the
project (the plan: age-encrypted, 2FA on the reg.ru account, transfer lock). Nothing here copies it to white: **that is the owner's decision**, and until it is made the flipper is run
from the workstation through the tunnel.

## `flip.sh`
```bash
flip.sh pi --epoch 5                      # what would change (nothing is written)
flip.sh pi --epoch 5 --apply              # do it
flip.sh pi --epoch 5 --test --apply       # the rehearsal on flip-test / _leader-flip-test — the live names are never touched
```
Order — the TXT first, so the **old site is told to stop before traffic moves**; then `bridge` and `api.bridge`; then the wait. The epoch is **given** (the one written into
`site_leader`), never invented here. Guards (exit 3, nothing written): the epoch must be higher than the highest in the record now (the same epoch for the same site is accepted — a
repeated run); a record that cannot be read from the name servers means the order cannot be checked, so it refuses; `--force` overrides both, for an emergency. The zone is saved
(`DNS_BACKUP_DIR`, default `~/.local/state/pipe-dns`, mode 600) before anything changes; a failure in the middle names that file. Exit 5 = written, but ns1/ns2 did not show it in time —
never a silent success.

Variables: `SITE_IP_VM` (89.169.132.49), `SITE_IP_PI` (89.207.218.46), `BRIDGE_NAMES` (`bridge api.bridge`), `LEADER_NAME` (`_leader`), `WAIT_SECS` (120; use 600 for a real switch).

## What the real REG.API does (measured 2026-12-02 on `flip-test`, not guessed)
- The calls `zone/add_txt`, `zone/add_alias`, `zone/remove_record` (`domains:[{dname}]`, `subdomain`, `text` / `ipaddr`, `record_type`, `content`) and `zone/get_resource_records` are accepted as written
  here. The official reference page is not machine-readable; the shapes come from two independent production clients (lego, Posh-ACME) and were then confirmed against the live API.
- **TTL is one value for the whole zone**, in the SOA (`ttl 10m`, `minimum_ttl 3h` today) — a record has none. The plan's «120 s for bridge» means lowering the zone's TTL in the reg.ru panel
  (`flip.sh` says so in a NOTE while it is longer than 5 minutes). Nothing here changes it: it is the owner's zone.
- **Propagation to the name servers is NOT seconds.** The API accepts a change at once, but ns1/ns2.reg.ru showed it only after **≈ 5.5 min for new records** (written 19:20:32, seen 19:25:44–19:26:00) and **≈ 4.5 min for a changed one**
  (`flip.sh` «done in 271s»). The plan's acceptance «a flip in < 2 min» does not hold for reg.ru; the default wait (`WAIT_SECS=120`) reports it honestly as exit 5 («written, not visible yet»), so
  for a real switch use `WAIT_SECS=600`. Count it into the RTO: a switch between sites is **≈ 5 min of DNS + the zone's TTL (10 min today) for resolvers that cached the old address**. The leader
  record is read from the name servers, so the old site is fenced ≈ 5 min after the write, **not** in 15 s — which is why the order «fence the old site by hand first» (below) matters.

## Switching between sites by hand (the order that matters)
There is no `promote` script yet: a switch **between** sites (VM ↔ home) needs a second site that holds a replica and a stack, which does not exist today (the home failover white → red keeps the
same public address and the same site, so it needs no DNS and no new term). When there is one, the order is the one in `docs/failover-drill.md`:
1. **fence the old site** (stop its stack / scale `bridge_backend` to 0, or power it off) — only then
2. **promote the database** on the new site (`infra/standby/promote.sh`, `infra/failover/failover-red.sh`) and **write the new term**: `UPDATE site_leader SET epoch = epoch + 1, site = '<site>' WHERE id = 1;` — remember the number
3. start the stack on the new site, check `/api/v1/health/leader`
4. `flip.sh <site> --epoch <that number> --apply` (rehearse with `--test` first)
5. wait for «done», then check `curl -sI https://api.bridge.ntlstl.dev/api/v1/health/leader` shows `X-Pipe-Site: <site>`.

## Rehearsal and cleanup
`flip.sh … --test --apply` writes only `flip-test` (A) and `_leader-flip-test` (TXT). Remove them with
`regru.sh remove-a flip-test <ip>` and `regru.sh remove-txt _leader-flip-test '<the text>'` (`regru.sh records` shows both).

## Not here yet
`promote` / `failback` between sites (needs the second site, above), the guardian that offers a switch (stage B of the plan), the second DNS provider (9b), the CAA record and certbot on the VM
(its hook works where the API answers — home — so a certificate for the VM would be made on white and copied).
