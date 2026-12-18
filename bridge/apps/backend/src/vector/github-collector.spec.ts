import { type Fetcher, LOGIN_RE, collectGithub } from './github-collector';

const json = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) => new Response(JSON.stringify(body), { status, headers });

const repos = [
  {
    name: 'old',
    full_name: 'me/old',
    fork: false,
    size: 10,
    pushed_at: '2025-01-01T00:00:00Z',
    topics: [],
  },
  {
    name: 'new',
    full_name: 'me/new',
    fork: false,
    size: 900,
    pushed_at: '2026-12-01T00:00:00Z',
    topics: ['docker'],
  },
  {
    name: 'forked',
    full_name: 'me/forked',
    fork: true,
    size: 5,
    pushed_at: '2026-12-02T00:00:00Z',
  },
  {
    name: 'empty',
    full_name: 'me/empty',
    fork: false,
    size: 0,
    pushed_at: null,
  },
];

function fake(
  handlers: Record<string, (token: string | undefined) => Response>,
) {
  const calls: Array<{ url: string; token: string | undefined }> = [];
  const fetcher: Fetcher = async (url, token) => {
    calls.push({ url, token });

    const key = Object.keys(handlers).find((k) => url.includes(k));

    if (!key) return json({}, 404);

    return handlers[key](token);
  };

  return { fetcher, calls };
}

describe('collectGithub', () => {
  it('reads the newest own repositories with their languages, skipping forks and never-pushed ones', async () => {
    const { fetcher, calls } = fake({
      '/users/me/repos': () => json(repos),
      '/repos/me/new/languages': () => json({ TypeScript: 100 }),
      '/repos/me/old/languages': () => json({ Python: 50 }),
    });
    const facts = await collectGithub('me', [], fetcher);

    expect(facts.map((fact) => fact.ref)).toEqual(['me/new', 'me/old']);
    expect(facts[0]).toMatchObject({
      languages: { TypeScript: 100 },
      topics: ['docker'],
      sizeKb: 900,
    });
    expect(calls.every((call) => call.token === undefined)).toBe(true);
  });

  it('retries without the token when GitHub refuses it, so public data never depends on it', async () => {
    const { fetcher, calls } = fake({
      '/users/me/repos': (token) =>
        token
          ? json({ message: 'Resource not accessible' }, 403)
          : json([repos[1]]),
      '/languages': () => json({ TypeScript: 1 }),
    });
    const facts = await collectGithub('me', ['ghp_secret'], fetcher);

    expect(facts).toHaveLength(1);
    expect(
      calls
        .filter((call) => call.url.includes('/users/me/repos'))
        .map((call) => call.token),
    ).toEqual(['ghp_secret', undefined]);
  });

  it('reads the private repositories too when a token is the account’s own, and hides nothing from the model-free counters', async () => {
    const priv = {
      name: 'secret',
      full_name: 'me/secret',
      fork: false,
      size: 300,
      pushed_at: '2026-12-05T00:00:00Z',
      topics: [],
      private: true,
    };
    const { fetcher, calls } = fake({
      '/user/repos': (token) =>
        token === 'mine' ? json([priv]) : json({}, 401),
      '/user': () => json({ login: 'Me' }),
      '/repos/me/secret/languages': (token) =>
        token === 'mine' ? json({ Python: 10 }) : json({}, 404),
    });
    const facts = await collectGithub('me', ['mine'], fetcher);

    expect(facts.map((fact) => fact.ref)).toEqual(['me/secret']);
    expect(
      calls.some((call) =>
        call.url.endsWith(
          '/user/repos?affiliation=owner&sort=pushed&per_page=100',
        ),
      ),
    ).toBe(true);
    expect(calls.some((call) => call.url.includes('/users/me/repos'))).toBe(
      false,
    );
  });

  it('lists only public repositories when the token is someone else’s, trying every token before none', async () => {
    const { fetcher, calls } = fake({
      '/users/me/repos': (token) =>
        token === 'second' ? json([repos[1]]) : json({}, 403),
      '/user': () => json({ login: 'someone-else' }),
      '/languages': () => json({ Go: 1 }),
    });
    const facts = await collectGithub('me', ['first', 'second'], fetcher);

    expect(facts).toHaveLength(1);
    expect(calls.some((call) => call.url.includes('/user/repos'))).toBe(false);
    expect(
      calls
        .filter((call) => call.url.includes('/users/me/repos'))
        .map((call) => call.token),
    ).toEqual(['first', 'second']);
  });

  it('falls back to the public list when the own listing is refused', async () => {
    const { fetcher } = fake({
      '/user/repos': () => json({ message: 'nope' }, 403),
      '/users/me/repos': () => json([repos[1]]),
      '/user': () => json({ login: 'me' }),
      '/languages': () => json({ Go: 1 }),
    });

    expect(
      (await collectGithub('me', ['mine'], fetcher)).map((f) => f.ref),
    ).toEqual(['me/new']);
  });

  it('keeps the others when one repository’s languages cannot be read', async () => {
    const { fetcher } = fake({
      '/users/me/repos': () => json([repos[0], repos[1]]),
      '/repos/me/new/languages': () => json({}, 500),
      '/repos/me/old/languages': () => json({ Go: 5 }),
    });

    expect((await collectGithub('me', [], fetcher)).map((f) => f.ref)).toEqual([
      'me/old',
    ]);
  });

  it('says why an account cannot be read: not found, rate limit, other status, not a login', async () => {
    await expect(
      collectGithub(
        'ghost',
        [],
        fake({ '/users/ghost': () => json({}, 404) }).fetcher,
      ),
    ).rejects.toThrow('аккаунт не найден');
    await expect(
      collectGithub(
        'me',
        [],
        fake({
          '/users/me': () => json({}, 403, { 'x-ratelimit-remaining': '0' }),
        }).fetcher,
      ),
    ).rejects.toThrow('лимит');
    await expect(
      collectGithub(
        'me',
        [],
        fake({ '/users/me': () => json({}, 502) }).fetcher,
      ),
    ).rejects.toThrow('GitHub 502');
    await expect(collectGithub('a b', [], fake({}).fetcher)).rejects.toThrow(
      'не логин',
    );
  });

  it('accepts only the shape of a GitHub login', () => {
    for (const ok of ['ntlstl', 'a', 'my-name-1'])
      expect(LOGIN_RE.test(ok)).toBe(true);
    for (const bad of ['', '-x', 'a/b', 'a b', 'x'.repeat(40), '../etc']) {
      expect(LOGIN_RE.test(bad)).toBe(false);
    }
  });
});
