import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BridgeHttpError } from '../bridgeClient.js';
import { jobLogCommand } from './jobLog.js';

const job = (status: string, logs: string | null, logsLength?: number, errorMessage: string | null = null) => ({
  id: 42,
  status,
  errorMessage,
  logs,
  logsLength,
});

test('job-log prints only the last N lines, --tail 0 prints all', async () => {
  const text = Array.from({ length: 300 }, (_, i) => `l${i}`).join('\n') + '\n';
  const out: string[] = [];
  const code = await jobLogCommand('42', {}, { getJob: async () => job('succeeded', text), print: (t) => out.push(t) });
  assert.equal(code, 0);
  assert.equal(out[0]!.split('\n').length, 200);
  assert.ok(out[0]!.endsWith('l299'));
  const all: string[] = [];
  await jobLogCommand('42', { tail: '0' }, { getJob: async () => job('succeeded', text), print: (t) => all.push(t) });
  assert.equal(all[0], text);
});

test('job-log --follow prints each new chunk once and stops on final status', async () => {
  const calls: Array<number | undefined> = [];
  const script = [job('running', 'ab\n', 3), job('running', 'cd\n', 6), job('succeeded', '', 6)];
  const out: string[] = [];
  const code = await jobLogCommand(
    '42',
    { follow: true, interval: '1' },
    {
      getJob: async (_id, from) => {
        calls.push(from);
        return script.shift()!;
      },
      sleep: async () => {},
      print: (t) => out.push(t),
    },
  );
  assert.equal(code, 0);
  assert.deepEqual(out, ['ab', 'cd\n']);
  assert.deepEqual(calls, [undefined, 3, 6]);
});

test('job-log returns 1 for a failed job', async () => {
  const code = await jobLogCommand('42', {}, { getJob: async () => job('failed', 'x', 1, 'boom'), print: () => {} });
  assert.equal(code, 1);
});

test('job-log --follow on cancelled exits 0', async () => {
  const script = [job('running', 'a', 1), job('cancelled', 'b', 2)];
  const code = await jobLogCommand(
    '42',
    { follow: true },
    { getJob: async () => script.shift()!, sleep: async () => {}, print: () => {} },
  );
  assert.equal(code, 0);
});

test('job-log maps 404 to a one-line message', async () => {
  await assert.rejects(
    jobLogCommand('7', {}, {
      getJob: async () => {
        throw new BridgeHttpError('Reading worker job #7 failed (404): {}', 404);
      },
    }),
    /Worker job #7 not found/,
  );
});
