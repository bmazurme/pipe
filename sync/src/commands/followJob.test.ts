import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { followJob, type JobState } from './followJob.js';

const job = (status: string, extra: Partial<JobState> = {}): JobState => ({
  id: 42,
  status,
  errorMessage: null,
  ...extra,
});

function fake(script: Array<JobState | Error>, pulls: boolean[] = [true]) {
  const state = { polls: 0, pulled: 0, notified: 0, sleeps: [] as number[], logsFrom: [] as number[] };
  const deps = {
    getJob: async (_id: number, logsFrom: number) => {
      state.logsFrom.push(logsFrom);
      const next = script[Math.min(state.polls++, script.length - 1)];
      if (next instanceof Error) throw next;
      return next;
    },
    pullOnce: async () => pulls[Math.min(state.pulled++, pulls.length - 1)],
    onPulled: () => {
      state.notified++;
    },
    sleep: async (ms: number) => {
      state.sleeps.push(ms);
    },
  };
  return { state, deps };
}

describe('followJob', () => {
  it('queued → running → succeeded pulls exactly once and notifies', async () => {
    const { state, deps } = fake([job('queued'), job('running'), job('succeeded')]);

    await followJob(42, 10, deps);

    assert.equal(state.polls, 3);
    assert.equal(state.pulled, 1);
    assert.equal(state.notified, 1);
    assert.deepEqual(state.sleeps, [10_000, 10_000]);
  });

  it('queued → failed throws with the job error, never pulls', async () => {
    const { state, deps } = fake([job('queued'), job('failed', { errorMessage: 'worker lost' })]);

    await assert.rejects(followJob(42, 5, deps), /Worker job #42 failed: worker lost.*automatic retry/);

    assert.equal(state.pulled, 0);
    assert.equal(state.notified, 0);
  });

  it('a cancelled job also ends in failure without pulling', async () => {
    const { state, deps } = fake([job('cancelled')]);

    await assert.rejects(followJob(42, 5, deps), /cancelled/);

    assert.equal(state.pulled, 0);
  });

  it('a thrown getJob is logged and the next tick goes on', async () => {
    const { state, deps } = fake([new Error('bridge 503'), job('running'), job('succeeded')]);

    await followJob(42, 3, deps);

    assert.equal(state.polls, 3);
    assert.equal(state.pulled, 1);
    assert.deepEqual(state.sleeps, [3000, 3000]);
  });

  it('a succeeded job whose parcel is not there yet (or a pull that throws) is retried on the next tick', async () => {
    const { state, deps } = fake([job('succeeded')], [false, true]);

    await followJob(42, 2, deps);

    assert.equal(state.pulled, 2);
    assert.equal(state.notified, 1);
  });

  it('passes the last seen log length so a poll does not re-download the log', async () => {
    const { state, deps } = fake([job('running', { logsLength: 120 }), job('running', { logsLength: 300 }), job('succeeded')]);

    await followJob(42, 1, deps);

    assert.ok(state.logsFrom[0] > 1_000_000, 'the first poll skips the log text');
    assert.deepEqual(state.logsFrom.slice(1), [120, 300]);
  });

  it('really waits between polls when no sleep is injected', async () => {
    const { state, deps } = fake([job('running'), job('succeeded')]);
    const { sleep: _unused, ...withoutSleep } = deps;
    const started = Date.now();

    await followJob(42, 0.02, withoutSleep);

    assert.equal(state.polls, 2);
    assert.ok(Date.now() - started >= 15);
  });
});
