# infra/pi-apps — the sites that moved from the cloud VM to the home boards

The cloud VM is layer 1 for **bridge** (CLOUD-FIRST-PLAN) and has about 600 MB free. Three small sites that live there do not need to — `galkina` (demo.ntlstl.dev),
`places` front (place.ntlstl.dev) and `places` backend (core.ntlstl.dev) — so they move to the home boards (layer 2). This directory is the stack and the scripts for that move.
**Status: MOVED on 2026-12-03.** `demo.ntlstl.dev`, `place.ntlstl.dev` and `core.ntlstl.dev` are served from white (Caddy `APPS_MODE=apps_on`, certificates from Let's Encrypt, DNS → 89.207.218.46); the VM keeps its stopped/idle copies for a week as a way back (see «How the move went»).

| | |
|---|---|
| `apps-pi.yml` | stack `apps`: `galkina` and `places-front`; both follow the primary board (`bridge-primary`), start-first updates with rollback, memory limits, network `apps-net` (external) |
| `push-images.sh` | sends arm64 images from where they were built to white AND red (no registry); **refuses an image that is not arm64** |
| `deploy-apps.sh up\|status\|down` | on white: creates `apps-net` if missing, refuses off the primary / during a failover elsewhere / when an image is not on the board, deploys |
| `test.sh` | 20 tests with fake docker/ssh (CI «infra scripts») |
| `places-pi.yml`, `deploy-places.sh`, `places-garage.sh`, `places-data.sh`, `places-buckets.js`, `patches/` | the **backend of places** — stack `places` (see below) |
| `places-pgdump.sh`, `places-backup-install.sh`, `places-backup-pull-install.sh` | the daily **backup** of the places database and its copy on red (below) |
| `test-places.sh`, `places-buckets.test.js` | 70 + 9 tests for the backend and its backup (the `backup.sh` runs need Linux; on a Mac they are skipped) |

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

## The backend of places (`core.ntlstl.dev`): stack `places`
`places-pi.yml`: **`places-back`** (the NestJS API, the image built for arm64 from `ntlstl.place` @ `33b1114` **plus a one-line patch**, below), **`places-db`** (a Postgres 16 of its own, volume `places_pgdata`, no published port),
**`places-loki`** (a 5 MB nginx that answers 204; see below). All three are pinned to the board that holds the data (node label `places-data=true`, put on the board by the first `deploy-places.sh up`) — NOT to `bridge-primary`, which moves to another board while the VM leads and once restarted the database on red with an empty volume (2026-12-11). The API is on `apps-net` for Caddy and on the stack's own network for the database; port 3007 is published for the LAN check only.

**Where the data lives, and why**
- **Database** — local volume on the board with the `places-data` label (white), **not replicated**: after a failover to red it comes up empty until restored (the owner's decision for notes/places: backups and a manual restore) — see «Backup of the database» below.
- **Files** (covers, slides, avatars) — in the **Garage** cluster (replicated ×3 over the boards, reached by the floating address `192.168.50.10:3900`), not in a MinIO of its own: the community MinIO images are no longer published
  (Docker Hub: «repository does not exist», quay: 401), and Garage is already here. `places-garage.sh` (on white, idempotent, run once) creates the buckets `places-main/-tmp/-covers/-slides/-avatars` and the key `places-key`, whose **local aliases** are the
  five short names the app hard-codes (`main`, `tmp`, …) — so only that key sees them, and the cluster's namespace is not polluted. The key is written to `/etc/garage/keys/places.env` (root, 600) and never printed. **Run on white 2026-12-03.**
- **The patch** (`patches/places-minio-region.patch`, applied before `docker build`, image tag `33b1114r-arm64`): the app's MinIO client signs with the region `us-east-1`, which Garage refuses (`AuthorizationHeaderMalformed … expected …/garage/…`); with
  `region: 'garage'` everything the app uses works (checked on white: bucket checks, put/stat/get/list/remove, the callback style). The patch adds `region: MINIO_REGION`. It belongs upstream in `ntlstl.place` (then the image can be built from the plain commit).
- **Loki** — the app ships its log to a Loki; the boards have none, and winston-loki keeps every unsent batch in memory. `places-loki` accepts and drops the pushes; the real log is the container's stdout (`docker service logs places_places-back`).
- **Secrets** — `~/.pipe/places.env` on white (mode 600, read as data): `./deploy-places.sh init` generates the database password and the JWT secrets and takes the Garage key; `set PLACES_YANDEX_ID` / `PLACES_YANDEX_SECRET` (required: the API throws at start
  without a Yandex client id — placeholders will do for a rehearsal). **For the real move set the VM's own `JWT_SECRET`, `REFRESH_JWT_SECRET` and Yandex id/secret**, or everyone is signed out and Yandex sign-in does not work.

**Moving the data** (`places-data.sh`, from a workstation that can ssh to both):
```bash
./places-data.sh export  bmazur@89.169.132.49 ./places-export   # reads the VM only: pg_dump -Fc + a stream of the files through the API's own minio client; retried when the VM drops the connection
./places-data.sh import  pi@192.168.50.11     ./places-export   # files first; then the API is stopped, pg_restore --clean, the API started again
./places-data.sh compare bmazur@89.169.132.49 pi@192.168.50.11  # exact row count per table and object count + bytes per bucket, on both sides
```
**Rehearsal 2026-12-03 (real data, nothing public):** 7 tables, 5 buckets, 185 objects (21 363 694 bytes) — `compare` says *equal*; through the Pi's API `GET /cards/page/1` is byte-identical to the VM's, and a cover, an avatar and the full file
come back with the same checksum (and 30–60 times faster than the VM at that moment: 0.03 s vs 0.46 s). The API uses 89 MiB. **Nothing was changed on the VM** (a dump and a read of the files only).

**How the move went (2026-12-03)** — the order, with the time it took:
1. `demo` and `place` first (static, no data): zone saved, `regru.sh set-a demo|place 89.207.218.46`, `wait` until ns1 and ns2 show it (**≈1.5 min** this time, 5 min at worst); then `APPS_MODE=apps_on` (stored in `~/.pipe/bridge.env`, applied with `docker service update --env-add … bridge_caddy`, **not** a full `deploy.sh`, which would also roll the bridge images to whatever `stable` is) → certificates in seconds. No downtime: until the TTL expired visitors were served by the VM.
2. The VM's `JWT_SECRET`, `REFRESH_JWT_SECRET` and Yandex id/secret went into `places.env` straight from the VM through two ssh pipes (never shown), then `deploy-places.sh up`.
3. `core`: the API stopped on the VM (`docker service scale places_backend=0`) → `export` + `import` + `compare` again (**equal**: 7 tables, 5 buckets, 185 objects) → zone saved, `set-a core` → ns1/ns2 → `docker service update --force bridge_caddy` (so that Caddy retries the certificate it had failed to get while the name still pointed at the VM) → HTTPS answers. `core` was down for **≈10 minutes** (from the API stop to the certificate).
4. Checked: `GET /cards/page/1` (858 bytes, the same), a cover (82 852 bytes), CORS for `https://place.ntlstl.dev`, the Yandex sign-in redirect (`/oauth/yandex` → oauth.yandex.ru with the right `redirect_uri`), bridge itself untouched (200 on bridge, api.bridge, `/health`).
- **`export` with the API stopped:** the files are read through the API's container, which is gone once the service is scaled to 0 — so `export` then runs a throwaway container of the service's own image (tag, host network, only the `MINIO_*` settings taken from the service spec through an env file), starting node only, not the API.
- **Way back** (until the VM's copies are removed): the three A records back to 89.169.132.49 (`regru.sh set-a`), `scale places_backend=1` on the VM — anything written on the Pi in between is not on the VM. The zone as it was before each step is in `~/.local/state/pipe-dns/zone-before-*.json` on white.
- **Left to do:** after a quiet week free the VM's memory (`galkina_frontend`, `places_frontend`, `places_backend`, their images; the shared Postgres still holds the old `places` database — drop it only after the Pi's backups have been seen to run for a few days).

### Backup of the database
The same `infra/backup/backup.sh` that protects bridge's database, as a second instance (installed 2026-12-03): dump → checked (readable, has table data, not suspiciously smaller than the last one) → encrypted with the **same age key** → checksum → atomic swap of `latest`; a bad dump never replaces a good one.
- **white** — `places-backup-install.sh` (root): `/etc/pipe-places-backup.env` (600; the age public key and the alert command are taken from bridge's env), `/srv/backups/places/{snapshots,latest}`, 7 daily copies (the data is tiny; bridge keeps 1), timer **03:10 Moscow**, hourly freshness check
  (alert via Telegram when the last success is older than 26 h). `places-pgdump.sh` runs `pg_dump`/`pg_restore` inside the current `places-db` container (no published port, a container name that changes with each task, **no password stored anywhere**).
- **red** — `places-backup-pull-install.sh` (root): pulls `places/latest/` with the key it already has for bridge's backup (that key is restricted to a read-only `rrsync` of `/srv/backups` on white, and the places copy is under it: **no new access opened**), verifies it, keeps it in `/srv/backups-places`, 7 copies, timer **03:40 Moscow**, hourly check.
- **Checked 2026-12-03:** `AGE_IDENTITY=~/Documents/pipe-backup-key.txt BACKUP_PATH=/srv/backups-places/latest infra/backup/verify-from-workstation.sh 192.168.50.12` — decrypted on the Mac, restored into a throwaway Postgres: **7 tables, 255 rows exactly, the same as the live database**.
- **Not covered:** the files (covers, slides, avatars) are in Garage (3 copies on the boards, no copy outside the cluster), and the copy is on red — the same house as white. The NAS does not pull it yet.

**Restoring** (after a failover to red, or a lost volume): `scp` the copy from red, decrypt it where the age key is, restore with the stack's own tool:
```bash
ssh pi@192.168.50.12 'sudo tar -C /srv/backups-places/latest -c .' | tar -x -C ./places-backup
age -d -i ~/Documents/pipe-backup-key.txt -o ./places.dump ./places-backup/db.dump.age
infra/pi-apps/places-data.sh restore-db pi@<primary board> ./places.dump     # stops the API, pg_restore --clean, starts it
```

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
- the real move itself (above) and its DNS, the VM's copies, and the sites' own CI (their workflows still push amd64 images to Yandex CR and deploy to the VM's swarm);
- a copy of the places backup outside the house (the NAS pull covers bridge's `latest` only), and a restore drill for it (R7 reports bridge's database only).
