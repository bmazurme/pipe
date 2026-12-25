# infra/autodeploy — the Pis follow the newest stable release

Merge to `main` → the boards run the new version by themselves, **pull model**: nothing is pushed to the Pi, no
self-hosted runner in a public repository, no inbound access. white looks at GHCR every 5 minutes.

```
merge to main
  └─ .github/workflows/publish-images.yml (automatic when app / worker / protocol / lockfile / infra/bridge-pi change)
       builds backend, frontend, worker for amd64+arm64, publishes <sha> + latest,
       and only when ALL THREE are out moves the tag `stable`
            └─ white, pipe-autodeploy.timer (every 5 min): autodeploy.sh
                 new `stable` (3 image digests + commit) ≠ deployed?
                   fetch the stack files of that commit → ./deploy.sh ghcr stable → ./deploy-worker.sh ghcr stable
                   wait until Swarm says `completed` for every service whose tasks changed, every service is at its replica count + API `database: true`
                   ✓ record + message      ✗ roll back the touched services, restore the old stack files, remember the failure
```

## What is deployed, what is not

- **Deployed automatically:** the backend, frontend and worker images (the three together — `stable` only moves once all three
  exist, so a new backend never meets an old frontend) and the declarative stack files of the same commit
  (`infra/bridge-pi/bridge-pi.yml`, `worker-pi.yml`, `worker-managed-pi.yml`, `Caddyfile`). Which worker kind is redeployed is
  the one `deploy-worker.sh` last ran as (`--managed` / `--legacy`, remembered in `~/.pipe/worker-mode`) — a board running a UI-added
  worker keeps it across releases. Update `deploy-worker.sh` on the board (`scp`) before relying on that.
- **Not updated automatically, on purpose:** the shell scripts in `~/bridge-pi` (`deploy.sh`, `deploy-worker.sh`,
  `secrets.sh`) and this script. They run as the board's user; a merge to main may change what the stack runs, but
  should not silently change what runs on the host. The way to change them is the owner's button («Обновить» on the
  Boards page, `infra/boardagent/`) or a manual `scp` (rare). The button's agent keeps them the board user's (R3: a file it
  writes is not left root-owned, which used to block the next `scp`).
- **Never touched:** `~/.pipe/*.env` (the secrets), volumes, Postgres, Garage, the replica on red, `postgres`/`caddy` images
  other than through the stack file.

## Safety

- a release that fails the health check is rolled back (`docker service rollback` for exactly the services this deploy changed) and is **not retried
  every five minutes**: it is remembered as failed until a newer release appears;
- if **Swarm itself** already rolled the backend back (`failure_action: rollback` in the stack), the script notices the running images are
  not the release's, records the failure, and does *not* roll back again — that would go forward to the bad version;
- **Swarm's rollback comes late, and the script waits for it** (found 2026-12-25 on the cloud VM, which has the same shape): with start-first the *old* task keeps the replicas up and the API
  answering while the new one starts (minutes with this backend's health check), and the service spec names the new image from the moment of `docker stack deploy` — so «replicas up, API answers,
  images are the new ones» was true for a release Swarm took back two and a half minutes later, and the pass recorded «deployed». Now the pass waits for `UpdateStatus.State = completed` of every
  service whose **task template** changed (a label or an `update_config` change makes no new tasks and no UpdateStatus, so it is not waited for), and `rollback_*` / `paused` is a failure: it is
  recorded as failed, the owner is told with the commands to see why (`docker service ps bridge_backend --no-trunc`, `docker logs <failed task>`), and nothing is rolled back a second time.
  A record that says «deployed» while the services run other images (an older version of this script wrote those, or someone deployed another build by hand) is corrected on the next pass: the release is
  marked failed, the record dropped, the owner told. `autodeploy.sh status` shows Swarm's update state.
- registry/GitHub unreachable, a missing `stable` tag, an empty or wrong stack file → nothing happens (quietly or with a message);
- database migrations run forward with the new backend and are **not** rolled back: keep them additive.

## The soak (S3): a risky change made by the bot waits

A release that carries a **risky change made by the assistant** is not deployed at once: it waits `SOAK_MINUTES` (30) after the merge of the newest such pull request.
Half an hour in which somebody can notice it and revert — the revert becomes the next release and replaces the waiting one.

- «Risky» = the PR has the label `loop` (bridge's Improve opened it) **and** `risk:medium` or `risk:high`. Bridge labels every PR it opens by the paths it touches
  (`bridge/apps/backend/src/improve/pr-risk.ts`): docs, tests and interface styling are `risk:low`; code and dependencies `risk:medium`; infrastructure, the worker,
  migrations, auth/secrets/VPN/boards, encryption, build and deploy `risk:high`; a path nobody knows is medium, never low.
- **Not held back:** `risk:low`, everything a person merged (no `loop` label), a commit with no pull request, the first release ever on a board.
- The decision is made **once per release** (from the commits between the deployed one and the new one: their `(#N)` numbers, the PRs' labels, the commits' dates)
  and kept in `STATE_DIR/soak.txt`, so the waiting does not ask GitHub every five minutes. You are told once: «версия … ждёт выдержки ещё ~N мин — рискованные PR: …».
- **GitHub not answering never holds a release back** (the soak is a safety margin, not a gate that could lock a release out).
- `autodeploy.sh now` — this pass does not wait. `SOAK_MINUTES=0` in `/etc/pipe-autodeploy.env` turns it off. `autodeploy.sh status` shows what is waiting.

## Signatures of the images (S9)

`publish-images.yml` signs every image keyless with cosign — the GitHub identity of *that workflow on `main`*, written to Sigstore's transparency log, no key to leak.
Before it deploys a release the board verifies the three `stable` digests against exactly that identity
(`--certificate-identity https://github.com/<owner>/<repo>/.github/workflows/publish-images.yml@refs/heads/main`, issuer `https://token.actions.githubusercontent.com`), by the
digest `stable` points at — the same check the promote job runs. `VERIFY_SIGNATURES` in `/etc/pipe-autodeploy.env`:

| value | a release whose signatures do not verify |
| --- | --- |
| `warn` (default) | is deployed anyway; you are told once per release («⚠️ подпись образов … не проверилась (<image>: <reason>) — развёртываю») and the «развёрнута» message says «БЕЗ проверки подписей» |
| `enforce` | is **not deployed** (🔒 message once per release, the unit ends `failed`), is **not** marked failed — nothing was changed — and is checked again on every pass, so it goes out by itself as soon as it verifies |
| `off` | is not checked |

A board without `cosign` cannot verify: `warn` says so, `enforce` refuses. `install.sh` installs cosign (`install-cosign.sh`: v3.1.5, the version CI signs with, the binary checked against a pinned
sha256, `SKIP_COSIGN=1` to leave it out). Sigstore down while a fix must go out: `VERIFY_SIGNATURES=warn /usr/local/lib/pipe-autodeploy/autodeploy.sh now` (the variable beats the file for that one pass).
A release that is already running is never re-checked. `autodeploy.sh status` shows the mode, whether cosign is there and the last verdict.

**Switching to `enforce`:** first run in `warn` until a few releases in a row say «подписи образов проверены» (the first publish after S9 step 1 verified for all three images); then set
`VERIFY_SIGNATURES=enforce` and watch one release. Unsigned images that somebody pushes by hand to GHCR (a stolen token) are exactly what this stops.

## Install / use

```bash
scp -r infra/autodeploy pi@192.168.50.11:~/ && ssh -t pi@192.168.50.11 'sudo bash ~/autodeploy/install.sh'
ssh pi@192.168.50.11 '/usr/local/lib/pipe-autodeploy/autodeploy.sh status'     # deployed / failed / published release + the services
ssh pi@192.168.50.11 'sudo journalctl -u pipe-autodeploy -n 30 --no-pager'     # what it did
ssh -t pi@192.168.50.11 'sudo systemctl disable --now pipe-autodeploy.timer'   # stop following main; stacks stay as they are
```

A failed deploy leaves the unit `failed` (`systemctl --failed`). Messages go to Telegram through `NOTIFY_CMD`, but by default only the ones that need a look (rolled back, not verified, bad stack files; `NOTIFY_LEVEL=alarms`) — a good release and «waiting for the soak» are only in the journal; `NOTIFY_LEVEL=all` in `/etc/pipe-autodeploy.env` sends those too
(`/etc/pipe-autodeploy.env`; `infra/notify` sets it up).

Pausing for a manual deployment: disable the timer, deploy by hand (`./deploy.sh ghcr <sha>`), enable it again — the script then sees
the deployed digests differ from `stable` only if `stable` really moved.

## Tests

`test.sh` — 90 checks against fake `curl`/`docker`/deploy scripts: up to date, new release, unhealthy → rollback of exactly the touched
services and the stack files, a failed release not retried, a newer one tried, Swarm's own rollback, a failing deploy script, registry down,
missing tag, broken stack file, `status`, and the signature check in every mode (verified / bad / no cosign, `enforce` retrying until it verifies, `now`):

```bash
docker run --rm -v "$PWD":/r debian:bookworm-slim bash -c 'apt-get update -qq && apt-get install -y -qq python3 && bash /r/infra/autodeploy/test.sh'
```

## Telling bridge how a release went

Optional, and the point of closing the loop: with `BRIDGE_API_KEY=brk_…` in `/etc/pipe-autodeploy.env` (the owner's **boards-only** key — the same one `infra/boardagent` uses; `chmod 600` the file: systemd reads it as root, the script gets the value in its environment) every pass reports its outcome to `POST /api/v1/loop/deploys`: `deployed`, `rolled_back` (health check failed, or Swarm rolled the services back by itself) or `failed` (stack files refused), with the commit and the release that was running before it. Bridge then lists the pull requests in that release (the `(#123)` at the end of each squash commit between the two) and, for a release that did not come up, **pauses the automation** and tells you which PRs were in it — the next merge would otherwise deploy on top of a main that does not run. `/resume` (or the button on the Improve page) continues once you have dealt with it.

The report may carry a `site` (`pi` when it does not — all of these boards; `vm` for the cloud VM): the «Релизы» tile shows where each release went, and the same commit reported by two sites is two rows. A failure pauses the automation only for the site the receiving bridge runs on (its `SITE_ID`); a failed release on the other site is recorded and told to you as an urgent message, without a pause. A bridge with no `SITE_ID` pauses for any site, as before.

A report bridge cannot take (it may be exactly what is down) is kept in `~/.pipe/autodeploy/deploy-report.pending` and sent on a later pass. Without the key nothing is reported and nothing changes.

