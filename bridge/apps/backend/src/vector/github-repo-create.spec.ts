import {
  createGithubRepo,
  getGithubRepo,
  githubLoginOf,
  type RepoFetcher,
} from './github-repo-create';

const TOKEN = 'ghp_SECRETSECRETSECRET1234567890';

const reply = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response => new Response(JSON.stringify(body), { status, headers });

const input = {
  name: 'vector-backend-2612',
  description: 'Практика',
  isPrivate: true,
};

describe('createGithubRepo', () => {
  it('asks for a private repository with a README and sends the token only in the header', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetcher: RepoFetcher = async (url, init) => {
      calls.push({ url, init });

      return reply(201, {
        full_name: 'ntlstl/vector-backend-2612',
        html_url: 'https://github.com/ntlstl/vector-backend-2612',
        default_branch: 'main',
        private: true,
      });
    };

    const result = await createGithubRepo(TOKEN, input, fetcher);

    expect(result).toEqual({
      ok: true,
      fullName: 'ntlstl/vector-backend-2612',
      url: 'https://github.com/ntlstl/vector-backend-2612',
      defaultBranch: 'main',
      isPrivate: true,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.github.com/user/repos');
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      name: 'vector-backend-2612',
      description: 'Практика',
      private: true,
      auto_init: true,
    });

    const headers = calls[0].init.headers as Record<string, string>;

    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(String(calls[0].init.body)).not.toContain(TOKEN);
    expect(headers['User-Agent']).toBe('ntlstl-bridge-vector/1');
  });

  it('reports a repository that came out public although private was asked for', async () => {
    const result = await createGithubRepo(TOKEN, input, async () =>
      reply(201, { full_name: 'a/b', html_url: 'u', private: false }),
    );

    expect(result).toMatchObject({ ok: true, isPrivate: false });
  });

  it('says a refused token is a token problem (401, 403, 404), and a limit is a limit', async () => {
    const kind = async (status: number, body: unknown, headers = {}) =>
      (await createGithubRepo(TOKEN, input, async () =>
        reply(status, body, headers),
      )) as {
        kind: string;
        reason: string;
      };

    expect((await kind(401, { message: 'Bad credentials' })).kind).toBe('auth');
    expect(
      (
        await kind(403, {
          message: 'Resource not accessible by personal access token',
        })
      ).kind,
    ).toBe('auth');
    expect((await kind(404, { message: 'Not Found' })).kind).toBe('auth');
    expect((await kind(403, { message: 'API rate limit exceeded' })).kind).toBe(
      'rate',
    );
    expect(
      (await kind(403, { message: 'x' }, { 'x-ratelimit-remaining': '0' }))
        .kind,
    ).toBe('rate');
  });

  it('tells a taken name from a name GitHub does not accept', async () => {
    const taken = await createGithubRepo(TOKEN, input, async () =>
      reply(422, {
        message: 'Repository creation failed.',
        errors: [{ message: 'name already exists on this account' }],
      }),
    );
    const bad = await createGithubRepo(TOKEN, input, async () =>
      reply(422, {
        message: 'Validation Failed',
        errors: [{ message: 'name is too long' }],
      }),
    );

    expect(taken).toMatchObject({ ok: false, kind: 'exists' });
    expect(bad).toMatchObject({ ok: false, kind: 'invalid' });
  });

  it('a server error or a network failure is retryable with the next way, and never mentions the token', async () => {
    const down = await createGithubRepo(TOKEN, input, async () =>
      reply(502, {}),
    );
    const dead = await createGithubRepo(TOKEN, input, async () => {
      throw new Error(`connect failed for ${TOKEN}`);
    });

    expect(down).toMatchObject({ ok: false, kind: 'network' });
    expect(dead).toMatchObject({ ok: false, kind: 'network' });

    for (const result of [down, dead])
      expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it('keeps the error texts free of the token even when GitHub echoes something back', async () => {
    const result = await createGithubRepo(TOKEN, input, async () =>
      reply(401, { message: 'Bad credentials' }),
    );

    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });
});

describe('githubLoginOf / getGithubRepo', () => {
  it('reads the login of the token, and null when it is refused or GitHub is down', async () => {
    expect(
      await githubLoginOf(TOKEN, async () => reply(200, { login: 'ntlstl' })),
    ).toBe('ntlstl');
    expect(await githubLoginOf(TOKEN, async () => reply(401, {}))).toBeNull();
    expect(
      await githubLoginOf(TOKEN, async () => {
        throw new Error('down');
      }),
    ).toBeNull();
  });

  it('reads one repository, or null when it is not there', async () => {
    const found = await getGithubRepo('t', 'ntlstl/x', async (url) => {
      expect(url).toBe('https://api.github.com/repos/ntlstl/x');

      return reply(200, {
        full_name: 'ntlstl/x',
        html_url: 'https://github.com/ntlstl/x',
        default_branch: 'trunk',
        private: true,
        created_at: '2026-12-21T09:00:00Z',
      });
    });

    expect(found).toMatchObject({
      fullName: 'ntlstl/x',
      defaultBranch: 'trunk',
      isPrivate: true,
    });
    expect(found?.createdAt?.toISOString()).toBe('2026-12-21T09:00:00.000Z');
    expect(
      await getGithubRepo('t', 'ntlstl/none', async () => reply(404, {})),
    ).toBeNull();
  });
});
