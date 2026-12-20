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

describe('followJob — bridge automatic retry', () => {
  const withRetry = (script: Record<number, Array<JobState | Error>>, retries: Array<number | null>) => {
    const polled: number[] = [];
    const counts: Record<number, number> = {};
    let r = 0;
    const state = { pulled: 0, sleeps: 0, polled };
    const deps = {
      getJob: async (id: number) => {
        polled.push(id);
        const list = script[id];
        const n = counts[id] ?? 0;
        counts[id] = n + 1;
        const next = list[Math.min(n, list.length - 1)];
        if (next instanceof Error) throw next;
        return next;
      },
      findRetry: async (): Promise<number | null> => retries[Math.min(r++, retries.length - 1)],
      pullOnce: async () => {
        state.pulled++;
        return true;
      },
      onPulled: () => {},
      sleep: async () => {
        state.sleeps++;
      },
    };
    return { state, deps };
  };
  const j = (id: number, status: string, errorMessage: string | null = null): JobState => ({ id, status, errorMessage });

  it('follows a retry and pulls its result', async () => {
    const { state, deps } = withRetry({ 1: [j(1, 'failed', 'lost')], 2: [j(2, 'running'), j(2, 'succeeded')] }, [2]);
    await followJob(1, 1, deps);
    assert.deepEqual(state.polled, [1, 2, 2]);
    assert.equal(state.pulled, 1);
  });

  it('gives up with the error after one extra tick when no retry exists', async () => {
    const { state, deps } = withRetry({ 1: [j(1, 'failed', 'boom')] }, [null]);
    await assert.rejects(followJob(1, 1, deps), /#1 failed: boom/);
    assert.equal(state.polled.length, 2);
    assert.equal(state.pulled, 0);
  });

  it('finds a retry written one tick late', async () => {
    const { state, deps } = withRetry({ 1: [j(1, 'failed')], 2: [j(2, 'succeeded')] }, [null, 2]);
    await followJob(1, 1, deps);
    assert.equal(state.pulled, 1);
  });

  it('cancelled throws at once without looking for a retry', async () => {
    let looked = false;
    const { deps } = withRetry({ 1: [j(1, 'cancelled')] }, [2]);
    deps.findRetry = async () => {
      looked = true;
      return 2;
    };
    await assert.rejects(followJob(1, 1, deps), /cancelled/);
    assert.equal(looked, false);
  });

  it('follows at most 3 retries', async () => {
    const { state, deps } = withRetry(
      { 1: [j(1, 'failed')], 2: [j(2, 'failed')], 3: [j(3, 'failed')], 4: [j(4, 'failed', 'last')] },
      [2, 3, 4, 5],
    );
    await assert.rejects(followJob(1, 1, deps), /#4 failed: last/);
    assert.equal(state.pulled, 0);
    assert.ok(!state.polled.includes(5));
  });
});
