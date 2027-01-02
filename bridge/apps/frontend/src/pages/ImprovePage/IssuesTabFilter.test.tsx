import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { ThemeProvider } from '@gravity-ui/uikit';
import { MemoryRouter } from 'react-router-dom';

import { IssuesTab } from './IssuesTab';
import { store } from '../../store';
import { improveApi } from '../../store/api';

const makeIssue = (number: number, labels: string[]) => ({
  number,
  title: `Задача ${number}`,
  body: '',
  htmlUrl: `https://github.com/acme/repo/issues/${number}`,
  createdAt: new Date().toISOString(),
  labels,
  run: null,
});

const ISSUES = [
  makeIssue(1, ['loop', 'risk:low', 'category:security']),
  makeIssue(2, ['loop', 'risk:high', 'category:refactor']),
  makeIssue(3, ['loop']),
  makeIssue(4, ['loop', 'risk:low', 'category:docs']),
];

let batchBody: unknown;

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

function renderTab() {
  return render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <MemoryRouter initialEntries={['/improve?tab=issues']}>
          <IssuesTab configured />
        </MemoryRouter>
      </ThemeProvider>
    </Provider>,
  );
}

beforeEach(() => {
  batchBody = undefined;
  try {
    localStorage.clear();
  } catch {
    // not available
  }
  store.dispatch(improveApi.util.resetApiState());
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname.replace('/api/v1/', '');

      if (path === 'improve/issues') return json(ISSUES);
      if (path === 'improve/runs/batch') {
        batchBody = await request.clone().json().catch(() => undefined);

        return json({ started: [1, 4], skipped: [] });
      }

      return json({});
    }),
  );
});

describe('IssuesTab label filter', () => {
  it('shows the category and risk chips of a row', async () => {
    renderTab();
    await screen.findByRole('checkbox', { name: 'Выбрать #1' });

    expect(screen.getAllByText('risk:low').length).toBeGreaterThan(0);
    expect(screen.getAllByText('category:security').length).toBeGreaterThan(0);
  });

  it('starts only the shown issues, drops hidden selected ones, and remembers the choice', async () => {
    const user = userEvent.setup();

    renderTab();
    await user.click(await screen.findByRole('checkbox', { name: 'Выбрать #2' }));
    await user.click(screen.getByRole('checkbox', { name: 'Выбрать #1' }));

    await user.click(screen.getByText('Риск:').closest('button') as HTMLElement);
    await user.click(await screen.findByText('low'));

    await waitFor(() => expect(screen.queryByRole('checkbox', { name: 'Выбрать #2' })).toBeNull());
    expect(screen.queryByRole('checkbox', { name: 'Выбрать #3' })).toBeNull();
    expect(localStorage.getItem('improve.issues.risk')).toBe('low');

    await user.click(screen.getByRole('button', { name: /Запустить выбранные \(1\)/ }));
    await waitFor(() => expect(batchBody).toMatchObject({ issueNumbers: [1] }));

    await user.click(screen.getByRole('button', { name: /Запустить 2 старых/ }));
    await waitFor(() => expect(batchBody).toMatchObject({ issueNumbers: [1, 4] }));
  });

  it('reads the stored filter on mount and offers a reset when it hides everything', async () => {
    const user = userEvent.setup();

    localStorage.setItem('improve.issues.risk', 'medium');
    renderTab();

    expect(await screen.findByText('Фильтр скрыл все задачи')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Сбросить фильтр' }));
    expect(await screen.findByRole('checkbox', { name: 'Выбрать #3' })).toBeTruthy();
    expect(localStorage.getItem('improve.issues.risk')).toBe('all');
  });
});
