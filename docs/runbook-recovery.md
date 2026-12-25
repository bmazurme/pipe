# Регламент: развёртывание и восстановление pipe вручную

Состояние, с которым сверена эта страница: **2026-12-11, сразу после учений** (дом лидирует, red — основная плата, VM остановлена). Источник правды — скрипты и README
в `infra/*`, а не эта страница: здесь собраны команды в том порядке, в каком их надо выполнять, и проверки после каждого шага. Там, где README расходится с тем, что видно
на живых платах, стоит пометка **«ПРОВЕРИТЬ»** (все они собраны в разделе Ж).

**Как пользоваться**

1. В любой непонятной ситуации сначала запустите проверку — она ничего не меняет и за минуту показывает, что где не так, с подсказкой на каждую строку:
   ```bash
   infra/recovery/verify.sh              # таблица OK / BAD / UNK и «ЧТО ДЕЛАТЬ»
   infra/recovery/verify.sh --brief      # только то, что не OK
   SKIP_VM=1 infra/recovery/verify.sh    # не заходить на VM (её sshd иногда сбрасывает соединение)
   ```
2. Потом — раздел Е («Первые 10 минут»), затем нужный сценарий в разделе Г.
3. Строить с нуля — раздел В, по шагам; каждый шаг заканчивается проверкой с ожидаемым выводом.

**Условности.** Команды выполняются **с рабочей станции** (Mac, корень репозитория), если не сказано иное; `ssh pi@192.168.50.11 '…'` — это белая плата.
`<…>` — подставьте своё. Слова подтверждения (`PROMOTE-PI`, `FAILOVER`, `SWITCH-TO-VM`, …) **вводит владелец**: они нужны, чтобы человек, а не скрипт, взял на себя решение.
Секреты ниже названы **по имени и месту**, значений здесь нет и быть не должно: ни в чат, ни в репозиторий, ни в Telegram.

**Чего никогда не делать** (CLOUD-FIRST-PLAN §12.3 и уроки учений)

- Не запускать backend на VM (и не поднимать её стек), пока лидер — дом, и наоборот: два лидера = две расходящиеся базы, хуже простоя.
- Не менять DNS без свежего подтверждённого дампа и проверки реплики; не удалять старую базу раньше, чем через 7 дней после переключения.
- Не открывать наружу 5432 и порты Swarm (2377, 7946, 4789); не давать воркеру доступ к сокету Docker и к сети базы.
- Не использовать устаревший `deploy-bridge.yml` для VM; не ставить на плату скрипты не из `main` (ставит их агент плат — `infra/boardagent`).
- Не повторять упавший шаг «ещё раз, вдруг получится» на VM: у неё одна попытка на вопрос; смотреть причину.

---

## А. Карта системы

### А.1. Слои и кто лидер

```
пользователи ─► bridge.ntlstl.dev / api.bridge.ntlstl.dev  (A-записи у reg.ru, TTL зоны 10 минут)
                      │ одна из двух площадок — «лидер», остальные — «запасные»
        ┌─────────────┴───────────────┐
 слой 1: облачная VM (Yandex)    слой 2: дом (4 Pi + NAS)
 89.169.132.49                   адрес 89.207.218.46, LAN 192.168.50.0/24
 лидер при записи _leader …site=vm   лидер при …site=pi
```

| Откуда видно, кто лидер | Что это |
|---|---|
| TXT `_leader.ntlstl.dev` = `epoch=N;site=pi\|vm;ts=…` | **главный источник**: пишет `infra/dns/flip.sh` на white (REG.API отвечает только с домашнего адреса); читает backend каждые 15 с у `ns1/ns2.reg.ru` |
| таблица `site_leader` (`epoch`, `site`) в базе | «срок» площадки; пишут `promote-pi-red.sh` / `switch-to-vm.sh`; площадка с эпохой **меньше** записи сама замирает (503 на запись, не опрашивает Telegram) |
| `GET /api/v1/health/leader` + заголовок `X-Pipe-Site` | 200 — «лидирую», 503 — «заменён»; их же читают сторожа |
| метки узлов Swarm | `bridge-primary=true` — плата, где живёт домашний стек (white; после переключения — red); `failover=active` — «стек перенесли, остальные платы его не разворачивают»; `leader-site=vm` — «лидирует VM, домашний стек не стартовать» (`deploy.sh` и автодеплой его уважают) |

Нормальные состояния (проверяет `verify.sh`):

| Состояние | TXT | метки | домашний backend | VM backend | БД на red |
|---|---|---|---|---|---|
| **дом лидирует с white** | `site=pi` | `bridge-primary` на white | 1/1 | 0 или fenced (1/1, 503 на `/health/leader`) | `bridgesb` реплика white, `bridgevm` реплика VM |
| **VM лидирует** | `site=vm` | `leader-site=vm` на white | 0/0 | 1/1 | `bridgevm` реплика VM (streaming) |
| **дом лидирует после аварии VM** | `site=pi` (эпоха выше) | `bridge-primary` + `failover=active` на **red**, `leader-site` снят | 1/1 на red | **0/0** (не поднимать!) | `bridgevm` повышена до основной |
| **VM лидирует, дом — резерв на red** (после `failback-vm.sh` и `return-to-vm.sh`; так с 2026-12-11) | `site=vm` | `bridge-primary` + `failover=active` + `leader-site=vm` — **все три на red**, на одном узле | 0/0 (`bridge_postgres` тоже 0/0; frontend и caddy на red могут работать) | 1/1 | `bridgevm_standby` — реплика базы VM, streaming |

Четвёртая строка — то, что оставляет `return-to-vm.sh` (`infra/failover/README.md`, «return-to-vm»): красная плата остаётся основной платой дома (`bridge-primary`, `failover=active` не снимается), а `switch`-шаг ставит на неё же `leader-site=vm`. Поэтому в этом состоянии:
- **две метки вместе — норма, если они на одном узле** и лидирует VM; `verify.sh` так и считает. Те же две метки при лидирующем **доме** — ловушка (`deploy.sh` отказывается разворачивать домашний стек рядом с «лидером», которого видит по метке; нашли на учениях 2026-12-11; `promote-pi-red.sh` снимает `leader-site`), а на **разных** узлах — две версии «кто главный»; в обоих случаях `verify.sh` даёт BAD;
- **автодеплой на white ничего не выкатывает**: в журнале `a failover to ubuntu-red is active — not deploying from ubuntu-white`. Так задумано: домашний backend остановлен, а стек на red при переводе на дом (`promote-pi-red.sh`) разворачивается из GHCR заново; frontend и caddy на red в это время могут отставать на недели — это безвредно. Автодеплоя на red нет;
- **ночной дамп white пропускается намеренно** (`backup.sh`: «skipped: the home database (bridge_postgres) is scaled to 0/0 — the VM leads…»), его метка `last-success` стареет — это не отказ. Главный бэкап — дамп VM, подтянутый на red (`/srv/backups-vm`); `verify.sh` в этом состоянии судит по нему, а строку про white показывает как «не снимается намеренно» (только при `bridge_postgres` ровно 0/0 и лидере VM).

### А.2. Узлы

| Узел | Адрес | Swarm | Что на нём |
|---|---|---|---|
| **white** `ubuntu-white` | 192.168.50.11 | manager | домашний стек `bridge` (Postgres, backend :3300, frontend :3305, Caddy 80/443, docker-proxy) — когда он лидирует с white; `~/.pipe/bridge.env`; ежедневный дамп 03:00; **REG.API-креды и `flip.sh`** (`~/pipe-dns`, `~/.pipe-secrets/regru`); автодеплой релизов (5 мин); Garage; keepalived |
| **red** `ubuntu-red` | 192.168.50.12 | manager | реплики базы (`bridgesb` — white, `bridgevm` — VM), зашифрованные секреты `bridge.env.age`, подтяжки бэкапов (`/srv/backups`, `/srv/backups-vm`, `/srv/uploads-mirror*`), зеркало в Garage, keepalived (VIP 192.168.50.10), воркер `pipe-worker-pi-red` |
| **blue** `ubuntu-blue` | 192.168.50.13 | manager (сейчас Leader) | сторож `primary-watch` + `promote-offer` (ступень B), агент роутера и ИБП (NUT master), воркер, Portainer, `worker-egress` |
| **green** `ubuntu-green` | 192.168.50.14 | worker | `vpn-client` (Xray :1080) и воркер стека `bridgew`, воркер `pipe-worker-pi-green` |
| **NAS** WD My Cloud EX2 Ultra | см. `infra/nas/README.md` | — | четвёртая копия бэкапов (контейнер тянет с red в 03:50 и с VM в 03:20); корневая ФС — RAM-диск, ключ ssh слетает при перезагрузке |
| **VM** Yandex | 89.169.132.49 (ssh `bmazur`, ключ `~/.ssh/pipe_cloud_vm`) | одноузловой Swarm | стек `bridge` (backend + frontend, образы те же по digest), контейнер `bridge-pg` (Postgres 16, 127.0.0.1 и 10.77.0.1, **порт 5433**), WireGuard 10.77.0.1, `pipe-worker-vm`, автодеплой VM, бэкапы notes/places (`vmbackup`), сторож (`watchdog`) и `cloudagent`, nginx, `yc-relay` (:8443) |
| **Mac** (рабочая станция) | — | — | учётка `pipeworker` без прав администратора: воркер `mac-fusion` + Fusion 360; закрытый ключ age `~/Documents/pipe-backup-key.txt`; ключи `~/.ssh/pipe_cloud_vm`, `~/.ssh/nas_ed25519`; `~/.pipe-secrets/regru`; ночное учение восстановления (launchd) |
| Роутер ASUS RT-AX58U | WAN 89.207.218.46 | — | Virtual Server TCP 80/443 → VIP `192.168.50.10` (или белая плата, если VIP не стоит); агент на blue читает его по ssh |

Сети Swarm: `bridge_internal` (стек bridge), `telegram-proxy-net` (общая attachable-сеть backend ↔ `vpn-client`; её создают скрипты деплоя), `worker-net` (воркер стека `bridgew`), `apps-net`.
Порты на плате: 3300/3305 (backend/frontend, только LAN), 80/443 (Caddy, host mode), 1080 (HTTP-прокси `vpn-client`, только в overlay), 3900/3901 (Garage), 5433 (VM, `bridge-pg`), 51820/udp (WireGuard, VM пускает только с домашнего адреса).

### А.3. DNS (reg.ru, зона `ntlstl.dev`, NS `ns1.reg.ru` / `ns2.reg.ru`)

| Имя | Куда | Кто меняет |
|---|---|---|
| `bridge`, `api.bridge` | A: 89.207.218.46 (дом) или 89.169.132.49 (VM) | **только `flip.sh`** на white |
| `_leader` | TXT `epoch=N;site=…;ts=…` | `flip.sh`; запись идёт **первой** — старая площадка узнаёт, что её заменили |
| `_acme-challenge.*` | временные TXT для certbot DNS-01 | `infra/dns/acme-hook.sh` |
| `proto450` (лендинг) | дом, **не** переезжает с лидером | вручную |
| прочие (`notes`, `places`, `demo`, `place`, `core`, …) | VM или дом (`infra/pi-apps`) | вручную, автоматически не переключаются |

Изменение доезжает до серверов имён за **≈ 5 минут**, а резолверы держат старый адрес до TTL зоны (10 минут): считайте переключение между площадками 5 + 10 минут. Копия зоны перед каждой записью — `~/.local/state/pipe-dns/zone-*.json` на white.

### А.4. Код, образы, релизы

Репозиторий публичный (`github.com/bmazurme/pipe`). Слияние в `main` → `publish-images.yml` собирает backend/frontend/worker (amd64+arm64), подписывает (cosign, keyless) и **последним** двигает тег `stable` → автодеплой white (каждые 5 минут) и VM
(`vm-autodeploy`) разворачивают `stable`, проверяют health и откатывают, если не поднялось. Рискованные PR бота ждут 30 минут. Скрипты на платах обновляет не автодеплой, а **агент плат** по кнопке в Telegram/на странице «Платы» (`infra/boardagent`).

### А.5. Куда смотреть

Дашборд bridge (плитки «Узлы», «Бэкапы», «Облако (VM)», «Каналы связи», «Релизы», «Ключи и ротация»), Telegram-бот, **ntfy** (push на телефон без Telegram и без VPN), GitHub issue `outage` (внешняя проба раз в 10 минут), `infra/recovery/verify.sh`.

---

## Б. Секреты и учётные записи (только имена и места)

Корень всего — **два файла, которых нет больше нигде**: `~/.pipe/bridge.env` на white (`CREDENTIALS_ENC_KEY` расшифровывает токены и хранилище секретов в базе) и **закрытый ключ age** (без него не открыть ни один бэкап и `bridge.env.age`).
Оба — в менеджере паролей и на бумаге (`docs/key-rotation.md`: две проверенные копии, `infra/backup/key-check.sh`).

| Что | Где лежит | Для чего | Как пересоздать / вернуть |
|---|---|---|---|
| `~/.pipe/bridge.env` (режим 600), имена: `POSTGRES_PASSWORD`, `REPLICATION_PASSWORD`, `JWT_SECRET`, `REFRESH_JWT_SECRET`, `CREDENTIALS_ENC_KEY` (и `…_V2`, `…_CURRENT`), `EMAILS`, `YANDEX_ID`, `YANDEX_SECRET`, токен Telegram-бота и чат, GitHub OAuth, `STORAGE_DRIVER`/`S3_*`, `SITE_ID`, `LEADER_*`, `APPS_MODE` | white (после переключения — расшифрованная копия на red) | весь стек bridge | `./secrets.sh init` генерирует то, что не требует человека; остальное — `./secrets.sh set <ИМЯ>`; список имён — `./secrets.sh check`. **`CREDENTIALS_ENC_KEY` не пересоздаётся**: новый ключ = токены в базе не читаются (ротация — `docs/key-rotation.md` §2) |
| `~/.pipe/bridge.env.age` + `.sha256` | red | зашифрованная копия предыдущего для переключения | `infra/failover/prepare-red.sh` (после любой смены секрета); проверка `AGE_IDENTITY=… prepare-red.sh --verify` |
| закрытый ключ age `~/Documents/pipe-backup-key.txt` | Mac + вторая копия (USB/бумага/менеджер паролей) | расшифровка бэкапов и `bridge.env.age` | потеряны **все** копии — старое не восстановить: `age-keygen -o key.txt`, новый `AGE_RECIPIENT` в `/etc/pipe-backup.env` на white, дождаться дампа, `prepare-red.sh`, сразу две копии нового (`docs/key-rotation.md` §1) |
| `/etc/pipe-backup.env` (white), `/etc/pipe-backup-pull.env`, `/etc/pipe-backup-s3.env`, `/etc/pipe-uploads.env`, `/etc/pipe-places-backup*.env` (red) | платы | `DATABASE_URL`, `AGE_RECIPIENT` (публичная половина), S3-ключи Garage | вводятся руками при установке (`sudoedit`); S3-ключи — из `/etc/garage/keys/<bucket>.env` на white |
| `~/.pipe/standby.env`, `~/.pipe/vmstandby.env` | red | `REPLICATION_PASSWORD` реплик | копируются по ssh-трубе из `bridge.env` white / из VM (`setup-standby.sh`, `cloud-pg.sh replica`) |
| `/etc/pipe-notify.env` | white, red, blue, green | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | `infra/notify/copy-to-board.sh <адреса>` копирует с платы на плату, не печатая |
| `/etc/pipe-boardagent.env` | все платы | `BRIDGE_API_URL`, `BRIDGE_API_KEY` — **ключ владельца «только для плат»** (bridge → Профиль → API-ключи; нужен TOTP) | создать новый ключ в UI, `sudo nano` на каждой плате; тем же ключом ходят `vpn-sync`, `notify-telegram` (запасной путь), агент NAS |
| `/etc/pipe-promote-offer.env` (blue, режим 600) | blue | `OWNER_GITHUB`, `NTFY_URL` (**секретная тема ntfy**), `CONFIRM_URL`, `OWNER_TELEGRAM_ID` | `openssl rand -hex 16` → `https://ntfy.sh/pipe-promote-<hex>`, подписаться в приложении ntfy; `CONFIRM_URL` — постоянный issue для комментария `PROMOTE-PI` |
| ssh-ключ root на blue `/root/.ssh/id_ed25519` | blue | `promote-offer` ходит на white/red | создаёт `infra/monitor/install.sh --offer-promote`, печатает открытую часть → в `~pi/.ssh/authorized_keys` white и red |
| REG.API: `~/.pipe-secrets/regru/{env,pipe-dns.crt,pipe-dns.key}` | **white** и Mac | запись DNS (REG.API отвечает только с домашнего адреса) | `REGRU_USER`/`REGRU_PASS` + клиентский сертификат из кабинета reg.ru; **кто держит пароль — тот управляет доменом**: 2FA и запрет переноса домена |
| `/etc/pipe-autodeploy.env` | white, VM | режим проверки подписей `VERIFY_SIGNATURES=off\|warn\|enforce`, soak | правится руками |
| `/etc/garage/rpc_secret` (один на всех), `/etc/garage/admin_token`, `/etc/garage/keys/*.env` | платы (ключи S3 — на white) | кластер Garage | `rpc_secret` — в менеджер паролей: потеряв на всех платах, кластер строят заново |
| `~/.pipe/xray-client.json`, секрет Swarm `xray_client_config_<хеш>` | white / Swarm | конфиг `vpn-client` | **не руками**: строит `infra/vpn-sync` из страницы VPN bridge |
| ссылки VPN | **страница VPN в bridge** (БД, шифровано `CREDENTIALS_ENC_KEY`) | единственное место правки | добавить/удалить ссылку на странице → всё остальное следует само |
| токены Claude, ключи провайдеров, Codex `auth.json` | БД bridge (шифровано) | задачи и чат воркеров | вкладка «Ключи» страницы Worker (нужен TOTP) |
| WireGuard-ключи `/etc/wireguard/*` | VM и red | туннель 10.77.0.0/24 | каждый узел делает свой закрытый ключ, `wg-link.sh` обменивает только открытые |
| `/etc/pipe-bridge-cloud.env` (600), `/etc/pipe-worker-vm.env`, `/etc/pipe-certs/bridge-names/` | VM | секреты стека VM, образ воркера, сертификат | `deploy-cloud.sh set`, `cloud-worker.sh start`, `certs.sh push` |
| `/etc/pipe-watchdog.env`, `/etc/pipe-cloudagent.env` | VM | `NTFY_URL`, ключ агента | `sudoedit`; ключ — из UI |
| ключи NAS: `~/.ssh/nas_ed25519` (Mac), ключ в томе контейнера | Mac, NAS | вход на NAS и «ограниченные» ключи pull (`rrsync -ro`) | `infra/nas/install.sh restore-ssh` после перезагрузки NAS; `keygen`/`keygen-vm` печатают строку для `authorized_keys` |
| пароль учётки `pipeworker`, вход в Autodesk | Mac | воркер Fusion | завести заново (раздел В.10); пароль сменить после первого входа |
| GitHub: `gh auth`, секреты Actions (`NTFY_URL` и др.), GHCR | GitHub | релизы, внешняя проба | `gh secret set`; образы публичные для чтения |

---

## В. Развёртывание с нуля

Порядок важен: каждый шаг опирается на предыдущий. Если строите только часть — берите нужный шаг целиком вместе с его предусловиями.

### Шаг 0. Рабочая станция

```bash
git clone https://github.com/bmazurme/pipe.git && cd pipe
brew install age gh bind jq            # age, gh, dig; Docker Desktop — для тестов и сборки arm64-образов
gh auth login
ls ~/Documents/pipe-backup-key.txt     # закрытый ключ age (вернуть из резервной копии, если его нет)
ssh-add -l                             # ключ, которым вы входите на платы (пользователь pi)
```
**Проверка:** `ssh -o BatchMode=yes pi@192.168.50.11 true` — без пароля. После любых правок скриптов на платах — `infra/scriptcheck` покажет, что отстаёт (`bash infra/scriptcheck/check-scripts.sh --json` на плате).

### Шаг 1. Железо и ОС (`infra/pi/README.md`)

Ubuntu arm64 на каждой плате, Ethernet (Wi-Fi выключен), NVMe. **ПРОВЕРИТЬ:** README `infra/pi` описывает состояние от 2026-10-12 и содержит старые адреса (192.168.50.3/.89/.117/.240) — боевые адреса сейчас .11–.14.

```bash
# DHCP-резервации на роутере (ASUS): .11 white, .12 red, .13 blue, .14 green — по MAC из infra/pi/README.md
ssh-copy-id -i ~/.ssh/id_ed25519.pub pi@<адрес>
for h in 192.168.50.12 192.168.50.13 192.168.50.14; do      # white уже настроена; для остальных:
  scp infra/pi/enable-passwordless-sudo.sh pi@$h:/tmp/ && ssh -t pi@$h 'sudo bash /tmp/enable-passwordless-sudo.sh'
done
scp infra/pi/harden-ssh.sh pi@<плата>:/tmp/ && ssh -t pi@<плата> 'sudo bash /tmp/harden-ssh.sh'     # держите вторую сессию открытой
scp infra/pi/ethernet-only.sh pi@<плата>:/tmp/ && ssh -t pi@<плата> 'sudo systemd-run --unit=pi-ethernet-only --collect /bin/bash /tmp/ethernet-only.sh'
scp infra/pi/docker-prep.sh pi@<плата>:/tmp/ && ssh -t pi@<плата> 'sudo bash /tmp/docker-prep.sh'   # Docker, лог-ротация, vxlan/overlay, memory cgroup (может попросить перезагрузку)
scp infra/pi/{clock-before-docker.sh,swarm-heal.sh} pi@<плата>:/tmp/ && ssh -t pi@<плата> 'sudo bash /tmp/clock-before-docker.sh'
```
**Проверка (на каждой плате):** `ssh pi@<адрес> 'sudo -n true && docker ps >/dev/null && cat /sys/class/net/eth0/speed && systemctl is-active pipe-swarm-heal.timer'` → `1000`, `active`. Скорость 10 — кабель/порт/режим коммутатора (`infra/pi/README.md` §3.1).

### Шаг 2. Docker Swarm (white, red, blue — managers; green — worker)

```bash
ssh pi@192.168.50.11 'docker swarm init --advertise-addr 192.168.50.11 --data-path-addr 192.168.50.11'
for h in 192.168.50.12 192.168.50.13; do                       # токен читается на менеджере и не печатается
  ssh pi@$h "docker swarm join --token \"\$(ssh pi@192.168.50.11 docker swarm join-token -q manager)\" --advertise-addr $h --data-path-addr $h 192.168.50.11:2377"
done
ssh pi@192.168.50.14 "docker swarm join --token \"\$(ssh pi@192.168.50.11 docker swarm join-token -q worker)\" --advertise-addr 192.168.50.14 --data-path-addr 192.168.50.14 192.168.50.11:2377"
```
Метки узлов (в репозитории нет скрипта, который их ставит — **ПРОВЕРИТЬ**; на живых платах: `pi=true` на всех, `role=manager|worker`; `bridge-primary=true` — на плате с домашним стеком, white):
```bash
ssh pi@192.168.50.11 'for n in white red blue; do docker node update --label-add pi=true --label-add role=manager ubuntu-$n; done
docker node update --label-add pi=true --label-add role=worker ubuntu-green
docker node update --label-add bridge-primary=true ubuntu-white'
```
**Проверка:** `ssh pi@192.168.50.11 'docker node ls'` — 4 узла `Ready`, три менеджера (один `Leader`). Кворум — 2 из 3 менеджеров.

### Шаг 3. Ядро: Postgres, backend, frontend, Caddy (`infra/bridge-pi/README.md`)

```bash
infra/bridge-pi/build-images.sh                       # образы под arm64 с Mac (нужен чистый git и Docker) — запасной путь; обычно образы берутся из GHCR
scp -r infra/bridge-pi pi@192.168.50.11:~/ && ssh -t pi@192.168.50.11
cd ~/bridge-pi
./secrets.sh init                                     # пароль БД, JWT, ключ шифрования — генерируются здесь; СРАЗУ скопируйте ~/.pipe/bridge.env в менеджер паролей
./secrets.sh set EMAILS                               # список адресов Яндекса, кому можно входить — ОБЯЗАТЕЛЬНО, иначе зарегистрироваться сможет кто угодно
./secrets.sh set YANDEX_ID && ./secrets.sh set YANDEX_SECRET        # callback https://api.bridge.ntlstl.dev/api/v1/oauth/yandex/redirect
./secrets.sh check                                    # какие ключи заданы (значения не печатаются); остальные — Telegram, GitHub, S3 — по мере подключения
./deploy.sh ghcr stable                               # образ источника всегда называется; без GitHub: ./deploy.sh local
./deploy.sh status
```
**Проверка:** `curl -s http://192.168.50.11:3300/api/v1/health` → `{"status":"ok","database":true,…}`; `docker service ls` — `bridge_backend 1/1`, `bridge_frontend 1/1`, `bridge_postgres 1/1`, `bridge_caddy` (по умолчанию 0).

**Выход в интернет** (только когда решили):
1. Роутер: Virtual Server TCP 80 → 192.168.50.11:80 и 443 → 192.168.50.11:443 (позже — на VIP, шаг 6); UPnP выключен.
2. reg.ru: A-записи `bridge` и `api.bridge` → 89.207.218.46 (через `flip.sh`, раздел В.9; адрес дома должен быть статическим).
3. `docker service scale bridge_caddy=1` на white — Caddy сам получает сертификат (HTTP-01, 1–2 минуты). До того, как DNS указывает на дом, Caddy не включать: неудачные попытки считаются в лимит Let's Encrypt.
4. Зайти через Яндекс → профиль → «Способы входа».

**Автодеплой** (`infra/autodeploy/README.md`):
```bash
scp -r infra/autodeploy pi@192.168.50.11:~/ && ssh -t pi@192.168.50.11 'sudo bash ~/autodeploy/install.sh'     # таймер 5 минут, cosign, /etc/pipe-autodeploy.env
ssh pi@192.168.50.11 'sudo /usr/local/lib/pipe-autodeploy/autodeploy.sh status'
```
Другие сайты на тех же платах (`galkina`, `places`) — `infra/pi-apps/README.md` (`APPS_MODE=apps_on` в `bridge.env`).

### Шаг 4. Уведомления и агент плат (предусловие для всего ниже), затем `vpn-client` и воркеры

Нужен **ключ владельца «только для плат»** (bridge → Профиль → API-ключи, TOTP) — он идёт в `/etc/pipe-boardagent.env`.

```bash
# 4.1 Telegram с плат
scp -r infra/notify pi@192.168.50.11:~/ && ssh -t pi@192.168.50.11 'sudo bash ~/notify/install.sh'      # на white копирует токен и чат из bridge.env, ставит таймер тихих часов
infra/notify/copy-to-board.sh 192.168.50.12 192.168.50.13 192.168.50.14                                 # на остальные — плата→плата, без печати; шлёт пробное сообщение
# 4.2 агент плат (на каждой): обновление скриптов по кнопке + отчёт в bridge
for h in 192.168.50.11 192.168.50.12 192.168.50.13 192.168.50.14; do
  scp -r infra/scriptcheck infra/boardagent pi@$h:~/ && ssh -t pi@$h 'sudo bash ~/scriptcheck/install.sh && sudo bash ~/boardagent/install.sh'
  ssh -t pi@$h 'sudo nano /etc/pipe-boardagent.env'          # BRIDGE_API_KEY = ключ «только для плат»
done
# 4.3 vpn-client и ссылки: НЕ вставляйте ссылку на плату — её строит vpn-sync из страницы VPN в bridge
for h in 192.168.50.11 192.168.50.12 192.168.50.13; do                  # на каждом менеджере (пул: любой из них держит конфиг актуальным)
  scp -r infra/vpn-sync pi@$h:/tmp/ && scp infra/bridge-pi/vless-to-xray.sh pi@$h:/tmp/vpn-sync/ \
    && ssh -t pi@$h 'sudo bash /tmp/vpn-sync/install.sh'
done
ssh pi@192.168.50.11 'cd ~/bridge-pi && ./deploy-worker.sh --none ghcr stable'     # --none: только vpn-client (адрес для Telegram/GitHub); без файла ~/.pipe/xray-client.json скрипт сам берёт его с bridge
```
Зачем два варианта: `--none` — на плате остаётся только `vpn-client`; воркеры на платах — отдельные контейнеры `pipe-worker-pi-<цвет>`, их добавляют из интерфейса.

**Воркеры Pi:** bridge → Worker → Worker'ы → **Добавить** (нужен TOTP) → интерфейс показывает команду `docker run … pipe-worker-pi-<цвет>` с одноразовым кодом `brn_…` (30 минут) → выполнить её на плате. Обновляет контейнер агент плат (кнопка «Обновить worker»). Для воркера внутри стека `bridgew`: `./deploy-worker.sh --managed ghcr stable`, затем с рабочей станции `infra/bridge-pi/enroll-worker.sh <код>`.

**Проверка:**
```bash
ssh pi@192.168.50.11 'docker service ls | grep vpn-client; sudo /usr/local/lib/pipe-vpn-sync/vpn-sync.sh --dry-run'     # «bridgew: up to date (N links, xray_client_config_…)»
ssh pi@192.168.50.13 'sudo NOTIFY_URGENT=1 notify-telegram "проверка канала"'                                          # приходит в Telegram; ошибка «not delivered» — смотреть vpn-client (Г.6)
ssh pi@192.168.50.11 'systemctl list-timers "pipe-boardagent*" "pipe-vpn-sync*"'
```
Страница Worker в bridge: воркеры онлайн. Запасной путь без vpn-sync (только если bridge недоступен совсем): `infra/bridge-pi/vless-to-xray.sh <файл-со-ссылками>` на white, затем `./deploy-worker.sh --none ghcr stable`.

### Шаг 5. Данные: Garage, бэкапы, реплика, переключатель на red, NAS

```bash
# 5.1 Garage (S3) на 4 платах — нужен для зеркала бэкапов и файлов
infra/garage/cluster.sh init && infra/garage/cluster.sh status
ssh pi@192.168.50.11 'docker exec garage /garage status'

# 5.2 ежедневный дамп на white (03:00) — зашифрован открытой половиной ключа age
scp -r infra/backup pi@192.168.50.11:/tmp/ && ssh -t pi@192.168.50.11 'sudo bash /tmp/backup/install.sh'
ssh -t pi@192.168.50.11 'sudoedit /etc/pipe-backup.env'            # DATABASE_URL, AGE_RECIPIENT (публичная половина: age-keygen -y <ключ>)
ssh pi@192.168.50.11 'sudo systemctl start pipe-backup.service; sudo journalctl -u pipe-backup.service -n 20 --no-pager; sudo systemctl enable --now pipe-backup.timer pipe-backup-check.timer'

# 5.3 копия на red: pull (03:30), зеркало в Garage (03:45), файлы пользователей
scp -r infra/backup pi@192.168.50.12:/tmp/ && ssh -t pi@192.168.50.12 'sudo bash /tmp/backup/install-pull.sh'     # печатает строку → в ~/.ssh/authorized_keys white (ограничена rrsync -ro)
ssh -t pi@192.168.50.12 'sudo systemctl start pipe-backup-pull.service && sudo systemctl enable --now pipe-backup-pull.timer pipe-backup-pull-check.timer'
#   зеркало и файлы — команды в infra/backup/README.md, разделы «A copy in Garage S3» и «The uploaded files»
# 5.4 горячая реплика базы на red (секунды вместо суточного дампа)
scp -r infra/standby pi@192.168.50.11:~/ && ssh pi@192.168.50.11 'cd ~/standby && ./setup-primary.sh'
ssh pi@192.168.50.11 'grep "^REPLICATION_PASSWORD=" ~/.pipe/bridge.env' | ssh pi@192.168.50.12 'mkdir -p ~/.pipe && umask 077 && cat > ~/.pipe/standby.env'
scp -r infra/standby pi@192.168.50.12:~/ && ssh pi@192.168.50.12 'cd ~/standby && ./setup-standby.sh'
ssh -t pi@192.168.50.12 'sudo bash ~/standby/install-check.sh' && infra/standby/status.sh
# 5.5 red готова принять стек: зашифрованные секреты, скрипты, образы (ПОСЛЕ каждой смены секрета — заново)
infra/failover/prepare-red.sh && AGE_IDENTITY=~/Documents/pipe-backup-key.txt infra/failover/prepare-red.sh --verify     # второе доказывает, что ваш ключ открывает копию
# 5.6 общий адрес 192.168.50.10 (роутер один раз смотрит на него; после failover правка роутера не нужна)
sudo infra/vip/install.sh --peer 192.168.50.12        # на white; на red — --peer 192.168.50.11 (сначала --dry-run)
# 5.7 NAS — четвёртая копия
infra/nas/install.sh build && infra/nas/install.sh keygen      # печатает ОДНУ строку → в authorized_keys red
infra/nas/install.sh once && infra/nas/install.sh start && infra/nas/install.sh status
```
**Проверка:** `AGE_IDENTITY=~/Documents/pipe-backup-key.txt infra/backup/verify-from-workstation.sh` — дамп скачан, расшифрован, поднят во временный Postgres, таблицы посчитаны. `infra/standby/status.sh` → `streaming`, лаг ≈ 0. `ssh pi@192.168.50.12 'sudo cat /srv/backups/last-success'` — свежее время. Ночное учение восстановления на Mac: `bash infra/backup/install-drill-mac.sh` и `bash infra/backup/key-check.sh --label mac --identity ~/Documents/pipe-backup-key.txt` (раз в полгода для каждой копии ключа).

### Шаг 6. Наблюдение

```bash
for h in 192.168.50.11 192.168.50.12 192.168.50.13 192.168.50.14; do                       # ресурсы: нагрузка, память, диск, нагрев, членство в Swarm
  scp -r infra/monitor pi@$h:/tmp/ && ssh -t pi@$h 'sudo bash /tmp/monitor/install.sh'
done
# blue — сторож лидера и ступень B (предложение переключиться на дом):
scp -r infra/monitor infra/failover pi@192.168.50.13:/tmp/ && ssh -t pi@192.168.50.13 'sudo bash /tmp/monitor/install.sh --watch-primary --offer-promote'
#   установщик печатает открытый ключ root@blue → добавить в ~pi/.ssh/authorized_keys на white и red; затем на blue заполнить /etc/pipe-promote-offer.env
ssh -t pi@192.168.50.13 'sudoedit /etc/pipe-promote-offer.env'      # OWNER_GITHUB, NTFY_URL, CONFIRM_URL
# датчики (на blue): роутер и ИБП
scp -r infra/router infra/ups pi@192.168.50.13:/tmp/ && ssh -t pi@192.168.50.13 'sudo bash /tmp/router/install.sh && sudo bash /tmp/ups/install.sh'
# фильтр исходящего трафика воркера (платы, где воркер): после установки — verify
scp -r infra/worker-egress pi@<плата>:~/ && ssh -t pi@<плата> 'sudo bash ~/worker-egress/install.sh && sudo /usr/local/lib/pipe-worker-egress/worker-egress.sh verify'
# каналы VPN «с точки зрения» каждого места (white и VM — свои колонки)
scp -r infra/linkprobe pi@192.168.50.11:/tmp/ && ssh -t pi@192.168.50.11 'sudo bash /tmp/linkprobe/install.sh'
```
Вне дома и вне bridge: внешняя проба GitHub (`.github/workflows/external-probe.yml`, секрет `NTFY_URL` в Actions) и сторож на VM (`infra/watchdog`, шаг 8). Рассылку с ntfy проверьте приложением: `curl -d "проверка" https://ntfy.sh/<тема>`.

**Проверка:** `infra/recovery/verify.sh` — все таймеры плат `active`; в Telegram приходит «проверка канала»; на blue `sudo /usr/local/lib/pipe-monitor/promote-pi.sh --dry-run` при живой VM **отказывает** (`REFUSED: the VM is not gone`) — это правильно.

### Шаг 7. Облачная VM (`infra/bridge-cloud/README.md`) — слой 1

Предусловие: VM с Docker (Swarm, один узел), ssh-вход ключом `~/.ssh/pipe_cloud_vm` для `bmazur`, `sudo` без пароля; в облачной группе безопасности открыты 22/80/443 и UDP 51820 **только** с 89.207.218.46. Изменения на VM делает владелец; sshd иногда сбрасывает баннер — скрипты делают **одну** попытку на шаг и не повторяют.

```bash
# 7.1 туннель VM↔red, затем база VM (копия базы white, потом живёт сама) и её реплика на red
infra/bridge-cloud/wg-link.sh && infra/bridge-cloud/wg-link.sh status
infra/bridge-cloud/cloud-pg.sh primary && infra/bridge-cloud/cloud-pg.sh load
infra/bridge-cloud/cloud-pg.sh replica && infra/bridge-cloud/cloud-pg.sh compare --deep && infra/bridge-cloud/cloud-pg.sh status
# 7.2 запись лидера и сертификаты (REG.API отвечает только с white, поэтому оба шага — через white)
ssh pi@192.168.50.11 'cd ~/pipe-dns && ./flip.sh pi --epoch 1 --apply'
infra/bridge-cloud/certs.sh issue --dry-run && infra/bridge-cloud/certs.sh issue && infra/bridge-cloud/certs.sh push && infra/bridge-cloud/certs.sh status
# 7.3 стек bridge на VM (backend+frontend, «заперт»: SITE_ID=vm, LEADER_ENFORCE=on, эпоха 0), воркер, автодеплой
infra/bridge-cloud/cloud-stack.sh deploy && infra/bridge-cloud/cloud-stack.sh verify
infra/bridge-cloud/cloud-worker.sh install && infra/bridge-cloud/cloud-worker.sh start && infra/bridge-cloud/cloud-worker.sh selftest
pbpaste | infra/bridge-cloud/cloud-worker.sh enroll         # код brn_… со страницы Worker (живёт 30 минут); в аргументах его нет
infra/bridge-cloud/cloud-autodeploy.sh install && infra/bridge-cloud/cloud-autodeploy.sh status
# 7.4 бэкапы: дамп базы лидера (VM) → red; notes/places → только NAS
infra/bridge-cloud/cloud-backup.sh install && infra/bridge-cloud/cloud-backup.sh red-install && infra/bridge-cloud/cloud-backup.sh authorize && infra/bridge-cloud/cloud-backup.sh status
scp -r infra/vmbackup USER@VM:/tmp/ && ssh -t USER@VM 'sudo bash /tmp/vmbackup/install.sh --recipient age1…'
infra/nas/install.sh keygen-vm        # строку → ssh -t USER@VM "sudo bash /tmp/vmbackup/install.sh addkey '<строка>'"; затем ping-vm, once-vm, start
# 7.5 наблюдение за VM: плитка «Облако», сторож вне дома и вне bridge
infra/bridge-cloud/cloud-monitor.sh install
scp -r infra/watchdog infra/cloudagent USER@VM:/tmp/ && ssh -t USER@VM 'sudo bash /tmp/watchdog/install.sh && sudo bash /tmp/cloudagent/install.sh'
ssh -t USER@VM 'sudoedit /etc/pipe-watchdog.env'        # NTFY_URL; затем: sudo /usr/local/lib/pipe-watchdog/bridge-watch.sh test
# 7.6 перед переключением лидера на VM — свежая копия базы (--dry-run только читает)
infra/bridge-cloud/refresh-vm-db.sh --dry-run && infra/bridge-cloud/refresh-vm-db.sh
```
**Проверка:** `infra/bridge-cloud/cloud-stack.sh verify` зелёный (health 200, `/health/leader` 503 «vm, superseded», POST → 503); `cloud-pg.sh compare --deep` — базы VM и red равны; `selftest` воркера — контрольный контейнер достаёт sshd хоста, воркер нет; `cloud-pg.sh status` → `streaming`, лаг 0.

### Шаг 8. Лидерство и DNS

Переключатель лидера — только эти скрипты (`infra/failover/README.md`), с вашим словом подтверждения:

```bash
infra/failover/switch-to-vm.sh check            # всё, что должно выполняться; ничего не меняет
infra/failover/switch-to-vm.sh switch --accept-no-leader-backup     # слово SWITCH-TO-VM вводите вы; до записи DNS все ошибки откатываются сами
infra/failover/switch-to-pi.sh check && infra/failover/switch-to-pi.sh switch    # обратно на дом (слово SWITCH-TO-PI)
```
Руками, если скрипт недоступен, порядок один: **1) остановить старого лидера, 2) повысить базу нового, 3) записать новый срок, 4) запустить стек, 5) DNS последним**:
```bash
ssh pi@192.168.50.11 'cd ~/pipe-dns && ./flip.sh <pi|vm> --epoch <N> --test --apply'      # репетиция на flip-test: боевые имена не трогает
ssh pi@192.168.50.11 'cd ~/pipe-dns && WAIT_SECS=600 ./flip.sh <pi|vm> --epoch <N> --apply'
curl -sI https://api.bridge.ntlstl.dev/api/v1/health/leader | grep -i -E '^(HTTP|x-pipe-site)'
```
`N` — выше любой эпохи из записи и из `site_leader` (записать: `UPDATE site_leader SET epoch=<N>, site='<site>', "updatedAt"=now() WHERE id=1;`). `flip.sh` отказывает, если эпоха не выше (`--force` — только в аварии). Реальный пример эпох: 2026-12-04 `epoch=2;site=vm`, 2026-12-11 `epoch=4;site=pi`.

### Шаг 9. Воркеры вне Pi

- **VM**: `pipe-worker-vm` — шаг 7.3 (ограничен: 512 МБ, сеть закрыта от хоста и туннеля; лёгкие задачи).
- **Mac с Fusion 360** (`worker/README.md` → «macOS + Fusion 360», `worker/fusion-addin/README.md`). Воркер выполняет произвольные команды от имени пользователя macOS — **только отдельная учётка без прав администратора** (`pipeworker`), и Fusion, и воркер — в ней:
  ```bash
  # от администратора: учётка и каталог (пароль придумайте сами, не ставьте тот, что был раньше)
  sudo sysadminctl -addUser pipeworker -fullName "Pipe Worker (Fusion)" -password '<новый пароль>' -home /Users/pipeworker -admin OFF
  sudo createhomedir -c -u pipeworker
  # войти в pipeworker (быстрое переключение пользователей), поставить Autodesk Fusion 360, войти в Autodesk, ОДИН раз запустить Fusion
  # затем в pipeworker:
  git clone https://github.com/bmazurme/pipe.git ~/pipe && cd ~/pipe && npm install
  npm run build --workspace=packages/protocol && npm run build --workspace=worker
  mkdir -p ~/.npm-global && npm config set prefix ~/.npm-global && npm install -g @anthropic-ai/claude-code    # путь ~/.npm-global/bin добавьте в PATH
  worker/fusion-addin/install.sh          # положит add-in PipeFusion; в Fusion: Shift+S → Add-Ins → PipeFusion → Run on Startup → Run
  node worker/dist/fusion/fusionctl.js health      # JSON с версией Fusion
  # bridge → Worker → Добавить (имя mac-fusion) → код brn_… →
  cd ~/pipe/worker && BRIDGE_API_URL=https://api.bridge.ntlstl.dev node dist/enrollCli.js brn_…
  cp macos/com.pipe.worker.plist.example ~/Library/LaunchAgents/com.pipe.worker.plist     # поправить пути, node, BRIDGE_API_URL
  launchctl load ~/Library/LaunchAgents/com.pipe.worker.plist; tail -f ~/Library/Logs/pipe-worker.log
  ```
  В настройках воркера включите «Fusion 360 на этом компьютере». Чат с Fusion: страница Chat → новая беседа → модель Claude → галочка «Fusion 360» (нужен воркер версии ≥ 0.4.0). **ПРОВЕРИТЬ:** `SETUP-MAC-FUSION.md` в корне — локальный черновик, не часть репозитория.

**Проверка всего:** `infra/recovery/verify.sh` — без BAD.

---

## Г. Аварии: признаки → команды → проверка → откат

Общее: сначала `infra/recovery/verify.sh`; решения, меняющие лидера, принимает человек (слово подтверждения); сообщения сторожа в Telegram/ntfy после слияния PR с исправлениями учений содержат блок «ЧТО СДЕЛАТЬ» (предложение, снятие, старт, успех, сбой).

### Г.1. Упала VM (она лидер) → лидирует дом

**Признаки.** Telegram/ntfy: «Лидер — облачная VM … не отвечает» (blue, после 3 минут), внешняя проба GitHub открывает issue `outage`, `verify.sh`: `публичное имя` BAD/UNK, `VM: ssh` UNK.

**Автоматически (ступень B).** Сторож на blue сам предлагает: «Предлагаю переключить лидера на дом (эпоха N)» — **ответьте боту `PROMOTE-PI`** (личный чат) **или** комментарием `PROMOTE-PI` от `OWNER_GITHUB` в issue из `CONFIRM_URL`. Ответ считается только если отправлен **после** предложения. Предложение действует 60 минут; не хотите переключаться — ничего не отвечайте.
**Ограничения, найденные на учениях:** под systemd у сторожа нет `HOME`, и `promote-pi.sh` падал на `HOME: unbound variable` — в `main` до исправления запускайте вручную (ниже); повтор после отказа проверок раз в 5 минут; шаг «снять метку `leader-site`» отсутствовал в `promote-pi-red.sh`. Все три исправляются отдельным PR («выводы учений 2026-12-11») — **ПРОВЕРИТЬ**, влит ли он (`git log --oneline origin/main -- infra/failover/promote-pi.sh`); если да, обходные шаги не нужны.

**Вручную, с blue** (`SECRETS_FROM=white` берёт секреты с white, ключ age не нужен):
```bash
ssh pi@192.168.50.13
sudo env HOME=/root SECRETS_FROM=white /usr/local/lib/pipe-monitor/promote-pi.sh --dry-run        # все проверки, ничего не меняет
sudo env HOME=/root SECRETS_FROM=white /usr/local/lib/pipe-monitor/promote-pi.sh                  # спросит слово PROMOTE-PI
#   уже подтвердили в Telegram, а сторож не смог: добавьте PROMOTE_CONFIRMED=PROMOTE-PI PROMOTE_CONFIRMED_BY="<кто и когда>"
```
**Вручную, с Mac** (с ключом age; секреты расшифровываются на red вашим ключом):
```bash
AGE_IDENTITY=~/Documents/pipe-backup-key.txt infra/failover/promote-pi.sh --dry-run
AGE_IDENTITY=~/Documents/pipe-backup-key.txt infra/failover/promote-pi.sh
```
Что делает (в таком порядке): отказывается, пока VM отвечает **хотя бы по одному** из трёх путей (публичное имя `X-Pipe-Site: vm`, рукопожатие WireGuard моложе 180 с, ssh-сервер) → отказывается при реплике старше 15 минут (`ACCEPT_RPO_LOSS=yes` — осознанно) → новая эпоха = максимум из всех увиденных + 1 → пытается остановить backend VM по ssh → секреты на red → на red `promote-pi-red.sh`: повышает реплику, пишет `site_leader`, пароль роли, метки `bridge-primary`/`failover=active` на red, файлы в Garage, разворачивает стек, ждёт `/health/leader` 200 → **DNS последним** (`flip.sh pi --epoch N --apply`, ожидание 600 с).

**Если остановилось на «refusing to deploy … leader-site»**: на узле white осталась метка. Снять и повторить (повторный запуск безопасен, продолжит с места остановки, эпоха вырастет ещё на 1):
```bash
ssh pi@192.168.50.13 'for n in $(docker node ls -q); do docker node inspect $n --format "{{.Description.Hostname}} {{index .Spec.Labels \"leader-site\"}}"; done'
ssh pi@192.168.50.13 'docker node update --label-rm leader-site ubuntu-white'
```
**Проверка:** `curl -sI https://api.bridge.ntlstl.dev/api/v1/health/leader` → 200 и `X-Pipe-Site: pi` (после DNS — до 10 минут); `infra/recovery/verify.sh`; в Dashboard плитка лидера «Дом».
**Откат.** После записи DNS автоматического отката нет: дорога назад — Г.2. Остановились **до** повышения базы на red (отказали проверки, `--dry-run`) — ничего менять не надо. Остановили backend VM по ошибке, а базу на red ещё не повышали — верните `docker service scale bridge_backend=1` на VM; если базу на red уже повысили — backend VM **не** поднимать.
**После.** VM **не запускать**. Когда она вернётся — Г.2.

### Г.2. Вернуться на VM (после аварии или планово)

Порядок и слова подтверждения (`infra/failover/README.md`, `docs/failover-drill.md`):
```bash
# 1) VM выключена/без backend (docker service scale bridge_backend=0), её старая база сохраняется: контейнер переименован, том остаётся
infra/failover/failback-vm.sh --dry-run && infra/failover/failback-vm.sh      # слово FAILBACK-VM; VM становится РЕПЛИКОЙ дома, дом продолжает лидировать
# 2) свежая копия и переключение лидера на VM
infra/failover/switch-to-vm.sh check
infra/failover/switch-to-vm.sh switch --accept-no-leader-backup               # слово SWITCH-TO-VM; точка невозврата — запись DNS (шаг 5)
infra/failover/switch-to-vm.sh abort                                          # откат полусделанного, пока запись ещё называет дом
```
Для планового переключения с VM на дом (VM жива): `infra/failover/switch-to-pi.sh check && infra/failover/switch-to-pi.sh switch` (слово `SWITCH-TO-PI`; белая база сохраняется как `ntlstl-db_prev_*` 7 дней).
**Проверка:** `verify.sh` без BAD; `curl -sI …/health/leader` показывает нужный `X-Pipe-Site`.

### Г.3. Упал white (домашний лидер) → red (`infra/failover/README.md`, `infra/standby/README.md`)

**Признаки.** «Основная плата … не отвечает» (blue, 3 минуты). **Сначала убедитесь, что white действительно мертва** (питание, сеть, NVMe): скрипт откажется, пока она отвечает на ping/ssh.
```bash
AGE_IDENTITY=~/Documents/pipe-backup-key.txt infra/failover/failover.sh --dry-run
AGE_IDENTITY=~/Documents/pipe-backup-key.txt infra/failover/failover.sh        # слово FAILOVER
```
Делает: повышает реплику на red, восстанавливает файлы, ставит метки (`bridge-primary`+`failover=active` на red; `deploy.sh` и автодеплой других плат отказываются стартовать — старая белая база не оживёт), разворачивает стек на red, ждёт здоровый API, пишет в Telegram. Если стоит VIP (`infra/vip`) — адрес сам уходит на red, шаг роутера не нужен; иначе роутер: 80/443 → 192.168.50.12. Caddy заново получает сертификаты (1–2 минуты).
**Теряется:** записи, не дошедшие до реплики (секунды), файлы после последней копии (≤ 1 суток; при `STORAGE_DRIVER=s3` — нет), задачи воркера «в полёте».
**Белая вернулась:** стек не запускать. Дом остаётся на red, white становится его репликой: `infra/failover/failback.sh --dry-run && infra/failover/failback.sh` (слово FAILBACK). Вернуть white основной — `infra/failover/switchback.sh` (слово SWITCHBACK; простой несколько минут).
**Проверка:** `infra/standby/status.sh` (streaming), `verify.sh`.

### Г.4. Потеря платы (любой)

| Плата | Что теряется | Действия |
|---|---|---|
| **white** | домашний лидер, `~/.pipe`, REG.API-креды, Garage-узел, дамп 03:00 | Г.3; затем новую white: шаги 1–2 (`docker swarm join` как manager), `~/.pipe/bridge.env` расшифровать из `bridge.env.age` (`age -d -i <ключ>`), `~/pipe-dns` + `~/.pipe-secrets/regru` из Mac, `infra/backup/install.sh`, автодеплой, `cluster.sh` (замена узла Garage) |
| **red** | реплики, копии бэкапов, зеркало, VIP | дом лидирует с white — работает; вернуть: шаги 1–2, `infra/standby/setup-standby.sh`, `cloud-pg.sh replica`, `install-pull.sh`/`install-mirror.sh`/`install-uploads.sh`, `prepare-red.sh`, `vip/install.sh`; **проверить NAS**: бэкапы тянутся с red — пока red нет, свежих копий на NAS нет |
| **blue** | сторож лидера, агенты роутера/ИБП, NUT master | работа не останавливается, но **никто не смотрит за лидером**: шаги 1–2, `infra/monitor/install.sh --watch-primary --offer-promote`, `router`, `ups` (USB-кабель ИБП) |
| **green** | `vpn-client` и воркер | `deploy-worker.sh --none ghcr stable` с white (placement `ubuntu-green`; другая плата — `WORKER_NODE_HOSTNAME=<имя>`), воркер — из интерфейса |

Общее: потеряны два менеджера из трёх — Swarm не принимает изменений. Если на живой плате кворума нет: `docker swarm init --force-new-cluster --advertise-addr <адрес>` на **одной** живой (это перезаписывает состав Swarm; остальные плат заново `docker swarm leave --force` + `join`). **ПРОВЕРИТЬ** на тренировочной плате до того, как понадобится.
Замена узла Garage: `node.sh`, `docker exec garage /garage node connect …`, `layout assign --replace <старый id>`, `apply` (`infra/garage/README.md`).

### Г.5. Потеря или порча базы (восстановление из бэкапа)

Репликация копирует и ошибки (удалённая таблица пропадает и там): при «случайно удалили» нужен **бэкап**, а не реплика.
```bash
# найти свежий проверенный дамп (какой считать главным — зависит от лидера: VM лидирует → /srv/backups-vm на red; дом → /srv/backups на white или red)
ssh pi@192.168.50.12 'sudo ls -l /srv/backups/latest /srv/backups-vm/latest; sudo cat /srv/backups/last-success /srv/backups-vm/last-success'
# проверка «дамп реально восстанавливается» — с Mac, где ключ:
AGE_IDENTITY=~/Documents/pipe-backup-key.txt infra/backup/verify-from-workstation.sh            # [хост]; бэкап notes/places с NAS: infra/vmbackup/verify-from-workstation.sh
# восстановление в новую базу (стек остановлен: docker service scale bridge_backend=0)
ssh pi@192.168.50.12 'sudo cat /srv/backups/latest/db.dump.age' > db.dump.age     # дамп читается только root; зашифрован, на Mac его можно хранить
age -d -i ~/Documents/pipe-backup-key.txt db.dump.age > db.dump
pg_restore --no-owner --clean --if-exists -d "$NEW_DATABASE_URL" db.dump
```
После восстановления: `site_leader` в базе возьмёт срок дампа — сверьте с записью `_leader` (эпоха базы **не меньше** записи, иначе площадка замрёт как «заменённая»): `docker exec <postgres> psql -U bridge -d ntlstl-db -c "select epoch, site from site_leader"`; при необходимости `UPDATE site_leader SET epoch=<N>, site='<site>' WHERE id=1;` и/или `flip.sh`. Перезапустить backend, проверить `/health`, зайти. Файлы пользователей — из Garage `bridge-uploads` или `/srv/uploads-mirror/current` (`infra/backup/README.md`).
Notes и places (на VM; бэкапы только на NAS): `age -d -i key.txt notes-db.dump.age | docker exec -i <postgres> pg_restore -U postgres -d notes-db --clean --if-exists`; файлы — `files.tar.age` в том minio; образы — `age -d … | gunzip | docker load` (`infra/vmbackup/README.md`).
Месячное учение восстановления (Mac) подтверждает, что этот путь работает: плитка «Бэкапы» показывает «восстановление проверено N дней назад».

### Г.6. Сломался канал VPN / не ходит Telegram из дома

**Признаки.** `notify-telegram` пишет «not delivered», на плитке «Каналы связи» красные ячейки, воркеры «не берут задач, пока туннель лежит». Домашний `vpn-client` перестал давать Telegram 2026-12-10/11 из-за брошенного сервера.
1. **Единственное место правки — страница VPN в bridge** (`https://bridge.ntlstl.dev/vpn`): добавить рабочую ссылку/подписку, пометить «Активно»; запасные — «Резерв». Через 1–2 минуты `vpn-sync` сам переведёт `vpn-client` каждого стека; воркеры берут пул с настройками, backend — из базы.
2. Проверить: `ssh pi@192.168.50.13 'sudo /usr/local/lib/pipe-vpn-sync/vpn-sync.sh --dry-run'` (`up to date`); `sudo systemctl start pipe-vpn-sync.service` — не ждать минуту; `journalctl -u pipe-vpn-sync -n 20`.
3. Bridge недоступен (лидера нет) — `vpn-client` держит последний конфиг; новый руками **только в аварии**: файл со ссылками → `infra/bridge-pi/vless-to-xray.sh <файл>` на white → `cd ~/bridge-pi && ./deploy-worker.sh --none ghcr stable`; когда bridge вернётся, `vpn-sync` приведёт к странице.
4. **ПРОВЕРИТЬ:** на странице сейчас одна активная ссылка (PaperVPN), резервные (`gru`, «Резерв» через VM) `vpn-client` **не получает** — только активные (резерв берётся, когда активных нет). Две активные = пул с пробой раз в минуту.
5. Сообщения, когда Telegram недоступен: запасной путь — через bridge (пока он жив) и **ntfy** (не зависит ни от VPN, ни от VM).

### Г.7. Смена ключа или секрета

`docs/key-rotation.md` — календарь и пошаговые инструкции (JWT раз в год — все сессии слетят; `CREDENTIALS_ENC_KEY` — ротация без потери данных через `…_V2`, `…_CURRENT`, `node dist/reencrypt-cli.js`; токен Telegram — BotFather **и** настройки; пароль Postgres — база, стек и реплика сразу; age — две проверенные копии).
После **любой** смены в `bridge.env`: `./deploy.sh ghcr stable` на плате лидера → `infra/failover/prepare-red.sh` (иначе red получит старые секреты) → `AGE_IDENTITY=… infra/failover/prepare-red.sh --verify`. Смена пароля репликации — перезапустить `setup-primary.sh` и пересоздать реплику.
Ключ «только для плат» скомпрометирован: отозвать в UI, создать новый, `sudo nano /etc/pipe-boardagent.env` на **каждой** плате (и на VM для `cloudagent`/`vm-autodeploy`; контейнер NAS: `PI_KEY_SOURCE=pi@192.168.50.11 infra/nas/install.sh setkey`).

### Г.8. Сертификаты и DNS

- **Дом**: Caddy обновляет сам; для этого 80/443 должны доходить до платы (router → VIP/плата). Не получилось — `docker service logs bridge_caddy --tail 50` на лидере.
- **VM**: сертификат на bridge-имена выпускается на white (DNS-01) и **копируется на VM руками**: `infra/bridge-cloud/certs.sh status` (выход 1 при < 21 дня), `certs.sh issue` → `certs.sh push` (certbot на white продлевает сам; копия — нет).
- **reg.ru недоступен / нет доступа к REG.API:** переключатель лидера не выполнит запись — правьте записи в панели reg.ru вручную **в том же порядке**: сначала `_leader` TXT, потом A-записи `bridge`/`api.bridge`; эпоха должна быть выше. REG.API отвечает только с 89.207.218.46 (для Mac — туннель `ssh -D 18080 pi@192.168.50.11`, `ALL_PROXY=socks5h://127.0.0.1:18080`).
- Резолверы держат старый адрес до 10 минут; `curl --resolve api.bridge.ntlstl.dev:443:<IP> https://api.bridge.ntlstl.dev/api/v1/health/leader` проверяет нужную площадку мимо кэша.

### Г.9. Потеря NAS / перезагрузка NAS

Бэкапы на NAS — четвёртая копия (и **единственная** для notes/places). После перезагрузки ключ ssh слетает (корневая ФС — RAM): `infra/nas/install.sh restore-ssh` (спросит пароль NAS один раз); ежедневные pull от этого не зависят — контейнер перезапускается сам. NAS потерян — заменить диск (RAID 1), `infra/nas/install.sh build && keygen && once && start`, `keygen-vm` + `addkey` на VM.

### Г.10. Telegram молчит, а авария есть

Порядок каналов: Telegram напрямую → через bridge → **ntfy** (приложение на телефоне) → issue `outage` на GitHub → сторож VM (`ntfy`). Если приходит только ntfy — смотрите Г.6. Подтверждение `PROMOTE-PI` при мёртвом Telegram — **комментарием на GitHub** в issue из `CONFIRM_URL`.

### Г.11. Воркер Mac с Fusion не работает

`launchctl list | grep com.pipe.worker`; `tail ~/Library/Logs/pipe-worker.log` (в сессии `pipeworker`); `node ~/pipe/worker/dist/fusion/fusionctl.js health` — нет ответа: в Fusion add-in PipeFusion не запущен (Shift+S → Add-Ins → Run) или Fusion закрыт; сессия `pipeworker` должна быть залогинена (экран может быть заблокирован). Токен add-in — в `~/.pipe-fusion/config.json`; путь меняет `PIPE_FUSION_CONFIG` (одинаково для add-in и воркера).

---

## Д. Что показали учения 2026-12-11 (VM → дом, 11:44–11:58 UTC)

| Что случилось | Причина | Что делать |
|---|---|---|
| Предложение переключиться не пришло само; сторож трижды «отказал» без объяснения | `promote-pi.sh` под systemd без `HOME` падает на `set -u`; причины отказов не писались в журнал | запускать с `HOME=/root`; исправляется отдельным PR (см. Г.1) |
| После моего ответа «PROMOTE-PI» сторож написал «остановилось (код 1)» | то же | Г.1 «Вручную, с blue» |
| `promote-pi-red.sh` повысил базу, но стек не развернулся: «the site «vm» leads (node label leader-site)» | метка `leader-site=vm` на узле white не снималась при переключении на дом | снять `docker node update --label-rm leader-site ubuntu-white` и перезапустить `promote-pi.sh` (эпоха выросла 3 → 4, это нормально) |
| повтор проверок после отказа раз в 5 минут | `REFUSED_RECHECK=300` | в PR с исправлениями — 60 с |
| время простоя 14 минут при двух с половиной минутах самого переключения | ожидание отказов, ответ владельца, баг с HOME | регламент целиком — раздел Е |
| сообщения в Telegram не говорили, что делать | тексты без инструкций | в PR с исправлениями — блок «ЧТО СДЕЛАТЬ» в каждом (предложение, снятие, старт, успех, сбой) |
| после переключения на red остался расшифрованный `~/.pipe/bridge.env` | так устроен перенос секретов: red должна развернуть стек | `verify.sh` покажет; когда red перестанет быть основной — `shred -u ~/.pipe/bridge.env` (зашифрованная копия остаётся) |
| `vpn-client` на green держал брошенный сервер | ссылка когда-то была вставлена руками | теперь — `infra/vpn-sync`, правка только на странице VPN |

## Е. Шпаргалка: первые 10 минут аварии

1. **Минута 0–1.** `infra/recovery/verify.sh --brief` (и `SKIP_VM=1`, если VM молчит). Что видно: кто лидер, жив ли `/health/leader`, quorum Swarm.
2. **Минута 1–2.** Это падение **VM** (лидер VM, публичное имя не отвечает)? → ждите «Предлагаю переключить…» в Telegram/ntfy (≈ 3 минуты после начала) и ответьте `PROMOTE-PI`; не пришло за 6 минут — Г.1 «Вручную».
3. Это падение **white** (лидер дом, `bridge-primary` на white)? → убедитесь, что она мертва, и `failover.sh` (Г.3). Кворум Swarm потерян — Г.4.
4. **Чего не делать:** не запускать стек VM и не поднимать backend там, где лидер другой; не писать DNS без эпохи выше; не править `~/.pipe/bridge.env` «на глаз»; не повторять ssh на VM в цикле.
5. **Минута 3–10.** После переключения: `curl -sI https://api.bridge.ntlstl.dev/api/v1/health/leader`; Dashboard; `verify.sh`; сообщение «Дом стал лидером» и три пункта «ЧТО СДЕЛАТЬ».
6. Убрать за собой: `iptables` и прочие временные правила (если делали), метки Swarm (`leader-site` и `failover` не должны быть вместе, пока лидирует дом, и не должны быть на разных узлах; при лидере VM на одном узле — норма, см. §А.1), расшифрованные секреты на запасной плате.
7. Записать в `docs/incidents/` (шаблон `TEMPLATE.md`): что сломалось, что сделали руками, сколько простоя.

## Ж. Расхождения README и реальности, которые нужно проверить («ПРОВЕРИТЬ»)

1. `infra/pi/README.md` — состояние от 2026-10-12, адреса плат 192.168.50.3/.89/.117/.240; боевые — .11–.14; `infra/bridge-pi/README.md` начинается с «Temporary primary site while Selectel is on hold».
2. Метки узлов `pi=true`, `role=…` есть на живых платах, но ни один скрипт репозитория их не ставит (шаг 2 выше — по живому состоянию).
3. `infra/dns/README.md`: «Nothing here copies [the REG.API password] to white: that is the owner's decision» и «There is no promote script yet» — на деле креды лежат на white (`~/.pipe-secrets/regru`), а `promote-pi.sh`/`switch-to-*.sh` есть; `docs/failover-drill.md` тоже говорит, что `promote` между площадками не построен.
4. `infra/failover/README.md` описывает расшифрованные секреты как попадающие на red «прямо на диск» только при failover; после учений расшифрованный `bridge.env` остаётся на red — зачистка не автоматизирована.
5. `infra/bridge-cloud/README.md`: сертификат до 2027-03-03 — на VM; публичное имя сейчас обслуживает домашний Caddy (до 2027-01-11), копия VM остаётся для обратного переключения.
6. Домашний `vpn-client` получает только **активные** ссылки страницы VPN, а не резервные (воркеры резервные держат холодным запасом).
7. `infra/yc-relay`: выходы релея на VM по-прежнему делаются руками (`make-config.sh`); автоматическое следование за страницей VPN — отдельная работа.
8. `infra/recovery/verify.sh` не проверяет: статус воркеров в bridge (нужен ключ владельца — смотрите страницу Worker), NAS (плитка «Бэкапы»), доставку Telegram (проверка отправляет сообщение), Garage-кворум; **ПРОВЕРИТЬ вручную** разделом В.5.
9. В `infra/boardagent/manifest.txt` нет `infra/recovery/*` намеренно (скрипт запускается с рабочей станции).
10. `Swarm --force-new-cluster` (Г.4) не отрепетирован на живых платах; keepalived/VIP на white показывает адрес на red, пока Caddy там — это нормально, но в README не сказано.
