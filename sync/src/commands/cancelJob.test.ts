import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cancelJobCommand } from './cancelJob.js';

function fake(status = 'queued', resultStatus = 'cancelled') {
  const calls = { cancel: [] as Array<[number, boolean]> };
  const client = {
    getJob: async (id: number) => ({ id, status, errorMessage: null }),
    cancelJob: async (id: number, force = false) => {
      calls.cancel.push([id, force]);
      return { id, status: resultStatus };
    },
  };
  return { client: client as never, calls };
}

test('cancel-job -y cancels without asking', async () => {
  const { client, calls } = fake();
  await cancelJobCommand('42', { yes: true }, { client, isTTY: false });
  assert.deepEqual(calls.cancel, [[42, false]]);
});

test('cancel-job passes --force', async () => {
  const { client, calls } = fake('running', 'running');
  await cancelJobCommand('42', { yes: true, force: true }, { client });
  assert.deepEqual(calls.cancel, [[42, true]]);
});

test('cancel-job answering n sends nothing', async () => {
  const { client, calls } = fake();
  await cancelJobCommand('42', {}, { client, isTTY: true, confirm: async () => false });
  assert.equal(calls.cancel.length, 0);
});

test('cancel-job answering y cancels', async () => {
  const { client, calls } = fake();
  await cancelJobCommand('42', {}, { client, isTTY: true, confirm: async () => true });
  assert.equal(calls.cancel.length, 1);
});

test('cancel-job refuses without TTY and without -y', async () => {
  const { client, calls } = fake();
  await assert.rejects(cancelJobCommand('42', {}, { client, isTTY: false }), /no TTY/);
  assert.equal(calls.cancel.length, 0);
});

test('cancel-job rejects a non-numeric id', async () => {
  const { client } = fake();
  await assert.rejects(cancelJobCommand('abc', { yes: true }, { client }), /Invalid job id/);
});
