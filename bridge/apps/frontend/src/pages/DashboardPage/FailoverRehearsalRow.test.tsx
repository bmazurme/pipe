import { render, screen } from '@testing-library/react';
import { ThemeProvider } from '@gravity-ui/uikit';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { store } from '../../store';
import { dashboardApi, type DashboardRehearsal } from '../../store/api';
import { FailoverRehearsalRow } from './FailoverRehearsalRow';
import { rehearsalFacts } from './rehearsalFacts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const daysBack = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

const GOOD: DashboardRehearsal = {
  status: 'ok',
  reasons: [],
  lastAt: daysBack(2),
  lastOkAt: daysBack(2),
  direction: 'to-vm',
  failed: [],
  nextDueAt: daysBack(-5),
  recent: [
    {
      ranAt: daysBack(2),
      host: 'mac',
      ok: true,
      leader: 'pi',
      direction: 'to-vm',
      seconds: 40,
      checks: [
        { name: 'switch', ok: true, detail: null },
        { name: 'red-secrets', ok: true, detail: null },
      ],
    },
  ],
};

const renderRow = () =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <FailoverRehearsalRow />
      </ThemeProvider>
    </Provider>,
  );

beforeEach(() => store.dispatch(dashboardApi.util.resetApiState()));
afterEach(() => vi.unstubAllGlobals());

describe('rehearsalFacts', () => {
  it('says which move was rehearsed and what was fine', () => {
    expect(rehearsalFacts(GOOD)).toEqual(['репетировали переезд с дома на облако', 'в порядке: плановый переезд, секреты на red']);
  });

  it('leaves out what failed and says nothing before the first run', () => {
    const refused: DashboardRehearsal = {
      ...GOOD,
      recent: [{ ...GOOD.recent[0], ok: false, direction: 'to-pi', checks: [{ name: 'switch', ok: false, detail: 'REFUSED: x' }, { name: 'age-key', ok: true, detail: null }] }],
    };

    expect(rehearsalFacts(refused)).toEqual(['репетировали переезд с облака домой', 'в порядке: ключ age']);
    expect(rehearsalFacts({ ...GOOD, recent: [] })).toEqual([]);
  });
});

describe('FailoverRehearsalRow', () => {
  it('says when the move was last rehearsed and what the run looked at', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(GOOD)));
    renderRow();

    expect(await screen.findByText('переезд репетировали 2 дня назад')).toBeTruthy();
    expect(screen.getByText(/репетировали переезд с дома на облако/)).toBeTruthy();
  });

  it('is explicit when it was never done', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ...GOOD, status: 'warn', reasons: ['Репетиция переезда ещё ни разу не проводилась'], lastAt: null, lastOkAt: null, direction: null, recent: [] })));
    renderRow();

    expect(await screen.findByText('переезд не репетировали')).toBeTruthy();
    expect(screen.getByText('Репетиция переезда ещё ни разу не проводилась')).toBeTruthy();
  });

  it('shows why the move would be refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ...GOOD, status: 'bad', reasons: ['плановый переезд: REFUSED: образы не по digest'] })));
    renderRow();

    expect(await screen.findByText('плановый переезд: REFUSED: образы не по digest')).toBeTruthy();
  });

  it('renders nothing when the request fails (the tile above it already has its own error)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: 'boom' }, 500)));
    renderRow();

    await vi.waitFor(() => expect(screen.queryByTestId('failover-rehearsal')).toBeNull());
  });
});
