import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { ThemeProvider } from '@gravity-ui/uikit';
import type { UpdateProgressType, UpdateStatusType } from '@reports/shared';

import { store } from '../../store';
import { reportsApi } from '../../store/api';
import UpdateBanner from './index';

const status = (patch: Partial<UpdateStatusType> = {}): UpdateStatusType => ({
  current: { releaseId: 'a'.repeat(64), shortId: 'aaaaaaaaaaaa', version: '1.0.0' },
  latest: { releaseId: 'b'.repeat(64), shortId: 'bbbbbbbbbbbb', version: '1.1.0' },
  updateAvailable: true,
  checkedAt: new Date().toISOString(),
  error: null,
  selfUpdate: { available: true, reason: null },
  ...patch,
});

let requests: { path: string; search: string; method: string; body: string }[];
let statusReply: () => UpdateStatusType;
let progressReply: () => UpdateProgressType | null;
let applyReply: () => { type: string; data: unknown };
let forceReply: () => { type: string; data: unknown };
let rollbackReply: () => { type: string; data: unknown };

beforeEach(() => {
  store.dispatch(reportsApi.util.resetApiState());
  requests = [];
  progressReply = () => null;
  applyReply = () => ({ type: 'message', data: { releaseId: 'b'.repeat(64) } });
  forceReply = () => ({ type: 'message', data: { stopped: ['скачивание'], rollingBack: false } });
  rollbackReply = () => ({ type: 'message', data: { toVersion: '1.0.0' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request) => {
      const url = new URL(request.url);

      requests.push({ path: url.pathname, search: url.search, method: request.method, body: await request.clone().text() });
      if (url.pathname.endsWith('/update/progress')) return Response.json({ type: 'message', data: progressReply() });
      if (url.pathname.endsWith('/update/apply')) return Response.json(applyReply());
      if (url.pathname.endsWith('/update/force')) return Response.json(forceReply());
      if (url.pathname.endsWith('/update/rollback')) return Response.json(rollbackReply());

      return Response.json({ type: 'message', data: statusReply() });
    }),
  );
});

const renderBanner = () =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <UpdateBanner />
      </ThemeProvider>
    </Provider>,
  );

const called = (suffix: string) => requests.filter((request) => request.path.endsWith(suffix));

describe('UpdateBanner', () => {
  it('says a new version is available, which one against which, and that the settings stay', async () => {
    statusReply = () => status();
    renderBanner();

    expect(await screen.findByText('Доступна новая версия reports')).toBeInTheDocument();
    expect(screen.getByText(/Новая: версия 1\.1\.0, сборка bbbbbbbbbbbb\. У вас: версия 1\.0\.0, сборка aaaaaaaaaaaa\./)).toBeInTheDocument();
    expect(screen.getByText(/Ваши настройки и \.env при обновлении не меняются/)).toBeInTheDocument();
  });

  it('says the running version is unknown when the install carries none', async () => {
    statusReply = () => status({ current: null });
    renderBanner();

    expect(await screen.findByText(/У вас: версия неизвестна\./)).toBeInTheDocument();
  });

  it('shows nothing when there is no update, or the check failed', async () => {
    statusReply = () => status({ updateAvailable: false });
    const { container } = renderBanner();
    await vi.waitFor(() => expect(called('/update/status').length).toBe(1));

    expect(container).toBeEmptyDOMElement();
  });

  it('shows why the check failed and retries it with refresh on "Проверить снова"', async () => {
    statusReply = () => status({ updateAvailable: false, error: 'укажите адрес bridge и API-ключ' });
    const user = userEvent.setup();
    renderBanner();

    expect(await screen.findByText('укажите адрес bridge и API-ключ')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Проверить снова' }));

    await vi.waitFor(() => expect(called('/update/status').some((request) => request.search.includes('refresh=1'))).toBe(true));
  });

  it('starts the update on "Обновить"', async () => {
    statusReply = () => status();
    const user = userEvent.setup();
    renderBanner();
    await screen.findByText('Доступна новая версия reports');

    await user.click(screen.getByRole('button', { name: 'Обновить' }));

    await vi.waitFor(() => expect(called('/update/apply')).toHaveLength(1));
    // sent as JSON — the server refuses anything else
    expect(called('/update/apply')[0]).toMatchObject({ method: 'POST', body: '{}' });
  });

  it('shows why the update did not start', async () => {
    statusReply = () => status();
    applyReply = () => ({ type: 'error', data: 'Обновление уже идёт — дождитесь его окончания' });
    const user = userEvent.setup();
    renderBanner();
    await screen.findByText('Доступна новая версия reports');

    await user.click(screen.getByRole('button', { name: 'Обновить' }));

    expect(await screen.findByText(/Обновление уже идёт/)).toBeInTheDocument();
  });

  it('has no "Обновить" for an install that cannot update itself, and says why', async () => {
    statusReply = () => status({ selfUpdate: { available: false, reason: 'Это git-репозиторий — reports обновляется через git pull' } });
    renderBanner();

    expect(await screen.findByText(/Обновить кнопкой нельзя: Это git-репозиторий/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Обновить' })).not.toBeInTheDocument();
  });

  it('shows what a running update is doing', async () => {
    statusReply = () => status();
    progressReply = () => ({ phase: 'building', message: 'Собираю приложение…', releaseId: 'b'.repeat(64), startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    renderBanner();

    expect(await screen.findByText('Обновляю reports')).toBeInTheDocument();
    expect(screen.getByText(/Собираю приложение…/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Обновить' })).not.toBeInTheDocument();
  });

  it('says the update is done, and that the settings were not touched', async () => {
    statusReply = () => status({ current: { releaseId: 'b'.repeat(64), shortId: 'bbbbbbbbbbbb', version: '1.1.0' } });
    progressReply = () => ({ phase: 'done', message: 'Обновлено: изменено 12.', releaseId: 'b'.repeat(64), startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    renderBanner();

    expect(await screen.findByText('reports обновлён')).toBeInTheDocument();
    expect(screen.getByText(/Обновлено: изменено 12\. Ваши настройки и \.env не тронуты\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Обновить страницу' })).toBeInTheDocument();
  });

  it('does not ask for progress when no update is available and none was started here', async () => {
    statusReply = () => status({ updateAvailable: false });
    renderBanner();
    await vi.waitFor(() => expect(called('/update/status').length).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(called('/update/progress')).toHaveLength(0);
  });

  it('asks for progress while an update is available', async () => {
    statusReply = () => status();
    renderBanner();

    await vi.waitFor(() => expect(called('/update/progress').length).toBeGreaterThan(0));
  });

  it('says the update failed and the old version is back, and offers to try again', async () => {
    statusReply = () => status();
    progressReply = () => ({
      phase: 'rolled-back',
      message: 'Обновление не удалось, прежняя версия возвращена. tsc: error TS2345',
      releaseId: 'b'.repeat(64),
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    renderBanner();

    expect(await screen.findByText('Обновление не удалось — прежняя версия возвращена')).toBeInTheDocument();
    expect(screen.getByText(/tsc: error TS2345/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });

  it('asks the server to check again on "Проверить снова"', async () => {
    statusReply = () => status();
    const user = userEvent.setup();
    renderBanner();
    await screen.findByText('Доступна новая версия reports');

    await user.click(screen.getByRole('button', { name: 'Проверить снова' }));

    await vi.waitFor(() => expect(called('/update/status').some((request) => request.search.includes('refresh=1'))).toBe(true));
  });

  it('can be closed until the next release comes', async () => {
    statusReply = () => status();
    const user = userEvent.setup();
    renderBanner();
    await screen.findByText('Доступна новая версия reports');

    await user.click(screen.getByRole('button', { name: /закрыть|close/i }));

    expect(screen.queryByText('Доступна новая версия reports')).not.toBeInTheDocument();
  });

  describe('«Остановить и начать заново»', () => {
    const progressAt = (phase: UpdateProgressType['phase'], startedAgoMs: number, message = 'Скачиваю новую версию…'): UpdateProgressType => ({
      phase,
      message,
      releaseId: 'b'.repeat(64),
      startedAt: new Date(Date.now() - startedAgoMs).toISOString(),
      updatedAt: new Date().toISOString(),
    });

    it('shows how long the update has been going on, and offers to stop it', async () => {
      statusReply = () => status();
      progressReply = () => progressAt('downloading', 2 * 60 * 1000 + 5000);
      renderBanner();

      expect(await screen.findByText(/Идёт 2 мин 0\d с/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Остановить и начать заново' })).toBeInTheDocument();
    });

    it('asks first, and does nothing when the owner says no', async () => {
      statusReply = () => status();
      progressReply = () => progressAt('downloading', 60 * 1000);
      vi.stubGlobal('confirm', vi.fn(() => false));
      renderBanner();

      await userEvent.click(await screen.findByRole('button', { name: 'Остановить и начать заново' }));

      expect(called('/update/force')).toHaveLength(0);
      expect(called('/update/apply')).toHaveLength(0);
    });

    it('stops the update, and starts a new one as soon as the old one is over', async () => {
      statusReply = () => status();
      progressReply = () => progressAt('downloading', 5 * 60 * 1000);
      forceReply = () => {
        // what the server does: the status becomes final at once
        progressReply = () => progressAt('failed', 5 * 60 * 1000, 'Обновление остановлено вручную.');

        return { type: 'message', data: { stopped: ['скачивание'], rollingBack: false } };
      };
      vi.stubGlobal('confirm', vi.fn(() => true));
      renderBanner();

      await userEvent.click(await screen.findByRole('button', { name: 'Остановить и начать заново' }));

      await waitFor(() => expect(called('/update/apply')).toHaveLength(1), { timeout: 6000 });
      expect(called('/update/force')).toHaveLength(1);
      expect(requests.findIndex((r) => r.path.endsWith('/update/force'))).toBeLessThan(requests.findIndex((r) => r.path.endsWith('/update/apply')));
    });

    it('waits while the old files are being put back, and only then starts the new update', async () => {
      statusReply = () => status();
      progressReply = () => progressAt('installing', 5 * 60 * 1000, 'Устанавливаю зависимости reports…');
      forceReply = () => {
        progressReply = () => progressAt('rolling-back', 5 * 60 * 1000, 'Остановлено вручную — возвращаю файлы прежней версии…');

        return { type: 'message', data: { stopped: ['процесс обновления'], rollingBack: true } };
      };
      vi.stubGlobal('confirm', vi.fn(() => true));
      renderBanner();

      await userEvent.click(await screen.findByRole('button', { name: 'Остановить и начать заново' }));
      expect(await screen.findByText(/возвращаю файлы прежней версии/)).toBeInTheDocument();
      expect(called('/update/apply')).toHaveLength(0);

      progressReply = () => progressAt('rolled-back', 5 * 60 * 1000, 'Остановлено вручную, прежняя версия возвращена.');

      await waitFor(() => expect(called('/update/apply')).toHaveLength(1), { timeout: 8000 });
    });

    it('says why it could not stop, and does not start a new update', async () => {
      statusReply = () => status();
      progressReply = () => progressAt('downloading', 60 * 1000);
      forceReply = () => ({ type: 'error', data: 'Это git-репозиторий — reports обновляется через git pull' });
      vi.stubGlobal('confirm', vi.fn(() => true));
      renderBanner();

      await userEvent.click(await screen.findByRole('button', { name: 'Остановить и начать заново' }));

      expect(await screen.findByText(/Это git-репозиторий/)).toBeInTheDocument();
      expect(called('/update/apply')).toHaveLength(0);
    });
  });
  describe('back to the previous version', () => {
    const rollback = { available: true, reason: null, toVersion: '1.0.0', toReleaseId: 'a'.repeat(64), updatedAt: new Date().toISOString() };
    const applied = { releaseId: 'b'.repeat(64), shortId: 'bbbbbbbbbbbb', version: '1.1.0' };
    const justApplied = () => ({ phase: 'done', message: 'Обновлено', releaseId: 'b'.repeat(64), startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }) as UpdateProgressType;

    it('offers the way back next to «reports updated» and asks first', async () => {
      statusReply = () => status({ current: applied, rollback });
      progressReply = justApplied;
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      const user = userEvent.setup();

      renderBanner();
      await user.click(await screen.findByRole('button', { name: 'Вернуться на прошлую версию' }));

      expect(confirm).toHaveBeenCalledOnce();
      expect(called('/update/rollback')).toHaveLength(0);
    });

    it('starts the rollback once confirmed', async () => {
      statusReply = () => status({ current: applied, rollback });
      progressReply = justApplied;
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const user = userEvent.setup();

      renderBanner();
      await user.click(await screen.findByRole('button', { name: 'Вернуться на прошлую версию' }));

      await waitFor(() => expect(called('/update/rollback')).toHaveLength(1));
      expect(called('/update/rollback')[0].method).toBe('POST');
    });

    it('does not offer the way back when it is not possible', async () => {
      statusReply = () => status({ current: applied, rollback: { ...rollback, available: false, reason: 'копия неполна' } });
      progressReply = justApplied;

      renderBanner();
      await screen.findByText('reports обновлён');

      expect(screen.queryByRole('button', { name: 'Вернуться на прошлую версию' })).not.toBeInTheDocument();
    });

    it('says the previous version is back, not that the update failed', async () => {
      statusReply = () => status({ rollback: null });
      progressReply = () => ({ phase: 'rolled-back', action: 'rollback', message: 'Возвращена прошлая версия 1.0.0', releaseId: 'a'.repeat(64), startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }) as UpdateProgressType;

      renderBanner();

      expect(await screen.findByText('reports возвращён на прошлую версию')).toBeInTheDocument();
      expect(screen.queryByText(/Обновление не удалось/)).not.toBeInTheDocument();
    });
  });
});
