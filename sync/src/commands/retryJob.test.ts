import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retryJobCommand } from './retryJob.js';

function fake() {
  const calls: Array<[number, { model?: string; timeoutSec?: number }]> = [];
  const client = {
    retryJob: async (id: number, o: { model?: string; timeoutSec?: number }) => {
      calls.push([id, o]);
      return { id: 99, status: 'queued', model: o.model ?? 'sonnet' };
    },
  };
  return { client: client as never, calls };
}

test('retry-job with no options sends nothing extra', async () => {
  const { client, calls } = fake();
  await retryJobCommand('42', {}, { client });
  assert.deepEqual(calls, [[42, { model: undefined, timeoutSec: undefined }]]);
});

test('retry-job converts minutes to seconds', async () => {
  const { client, calls } = fake();
  await retryJobCommand('42', { model: 'opus', timeout: '90' }, { client });
  assert.deepEqual(calls, [[42, { model: 'opus', timeoutSec: 5400 }]]);
});

test('retry-job rejects bad timeouts and ids before any request', async () => {
  const { client, calls } = fake();
  await assert.rejects(retryJobCommand('42', { timeout: '2' }, { client }), /Invalid --timeout/);
  await assert.rejects(retryJobCommand('42', { timeout: '1.5' }, { client }), /Invalid --timeout/);
  await assert.rejects(retryJobCommand('42', { timeout: '241' }, { client }), /Invalid --timeout/);
  await assert.rejects(retryJobCommand('abc', {}, { client }), /Invalid job id/);
  assert.equal(calls.length, 0);
});

test('retry-job propagates a client error (409)', async () => {
  const client = {
    retryJob: async () => {
      throw new Error('Worker job #42 is still running.');
    },
  };
  await assert.rejects(retryJobCommand('42', {}, { client: client as never }), /still running/);
});
