import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '@gravity-ui/uikit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IncomePage } from './IncomePage';
import { changesOf, draftOf, moveModel, problemsOf } from './settingsForm';
import { store } from '../../store';
import { incomeApi } from '../../store/api';

type Sent = { method: string; path: string; body: unknown };
let sent: Sent[];
let overview: Record<string, unknown>;
let checkAnswer: Record<string, unknown>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const settings = () => ({
  enabled: true,
  hoursPerWeek: 10,
  minHourlyRate: null,
  minProjectBudget: null,
  remote: 'preferred' as const,
  models: ['haiku', 'deepseek', 'qwen', 'gpt'],
  weeklyLlmLimit: 300,
  digestHour: 10,
  digestSize: 5,
  ideasWeekday: 1,
  timezone: 'Europe/Moscow',
});

beforeEach(() => {
  sent = [];
  overview = {
    settings: settings(),
    dictionary: [{ id: 1, term: 'bmazurme', placeholder: 'ANON_1', enabled: true }],
    notes: [
      {
        id: 3,
        text: 'не предлагать 1С',
        source: 'page',
        createdAt: '2026-12-27T10:00:00.000Z',
      },
    ],
    modelChoices: ['sonnet', 'opus', 'haiku', 'gpt', 'deepseek', 'qwen', 'codex'],
  };
  checkAnswer = { text: 'профиль ANON_1', replaced: 1, leaks: [] };
  store.dispatch(incomeApi.util.resetApiState());
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname.replace('/api/v1/', '');

      if (request.method !== 'GET') {
        const type = request.headers.get('content-type') ?? '';
        const body = type.includes('json') ? await request.clone().json() : null;

        sent.push({ method: request.method, path, body });

        if (path === 'income/check') return json(checkAnswer);
        if (request.method === 'DELETE') return new Response(null, { status: 204 });

        return json({}, request.method === 'POST' ? 201 : 200);
      }

      if (path === 'income/overview') return json(overview);

      return json({ message: `unexpected ${path}` }, 404);
    }),
  );
});

function renderPage(tab = '') {
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <MemoryRouter initialEntries={[`/income${tab ? `?tab=${tab}` : ''}`]}>
          <IncomePage />
        </MemoryRouter>
      </ThemeProvider>
    </Provider>,
  );
}

describe('IncomePage — context', () => {
  it('lists the owner’s rules and adds a new one', async () => {
    renderPage();

    expect(await screen.findByText('не предлагать 1С')).toBeTruthy();

    await userEvent.type(screen.getByRole('textbox', { name: 'Новое правило' }), 'интересны embedded');
    await userEvent.click(screen.getByRole('button', { name: 'Добавить' }));

    await waitFor(() =>
      expect(sent).toContainEqual({
        method: 'POST',
        path: 'income/notes',
        body: { text: 'интересны embedded' },
      }),
    );
  });

  it('removes a rule', async () => {
    renderPage();

    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Удалить правило: не предлагать 1С',
      }),
    );

    await waitFor(() =>
      expect(sent).toContainEqual({
        method: 'DELETE',
        path: 'income/notes/3',
        body: null,
      }),
    );
  });
});

describe('IncomePage — dictionary', () => {
  it('shows the words with their placeholders and adds one without a placeholder (the server makes one)', async () => {
    renderPage('dictionary');

    expect(await screen.findByText('bmazurme')).toBeTruthy();
    expect(screen.getByText('ANON_1')).toBeTruthy();

    await userEvent.type(screen.getByRole('textbox', { name: 'Слово' }), 'ntlstl');
    await userEvent.click(screen.getByRole('button', { name: 'Добавить' }));

    await waitFor(() =>
      expect(sent).toContainEqual({
        method: 'POST',
        path: 'income/dictionary',
        body: { term: 'ntlstl' },
      }),
    );
  });

  it('shows what a model would see, and warns when a word survived', async () => {
    renderPage('dictionary');

    await userEvent.type(await screen.findByRole('textbox', { name: 'Текст для проверки' }), 'профиль bmazurme');
    await userEvent.click(screen.getByRole('button', { name: 'Проверить' }));

    expect(await screen.findByText('Можно отправлять: заменено слов — 1.')).toBeTruthy();
    expect(screen.getByLabelText('Что увидит модель').textContent).toBe('профиль ANON_1');

    checkAnswer = { text: 'bmazurme_x', replaced: 0, leaks: ['b…e (8)'] };
    await userEvent.click(screen.getByRole('button', { name: 'Проверить' }));

    expect(await screen.findByText('Такой текст не будет отправлен')).toBeTruthy();
    expect(screen.getByText(/b…e \(8\)/)).toBeTruthy();
  });
});

describe('IncomePage — settings', () => {
  it('sends only what changed, with an empty minimum as «no limit»', async () => {
    overview = {
      ...overview,
      settings: { ...settings(), minHourlyRate: 2000 },
    };
    renderPage('settings');

    const hours = await screen.findByRole('spinbutton', {
      name: 'Часов в неделю на новое',
    });

    await userEvent.clear(hours);
    await userEvent.type(hours, '6');
    await userEvent.clear(screen.getByRole('spinbutton', { name: 'Минимальная ставка, ₽/ч' }));
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() =>
      expect(sent).toContainEqual({
        method: 'PATCH',
        path: 'income/settings',
        body: { hoursPerWeek: 6, minHourlyRate: null },
      }),
    );
  });
});

describe('IncomePage — pool of models', () => {
  it('warns when only one model is left in the pool', async () => {
    overview = { ...overview, settings: { ...settings(), models: ['haiku'] } };
    renderPage('settings');

    expect(await screen.findByText(/В пуле одна модель/)).toBeTruthy();
  });
});

describe('settingsForm', () => {
  it('finds nothing to send for untouched settings and flags values out of range', () => {
    const saved = settings();
    const draft = draftOf(saved);

    expect(changesOf(saved, draft)).toEqual({});
    expect(problemsOf(draft)).toEqual([]);
    expect(problemsOf({ ...draft, hoursPerWeek: '0', digestHour: '24' })).toHaveLength(2);
  });

  it('moves a model within the pool and not past its ends', () => {
    expect(moveModel(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveModel(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
  });
});
