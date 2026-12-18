import {
  type ItemView,
  duration,
  practiceOf,
  sprintKeyboard,
  sprintText,
  statsText,
  summaryText,
  whyText,
} from './sprint-text';

const item = (over: Partial<ItemView> = {}): ItemView => ({
  id: 10,
  position: 1,
  kind: 'article',
  skillId: 'technical.infra',
  title: 'Заголовок',
  url: 'https://habr.com/x',
  minutes: 20,
  why: 'зачем',
  feedback: null,
  doneAt: null,
  ...over,
});

describe('sprint text', () => {
  it('formats durations', () => {
    expect(duration(20)).toBe('20 мин');
    expect(duration(120)).toBe('2 ч');
    expect(duration(140)).toBe('2 ч 20 мин');
  });

  it('says where the owner is and which directions ask for the skill', () => {
    expect(
      whyText({
        skillId: 'technical.infra',
        score: 1,
        have: 2,
        need: 4,
        directions: ['DevOps', 'SRE', 'X'],
      }),
    ).toBe(
      'Инфраструктура и эксплуатация: у вас 2, нужно 4 — для «DevOps», «SRE»',
    );
    expect(
      whyText({
        skillId: 'technical.infra',
        score: 1,
        have: 1,
        need: null,
        directions: [],
      }),
    ).toContain('у вас 1');
  });

  it('makes a practice item an hour long with something to show at the end', () => {
    const practice = practiceOf({
      skillId: 'technical.security',
      score: 1,
      have: 1,
      need: 3,
      directions: [],
    });

    expect(practice.minutes).toBe(60);
    expect(practice.title).toContain('Безопасность');
    expect(practice.title).toContain('Результат');
  });

  it('lists items with their length, link and reason, and the total time', () => {
    const text = sprintText(
      [
        item(),
        item({
          id: 11,
          position: 2,
          kind: 'practice',
          url: null,
          minutes: 60,
          doneAt: new Date(),
        }),
      ],
      '2026-W51',
      ['⚠️ GitHub — ошибка'],
    );

    expect(text).toContain('спринт недели 2026-W51 (около 1 ч 20 мин)');
    expect(text).toContain('1. 📖 статья · 20 мин');
    expect(text).toContain('Зачем: зачем');
    expect(text).toContain('https://habr.com/x');
    expect(text).toContain('2. 🛠 практика · 1 ч · ✅ сделано');
    expect(text).toContain('⚠️ GitHub — ошибка');
  });

  it('gives each item 👍 👎 ✅ buttons that name its id', () => {
    expect(sprintKeyboard([item()])).toEqual([
      [
        { text: '👍 1', callback_data: 'vsp:up:10' },
        { text: '👎 1', callback_data: 'vsp:down:10' },
        { text: '✅ 1', callback_data: 'vsp:done:10' },
      ],
    ]);
  });

  it('only the practice item has the 🛠 button, and it asks for a repository (vrp:ask), never creates one', () => {
    const rows = sprintKeyboard([
      item(),
      item({ id: 11, position: 2, kind: 'practice' }),
    ]);

    expect(rows[0]).toHaveLength(3);
    expect(rows[1][3]).toEqual({ text: '🛠 2', callback_data: 'vrp:ask:11' });
    expect(JSON.stringify(rows)).not.toContain('vrp:yes');
  });

  it('says what 🛠 does', () => {
    expect(sprintText([item({ kind: 'practice' })], 'w')).toContain('🛠');
  });

  it('keeps the message inside Telegram’s limit', () => {
    const many = Array.from({ length: 6 }, (_, i) =>
      item({ id: i, position: i + 1, title: 'я'.repeat(1000) }),
    );

    expect(sprintText(many, 'w').length).toBeLessThanOrEqual(3900);
  });

  it('summarises the week: what was done, what was not, when the next one comes', () => {
    const text = summaryText(
      [
        item({ doneAt: new Date() }),
        item({ id: 11, position: 2, title: 'Не сделал' }),
      ],
      '2026-W51',
      { weekday: 1, hour: 9 },
    );

    expect(text).toContain('сделано 1 из 2');
    expect(text).toContain('• Не сделал');
    expect(text).toContain('понедельник в 09:00');
    expect(
      summaryText([item({ doneAt: new Date() })], 'w', { weekday: 3, hour: 8 }),
    ).toContain('Всё сделано');
  });

  it('states the share of done items and the reactions', () => {
    expect(statsText([])).toBe('Спринтов ещё не было.');

    const text = statsText([
      {
        week: 'W2',
        items: [
          item({ doneAt: new Date(), feedback: 1 }),
          item({ feedback: -1 }),
        ],
      },
      { week: 'W1', items: [item()] },
    ]);

    expect(text).toContain('сделано 1 из 3 (33%), 👍 1, 👎 1');
    expect(text).toContain('W2: 1/2 · W1: 0/1');
  });
});
