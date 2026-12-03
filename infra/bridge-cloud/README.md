# infra/bridge-cloud — Stages 4, 6 and 7 of CLOUD-FIRST-PLAN: WireGuard, bridge's database, the (fenced) bridge stack and a restricted worker on the cloud VM

The cloud VM is to become layer 1 for bridge and the home boards layer 2. Stage 4 is the foundation, with **no traffic and no change to the running bridge**: a private tunnel between the VM and red,
bridge's own Postgres (`bridge-pg`) on the VM loaded from white, and a **test** replica of it on red. White stays the primary until Stage 8; nothing here writes to white or to its own replica on red (`bridgesb`).

| | |
|---|---|
| `wg-node.sh`, `wg-link.sh` | WireGuard `10.77.0.0/24`: VM `10.77.0.1`, red `10.77.0.2`. `wg-link.sh` (from a workstation) makes the keys on the nodes, exchanges the **public** keys, writes the configs, opens the firewall, starts the interface and waits for the first handshake |
| `bridge-pg.sh` | on the VM: the container `bridge-pg` (Postgres 16, the same major version as white's), the replication role and slot, `load` of a dump, row `counts`, `status` |
| `cloud-pg.sh` | from a workstation: `primary` (install + init on the VM), `load` (white → VM, ssh to ssh), `replica` (password VM → red, then `vm-standby.sh` on red), `compare`, `status` |
| `vm-standby.sh`, `vm-standby.yml` | on red: base backup over the tunnel, stack `bridgevm` (service `standby`, volume `vmstandby_pgdata`, 512 MB, nothing published) |
| `vm-standby-check-install.sh` | on red: a second 5-minute timer running `infra/standby/check.sh` against `bridgevm_standby` (alerts when the WAL receiver is not streaming) |
| `bridge-cloud.yml`, `deploy-cloud.sh`, `cloud-stack.sh` | **Stage 6**: the bridge stack on the VM (backend + frontend, fenced), its env/deploy script and the workstation driver (`deploy`, `verify`, `rehearse`) |
| `worker-vm.sh`, `cloud-worker.sh` | **Stage 7**: the restricted worker on the VM (hardened container, own network closed to the host and the tunnel, `selftest`, enrolment by stdin) |
| `certs.sh` | real TLS certificates for the bridge names on the VM: `issue` (DNS-01 on white, `--dry-run` = Let's Encrypt staging), `push` (white → VM, nginx vhosts), `status` (days left) |
| `test.sh` | 116 tests with fake wg / ufw / systemctl / docker / ssh (CI «infra scripts») |

**Status: done and verified on 2026-12-03** (the tunnel, `bridge-pg` on the VM loaded from white, the test replica on red, the health timer):
- tunnel: handshake in 1 s, ping 10.77.0.1 from red answers; the cloud-side firewall let UDP 51820 from the home address through without any change;
- `bridge-pg`: 73 tables, 101 MB, version 16.16; replication `streaming`, **lag 0 bytes**, slot `standby_red_vm` active; red `pg_is_in_recovery() = t`;
- `compare`: VM and red **equal on 73 tables**, and `compare --deep` (an md5 over every row of every table) **equal too**, although the VM is x86-64 and red is aarch64 — the architecture risk below did not show up in the data;
- a write on the VM (a probe table) was readable on red **within 3 seconds**; the probe was dropped;
- the 5-minute check on red: `ok: streaming, last message from the primary 3s ago`.

## Stage 6 — the bridge stack on the VM, fenced (done 2026-12-03)
`cloud-stack.sh deploy` puts the stack `bridge` on the VM: **backend and frontend, from the very GHCR images (digests) that white runs**, so the code is identical and no migration is pending. White is the leader, so this backend **starts fenced** and cannot
become a second one: `SITE_ID=vm`, `LEADER_ENFORCE=on` and `TELEGRAM_POLLING=false` are fixed in `bridge-cloud.yml` (not left to the environment); the term in the VM's copy of the database is set to epoch 0, older than the live leader record
`_leader.ntlstl.dev` = `epoch=1;site=pi` (written for this with `flip.sh pi --epoch 1 --apply`; `deploy` refuses unless both reg.ru name servers show it). A fenced backend serves reads and the health endpoints, answers every write with 503, runs none of the 29 scheduled jobs
and does not poll Telegram (`docs/failover-drill.md`). `deploy-cloud.sh up` itself refuses unless the term is epoch 0 and both images are pinned by digest.
- **Secrets:** nothing of white's except the sign-in allowlist `EMAILS`. This site has its own JWT secrets and a **placeholder** `CREDENTIALS_ENC_KEY` (the Claude/VPN tokens and secrets stored in the copy cannot be decrypted here), no Telegram, GitHub, OAuth or S3 secrets (the stack takes none; `deploy-cloud.sh set` refuses them).
  They are added at Stage 8, when this site is promoted. (The plan said Docker secrets; the backend reads plain environment variables, so a root-only env file, `/etc/pipe-bridge-cloud.env`, mode 600, is used instead.)
- **Database access:** the backend reaches `bridge-pg` at `10.77.0.1:5433` (a container cannot use the host's 127.0.0.1); `pg_hba` allows the Docker range 172.16.0.0/12 for the one database and the one role only. The first real deploy failed exactly there (no hba line) and `cloud-stack.sh` now re-runs `bridge-pg.sh init` first.
- **The old stack** `bridge` of the VM (a Yandex frontend; backend and worker at 0 replicas for weeks) is removed by `deploy` (plan D4); the VM's nginx vhosts for the bridge names already point at 127.0.0.1:3300 / :3305 and are unchanged. Their certificates **expired on 2026-11-15**: real ones come with the DNS switch (Stage 9), until then `--resolve` and `-k`.
- **`verify`** (on the VM, nothing changed): `/api/v1/health` 200 (the database answers over the tunnel, no pending migrations), `/health/leader` 503 «vm, superseded», a POST refused with 503, the frontend, the nginx path with `X-Pipe-Site: vm`, the «replaced» line in the log, no Telegram polling. Result: **all green**; 644 MB of memory still available on the VM.
- **`rehearse`** (what a fenced stack cannot show — writes): a **throwaway** backend (same image, an unfenced site `rehearsal`, host port 3399 that the firewall drops from outside, a random encryption key, no external secrets) on a **clone** of the database; a session of the clone is made valid and a JWT is signed with the throwaway's own secret.
  Result: signed-in request accepted (and 401 without the token), **a chat created and its messages read, a file uploaded and downloaded byte for byte and gone afterwards (the mailbox rule)**; no Telegram activity. Everything (container, database, files) is removed at the end, also on failure.

**Not done in Stage 6 (and why)**
- the VPN client for Telegram and the worker (D9) — **Stage 7**; so «a Worker job runs» and Telegram through the proxy are not exercised yet;
- sign-in through Yandex/GitHub OAuth — needs the real redirect on the real names, i.e. after DNS (Stage 8); the sign-in *state* (sessions of the copy) was exercised instead;
- the pull-deploy timer on the VM, release reports to the «Releases» tile and the version-drift alert (plan Stage 6 item 3) — the stack is deployed by `cloud-stack.sh` for now; a timer comes before it carries traffic;
- real TLS certificates (Stage 9).

## Stage 7 — the restricted worker on the VM (D9; installed 2026-12-03, waiting for its enrolment code)
`cloud-worker.sh install|start|selftest|enroll|status|stop|remove` (logic in `worker-vm.sh`, run on the VM). The container `pipe-worker-vm` runs the **GHCR worker image pinned by digest** (kept in `/etc/pipe-worker-vm.env`; `UPDATE=1 … start` re-pins) and polls the **active** bridge by name, like every worker —
so it works today against white and needs no change at Stage 8. A worker runs `claude --dangerously-skip-permissions` (arbitrary code) against task content, next to a production database copy, so everything it could reach is closed and **proved from inside the container** (`selftest`):
- its own Docker network `pipe-worker-net` (172.29.77.0/24); `raw/PREROUTING` drops everything from it to **any address of the host** (before the filter table, so the VM's own `-i br-+ ACCEPT` cannot let it in) and `DOCKER-USER` drops what it sends into the WireGuard tunnel; it can still reach the internet. A boot unit (`pipe-worker-vm-fw`) re-applies the rules;
- no Docker socket, no host mounts, no published port; read-only root, `--cap-drop ALL` except the two the image uses to drop to an unprivileged user for the job, `no-new-privileges`, `--pids-limit 256`, **512 MB** and one CPU at low priority, a 14-minute stop grace (the UI's command's numbers). The plan's ≤ 768 MB does not fit the VM's ~580 MB free; a job that needs more belongs on a Pi;
- **Result on the VM:** `selftest` all green — the host's sshd, the gateway, `bridge-pg` (10.77.0.1:5433) and red through the tunnel are **blocked**, `api.bridge.ntlstl.dev:443` is open. A control run proves the rules, not luck: a container on the default bridge reaches the host's sshd **and** `bridge-pg`; the worker's network cannot.
- The worker starts «not enrolled» (`mode: enrolment`) and waits. **Enrolment is yours:** Worker → Worker'ы → Добавить (a signed-in owner, with the TOTP step-up) gives a one-time `brn_…` code, valid 30 minutes; then `infra/bridge-cloud/cloud-worker.sh enroll < .yc-worker` (or `pbpaste | …`) (the code goes through ssh on stdin into the worker process, never into a command line).
  After that set its models and pins on the Worker page: **light jobs here, heavy ones on a Pi** (the plan: «лёгкие»; there is no job-class filter, so models and pins are the lever).
- **VPN** (the worker follows the bridge's active VPN connection by default; with a VPN set and its tunnel down it takes no jobs): measured from the worker's network on the VM — `144.225.67.202:443` (PaperVPN) **answers**; `185.125.231.78:443` and `95.81.127.173:443` **time out** (the first was noted as whitelisting the VM, but is the one dropped from the pool on 2026-11-21 — check its panel if it is still wanted; the second is known to drop traffic from here);
  `api.anthropic.com:443` answers directly, `api.telegram.org:443` does not — so Telegram from this VM needs the tunnel. The VM's address has to be allowed in the panels of the VPN servers actually in use: that is the owner's side.
- **Not done:** the VPN client for the VM's own backend (Telegram proxy, `TELEGRAM_PROXY_URL`) — it is needed only when the backend leads (Stage 8) and is configured then; «the worker takes a test job» — needs the enrolment above; the Stage 8 check «Pi workers take jobs from the VM» belongs to Stage 8.

## Real TLS certificates for the bridge names (done 2026-12-03)
`certs.sh`: **one Let's Encrypt certificate for `bridge.ntlstl.dev` and `api.bridge.ntlstl.dev`** (expires **2027-03-03**), issued with the **DNS-01** challenge — the only way before the DNS switch, since the VM's port 80 is not what these names point at yet. White issues it (REG.API answers only to the home address,
and the account password must not go to a cloud VM): `certbot` + `infra/dns/acme-hook.sh` write the two `_acme-challenge` TXT records, wait for both reg.ru name servers, remove them. It was rehearsed first against Let's Encrypt **staging** (`issue --dry-run`, saves nothing). No e-mail address is given to Let's Encrypt.
- **On the VM** the certificate is a copy in `/etc/pipe-certs/bridge-names/` (private key root-only, mode 600, in a 750 directory); the two nginx vhosts for the bridge names point at it (the old certbot files were expired since 2026-11-15; the vhosts are kept as `*.pre-pipe-certs`; `nginx -t` must pass or they are put back). The VM holds a copy of the certificate and **nothing that could change DNS**.
- **Checked:** `curl --resolve api.bridge.ntlstl.dev:443:89.169.132.49 https://…/` **without `-k`** — 200 and `ssl_verify_result=0`, issuer Let's Encrypt, both names in the certificate; the same for `bridge.ntlstl.dev`.
- **Renewal:** certbot's own timer on white renews at 30 days (the hooks carry their own environment, as the timer starts them with none). The copy to the VM is `certs.sh push` — **by hand for now**; `certs.sh status` shows the days left on both (exit 1 under 21 days). To make the VM pick it up by itself it needs one restricted read-only key on white (`rrsync`, only the certificate directory): that is a new access, so it is the owner's to allow.
- The VM's old certbot lineages for these two names remain and fail to renew (HTTP-01 cannot reach it); they are harmless and can be removed after Stage 8.

## The release timer on the VM (Stage 6 item 3)
`pipe-vm-autodeploy.timer` runs `vm-autodeploy.sh` every 5 minutes (`cloud-autodeploy.sh install|status|now` from a workstation): infra/autodeploy's release logic, for a stack of two services. **The same release id as white's** (commit + the three image digests), so «the two layers run the same code» is something one can compare.
- A new `stable` release → `bridge_backend` then `bridge_frontend` are updated **in place** to the published digests (start-first, Swarm's own rollback on a failing health check). The stack file is **not** reapplied: the fence lives there and changes only through `cloud-stack.sh`. The same soak as white's (a risky bot change waits 30 minutes) keeps the two layers in step; `now` skips it.
- **A safety check no other deploy has:** while this database's own term is epoch 0 (the VM is not the leader), the new backend must still answer `leader:false` — a release that makes the standby claim leadership is **rolled back and never recorded as deployed**.
- It does nothing when there is no stack, and while `bridge_backend` is wanted at 0 (fenced, or following the home after a failback). The **worker container is not touched** (replacing it would kill a running job; `UPDATE=1 worker-vm.sh start` is the deliberate way).
- **Not reported to the «Releases» tile, on purpose:** that endpoint has no notion of a site, its rows are unique per (commit, result), and a rolled-back report **pauses the whole automation** — a failure of a standby must not do that. A `site` field in bridge is the follow-up. What the owner sees instead is the **«Облако (VM)» tile** (infra/cloudagent): the running commit (`VERSION_FILE`), the age of `last-current` — touched on every pass where the VM is up to date, so a VM that has fallen behind (a failed or held release, a dead timer) becomes a remark after 26 h and a problem after 50 h — and the **days left of the bridge certificate** (`CERT_FILES`). The installer adds those three entries to `/etc/pipe-cloudagent.env` without printing or disturbing the key in it.
- Outcomes (deployed / waiting for the soak / rolled back / not verified) go to `/var/lib/pipe-vm-autodeploy/alerts.log` and to `NOTIFY_CMD` if set. The VM has no Telegram path of its own until it leads, so there is no message yet: the tile is the signal.

## Refreshing the VM's copy of the database (before Stage 8)
`refresh-vm-db.sh` (workstation; `--dry-run` first — it only reads) replaces the VM's copy with a fresh one from white **without a window where the copy is broken**, and without a new replica: the swap reaches red through the WAL like any other write.
1. **It refuses** unless this is really a copy: the database's own term must be **epoch 0** (a database that has led holds writes nowhere else), the public name must be answered by the **home** (`X-Pipe-Site: pi`), the replica on red must be **streaming with a small lag**, and white must answer. The VM is asked once, over one ssh session; a failure is reported, not retried.
2. **Staging:** a fresh `pg_dump` of white (only read) streams into a **separate** database `ntlstl-db_new` on the VM (`bridge-pg.sh refresh-load`; it needs 2.5× the live size + 200 MB free and says so). The live copy is untouched for the minutes this takes. A cut-off or damaged dump, or one without `site_leader`, removes the staging database and changes nothing.
3. **The swap** (`refresh-swap`, a few seconds): the backend is scaled to 0, the sessions of the live database end, it is renamed `ntlstl-db_prev_<time>` and the staged one takes its name — rolled back if the second rename fails —, **the database's own term is put back** (white's `site_leader` must not come with the data), the backend is scaled back to what it was **also when the swap failed**. One previous copy is kept (older ones are dropped): that is the way back (`dropdb` it once the new copy has proved itself).
4. **Checks:** the replica streams and catches up, `cloud-pg.sh compare --deep` (VM = red by content), and `cloud-stack.sh verify` (fenced, healthy). A failing check is a non-zero exit and says the previous copy is still there.
The row-level behaviour (rename, a session left open, a cut-off dump, the term) is tested against a **real Postgres** (`test-refresh-pg.sh`, a throwaway container; skipped where there is no docker), the orchestration against fakes (`test-refresh.sh`). Run it for real shortly before Stage 8: the copy is a snapshot, and white keeps writing.

## The uploaded files (D8, checked 2026-12-03)
**The question** — «do the local and the S3 driver address files the same way?» — **is answered yes.** A file is named by the key bridge stores in the database (`<uuid>.zip`, `chat/<uuid>.png`); the local driver keeps it at `<volume>/<key>`, the S3 driver at `<bucket>/<key>`, and every copy keeps that relative path. `file-store-compat.spec.ts` (backend) holds it with the real drivers: a directory mirrored into a bucket is readable by the S3 driver, a bucket copied into a directory is readable by the local one. Both sites run the **local** driver today (`STORAGE_DRIVER=local`; the Garage bucket `bridge-uploads` is only a mirror of white's volume), so a transfer between them is a plain directory copy. The database rows travel with the database (replication); the bytes do not, which is what this section is about.
- **`uploads-sync.sh`** (workstation; one ssh attempt per end, through the workstation): `status` — files and bytes at white, the VM, and red's two copies; `to-vm` — white's volume → the VM's (**Stage 8**: run it once beforehand to pre-seed, and again at T-0 with white's backend stopped); `from-vm` — the VM's volume → red's VM copy, by hand. A **merge**: nothing is deleted, an existing file is never overwritten (names are random uuids), more than `MAX_MB` (2000) is refused, and the result is **verified** (every source file at the destination, same size) or it exits 1 naming the files. Owners and modes travel (tar with numeric owners): the same image user owns them on both sides.
- **`vm-uploads-pull-install.sh`** (on red, as root): the daily copy of the VM's volume to `/srv/uploads-mirror-vm` — the twin of white's `infra/backup/install-uploads.sh` (same `uploads-pull.sh`: deleted files kept 14 days, a mass delete refused, an hourly freshness check), its own key, `/etc/pipe-uploads-vm.env`, a timer at 04:40 Moscow. It prints the one line for the VM's `authorized_keys` (`rrsync -ro` on the volume, from `10.77.0.2` only). **Needs your word** before it is wired to the VM: it gives red read access to the VM's files. Install it after the first `to-vm` (before that the VM has no volume and the pull would fail).
- **`promote-pi-red.sh`** now does the files before it starts the stack: an empty home volume is filled from white's copy (`/srv/uploads-mirror/current`), then the VM's copy is merged on top (add only, never overwrite or delete), and it says how old that copy is — what the VM took after its last copy is lost with it, which is stated, not hidden. No VM copy at all is a loud WARNING and a Telegram line, not a refusal: the home must still be able to lead.
- **Still true:** with the VM leading, files uploaded since the last daily copy (≤ 1 day) are lost if the VM dies. To shrink that, run `from-vm` before a planned switch.

## Stage 9 step 2 — promote and failback between the sites
`infra/failover/promote-pi.sh` (the VM is gone → the home leads) and `failback-vm.sh` (the VM is back → it follows the home), with `promote-pi-red.sh` on red; `bridge-pg.sh standby-from` is the VM's half of the failback (the old database kept aside, a new volume from a base backup, a new container as a standby, its name kept for later `init` runs).
Documentation, the safeguards and the known gaps: `infra/failover/README.md` → «When the VM leads». Not run for real yet (no second leader exists before Stage 8): tested against fakes; `promote-pi.sh --dry-run` was run live and **refused**, as it must while the VM answers.

## Running it (the order)
```bash
infra/bridge-cloud/wg-link.sh                 # the tunnel; waits for a handshake and pings 10.77.0.1 from red
infra/bridge-cloud/cloud-pg.sh primary        # bridge-pg on the VM, role replicator, slot standby_red_vm
infra/bridge-cloud/cloud-pg.sh load           # white's database → bridge-pg (refuses a non-empty one; --replace overwrites)
infra/bridge-cloud/cloud-pg.sh replica        # red: base backup over the tunnel + stack bridgevm
infra/bridge-cloud/cloud-pg.sh compare        # VM and red: exact row counts, must be equal
infra/bridge-cloud/cloud-pg.sh status         # streaming? lag? (exit 1 when not, or > 1 MB behind)
infra/bridge-cloud/cloud-stack.sh deploy      # Stage 6: the fenced bridge stack on the VM (needs the leader record: infra/dns/flip.sh pi --epoch 1 --apply on white)
infra/bridge-cloud/cloud-stack.sh verify      # …and its acceptance checks;  cloud-stack.sh rehearse  # the write paths, on a throwaway copy
ssh -t pi@192.168.50.12 'sudo bash ~/bridge-cloud/vm-standby-check-install.sh'   # the timer (after copying infra/standby and infra/bridge-cloud there)
```
Every step is idempotent; every refusal says why.

## Decisions and what differs from the plan
- **The database port is 5433, not 5432.** The VM's old shared `postgres` container (13.2, notes and places) already holds 5432 on every address of the host. `bridge-pg` runs with `--network host`, so **Postgres itself** decides what it listens on:
  `127.0.0.1` and `10.77.0.1` — never `0.0.0.0` (D2) — and nothing goes through Docker's NAT, which would bypass the host firewall. `ufw` lets 5433 in **on `wg0` only**; `pg_hba` lets in only the container's socket, `127.0.0.1` with a password, and the
  replication role from `10.77.0.2/32`.
- **WireGuard's UDP port (51820) is open to ONE address**, the home address 89.207.218.46, in `ufw` on the VM (additions only; `pipe-firewall-lockdown` is untouched). The cloud's own firewall (a Yandex security group on the VM's interface) must allow the same;
  `wg-link.sh` says so when no handshake comes. `AllowedIPs` is each peer's single address (`/32`): the tunnel carries traffic to that address and nothing else; no default route.
- **Private keys never leave their node** (`/etc/wireguard/pipe.key`, mode 600); the replication password is generated on the VM (`/etc/pipe-bridge-pg.env`, mode 600) and moves to red through two ssh sessions, unprinted.
- **The VM keeps its own copy of the database, loaded once** from a fresh `pg_dump` of white. It is not synced from white afterwards; before Stage 8 it is refreshed with `refresh-vm-db.sh` (below) — no `load --replace`, no new replica.
- **The replica on red is a second Postgres** (stack `bridgevm`) next to the home replica (`bridgesb`): one instance cannot follow two primaries. Costs about 100 MB on red.
- **Memory on the VM:** `bridge-pg` is capped at 384 MB (`shared_buffers` 96 MB, 60 connections); the VM had ≈ 760 MB available before it. `max_slot_wal_keep_size = 2 GB` caps what a stuck replica can make the VM keep.

## A risk to know about: the architectures differ
The VM is x86-64, red is aarch64. PostgreSQL says a physical standby must be the same architecture; in practice both are little-endian 64-bit with the same alignment, and bridge's database has **only btree indexes and no extensions beyond plpgsql**
(checked on white, 376 indexes), which is the safe case (the known trouble is the signedness of `char` in GiST/GIN/trigram-style indexes). Both images are Alpine (musl), so collation is the same on both. Still, this is the point of the **test** replica: Stage 4 proves it
(equal counts and equal row content, queries that run, a clean lag, a live write replayed), and the question is answered **before** anything depends on it. It held at this size; the drills (Stage 10) repeat the check. If it does not hold, the fallback is logical replication or dump-based failover for this pair (Stage 8 would then need a different promote path).

## Roll back
`wg-quick down wg0 && systemctl disable wg-quick@wg0` on both nodes; on the VM `docker rm -f bridge-pg; docker volume rm bridge_pg_data`, and the two ufw rules (`ufw status numbered`, `ufw delete N`); on red `docker stack rm bridgevm; docker volume rm vmstandby_pgdata`, and drop the slot on the VM first
(`select pg_drop_replication_slot('standby_red_vm')`) or it keeps WAL (capped at 2 GB). None of it touches the running bridge.

## Not here yet
- the dashboard tile for the lag (the plan's acceptance mentions it) and Telegram alerts beyond `ALERT_CMD` of the timer;
- Stage 8 is `infra/failover/switch-to-vm.sh` (written, tested against fakes, never run for real — start with its `check`); the reverse planned switch (VM leader again) is not written.
