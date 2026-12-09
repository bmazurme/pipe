import { DEFAULT_TOPICS } from './habr-defaults';
import { dateLabel, formatDigest } from './habr-digest';
import type { Scored } from './habr-score';

const entry = (id: number, over: Partial<Scored['item']> = {}): Scored => ({
  item: {
    id,
    title: `Заголовок ${id}`,
    link: `https://habr.com/ru/articles/${id}/`,
    author: 'автор',
    tags: [],
    preview: 'Короткое превью статьи.',
    publishedAt: new Date('2026-12-09T05:00:00Z'),
    ...over,
  },
  score: 9,
  topics: ['devops', 'js', 'ml'],
  primary: 'devops',
});

describe('formatDigest', () => {
  const now = new Date('2026-12-09T06:00:00Z');

  it('numbers the articles, names the two strongest topics and the author, gives the link', () => {
    const text = formatDigest(
      [entry(1), entry(2)],
      DEFAULT_TOPICS,
      now,
      'Europe/Moscow',
    );

    expect(text.split('\n')[0]).toBe('📰 Хабр — подборка на 9 декабря');
    expect(text).toContain(
      '1. Заголовок 1\nDevOps · JS/TS — автор\nКороткое превью статьи.\nhttps://habr.com/ru/articles/1/',
    );
    expect(text).toContain('2. Заголовок 2');
    expect(text).not.toContain('Машинное обучение');
  });

  it('cuts a long preview at a word and keeps the whole message under the Telegram limit', () => {
    const long = 'слово '.repeat(200);
    const text = formatDigest(
      [1, 2, 3, 4, 5].map((id) => entry(id, { preview: long })),
      DEFAULT_TOPICS,
      now,
      'Europe/Moscow',
    );

    expect(text).toContain('слово…');
    expect(text.length).toBeLessThanOrEqual(4000);
  });

  it('leaves out the empty lines of an article without author and preview', () => {
    const text = formatDigest(
      [{ ...entry(3, { author: null, preview: '' }), topics: ['algo'] }],
      DEFAULT_TOPICS,
      now,
      'Europe/Moscow',
    );

    expect(text).toContain(
      '1. Заголовок 3\nАлгоритмы\nhttps://habr.com/ru/articles/3/',
    );
  });

  it('falls back to an ISO date for an unknown time zone', () => {
    expect(dateLabel(now, 'Mars/Olympus')).toBe('2026-12-09');
  });
});
