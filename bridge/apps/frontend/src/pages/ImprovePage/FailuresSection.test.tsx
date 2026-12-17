import { render, screen, within } from '@testing-library/react';
import { ThemeProvider } from '@gravity-ui/uikit';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { store } from '../../store';
import { improveApi } from '../../store/api';
import { FailuresSection } from './FailuresSection';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const VIEW = {
  days: 90,
  runs: 20,
  failed: 5,
  failureRate: 0.25,
  categories: [
    {
      category: 'check',
      label: 'Проверка перед PR не прошла',
      advice: 'Код не прошёл lint/тесты в песочнице worker.',
      count: 4,
      share: 0.8,
      lastWeek: 3,
      examples: [{ runId: 7, issueNumber: 12, model: 'sonnet', at: '2026-12-15T10:00:00.000Z', error: 'Проверка перед PR не прошла: lint' }],
    },
    { category: 'infra', label: 'Сбой инфраструктуры', advice: 'Worker потерян.', count: 1, share: 0.2, lastWeek: 0, examples: [] },
  ],
  byModel: [
    { model: 'sonnet', runs: 15, failed: 4, failureRate: 0.2667 },
    { model: 'haiku', runs: 5, failed: 1, failureRate: 0.2 },
  ],
  repeating: ['«Проверка перед PR не прошла» — 3 раза за 7 дней. Код не прошёл lint/тесты.'],
};

const stub = (body: unknown, status = 200) => vi.stubGlobal('fetch', vi.fn(async () => json(body, status)));

const renderSection = () =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <FailuresSection days={90} />
      </ThemeProvider>
    </Provider>,
  );

beforeEach(() => store.dispatch(improveApi.util.resetApiState()));
afterEach(() => vi.unstubAllGlobals());

describe('FailuresSection', () => {
  it('shows the failure rate, the repeating cause on top, each cause with advice and examples', async () => {
    stub(VIEW);
    renderSection();

    expect(await screen.findByText(/Упало 5 из 20 запусков за период \(25 %\)/)).toBeTruthy();
    expect(screen.getByText(/3 раза за 7 дней/)).toBeTruthy();

    const check = screen.getByTestId('failure-check');

    expect(within(check).getByText(/Проверка перед PR не прошла: 4 \(80 %\), за 7 дней — 3/)).toBeTruthy();
    expect(within(check).getByText(/Что делать: Код не прошёл lint/)).toBeTruthy();
    expect(within(check).getByText(/#7 \(задача #12\), sonnet/)).toBeTruthy();
    expect(within(screen.getByTestId('failure-infra')).queryByText(/за 7 дней/)).toBeNull();
  });

  it('shows the failure rate per model', async () => {
    stub(VIEW);
    renderSection();

    const row = await screen.findByRole('row', { name: /sonnet/ });

    expect(within(row).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['15', '4', '27 %']);
  });

  it('renders nothing when nothing failed or the request fails', async () => {
    stub({ ...VIEW, failed: 0, categories: [], byModel: [], repeating: [], failureRate: 0 });
    const { container, unmount } = renderSection();

    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    expect(container.querySelector('[data-testid="failures-section"]')).toBeNull();
    unmount();

    store.dispatch(improveApi.util.resetApiState());
    stub({ message: 'boom' }, 500);
    const second = renderSection();

    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    expect(second.container.querySelector('[data-testid="failures-section"]')).toBeNull();
  });
});
