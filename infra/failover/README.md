# infra/failover — white is gone: red takes over the whole stack

> The step-by-step manual runbook — building everything from scratch, every outage scenario with commands and checks, and the lessons of the 2026-12-11 drill — is [`docs/runbook-recovery.md`](../../docs/runbook-recovery.md); `infra/recovery/verify.sh` is its one-command, read-only state check.

`infra/standby` keeps a hot copy of the database on red. This is the rest: the application, the files, the secrets, the roles.
It is a **runbook with scripts you start by hand** — deliberately not automatic (you asked for a manual confirmation, and a
promoted replica next to a living primary is worse than an outage).

```
infra/failover/prepare-red.sh        while white is UP — gets red ready (once; again after a secret changes)
infra/failover/failover.sh           when white is GONE — from your workstation, with your age key
   └─ failover-red.sh (runs on red)  promote → uploads → roles + fence → deploy → health → Telegram
you: router 80/443 → red             the one step no script can do for you
```

## What is ready on red (`prepare-red.sh`, done 2026-10-13)

| Piece | Where on red | Note |
|---|---|---|
| Secrets | `~/.pipe/bridge.env.age` | white's `bridge.env` **encrypted** with the age key the backups use — JWT secrets and `CREDENTIALS_ENC_KEY` are not at rest in plain text on a second board. Decrypted only by `failover.sh`, with **your private key** |
| Database | stack `bridgesb`, volume `standby_pgdata` | the streaming replica (`infra/standby`) |
| Uploads | `/srv/uploads-mirror/current` | pulled daily from white (`infra/backup/uploads-pull.sh`); also in the Garage bucket `bridge-uploads` |
| Stack | `~/bridge-pi/*` (scripts, `bridge-pi.yml`, `worker-pi.yml`, `Caddyfile`) | the same files white uses |
| Images | local, refreshed daily 05:30 (`pipe-prepull.timer`) | GHCR `:stable` ×3, postgres, caddy, xray — a failover does not wait for downloads |
| Worker + VPN | stay on green | untouched: the worker reaches bridge by its public address, which follows the router |

`prepare-red.sh --check` says whether red's encrypted copy is still current (re-run `prepare-red.sh` after you change a secret);
`AGE_IDENTITY=… prepare-red.sh --verify` proves it decrypts with your key. **Do the `--verify` once now, with your key** — an encrypted
copy you cannot decrypt is no copy.

## The failover

Preconditions you check yourself: white is really down (power, network, dead NVMe) — not just slow; a Swarm quorum remains
(white, red, blue are managers: any two of them); you have your age private key at hand.

```bash
AGE_IDENTITY=~/Documents/pipe-backup-key.txt infra/failover/failover.sh --dry-run    # checks everything, changes nothing
AGE_IDENTITY=~/Documents/pipe-backup-key.txt infra/failover/failover.sh              # asks you to type FAILOVER
```

`failover.sh` **refuses** while white answers ping or ssh (`I_KNOW_WHITE_IS_ALIVE=yes` is the only way past, for a planned switch you have
prepared by switching white's stack off yourself), shows how stale the replica is (the data you can lose, plus what white wrote after its
last message), decrypts the secrets with your key straight onto red (mode 600), and runs `failover-red.sh` there:

1. **promote** the replica to a read-write primary;
2. **restore the uploads** from `/srv/uploads-mirror` into the `bridge_uploads` volume (only into an empty volume);
3. **roles and fence** — red gets `bridge-primary=true` and `failover=active`, the label comes off white. While `failover=active` sits on a
   node, `deploy.sh`, `deploy-worker.sh` and the auto-deploy **refuse to run on any other node**: white, when it comes back, cannot
   redeploy the stack and revive its old, diverged database;
4. **deploy** the stack on red from GHCR with `POSTGRES_HOST=postgres-standby POSTGRES_REPLICAS=0` (the database is the promoted replica;
   the stack's own `postgres` service stays at zero so the old primary can never start);
5. **wait** for the API to report a healthy database, and message you on Telegram.

Then yours — **unless the floating address is installed (`infra/vip`): then the address follows Caddy to red by itself and there is nothing to do** — **router (ASUS) → Virtual Server: forward TCP 80 and 443 to 192.168.50.12.** DNS does not change (the records point at the home
address). Caddy re-issues the certificates once the ports reach red (HTTP-01; a minute or two, then the site is on HTTPS again).

What you lose: writes that had not reached the replica (seconds, usually none), and uploads since the last daily copy (≤ 1 day).
What is **not** carried over: Caddy's certificates (re-issued), the worker's in-flight jobs (they fail and can be started again).

## Going back (or not)

You do not have to go back. The simplest recovery is the symmetric one: **red stays the primary and white becomes its replica.**
That is scripted now:

```bash
# white is up again, its stack OFF (docker stack rm bridge — the fence already stops anything from redeploying it)
infra/failover/failback.sh --dry-run    # checks only
infra/failover/failback.sh              # asks you to type FAILBACK
```

It refuses unless red is the primary (out of recovery, `failover=active`), white answers and runs no bridge services, and white has no
`standby_pgdata` volume yet. It allows replication and creates the slot `standby_white` on red, takes a base backup of red's database into a **new**
volume on white, starts it as stack `bridgesw` and waits until white is streaming. White's old database volume (`bridge_pgdata`, the diverged
copy) is never touched — remove it yourself when you are sure. `failover=active` stays on red.

Not covered by the script (do them by hand, once white is a replica): the jobs that assume white is the primary — the backup/Garage/uploads timers
on white and red, and the auto-deploy — and `prepare-red.sh`'s counterpart if you want white ready to take over again. To make white the **primary again** (the original shape: white primary, red replica) there is a planned switch back:

```bash
infra/failover/switchback.sh --dry-run    # checks only
infra/failover/switchback.sh              # asks you to type SWITCHBACK; the site is down a few minutes
```

It needs red = primary, white = its streaming replica (`failback.sh` first), both boards up. It stops the application on red, copies the uploads made
meanwhile red → white (additive), rebuilds white's database from red's with a base backup (white's diverged old copy is first **copied aside** as
`bridge_pgdata_diverged_<date-time>`, and the copy is checked), moves the roles (red loses `failover`/`bridge-primary`), deploys on white, then rebuilds red as
white's replica (red's promoted database is kept as `standby_pgdata_prev_<date-time>`). If it stops half way it prints how to bring the site back on red.
`test-switchback.sh` covers the checks and the order (15 checks, fake ssh).

## Switching to the VM on purpose (Stage 8): `switch-to-vm.sh`
```bash
infra/failover/switch-to-vm.sh check                              # every precondition and the plan; changes nothing
infra/failover/switch-to-vm.sh switch --accept-no-leader-backup   # asks you to type SWITCH-TO-VM
infra/failover/switch-to-vm.sh abort                              # undo a half-done switch while the record still names the home
```
The home leads, the VM is a fenced standby (`bridge-cloud`); this makes the VM the leader, from your workstation, in an order that **stops the old leader before the new one may write** and moves no traffic until the new leader has been seen working on its own address:
1. **white is fenced for good** — its node gets the label `leader-site=vm` (white's `deploy.sh` and `autodeploy.sh` then refuse to start the stack: they would otherwise bring the home back next to the VM), *then* its backend is scaled to 0 (the window starts here: no writes, no schedulers, no Telegram long poll at home).
2. **final data** — `refresh-vm-db.sh` (a staged database + rename swap on the VM, the VM database's own term kept), then `uploads-sync.sh to-vm` (white's bucket staged and copied: white runs the S3 driver, the VM the local one) and `landing-sync.sh to-vm` (the promo landing volume; a failure there is a warning, not a rollback).
3. **secrets** — `deploy-cloud.sh load-secrets`: exactly white's JWT/encryption keys, sign-in (OAuth), Telegram, alert and GitHub values (the list is the same in the script and in `deploy-cloud.sh`, a test holds them equal); **not** the database password, the Garage keys, the vpn-client proxy, `SITE_ID` or the worker's key. They pass through the workstation and are never printed. The stack is redeployed — still fenced — and must answer health 200 / leader 503. (Telegram goes out through the backend's *own* tunnel, the active VPN connection with xray in the image: no vpn-client container on the VM.)
4. **the VM's term** `N / vm` (N = the highest epoch seen + 1): the fenced backend reads it within 15 s and stops being fenced. It must report `/health/leader` 200, and **from your machine, over the real certificate, `--resolve`d to the VM's address**, the API and the frontend must answer 200 from the VM — all before DNS is touched.
5. **DNS** on white: `flip.sh vm --epoch N --apply` (the record first, then the addresses), then the public name must answer from the VM (zone TTL up to 10 minutes — a name that still points at the home from your resolver is reported, not a failure).

**The point of return is before step 5.** A failure in steps 1–4 puts everything back by itself: the VM's term returns to 0 (fenced again), white is unlabelled and its backend returns to the replica count it had. After the record is written there is no automatic way back — the script says so; going back is a switch the other way, with a higher epoch (not written yet). `abort` does the same undo by hand and **refuses** once the record names the VM.

**It refuses** (and `check` says so) unless: both hosts answer over ssh; the leader record at **both** name servers says `site=pi`; the public name is answered by the home; the VM database's own term is 0/vm and its replica on red streams; **white's `deploy.sh` and `autodeploy.sh` carry the `leader-site` guard** (copy `infra/bridge-pi/deploy.sh` to `~/bridge-pi/` and `infra/autodeploy/autodeploy.sh` to `/usr/local/lib/pipe-autodeploy/` on white first — autodeploy does not update `~/bridge-pi`); the VM runs the **same backend and frontend images as white** (the migrations); white's secrets file holds the keys; the VM's certificate has ≥ 14 days; `flip.sh` accepts the epoch; no `leader-site` label is left from an earlier try. **the leader's backup must be ready** (the VM's daily dump, red's pulled copy of it and `backup-follow.sh` on red — `infra/bridge-cloud/README.md` → «The leader's database backup»), or `--accept-no-leader-backup` says you know that white's own backup would keep dumping the stale database and only the replica on red would protect the data. When it is ready, right after DNS the VM dumps its live database and red's canonical copy is pointed at it.

**Not done by the script** (it repeats this at the end): the VPN whitelists for the VM's address (the bridge's tunnel needs them for Telegram — check the bot answers `/status`), the limits of the landing (a page published while the VM leads reaches the public page only after the way back; counter hits are lost while white's backend is off — see `infra/bridge-cloud/README.md`), red's old replica of white (`bridgesb`). Tested against fakes (`test-switch.sh`, 68 checks: every refusal, the order, every automatic rollback, the secrets carried and not printed); **never run for real** — `check` against the live hosts is the first step.

## The planned way back (VM → home): `switch-to-pi.sh`
```bash
infra/failover/switch-to-pi.sh check     # every precondition and the plan; changes nothing
infra/failover/switch-to-pi.sh switch    # asks you to type SWITCH-TO-PI
infra/failover/switch-to-pi.sh abort     # undo a half-done switch while the record still names the VM
```
For a VM that is **alive and leading** (the state `switch-to-vm.sh` leaves); a dead VM is `promote-pi.sh`, a VM that comes back after that is `failback-vm.sh`. The mirror of the switch to the VM — the old leader stops before the new one may write, and no traffic moves until the new leader has been seen working on its own address:
0. **prepare** (the live site is not touched): `bridge-pg.sh` is put on white, white pulls the VM's exact images.
1. **the VM stops writing** — its backend is scaled to 0 (its autodeploy does nothing while the backend is wanted at 0). Its database term is *not* touched before DNS, so putting it back is only «scale the backend up».
2. **final data** — a dump of the quiet VM database is restored into a staged `ntlstl-db_new` on white and swapped in (`bridge-pg.sh refresh-load`/`refresh-swap`, run against white's `bridge_postgres` container). **White's own previous database is kept** as `ntlstl-db_prev_<time>` (the plan: do not drop it for 7 days); the swap reaches red through the WAL, so red is white's replica again without a rebuild. The row counts of **every table** on both sides must be equal, else it is a failure. The uploaded files follow (`uploads-sync.sh to-white`, a merge into white's bucket) and then the promo landing volume (`landing-sync.sh to-white`; a failure is a warning).
3. **white is made ready** — its database term becomes `N / pi` (N = the highest epoch seen + 1) and its backend/frontend services are set to the **VM's exact images** (the data carries the VM's migrations; an older home image must never meet it).
4. **white leads** — the `leader-site` label comes off the node (its `deploy.sh`/autodeploy act again), the backend is scaled up and must answer health 200 / leader 200 on its own port; then, **from your machine, over the real certificate, `--resolve`d to the home's public address**, the API and the frontend must answer 200 from the home.
5. **DNS** on white: `flip.sh pi --epoch N --apply` (the record first, then the addresses), then the public name must answer from the home.
6. **the VM becomes the fenced standby it was** — term `0 / vm`, `TELEGRAM_POLLING` off, the stack redeployed, the backend must answer leader **503**; otherwise it is scaled to 0 (a stopped backend is always safe). The backup chain follows white again (white dumps now, red's canonical copy is pointed at white) if it followed the VM.

**The point of return is before step 5.** A failure in steps 1–4 puts everything back by itself: white is labelled `leader-site=vm` and its backend stopped again, the VM's backend returns to the replica count it had. A failure at step 0 changes nothing at all. After the record is written there is no automatic way back — going back is `switch-to-vm.sh` with a higher epoch. A failure of step 6 or of the backup follow is reported with the exact command; DNS has already moved.

**It refuses** unless: ssh answers on all three hosts; the record at **both** name servers says `site=vm` with the epoch the VM's database holds; the public name is answered by the VM and its backend reports leader; white's backend is at 0 and its node carries `leader-site=vm`; white's postgres runs and is a primary; the VM's images are pinned by digest; white has its secrets file and `flip.sh`, and `flip.sh` accepts the new epoch. A white database with no streaming replica is a warning, not a refusal. It shares the lock of `switch-to-vm.sh`.

**A flaky path to the hosts.** Both switch scripts open ONE shared ssh connection per host up front (6 tries, 10 s apart; `ControlMaster=auto`, `ControlPersist=30m`, keep-alives) and every later command rides on it; the stages re-open one that dropped, and so does the way back. Reason: a VPN on the operator's machine dropped about one new connection in six at the ssh banner (`Connection timed out during banner exchange`), which stopped the 2026-12-04 switches at step 3 — before anything reached the VM — and rolled them back. If a host never answers, the check is refused and nothing is changed.

**Afterwards:** the VM's database is a copy as of the switch — run `infra/bridge-cloud/refresh-vm-db.sh` before the next `switch-to-vm.sh`; drop white's kept previous database after the week. Tests: `test-switch-pi.sh` (71 checks, fake ssh) and `test-way-back-pg.sh` (the data path on two real Postgres containers: dump → staged load → swap → counts → term; skipped without docker).

## Returning the VM as leader after the home took over (`return-to-vm.sh`)
```bash
infra/failover/return-to-vm.sh check                             # every precondition and the plan; changes nothing
infra/failover/return-to-vm.sh switch [--accept-no-leader-backup]   # asks you to type RETURN-TO-VM
infra/failover/return-to-vm.sh abort                             # undo a half-done switch while the record still names the home
```
The state this starts from is what `promote-pi.sh` leaves, plus `failback-vm.sh`: the home leads **from red** (the promoted `bridgevm_standby`, epoch N / site pi, the stack on red, `bridge-primary` + `failover=active` on red's node), and the VM's `bridge-pg` is a **streaming replica** of it with its backend at 0. `switch-to-vm.sh` does not fit here — it starts from «white leads, the VM is a fenced standby with its own term 0/vm» (its `check` refuses with «the VM's database has its own term …»). So there is no dump and no staged copy: the replica is **promoted** once it has everything. Same order as the other switches — the old leader stops before the new one may write, no traffic moves until the new leader has been seen working on its own address, DNS last:
0. the helper scripts go to the VM and it **pulls the home's exact images** (the data carries their migrations — the VM's own image may be older);
1. red's node gets `leader-site=vm` (deploy.sh/autodeploy then refuse to start a stack there; blue's primary-watch reads the label from the node that holds `bridge-primary`, i.e. red), **then** the home's backend is scaled to 0 — the window starts;
2. the replica must have replayed everything (lag 0) and **every table must hold the same number of rows** on red and the VM; uploads (`uploads-sync.sh to-vm`) and the landing (`landing-sync.sh to-vm`, warning only) follow;
3. the home's keys → `deploy-cloud.sh load-secrets` (through the workstation, never printed), `TELEGRAM_POLLING=true`; **then** `bridge-pg.sh promote` (pg_promote; the role `bridge` gets this stack's password back — the data carries the home's; the replication role and slot `standby_red_vm`), the VM's term `N+1 / vm`, and the stack with the home's images (`deploy-cloud.sh up --as-leader`, which accepts only a term «epoch ≥ 1, site vm»); health 200 / leader 200 on its own port;
4. from the workstation, over the real certificate, `--resolve`d to the VM's address, API and frontend answer 200 — before DNS;
5. DNS on white: `flip.sh vm --epoch N+1 --apply` — **the point of return is before this step**;
6. the home becomes the VM's replica again: red's promoted database is stopped, its volume is **copied aside** (`vmstandby_pgdata_home_<time>`, kept) and rebuilt as a standby of the VM (`cloud-pg.sh replica`) — what `promote-pi.sh` expects to find; the backup chain follows the VM.

**A failure before step 5 undoes itself:** the VM's backend stops first, then the label comes off red and its backend returns. If it failed after the VM's replica was promoted, the VM's database is a primary now, no longer a replica — run `failback-vm.sh` again (it keeps the old database aside). After the record is written there is no automatic way back (`promote-pi.sh`). Red's old database is stopped **before** the rebuild on purpose: a stale primary left running on red is what `promote-pi.sh` would «continue» with; with the service gone it refuses until the replica streams again.

**What you do first (ЧТО СДЕЛАТЬ):** 1) `infra/failover/failback-vm.sh` and type FAILBACK-VM — the VM becomes the home's replica; 2) `return-to-vm.sh check` until it says «every precondition holds»; 3) `return-to-vm.sh switch` and type RETURN-TO-VM; 4) afterwards open the site, send `/status` to the bot, and drop the kept volume `vmstandby_pgdata_home_*` on red after a week. Tests: `test-return.sh` (77 checks, fake ssh/curl) and, for the two helpers it needs, `infra/bridge-cloud/test.sh` (`bridge-pg.sh promote`, `deploy-cloud.sh up --as-leader`). **Never run for real** — `check` against the live hosts is the first step.

## Rehearsal checklist (needs a window of about an hour; white switched off)

Before (white up, evening or weekend, nobody mid-task):
1. `AGE_IDENTITY=… infra/failover/prepare-red.sh --check` — red's encrypted secrets are current; `infra/standby/status.sh` — the replica streams, lag ≈ 0.
2. A fresh backup is there (`infra/backup`, Telegram "backup ok"); note the time.
3. Write down the last upload and the last Worker job (to compare afterwards); finish or stop running jobs.
4. Router admin open in a tab (Virtual Server rules for 80/443 → 192.168.50.11).

The switch:
5. Power white off (or pull its network) — `failover.sh` refuses while it answers.
6. `AGE_IDENTITY=… infra/failover/failover.sh --dry-run`, then the real run; type FAILOVER.
7. Router: forward 80/443 to 192.168.50.12. Wait for Caddy's certificates (1–2 minutes).
8. Check: `curl https://api.bridge.ntlstl.dev/api/v1/health`, sign in, open the last parcel and upload a new file, send a chat message (worker on green answers), Telegram says "Переключение выполнено".
9. Compare with step 3: nothing missing except what the README says you may lose.

The way back:
10. Power white on; **do not** start its stack (`docker stack ls` on white shows nothing named bridge — the fence refuses a deploy).
11. `infra/failover/failback.sh --dry-run`, then the real run; type FAILBACK; confirm white streams.
12. Router stays on red (red is the primary now). Re-check the site once more and re-run `prepare-red.sh` if secrets changed.

Stop and look if: `failover.sh` refuses (read why, do not force); the API is not healthy in 5 minutes (`docker service ps bridge_backend` on red);
Caddy cannot get certificates (are 80/443 really forwarded?).

## The weekly dry run (`rehearse.sh`)

The checklist above needs a window of an hour. Between such windows, every Monday, the Mac runs what can be checked **without touching anything**:

- `switch-to-vm.sh check` while the home leads (`X-Pipe-Site: pi`), `switch-to-pi.sh check` while the VM leads — the PLANNED switch away from the current leader: ssh to all three hosts, the leader record at both name servers, images pinned by digest, white's secrets file and `flip.sh`, a streaming replica;
- `prepare-red.sh --check` — red's encrypted copy of the secrets is still the current one;
- `prepare-red.sh --verify` — only when `AGE_IDENTITY` is set: red's copy opens with your age key.

The result goes to bridge (`POST /api/v1/boards/agent/rehearsal`, a personal key with scope «boards»): a row on the Dashboard under the restore drill, an item in «Требует внимания», and a Telegram message with a «ЧТО СДЕЛАТЬ» block when a check was refused (at once) or no rehearsal has arrived for 21 days (daily). Not rehearsed here on purpose: `failover.sh` / `promote-pi.sh --dry-run` need the other side to be down and refuse a living one — that would be a false alarm every week; they stay in the checklist.

```bash
bash infra/failover/install-rehearse-mac.sh install   # a launchd agent, Mondays 10:30; creates ~/.config/pipe/rehearsal.env — fill in BRIDGE_URL, BRIDGE_API_KEY (and AGE_IDENTITY)
bash infra/failover/rehearse.sh                       # once by hand, now; exit 0 = every check passed, 1 = the move would be refused (reported), 2 = not delivered (kept, goes out next time), 3 = skipped (off the home network / no leader named)
bash infra/failover/install-rehearse-mac.sh status
```

A laptop away from home is not a broken failover: with white unreachable the run is skipped and nothing is reported — the Dashboard's «переезд не репетировали N дн» is what notices a rehearsal that never gets to run. Tests (fake ssh/curl/scripts): `bash infra/failover/test-rehearse.sh`.

## Rehearsal status

Never run on the real boards with white switched off — the scripts are tested against fakes (`test.sh` for the failover, `test-failback.sh` for the
way back: refuses on a replica that is not promoted, a missing fence label, a white that still runs services or already has a replica volume; never
touches white's own stack or old volume; the password never reaches a command line). The checklist above is the rehearsal.

## Tests

`test-failback.sh` runs the same way (`bash /r/infra/failover/test-failback.sh`, no rsync needed). `bash` in a Linux container for `test.sh`: `docker run --rm -v "$PWD":/r debian:bookworm-slim bash -c 'apt-get update -qq && apt-get install -y -qq rsync && bash /r/infra/failover/test.sh'`

## When the VM leads: the home takes over (`promote-pi.sh`) and the VM comes back (`failback-vm.sh`)
Everything above is the home's own failover (white → red) and does not change. Once the cloud VM is the leader (CLOUD-FIRST-PLAN Stage 8), these two cover the other direction. **Neither has been run for real yet** — there is no second site that leads until Stage 8 — they
were built and tested against fakes, and `promote-pi.sh --dry-run` was run against the live infrastructure, where it correctly **refused** (the VM answers on two paths). The real rehearsal is a game day (Stage 10).

```bash
AGE_IDENTITY=~/Documents/pipe-backup-key.txt infra/failover/promote-pi.sh --dry-run   # every check, nothing changed
AGE_IDENTITY=~/Documents/pipe-backup-key.txt infra/failover/promote-pi.sh             # asks you to type PROMOTE-PI
infra/failover/failback-vm.sh --dry-run ; infra/failover/failback-vm.sh               # asks you to type FAILBACK-VM
```
**`promote-pi.sh`** (from your workstation, with the age key — stage A of the plan; stage B below runs the same script from blue):
1. **Refuses while the VM answers on EITHER of two independent paths**: the public name (`X-Pipe-Site: vm` on the leader endpoint), and the private one (a WireGuard handshake in the last `WG_STALE_SECONDS`, or ssh). `I_KNOW_VM_IS_ALIVE=yes` is the only way past, for a planned switch you prepared by switching the VM's stack off.
2. **Refuses when the replica of the VM's database is older than 15 minutes** (the plan's RPO) unless `ACCEPT_RPO_LOSS=yes`; shows how old it is and the WAL receiver's state.
3. The new term is **the highest epoch seen anywhere + 1** (the replica's own `site_leader` and the leader record at both name servers).
4. You type `PROMOTE-PI`. Then, in the order of §5.2: **fence the VM if it can still be reached** (scale its backend to 0; if not, it says so) → decrypt the secrets onto red with your key (through a pipe, never an argument) → on red (`promote-pi-red.sh`): promote the replica, write `epoch N+1 / site pi`, give the role `bridge` the home stack's password (the VM's database has the VM's own),
   put the uploaded files in the volume (white's copy if it is empty, then the VM's copy merged in, add-only), move the primary role to red (`bridge-primary`, `failover=active`), deploy the stack against the promoted service, join it to `bridge_internal`, and require **`/health/leader` 200** — not only a healthy database → **DNS last**: `flip.sh pi --epoch N+1 --apply` on white (the leader record first, then the addresses, waiting for both name servers) → a Telegram message.
5. Anything that fails stops there and says where: a backend that still answers 503 is a failure, not a success.

`promote-pi-red.sh` also takes the node label `leader-site=vm` off (set by `switch-to-vm.sh` on white's node): without it `deploy.sh` refuses to start the home stack next to a «leader» it still believes in — found in the 2026-12-11 drill, where the label had to be removed by hand.

**Stage B** (no workstation): `infra/monitor/promote-offer.sh` on blue offers this switch in Telegram when the VM is gone and runs it after your `PROMOTE-PI` (in Telegram or as a GitHub comment) — see `infra/monitor/README.md`, «Stage B». For that `promote-pi.sh` has two settings: `SECRETS_FROM=white` (white's own `~/.pipe/bridge.env` is piped to red instead of red's encrypted copy being decrypted with your key — no age key, and red needs no `.age` file) and `PROMOTE_CONFIRMED=PROMOTE-PI` (the word was given beforehand; `PROMOTE_CONFIRMED_BY` says where). Everything else — every check, the order, DNS last — is the same. A host with no login to the VM (blue) still asks the VM's ssh server for its host key (`ssh-keyscan`): an sshd that answers is a living VM and the switch is refused.

**`failback-vm.sh`** (the VM is back): it never starts the VM's stack and **never deletes the VM's old database** (the container is stopped and renamed, the volume stays: it holds what the VM wrote after the home's last message). It checks that the home really leads (red out of recovery, the term says `pi`, the leader record names `pi` with that epoch), the VM answers and runs **no** bridge backend, takes a lock
(one switch at a time), creates the slot `standby_vm`, publishes the promoted database **only on the tunnel address** (`10.77.0.2:5435`, a small forwarder, no restart of the leader's database), and has the VM take a base backup into a **new** volume and start `bridge-pg` as a **standby** (`bridge-pg.sh standby-from`). The home keeps leading.
**Not written yet:** the way back to the VM as the **leader** — a planned switch, the reverse of Stage 8 (deliberately a separate typed step), to be written with Stage 8 and rehearsed in a game day.

*2026-12-11, first live run:* the base backup was refused with «no pg_hba.conf entry for replication connection from host 10.0.2.116» — the connection reaches Postgres **through the forwarder**, so Postgres sees the forwarder's address on `bridge_internal`, not the VM's tunnel address. The script now lets the replication role in from `bridge_internal`'s subnet (a marked line, replaced on every run, reloaded without restart) — the subnet and not the forwarder's own address, so the stream survives the forwarder being recreated (it got `.116`, then `.122`); the role still needs its password, and the forwarder is still published on the tunnel address only.

**Known gaps** (to close before Stage 8): the home stack and the VM must use the same secrets (the VM gets them at Stage 8 — until then the placeholder encryption key there decrypts nothing); the files — D8's check is done (both drivers use the same key, so a copy is a copy: `infra/bridge-cloud/README.md` → «The uploaded files»), and `promote-pi-red.sh` now merges red's copy of the VM's volume into the home volume — or, white being on S3, into the bucket — before it starts the stack; what the VM took after its last daily copy (≤ 1 day) is lost, and the line says how old the copy is; the plan's third independent observer is not built (stage B confirms with a human instead — `infra/monitor/README.md`).

