# yc-relay: a fallback link that is reachable from home (R5)

**Why.** The foreign exit servers («gru») are not reachable from the home network, so a «reserve» connection that points at them protects nothing when the main
channel is down. They are reachable from the Yandex Cloud VM, and the VM is reachable from home (a Russian address, traffic inside Russia is not throttled).
So: **home → the VM (an ordinary VLESS+Reality link) → a foreign exit.** For bridge and the workers it is one more connection on the VPN page; behind it Xray probes
every exit and sends traffic through the fastest one that answers.

```
worker / bridge ──VLESS+Reality──▶ yc VM :8443 (this relay) ──VLESS+Reality──▶ gru exit 1 | 2 | 4 | 5 …   (leastPing, probed every minute)
```

Not a way out in Russia: Claude, Telegram and GitHub need a foreign address, so the relay always forwards to a foreign exit.

## Files
| | |
|---|---|
| `make-config.sh` | builds `/etc/pipe-yc-relay/config.json` (a Reality server on `PORT` + the pool of exits) and `client-link.txt` (the link for bridge). Keys are made on the VM (`xray x25519`); the exits come from a file, a pasted list, or a subscription URL pasted at a hidden prompt — the URL and the links are never echoed. **A re-run keeps the keys, client id and short id** (so the link in bridge stays valid when you only change the pool); `--rotate` makes new ones |
| `install.sh` | tests the config with the pinned Xray, then runs it as a `--restart always`, `--network host`, memory-limited, `--cap-drop ALL`, read-only container and opens the port in `ufw` (`--dry-run`, `--uninstall`) |
| `XRAY_IMAGE` | the pinned image (same tag+digest as `worker/Dockerfile`; `test.sh` fails when they differ — bump them together) |
| `drill.sh`, `install-drill.sh` | the daily end-to-end check (below) and its installer (script, daily systemd timer, settings file) |
| `test.sh` | 51 tests with fakes (CI «infra scripts») |

## Setting it up (on the VM; changes to the VM are made by the owner)
1. **Get the files onto the VM** (`scp -r infra/yc-relay <vm>:/tmp/yc-relay`).
2. **Make the config** — the exits are a secret, so paste at the hidden prompt, not into a chat:
   `sudo OUT_DIR=/etc/pipe-yc-relay /tmp/yc-relay/make-config.sh` (paste the subscription URL, or the vless links, then Enter).
   Defaults: port **8443** (443 is the sites'), SNI `ya.ru` (a real TLS 1.3 site the VM can reach — what the relay looks like to a prober), fingerprint `firefox`, `RELAY_HOST=89.169.132.49`.
3. **Start it:** `sudo /tmp/yc-relay/install.sh` (first `--dry-run` if you want to see it).
4. **Open the port in the Yandex Cloud security group** (the outer filter — `ufw` here only opens the inner one). With the `yc` CLI:
   ```
   yc vpc security-group list                       # find the VM's group
   yc vpc security-group update-rules <group-id> \
     --add-rule "direction=ingress,port=8443,protocol=tcp,v4-cidrs=[0.0.0.0/0],description=pipe-yc-relay"
   ```
   (or in the console: the VM → network → security group → add an ingress rule TCP 8443). Reality does not need the source to be limited; the home address is dynamic.
5. **Check from HOME, not from a machine behind a VPN** (a VPN interface «accepts» any port — that is how an earlier check was wrong, DEVELOPMENT-PLAN §8.3): on white, `nc -zv 89.169.132.49 8443` **and** a control on a closed port, `nc -zv 89.169.132.49 12345` — the first must open, the second must not.
6. **Add it in bridge:** VPN page → **«Новое подключение»** → the **«Ссылка подписки»** tab → paste the link from `sudo cat /etc/pipe-yc-relay/client-link.txt` (a single `vless://…`: bridge takes it as a subscription of one link, nothing is downloaded; the field's hint is `https://…`, but a `vless://` link is accepted too) → «Добавить подключение». Then, on the new row (while it is not the active one), switch on **«Резерв»** — that toggle exists only on an already-created connection, not in the form. Make it the active one later, if the probe shows it is steadier than the current one. «Каналы связи» then shows its reachability from the three points. A re-run of `make-config.sh` (to change the pool of exits) keeps the keys, so the connection in bridge keeps working and there is nothing to edit; the script says `KEPT — the link is the same as before`. The link changes only with `--rotate`, or when `PORT`/`SNI`/`RELAY_HOST`/`FINGERPRINT` change (the script says so): then edit the connection (the link field). After a re-run run `sudo ./install.sh` again so the container reads the new pool.

## Known tradeoffs
- Xray warns that a Reality server on a non-443 port is more likely to be blocked (a censor can single out an odd port). Port 443 on this VM belongs to the sites; serving the relay on 443 by an Xray `fallback` to nginx by SNI is the alternative and touches the live sites — left for later.
- The VM is one machine: its disk, a reboot (10 November), its provider. A second exit at another provider is the next step; the relay does not help when the VM itself is down.
- Added latency is about 20–60 ms; the foreign exits are themselves unsteady (the pool is what absorbs that).

## Rollback
`sudo /tmp/yc-relay/install.sh --uninstall` removes the container and closes the port; delete the connection in bridge. Nothing else on the VM is touched.

## Checking it every day (`drill.sh`)
`drill.sh` runs ON the VM and answers one question: **does a client that holds the relay's own link get through the relay and its pool of exits to the foreign
sites?** It starts a throwaway Xray client (host network, socks on `127.0.0.1:10809`, memory-limited, no capabilities) that dials the relay on loopback with the
link from `client-link.txt`, fetches each address of `PROBE_URLS` through it (default: gstatic `generate_204` and `api.anthropic.com`; any HTTP answer counts, a
silent address is retried once), and removes the client. It changes nothing on the relay or the VM, and prints no link or key.

```bash
sudo /tmp/yc-relay/install-drill.sh          # script + a daily timer (≈ 04:20) + /etc/pipe-yc-relay-drill.env; --dry-run, --remove
sudo /usr/local/lib/pipe-yc-relay/drill.sh   # run it now: exit 0 = a way through, 1 = not (the reason is on stderr)
cat /var/lib/pipe-yc-relay/last.json         # the last result (probes and their codes, never the link)
```
- **In the Dashboard:** a success touches `/var/lib/pipe-yc-relay/last-ok`; cloudagent already shows the age of such files (its «backups» section). Put
  `BACKUP_FILES="relay-drill=/var/lib/pipe-yc-relay/last-ok"` into `/etc/pipe-cloudagent.env`: a remark after 26 h without a success, a problem after 50 h. (It is the
  backup-age slot reused, so the tile calls it a «backup»; nothing changed in bridge.)
- **Telegram:** the VM has no path to it. If you give `NOTIFY_CMD` (a command taking one argument, the text) in `/etc/pipe-yc-relay-drill.env`, every failure is sent
  through it, the first success after a failure («снова проходит трафик»), and the first run of each month with the result — the plan's monthly report.
- **What it does not prove:** that the HOME network reaches the VM. That leg is what «Каналы связи» (`infra/linkprobe` on white) measures every few minutes; the two together
  cover the whole way. And it does not run the plan's **full** drill — switch bridge's active channel off, watch bridge and the workers move to the relay and come
  back. That moves real traffic (bridge's `activate` is a step-up action) and is done by hand, once, by the owner, when the relay has been steady for a while.
