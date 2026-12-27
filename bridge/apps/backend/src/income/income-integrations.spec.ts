import { INCOME_TOPIC, chatFacts, inboxEntries } from './income-integrations';

const NOW = new Date('2026-12-28T12:00:00Z');
const at = (iso: string) => new Date(iso);
const grant = (over: Record<string, unknown> = {}): never =>
  ({
    id: 1,
    title: 'NLnet: приём заявок',
    summary: 'Фонды: Restack',
    url: 'https://nlnet.nl/propose/',
    isOpen: true,
    deadline: '2027-01-03',
    mark: 'new',
    ...over,
  }) as never;

describe('income in the Inbox', () => {
  const base = {
    ideas: [],
    grants: [],
    sources: [],
    budget: { used: 3, limit: 300 },
    now: NOW,
  };

  it('says nothing when nothing waits', () => {
    expect(inboxEntries(base as never)).toEqual([]);
  });

  it('new ideas waiting for a mark, with the oldest as «since»', () => {
    const [entry] = inboxEntries({
      ...base,
      ideas: [
        {
          title: 'Корпуса',
          status: 'new',
          createdAt: at('2026-12-28T08:00:00Z'),
        },
        {
          title: 'Курсы',
          status: 'new',
          createdAt: at('2026-12-21T08:00:00Z'),
        },
        {
          title: 'Старое',
          status: 'liked',
          createdAt: at('2026-12-01T08:00:00Z'),
        },
      ],
    } as never);

    expect(entry).toMatchObject({
      id: 'ideas',
      severity: 'low',
      title: 'Доход: 2 новые идеи ждут 👍/👎',
      detail: 'Корпуса; Курсы',
      since: '2026-12-21T08:00:00.000Z',
    });
  });

  it('open grants within two weeks of their deadline; an «interesting» one in its last week is medium; hidden, far or closed ones are left out', () => {
    const entries = inboxEntries({
      ...base,
      grants: [
        grant(),
        grant({ id: 2, mark: 'interesting', title: 'NGI' }),
        grant({ id: 3, mark: 'hidden' }),
        grant({ id: 4, deadline: '2027-03-01' }),
        grant({ id: 5, isOpen: false }),
        grant({ id: 6, deadline: null }),
      ],
    } as never);

    expect(entries.map((e) => [e.id, e.severity])).toEqual([
      ['grant:1', 'low'],
      ['grant:2', 'medium'],
    ]);
    expect(entries[0]).toMatchObject({
      title: 'Грант: приём до 3 января (осталось 6 дн.) — NLnet: приём заявок',
      externalUrl: 'https://nlnet.nl/propose/',
    });
  });

  it('a source silent for two days, and an exhausted budget', () => {
    const entries = inboxEntries({
      ...base,
      budget: { used: 300, limit: 300 },
      sources: [
        {
          name: 'NGI (EU)',
          lastError: 'ответил 503',
          lastOkAt: at('2026-12-25T12:00:00Z'),
          firstAttemptAt: at('2026-12-01T00:00:00Z'),
        },
        {
          name: 'Remotive',
          lastError: 'timeout',
          lastOkAt: at('2026-12-28T00:00:00Z'),
          firstAttemptAt: at('2026-12-01T00:00:00Z'),
        },
        {
          name: 'ФАСИЕ',
          lastError: null,
          lastOkAt: at('2026-12-28T00:00:00Z'),
          firstAttemptAt: at('2026-12-01T00:00:00Z'),
        },
      ],
    } as never);

    expect(entries.map((e) => [e.id, e.severity, e.title])).toEqual([
      ['sources', 'medium', 'Доход: не читаются источники — NGI (EU)'],
      ['budget', 'low', 'Доход: недельный лимит запросов к моделям исчерпан'],
    ]);
  });
});

describe('income in the chat', () => {
  it('the topic: income, grants, startups, the job market — not a fund’s «доходность», not unrelated talk', () => {
    for (const text of [
      'что по доходу?',
      'Как с доходом',
      'есть гранты?',
      'идеи стартапов',
      'что на рынке вакансий',
      'как заработать',
      'income status',
    ]) {
      expect({ text, ok: INCOME_TOPIC.test(text) }).toEqual({ text, ok: true });
    }

    for (const text of [
      'доходность облигаций',
      'привет',
      'что сломалось',
      'рынок акций',
    ]) {
      expect({ text, ok: INCOME_TOPIC.test(text) }).toEqual({
        text,
        ok: false,
      });
    }
  });

  it('the facts: ideas (👍 first), open grants with days left, the market, the budget, broken sources, and who decides', () => {
    const text = chatFacts({
      ideas: [
        { title: 'Корпуса', status: 'new', problem: 'нужны корпуса' },
        { title: 'Модули', status: 'liked', problem: 'нужны модули' },
        { title: 'Курсы', status: 'disliked', problem: 'x' },
      ],
      lastIdeasStatus: 'по расписанию: ответила haiku',
      grants: [
        grant({ mark: 'interesting' }),
        grant({ id: 2, title: 'Скрытый', mark: 'hidden' }),
      ],
      market: 'Рынок удалённых вакансий за 4 недели (120 новых): …',
      budget: { used: 3, limit: 300 },
      sourcesDown: ['NGI (EU)'],
      now: NOW,
    });

    expect(text).toContain('Идеи стартапов: новых 1, понравились 1.');
    expect(text.indexOf('Модули (👍)')).toBeLessThan(text.indexOf('Корпуса'));
    expect(text).not.toContain('Курсы');
    expect(text).toContain(
      '- NLnet: приём заявок — до 2027-01-03 (осталось 6 дн.) (отмечен «интересно»)',
    );
    expect(text).not.toContain('Скрытый');
    expect(text).toContain('Рынок удалённых вакансий');
    expect(text).toContain('Не читаются источники: NGI (EU).');
    expect(text).toContain('решения');
  });
});
