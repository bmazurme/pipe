import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Loader } from '@gravity-ui/uikit';

import {
  useApplyUpdateMutation,
  useForceStopUpdateMutation,
  useGetUpdateProgressQuery,
  useGetUpdateStatusQuery,
  useLazyGetUpdateStatusQuery,
  useRollbackUpdateMutation,
} from '../../store/api';
import { describeError } from '../../utils/describe-error';
import { ROLLBACK_CONFIRM } from './rollback-confirm';

import { bannerState } from './banner-state';
import { describeRelease } from './describe-release';
import { formatElapsed } from './elapsed';

import style from './update-banner.module.css';

// Half the time the server remembers an answer for — a page left open for days still learns about a release.
const POLL_MS = 30 * 60 * 1000;
const PROGRESS_POLL_MS = 2000;
const ACTIVE_PHASES = ['downloading', 'staged', 'applying', 'installing', 'building', 'rolling-back'];

// "A new version of reports is available", with the button that brings it, and what the update is doing while it runs.
function UpdateBanner() {
  const { data: status, error: statusError } = useGetUpdateStatusQuery(undefined, { pollingInterval: POLL_MS, skipPollingIfUnfocused: true });
  // Asked only while there is something to follow: an update is on offer (one started in another tab or by hand stays on offer
  // until it is applied) or this tab started one. Otherwise every open tab would poll for a banner that renders nothing.
  const [startedHere, setStartedHere] = useState(false);
  // The same cache key as Settings' button: a rollback started there is followed here too.
  const [rollback, { isLoading: isRollingBack, isSuccess: rollbackStarted }] = useRollbackUpdateMutation({ fixedCacheKey: 'rollback-update' });
  const { data: progress } = useGetUpdateProgressQuery(undefined, {
    skip: !status?.updateAvailable && !startedHere && !rollbackStarted,
    pollingInterval: PROGRESS_POLL_MS,
    skipPollingIfUnfocused: true,
  });
  const [check, { isFetching }] = useLazyGetUpdateStatusQuery();
  const [apply, { isLoading: isStarting }] = useApplyUpdateMutation();
  const [forceStop, { isLoading: isStopping }] = useForceStopUpdateMutation();
  // «Stop and start again» was pressed: the new update starts as soon as the old one is really over (a rollback may still be going on).
  // When «stop» was pressed, or null: a status written before that belongs to the update that was stopped, not to its end.
  const restartPending = useRef<number | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  // The banner depends on how long ago the update last moved, so the clock has to tick for it to notice a stalled one.
  const [now, setNow] = useState(Date.now);

  const active = progress != null && ACTIVE_PHASES.includes(progress.phase);

  useEffect(() => {
    if (!active) return undefined;

    const timer = setInterval(() => setNow(Date.now()), PROGRESS_POLL_MS);

    return () => clearInterval(timer);
  }, [active]);

  const state = bannerState(status, progress, now, statusError ? describeError(statusError, 'Не удалось проверить обновления') : null);
  const latest = status?.latest ?? null;

  const handleUpdate = async () => {
    setStartError(null);

    try {
      await apply().unwrap();
      setStartedHere(true);
    } catch (error) {
      setStartError(describeError(error, 'Не удалось начать обновление'));
    }
  };

  // The restart waits for the stopped update to end: a rollback of already replaced files takes a while, and the server refuses a second update meanwhile.
  useEffect(() => {
    if (restartPending.current == null || isStopping || progress == null || ACTIVE_PHASES.includes(progress.phase)) return;
    // The server wrote the stopped status after the press; the clocks are the same machine's (a few seconds of slack for the rest).
    if (new Date(progress.updatedAt).getTime() < restartPending.current - 5000) return;

    restartPending.current = null;
    void handleUpdate();
    // handleUpdate only reads the mutation hooks above, which are stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStopping, progress]);

  const handleForce = async () => {
    if (!window.confirm('Остановить текущее обновление, вернуть изменённые файлы и начать заново? Настройки и .env не затрагиваются.')) return;

    setStartError(null);

    try {
      await forceStop().unwrap();
      setStartedHere(true);
      restartPending.current = Date.now();
    } catch (error) {
      setStartError(describeError(error, 'Не удалось остановить обновление'));
    }
  };

  const handleRollback = async () => {
    if (!window.confirm(ROLLBACK_CONFIRM)) return;

    setStartError(null);

    try {
      await rollback().unwrap();
      setStartedHere(true);
    } catch (error) {
      setStartError(describeError(error, 'Не удалось вернуться на прошлую версию'));
    }
  };

  if (state.kind === 'none') return null;

  if (state.kind === 'running') {
    return (
      <div className={style.banner}>
        <Alert
          theme="info"
          view="filled"
          title={state.action === 'rollback' ? 'Возвращаю прежнюю версию reports' : 'Обновляю reports'}
          message={(
            <span className={style.running}>
              <Loader size="s" />
              {state.message}
              {' '}Идёт {formatElapsed(now - new Date(state.startedAt).getTime())}. Не закрывайте это окно: сервер может перезапуститься.
              {startError && <span className={style.error}> {startError}</span>}
            </span>
          )}
          actions={state.action === 'rollback' ? undefined : (
            <Button view="outlined-danger" size="s" loading={isStopping} onClick={() => void handleForce()}>
              Остановить и начать заново
            </Button>
          )}
        />
      </div>
    );
  }

  if (state.kind === 'done') {
    return (
      <div className={style.banner}>
        <Alert
          theme="success"
          view="filled"
          title="reports обновлён"
          message={(
            <>
              {state.message} Ваши настройки и .env не тронуты.
              {startError && <span className={style.error}> {startError}</span>}
            </>
          )}
          actions={(
            <div className={style.actions}>
              <Button view="outlined" size="s" onClick={() => window.location.reload()}>
                Обновить страницу
              </Button>
              {status?.rollback?.available && (
                <Button view="outlined-danger" size="s" loading={isRollingBack} onClick={() => void handleRollback()}>
                  Вернуться на прошлую версию
                </Button>
              )}
            </div>
          )}
        />
      </div>
    );
  }

  if (state.kind === 'rolled-back-previous') {
    return (
      <div className={style.banner}>
        <Alert
          theme="success"
          view="filled"
          title="reports возвращён на прошлую версию"
          message={state.message}
          actions={(
            <Button view="outlined" size="s" onClick={() => window.location.reload()}>
              Обновить страницу
            </Button>
          )}
        />
      </div>
    );
  }

  if (state.kind === 'check-failed') {
    return (
      <div className={style.banner}>
        <Alert
          theme="warning"
          view="filled"
          title="Не удалось проверить обновления"
          message={state.message}
          actions={(
            <Button view="outlined" size="s" loading={isFetching} onClick={() => void check({ refresh: true })}>
              Проверить снова
            </Button>
          )}
        />
      </div>
    );
  }

  if (state.kind === 'failed') {
    return (
      <div className={style.banner}>
        <Alert
          theme="danger"
          view="filled"
          title={state.rolledBack ? 'Обновление не удалось — прежняя версия возвращена' : 'Обновление не удалось'}
          message={state.message}
          actions={(
            <Button view="outlined" size="s" loading={isStarting} onClick={() => void handleUpdate()}>
              Повторить
            </Button>
          )}
        />
      </div>
    );
  }

  if (!latest || dismissed === latest.releaseId) return null;

  return (
    <div className={style.banner}>
      <Alert
        theme="info"
        view="filled"
        title="Доступна новая версия reports"
        message={(
          <>
            Новая: {describeRelease(latest)}. У вас: {describeRelease(status?.current ?? null)}.
            {state.canUpdate
              ? ' Ваши настройки и .env при обновлении не меняются.'
              : ` Обновить кнопкой нельзя: ${state.blockedReason ?? 'самообновление недоступно'}.`}
            {startError && <span className={style.error}> {startError}</span>}
          </>
        )}
        actions={(
          <div className={style.actions}>
            {state.canUpdate && (
              <Button view="action" size="s" loading={isStarting} onClick={() => void handleUpdate()}>
                Обновить
              </Button>
            )}
            <Button view="outlined" size="s" loading={isFetching} onClick={() => void check({ refresh: true })}>
              Проверить снова
            </Button>
          </div>
        )}
        onClose={() => setDismissed(latest.releaseId)}
      />
    </div>
  );
}

export default UpdateBanner;
