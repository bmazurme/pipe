import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BridgeClient } from './bridgeClient.js';

function clientWith(respond: (url: string, init: RequestInit) => Response) {
  const calls: Array<{ url: string; body: unknown }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return respond(url, init);
  }) as typeof fetch;
  const client = new BridgeClient('http://bridge.test');
  (client as unknown as { authHeader: () => Promise<Record<string, string>> }).authHeader = async () => ({});
  return { client, calls, restore: () => (globalThis.fetch = original) };
}

test('cancelJob posts to the cancel route, force only when true', async () => {
  const { client, calls, restore } = clientWith(() => Response.json({ id: 42, status: 'cancelled' }));
  try {
    assert.deepEqual(await client.cancelJob(42), { id: 42, status: 'cancelled' });
    await client.cancelJob(42, true);
  } finally {
    restore();
  }
  assert.equal(calls[0].url, 'http://bridge.test/api/v1/worker/jobs/42/cancel');
  assert.notEqual((calls[0].body as { force?: boolean }).force, true);
  assert.deepEqual(calls[1].body, { force: true });
});

test('cancelJob turns 409 into a one-line message', async () => {
  const { client, restore } = clientWith(() => Response.json({ message: 'Job is already succeeded' }, { status: 409 }));
  try {
    await assert.rejects(client.cancelJob(7), /already succeeded, nothing to stop/);
  } finally {
    restore();
  }
});
