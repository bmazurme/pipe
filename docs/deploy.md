# Ports, local dev, secrets & env vars

Part of [ECOSYSTEM.md](../ECOSYSTEM.md)'s cross-cutting detail — see that
file for the full index.

## Ports & local dev

| Service | Port | Notes |
|---|---|---|
| bridge backend | `3000` | `PORT` in `bridge/apps/backend/.env`; `.env.example` ships 3000, and the OAuth redirects in it use the same port |
| bridge frontend | `5173` | Vite dev server |
| bridge Postgres | `5445` | on the host: docker-compose maps `5445:5432` (`docker compose up -d postgres`); containers still use 5432 |
| reports server | `4000` | dev default (`PORT` in `reports/packages/server/.env`) |
| reports client | `5174` | Vite dev server — deliberately not `5173`, since bridge's frontend already claims that default; running both locally at once was already a real collision this avoids |
| sync | — | CLI only, no ports |
| worker | — | outbound poller only, no listening port |

**bridge production** (Docker Swarm), published ports `3300`/`3305`:
chosen because `3000`/`3005` (places), `3400`/`3405` (tools), `3450`/`3455`
(notes), `3600`/`3605` (rain), and `8080` (pgadmin) were already taken on the
target node at setup time (carried over from `bridge/README.md` so the
reasoning isn't lost — check `docker ps`/`docker stack ls` on any new node
before reusing these).

## Secrets & env vars

**bridge** (`bridge/apps/backend/.env`, production values as GitHub Actions
secrets — see `bridge/README.md` for the full table): `POSTGRES_HOST/PORT/USER/PASSWORD/DB`,
`JWT_SECRET`, `REFRESH_JWT_SECRET`, `YANDEX_ID`/`YANDEX_SECRET` (OAuth),
`BRIDGE_YANDEX_REDIRECT`, optional `GITHUB_ID`/`GITHUB_SECRET`/`BRIDGE_GITHUB_REDIRECT` (second sign-in method; Actions secrets `OAUTH_GITHUB_*`), `BRIDGE_TARGET_URL`, `COOKIE_DOMAIN` (must be the
exact backend host, not a shared parent domain — the cookie is named
`bridgeRefreshToken` specifically because a shared `COOKIE_DOMAIN` with
sibling apps on the same parent domain caused a name collision before),
`EMAILS` (optional allowlist), `CORS_ORIGINS`,
`CREDENTIALS_ENC_KEY` (base64, 32 raw
bytes — AES-256-GCM key encrypting `ClaudeCredential.token`,
`VpnConnection.panelApiToken` and `Secret.value` at rest, see
`src/crypto/encrypted-column.transformer.ts`; required, no dev fallback,
same as `JWT_SECRET`). `/api/v1/vpn/*` (browser-session only —
the only part of bridge's backend that calls out to third-party APIs):
`BRIDGE_GITHUB_TOKEN` (a PAT scoped to this repo only — Actions secrets:
write, Actions: write — lets the VPN page push worker provider keys and
trigger a redeploy; named `BRIDGE_GITHUB_TOKEN` because `GITHUB_TOKEN` is a
reserved name Actions auto-populates with a different, more limited token).
The VPN panel(s) themselves are **not** env vars — each is a row in the
`vpn_connections` table (`name`/`panelUrl`/`panelApiToken`/`serverAddress`,
see `VpnConnectionsService`), added from the VPN page's "Доступные VPN"
form (`POST /api/v1/vpn/connections`); exactly one is ever `isActive`, and
that's the one `GET /api/v1/vpn/status`, `POST /api/v1/vpn/sync` (rebuilds
worker's `VPN_CLIENT_CONFIG`), and the Worker page's VPN dropdown
(`POST /api/v1/vpn/connections/:id/activate`) all act on — each row also
has its own on-demand status check and `vless://` connection link
(`GET /api/v1/vpn/connections/:id/status` / `.../connection-link`), not
just the active one.

A connection is either an x-ui panel (above) or a **subscription link** (`kind: 'subscription'`; added from the same form, tab «Ссылка подписки»,
`POST /api/v1/vpn/connections` with `{ name, subscriptionUrl }`): an `https://` address a VPN provider gives out (or, for a server of your own such as `infra/yc-relay`, a single `vless://` Reality/tcp link in the same field — taken as a subscription of one link, nothing is fetched)
(`https://host/<token>#Name`) that answers with a list of `vless://` links — plain text, one per line, or the same list in base64. Bridge fetches
it (`vpn/subscription.service.ts`: https only, no private or loopback addresses, redirects re-checked, 10 s and 1 MB limits, no address in any
error message) when the connection is added — a link it cannot read is refused with the reason — and runs with the **first** `vless://` link that
is Reality over tcp (other kinds on the list are skipped). There is no panel to ask, so the status is «the server answers»: a TCP connect from
bridge to the link's server, `lastOnline` = now and no traffic counters (`source: 'subscription'`); the connection link, the worker's
`vpnSource: 'connection' | 'active'` and `POST /api/v1/vpn/sync` (`VPN_CLIENT_CONFIG`) work from that link the same way as from a panel. The
address holds the provider's token, so `vpn_connections.subscriptionUrl` is encrypted like `panelApiToken` and never returned by any route; an
edit with it left blank keeps it, a new one is fetched and checked before it is saved. A worker's own VPN field accepts such an address too
(`workers.vpnLink`): bridge resolves it on every settings fetch (cached for a minute, the last good link kept while the provider is down). A worker's settings carry the whole pool (`vpnLinks`, at most 6 links; `vpnLink` stays the first for an older worker) and its tunnel balances over it (see `worker/README.md`).

**Device profiles** (`vpn_profile_tokens`; VPN page, «Профили устройств»): a phone or laptop client (Hiddify, v2rayN, v2rayNG, sing-box) takes the links of **every** connection from `GET /api/v1/vpn/profile/<token>` — base64, one `vless://` link per line, the active connection first, each named after its connection (`name-1`, `name-2` for a pool), at most 20, with `profile-title` / `profile-update-interval` headers — and picks the working one itself, so a blocked server costs it seconds, not a visit to this page. One token per device (`brp_…`, made and revoked from the page by `POST/DELETE /api/v1/vpn/profiles`); only its SHA-256 is stored, the link is shown once. The fetch route has no session: the token is the credential (a throttle of 30/min of its own, 404 for an unknown or revoked token alike, `Cache-Control: no-store`); a connection that cannot be read at that moment is skipped and the rest still served.

**Channel probes** (`link_probes`, `LINK_PROBES`): bridge probes every channel — the `host:port` a link of any connection points at — once a minute from where it runs (TCP, then a TLS handshake with the link's SNI, certificate not checked) and keeps the latest result per channel and vantage point; other places report theirs with `infra/linkprobe` (`GET /api/v1/boards/agent/channels`, `POST …/agent/links`, the owner's boards-only key; the agent gives bridge a fixed 20 s per request, so a slow channel list makes a point look like it stopped reporting — see «When bridge is slow» in `infra/linkprobe/README.md`). `LINK_PROBES=off` stops bridge's own probing (an agent-less or test deployment). After every round bridge also judges the channels and tells the owner on Telegram (urgent: no channel reaches from any point; otherwise one live channel left, a channel down or blocked from some points, a vantage point that stopped reporting, and each "over"): a condition must hold 2 checks in a row to be announced and be gone 3 to be announced as over, and what was announced is kept in `link_alerts` so a restart repeats nothing. `LINK_ALERTS=off` silences it. A worker also reports requests it made **through its own tunnel** to the Claude, Telegram and GitHub APIs (`POST /api/v1/worker/links`, a worker key; filed under `worker:<name>` taken from the key, only `e2e:*` keys accepted, 30/min): the second table of the tile; the Claude API unreachable through every worker's tunnel is a problem and an urgent Telegram line. The Dashboard's «Каналы связи» tile (`GET /api/v1/dashboard/channels`) is the matrix; see `bridge/README.md`.

A Claude usage-limits widget was tried here
(`GET /api/v1/vpn/claude-usage`, backed by a self-refreshing credential from
Anthropic's undocumented `console.anthropic.com/v1/oauth/token`) and
removed — that endpoint returns a deliberate `403 forbidden: "Request not
allowed"` for refresh attempts from a server/datacenter context, not just a
bad token, so it can't be made to work from bridge's backend.
`POST /api/v1/vpn/provision` (the page's "Новый VPN-сервер" form) pushes
`VPN_PROVISION_HOST`/`VPN_PROVISION_SSH_USER`/`VPN_PROVISION_SSH_PASSWORD`
(transient — overwritten on every run) and dispatches the workflow
`provision-vpn-server.yml` by name (`bridge/apps/backend/src/vpn/vpn.service.ts`).
**That workflow is not in the repository**: `.github/workflows/` holds only
`ci.yml`, `deploy-bridge.yml`, `nightly-cross-repo-e2e.yml`,
`nightly-reports-e2e.yml` and `publish-images.yml`, and the script the code
comments refer to, `bridge/deploy/provision-vpn-server.sh`, is missing too
(`bridge/deploy/` has only `runner/` and `swarm/`). Until both are restored,
the "Новый VPN-сервер" button cannot provision anything, and this document
does not describe what they would do. Add an existing panel by hand via
"Доступные VPN" instead.
Deploy-only: `YC_SA_JSON_CREDENTIALS`, `CR_*` (registry, including
`CR_WORKER_IMAGE`), `SWARM_*` (SSH access), `BACKEND_PUBLISHED_PORT`/`FRONTEND_PUBLISHED_PORT`/`HOST`,
`WORKER_BRIDGE_API_URL`/`WORKER_BRIDGE_API_KEY`/`WORKER_CLAUDE_CODE_OAUTH_TOKEN`/`WORKER_OPENAI_API_KEY`/`WORKER_DEEPSEEK_API_KEY`/`WORKER_QWEN_API_KEY`
(worker's own runtime secrets — as of IMPROVEMENTS_TECH.md 1.6, delivered as
Docker/Swarm secrets rather than plain service env; see
`worker/src/secrets.ts` and `bridge/deploy/swarm/bridge-stack.yml`'s own
`secrets:` block), `VPN_CLIENT_CONFIG` (worker's Xray client config.json,
rebuildable from the panel via the VPN page rather than hand-maintained).

**reports** (`SettingsType`, stored in the gitignored
`reports/packages/server/src/settings/settings.json`, edited from the
client's Settings page): `gitlabUrl`, `privateToken` (GitLab PAT),
`bridgeApiUrl`, `bridgeApiKey` (the one personal bridge API key, for everything reports asks of bridge — see
[auth.md](auth.md)), `bridgeRefreshToken` (fallback: pasted from a
bridge browser session cookie).

**sync** (`sync/.sync-credentials.json`, `sync-cli login`/`login-gitlab`/`login-api-key`,
gitignored): `refreshToken` (bridge, fallback), `apiKey` (bridge, preferred
— see [auth.md](auth.md)), `gitlabToken` (issue mode only).
Per-project encryption key pairs live under `sync/keys/` (also gitignored).

**worker** (env vars only, no config file — see `worker/README.md`):
`BRIDGE_API_URL`, `BRIDGE_API_KEY` (a personal bridge API key — the only
auth method worker supports, see [auth.md](auth.md); there's no
refresh-token fallback here, unlike sync/reports), plus one API key per AI
provider it's meant to run (`OPENAI_API_KEY`, `DEEPSEEK_API_KEY`,
`QWEN_API_KEY`) — sonnet/opus need no key here at all, for **either** jobs
or chat: both run through the same separately-installed, separately-logged-in
`claude` CLI (`CLAUDE_CODE_OAUTH_TOKEN`, a Claude.ai subscription, not a
billed API key) — this inherited env var is only the fallback now: a Worker
job can instead pick one of several named Claude credentials stored in
bridge's own DB (`POST /api/v1/worker/claude-credentials`, managed from the
Worker page), in which case bridge resolves and hands worker the actual
token value on claim (`RemoteJob.claudeToken`), overriding the inherited one
for just that job's `claude` invocation — see `worker/src/modelRunners/claudeRunner.ts`.
`WORKER_RUN_AS=pipe-runner` is the image's default (job code runs as a second OS user that cannot read `credentials.json`/`xray-tunnel.json` in the state dir; an empty value switches it off — not advised; the worker refuses to start if the sudo rule does not work; see worker/README «Два пользователя ОС» for the check), and `WORKER_PROXY_URL` (an HTTP — not SOCKS5, neither
the `claude` CLI nor undici's `ProxyAgent` support that — proxy for reaching
AI providers from behind a geo-restricted host; scoped to provider calls
only, never bridge's own API). Any of worker's five secrets above can
alternatively be supplied as `<NAME>_FILE=/path/to/file` instead of a plain
value (`worker/src/secrets.ts`) — what Docker/Swarm secrets use under the
hood, but a plain mechanism usable outside Swarm too.

### File storage

**bridge backend** — where uploaded files live (Storage parcels and chat
attachments share the same store, chat ones under `chat/` keys):
- `STORAGE_DRIVER` — `local` (default) keeps files on the volume under `uploads/`; `s3` puts them in a bucket (any S3 API, path-style, e.g. Garage). Any other value makes bridge refuse to start (`STORAGE_DRIVER must be "local" or "s3"`).
- `S3_ENDPOINT` — required for `s3`. May list several nodes, comma-separated; the next one is tried when the first is down.
- `S3_REGION` — optional; default `garage`.
- `S3_BUCKET` — required for `s3`.
- `S3_ACCESS_KEY_ID` — required for `s3`.
- `S3_SECRET_ACCESS_KEY` — required for `s3`.

With `STORAGE_DRIVER=s3`, bridge fails at startup, not at the first upload, if
any required variable is missing: `STORAGE_DRIVER=s3 needs S3_BUCKET, ...`
(the error lists the missing names). The `S3_*` variables are ignored with
`local`. Setting up a Garage cluster: [infra/garage/README.md](../infra/garage/README.md).

### Dashboard

bridge backend reads `DOCKER_PROXY_URL` (default `http://docker-proxy:2375`, a read-only `NODES=1` docker-socket-proxy) and `BACKUP_S3_ENDPOINT` / `BACKUP_S3_BUCKET` / `BACKUP_S3_REGION` / `BACKUP_S3_ACCESS_KEY_ID` / `BACKUP_S3_SECRET_ACCESS_KEY` for the owner-only Dashboard page. All are optional; defaults, behaviour when unset and the hard-coded node list are in [bridge/README.md](../bridge/README.md#dashboard).

### Self-improvement loop

Variables added for the self-improvement loop (see
[SELF_IMPROVEMENT_PLAN.md](improvements/SELF_IMPROVEMENT_PLAN.md)); meanings are
carried over from `bridge/README.md` and `reports/README.md`.

**bridge backend** (`bridge/apps/backend/.env`, production values as GitHub
Actions secrets):
- `TELEGRAM_BOT_TOKEN` — token of the bot that sends the loop's notifications; optional.
- `EXTERNAL_HEARTBEAT_URL` — R9, the dead man's hand: an `https://` address OUTSIDE the home network and outside bridge (a healthchecks.io check with period 1 min and grace ~10 min and e-mail notification, or anything that alerts when its pings stop) which a *healthy* bridge (the database answers, no migration pending) pings every minute. A sick or dead bridge is silent, and that silence is the alarm — the Dashboard, the board agents and Telegram all go quiet with bridge, this does not. Optional; the address is a secret (it is the check's identity): it is never logged or returned, `GET /api/v1/health` only says `externalHeartbeat: {configured, lastOkAt, lastFailure, lastSkippedAt}`. Ten failed pings in a row (about ten minutes) are said once on Telegram. The second point of view is the cloud VM's watcher, `infra/watchdog` (ntfy / e-mail by itself), and the GitHub `External probe` workflow (secret `NTFY_URL` adds ntfy to it).
- `STEP_UP_ENFORCE` — S6, the second factor for dangerous actions (secret reveal/export, issuing or deleting keys, VPN provisioning and connection changes, worker and credential changes, Storage delete from the browser). Unset: a guarded action asks for a code only once the owner has turned two-factor on (profile → Доступ → «Двухфакторная защита»), and runs unprotected, with a `stepup.skipped` warning in the logs, until then — so rolling this out never locks the owner out. `true`: with no second factor set up the guarded actions are refused (`403 STEP_UP_NOT_ENROLLED`); turn it on after enrolling.
- `TELEGRAM_CHAT_ID` — the only chat the bot talks to and accepts commands from; optional.
- `TELEGRAM_WEBHOOK_SECRET` — the `secret_token` passed to `setWebhook` for `POST /api/v1/telegram/webhook` (`/status`, `/help`); empty means the endpoint answers 503.
- `TELEGRAM_PROXY_URL` — proxy (`vpn-client`) the bot's outbound Telegram calls go through, since the server can't reach Telegram directly. While **bridge's own tunnel** works (next item) it replaces `vpn-client` here — and for GitHub when `GITHUB_PROXY_URL` is that same address — so Telegram and GitHub follow the connection that is **active** on the VPN page; a proxy address of any other host is the owner's own choice and is kept as it is.
- `ALERT_WEBHOOK_URL` (+ `ALERT_WEBHOOK_TOKEN`, `ALERT_WEBHOOK_FORMAT=ntfy|json`), `ALERT_SMTP_URL` + `ALERT_EMAIL_TO` (+ `ALERT_EMAIL_FROM`) — the second way out for urgent alerts when Telegram cannot be reached (`telegram/alert-fallback.service.ts`); `TELEGRAM_DOWN_AFTER_SEC` (default 180) is how long failed calls make Telegram «down», which is announced there (`telegram.down`/`telegram.up` in the app log too). Both channels are independent of Telegram and of the bridge tunnel. None set = a Telegram outage is only logged.
- `BRIDGE_TUNNEL`, `BRIDGE_TUNNEL_PORT`, `BRIDGE_TUNNEL_FINGERPRINT`, `XRAY_BIN` — bridge's own tunnel (`tunnel/`): the backend image ships Xray and runs it as an HTTP proxy on `127.0.0.1:BRIDGE_TUNNEL_PORT` (default 18081) from the links of the active connection (the whole pool, balanced by Xray itself, at most 6) plus a **cold standby**: the links of the connections switched to «Резерв» on the VPN page. Standby links are outbounds nothing is routed to and nothing probes while any active link is alive; when the Xray observatory marks EVERY active link dead, the pool balancer's fallback sends traffic through a loopback into a second, unprobed balancer that picks a standby link at random (so with a standby the active links are probed every 30 s, and a dead pool keeps failing for up to that long before the standby takes over). The standby counts toward the running tunnel only as present or absent: a subscription may hand out a different subset of its servers on every refresh, and re-picking a standby that carries no traffic is not worth a restart, so the links are re-read whenever the tunnel starts (a change of the main pool, or the standby appearing or going). A standby connection that cannot be read is skipped with a log line; the same standby goes to workers that follow the active connection (`vpnStandbyLinks` in their settings — a worker that predates it just has no standby). The tunnel is used only while Telegram answers through it, the `firefox` TLS fingerprint unless `BRIDGE_TUNNEL_FINGERPRINT` says otherwise, `link` = the link's own). Every 20 s it asks Telegram and GitHub through the tunnel with TLS verified: the tunnel is used only while Telegram answers through it, and a change is written to the app log (`tunnel.up` / `tunnel.down`) and shown on the VPN page («Туннель bridge»). `BRIDGE_TUNNEL=off` switches it off; without the Xray binary it is off by itself and the proxy from the environment keeps working as before.
- `LANDING_DIR`, `LANDING_URL` — the promo module (bridge → Промо). `LANDING_DIR` is where the `landing_site` volume is mounted read-write (`/app/landing` in `infra/bridge-pi/bridge-pi.yml`; Caddy serves the same volume read-only), `LANDING_URL` the page's public address (also the only origin whose visit reports the counter accepts). Both optional: without `LANDING_DIR` the landing section answers "not configured". The Telegram channel (news) and group (discussion) the posts go to are not variables: they are bound in Промо → Обзор → Telegram, with the same bot (admin of the channel, member of the group).
- `TELEGRAM_POLLING` — set to `true` to receive commands by long polling instead of a webhook, since Telegram can't reach the server either.
- `SITE_ID`, `LEADER_ENFORCE`, `LEADER_TXT_NAME`, `LEADER_DNS_SERVERS` — R8, the protection from two bridges acting at once (`leader/`, [docs/failover-drill.md](failover-drill.md)). `SITE_ID` (`vm` | `pi`) names this site; without it bridge is the only site and nothing is ever fenced. Every 15 s the backend reads the TXT record `LEADER_TXT_NAME` (default `_leader.ntlstl.dev`, form `epoch=N;site=pi;ts=…`) from the zone's own name servers (`LEADER_DNS_SERVERS`, default `ns1.reg.ru,ns2.reg.ru`); a record of ANOTHER site with a HIGHER epoch than the one in this database's `site_leader` row means this site was replaced. With `LEADER_ENFORCE=on` it then stops the scheduled jobs and the Telegram poll, `GET /api/v1/health/leader` answers 503 and every request that is not GET/HEAD/OPTIONS gets 503; with it off (the default) the same verdict is only shown in `/health/leader` (`superseded: true`). A record that cannot be read changes nothing. Every response carries `X-Pipe-Site`. Do not turn `LEADER_ENFORCE` on before the first switch-over drill.
- `NOTIFY_QUIET_HOURS` — default quiet-hours window (editable on the profile page; the owner's saved values — the lowest user id that has saved any — take precedence over this and `NOTIFY_TIMEZONE`) for automatic notifications, `HH:MM-HH:MM` (may wrap midnight); default `23:00-08:00`, `off` disables. Notifications inside the window are stored (`telegram_outbox` table) and delivered as one digest after it ends; merge offers with buttons are re-sent individually so the buttons still work. Replies to your own commands/button presses are never delayed. Optional; to change it in production add it to `bridge/deploy/swarm/bridge-stack.yml` and the deploy workflow's env. Two more switches live on the profile page only (no env default): **quiet weekends** — all of Saturday and Sunday (in the same time zone) is quiet, whatever the daily window says, even with the window off; and **urgent notifications** (on by default) — a notification sent with `{ urgent: true }` (today: a VPN that stopped answering) is delivered at once even while it is quiet; with the switch off nothing breaks the silence. The external probe (`.github/workflows/external-probe.yml`) does not go through bridge at all, so it always arrives.
- `NOTIFY_TIMEZONE` — IANA time zone the window is evaluated in; default `Europe/Moscow`. Optional.
- **Improve module** (`/improve` in bridge): runs the self-improvement loop on bridge itself — takes open GitHub issues labelled `loop`, hands the repository snapshot and the issue to a worker, and turns the result into a branch + pull request (labelled `loop`, `Closes #N`). Needs no extra variables: it uses `GITHUB_REPO`, `GITHUB_BASE_BRANCH` and `LOOP_GITHUB_TOKEN`, whose token (the full set is Issues RW, Pull requests RW, Contents RW, Checks R, plus Metadata R, which GitHub adds automatically) must now also have **Issues: read** and **Contents: write** (creating the branch/commits) and **Pull requests: write** (opening the PR). It never merges — that stays with the CI → Telegram → Merge flow — and it drops any change to the loop's protected paths before committing. Schedules (e.g. "every night at 02:00 start the 5 oldest issues") fire once per local day at their time in their time zone, or late if bridge was down then. "Auto-start" (per account) makes every unencrypted Subscription parcel pushed from reports start a worker job at once; reports' own auto-start (Subscription page) does the same, so use one of them. **Analysis** (Improve → Анализ, or a schedule of kind "analysis"): a worker reads the repository and proposes exactly one improvement per direction — general, UI/UX, security, performance, reliability, tests, documentation, architecture (pick any subset). The analysis also reads the last 7 days of bridge's own operational log (Profile → Logs: failed jobs, slow routes, flapping integrations) as a short digest, so proposals start from what actually fails; if the log is empty or unreadable the analysis still runs. Proposals are kept on the run for review, or filed as GitHub issues (labels `loop`, `risk:*`, `category:*`) straight away; a title matching an existing issue is skipped as a duplicate. Needs **Issues: write** on `LOOP_GITHUB_TOKEN` in addition to the above; if Profile → Logs shows `GitHub 403: Resource not accessible by personal access token`, the token is missing a permission — edit its repository permissions on GitHub (no need to recreate it). Migrations `1791800000000-AddImproveAnalysis` and `1791900000000-AddImproveAutoStart` ship with it. The Tasks tab lists open `loop` issues; its "Все открытые issues" switch lists every open issue (an unlabelled one can be started too — its PR still gets the `loop` label). Issues can be taken into work in bulk (Задачи → select several, or "start the 5 oldest"), from an analysis ("В работу" files the proposals and starts a run for each), or automatically ("И сразу взять в работу" on a manual analysis or an analysis schedule).
- `LOG_RETENTION_DAYS` — how long the operational log (`app_logs`: job outcomes, loop events, 5xx/slow requests, integration failures — shown on the profile page, exportable as NDJSON) is kept; default `30`. Bodies, query strings and secrets are never stored. Optional.
- `STORAGE_RETENTION_DAYS` — retention for stored files (`stored_files` rows and their disk/S3 objects) that were never downloaded: files older than this many days are deleted daily at 4am. Unset or `0` (default) keeps everything. The value must be larger than the longest job runtime, or a parcel can vanish while its job is still running. Optional.
- `STORAGE_REPORTS_PARCEL_DAYS` — how long a parcel that **reports** sent (an outbound issue parcel named `<project>-<iid>.subscription.zip[.enc]`) may wait in storage before it is deleted; checked hourly. Default `3`, `0` switches it off. Independent of `STORAGE_RETENTION_DAYS`. Files uploaded by hand on the Storage page (no channel), results and sync's parcels are never touched by it. Optional.
- `GITHUB_WEBHOOK_SECRET` — secret of the repo's GitHub webhook for `POST /api/v1/github/webhook` (Pull requests + Workflow runs events, HMAC over the raw body); empty means 503.
- `GITHUB_CI_WORKFLOW` — name (`name:`) of the CI workflow the loop reacts to; optional, defaults to `CI`.
- `GITHUB_DEPLOY_WORKFLOW` — name (`name:`) of the deploy workflow the loop reacts to; optional, defaults to `Deploy bridge`.

**reports server** (`reports/packages/server/.env`, not committed; all optional):
- `REPORTS_AUTOPILOT` — `true` enables autopilot for an unattended reports: a heartbeat to bridge every 15 s and an automatic pull (task branch only) every 30 s when a result is ready for a `pushed` task; needs bridge URL and personal API key set in Settings.
- `GITHUB_TOKEN` — GitHub token for tracked repositories with the GitHub provider (open issues labelled `loop`); a fine-grained token with Issues: read & write on that repo is enough. Kept in `.env`, not Settings, so the settings export bundle never carries it.

**GitHub Actions secret naming:** GitHub rejects secret names starting
with `GITHUB_`, so the Actions secret `LOOP_GITHUB_WEBHOOK_SECRET` is what
feeds the backend's `GITHUB_WEBHOOK_SECRET`.
