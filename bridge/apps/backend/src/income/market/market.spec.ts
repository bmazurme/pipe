import { parseHimalayas, parseRemoteOk, parseRemotive } from './market-sources';
import { termsOf } from './market-terms';
import {
  MIN_JOBS,
  falling,
  marketForPrompt,
  marketTrends,
  rising,
  weeklyMarketText,
} from './market-trends';

describe('market terms', () => {
  it('finds the vocabulary’s terms in a title and tags, without the usual traps', () => {
    expect(termsOf('Senior TypeScript / Node.js Engineer, React')).toEqual(
      expect.arrayContaining(['typescript', 'node', 'react']),
    );
    expect(termsOf('JavaScript developer')).not.toContain('java');
    expect(termsOf('Embedded Firmware Engineer (RTOS)')).toEqual(
      expect.arrayContaining(['embedded']),
    );
    expect(termsOf('LLM agents engineer')).toContain('llm');
    expect(termsOf('Office manager')).toEqual([]);
  });
});

describe('market boards', () => {
  it('Remotive: ids, terms from title/category/tags, worldwide from the location', () => {
    expect(
      parseRemotive({
        jobs: [
          {
            id: 1,
            title: 'Senior React Developer',
            category: 'Software Development',
            tags: ['typescript'],
            candidate_required_location: 'Worldwide',
            description: 'we are AI-first',
          },
          {
            id: 2,
            title: 'Account Executive',
            tags: [],
            candidate_required_location: 'USA',
          },
        ],
      }),
    ).toEqual([
      { id: '1', terms: ['typescript', 'react'], worldwide: true },
      { id: '2', terms: ['sales'], worldwide: false },
    ]);
  });

  it('Remote OK: the legal notice first is not a posting; an empty location is anywhere', () => {
    expect(
      parseRemoteOk([
        { legal: 'link back' },
        {
          id: '7',
          position: 'DevOps Engineer',
          tags: ['kubernetes'],
          location: '',
        },
      ]),
    ).toEqual([{ id: '7', terms: ['devops', 'kubernetes'], worldwide: true }]);
  });

  it('Himalayas: categories with hyphens, no location restrictions = anywhere, the cursor of the next page', () => {
    expect(
      parseHimalayas({
        jobs: [
          {
            guid: 'g1',
            title: 'Engineer',
            categories: ['Machine-Learning-Engineer'],
            parentCategories: ['Engineering'],
            locationRestrictions: [],
          },
        ],
        nextCursor: 'abc',
      }),
    ).toEqual({
      jobs: [{ id: 'g1', terms: ['ai'], worldwide: true }],
      next: 'abc',
    });
  });

  it('says a changed API instead of counting nothing', () => {
    expect(() => parseRemotive({ items: [] })).toThrow('сайт мог поменять API');
    expect(() => parseRemoteOk({})).toThrow('сайт мог поменять API');
    expect(() => parseHimalayas([])).toThrow('сайт мог поменять API');
  });
});

describe('market trends', () => {
  const NOW = new Date('2027-02-01T12:00:00Z');
  const job = (daysAgo: number, terms: string[], worldwide = false) => ({
    firstSeenAt: new Date(NOW.getTime() - daysAgo * 86_400_000),
    terms,
    worldwide,
  });
  // 4 weeks ago: TypeScript in 10 of 40; now: in 20 of 40, Java falls from 20 to 5.
  const jobs = [
    ...Array.from({ length: 40 }, (_, i) =>
      job(40, [...(i < 10 ? ['typescript'] : []), ...(i < 20 ? ['java'] : [])]),
    ),
    ...Array.from({ length: 40 }, (_, i) =>
      job(
        5,
        [...(i < 20 ? ['typescript'] : []), ...(i < 5 ? ['java'] : [])],
        i < 8,
      ),
    ),
  ];

  it('compares the shares of the last 4 weeks with the 4 before, and marks the owner’s terms', () => {
    const trends = marketTrends(jobs, NOW, 'Пишу на TypeScript');
    const ts = trends.terms.find((t) => t.key === 'typescript')!;

    expect(trends).toMatchObject({
      jobsNow: 40,
      jobsBefore: 40,
      hasTrend: true,
      worldwideShare: 0.2,
    });
    expect(ts).toMatchObject({
      countNow: 20,
      shareNow: 0.5,
      shareBefore: 0.25,
      inProfile: true,
    });
    expect(ts.change).toBeCloseTo(0.25);
    expect(rising(trends).map((t) => t.key)).toEqual(['typescript']);
    expect(falling(trends).map((t) => t.key)).toEqual(['java']);
  });

  it('claims no trend while a window has too few postings', () => {
    const few = marketTrends(
      jobs.slice(0, MIN_JOBS - 1).concat(jobs.slice(40)),
      NOW,
      '',
    );

    expect(few.hasTrend).toBe(false);
    expect(few.terms.every((t) => t.change === null)).toBe(true);
    expect(weeklyMarketText(few)).toContain('Динамики пока нет');
  });

  it('gives the ideas aggregates only, and nothing while there is too little data', () => {
    const text = marketForPrompt(marketTrends(jobs, NOW, 'секретный профиль'));

    expect(text).toContain('TypeScript 50%');
    expect(text).toContain('Растёт к прошлым 4 неделям: TypeScript +25 п.п.');
    expect(text).toContain('Падает: Java −37 п.п.');
    expect(text).not.toContain('п.п..');
    expect(text).not.toContain('секретный');
    expect(
      marketForPrompt(marketTrends([job(1, ['typescript'])], NOW, '')),
    ).toBe('');
  });

  it('the weekly message: top, rising, falling, the owner’s terms, and what to do', () => {
    const text = weeklyMarketText(marketTrends(jobs, NOW, 'TypeScript'));

    expect(text).toContain(
      '📈 Доход · рынок удалённых вакансий: 40 новых за 4 недели, для любой страны — 20%',
    );
    expect(text).toContain('Растёт: TypeScript +25 п.п.');
    expect(text).toContain('Из вашего профиля: TypeScript 50% (+25 п.п.)');
    expect(text).toContain('ЧТО СДЕЛАТЬ');
  });
});
