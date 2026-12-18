import {
  githubRepoCandidates,
  habrCandidates,
  matchedWords,
} from './sprint-sources';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const now = new Date('2026-12-18T00:00:00Z');
const repo = (name: string, stars: number) => ({
  full_name: name,
  html_url: `https://github.com/${name}`,
  description: 'd',
  stargazers_count: stars,
  topics: ['x'],
  owner: { login: name.split('/')[0] },
});

describe('matchedWords', () => {
  it('matches at the start of a word, so «rag» is not in «storage»', () => {
    expect(matchedWords('Хранилище storage', ['rag'])).toBe(0);
    expect(matchedWords('RAG и поиск', ['rag'])).toBe(1);
    expect(matchedWords('Архитектурный разбор', ['архитектур'])).toBe(1);
  });

  it('counts each word once and treats ё as е', () => {
    expect(matchedWords('Всё о всём', ['все', 'все'])).toBe(1);
    expect(matchedWords('анализ   данных', ['анализ данных'])).toBe(1);
  });
});

describe('habrCandidates', () => {
  it('keeps rows that really match and ranks relevance by matched words', () => {
    const out = habrCandidates(
      [
        {
          id: 1,
          title: 'Docker и Kubernetes',
          link: 'l1',
          tags: [],
          author: 'a',
        },
        {
          id: 2,
          title: 'Про storage',
          link: 'l2',
          tags: ['rag'],
          author: null,
        },
        { id: 3, title: 'Про storage', link: 'l3', tags: ['x'], author: null },
      ],
      ['docker', 'kubernetes', 'rag'],
    );

    expect(out.map((c) => [c.ref, c.relevance])).toEqual([
      ['1', 2],
      ['2', 1],
    ]);
    expect(out[0]).toMatchObject({
      source: 'habr',
      kind: 'article',
      url: 'l1',
      author: 'a',
    });
  });
});

describe('githubRepoCandidates', () => {
  it('searches popular, recently pushed repositories by topic and merges the topics', async () => {
    const fetcher = jest.fn(async () =>
      json({ items: [repo('o/a', 1000), repo('o/b', 500)] }),
    );
    const out = await githubRepoCandidates(
      ['t1', 't2'],
      now,
      ['tok'],
      fetcher,
      async () => undefined,
    );
    const url = decodeURIComponent(
      String((fetcher.mock.calls[0] as unknown[])[0]).replace(/\+/g, ' '),
    );

    expect(url).toContain('topic:t1 stars:>300 pushed:>2026-06-21');
    expect(out.map((c) => c.ref)).toEqual(['o/a', 'o/b']);
    expect(out[0]).toMatchObject({
      source: 'github',
      kind: 'repo',
      minutes: 40,
      author: 'o',
    });
    expect(out[0].relevance).toBeGreaterThan(out[1].relevance);
  });

  it('skips a topic that fails when another works', async () => {
    let calls = 0;
    const fetcher = async () =>
      ++calls === 1 ? json({}, 500) : json({ items: [repo('o/a', 900)] });
    const out = await githubRepoCandidates(
      ['t1', 't2'],
      now,
      [],
      fetcher,
      async () => undefined,
    );

    expect(out).toHaveLength(1);
  });

  it('throws when every topic fails, and falls back to no token when the token is refused', async () => {
    await expect(
      githubRepoCandidates(
        ['t1'],
        now,
        [],
        async () => json({}, 403),
        async () => undefined,
      ),
    ).rejects.toThrow('лимит');

    const fetcher = jest.fn(async (_url: string, token: string | undefined) =>
      token ? json({}, 401) : json({ items: [repo('o/a', 900)] }),
    );

    expect(
      await githubRepoCandidates(
        ['t1'],
        now,
        ['bad'],
        fetcher,
        async () => undefined,
      ),
    ).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
