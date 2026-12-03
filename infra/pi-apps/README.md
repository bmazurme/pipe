# infra/pi-apps — the sites that moved from the cloud VM to the home boards

The cloud VM is layer 1 for **bridge** (CLOUD-FIRST-PLAN) and has about 600 MB free. Three small sites that live there do not need to — `galkina` (demo.ntlstl.dev),
`places` front (place.ntlstl.dev) and `places` backend (core.ntlstl.dev) — so they move to the home boards (layer 2). This directory is the stack and the scripts for that move.
**Status: the two static sites run on white (stack `apps`), checked on the LAN, and are NOT public yet** — Caddy knows them but its blocks are switched off (`APPS_MODE`, below) and DNS still points at the VM.

| | |
|---|---|
| `apps-pi.yml` | stack `apps`: `galkina` and `places-front`; both follow the primary board (`bridge-primary`), start-first updates with rollback, memory limits, network `apps-net` (external) |
| `push-images.sh` | sends arm64 images from where they were built to white AND red (no registry); **refuses an image that is not arm64** |
| `deploy-apps.sh up\|status\|down` | on white: creates `apps-net` if missing, refuses off the primary / during a failover elsewhere / when an image is not on the board, deploys |
| `test.sh` | 20 tests with fake docker/ssh (CI «infra scripts») |

## Why the images had to be rebuilt
Every image on the VM is `linux/amd64`; the boards are `aarch64` and have no amd64 emulation (an amd64 image would load and then die on start). They were rebuilt from the sites' own repositories at the
commits that run on the VM (`galkina` @ `ea97618`, `ntlstl.place` @ `33b1114`, no changes to the code):
- **`front-places`** — `docker build --platform linux/arm64 apps/frontend`. Vite inlines `API_HOST`, `HOST` and `YA_ENDPOINT` at build time (CI writes them into `apps/frontend/.env.production` from GitHub secrets): `API_HOST=https://core.ntlstl.dev`,
  `HOST=https://place.ntlstl.dev`, and `YA_ENDPOINT` is the Yandex OAuth **client id**, which is public — it sits in the site's own JavaScript. **Verified:** the rebuilt bundle has the same 108 files with the same content hashes as the live one.
- **`galkina`** — Next.js. **Build it on a board, not in Docker Desktop on an Apple-silicon Mac:** `next build` hangs there at «Creating an optimized production build» (idle CPU, no network; the same with the repo's own Dockerfile). On a board
  (`blue`, `nice docker build`) it takes about two minutes: `git archive <commit> | ssh pi@blue 'mkdir -p ~/build/galkina-<sha> && tar -x -C ~/build/galkina-<sha>'`, then `docker build -t localhost/pipe-apps/galkina:<sha>-arm64 .` there, and
  `ssh blue 'docker save IMG | gzip' | ssh white 'gunzip | docker load'` (and red).

## Running it
```bash
# from a machine that has the images
TARGETS="pi@192.168.50.11 pi@192.168.50.12" infra/pi-apps/push-images.sh localhost/pipe-apps/front-places:33b1114-arm64 localhost/pipe-apps/galkina:ea97618-arm64
# on white
scp -r infra/pi-apps pi@192.168.50.11:~/pi-apps && ssh pi@192.168.50.11 '~/pi-apps/deploy-apps.sh up'
curl -sI http://192.168.50.11:3006/   # galkina        curl -sI http://192.168.50.11:3005/   # places front
```
Rollback: `deploy-apps.sh down` (the network and the images stay). Nothing outside this stack is touched.

## Compared with the VM (2026-12-03)
- **places front:** `index.html` and the JS bundle are byte-identical to the live ones.
- **galkina:** the page and the config embedded in `server.js` match (apart from the build machine's CPU count and the font file names Google hands out at each build). **One difference found and NOT explained:** the live response contains an
  extra `<script src=https://www.googletagmanager.com/gtm.js?id=GTM-PJB7D937></script>` (77 bytes) before `</head>`. It is not in the repository (any commit), not in the live container's `.next/server` (its `index.html` on disk is 108808 bytes,
  the same as the rebuilt one), yet the live container serves it (also when asked from inside). The rebuilt copy does not have it. **Decided 2026-12-03: Google Tag Manager is not needed, so the copy here (without the tag) is the right one.**

## Caddy (the core stack): `APPS_MODE`
`infra/bridge-pi/Caddyfile` has the three sites (`demo` → `galkina:3000`, `place` → `places-front:80`, `core` → `places-back:3000`) in a snippet, `apps_on`, that is imported only when
`APPS_MODE=apps_on`; the default is `apps_off`, which loads nothing. Why a switch: a site block asks Let's Encrypt for a certificate the moment it is loaded, and while the name still points at
the VM that fails and Caddy backs off — the first certificate after the cut-over would then wait, and the failed validations count against Let's Encrypt's limit.
`bridge-pi.yml` joins Caddy to `apps-net` and takes `APPS_MODE`, `DEMO_HOST`, `PLACE_HOST`, `CORE_HOST` from `~/.pipe/bridge.env`. `deploy.sh` creates `apps-net` if missing and refuses any `APPS_MODE`
other than `apps_off`/`apps_on` (an unknown or empty name makes Caddy refuse its config and restart in a loop: the whole entry of bridge would be down). The scripts in `~/bridge-pi` are not
updated by autodeploy — install `infra/bridge-pi/deploy.sh` there **before** switching on (the owner's button on the board page, or `scp`; `infra/scriptcheck` reports the board's copy as stale until then). Autodeploy itself brings the Caddyfile and `bridge-pi.yml`; the network already exists on this swarm, so an old `deploy.sh` still deploys them.

Switching on (after the DNS names point at the board and the services answer on the LAN):
```bash
# on white
./secrets.sh set APPS_MODE apps_on          # or edit ~/.pipe/bridge.env
cd ~/bridge-pi && ./deploy.sh ghcr stable   # Caddy restarts for a couple of seconds; the certificates are requested now
docker service logs bridge_caddy --since 2m | grep -i -E "obtain|certificate|error"
```
Back: `APPS_MODE=apps_off` and the same deploy (the three names then are not served here).

## Not here yet
- the places **backend** (`places-back`): its own Postgres on the board (the database `places`, 11 MB, now in the VM's shared Postgres) and its files (MinIO on the VM is not reachable from home: 9000 is closed from outside, correctly) — decided separately. Until it runs, the `core` block answers 502;
- DNS for the three names (reg.ru takes ≈5 min to show a change, the zone TTL is 10 min — `infra/dns/README.md`), stopping them on the VM, and the sites' own CI (their workflows still push amd64 images to Yandex CR and deploy to the VM's swarm).
