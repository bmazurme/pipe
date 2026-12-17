import { render, screen, within } from '@testing-library/react';
import { ThemeProvider } from '@gravity-ui/uikit';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { store } from '../../store';
import { improveApi } from '../../store/api';
import { CostSection } from './CostSection';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const VIEW = {
  days: 30,
  runs: 12,
  priced: 10,
  totalUsd: 20,
  wastedUsd: 8,
  wastedShare: 0.4,
  byKind: [
    { kind: 'issue', runs: 8, usd: 17 },
    { kind: 'analysis', runs: 2, usd: 3 },
  ],
  byModel: [
    { model: 'opus', runs: 4, priced: 4, usd: 14, wastedUsd: 6, avgUsd: 3.5 },
    { model: 'qwen', runs: 2, priced: 0, usd: 0, wastedUsd: 0, avgUsd: null },
  ],
  wastedByCause: [{ category: 'check', label: 'Проверка перед PR не прошла', runs: 3, usd: 8 }],
  byWeek: [],
  lastWeekUsd: 6,
  previousWeekUsd: 4,
  priciest: [{ runId: 9, issueNumber: 41, kind: 'issue', model: 'opus', status: 'failed', usd: 5.5, at: '2026-12-15T10:00:00.000Z' }],
};

const stub = (body: unknown, status = 200) => vi.stubGlobal('fetch', vi.fn(async () => json(body, status)));

const renderSection = () =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <CostSection days={30} />
      </ThemeProvider>
    </Provider>,
  );

beforeEach(() => store.dispatch(improveApi.util.resetApiState()));
afterEach(() => vi.unstubAllGlobals());

describe('CostSection', () => {
  it('shows the total, what went to waste, the week against the week before, and the table by model', async () => {
    stub(VIEW);
    renderSection();

    const section = await screen.findByTestId('cost-section');

    expect(within(section).getByText(/\$20 за период по 10 из 12 запусков/)).toBeInTheDocument();
    expect(within(section).getByText(/Впустую: \$8\.00 \(40 %\)/)).toBeInTheDocument();
    expect(within(section).getByTestId('cost-weeks')).toHaveTextContent('Последние 7 дней: $6.00, прошлые 7 — $4.00 (+50 %)');
    expect(within(section).getByRole('row', { name: /opus 4 \$14 \$3\.50 \$6\.00/ })).toBeInTheDocument();
    // a model that reported no cost is not shown as free
    expect(within(section).getByRole('row', { name: /qwen 2 — — —/ })).toBeInTheDocument();
    expect(within(section).getByTestId('cost-kinds')).toHaveTextContent('Задачи — $17, Анализ — $3.00');
    expect(within(section).getByTestId('cost-causes')).toHaveTextContent('Проверка перед PR не прошла — $8.00 (3)');
    expect(within(section).getByTestId('cost-priciest')).toHaveTextContent('#9 (задача #41), opus — $5.50');
  });

  it('has no warning about waste when nothing was wasted', async () => {
    stub({ ...VIEW, wastedUsd: 0, wastedShare: 0, wastedByCause: [] });
    renderSection();

    await screen.findByTestId('cost-section');

    expect(screen.queryByText(/Впустую:/)).not.toBeInTheDocument();
  });

  it('is not shown when no run reported a cost, or when the answer failed', async () => {
    stub({ ...VIEW, priced: 0 });
    const { container, unmount } = renderSection();

    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    expect(container.querySelector('[data-testid="cost-section"]')).toBeNull();
    unmount();

    store.dispatch(improveApi.util.resetApiState());
    stub({ message: 'boom' }, 500);
    const failed = renderSection();

    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    expect(failed.container.querySelector('[data-testid="cost-section"]')).toBeNull();
  });
});
