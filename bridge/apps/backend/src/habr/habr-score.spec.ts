import { DEFAULT_STOP_WORDS, DEFAULT_TOPICS } from './habr-defaults';
import type { HabrItem } from './habr-rss';
import {
  type Candidate,
  findStopWord,
  matchesKeyword,
  pickDigest,
  scoreCandidate,
} from './habr-score';

const NOW = new Date('2026-12-09T06:00:00Z');
const settings = { topics: DEFAULT_TOPICS, stopWords: DEFAULT_STOP_WORDS };

function candidate(
  id: number,
  over: Partial<HabrItem> = {},
  sources: string[] = [],
): Candidate {
  return {
    item: {
      id,
      title: `Статья ${id}`,
      link: `https://habr.com/ru/articles/${id}/`,
      author: 'a',
      tags: [],
      preview: '',
      publishedAt: new Date(NOW.getTime() - 3_600_000),
      ...over,
    },
    sources,
  };
}

describe('matchesKeyword', () => {
  it('matches a whole word, not a piece of another one', () => {
    expect(matchesKeyword('Новые ИИ-агенты', 'ии')).toBe(true);
    expect(matchesKeyword('Линии метро', 'ии')).toBe(false);
    expect(matchesKeyword('JS и TS вместе', 'ts')).toBe(true);
    expect(matchesKeyword('https://x.com/outputs', 'ts')).toBe(false);
  });

  it('matches a prefix keyword, ё as е, and a phrase over any spacing', () => {
    expect(matchesKeyword('Нейросетью по нейросетям', 'нейросет*')).toBe(true);
    expect(matchesKeyword('Всё о Ёлках', 'еёлк*')).toBe(false);
    expect(matchesKeyword('Это мы выучили с ёлкой', 'елк*')).toBe(true);
    expect(
      matchesKeyword('Машинное   обучение для всех', 'машинное обучение'),
    ).toBe(true);
    expect(matchesKeyword('большие языковые модели', 'языков* модел*')).toBe(
      true,
    );
  });

  it('treats regex characters in a keyword literally', () => {
    expect(matchesKeyword('на node.js и ci/cd', 'node.js')).toBe(true);
    expect(matchesKeyword('на nodexjs', 'node.js')).toBe(false);
    expect(matchesKeyword('ci/cd пайплайн', 'ci/cd')).toBe(true);
  });
});

describe('stop words', () => {
  it('finds WordPress and public procurement in the title, a tag or the preview', () => {
    expect(
      findStopWord(
        candidate(1, { title: 'Плагин для WordPress' }).item,
        DEFAULT_STOP_WORDS,
      ),
    ).toBe('wordpress');
    expect(
      findStopWord(candidate(2, { tags: ['44-ФЗ'] }).item, DEFAULT_STOP_WORDS),
    ).toBe('44-фз');
    expect(
      findStopWord(
        candidate(3, { preview: 'Как выиграть тендер без опыта' }).item,
        DEFAULT_STOP_WORDS,
      ),
    ).toBe('тендер*');
    expect(
      findStopWord(
        candidate(4, { title: 'Docker в проде' }).item,
        DEFAULT_STOP_WORDS,
      ),
    ).toBeNull();
  });

  it('drops an article with a stop word however well it fits otherwise', () => {
    expect(
      scoreCandidate(
        candidate(5, { title: 'TypeScript для WordPress' }, [
          'hub:typescript',
          'top',
        ]),
        settings,
        NOW,
      ),
    ).toBeNull();
  });
});

describe('scoreCandidate', () => {
  it('drops an article that is too old and one that matches no topic', () => {
    expect(
      scoreCandidate(
        candidate(
          1,
          { publishedAt: new Date(NOW.getTime() - 40 * 3_600_000) },
          ['hub:devops'],
        ),
        settings,
        NOW,
      ),
    ).toBeNull();
    expect(
      scoreCandidate(
        candidate(2, { title: 'Рецепт борща' }, ['top']),
        settings,
        NOW,
      ),
    ).toBeNull();
  });

  it('scores a hub article as on topic, and more with keywords and the daily top', () => {
    const plain = scoreCandidate(
      candidate(3, {}, ['hub:devops']),
      settings,
      NOW,
    );
    const strong = scoreCandidate(
      candidate(
        4,
        {
          title: 'Kubernetes в проде',
          tags: ['docker'],
          preview: 'мониторинг и деплой',
        },
        ['hub:devops', 'top'],
      ),
      settings,
      NOW,
    );

    expect(plain?.primary).toBe('devops');
    expect(strong?.primary).toBe('devops');
    expect(strong!.score).toBeGreaterThan(plain!.score + 8);
  });

  it('finds a topic without a hub when a keyword is in the title (an article from the top)', () => {
    const scored = scoreCandidate(
      candidate(6, { title: 'Как работает алгоритм Дейкстры' }, ['top']),
      settings,
      NOW,
    );

    expect(scored?.primary).toBe('algo');
  });

  it('orders the topics by strength and counts the weaker ones by half', () => {
    const scored = scoreCandidate(
      candidate(7, { title: 'ИИ-агенты на TypeScript' }, [
        'hub:artificial_intelligence',
      ]),
      settings,
      NOW,
    );

    expect(scored?.topics.slice(0, 2)).toEqual(['ai', 'js']);
    expect(scored?.primary).toBe('ai');
  });
});

describe('pickDigest', () => {
  const entry = (id: number, primary: string, score: number) => ({
    item: candidate(id).item,
    score,
    topics: [primary],
    primary,
  });

  it('takes the best of each main topic first, so one topic cannot fill the digest', () => {
    const picked = pickDigest(
      [
        entry(1, 'js', 10),
        entry(2, 'js', 9),
        entry(3, 'js', 8),
        entry(4, 'ml', 5),
        entry(5, 'diy', 4),
        entry(6, 'ai', 3),
      ],
      4,
    );

    expect(picked.map((p) => p.item.id)).toEqual([1, 4, 5, 6]);
  });

  it('then a second from the same topic (up to the cap), best first', () => {
    const picked = pickDigest(
      [
        entry(1, 'js', 10),
        entry(2, 'js', 9),
        entry(3, 'js', 8),
        entry(4, 'ml', 5),
        entry(5, 'ml', 4.5),
      ],
      4,
    );

    expect(picked.map((p) => p.item.id)).toEqual([1, 2, 4, 5]);
  });

  it('and past the cap only when nothing else is left', () => {
    const picked = pickDigest(
      [entry(1, 'js', 10), entry(2, 'js', 9), entry(3, 'js', 8)],
      3,
    );

    expect(picked.map((p) => p.item.id)).toEqual([1, 2, 3]);
  });

  it('returns what there is when it is less than asked, and nothing for nothing', () => {
    expect(pickDigest([entry(1, 'js', 1)], 5)).toHaveLength(1);
    expect(pickDigest([], 5)).toEqual([]);
  });

  it('breaks a tie by the newer article', () => {
    expect(
      pickDigest([entry(1, 'js', 5), entry(2, 'ml', 5)], 2).map(
        (p) => p.item.id,
      ),
    ).toEqual([2, 1]);
  });
});
