# worker

Отдельный сервис, устанавливается на сервере с Ubuntu, и опрашивает bridge
на предмет работы по двум независимым каналам:

- **Задачи** (раздел **Worker** в bridge): скачивает обезличенную посылку,
  прогоняет её через выбранную модель (Claude, GPT, DeepSeek, Qwen) и
  отправляет результат — статус и логи — обратно в bridge.
- **Чат** (раздел **Chat** в bridge, на [`@gravity-ui/aikit`](https://gravity-ui.com/ru/libraries/aikit)):
  обычный диалог с той же пятёркой моделей напрямую, без посылки и без
  редактирования файлов — отдельный, более простой путь выполнения (один
  HTTP-запрос на реплику, без цикла вызова инструментов).

Оба канала опрашиваются одним и тем же процессом/systemd-юнитом — это не
два отдельных сервиса.

## Идея

- bridge хранит только "посылки" (zip + манифест) — те же, что использует
  `sync-cli` и модуль Subscription в `reports`. Worker никогда не видит
  де-анонимизированный код: как и `sync-cli agent-runner`, он работает
  только с уже подставленными плейсхолдерами, ничего не расшифровывая
  словарём обратно.
- Зашифрованные посылки (`.enc`) worker не обрабатывает вообще — приватный
  ключ для расшифровки принадлежит только владельцу аккаунта bridge и
  сознательно не передаётся общему серверному процессу. В bridge UI такие
  посылки просто не предлагаются к выбору.
- Для задач Sonnet/Opus/Haiku выполняются через уже установленный CLI `claude`
  (Claude Code) — так же, как это делает `sync-cli agent-runner`.
  GPT/DeepSeek/Qwen выполняются через собственный минимальный цикл вызова
  инструментов (`read_file`/`list_files`/`replace_in_file`/`write_file`) поверх их
  OpenAI-совместимого Chat Completions API — никакого дополнительного
  Python-тулчейна на сервере не требуется, только Node.
- Для чата: Sonnet/Opus/Haiku идут через тот же залогиненный `claude` CLI, что и
  задачи (одна реплика — один запуск `claude -p` во временной пустой
  директории, без файлов и без инструментов; вся история реплики передаётся
  целиком в самом промпте, так как CLI не хранит сессию между отдельными
  запусками) — отдельный `ANTHROPIC_API_KEY` для чата не нужен.
  GPT/DeepSeek/Qwen используют ровно ту же настройку
  (`OPENAI_API_KEY`/`DEEPSEEK_API_KEY`/`QWEN_API_KEY` и т.д.), что и задачи.

## Требования

- Ubuntu-сервер (или любой Linux) с Node.js ≥22.
- Для Sonnet/Opus/Haiku: установленный и залогиненный `claude` CLI
  (`npm install -g @anthropic-ai/claude-code`, затем `claude login`), под
  тем же пользователем ОС, от которого будет запущен worker.
- Для DeepSeek/Qwen: API-ключ соответствующего провайдера. Для GPT ключ не нужен: он идёт через Codex на подписке ChatGPT (вход `auth.json` загружается на странице Worker; нужен VPN у воркера).
- Для Codex: `codex` CLI (`npm install -g @openai/codex@0.175.0` — версия из
  `CODEX_CLI_VERSION`, как в `worker/Dockerfile`; вне образа он должен быть в
  `PATH`, иначе задачи и чаты Codex падают). Вход ChatGPT загружается на
  странице Worker в bridge, а не на воркере. Нужен воркер ≥ 0.3.0 — более
  старым Codex не выдаётся.
- Персональный API-ключ bridge (Профиль → API-ключи в bridge UI) — тот же
  механизм, что уже используют `sync-cli` и `reports`.

### Codex

- Вход ChatGPT (`auth.json` от `codex login`) отдаётся в аренду одному запуску
  за раз: CLI обновляет его, а refresh-токен одноразовый, поэтому два запуска
  не делят одну копию. После запуска воркер возвращает обновлённый вход в
  bridge (release) — при любом исходе запуска.
- CLI видит только свой временный `CODEX_HOME` с арендованным `auth.json` и
  env по белому списку (`PATH`, `HOME`, `LANG`, `TMPDIR`, `TERM`, `USER`,
  `SHELL`, `*_PROXY`, `LC_*`, `XDG_*`); `BRIDGE_API_KEY`, ключи провайдеров
  (`OPENAI_*`, `DEEPSEEK_*`, `QWEN_*`) и `*_FILE` не передаются. С
  `WORKER_RUN_AS` каталог доступен группе на запись, чтобы CLI мог обновить вход.
- OpenAI не обслуживает запросы из России: CLI ходит через прокси VPN воркера
  (`HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`), если он задан.
- Песочница: задача — `--sandbox danger-full-access` (изоляция — контейнер и
  пользователь задачи), чат — `read-only`.
- Подробности на стороне bridge: [docs/components.md](../docs/components.md)
  (раздел «Codex»).

## Установка

```bash
git clone <этот репозиторий> /opt/pipe-worker-src
cd /opt/pipe-worker-src && npm install
npm run build --workspace=packages/protocol
npm run build --workspace=worker
```

`worker` — настоящий root npm workspace member (см. CLAUDE.md, «Repository
layout & install model»), один `npm install` в корне репозитория ставит
зависимости и для `worker`, и для `packages/protocol`, и для `sync`/`harness`
разом. Сборка всё равно остаётся двумя отдельными шагами — у `tsc -b` нет
автоматического порядка между воркспейсами, `packages/protocol` нужно
собрать (`npm run build --workspace=packages/protocol`) до сборки `worker`,
чтобы его `dist/` уже существовал.

## Подключение через интерфейс (рекомендуется)

Worker добавляется на странице **Worker → Worker'ы → Добавить** — **ни одного секрета в переменных среды**:

1. На странице вводится имя (и при желании ограничения: модели, таймаут, прокси) — bridge создаёт worker и показывает
   **одноразовый код** `brn_…` (действует 30 минут, один раз).
2. Запустите процесс только с адресом bridge и подключите его кодом:
   ```bash
   docker run -d --name pipe-worker -v pipe-worker-state:/app/.worker-state -e BRIDGE_API_URL=https://bridge.example.com ghcr.io/<owner>/pipe-worker:stable
   docker exec -i pipe-worker node dist/enrollCli.js -        # затем вставьте код и Ctrl-D (или: ... enrollCli.js brn_…)
   ```
   Можно и так: `-e WORKER_ENROLL_CODE=brn_…` при запуске — код обменивается один раз, дальше он не нужен.
3. В ответ worker получает **собственный ключ** (`brw_…`), он пишется в каталог состояния (`WORKER_STATE_DIR`, том, права `0600`)
   и больше нигде не хранится. Этим ключом worker может вызывать **только свои маршруты** (взять задачу, отчитаться о ней,
   получить свои настройки): ни Storage, ни ключи, ни остальной API ему недоступны.
4. Всё остальное настраивается на странице и применяется **за один интервал опроса, без перезапуска**: пауза, модели, интервал опроса,
   таймаут задачи, прокси к провайдерам, участие в чате. Токены Claude и API-ключи GPT/DeepSeek/Qwen хранятся в bridge
   (зашифрованно, вкладка «Ключи») и выдаются worker'у вместе с задачей — на сервере worker'а их нет. Как токен Claude помечается отвергнутым, пропускается и снимается с пометки — в `docs/components.md` (раздел worker).
5. **Удаление** на странице отзывает ключ сразу: выполнявшаяся задача помечается неуспешной, закреплённые за worker'ом задачи
   становятся доступны любому свободному. Процесс сам замечает отзыв, стирает ключ и ждёт нового подключения.

Задача уходит **любому свободному worker'у** (кто первым опросит bridge и подходит по модели) или, если выбрать на странице,
**конкретному**. Worker берёт по одной задаче; приостановленный worker не получает ничего.

Один код — один процесс: у одного ключа не должно быть двух копий. Подключить заново (потерян том, скомпрометирован ключ) —
«Подключить заново» на странице: новый код, прежний ключ перестаёт действовать.

`enrollCli.js` читает код из аргумента, из stdin (`-`, чтобы код не попал ни в `ps`, ни в историю команд) или из `WORKER_ENROLL_CODE`.

### Старый способ: ключ в переменной среды

Пока `BRIDGE_API_KEY` задан, worker работает как раньше — с персональным API-ключом, настройками из переменных среды и без
привязки задач к нему (он не берёт закреплённые за кем-то задачи). Такие worker'ы показываются на странице с пометкой
«переменные среды»; чтобы перевести — уберите `BRIDGE_API_KEY` и подключите кодом, как выше.

## Настройка

Все настройки *процесса* — через переменные окружения (для worker'а, добавленного через интерфейс, нужен только `BRIDGE_API_URL`):

| Переменная | Обязательна | Описание |
|---|---|---|
| `BRIDGE_API_URL` | да | URL bridge backend, например `https://bridge.example.com` |
| `WORKER_STATE_DIR` | нет (по умолчанию `./.worker-state`, в Docker `/app/.worker-state`) | где подключённый worker хранит свой ключ. Должен переживать перезапуск (том) |
| `WORKER_RUN_AS` | в образе Docker — `pipe-runner` (включено); пустое значение выключает; вне Docker — нет | ОС-пользователь, от имени которого запускается `claude` CLI: `sudo -n -E -u $WORKER_RUN_AS claude …` (в образе — через `setpriv`, см. «Жёсткий контейнер»). Задача — произвольный код, и без этого он читает ключ worker'а и VPN-конфиг из `WORKER_STATE_DIR`. При старте worker проверяет ту же команду, что запускает задача, — `sudo -n -E -u … claude --version` (правило sudoers разрешает только её) — и не стартует, если не получилось. См. «Два пользователя ОС» |
| `WORKER_VERIFY` | включено; `off`/`0`/`false` выключает | A3: после модели и до отправки результата worker сам запускает `node scripts/verify-changed.mjs` из снимка (только если в посылке есть `.pipe-baseline.json` и сам скрипт — это запуски Improve на репозитории проекта) и кладёт вердикт в результат (`.pipe-verify.json`: `passed` / `failed` / `unverified`). См. «Проверка результата перед PR» |
| `WORKER_VERIFY_TIMEOUT_SEC` | `1500` | Сколько секунд может идти эта проверка (установка зависимостей, lint, типы, тесты затронутых пакетов). Не уложилась — вердикт `unverified`, задача не падает |
| `WORKER_ENROLL_CODE` | нет | одноразовый код со страницы Worker: при старте, если ключа ещё нет, обменивается на ключ. Допускает `WORKER_ENROLL_CODE_FILE` |
| `BRIDGE_API_KEY` | нет (устарело) | персональный API-ключ bridge (`brk_...`) — прежний способ; пока задан, он главнее подключения кодом |
| `POLL_INTERVAL_SEC` | нет (по умолчанию `10`) | интервал опроса bridge на новые задачи |
| `WORKER_WORK_DIR` | нет (по умолчанию `./.worker-work`) | где создаются временные рабочие директории для задач |
| `WORKER_NAME` | нет (по умолчанию hostname) | как этот процесс будет подписываться в списке задач bridge |
| `WORKER_JOB_TIMEOUT_SEC` | нет (по умолчанию `1800`, 30 минут) | максимальное время выполнения задачи через `claude` CLI. По истечении процессу отправляется `SIGTERM`, через 5 секунд — `SIGKILL`, задача помечается как failed с ошибкой `timed out`. Должно быть положительным числом, иначе worker не стартует |
| `WORKER_IDLE_TIMEOUT_SEC` | нет (по умолчанию `900`, 15 минут; `0` — выключено) | сколько `claude` CLI может ничего не печатать, прежде чем его убьют как зависший (та же лестница `SIGTERM` → `SIGKILL`); задача падает с ошибкой `printed nothing for Ns and was killed (stalled)`, а не `timed out` |
| `WORKER_CHAT_TIMEOUT_SEC` | нет (по умолчанию `600`, 10 минут) | максимальное время одной реплики чата с Claude (sonnet/opus/haiku через `claude` CLI): по истечении worker останавливает CLI, и ответ завершается ошибкой «Модель не ответила за N мин». На чат с gpt/deepseek/qwen не действует. Должно быть положительным числом, иначе worker не стартует |
| `OPENAI_API_KEY` / `OPENAI_BASE_URL` / `OPENAI_MODEL` | **не используются**: GPT работает на подписке ChatGPT через Codex (вход `auth.json` со страницы Worker), а не по API-ключу | — |
| `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL` | ключ обязателен для DeepSeek (задачи и чат) | по умолчанию `https://api.deepseek.com/v1`, модель `deepseek-chat` |
| `QWEN_API_KEY` / `QWEN_BASE_URL` / `QWEN_MODEL` | ключ обязателен для Qwen (задачи и чат) | по умолчанию OpenAI-совместимый эндпоинт DashScope, модель `qwen-plus` |
| `WORKER_CHAT_TOOLS` | `read` | инструменты чата с gpt/deepseek/qwen (IMPROVEMENTS_HARNESS 5.2, A11): `read` (по умолчанию) — модель может спросить у bridge, **что сейчас сломано** (`system_status`: здоровье, дрейф плат и воркеров, упавшие запуски и задачи за сутки, тревоги из журнала), **объяснить запуск** (`explain_run`: статус, ошибка, стоимость, конец лога) и посмотреть последние запуски (`recent_runs`). Их выполняет сам bridge и только для владельца развёртывания, worker лишь пересылает вызов своим ключом — поэтому они работают и у worker'а, добавленного из UI. У worker'а с личным ключом (`BRIDGE_API_KEY`) остаются и прежние: статус worker, задачи и их лог, посылки в Storage; `write` — ещё и запуск задачи (`create_job`, не больше одной за сообщение; только для такого worker'а). `off` — выключить. Чат с Claude (sonnet/opus через CLI) инструментов не вызывает, но на вопрос «что сломалось?» / «объясни запуск N» bridge кладёт ему перед ответом тот же снимок. Другое значение — worker не стартует |
| `WORKER_PROXY_URL` | нет | HTTP-прокси для обращений к AI-провайдерам, например `http://vpn-client:1080` — **не SOCKS5**: ни claude CLI (`HTTP_PROXY`/`HTTPS_PROXY`), ни undici `ProxyAgent` (используется для OpenAI-совместимых запросов) не поддерживают SOCKS5, только HTTP-прокси (`claude` явно падает с `UnsupportedProxyProtocol`, если указать `socks5://`). Намеренно не затрагивает обращения к самому bridge (тот должен быть доступен напрямую оттуда, где запущен worker) |
| `WORKER_VPN_REQUIRED` | нет (по умолчанию включено) | при заданном VPN и упавшем туннеле worker не берёт задачи и реплики чата. `0`, `off` или `false` (без учёта регистра) отключают это — worker выходит напрямую |
| `WORKER_E2E_PROBE` | нет (по умолчанию включено) | `off` выключает ежеминутную проверку Claude/Telegram/GitHub через туннель (плитка «Каналы связи» в bridge). Другие значения не действуют |
| `WORKER_KEY_PROBE` | нет (по умолчанию включено) | `off` выключает суточную проверку сохранённых API-ключей моделей: bridge раз в сутки отдаёт воркеру ключи, которым пора, воркер шлёт каждым один запрос на один токен (тот же адрес и тот же маршрут через VPN, что у задачи) и сообщает bridge ответ провайдера: принят / не принят (401/403) / нет денег или лимита (402, 429 `insufficient_quota`) / нет ответа. Такой ключ перестаёт считаться участником пула на Dashboard. Ключ и тело ответа никуда не пишутся |
| `WORKER_VPN_FINGERPRINT` | нет (по умолчанию `firefox`) | TLS-отпечаток туннеля Xray (`firefox`, `chrome`, `safari`, `randomized`…); `link` оставляет отпечаток из самой ссылки |
| `XRAY_BIN` | нет (по умолчанию `xray` из `PATH`) | путь к бинарнику Xray для собственного VPN worker'а |
| `LOG_LEVEL` | нет (по умолчанию `info`) | уровень для структурного JSON-логгера (`pino`, см. `worker/src/logger.ts`) — `debug`/`info`/`warn`/`error`. Каждая запись по задаче/реплике чата несёт `jobId`/`chatId` в контексте, удобно фильтровать под systemd (`journalctl -u pipe-worker -o cat \| jq`) или в Swarm (`docker service logs`) |
| `PIPE_FUSION_CONFIG` | нет (по умолчанию `~/.pipe-fusion/config.json`) | только для worker'а на Mac рядом с Fusion 360: файл, из которого worker и `fusionctl` берут порт и токен add-in'а. Add-in читает ту же переменную из окружения процесса Fusion — значение должно совпадать, см. «macOS + Fusion 360» ниже |

**Требование к окружению: `bash` (или `zsh`).** Bash-инструмент Claude Code не работает на голом busybox (`node:alpine`): без оболочки каждая команда падает с «No suitable shell found», модель не может запустить линтер и тесты, и pull request из Improve доходит до CI неотформатированным и со сломанными тестами. `worker/Dockerfile` ставит `bash git ripgrep` и проверяет их при сборке; сам worker перед запуском `claude`-задания проверяет оболочку (`src/shell.ts`) и, если её нет, завершает задание с понятной ошибкой вместо выдачи непроверенного результата.

**Что задаётся на странице, а не здесь (для добавленного через интерфейс worker'а).** Интервал опроса, таймаут задачи и прокси
к провайдерам берутся из настроек worker'а в bridge и главнее `POLL_INTERVAL_SEC`, `WORKER_JOB_TIMEOUT_SEC`, `WORKER_PROXY_URL`
(прокси, не заданный на странице, остаётся из `WORKER_PROXY_URL` — так внутренний VPN-прокси стека продолжает работать). Токены Claude
и ключи `OPENAI_API_KEY`/`DEEPSEEK_API_KEY`/`QWEN_API_KEY` приходят из вкладки «Ключи» вместе с задачей; одноимённые переменные
остаются запасным вариантом для worker'а, ещё не переведённого на хранимые ключи. Из инструментов чата ему доступны только те, что обслуживает сам bridge (см. `WORKER_CHAT_TOOLS`);
(прежним инструментам, которые смотрят задачи и Storage напрямую, нужен личный ключ).

Достаточно настроить ключи только для тех моделей, которые реально
собираетесь использовать — worker стартует и без них, задача или реплика
чата с неподключённой моделью просто завершится ошибкой с понятным
сообщением вместо падения всего процесса.

Любой из пяти секретов (`BRIDGE_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`,
`OPENAI_API_KEY`, `DEEPSEEK_API_KEY`, `QWEN_API_KEY`) можно вместо значения
передать файлом — `<ИМЯ>_FILE=/путь/к/файлу` (`worker/src/secrets.ts`
читает и `.trim()`-ит его в саму переменную при старте; если задана и
переменная, и `_FILE`, переменная побеждает). Так в Swarm подключены
`docker secret` (см. `bridge/deploy/swarm/bridge-stack.yml`'s `secrets:` —
значения не передаются как обычный env сервиса и не видны в
`docker service inspect`), но это общий механизм, не завязанный на Swarm.

`WORKER_PROXY_URL` решает конкретную задачу: если worker запущен на
площадке, откуда AI-провайдеры (Anthropic, OpenAI и т.д.) недоступны
напрямую (geo-блокировка), это единственная точка выхода наружу через
VPN/прокси. Применяется только к:
- HTTP-вызовам OpenAI-совместимого API (gpt/deepseek/qwen, и задачи, и чат);
- переменным `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` в окружении дочернего
  процесса `claude` CLI (sonnet/opus/haiku, и задачи, и чат) — сам CLI закрытый,
  поэтому нет гарантии, что он их действительно учитывает: это стоит
  проверить эмпирически после разворачивания (например, по фактическому
  исходящему IP во время реального запроса).

Пример конфигурации «worker в одном Docker Swarm stack с bridge, трафик к
AI-провайдерам — через VPN на отдельном сервере» — см.
`bridge/deploy/swarm/bridge-stack.yml` (сервисы `worker`/`vpn-client`) и
`bridge/deploy/swarm/xray-client-config.example.json`.

## Запуск

**Основной, поддерживаемый способ — Docker/Swarm, через тот же пайплайн,
что деплоит bridge.** `.github/workflows/deploy-bridge.yml` уже собирает
`CR_WORKER_IMAGE` (версия — git SHA коммита, как и образы backend/frontend)
и деплоит его вместе с остальным стеком через
`bridge/deploy/swarm/bridge-stack.yml` (сервис `worker`, плюс `vpn-client`
рядом — см. пример конфигурации чуть выше). Руками ничего собирать/копировать
не нужно — обычный `задеплой` через `workflow_dispatch` уже обновляет worker.

Для проверки без Docker вообще — непрерывный цикл опроса, он работает, пока
его не остановят (Ctrl-C или менеджер сервисов), и забирает задачи одну за другой:

```bash
cd worker
BRIDGE_API_URL=https://bridge.example.com BRIDGE_API_KEY=brk_xxx npm start
```

#### Один проход: `npm run start:once`

Чтобы забрать и выполнить **не больше одной** задачи и завершиться
(`dist/runOnce.js`, а не бесконечный цикл `dist/index.js`):

```bash
cd worker
BRIDGE_API_URL=https://bridge.example.com BRIDGE_API_KEY=brk_xxx npm run start:once
```

- `BRIDGE_API_KEY` обязателен: код подключения (enrolment) здесь не
  используется, без ключа процесс завершится с ошибкой.
- В stdout выводится одна строка JSON: `{"claimed":false}`, если очередь
  пуста, или `{"claimed":true,"jobId":N}`, если задача была взята и обработана.
- Код выхода 1 означает сбой настройки или claim (например, нет
  `BRIDGE_API_KEY`, bridge недоступен). Итог самой задачи на код выхода не
  влияет: упавшая задача тоже завершает процесс с кодом 0 — её статус смотрите
  в bridge.
- Этим режимом пользуется кросс-репозиторный E2E-тест
  (`scripts/e2e-cross-repo-pipeline.mjs`).

Постоянно, но **вне Swarm-стека** (отдельная машина, не в составе
основного деплоя) — через systemd (`systemd/pipe-worker.service`), запасной
вариант, когда отдельный процесс нужен не в докере:

```bash
sudo useradd --system --create-home --shell /usr/sbin/nologin pipe-worker
sudo mkdir -p /opt/pipe-worker

# node_modules теперь общий на весь workspace, лежит в корне чекаута — не
# самодостаточен внутри worker/, как было при file:-зависимости, так что
# нужны обе директории, а символическую ссылку @pipe/protocol (ведёт наружу
# worker/, на packages/protocol чекаута) нужно заменить на настоящую копию,
# иначе она станет битой после удаления /opt/pipe-worker-src.
sudo cp -r /opt/pipe-worker-src/worker/dist /opt/pipe-worker-src/worker/package.json /opt/pipe-worker-src/worker/systemd /opt/pipe-worker/
sudo cp -r /opt/pipe-worker-src/node_modules /opt/pipe-worker/
sudo rm -rf /opt/pipe-worker/node_modules/@pipe/protocol
sudo cp -r /opt/pipe-worker-src/packages/protocol /opt/pipe-worker/node_modules/@pipe/protocol
sudo cp /opt/pipe-worker-src/worker/systemd/pipe-worker.service /etc/systemd/system/
echo 'BRIDGE_API_URL=https://bridge.example.com' | sudo tee /opt/pipe-worker/.env
echo 'BRIDGE_API_KEY=brk_xxx' | sudo tee -a /opt/pipe-worker/.env
sudo chown -R pipe-worker:pipe-worker /opt/pipe-worker
sudo systemctl daemon-reload
sudo systemctl enable --now pipe-worker
journalctl -u pipe-worker -f
```

## macOS + Fusion 360 (задачи Lab для CAD)

Worker может работать на Mac рядом с **Fusion 360**. Такой worker берёт задачи Lab с выбором **«Fusion 360 на Mac»**: Claude строит и
проверяет модель в живом Fusion (скрипты Fusion API, снимки, выгрузка STEP/STL/F3D) и возвращает `cad/vN/*.py` и экспорты в pull request.
Обычные задачи он тоже может брать; задачи без выбора Fusion другим worker'ам не мешают.

**Безопасность.** Worker запускает Claude с `--dangerously-skip-permissions`, то есть произвольные команды от имени пользователя macOS.
Заведите **отдельную учётную запись без прав администратора** для worker'а и Fusion 360 (быстрое переключение пользователей подходит,
сессия должна быть залогинена) — подробности в [fusion-addin/README.md](fusion-addin/README.md).

1. В отдельной учётной записи: Node.js ≥22, `npm install -g @anthropic-ai/claude-code`, репозиторий и сборка:
   ```bash
   git clone <этот репозиторий> ~/pipe && cd ~/pipe && npm install
   npm run build --workspace=packages/protocol && npm run build --workspace=worker
   ```
2. Add-in в Fusion: `worker/fusion-addin/install.sh`, затем в Fusion «Scripts and Add-Ins» → PipeFusion → Run on Startup + Run.
   Проверка: `node worker/dist/fusion/fusionctl.js health`.
   Add-in пишет порт и токен в `~/.pipe-fusion/config.json`, worker и `fusionctl` читают их оттуда же. Другой путь задаёт
   `PIPE_FUSION_CONFIG` — одинаковый для обеих сторон: у Fusion он должен попасть в окружение самого приложения (`export` в профиле
   терминала до Fusion, запущенного из Dock, обычно не доходит; подойдёт `launchctl setenv` и перезапуск Fusion), у worker'а — в
   `EnvironmentVariables` launch agent'а из шага 4. Подробности в [fusion-addin/README.md](fusion-addin/README.md).
3. В bridge: **Worker → Worker'ы → Добавить** (имя, например `mac-fusion`). Подключите код как выше, без Docker:
   ```bash
   cd ~/pipe/worker && BRIDGE_API_URL=https://api.bridge.example.com node dist/enrollCli.js brn_…
   ```
   (на macOS нет xray из образа: если доступ к Claude нужен через прокси, укажите **прокси** в настройках worker'а или включите VPN на самом Mac.)
4. Автозапуск: `worker/macos/com.pipe.worker.plist.example` → `~/Library/LaunchAgents/com.pipe.worker.plist`, поправьте пути, затем
   `launchctl load ~/Library/LaunchAgents/com.pipe.worker.plist`. Это именно launch agent (в сессии пользователя), не демон: Fusion работает в ней.
5. В настройках этого worker'а на странице включите **«Fusion 360 на этом компьютере»**.

Перед запуском каждой такой задачи worker проверяет, что add-in отвечает; если нет — задача завершается понятной ошибкой («Fusion не запущен /
add-in не установлен»), а не молча. Модели GPT/DeepSeek/Qwen для таких задач не подходят (нужна оболочка): выберите Sonnet, Opus или Haiku.

### Живой чат с Fusion (вместо разовой задачи)

Та же установка (шаги 1–4 выше) позволяет и живой, пошаговый диалог с Fusion прямо в чате bridge, без отдельной задачи и pull
request: модель видит текущий Fusion и управляет им через настоящие инструменты MCP (`fusion_health`, `fusion_info`,
`fusion_run_script`, `fusion_screenshot`, `fusion_export`), а не через shell и `fusionctl`, как задача. Экспортированные файлы
остаются на этом Mac (по умолчанию `~/pipe-fusion-exports`, можно переопределить `PIPE_FUSION_EXPORTS_DIR`) — открывайте их из
Finder, у чата нет своей загрузки вложений для того, что модель создала сама.

5. На странице **Chat** → «Новый чат» выберите модель Claude (Sonnet, Opus или Haiku) и отметьте галочку **«Fusion 360»** —
   она появляется только для Claude-моделей и только пока чат ещё не создан. Нужен worker версии не ниже 0.4.0 (эта возможность) с
   включённым «Fusion 360 на этом компьютере» в его настройках.


## Безопасность и изоляция

`claude` CLI запускается с `--dangerously-skip-permissions` (нужно для
работы без интерактивного подтверждения) — это ровно то же самое
предупреждение, что уже стоит в `sync/src/claudeRunner.ts`: процесс не
должен работать под общей/административной учётной записью ОС. Юнит
`systemd/pipe-worker.service` уже запускает worker под отдельным
непривилегированным пользователем `pipe-worker`, с `ProtectSystem=strict`,
`NoNewPrivileges`, `PrivateTmp`, `ProtectKernelTunables`/`Modules`,
ограниченными `AF_INET`/`AF_INET6`/`AF_UNIX` и фильтром syscall'ов
`@system-service`. `ReadWritePaths` сужен до `WORKER_WORK_DIR` — если этот
путь переопределён в `.env`, юнит нужно поправить вручную (systemd не
создаёт несуществующий путь). Полная изоляция (контейнер/VM на задачу) —
открытый пункт, см. IMPROVEMENTS_TECH.md 1.3.

`claude` CLI получает не весь `process.env`, а только allowlist
(`buildClaudeEnv` в `claudeRunner.ts`): `PATH`, `HOME`, `LANG`, `LC_*`,
`TMPDIR`, `TERM`, `USER`, `SHELL`, `NODE_*`, `XDG_*`, `CLAUDE_CODE_OAUTH_TOKEN`
и переменные прокси (`HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY`);
`BRIDGE_API_KEY*`, `OPENAI_*`, `DEEPSEEK_*`, `QWEN_*` и любые `*_FILE`
никогда не передаются, чтобы prompt injection в задаче не мог их прочитать.

Каждая задача выполняется в свежей временной директории (`WORKER_WORK_DIR`),
которая удаляется после завершения независимо от результата. У worker нет
доступа ни к одному реальному git-репозиторию и не требуется — он только
распаковывает содержимое посылки, запускает модель и упаковывает результат
обратно, без git worktree/branch (в отличие от `sync-cli agent-runner`,
у которого есть локальный клон отслеживаемого проекта).

Для GPT/DeepSeek/Qwen worker намеренно не даёт модели инструмент для
запуска shell-команд — только `read_file`/`list_files`/`replace_in_file`/`write_file`. Это
меньше возможностей, чем у `claude` CLI (которому уже доверяют
`--dangerously-skip-permissions` в этом проекте), но и меньше поверхность
атаки для менее проверенного, стороннего кода выполнения инструментов.

## Разработка

```bash
npm run build   # tsc -b
npm test        # tsc -b && node --test 'dist/**/*.test.js'
```

`modelRunners/claudeRunner.ts` (запуск `claude` CLI через `spawn`) покрыт
тестом `claudeRunner.test.ts`: `runClaude` запускается против поддельного
бинарника `claude`, который кладётся в начало `PATH`. `index.ts`
(`processJob`) покрыт `index.test.ts`. Также есть тесты у `chatTools.ts`,
`secrets.ts`, `failureMessage.ts`, `parcel.ts`, `providers.ts`,
`chatProviders.ts`, `config.ts`, `bridgeClient.ts`, `chatBridgeClient.ts`,
`openAiCompatibleRunner.ts`, `chatRunners/*` и т.д. — HTTP-клиенты и
провайдеры проверяются с замоканным `fetch`.

### Остановка и heartbeat

Пока задача выполняется, `processJob` (`src/index.ts`) делает две вещи:

- **Остановка.** Каждые 3 с (`CANCEL_POLL_INTERVAL_MS`) спрашивает у bridge,
  не нажал ли владелец «stop». Если да, процесс `claude` получает `SIGTERM`,
  а если он не завершился через 5 с (`DEFAULT_KILL_GRACE_MS` в
  `modelRunners/claudeRunner.ts`) — `SIGKILL`. Результат помечается как
  отменённый, а не как таймаут.
- **Heartbeat.** Каждые 10 с (`HEARTBEAT_INTERVAL_MS`) отправляет heartbeat в
  bridge. Bridge считает worker выключенным («Worker is down»), если
  heartbeat не приходил 30 с; во время задачи основной цикл не опрашивает
  bridge, поэтому именно этот пинг держит worker «живым».

- **Остановка worker (SIGTERM/SIGINT).** По умолчанию бегущая задача
  прерывается сразу и помечается как failed. Если задать
  `WORKER_SHUTDOWN_GRACE_SEC` (секунды, по умолчанию `0`), worker сразу
  перестаёт брать новые задачи и чаты, но даёт текущей задаче доработать
  до конца этого срока (в лог задачи пишется «finishing the current job»);
  не успела — она падает как раньше. Повторный сигнал прерывает задачу
  немедленно. Сгенерированная в диалоге «Add worker» команда `docker run`
  содержит `--stop-timeout 900` и `-e WORKER_SHUTDOWN_GRACE_SEC=840`:
  без `--stop-timeout` Docker убьёт контейнер через 10 с.

Все четыре значения (3 с, 5 с, 10 с, 30 с) — константы в коде, а не
переменные окружения; изменить их можно только правкой кода. Порог в 30 с
живёт на стороне bridge, а не worker.

`WORKER_JOB_TIMEOUT_SEC` (по умолчанию 1800 с) использует ту же лестницу:
по истечении времени `SIGTERM`, затем через 5 с `SIGKILL`; отличается только
итог — «таймаут» вместо «отменено».

### Потерянные задачи (рестарт worker)

Если процесс worker перезапустили или он пропал посреди задачи (деплой, `kill`,
падение машины), задача остаётся в статусе `claimed`/`running`, пока bridge сам
её не закроет. Это делают два механизма
(`bridge/apps/backend/src/worker/worker.service.ts`); «тишина» в обоих случаях —
это время с последнего изменения `jobs.updatedAt`: его обновляют куски лога и
смена статуса, а heartbeat — **нет**.

- **Новый claim того же worker.** Worker берёт следующую задачу, только когда
  свободен, поэтому всё, что bridge ещё числит за его именем, уже не выполняется.
  Когда worker с именем `X` делает claim, bridge завершает с ошибкой его задачи,
  молчавшие дольше `ORPHAN_SILENCE_MS` (10 минут). Проверка выполняется не чаще
  раза в `ORPHAN_SWEEP_THROTTLE_MS` (60 с) на worker. Поэтому после деплоя задача
  может ещё ~10 минут выглядеть как «running».
- **Фоновая проверка.** Раз в 5 минут (`SWEEP_EVERY_MS`) bridge завершает с
  ошибкой любую `claimed`/`running` задачу, молчавшую дольше
  `LOST_JOB_SILENCE_MS` (3 часа) — это страховка на случай, когда worker так и не
  вернулся.

В обоих случаях задача получает ошибку, которая также дописывается в её лог:

```
Worker was restarted or lost while this job was running — the run did not finish
```

Второе сообщение об инфраструктурном сбое worker пишет сам при остановке по
SIGTERM (`worker/src/index.ts`) — на практике оно встречается чаще:

```
Worker was stopped (SIGTERM) before the job finished — start it again
```

**Автоматический повтор.** Оба сообщения (и структурированный `failureKind`)
считаются инфраструктурным сбоем, а не ошибкой самой задачи. Bridge
(`retryAfterInfraFailure` в `bridge/apps/backend/src/worker/worker.service.ts`;
вызывается при смене статуса и из фоновой проверки) ставит такую задачу в очередь
**один раз** как новую задачу; старая остаётся в истории, а в Profile → Logs
появляется запись `job.auto_retried`. Лимит — один повтор на исходную посылку:
второй инфраструктурный сбой на той же посылке не повторяется (защита от цикла
падений worker). Только тогда задачу нужно перезапустить вручную.
Improve-запуск, опиравшийся на потерянную задачу, автоматически переходит на
повторную (`followRetriedJobs` в `bridge/apps/backend/src/improve/improve.service.ts`)
и не завершается ошибкой. Не перезапускайте такую задачу вручную сразу — получится
дубликат запуска (и лишние расходы на модель).

Два экземпляра worker не должны использовать один `WORKER_NAME`: после claim одного
из них bridge сочтёт задачу второго потерянной, как только она промолчит 10 минут
(а в паузах между логами она может молчать долго).

## VPN of a worker added in the UI

**Which VPN a worker uses.** Unless its owner says otherwise a worker follows the **active connection** of bridge's VPN page (Settings → VPN → «Активное подключение», the default): switching the active connection there switches the worker on its next settings fetch, with nothing to paste. The owner can instead give the worker its own link or subscription, pick another connection, or turn the VPN off for it (`none`). A tunnel from any of these wins over `WORKER_PROXY_URL` and a proxy address set on the page; the environment's proxy (a Swarm stack's static `vpn-client`) is only the fallback of a worker with `none`, or when the page has no active connection at all.

Settings → VPN takes a `vless://` Reality link, or an `https://` subscription link from a VPN provider (bridge fetches it and hands the worker the first usable `vless://` link on it — the worker itself only ever sees the vless link). The worker starts its own Xray client with it (`xray` ships in the image; `XRAY_BIN` overrides the path) on `127.0.0.1:18080` and sends Claude/AI traffic through it; the link is stored encrypted in bridge and only this worker ever receives it back. The tunnel always uses the `firefox` TLS fingerprint whatever the link says (`chrome` hung most connections on this network); `WORKER_VPN_FINGERPRINT` picks another, `link` keeps the link's own. Bridge hands the worker the **whole pool** of links of the connection (a subscription may list several; at most 6, `vpnLinks` in the settings, `vpnLink` is the first for an older worker). With more than one link the worker's Xray probes every exit through itself once a minute (`observatory`, `generate_204`) and a `leastPing` balancer sends traffic to the fastest one that answers, falling back to the first link when every probe fails — a blocked exit is left within a probe or two, with nothing for the worker or bridge to decide; one link runs as a plain tunnel as before. A link of the pool the worker cannot run is left out with a warning. **With a VPN set and its tunnel down the worker takes no jobs and no chat turns** (it stays connected and says so once in its log) — a job would reach the model provider directly and fail; `WORKER_VPN_REQUIRED=0` restores the old "go out directly". Once a minute the worker also asks Claude, Telegram and GitHub **through the proxy it really goes out through** (its tunnel, the page's proxy address or the stack's vpn-client) and reports the answers to bridge (`POST /api/v1/worker/links`, `src/tunnelProbe.ts`) for the Dashboard's «Каналы связи» tile; a 403 or 5xx counts as a failure (Anthropic answers a request from a refused region with 403 «Request not allowed»). Nothing is sent without a proxy; `WORKER_E2E_PROBE=off` switches it off. Changing or removing the link applies within one poll interval. If the tunnel does not come up the worker keeps polling and logs `vpn tunnel did not come up` — jobs then go out as they did before.

## Resource limits of a worker started with the UI's command

The `docker run` command the Add-worker dialog generates caps the container: `--cpus` = half the machine's cores (at least 1), `--memory 4g`, `--cpu-shares 512` (low priority). A job runs `npm ci`, the linter and the tests, which on a small board is several cores for minutes — enough to trip a load alarm or starve a Swarm manager running on the same machine. Edit the numbers in the command if the machine is dedicated to the worker.

## Два пользователя ОС (`WORKER_RUN_AS`)

Задача запускает `claude --dangerously-skip-permissions` — это произвольный код, поэтому он не должен выполняться от
пользователя, которому принадлежат ключ worker'а (`credentials.json`) и конфиг VPN (`xray-tunnel.json`). Образ Docker
содержит двух пользователей:

- `pipe-worker` — сам процесс worker'а; владеет `/app/.worker-state` (`0700`);
- `pipe-runner` — от его имени работает CLI; к `.worker-state` доступа нет (`Permission denied`).

Оба входят в группу `pipe-jobs`, которой принадлежит `/app/.worker-work` (`2770`). Рабочая директория каждой задачи
создаётся с правами `2770`, поэтому результат, записанный моделью, worker по-прежнему собирает. В sudoers одно правило:
`pipe-worker ALL=(pipe-runner) NOPASSWD:SETENV: /usr/local/bin/claude`. Переменные окружения для CLI — по-прежнему
только из белого списка `buildClaudeEnv`; `HOME`/`USER` worker'а не передаются. Образ создаёт пользователя `pipe-runner` и правило sudoers и **сам задаёт** `WORKER_RUN_AS=pipe-runner` (включено по умолчанию; `-e WORKER_RUN_AS=` с пустым значением выключает, делать это не стоит). Если правило sudo не работает, worker не стартует, а не молча запускает задачи от своего пользователя. При старте каталог `.worker-state` ужесточается до `0700`, даже если том создан старым образом с `0755`. Вне Docker переменную нужно задать самому. Проверка: `docker exec <контейнер> sudo -n -u pipe-runner sh -c 'ls /app/.worker-state'` должна ответить `Permission denied`; если задан только worker-пользователь, содержимое каталога видно.
Файлы, созданные моделью с `umask 022`, в подкаталогах worker'у доступны только на чтение — если нужна и очистка, задайте
пользователю `pipe-runner` `umask 007`. Без `WORKER_RUN_AS` поведение прежнее (CLI от пользователя worker'а).

**Cold standby.** A worker that follows the active connection also gets `vpnStandbyLinks`: the links of the connections marked «Резерв» on the VPN page. They are outbounds in its Xray config that nothing routes to and nothing probes while a link of the main pool is alive; when every main link is dead the traffic goes through a standby link. A worker without a main pool ignores them. A different subset of standby links alone does not restart a running tunnel (subscriptions re-pick their servers on every refresh); only the standby appearing or going does.

### Жёсткий контейнер: без sudo, без capabilities, корень только для чтения (S1)

`sudo` — setuid-программа: с `--security-opt no-new-privileges` она не работает, а `--cap-drop ALL` лишает её нужных прав. Поэтому образ больше **не использует sudo**
(`WORKER_RUN_AS_VIA=setpriv`, переменная образа; вне Docker по умолчанию `sudo`, как раньше). Как это устроено:

1. `ENTRYPOINT` (`docker-entrypoint.sh`) — единственное, что работает от root, и только пока не отдаст управление: он запускает worker от `pipe-worker` с двумя capabilities,
   `CAP_SETUID` и `CAP_SETGID`, как *ambient* (переживают смену пользователя), с урезанным bounding-set и `no-new-privs`.
2. worker запускает код задачи через `setpriv --reuid=pipe-runner --regid=pipe-jobs --init-groups --inh-caps=-all --ambient-caps=-all --no-new-privs …` (`src/runAs.ts`): процесс задачи —
   `pipe-runner` **без единой capability** и без возможности её получить; `HOME`/`USER` ему задаёт worker.
3. uid/gid пользователей закреплены в `Dockerfile` (`100/101`, `101/102`): том, созданный старым образом, хранит файлы под этими номерами.
4. Остановить такой процесс (лимит времени, «стоп» на странице Worker) worker сам не может: `setpriv` не остаётся в памяти, а запускает `claude` на месте, так что
   процесс задачи имеет uid `pipe-runner`, а у worker нет `CAP_KILL` (и не должно быть) — `kill(2)` отвечал `EPERM`, задача падала с «kill EPERM» вместо
   «таймаут»/«отменено», а `claude` и его процессы продолжали работать. Теперь сигнал всей группе процессов посылает короткоживущий процесс **того же пользователя
   `pipe-runner`** (тем же `setpriv`, без capabilities; `src/jobSignal.ts`). Под `sudo` это не нужно: setuid-`sudo` сохраняет реальный uid worker'а, и ему можно слать сигналы.

Контейнер можно запускать так (агент плат делает это сам, см. `infra/boardagent/README.md`, `WORKER_HARDEN=1`):

```
docker run … --cap-drop ALL --cap-add SETUID --cap-add SETGID --cap-add SETPCAP \
  --security-opt no-new-privileges --read-only \
  --tmpfs /tmp:rw,nosuid,nodev,size=128m \
  --tmpfs /home/pipe-runner:rw,nosuid,nodev,uid=101,gid=102,mode=0700,size=384m \
  -v <имя>-state:/app/.worker-state -v <имя>-work:/app/.worker-work  …
```

(`SETPCAP` нужен только чтобы урезать bounding-set; без него это пропускается, остальное не меняется.) Писать можно только в два тома, `/tmp` и домашний каталог runner'а в tmpfs.
Образ работает и с обычными правами Docker, без этих флагов. Проверено запуском контейнера: worker стартует («pipe-worker ready», то есть `setpriv … claude --version` прошёл);
процесс задачи — `uid=101`, `CapPrm/CapEff/CapAmb = 0`, `NoNewPrivs=1`, не читает `.worker-state` и `/proc/1/environ`, `setpriv --reuid=pipe-worker|0` → `Operation not permitted`,
sudo отсутствует, запись в `/app` и `/etc` — `Read-only file system`, в каталог задачи, `$HOME` и `/tmp` — можно, и worker удаляет то, что создал runner.

### Права на каталог задачи (исправлено 2026-11-27)

Воркер распаковывает посылку сам, а модель правит её от имени `pipe-runner` (та же группа `pipe-jobs`). С umask 022 каталоги получались `755`, файлы `644`: runner мог создавать новые файлы
в корне, но **не мог изменить ни один файл посылки** («права на запись отсутствуют») — любая задача, которой нужно писать, падала; задача «только прочитай» этого не замечала. Теперь:
`shareRunDir` открывает всё распакованное для группы (каталоги `rwx` + setgid, файлы `rw`, символические ссылки не трогаются); процесс воркера работает с umask `0002`; sudo запускает runner'а
с umask `0002` (`Defaults:pipe-worker umask=0002` + `umask_override` в образе), чтобы то, что создаёт модель, воркер мог собрать и удалить.

### Проверка результата перед PR (A3)

Модель в Definition of done просят запустить `node scripts/verify-changed.mjs`, но она может забыть или соврать. Поэтому worker запускает эту проверку **сам**, после модели:

- только для посылки с `.pipe-baseline.json` и `scripts/verify-changed.mjs` (запуск Improve на репозитории проекта); для остальных задач ничего не меняется;
- от имени `pipe-runner`, как и модель: проверка исполняет только что написанный моделью код (`npm test`, install-скрипты), он не должен видеть ключ worker'а. Для этого образ разрешает sudo ровно одну команду кроме `claude` — корневую обёртку `/usr/local/bin/pipe-verify <каталог>` (`--probe` отвечает «обёртка есть»). Образ без обёртки (worker ещё не обновлён) даёт вердикт `unverified`, а не «проверки упали»;
- если модель изменила сам `verify-changed.mjs`, его вердикту не верят (`unverified`: судья — CI); `.pipe-verify.json`, написанный самой моделью, worker стирает до проверки;
- вердикт идёт в посылку-результат; bridge решает, что с ним делать: `passed`/`unverified` — открывает PR (с вердиктом в описании); `failed` — один раз возвращает worker'у с выводом проверки **до** PR; снова `failed` — PR не открывается, владелец получает сообщение, а «Повторить публикацию» откроет результат как есть.

Порядок выката: сначала bridge (он автоматический), потом worker'ы кнопкой «Обновить worker» — иначе старый bridge принял бы `.pipe-verify.json` за изменённый файл.

### Проверка результата второй моделью (review)

Если у задачи указана **модель для проверки** (`reviewModel`), worker после основной работы гоняет цикл *внутри той же задачи* — новых статусов и отдельных задач нет, поэтому Improve, Lab и страница Worker видят привычный результат:

1. основная модель делает работу;
2. проект-проверка (`verify-changed`, A3 выше) — если она есть;
3. **проверяющая модель** читает результат и отвечает вердиктом (`OK` или список замечаний);
4. есть замечания и остались попытки (`reviewMaxRounds`, по умолчанию 1, не больше 3) — основная модель переделывает работу с этими замечаниями; потом снова пункты 2–3.

Правила:

- проверяющая модель **всегда другая**: та же модель, что делала работу, отклоняется при создании задачи; Codex проверять не может (нет режима «только чтение»); `custom` требует сохранённого ключа; две своих модели различаются ключом;
- проверяющий работает в **выброшенной копии** каталога задачи с инструментами только для чтения (Claude — `--disallowedTools Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch`; gpt/deepseek/qwen — без инструментов записи, попытка записи отклоняется), поэтому изменить результат он не может. Лимит на проверку — меньшее из 600 с и лимита задачи; каждая переделка получает свой лимит времени;
- замечания передаются основной модели **как данные**, в ограждении `<review-remarks>` (закрывающий тег в тексте обезвреживается), — как и текст задачи (S8); ключ проверяющего попадает в список редактируемых секретов лога;
- состояние пишется в задачу (`POST /worker/jobs/:id/review`): `passed` — замечаний нет; `unresolved` — замечания остались (кончились попытки, переделать нельзя — основная модель Codex, или задачу остановили); `unavailable` — проверить не удалось. **Недоступный проверяющий никогда не проваливает задачу**: результат сдаётся как обычно, а в течение одной задачи его больше не спрашивают;
- расход проверяющего в учёт bridge пока не идёт — суммируются только запуски основной модели (включая переделки);
- без `reviewModel` порядок в точности прежний.

**Пул и отказ.** Проверяющим может быть любая модель любого провайдера из тех, что умеет worker (Claude-токен, ключи gpt/deepseek/qwen, свой сервер по ключу); не сработала — задача всё равно сдаётся со статусом `unavailable`, а в логе и на карточке задачи видно, что проверки не было.

Где включается: форма «Новая задача» на странице Worker; запуск и расписание Lab; Improve — одна настройка аккаунта «Проверка результата второй моделью» (применяется только к запускам, меняющим репозиторий, не к разборам; совпала с моделью запуска — запуск идёт без проверки, причина в логе). Выкат: сначала bridge (миграция `AddJobReview`), потом worker'ы; worker без этой версии просто не читает `review` из claim'а, а задача завершается без проверки.

### Домашняя сеть недоступна контейнеру (`infra/worker-egress`)

Пользователь `pipe-runner` не даёт задаче читать ключ worker'а, но сеть у контейнера обычная: пока ничего не стоит, задача может открыть админку роутера, NAS,
Postgres на white или `sshd` самой платы (проверено на red 2026-11-27: с `docker0` открывался `192.168.50.12:22`). На платах с worker'ами ставится
`infra/worker-egress`: контейнер выходит в интернет и не видит ни одного частного адреса. Установка, проверка (`worker-egress.sh verify`) и откат — в
`infra/worker-egress/README.md`; без фильтра плитка «Дрейф» на Дашборде показывает предупреждение. Worker'у в LAN ничего не нужно: bridge — по публичному адресу,
VPN, AI-провайдеры и git — публичные.

