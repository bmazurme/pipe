# infra/pi-apps — the sites that moved from the cloud VM to the home boards

The cloud VM is layer 1 for **bridge** (CLOUD-FIRST-PLAN) and has about 600 MB free. Three small sites that live there do not need to — `galkina` (demo.ntlstl.dev),
`places` front (place.ntlstl.dev) and `places` backend (core.ntlstl.dev) — so they move to the home boards (layer 2). This directory is the stack and the scripts for that move.
**Status: the two static sites run on white (stack `apps`), checked on the LAN, and are NOT public yet** — Caddy does not know them and DNS still points at the VM.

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
  the same as the rebuilt one), yet the live container serves it (also when asked from inside). The rebuilt copy does not have it. **Decide before the cut-over whether `demo.ntlstl.dev` must keep that tag.**

## Not here yet
- Caddy blocks for `demo` / `place` / `core` and the join to `apps-net` (the core stack — a separate, careful change);
- the places **backend**: its own Postgres on the board (the database `places`, 11 MB, now in the VM's shared Postgres) and its files (MinIO on the VM is not reachable from home: 9000 is closed from outside, correctly) — decided separately;
- DNS for the three names (reg.ru takes ≈5 min to show a change, the zone TTL is 10 min — `infra/dns/README.md`), stopping them on the VM, and the sites' own CI (their workflows still push amd64 images to Yandex CR and deploy to the VM's swarm).
