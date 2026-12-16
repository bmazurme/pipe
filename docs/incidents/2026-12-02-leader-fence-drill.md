---
title: Учение R8: bridge на white самоотключился по TXT с более высокой эпохой (учение, не авария)
started: 2026-12-02T14:28Z
detected: 2026-12-02T14:42Z
resolved: 2026-12-02T14:43Z
cause: config
detected-by: audit
impact: none
---

## Что сломалось

Ничего: это учение. Проверяли, что включённая защита `LEADER_ENFORCE=on` действительно останавливает bridge, когда другая площадка объявила себя лидером с более высокой эпохой. Боевая запись `_leader.ntlstl.dev` не создавалась и не менялась; вся проверка шла на тестовом имени `_leader-test.ntlstl.dev` (на white `LEADER_TXT_NAME` временно указывал на него).

## Как нашли

Проверка выполнена намеренно, по `docs/failover-drill.md`. Тестовая запись `epoch=2;site=vm;ts=2026-12-02T14:30:00Z` появилась на `ns1/ns2.reg.ru` не сразу: после сохранения в панели reg.ru `ns1` ещё отвечал NXDOMAIN несколько минут (при проверках около 14:32–14:38 записи не было, около 14:42 уже была) — не рассчитывать на мгновенную смену DNS.

## Причина

Не авария, поэтому причины нет: `cause: config` выбрано как ближайшее по смыслу (учение меняло конфигурацию). Результат: после появления записи `/api/v1/health/leader` вернул 503 с `superseded:true`, `record:{epoch:2,site:"vm"}`; `GET /api/v1/health` оставался 200 с заголовком `X-Pipe-Site: pi`; `POST /api/v1/auth/refresh` вернул 503 «This site is no longer the leader; retry in a moment.».

## Что поменяли

- Откат: на white удалена строка `LEADER_TXT_NAME` из `~/.pipe/bridge.env` (копия до правки — `~/.pipe/bridge.env.bak-pre-leader-drill`), стек пересоздан `./deploy.sh ghcr stable`. После этого `/health/leader` вернул 200, `leader:true`, `superseded:false`, `record:null`.
- На white остаются `SITE_ID=pi` и `LEADER_ENFORCE=on`.
- Тестовую TXT-запись `_leader-test` в reg.ru удаляет владелец вручную.

## Что поменяем, чтобы не повторилось

- [ ] Удалить тестовую TXT `_leader-test` в зоне `ntlstl.dev` на reg.ru (владелец).
- [ ] Автоматическая смена записи `_leader` (promote, failback, флип DNS) пока не построена — Stage 9 в `CLOUD-FIRST-PLAN.md`; без неё сама защита ничего не переключает, а только останавливает старый сайт.
- [ ] Настоящее учение переключения на VM (Stage 10) не проводилось; это учение проверило только самоотключение на тестовом имени.
