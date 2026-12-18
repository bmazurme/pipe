import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { classifyAnswer, KeyProbe, probeKey, type KeyProbeResult, type KeyProbeTarget, type RequestFn } from './keyProbe.js';

const settle = () => new Promise((resolve) => setImmediate(resolve));

const target = (over: Partial<KeyProbeTarget> = {}): KeyProbeTarget => ({
  id: 1,
  provider: 'gpt',
  apiKey: 'sk-secret',
  baseUrl: null,
  model: null,
  route: 'auto',
  authScheme: 'bearer',
  extraHeaders: null,
  timeoutSec: null,
  ...over,
});

const answering =
  (status: number, text = ''): RequestFn =>
  async () => ({ status, text });

describe('classifyAnswer', () => {
  it('2xx is a working key', () => {
    assert.deepEqual(classifyAnswer(200, '{}'), { status: 'ok', note: null });
  });

  it('401 and 403 are a key the provider refuses, with its own error code in the note', () => {
    assert.deepEqual(classifyAnswer(401, JSON.stringify({ error: { code: 'invalid_api_key', message: 'Incorrect API key sk-secret' } })), { status: 'auth', note: '401 invalid_api_key' });
    assert.equal(classifyAnswer(403, 'nope').status, 'auth');
  });

  it('402 is no money; a 429 about quota is too, a plain 429 is a rate limit of a working key', () => {
    assert.equal(classifyAnswer(402, '{"error":{"message":"Insufficient Balance"}}').status, 'quota');
    assert.equal(classifyAnswer(429, JSON.stringify({ error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } })).status, 'quota');
    assert.equal(classifyAnswer(429, '{"error":{"message":"Too many requests"}}').status, 'ok');
  });

  it('a 5xx says nothing about the key; a 404/400 is an error to read, not a dead key', () => {
    assert.equal(classifyAnswer(503, '').status, 'unreachable');
    assert.deepEqual(classifyAnswer(404, '{"error":{"code":"model_not_found"}}'), { status: 'error', note: '404 model_not_found' });
  });

  it('keeps only a plain error code, never the body', () => {
    const result = classifyAnswer(401, JSON.stringify({ error: { code: 'bad code with spaces and the key sk-secret' } }));

    assert.equal(result.note, '401');
  });
});

describe('probeKey', () => {
  it('sends one token to the key\'s own server, the way a job would, through the route it chooses', async () => {
    const seen: { url: string; headers: Record<string, string>; body: string; proxy: string | undefined }[] = [];
    const result = await probeKey(
      target({ provider: 'deepseek', model: 'deepseek-chat' }),
      'http://127.0.0.1:1080',
      async (url, init, proxy) => {
        seen.push({ url, headers: init.headers, body: init.body, proxy });

        return { status: 200, text: '{}' };
      },
    );

    assert.equal(result.status, 'ok');
    assert.equal(seen.length, 1);
    assert.match(seen[0].url, /\/chat\/completions$/);
    assert.equal(seen[0].headers.Authorization, 'Bearer sk-secret');
    assert.equal(JSON.parse(seen[0].body).max_tokens, 1);
    assert.equal(JSON.parse(seen[0].body).model, 'deepseek-chat');
    assert.equal(seen[0].proxy, 'http://127.0.0.1:1080');
  });

  it('a private server is reached directly, not through the VPN', async () => {
    let proxy: string | undefined = 'unset';

    await probeKey(target({ provider: 'custom', baseUrl: 'http://192.168.50.20:11434/v1', model: 'llama', authScheme: 'none', apiKey: '' }), 'http://127.0.0.1:1080', async (_url, _init, p) => {
      proxy = p;

      return { status: 200, text: '' };
    });

    assert.equal(proxy, undefined);
  });

  it('a key that needs the VPN on a worker without one is «unreachable», not a dead key', async () => {
    const result = await probeKey(target({ provider: 'custom', baseUrl: 'https://api.example.test/v1', model: 'm', route: 'vpn' }), undefined, answering(200));

    assert.equal(result.status, 'unreachable');
  });

  it('a timeout or a refused connection is «unreachable» and says nothing about the key', async () => {
    const timeout = await probeKey(target(), undefined, async () => {
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    });
    const refused = await probeKey(target(), undefined, async () => {
      throw new Error('ECONNREFUSED sk-secret');
    });

    assert.deepEqual(timeout, { status: 'unreachable', note: 'таймаут' });
    assert.deepEqual(refused, { status: 'unreachable', note: 'нет ответа' });
    assert.ok(!JSON.stringify(refused).includes('sk-secret'));
  });
});

describe('KeyProbe', () => {
  it('tries the keys it was handed, reports each result under the worker key, and never two rounds at once', async () => {
    const sent: { key: string; id: number; result: KeyProbeResult }[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const probe = new KeyProbe({
      apiUrl: 'http://bridge.test',
      request: async () => {
        await gate;

        return { status: 401, text: '' };
      },
      send: async (_url, key, id, result) => {
        sent.push({ key, id, result });
      },
    });
    const remote = { proxyUrl: null, keyProbes: [target({ id: 4 }), target({ id: 5 })] };

    probe.consider(remote, 'brw_key');
    probe.consider(remote, 'brw_key');
    release();
    await settle();
    await settle();
    await settle();

    assert.deepEqual(
      sent.map((entry) => [entry.key, entry.id, entry.result.status]),
      [
        ['brw_key', 4, 'auth'],
        ['brw_key', 5, 'auth'],
      ],
    );
  });

  it('does nothing when no key is due, and survives a report that throws', async () => {
    let calls = 0;
    const quiet = new KeyProbe({ apiUrl: 'x', request: async () => ({ status: 200, text: '' }), send: async () => { calls += 1; } });

    quiet.consider({ keyProbes: [] }, 'k');
    quiet.consider({}, 'k');
    await settle();
    assert.equal(calls, 0);

    const failing = new KeyProbe({
      apiUrl: 'x',
      request: async () => ({ status: 200, text: '' }),
      send: async () => {
        throw new Error('bridge down');
      },
    });

    failing.consider({ keyProbes: [target()] }, 'k');
    await settle();
    await settle();
    failing.consider({ keyProbes: [target()] }, 'k');
  });
});
