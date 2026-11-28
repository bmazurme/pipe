import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@gravity-ui/uikit';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { store } from '../../store';
import { improveApi, type ImproveRun } from '../../store/api';
import { RunPlanCard } from './RunPlanCard';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const RUN: Pick<ImproveRun, 'id' | 'plan'> = {
  id: 4,
  plan: {
    summary: 'Add the endpoint and the page.',
    steps: [
      { title: 'Add the endpoint', files: ['bridge/a.ts'], check: 'a.spec.ts passes' },
      { title: 'Add the page', files: [], check: '' },
    ],
    risks: ['The route name is a guess'],
    tier: 3,
  },
};

let calls: string[];
let respond: () => Response;

beforeEach(() => {
  calls = [];
  respond = () => json({ id: 4, status: 'preparing' });
  store.dispatch(improveApi.util.resetApiState());
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request) => {
      calls.push(`${request.method} ${new URL(request.url).pathname.replace('/api/v1/', '')}`);

      return respond();
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const renderCard = (run = RUN) =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <RunPlanCard run={run} />
      </ThemeProvider>
    </Provider>,
  );

describe('RunPlanCard', () => {
  it('shows the summary, the steps with their files and checks, and the risks', () => {
    renderCard();

    expect(screen.getByText('Add the endpoint and the page.')).toBeTruthy();
    expect(screen.getByText('Add the endpoint')).toBeTruthy();
    expect(screen.getByText('файлы: bridge/a.ts')).toBeTruthy();
    expect(screen.getByText('готово, когда: a.spec.ts passes')).toBeTruthy();
    expect(screen.getByText('Add the page')).toBeTruthy();
    expect(screen.getByText('The route name is a guess')).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('«Выполнять по плану» approves it, and nothing else is asked', async () => {
    const user = userEvent.setup();

    renderCard();
    await user.click(screen.getByRole('button', { name: 'Выполнять по плану запуск #4' }));

    await waitFor(() => expect(calls).toEqual(['POST improve/runs/4/plan/approve']));
  });

  it('«Отклонить» declines it', async () => {
    const user = userEvent.setup();

    renderCard();
    await user.click(screen.getByRole('button', { name: 'Отклонить план запуска #4' }));

    await waitFor(() => expect(calls).toEqual(['POST improve/runs/4/plan/reject']));
  });

  it('says why when the answer is refused (a plan already decided elsewhere, say in Telegram)', async () => {
    const user = userEvent.setup();

    respond = () => json({ message: 'План уже решён или запуск остановлен' }, 409);
    renderCard();
    await user.click(screen.getByRole('button', { name: 'Выполнять по плану запуск #4' }));

    expect(await screen.findByText('План уже решён или запуск остановлен')).toBeTruthy();
  });

  it('shows nothing for a run without a written plan', () => {
    const { container } = renderCard({ id: 4, plan: { tier: 3 } });

    expect(container.textContent).toBe('');
  });
});
