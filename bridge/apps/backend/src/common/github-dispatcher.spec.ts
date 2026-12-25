import {
  fetchGithub,
  githubDispatcher,
  isProxyUnreachable,
} from './github-dispatcher';

describe('githubDispatcher', () => {
  const saved = process.env.GITHUB_PROXY_URL;

  afterEach(() => {
    if (saved === undefined) delete process.env.GITHUB_PROXY_URL;
    else process.env.GITHUB_PROXY_URL = saved;
  });

  it('is nothing — a direct connection — unless GITHUB_PROXY_URL is set', () => {
    delete process.env.GITHUB_PROXY_URL;
    expect(githubDispatcher()).toBeUndefined();

    process.env.GITHUB_PROXY_URL = '   ';
    expect(githubDispatcher()).toBeUndefined();
  });

  it('is one proxy agent per URL, reused for the next call, replaced when the URL changes', () => {
    process.env.GITHUB_PROXY_URL = 'http://vpn-client:1080';
    const first = githubDispatcher();

    expect(first).toBeDefined();
    expect(githubDispatcher()).toBe(first);

    process.env.GITHUB_PROXY_URL = 'http://other-proxy:3128';
    expect(githubDispatcher()).not.toBe(first);
  });
});

const failWith = (code: string) =>
  Object.assign(new TypeError('fetch failed'), { cause: { code } });

describe('fetchGithub: the proxy first, direct when the proxy cannot be reached', () => {
  const saved = process.env.GITHUB_PROXY_URL;

  afterEach(() => {
    if (saved === undefined) delete process.env.GITHUB_PROXY_URL;
    else process.env.GITHUB_PROXY_URL = saved;
  });

  it('knows an unreachable proxy (before a byte was sent) from every other failure', () => {
    for (const code of [
      'ENOTFOUND',
      'EAI_AGAIN',
      'ECONNREFUSED',
      'EHOSTUNREACH',
      'ENETUNREACH',
    ]) {
      expect(isProxyUnreachable(failWith(code))).toBe(true);
    }

    // a timeout or a reset may have come after the request went out: a POST must not be sent twice
    for (const code of ['ETIMEDOUT', 'ECONNRESET', 'UND_ERR_CONNECT_TIMEOUT']) {
      expect(isProxyUnreachable(failWith(code))).toBe(false);
    }

    expect(isProxyUnreachable(new Error('boom'))).toBe(false);
    expect(isProxyUnreachable(null)).toBe(false);
  });

  it('goes direct when the stack proxy name does not resolve (no vpn-client on the cloud VM)', async () => {
    process.env.GITHUB_PROXY_URL = 'http://vpn-client:1080';
    const seen: unknown[] = [];
    const fetchImpl = jest.fn(
      async (_url: unknown, init?: { dispatcher?: unknown }) => {
        seen.push(init?.dispatcher);
        if (init?.dispatcher) throw failWith('ENOTFOUND');

        return new Response('{}', { status: 200 });
      },
    );

    const response = await fetchGithub(
      'https://api.github.com/x',
      { method: 'POST' },
      fetchImpl as never,
    );

    expect(response.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(seen[0]).toBeDefined();
    expect(seen[1]).toBeUndefined();
  });

  it('does not retry what may already have been sent, nor a failure with no proxy in play', async () => {
    process.env.GITHUB_PROXY_URL = 'http://vpn-client:1080';
    const timedOut = jest.fn().mockRejectedValue(failWith('ETIMEDOUT'));

    await expect(
      fetchGithub('https://api.github.com/x', {}, timedOut as never),
    ).rejects.toThrow('fetch failed');
    expect(timedOut).toHaveBeenCalledTimes(1);

    delete process.env.GITHUB_PROXY_URL;
    const direct = jest.fn().mockRejectedValue(failWith('ENOTFOUND'));

    await expect(
      fetchGithub('https://api.github.com/x', {}, direct as never),
    ).rejects.toThrow('fetch failed');
    expect(direct).toHaveBeenCalledTimes(1);
  });

  it('uses the proxy as before when it answers, and passes the answer of GitHub (an error status too) through', async () => {
    process.env.GITHUB_PROXY_URL = 'http://vpn-client:1080';
    const fetchImpl = jest.fn(
      async () => new Response('nope', { status: 403 }),
    );

    const response = await fetchGithub(
      'https://api.github.com/x',
      {},
      fetchImpl as never,
    );

    expect(response.status).toBe(403);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
