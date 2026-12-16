# infra/vpn-sync — the VPN page is the only place a link is edited

**The rule (the owner's, 2026-12-11): when a link is added to or deleted from https://bridge.ntlstl.dev/vpn, every node that uses links follows by itself. Nothing is pasted onto a node.**

## Who holds a copy of the links, and how it follows the page

| Consumer | Follows the page by | Since |
|---|---|---|
| bridge's backend (its own tunnel, Telegram/GitHub) | reads the active connection from its database | always |
| every worker (Pis, the VM, the Mac) | its settings, fetched before every poll — the link pool is built on bridge (cached 60 s) | #1188 |
| the Dashboard «Каналы» tile / `infra/linkprobe` | `GET /api/v1/boards/agent/channels` | #1191 |
| **a stack's `vpn-client`** (Xray on `:1080`: Telegram, GitHub, the boards' `notify-telegram`, the backend's fallback) | **this directory** | — |
| `infra/yc-relay` (the VM's relay to the foreign exits) | **not yet** — its exits are still made by hand on the VM (`make-config.sh`), see below | — |

The `vpn-client` was the one that did not follow: its config came from `vless-to-xray.sh` run by hand on white, so a link changed on the page changed nothing there — on
2026-12-10 and 12-11 the boards could not reach Telegram because it held an abandoned server.

## How

`vpn-sync.sh`, a one-minute timer (`pipe-vpn-sync.timer`) on **every Swarm manager** (white, red, blue — a pool: the passes are idempotent, a board that is down or fenced does not stop the others):

1. `GET /api/v1/boards/agent/vpn-pool` with the board agent's boards-only key (`/etc/pipe-boardagent.env`, sent as a curl config on stdin) → the active connection's links (a subscription already expanded), and the «Резерв» ones;
2. builds the Xray config with `vless-to-xray.sh` — one link: a plain outbound; several: a pool probed once a minute, the fastest answering exit. The page's «Резерв» connections ride behind the pool as a **cold standby** (`@standby` lines of the links file; the same shape as a worker's tunnel): outbounds that nothing is routed to and nothing probes while any ordinary link answers, used (a random one) only when the observatory has marked EVERY ordinary link dead; with no ordinary link at all the standby links are the pool. Checked with a real Xray (`run -test`);
3. checks it with the image the service runs (`xray run -test`) — a config that fails is never applied;
4. «differs» means the links really changed, not their spelling: a subscription hands out the same servers with a different SNI on every request, so a hash of the config changed every minute and the proxy was restarted every minute (2026-12-11). The comparison key is the ordinary links as written plus the standby links by server, port, user and Reality key; it rides on the secret as a label (`pipe.vpn-sync.key`, with the time `pipe.vpn-sync.at`), so every manager compares with the same thing. A change that comes less than `SWAP_MIN_INTERVAL` (300 s) after the last swap waits — a guard so that nothing can ever restart the proxy every minute again. When the key differs:
   when it differs from what the service runs (the secret's name `xray_client_config_<hash>` carries the config's hash — the naming `deploy-worker.sh` uses): creates the secret, `docker service update --secret-rm old --secret-add new` with `--update-failure-action rollback`, and rewrites the node's `~/.pipe/xray-client.json` with the same bytes, so the next release deploy finds the same secret and changes nothing.

Added or removed on the page → the next pass (≤ 1–2 min) rebuilds and swaps; the proxy blinks for a few seconds. A new or rebuilt node needs no file either: `deploy-worker.sh` calls `vpn-sync.sh --seed ~/.pipe/xray-client.json` when it is missing.

**Every Telegram message says what to do** («ЧТО СДЕЛАТЬ: …», the owner's rule of 2026-12-11) — also when the answer is «nothing».

**Never silent** (the transition state machine of `infra/monitor`, Telegram): an empty pool or an unparsable answer (config NOT touched), a config the builder rejects, one that fails `xray run -test`, a failed swap (rolled back), and — only after ~3 hours — bridge unreachable (that is also what a bridge outage looks like; the proxy keeps its last config meanwhile). Every change that was made is announced.

## What it needs

- `GET /vpn-pool` — a route that hands out the links (they carry the servers' keys) to the boards-only key. That key is already on every board and reaches only the agent's routes; it can now also read the links. A machine key has no step-up to ask for; the trust is the one a worker key already has (a worker receives these links with its settings). A board with root access to it could read the pool — the same people who can already read it from a `vpn-client` config.
- `/etc/pipe-boardagent.env` and, for alerts, `infra/monitor` + `infra/notify` (the managers have them).

## Install (per manager, once; the board agent keeps the scripts current afterwards — `infra/boardagent/manifest.txt`)

```bash
scp -r infra/vpn-sync infra/bridge-pi/vless-to-xray.sh pi@HOST:/tmp/ && ssh -t pi@HOST 'sudo bash /tmp/vpn-sync/install.sh'
sudo /usr/local/lib/pipe-vpn-sync/vpn-sync.sh --dry-run      # what it would do
```

## Not covered (yet)

- **`infra/yc-relay`** (on the VM, where the owner makes changes): its pool of foreign exits is made from a subscription pasted at a prompt. It should follow the page the same way — exits = the page's links minus the relay's own link — as a follow-up.
- A second stack (`bridgew2`) is followed too (every `*_vpn-client` service), with the same links; a stack that must run on a *different* connection needs a per-stack mapping that does not exist.

Tests: `bash infra/vpn-sync/test.sh` (53 checks, fake docker/curl; needs python3).
