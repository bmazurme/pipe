import { render, screen } from '@testing-library/react';
import { ThemeProvider } from '@gravity-ui/uikit';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { store } from '../../store';
import { dashboardApi } from '../../store/api';
import { ReleasesCard } from './ReleasesCard';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const renderCard = () =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <ReleasesCard />
      </ThemeProvider>
    </Provider>,
  );

beforeEach(() => store.dispatch(dashboardApi.util.resetApiState()));
afterEach(() => vi.unstubAllGlobals());

describe('ReleasesCard', () => {
  it('lists each release with its result, short commit, the PRs in it and the reason', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json([
          { sha: '9781a0d'.padEnd(40, 'a'), previousSha: 'c823ea5', result: 'rolled_back', site: 'vm', detail: 'здоровье не прошло', prNumbers: [41, 42], at: new Date().toISOString() },
          { sha: '5ccd3be'.padEnd(40, 'b'), previousSha: '9781a0d', result: 'deployed', site: 'pi', detail: null, prNumbers: [], at: new Date(Date.now() - 3600_000).toISOString() },
        ]),
      ),
    );
    renderCard();

    expect(await screen.findByText('откатился')).toBeTruthy();
    expect(screen.getByText('9781a0d')).toBeTruthy();
    expect(screen.getByText(/#41, #42/)).toBeTruthy();
    expect(screen.getByText(/здоровье не прошло/)).toBeTruthy();
    expect(screen.getByText('выкачен')).toBeTruthy();
    expect(screen.getByText(/PR неизвестны/)).toBeTruthy();
    expect(screen.getByText('облако')).toBeTruthy();
    expect(screen.getByText('дом')).toBeTruthy();
  });

  it('shows the same release once per site that ran it', async () => {
    const at = new Date().toISOString();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json([
          { sha: '9781a0d'.padEnd(40, 'a'), previousSha: null, result: 'deployed', site: 'vm', detail: null, prNumbers: [41], at },
          { sha: '9781a0d'.padEnd(40, 'a'), previousSha: null, result: 'deployed', site: 'pi', detail: null, prNumbers: [41], at },
        ]),
      ),
    );
    renderCard();

    expect(await screen.findAllByText('9781a0d')).toHaveLength(2);
    expect(screen.getAllByText('выкачен')).toHaveLength(2);
  });

  it('names an unknown site as it came', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json([{ sha: '9781a0d'.padEnd(40, 'a'), previousSha: null, result: 'deployed', site: 'eu2', detail: null, prNumbers: [], at: new Date().toISOString() }])),
    );
    renderCard();

    expect(await screen.findByText('eu2')).toBeTruthy();
  });

  it('explains how reports start to arrive when there are none yet', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json([])));
    renderCard();

    expect(await screen.findByText(/Отчётов о релизах пока нет/)).toBeTruthy();
  });

  it('shows the error when the list cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: 'boom' }, 500)));
    renderCard();

    expect(await screen.findByText('Не удалось загрузить')).toBeTruthy();
  });
});
