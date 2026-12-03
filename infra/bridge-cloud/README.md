# infra/bridge-cloud — Stage 4 of CLOUD-FIRST-PLAN: WireGuard and bridge's database on the cloud VM

The cloud VM is to become layer 1 for bridge and the home boards layer 2. Stage 4 is the foundation, with **no traffic and no change to the running bridge**: a private tunnel between the VM and red,
bridge's own Postgres (`bridge-pg`) on the VM loaded from white, and a **test** replica of it on red. White stays the primary until Stage 8; nothing here writes to white or to its own replica on red (`bridgesb`).

| | |
|---|---|
| `wg-node.sh`, `wg-link.sh` | WireGuard `10.77.0.0/24`: VM `10.77.0.1`, red `10.77.0.2`. `wg-link.sh` (from a workstation) makes the keys on the nodes, exchanges the **public** keys, writes the configs, opens the firewall, starts the interface and waits for the first handshake |
| `bridge-pg.sh` | on the VM: the container `bridge-pg` (Postgres 16, the same major version as white's), the replication role and slot, `load` of a dump, row `counts`, `status` |
| `cloud-pg.sh` | from a workstation: `primary` (install + init on the VM), `load` (white → VM, ssh to ssh), `replica` (password VM → red, then `vm-standby.sh` on red), `compare`, `status` |
| `vm-standby.sh`, `vm-standby.yml` | on red: base backup over the tunnel, stack `bridgevm` (service `standby`, volume `vmstandby_pgdata`, 512 MB, nothing published) |
| `vm-standby-check-install.sh` | on red: a second 5-minute timer running `infra/standby/check.sh` against `bridgevm_standby` (alerts when the WAL receiver is not streaming) |
| `test.sh` | 46 tests with fake wg / ufw / systemctl / docker / ssh (CI «infra scripts») |

**Status: done and verified on 2026-12-03** (the tunnel, `bridge-pg` on the VM loaded from white, the test replica on red, the health timer):
- tunnel: handshake in 1 s, ping 10.77.0.1 from red answers; the cloud-side firewall let UDP 51820 from the home address through without any change;
- `bridge-pg`: 73 tables, 101 MB, version 16.16; replication `streaming`, **lag 0 bytes**, slot `standby_red_vm` active; red `pg_is_in_recovery() = t`;
- `compare`: VM and red **equal on 73 tables**, and `compare --deep` (an md5 over every row of every table) **equal too**, although the VM is x86-64 and red is aarch64 — the architecture risk below did not show up in the data;
- a write on the VM (a probe table) was readable on red **within 3 seconds**; the probe was dropped;
- the 5-minute check on red: `ok: streaming, last message from the primary 3s ago`.

## Running it (the order)
```bash
infra/bridge-cloud/wg-link.sh                 # the tunnel; waits for a handshake and pings 10.77.0.1 from red
infra/bridge-cloud/cloud-pg.sh primary        # bridge-pg on the VM, role replicator, slot standby_red_vm
infra/bridge-cloud/cloud-pg.sh load           # white's database → bridge-pg (refuses a non-empty one; --replace overwrites)
infra/bridge-cloud/cloud-pg.sh replica        # red: base backup over the tunnel + stack bridgevm
infra/bridge-cloud/cloud-pg.sh compare        # VM and red: exact row counts, must be equal
infra/bridge-cloud/cloud-pg.sh status         # streaming? lag? (exit 1 when not, or > 1 MB behind)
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
- **The VM keeps its own copy of the database, loaded once** from a fresh `pg_dump` of white. It is not synced from white afterwards; before Stage 8 it is refreshed (`load --replace`, then a new `replica`).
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
- Stage 6 (the bridge stack on the VM), Stage 5 code, Stage 8 promote.
