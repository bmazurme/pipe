import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@gravity-ui/uikit';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { store } from '../../store';
import { improveApi } from '../../store/api';
import { reasonsText } from './improveLabels';
import { ProposalsSection } from './ProposalsSection';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const reasons = (over: object = {}) => ({ 'too-small': 0, wrong: 0, duplicate: 0, 'not-now': 0, 'already-done': 0, ...over });

const VIEW = {
  days: 90,
  proposals: {
    made: 10,
    accepted: 4,
    declined: 4,
    duplicate: 0,
    pending: 2,
    declinedByReason: reasons({ 'too-small': 3, wrong: 1 }),
    acceptedRate: 0.5,
    byCategory: [
      { category: 'security', made: 6, accepted: 2, declined: 3, duplicate: 0, pending: 1, declinedByReason: reasons({ 'too-small': 2, wrong: 1 }), acceptedRate: 0.4 },
      { category: 'tests', made: 4, accepted: 2, declined: 1, duplicate: 0, pending: 1, declinedByReason: reasons({ 'not-now': 1 }), acceptedRate: 0.67 },
    ],
  },
  closed: {
    total: 2,
    withReason: 1,
    byReason: reasons({ wrong: 1 }),
    recent: [
      { prNumber: 101, title: 'Cache the issue list', closedAt: '2026-11-20T10:00:00.000Z', reason: 'wrong' },
      { prNumber: 102, title: 'Add a timeout', closedAt: '2026-11-19T10:00:00.000Z', reason: null },
    ],
  },
};

const requests: Array<{ method: string; url: string; body: string }> = [];

const stub = (view: unknown = VIEW) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request) => {
      requests.push({ method: input.method, url: input.url, body: await input.clone().text() });

      return input.url.includes('close-reason') ? json({ prNumber: 102, title: 'Add a timeout', closedAt: null, reason: 'duplicate' }) : json(view);
    }),
  );

const renderSection = () =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <ProposalsSection days={90} />
      </ThemeProvider>
    </Provider>,
  );

beforeEach(() => {
  requests.length = 0;
  store.dispatch(improveApi.util.resetApiState());
});
afterEach(() => vi.unstubAllGlobals());

describe('ProposalsSection', () => {
  it('shows what was taken and turned down, by direction, with the reasons the owner gave', async () => {
    stub();
    renderSection();

    expect(await screen.findByText(/Предложений за период: 10; приняли 4, отклонили 4, ждут решения 2. Из решённых вы берёте 50 %/)).toBeTruthy();

    const security = screen.getByRole('row', { name: /Безопасность/ });

    expect(within(security).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['6', '2', '3', '40 %', '1', 'слишком мелко ×2, неверно ×1']);
    expect(within(screen.getByRole('row', { name: /Тесты/ })).getByText('не сейчас ×1')).toBeTruthy();
  });

  it('lists the pull requests closed without a merge with the reason chosen, or «not named»', async () => {
    stub();
    renderSection();

    expect(await screen.findByText('Закрыто без слияния: 2')).toBeTruthy();
    expect(screen.getByText(/Причину назвали у 1: неверно ×1/)).toBeTruthy();
    expect(screen.getByText('Cache the issue list')).toBeTruthy();
    expect(within(screen.getByRole('combobox', { name: 'Почему закрыт PR #101' })).getByText('Неверно')).toBeTruthy();
    expect(within(screen.getByRole('combobox', { name: 'Почему закрыт PR #102' })).getByText('причина не названа')).toBeTruthy();
  });

  it('one click on the reason saves it for that pull request', async () => {
    stub();
    renderSection();
    await screen.findByText('Закрыто без слияния: 2');

    await userEvent.click(screen.getByRole('combobox', { name: 'Почему закрыт PR #102' }));
    await userEvent.click(await screen.findByText('Дубликат'));

    await waitFor(() => expect(requests.some((request) => request.url.endsWith('/improve/quality/prs/102/close-reason'))).toBe(true));
    const saved = requests.find((request) => request.url.endsWith('/improve/quality/prs/102/close-reason'));

    expect(saved?.method).toBe('POST');
    expect(JSON.parse(saved?.body ?? '{}')).toEqual({ reason: 'duplicate' });
  });

  it('choosing «not named» takes the reason back (DELETE, no body)', async () => {
    stub();
    renderSection();
    await screen.findByText('Закрыто без слияния: 2');

    await userEvent.click(screen.getByRole('combobox', { name: 'Почему закрыт PR #101' }));
    await userEvent.click(await screen.findByRole('option', { name: 'причина не названа' }));

    await waitFor(() => expect(requests.some((request) => request.method === 'DELETE')).toBe(true));
    expect(requests.find((request) => request.method === 'DELETE')?.url).toMatch(/\/improve\/quality\/prs\/101\/close-reason$/);
  });

  it('says nothing when there is nothing to say, and nothing alarming when the answer is odd', async () => {
    stub({ ...VIEW, proposals: { ...VIEW.proposals, made: 0, byCategory: [] }, closed: { ...VIEW.closed, total: 0, recent: [] } });
    renderSection();
    await waitFor(() => expect(requests.length).toBeGreaterThan(0));

    expect(screen.queryByTestId('proposals-section')).toBeNull();

    store.dispatch(improveApi.util.resetApiState());
    stub({ unexpected: true });
    renderSection();
    await waitFor(() => expect(requests.length).toBeGreaterThan(1));

    expect(screen.queryByTestId('proposals-section')).toBeNull();
  });

  it('shows the proposals even when no pull request was ever closed', async () => {
    stub({ ...VIEW, closed: { total: 0, withReason: 0, byReason: reasons(), recent: [] } });
    renderSection();

    expect(await screen.findByText(/Предложений за период: 10/)).toBeTruthy();
    expect(screen.queryByText(/Закрыто без слияния/)).toBeNull();
  });
});

describe('reasonsText', () => {
  it('names the reasons with a count, commonest first, and leaves the empty ones out', () => {
    expect(reasonsText(reasons({ wrong: 1, 'too-small': 3 }))).toBe('слишком мелко ×3, неверно ×1');
    expect(reasonsText(reasons())).toBe('');
  });
});
