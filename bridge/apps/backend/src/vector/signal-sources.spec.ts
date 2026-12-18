import {
  githubTopicCount,
  githubTopicsSource,
  habrSource,
  sinceOf,
} from './signal-sources';

const directions = [
  {
    id: 'x',
    name: 'X',
    about: '',
    requires: {},
    githubTopics: ['t1', 't2'],
    habrWords: ['слово', 'wo_rd%'],
  },
  {
    id: 'y',
    name: 'Y',
    about: '',
    requires: {},
    githubTopics: ['t3'],
    habrWords: ['y'],
  },
];
const now = new Date('2026-12-18T00:00:00Z');
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe('githubTopicCount', () => {
  it('asks for repositories of the topic created since the date', async () => {
    const fetcher = jest.fn(async () => json({ total_count: 42 }));

    await expect(
      githubTopicCount('llm', '2026-09-19', [], fetcher),
    ).resolves.toBe(42);

    const url = String((fetcher.mock.calls[0] as unknown[])[0]);

    expect(url).toContain('topic%3Allm+created%3A%3E2026-09-19');
  });

  it('retries without the token when the token is refused', async () => {
    const fetcher = jest.fn(async (_url: string, token: string | undefined) =>
      token ? json({}, 401) : json({ total_count: 7 }),
    );

    await expect(
      githubTopicCount('llm', '2026-09-19', ['bad'], fetcher),
    ).resolves.toBe(7);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('says the limit is exhausted rather than returning zero', async () => {
    await expect(
      githubTopicCount('llm', '2026-09-19', [], async () => json({}, 403)),
    ).rejects.toThrow('лимит');
  });
});

describe('githubTopicsSource', () => {
  it('sums the topics of a direction and pauses between requests', async () => {
    const counts: Record<string, number> = { t1: 10, t2: 5, t3: 7 };
    const fetcher = jest.fn(async (url: string) => {
      const topic = /topic%3A(t\d)/.exec(url)?.[1] ?? '';

      return json({ total_count: counts[topic] });
    });
    const sleep = jest.fn(async () => undefined);
    const result = await githubTopicsSource(['tok'], fetcher, sleep).collect(
      directions,
      now,
    );

    expect(result).toEqual({ x: 15, y: 7 });
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sinceOf(now)).toBe('2026-09-19');
  });

  it('fails as a whole when one request fails (no partial shares)', async () => {
    let calls = 0;
    const fetcher = async () =>
      ++calls === 2 ? json({}, 500) : json({ total_count: 1 });

    await expect(
      githubTopicsSource([], fetcher, async () => undefined).collect(
        directions,
        now,
      ),
    ).rejects.toThrow('500');
  });
});

describe('habrSource', () => {
  it('counts per direction with %word% patterns, without LIKE metacharacters', async () => {
    const count = jest.fn<Promise<number>, [string[], Date]>(
      async (patterns) => patterns.length,
    );
    const result = await habrSource(count).collect(directions, now);

    expect(result).toEqual({ x: 2, y: 1 });
    expect(count.mock.calls[0][0]).toEqual(['%слово%', '%word%']);
    expect(count.mock.calls[0][1]).toEqual(new Date('2026-09-19T00:00:00Z'));
  });
});
