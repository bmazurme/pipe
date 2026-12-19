import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '@gravity-ui/uikit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { VectorPage } from './VectorPage';
import { store } from '../../store';
import { vectorApi } from '../../store/api';

type Sent = { method: string; path: string; body: unknown };
let sent: Sent[];
let overview: Record<string, unknown>;
let backtest: Record<string, unknown>;
let evidence: Record<string, unknown>[];
let uploadAnswer: { status: number; body: unknown };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const iso = (offsetMs: number) => new Date(Date.UTC(2027, 0, 10) + offsetMs).toISOString();

const skill = (over: Record<string, unknown> = {}) => ({
  skillId: 'technical.backend',
  name: 'Серверная разработка',
  about: '',
  level: null,
  confidence: null,
  evidenceCount: 0,
  lastEvidenceAt: null,
  method: null,
  note: null,
  ...over,
});

const dimension = (id: string, title: string, level: number | null, skills: Record<string, unknown>[]) => ({
  id,
  title,
  level,
  measured: skills.filter((s) => s.level !== null).length,
  total: skills.length,
  skills,
});

const emptyOverview = () => ({
  taxonomyVersion: 1,
  settings: {
    enabled: true,
    models: ['haiku', 'deepseek'],
    llmEnabled: true,
    answersToModel: false,
    newReposPrivate: true,
    githubLogins: ['ntlstl'],
    questionsPerDay: 2,
    questionFromHour: 10,
    questionToHour: 20,
    sprintEnabled: true,
    sprintWeekday: 1,
    sprintHour: 9,
    sprintItems: 4,
    timezone: 'Europe/Moscow',
    chatTitle: null,
    lastSyncAt: null,
    lastForecastAt: null,
  },
  dimensions: [
    dimension('technical', 'Техническая компетенция', null, [skill(), skill({ skillId: 'technical.infra', name: 'Инфраструктура и эксплуатация' })]),
    dimension('analytical', 'Аналитическое мышление', null, [skill({ skillId: 'analytical.requirements', name: 'Разбор требований' })]),
    dimension('sales', 'Продажи', null, [skill({ skillId: 'sales.pipeline', name: 'Воронка и CRM' })]),
    dimension('industry', 'Понимание отраслевых процессов', null, [skill({ skillId: 'industry.processes', name: 'Бизнес-процессы' })]),
  ],
  sources: [] as Record<string, unknown>[],
  questions: { answered: 0, skipped: 0, total: 48, open: null },
  forecast: { runAt: null, lines: [] },
  sprint: null,
  history: [] as Record<string, unknown>[],
});

const withData = () => {
  const base = emptyOverview();

  base.dimensions[0] = dimension('technical', 'Техническая компетенция', 3, [
    skill({ level: 4, confidence: 0.5, evidenceCount: 2, method: 'model:haiku', note: 'Много сервисов на Node' }),
    skill({ skillId: 'technical.infra', name: 'Инфраструктура и эксплуатация', level: 2, confidence: 0.3, evidenceCount: 1, method: 'counters' }),
  ]);
  base.sources = [
    { key: 'github:ntlstl', type: 'github', lastSyncAt: iso(0), lastOkAt: iso(0), lastError: null, items: 12 },
    { key: 'upload:cv', type: 'upload', lastSyncAt: iso(0), lastOkAt: iso(0), lastError: null, items: 3 },
    { key: 'github:other', type: 'github', lastSyncAt: iso(0), lastOkAt: null, lastError: 'rate limit', items: 0 },
  ];
  base.history = [
    { at: iso(-86_400_000 * 30), dimensions: [{ dimension: 'technical', level: 2 }, { dimension: 'analytical', level: null }, { dimension: 'sales', level: null }, { dimension: 'industry', level: null }] },
    { at: iso(0), dimensions: [{ dimension: 'technical', level: 3 }, { dimension: 'analytical', level: null }, { dimension: 'sales', level: null }, { dimension: 'industry', level: null }] },
  ];

  return base;
};

const line = (over: Record<string, unknown> = {}) => ({
  horizon: 1,
  rank: 1,
  directionName: 'Техлид / архитектор',
  fit: 0.62,
  coverage: 0.8,
  demand: 0.4,
  momentum: 0.1,
  sources: ['github', 'habr'],
  gaps: [{ skillId: 'technical.infra', name: 'Инфраструктура и эксплуатация', have: 2, need: 4 }],
  unknown: ['Воронка и CRM'],
  method: 'model:haiku',
  probability: 0.4,
  assumptions: ['Рынок не схлопнется'],
  indicators: ['Вакансии растут'],
  firstStep: 'Поднять свой кластер',
  interested: true,
  ...over,
});

beforeEach(() => {
  sent = [];
  overview = emptyOverview();
  backtest = { ready: false, reason: 'Нужны два прогноза с разницей от 60 дней; сейчас между первым и последним 19.', thenAt: null, nowAt: null, days: 0, horizons: [], sprints: { items: 0, done: 0, onGaps: 0, doneOnGaps: 0 } };
  evidence = [{ id: 1, sourceKey: 'github:ntlstl', text: 'ntlstl/pipe: TypeScript 70%', weight: 0.8, observedAt: iso(0) }];
  uploadAnswer = {
    status: 201,
    body: { kind: 'cv', documents: ['cv.txt'], skipped: [], items: 2, skills: [{ skillId: 'technical.infra', name: 'Инфраструктура и эксплуатация', weight: 0.3 }] },
  };
  store.dispatch(vectorApi.util.resetApiState());
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname.replace('/api/v1/', '');

      if (request.method !== 'GET') {
        const type = request.headers.get('content-type') ?? '';
        const body = type.includes('json') ? await request.clone().json() : type.includes('multipart') ? 'multipart' : null;

        sent.push({ method: request.method, path, body });

        if (path === 'vector/uploads') return json(uploadAnswer.body, uploadAnswer.status);
        if (path === 'vector/forget') return json({ removed: [{ what: 'доказательства', count: 5 }, { what: 'спринты', count: 0 }], disabled: (body as { disable: boolean }).disable, notes: ['Остались: сообщения в Telegram.'] });

        return new Response(null, { status: 204 });
      }

      if (path === 'vector/overview') return json(overview);
      if (path === 'vector/backtest') return json(backtest);
      if (path.startsWith('vector/skills/')) return json(evidence);
      if (path === 'vector/export') return new Response('{"skills":[]}', { status: 200, headers: { 'content-type': 'application/json' } });

      return json({ message: `unexpected ${path}` }, 404);
    }),
  );
});

function renderPage(tab = '') {
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <MemoryRouter initialEntries={[`/vector${tab ? `?tab=${tab}` : ''}`]}>
          <VectorPage />
        </MemoryRouter>
      </ThemeProvider>
    </Provider>,
  );
}

describe('VectorPage — profile', () => {
  it('says there is no data yet, and does not call a missing skill zero', async () => {
    renderPage();

    expect(await screen.findByText('Данных пока нет')).toBeTruthy();
    expect(screen.getAllByText('нет данных').length).toBeGreaterThan(0);
    expect(screen.queryByText('0 из 5')).toBeNull();

    const radar = screen.getByRole('img', { name: /Профиль по четырём измерениям/ });

    expect(radar.getAttribute('aria-label')).toContain('Продажи: нет данных');
  });

  it('shows levels, the radar in words, the trend and where the data came from', async () => {
    overview = withData();
    renderPage();

    expect(await screen.findByText('4 из 5')).toBeTruthy();
    expect(screen.getByRole('img', { name: /Техническая компетенция: 3 из 5/ })).toBeTruthy();
    expect(screen.getByText('Много сервисов на Node')).toBeTruthy();
    expect(screen.getAllByText('▲ +1').length).toBeGreaterThan(0);
    expect(screen.getByText(/Пунктиром — прошлая версия профиля/)).toBeTruthy();
    expect(screen.getByText('GitHub · ntlstl')).toBeTruthy();
    expect(screen.getByText('Резюме')).toBeTruthy();
    // A source that failed says why.
    expect(screen.getByText('rate limit')).toBeTruthy();
    expect(screen.getByText('сбой')).toBeTruthy();
  });

  it('loads the evidence of a skill only when it is opened', async () => {
    const user = userEvent.setup();

    overview = withData();
    renderPage();

    await screen.findByText('4 из 5');
    expect(vi.mocked(fetch).mock.calls.some(([request]) => (request as Request).url.includes('/evidence'))).toBe(false);

    await user.click(screen.getAllByRole('button', { name: 'Доказательства: 2' })[0]);

    expect(await screen.findByText('ntlstl/pipe: TypeScript 70%')).toBeTruthy();
    expect(screen.getByText(/вес 0.8/)).toBeTruthy();
  });

  it('shows the question the bot is waiting for', async () => {
    overview = emptyOverview();
    (overview.questions as Record<string, unknown>).open = { id: 7, text: 'Последняя сделка, которую вы вели?', skillName: 'Воронка и CRM', askedAt: iso(0) };
    renderPage();

    expect(await screen.findByText('Бот ждёт ответа в Telegram')).toBeTruthy();
    expect(screen.getByText(/Последняя сделка, которую вы вели/)).toBeTruthy();
  });

  it('warns that Vector is off', async () => {
    (overview.settings as Record<string, unknown>).enabled = false;
    renderPage();

    expect(await screen.findByText('Vector выключен')).toBeTruthy();
  });

  it('says so when the overview cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: 'boom' }, 500)));
    renderPage();

    expect(await screen.findByText('Не удалось загрузить Vector')).toBeTruthy();
  });
});

describe('VectorPage — directions, sprint, backtest', () => {
  it('explains an empty forecast', async () => {
    renderPage('directions');

    expect(await screen.findByText('Прогноза ещё нет')).toBeTruthy();
  });

  it('shows a forecast per horizon, calling the probability the model’s judgement', async () => {
    overview = withData();
    (overview.forecast as Record<string, unknown>) = { runAt: iso(0), lines: [line(), line({ horizon: 2, rank: 1, directionName: 'DevOps / SRE', probability: null, gaps: [], unknown: [], firstStep: null })] };
    renderPage('directions');

    expect(await screen.findByText('Через 1 год')).toBeTruthy();
    expect(screen.getByText('Через 2 года')).toBeTruthy();
    expect(screen.getByText(/★ Техлид \/ архитектор/)).toBeTruthy();
    expect(screen.getByText(/Оценка модели 40% — это её суждение, а не расчёт/)).toBeTruthy();
    expect(screen.getByText('Инфраструктура и эксплуатация: 2 → 4')).toBeTruthy();
    expect(screen.getByText(/Нет данных по: Воронка и CRM/)).toBeTruthy();
    expect(screen.getByText('Первый шаг: Поднять свой кластер')).toBeTruthy();
  });

  it('shows this week’s sprint and how much is done', async () => {
    overview = withData();
    overview.sprint = {
      weekKey: '2027-W02',
      sentAt: iso(0),
      items: [
        { id: 1, position: 1, kind: 'article', skillName: 'Инфраструктура и эксплуатация', title: 'Swarm в проде', url: 'https://habr.com/x', minutes: 15, why: 'Нужно для DevOps', feedback: 1, doneAt: iso(0) },
        { id: 2, position: 2, kind: 'practice', skillName: 'Серверная разработка', title: 'Практика: очередь', url: null, minutes: 60, why: null, feedback: null, doneAt: null },
      ],
    };
    renderPage('sprint');

    expect(await screen.findByText('Неделя 2027-W02')).toBeTruthy();
    expect(screen.getByText('сделано 1 из 2')).toBeTruthy();
    expect(screen.getByText('Swarm в проде')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'https://habr.com/x' }).getAttribute('rel')).toContain('noopener');
  });

  it('explains a backtest that is not ready', async () => {
    renderPage('backtest');

    expect(await screen.findByText('Сверка пока невозможна')).toBeTruthy();
    expect(screen.getByText(/сейчас между первым и последним 19/)).toBeTruthy();
  });

  it('shows a ready backtest with the verdict and the gaps', async () => {
    backtest = {
      ready: true,
      reason: null,
      thenAt: iso(-86_400_000 * 90),
      nowAt: iso(0),
      days: 90,
      horizons: [
        {
          horizon: 1,
          directionName: 'Техлид / архитектор',
          thenFit: 0.6,
          thenProbability: 0.4,
          nowRank: 2,
          nowFit: 0.7,
          topNowName: 'Инженер LLM-продуктов',
          verdict: 'moved',
          gaps: [{ skillId: 'technical.backend', name: 'Серверная разработка', then: 2, need: 4, now: 4, closed: true }],
        },
      ],
      sprints: { items: 8, done: 5, onGaps: 4, doneOnGaps: 3 },
    };
    renderPage('backtest');

    expect(await screen.findByText('сместилось на 2–3 место')).toBeTruthy();
    expect(screen.getByText(/первое сейчас — «Инженер LLM-продуктов»/)).toBeTruthy();
    expect(screen.getByText('4 ✅')).toBeTruthy();
    expect(screen.getByText(/сделано 5 из 8; по пробелам первых мест — 3 из 4/)).toBeTruthy();
    expect(screen.getByText(/Это сверка, а не оценка точности/)).toBeTruthy();
  });
});

describe('VectorPage — uploads', () => {
  const pick = (label: string, file: File) => userEvent.upload(screen.getByLabelText(label), file);

  it('sends the file as multipart and says what skills it found', async () => {
    renderPage('uploads');

    await screen.findByText('Ничего не загружено.');
    await pick('Выбрать файл: Резюме', new File(['Docker'], 'cv.txt', { type: 'text/plain' }));

    expect(await screen.findByText('Прочитано: cv.txt')).toBeTruthy();
    expect(screen.getByText(/Найдено навыков: 1/)).toBeTruthy();
    expect(screen.getByText('Инфраструктура и эксплуатация — вес 0.3')).toBeTruthy();
    expect(sent).toContainEqual({ method: 'POST', path: 'vector/uploads', body: 'multipart' });
  });

  it('says why a file was refused', async () => {
    uploadAnswer = { status: 415, body: { message: 'PDF пока не читается. Сохраните резюме как .txt, .html или .docx.' } };
    renderPage('uploads');

    await screen.findByText('Ничего не загружено.');
    await pick('Выбрать файл: Резюме', new File(['%PDF'], 'cv.pdf', { type: 'application/pdf' }));

    expect(await screen.findByText(/PDF пока не читается/)).toBeTruthy();
    expect(screen.queryByText(/Прочитано/)).toBeNull();
  });

  it('lists what uploads gave and removes one', async () => {
    const user = userEvent.setup();

    overview = withData();
    renderPage('uploads');

    expect(await screen.findByText('3 доказательств')).toBeTruthy();
    // Only uploads are listed here, not the GitHub sources.
    expect(screen.queryByText('GitHub · ntlstl')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Удалить (нужен код)' }));

    await waitFor(() => expect(sent).toContainEqual({ method: 'DELETE', path: 'vector/uploads/cv', body: null }));
  });
});

describe('VectorPage — data', () => {
  it('downloads the export only on click', async () => {
    const user = userEvent.setup();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    renderPage('data');

    await screen.findByText('Выгрузка');
    expect(vi.mocked(fetch).mock.calls.some(([request]) => (request as Request).url.endsWith('/vector/export'))).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Скачать (нужен код)' }));

    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it('will not forget until the word is typed, then sends the confirmation and switches Vector off by default', async () => {
    const user = userEvent.setup();

    renderPage('data');

    await user.click(await screen.findByRole('button', { name: 'Забыть всё…' }));

    const dialog = await screen.findByRole('dialog');
    const apply = within(dialog).getByRole('button', { name: 'Забыть всё (нужен код)' });

    expect((apply as HTMLButtonElement).disabled).toBe(true);
    await user.type(within(dialog).getByLabelText('Подтверждение'), 'нет');
    expect((apply as HTMLButtonElement).disabled).toBe(true);

    await user.clear(within(dialog).getByLabelText('Подтверждение'));
    await user.type(within(dialog).getByLabelText('Подтверждение'), 'Забыть');
    expect((apply as HTMLButtonElement).disabled).toBe(false);
    await user.click(apply);

    await waitFor(() => expect(sent).toContainEqual({ method: 'POST', path: 'vector/forget', body: { confirm: 'forget', disable: true } }));
    expect(await screen.findByText('Забыто')).toBeTruthy();
    expect(screen.getByText('доказательства: 5')).toBeTruthy();
    // A table with nothing in it is not listed.
    expect(screen.queryByText('спринты: 0')).toBeNull();
    expect(screen.getByText('Остались: сообщения в Telegram.')).toBeTruthy();
  });

  it('keeps Vector on when asked to', async () => {
    const user = userEvent.setup();

    renderPage('data');

    await user.click(await screen.findByRole('button', { name: 'Забыть всё…' }));

    const dialog = await screen.findByRole('dialog');

    await user.click(within(dialog).getByRole('checkbox'));
    await user.type(within(dialog).getByLabelText('Подтверждение'), 'забыть');
    await user.click(within(dialog).getByRole('button', { name: 'Забыть всё (нужен код)' }));

    await waitFor(() => expect(sent).toContainEqual({ method: 'POST', path: 'vector/forget', body: { confirm: 'forget', disable: false } }));
  });
});
