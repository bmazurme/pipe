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
| `make-config.sh` | builds `/etc/pipe-yc-relay/config.json` (a Reality server on `PORT` + the pool of exits) and `client-link.txt` (the link for bridge). Keys are made on the VM (`xray x25519`); the exits come from a file, a pasted list, or a subscription URL pasted at a hidden prompt — the URL and the links are never echoed |
| `install.sh` | tests the config with the pinned Xray, then runs it as a `--restart always`, `--network host`, memory-limited, `--cap-drop ALL`, read-only container and opens the port in `ufw` (`--dry-run`, `--uninstall`) |
| `XRAY_IMAGE` | the pinned image (same tag+digest as `worker/Dockerfile`; `test.sh` fails when they differ — bump them together) |
| `test.sh` | 25 tests with fakes (CI «infra scripts») |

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
6. **Add it in bridge:** VPN page → **«Новое подключение»** → the **«Ссылка подписки»** tab → paste the link from `sudo cat /etc/pipe-yc-relay/client-link.txt` (a single `vless://…`: bridge takes it as a subscription of one link, nothing is downloaded; the field's hint is `https://…`, but a `vless://` link is accepted too) → «Добавить подключение». Then, on the new row (while it is not the active one), switch on **«Резерв»** — that toggle exists only on an already-created connection, not in the form. Make it the active one later, if the probe shows it is steadier than the current one. «Каналы связи» then shows its reachability from the three points. Every `make-config.sh` run makes new keys, so the link changes: edit the connection (the link field) after a re-run.

## Known tradeoffs
- Xray warns that a Reality server on a non-443 port is more likely to be blocked (a censor can single out an odd port). Port 443 on this VM belongs to the sites; serving the relay on 443 by an Xray `fallback` to nginx by SNI is the alternative and touches the live sites — left for later.
- The VM is one machine: its disk, a reboot (10 November), its provider. A second exit at another provider is the next step; the relay does not help when the VM itself is down.
- Added latency is about 20–60 ms; the foreign exits are themselves unsteady (the pool is what absorbs that).

## Rollback
`sudo /tmp/yc-relay/install.sh --uninstall` removes the container and closes the port; delete the connection in bridge. Nothing else on the VM is touched.

## Not here yet
The monthly **drill** of the plan (switch the main channel off, check that bridge and the workers move to the relay and come back, with an automatic report) — it needs bridge's VPN page to switch a connection on a schedule and to read the result, and is the next step after the relay itself works from home.
