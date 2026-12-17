import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { ThemeProvider, ToasterComponent, ToasterProvider, Toaster } from '@gravity-ui/uikit';
import type { RollbackInfoType, UpdateStatusType } from '@reports/shared';

import { store } from '../../store';
import { reportsApi } from '../../store/api';
import RollbackSection from './rollback-section';

let rollback: RollbackInfoType | null;
let posts: string[];

const status = (): UpdateStatusType => ({
  current: { releaseId: 'a'.repeat(64), shortId: 'aaaaaaaaaaaa', version: '1.1.0' },
  latest: null,
  updateAvailable: false,
  checkedAt: new Date().toISOString(),
  error: null,
  selfUpdate: { available: true, reason: null },
  rollback,
});

beforeEach(() => {
  store.dispatch(reportsApi.util.resetApiState());
  posts = [];
  rollback = { available: true, reason: null, toVersion: '1.0.0', toReleaseId: 'z'.repeat(64), updatedAt: '2026-10-20T09:00:00.000Z' };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request) => {
      if (new URL(request.url).pathname.endsWith('/update/rollback')) {
        posts.push(request.method);

        return Response.json({ type: 'message', data: { toVersion: '1.0.0' } });
      }

      return Response.json({ type: 'message', data: status() });
    }),
  );
});

const renderSection = () =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <ToasterProvider toaster={new Toaster()}>
          <RollbackSection />
          <ToasterComponent />
        </ToasterProvider>
      </ThemeProvider>
    </Provider>,
  );

describe('RollbackSection', () => {
  it('shows nothing when no update was made here', async () => {
    rollback = null;
    const { container } = renderSection();

    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('says what it would go back to and starts the rollback after the confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const user = userEvent.setup();

    renderSection();
    expect(await screen.findByText(/вернётся 1\.0\.0/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Вернуться на прошлую версию' }));

    await waitFor(() => expect(posts).toEqual(['POST']));
  });

  it('does not start without the confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const user = userEvent.setup();

    renderSection();
    await user.click(await screen.findByRole('button', { name: 'Вернуться на прошлую версию' }));

    expect(posts).toEqual([]);
  });

  it('explains why the way back is closed, with the button disabled', async () => {
    rollback = { available: false, reason: 'копия неполна', toVersion: '1.0.0', toReleaseId: 'z'.repeat(64), updatedAt: null };

    renderSection();

    expect(await screen.findByText(/Вернуться нельзя: копия неполна/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Вернуться на прошлую версию' })).toBeDisabled();
  });
});
