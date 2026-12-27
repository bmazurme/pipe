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
let profile: Record<string, unknown>;
let importAnswer: unknown;
let ideasAnswer: Record<string, unknown>;
let grantsAnswer: Record<string, unknown>;
let marketAnswer: Record<string, unknown>;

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
  profileText: 'Инженер',
  githubLogins: ['bmazurme'],
  ideasPerRun: 4,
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
    assets: [{ id: 7, name: 'pipe', kind: 'project', url: 'https://github.com/bmazurme/pipe', description: 'конвейер', status: 'active', source: 'github' }],
    modelChoices: ['sonnet', 'opus', 'haiku', 'gpt', 'deepseek', 'qwen', 'codex'],
  };
  checkAnswer = { text: 'профиль ANON_1', replaced: 1, leaks: [] };
  ideasAnswer = {
    ideas: [
      {
        id: 11,
        title: 'Корпуса под заказ',
        problem: 'Малым сериям нужны корпуса',
        audience: 'Мастерские',
        whyOwner: 'Voron и Fusion',
        firstStep: 'Три образца',
        validation: 'Написать 10 мастерским',
        revenue: 'от 3000 ₽',
        effortHours: 20,
        status: 'new',
        feedbackNote: null,
        parentId: null,
        iteration: 1,
        model: 'haiku',
        trigger: 'schedule',
        createdAt: '2026-12-28T08:00:00.000Z',
      },
      {
        id: 12,
        title: 'Курсы по САПР',
        problem: 'p',
        audience: '',
        whyOwner: '',
        firstStep: '',
        validation: '',
        revenue: '',
        effortHours: null,
        status: 'disliked',
        feedbackNote: 'не хочу преподавать',
        parentId: null,
        iteration: 1,
        model: 'haiku',
        trigger: 'schedule',
        createdAt: '2026-12-28T08:00:00.000Z',
      },
    ],
    running: false,
    lastAt: '2026-12-28T08:01:00.000Z',
    lastStatus: 'по расписанию: ответила haiku',
    budget: { week: '2026-12-28', used: 3, limit: 300 },
  };
  grantsAnswer = {
    grants: [
      {
        id: 1,
        source: 'nlnet',
        title: 'NLnet: приём заявок до 3 января 2027 г.',
        url: 'https://nlnet.nl/propose/',
        summary: 'Фонды: Restack Fund, CodeSupply Fund.',
        status: 'January 3, 2027',
        isOpen: true,
        deadline: '2027-01-03',
        seenAt: '2026-12-27T12:00:00.000Z',
        openedAt: '2026-12-27T12:00:00.000Z',
        mark: 'new',
      },
      {
        id: 2,
        source: 'fasie',
        title: 'ФАСИЕ — Старт-1',
        url: 'https://fasie.ru/programs/programma-start/',
        summary: 'до 5 млн рублей',
        status: 'Приём заявок завершён.',
        isOpen: false,
        deadline: null,
        seenAt: '2026-12-27T12:00:00.000Z',
        openedAt: null,
        mark: 'new',
      },
    ],
    sources: [
      {
        key: 'nlnet',
        name: 'NLnet',
        homepage: 'https://nlnet.nl/propose/',
        lastAttemptAt: '2026-12-27T12:00:00.000Z',
        lastOkAt: '2026-12-27T12:00:00.000Z',
        lastError: null,
        items: 1,
      },
      {
        key: 'ngi',
        name: 'NGI (EU)',
        homepage: 'https://ngi.eu/opencalls/',
        lastAttemptAt: '2026-12-27T12:00:00.000Z',
        lastOkAt: null,
        lastError: 'напрямую: fetch failed',
        items: 0,
      },
    ],
  };
  marketAnswer = {
    jobsNow: 120,
    jobsBefore: 90,
    worldwideShare: 0.1,
    hasTrend: true,
    terms: [
      { key: 'devops', label: 'DevOps / SRE', countNow: 25, shareNow: 0.21, countBefore: 20, shareBefore: 0.22, change: -0.01, inProfile: false },
      { key: 'llm', label: 'LLM / GenAI', countNow: 18, shareNow: 0.15, countBefore: 6, shareBefore: 0.07, change: 0.08, inProfile: true },
      { key: 'cobol', label: 'COBOL', countNow: 0, shareNow: 0, countBefore: 0, shareBefore: 0, change: 0, inProfile: false },
    ],
    sources: [
      { key: 'remotive', name: 'Remotive', homepage: 'https://remotive.com/remote-jobs', lastOkAt: '2026-12-27T12:00:00.000Z', lastError: null, items: 11 },
      { key: 'himalayas', name: 'Himalayas', homepage: 'https://himalayas.app/jobs', lastOkAt: null, lastError: 'напрямую: ответил 503', items: 0 },
    ],
  };
  importAnswer = [
    { login: 'bmazurme', added: 2, known: 1, error: null },
    { login: 'ghost', added: 0, known: 0, error: 'На GitHub нет аккаунта «ghost»' },
  ];
  profile = {
    usedSource: 'Vector',
    updatedAt: '2026-12-20T00:00:00.000Z',
    skills: [{ name: 'Железо и САПР', area: 'Техническая компетенция', level: 4, confidence: 0.5 }],
    directions: [{ horizonYears: 1, name: 'IoT / embedded', fit: 0.62, demand: 0.4, momentum: 0.1 }],
    sources: [{ name: 'Vector', state: 'ok', error: null }],
    preview: { text: 'Навыки…\nО себе: Инженер, ANON_1', replaced: 1, leaks: [] },
  };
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
        if (path === 'income/assets/import-github') return json(importAnswer);
        if (path === 'income/market/check') return json([{ key: 'remotive', ok: true, seen: 11, added: 3, error: null }]);
        if (path === 'income/grants/check') return json([{ key: 'nlnet', ok: true, items: 1, opened: 0, error: null }]);
        if (path === 'income/ideas/generate' || path.endsWith('/develop')) return new Response(null, { status: 202 });
        if (request.method === 'DELETE') return new Response(null, { status: 204 });

        return json({}, request.method === 'POST' ? 201 : 200);
      }

      if (path === 'income/overview') return json(overview);
      if (path === 'income/profile') return json(profile);
      if (path === 'income/ideas') return json(ideasAnswer);
      if (path === 'income/grants') return json(grantsAnswer);
      if (path === 'income/market') return json(marketAnswer);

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

describe('IncomePage — ideas', () => {
  it('opens on the ideas: new and 👍 ones, the last run and the week’s budget', async () => {
    renderPage();

    expect(await screen.findByText('Корпуса под заказ')).toBeTruthy();
    expect(screen.queryByText('Курсы по САПР')).toBeNull();
    expect(screen.getByText(/по расписанию: ответила haiku/)).toBeTruthy();
    expect(screen.getByText('Запросов к моделям на этой неделе: 3 из 300')).toBeTruthy();
    expect(screen.getByText('≈ 20 ч')).toBeTruthy();
  });

  it('marks 👎 with the owner’s word why, and develops an idea with a request', async () => {
    renderPage();

    const note = await screen.findByRole('textbox', { name: 'Корпуса под заказ: комментарий' });

    await userEvent.type(note, 'дорого');
    await userEvent.click(screen.getByRole('button', { name: 'Корпуса под заказ: не нравится' }));

    await waitFor(() => expect(sent).toContainEqual({ method: 'PATCH', path: 'income/ideas/11', body: { status: 'disliked', note: 'дорого' } }));

    await userEvent.click(screen.getByRole('button', { name: 'Развить' }));

    await waitFor(() => expect(sent).toContainEqual({ method: 'POST', path: 'income/ideas/11/develop', body: { note: 'дорого' } }));
  });

  it('starts a run by the button and says a model is working while it runs', async () => {
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Придумать сейчас' }));
    await waitFor(() => expect(sent).toContainEqual({ method: 'POST', path: 'income/ideas/generate', body: null }));

    ideasAnswer = { ...ideasAnswer, running: true };
    store.dispatch(incomeApi.util.invalidateTags(['IncomeIdeas']));

    expect(await screen.findByText(/Модель придумывает идеи/)).toBeTruthy();
  });

  it('shows the 👎 ones with the owner’s reason under their filter', async () => {
    renderPage();

    await userEvent.click(await screen.findByRole('radio', { name: '👎' }));

    expect(await screen.findByText('Курсы по САПР')).toBeTruthy();
    expect(screen.getByText('не хочу преподавать')).toBeTruthy();
  });
});

describe('IncomePage — market', () => {
  it('shows the counts, each board’s state, the terms by share with their change, and marks the owner’s', async () => {
    renderPage('market');

    expect(await screen.findByText(/Новых вакансий за 4 недели: 120/)).toBeTruthy();
    expect(screen.getByText('напрямую: ответил 503')).toBeTruthy();
    expect(screen.getByText('LLM / GenAI ★')).toBeTruthy();
    expect(screen.getByText('+8 п.п.')).toBeTruthy();
    expect(screen.queryByText('COBOL')).toBeNull();
  });

  it('sorts by rising, and reads the boards on demand', async () => {
    renderPage('market');

    await userEvent.click(await screen.findByRole('radio', { name: 'растёт' }));
    expect(screen.queryByText('DevOps / SRE')).toBeNull();
    expect(screen.getByText('LLM / GenAI ★')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Прочитать сейчас' }));
    expect(await screen.findByText(/remotive — 11, новых 3/)).toBeTruthy();
  });
});

describe('IncomePage — grants', () => {
  it('shows the open calls with their deadline, and each source with its state — a broken one with its reason', async () => {
    renderPage('grants');

    expect(await screen.findByRole('link', { name: 'NLnet: приём заявок до 3 января 2027 г.' })).toBeTruthy();
    expect(screen.queryByText('ФАСИЕ — Старт-1')).toBeNull();
    expect(screen.getByText('до 3 января 2027 г.')).toBeTruthy();
    expect(screen.getByText('не читается')).toBeTruthy();
    expect(screen.getByText('напрямую: fetch failed')).toBeTruthy();
  });

  it('marks a call as interesting and checks the sources on demand', async () => {
    renderPage('grants');

    await userEvent.click(await screen.findByRole('button', { name: 'Интересно' }));
    await waitFor(() => expect(sent).toContainEqual({ method: 'PATCH', path: 'income/grants/1', body: { mark: 'interesting' } }));

    await userEvent.click(screen.getByRole('button', { name: 'Проверить сейчас' }));
    expect(await screen.findByText(/nlnet — 1, открылось 0/)).toBeTruthy();
  });

  it('shows closed calls under «все»', async () => {
    renderPage('grants');

    await userEvent.click(await screen.findByRole('radio', { name: 'все' }));

    expect(await screen.findByText('ФАСИЕ — Старт-1')).toBeTruthy();
    expect(screen.getByText('Источник говорит: Приём заявок завершён.')).toBeTruthy();
  });
});

describe('IncomePage — profile', () => {
  it('shows where the profile came from, the skills, the owner’s words and what a model will see', async () => {
    renderPage('profile');

    expect(await screen.findByText('Железо и САПР')).toBeTruthy();
    expect(screen.getByText('используется')).toBeTruthy();
    expect(screen.getByText('через 1 г.: IoT / embedded')).toBeTruthy();
    expect(screen.getByLabelText('Профиль для модели').textContent).toContain('ANON_1');

    const own = screen.getByRole('textbox', { name: 'О себе' });

    await userEvent.type(own, ', 17 лет');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(sent).toContainEqual({ method: 'PATCH', path: 'income/settings', body: { profileText: 'Инженер, 17 лет' } }));
  });

  it('says which source failed, and that the owner’s text is what is left', async () => {
    profile = {
      ...profile,
      usedSource: null,
      skills: [],
      directions: [],
      sources: [{ name: 'Vector', state: 'failed', error: 'db down' }],
      preview: { text: 'bmazurme_x', replaced: 0, leaks: ['b…e (8)'] },
    };
    renderPage('profile');

    expect(await screen.findByText('не отвечает')).toBeTruthy();
    expect(screen.getByText('db down')).toBeTruthy();
    expect(screen.getByText(/модели получат ваш текст и активы/)).toBeTruthy();
    expect(screen.getByText('Профиль не будет отправлен')).toBeTruthy();
  });
});

describe('IncomePage — assets', () => {
  it('lists the assets, adds one by hand and imports from GitHub, reporting each account', async () => {
    renderPage('assets');

    expect(await screen.findByRole('link', { name: 'pipe' })).toBeTruthy();

    await userEvent.type(screen.getByRole('textbox', { name: 'Название' }), 'Proto 450');
    await userEvent.click(screen.getByRole('button', { name: 'Добавить' }));

    await waitFor(() =>
      expect(sent).toContainEqual({ method: 'POST', path: 'income/assets', body: { name: 'Proto 450', kind: 'product', url: null, description: '' } }),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Импортировать' }));

    expect(await screen.findByText('bmazurme: добавлено 2, уже было 1')).toBeTruthy();
    expect(screen.getByText('ghost: На GitHub нет аккаунта «ghost»')).toBeTruthy();
  });

  it('removes an asset', async () => {
    renderPage('assets');

    await userEvent.click(await screen.findByRole('button', { name: 'Удалить pipe' }));

    await waitFor(() => expect(sent).toContainEqual({ method: 'DELETE', path: 'income/assets/7', body: null }));
  });
});

describe('IncomePage — context', () => {
  it('lists the owner’s rules and adds a new one', async () => {
    renderPage('context');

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
    renderPage('context');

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
