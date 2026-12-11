# infra/monitor — resources of every board, and a watch over the primary

Two small things that were missing (the alerts that existed covered backups, the replica and deploys, not resources or the death of white):

| What | Where | How often | What it says |
|---|---|---|---|
| `resource-check.sh` | **every board** (`pipe-resource-check.timer`) | 5 min | load, memory, disk, heat/throttling/under-voltage, Swarm membership — only when a problem **stays** (2 runs ≈ 10 min), every 6 h while it lasts, and "fixed" when it ends |
| `primary-watch.sh` | **blue only** (`pipe-primary-watch.timer`, `install.sh --watch-primary`) | 1 min | the board that holds the stack (label `bridge-primary`) stopped answering: after 3 bad minutes — what it saw, how old the replica is, and the **exact command** to switch over | — **urgent**: sent through the 23:00–08:00 quiet hours too (as is its «answers again»), not held for the morning digest |

The watch does **not** switch by itself: `failover.sh` needs your age key and the typed word FAILOVER (`docs/ha-dr-plan.md` §8). While the VM leads it can *offer* the switch to the home and run it after your yes — stage B below, installed separately. It judges nothing when *it* is the one cut off (no gateway, no other board answers), so a network blip of the watcher is not an alarm about white. After a failover (primary = red) it does not suggest failing over again.

## When the VM leads

`switch-to-vm.sh` labels white's node `leader-site=vm` and stops its backend: white's API is down **on purpose**. `primary-watch.sh` reads that label from the Swarm and, instead of judging the board (which would call a planned state «the primary is dead» and advise `failover.sh` next to a live leader), watches the **leader**: the VM's API over its own address and the real certificate (`--resolve`) must say the database is healthy **and** `/health/leader` must say 200. Three bad minutes → «Лидер — облачная VM … не отвечает» with the age of the VM's replica on red and the advice `promote-pi.sh --dry-run` (which itself refuses while the VM answers on any path) — or, when the VM answers but is fenced, «сейчас НЕ ЛИДЕР НИ ОДИН САЙТ». When the label is gone (`switch-to-pi.sh`) an open VM alert is closed with one message and the board is judged as the primary again. Settings: `VM_IP`, `API_HOST`, `VM_REPLICA_FILTER`. This is also the outside view of the VM that `infra/watchdog` (which runs ON the VM) cannot be while the VM leads.

## Stage B: the watch offers the switch to the home (`--offer-promote`)

CLOUD-FIRST-PLAN D7 — stage A is `promote-pi.sh` from your workstation, stage C (no human at all) comes only after three successful drills.
Stage B sits between them: **blue proposes, you answer, blue does it — no workstation and no age key.**

1. The VM leads and its API does not answer at all for 3 minutes (the alert above). `promote-offer.sh` runs `promote-pi.sh --dry-run` with
   `SECRETS_FROM=white`: the VM must be silent on every path (public name, the tunnel's handshake on red, its ssh server — `ssh-keyscan`, blue has no
   login to the VM), the replica on red no older than 15 minutes, red and white ready. A VM that answers in any way (even sick) gets no offer.
2. One **urgent** message: «Предлагаю переключить лидера на дом (эпоха N) … ответьте PROMOTE-PI». It is valid for `OFFER_TTL` (60 min), then made again
   if the VM is still gone. Nothing happens without an answer. A refusal of the checks is said once per outage, with promote-pi's reasons.
3. The answer — the word `PROMOTE-PI`, sent **after** the offer — counts from either of two channels (a pool: Telegram is reached from the home only
   through the home `vpn-client`):
   - **Telegram**: a message in the bot's private chat with you (`getUpdates` through the VPN proxy; updates are read, never acknowledged). If
     `TELEGRAM_CHAT_ID` is a group, only a sender whose id is `OWNER_TELEGRAM_ID` counts;
   - **GitHub**: a comment `PROMOTE-PI` by `OWNER_GITHUB` on any issue of `GITHUB_REPO` (public API, no token, at most every 2 minutes).
4. `promote-pi.sh` runs for real (`SECRETS_FROM=white PROMOTE_CONFIRMED=PROMOTE-PI`): it repeats every check first, so a VM that came back meanwhile
   is not promoted over; the secrets go from white's own `~/.pipe/bridge.env` to red through a pipe on blue (no new copy of them anywhere). **One
   attempt per outage**: a failure is reported with the log's tail and the command to finish from your workstation; nothing is retried by itself.
   The log stays in `/var/lib/pipe-monitor/promote-offer/`.

**Delivery is a pool too.** From the home, Telegram is ONE VPN link (`vpn-client` on green) and the fallback — the board agent's way through bridge — goes through the very bridge that is down when the VM is. On 2026-12-11 the link delivered nothing, so the offer could not have reached you. Hence a channel that needs neither: **ntfy** (`NTFY_URL` in `/etc/pipe-promote-offer.env`, a secret topic on ntfy.sh — `openssl rand -hex 16` — subscribed to in the ntfy app). Every message (the offer, its withdrawal, the start, the result) goes to Telegram AND to ntfy; the topic is passed to curl on stdin and the file is mode 600. `CONFIRM_URL` (a standing issue) is the link the push opens, so the answer from a phone is two taps: open it, comment `PROMOTE-PI` as `OWNER_GITHUB`. Reading the answer from Telegram needs the same home VPN, so with it down only the GitHub comment counts — which is why that channel exists.

What it still needs, being the same switch as stage A: white alive (REG.API answers only from the home address, and the secrets come from there),
red alive with its replica of the VM. Without white it is stage A again, from your workstation with the age key.

Install (blue): `scp -r infra/monitor infra/failover pi@192.168.50.13:/tmp/ && ssh -t pi@192.168.50.13 'sudo bash /tmp/monitor/install.sh --watch-primary --offer-promote'`.
It installs both scripts next to the watch (the board agent keeps them current — `infra/boardagent/manifest.txt`), writes
`/etc/pipe-promote-offer.env` once (set `OWNER_GITHUB`), makes root's ssh key and prints its public half: **add it to `~pi/.ssh/authorized_keys` on
white and red** (blue is a Swarm manager, already able to run anything on them, so this widens nothing). Without `--offer-promote` the two
scripts are removed and the watch only tells. `--watch-primary` also puts white and red in root's `known_hosts` — before it the watch's ssh to
red failed host-key verification and its alerts never carried the replica's lag.

**What the 2026-12-11 drill changed.** The first live run found: the watch is a systemd service with no `HOME`, and `promote-pi.sh` (`set -u`) died on it — the offer never appeared by itself (both scripts now default `HOME`); `promote-pi-red.sh` left the node label `leader-site=vm` on white, which makes `deploy.sh` refuse to start the home stack (it now takes the label off before the deploy); a refused check was re-tried only every 5 minutes and its reasons were not logged (now every minute, every refusal's reasons go to the journal, the message goes out once per outage); and every message now ends with what the owner has to do («ЧТО СДЕЛАТЬ»).

**Every message says what to do** (the owner's rule of 2026-12-11): each Telegram/ntfy message sent by `infra/` scripts ends with a «ЧТО СДЕЛАТЬ» block — the exact commands, or «ничего» when nothing is needed. Covered: `primary-watch.sh`, `resource-check.sh`, `promote-offer.sh`, `vpn-sync`, the standby/backup/uploads/S3-mirror checks, `check-scripts.sh`, the board agent's rollback, `swarm-heal.sh`, `vip-notify`, the UPS notifier, the yc-relay drill, the autodeploys of the boards and of the VM, the VM worker's update, and the failover/switch scripts. `test.sh` here checks the monitor's messages one by one and counts the `notify` calls of the failover scripts against their blocks; the other scripts' own tests check theirs. A new message without the block is a defect.

## Thresholds (`resource-check.sh`, overridable by environment)

From the capacity analysis (idle boards: 1–3 % CPU, 7–9 % RAM, 9–28 % disk, 47–52 °C): load15 per core > 0.6; MemAvailable < 25 %; root disk ≥ 80 %; SoC ≥ 75 °C or throttling/under-voltage *right now* (the sticky "happened since boot" bits are ignored); Swarm state ≠ active.

## Install

Needs `/usr/local/bin/notify-telegram` (`infra/notify`). white and red have it; **blue and green do not** — from your workstation, once:

```bash
infra/notify/copy-to-board.sh 192.168.50.13 192.168.50.14   # copies the bot settings board→board, never printed; sends a test message
```

Then on each board: `scp -r infra/monitor pi@HOST:/tmp/ && ssh -t pi@HOST 'sudo bash /tmp/monitor/install.sh'` — and on **blue only** add `--watch-primary`. Idempotent; `--dry-run` shows what it would do. Not on white (it cannot see its own death) and not on red (it is the replica).

## Tests

`bash infra/monitor/test.sh` (98 checks: the alert state machine, every threshold, the watch's decisions, the stage-B offer — both ways to confirm, what does not count, one attempt, the refusals — and the installer). Needs python3.
