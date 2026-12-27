import { setTunnelProxy } from '../../common/tunnel-proxy';
import { fetchPage } from './fetch-page';

describe('fetchPage', () => {
  const realFetch = global.fetch;

  afterEach(() => {
    global.fetch = realFetch;
    setTunnelProxy(null);
  });

  it('reads directly when that works', async () => {
    global.fetch = jest.fn(
      async () => new Response('ok', { status: 200 }),
    ) as never;

    expect(await fetchPage('https://example.test/')).toBe('ok');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('says why when the direct way fails and there is no tunnel', async () => {
    global.fetch = jest.fn(
      async () => new Response('', { status: 503 }),
    ) as never;

    await expect(fetchPage('https://example.test/')).rejects.toThrow(
      'напрямую: ответил 503',
    );
  });

  it('tries the bridge’s tunnel when the direct way fails, and names both ways when both fail', async () => {
    setTunnelProxy('http://127.0.0.1:1');

    const calls: unknown[] = [];

    global.fetch = jest.fn(
      async (_url: string, init: { dispatcher?: unknown }) => {
        calls.push(init.dispatcher ? 'tunnel' : 'direct');

        if (!init.dispatcher) throw new Error('fetch failed');

        return new Response('через туннель', { status: 200 });
      },
    ) as never;

    expect(await fetchPage('https://example.test/')).toBe('через туннель');
    expect(calls).toEqual(['direct', 'tunnel']);

    global.fetch = jest.fn(async () => {
      throw new Error('fetch failed');
    }) as never;

    await expect(fetchPage('https://example.test/')).rejects.toThrow(
      'напрямую: fetch failed; через туннель: fetch failed',
    );
  });
});
