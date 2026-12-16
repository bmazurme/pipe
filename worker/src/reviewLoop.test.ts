import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { ReviewVerdict } from './review.js';
import { runReviewLoop, type ReviewLoopSteps } from './reviewLoop.js';
import type { Verification } from './verification.js';

const ok: ReviewVerdict = { verdict: 'ok', summary: 'fine', issues: [] };
const changes = (...issues: string[]): ReviewVerdict => ({ verdict: 'changes', summary: 'problems', issues });
const script = (status: Verification['status']): Verification => ({ status, summary: status, output: `${status} output`, durationSec: 1, notVerified: [] });

// The steps, with the verdicts and script results to give in order, and a record of what was asked of them.
function steps(options: { verdicts: (ReviewVerdict | null)[]; scripts?: (Verification | null)[]; maxRounds?: number; canRework?: boolean; aborted?: boolean }) {
  const calls: string[] = [];
  const reworks: { remarks: string[]; verification: Verification | null }[] = [];
  const verdicts = [...options.verdicts];
  const scripts = [...(options.scripts ?? [])];
  const value: ReviewLoopSteps = {
    maxRounds: options.maxRounds ?? 1,
    canRework: options.canRework ?? true,
    verify: async () => {
      calls.push('verify');

      return scripts.length > 0 ? scripts.shift()! : null;
    },
    review: async () => {
      calls.push('review');

      return verdicts.shift() ?? null;
    },
    rework: async (remarks, verification) => {
      calls.push('rework');
      reworks.push({ remarks, verification });
    },
    log: () => {},
    aborted: () => options.aborted ?? false,
  };

  return { value, calls, reworks };
}

describe('runReviewLoop', () => {
  it('an «ok» is passed at once, nothing is redone', async () => {
    const s = steps({ verdicts: [ok] });
    const outcome = await runReviewLoop(s.value, script('passed'));

    assert.equal(outcome.state, 'passed');
    assert.equal(outcome.rounds, 0);
    assert.deepEqual(s.calls, ['review']);
  });

  it('remarks send the work back once, then the script and the reviewer look again', async () => {
    const s = steps({ verdicts: [changes('fix a'), ok], scripts: [script('passed')] });
    const outcome = await runReviewLoop(s.value, null);

    assert.equal(outcome.state, 'passed');
    assert.equal(outcome.rounds, 1);
    assert.deepEqual(s.calls, ['review', 'rework', 'verify', 'review']);
    assert.deepEqual(s.reworks[0].remarks, ['fix a']);
    assert.equal(s.reworks[0].verification, null, 'a script that did not fail is not sent as a reason');
  });

  it('remarks left after the last round are «unresolved», with the last remarks', async () => {
    const s = steps({ verdicts: [changes('one'), changes('two')], maxRounds: 1 });
    const outcome = await runReviewLoop(s.value, null);

    assert.equal(outcome.state, 'unresolved');
    assert.equal(outcome.rounds, 1);
    assert.deepEqual(outcome.last?.issues, ['two']);
    assert.deepEqual(s.calls, ['review', 'rework', 'verify', 'review']);
  });

  it('maxRounds 0 is a verdict only: remarks are reported and nothing is redone', async () => {
    const s = steps({ verdicts: [changes('x')], maxRounds: 0 });
    const outcome = await runReviewLoop(s.value, null);

    assert.equal(outcome.state, 'unresolved');
    assert.equal(outcome.rounds, 0);
    assert.deepEqual(s.calls, ['review']);
  });

  it('a run that cannot be repeated gets a verdict only', async () => {
    const s = steps({ verdicts: [changes('x')], canRework: false });

    assert.equal((await runReviewLoop(s.value, null)).state, 'unresolved');
    assert.deepEqual(s.calls, ['review']);
  });

  it('a reviewer that said nothing is «unavailable» and is not asked again', async () => {
    const s = steps({ verdicts: [null] });
    const outcome = await runReviewLoop(s.value, null);

    assert.equal(outcome.state, 'unavailable');
    assert.equal(outcome.last, null);
    assert.deepEqual(s.calls, ['review']);
  });

  it('a failed project check alone sends the work back, even with no reviewer; the reviewer is not asked a second time', async () => {
    const s = steps({ verdicts: [null], scripts: [script('passed')], maxRounds: 2 });
    const outcome = await runReviewLoop(s.value, script('failed'));

    assert.deepEqual(s.calls, ['review', 'rework', 'verify'], 'no second «review»: the reviewer is down');
    assert.equal(s.reworks[0].verification?.status, 'failed', 'the script output goes to the main model');
    assert.deepEqual(s.reworks[0].remarks, []);
    assert.equal(outcome.state, 'unavailable');
    assert.equal(outcome.rounds, 1);
  });

  it('an «ok» from the reviewer does not outweigh a failed project check', async () => {
    const s = steps({ verdicts: [ok, ok], scripts: [script('passed')] });
    const outcome = await runReviewLoop(s.value, script('failed'));

    assert.equal(outcome.state, 'passed');
    assert.equal(outcome.rounds, 1);
    assert.equal(s.reworks.length, 1);
  });

  it('a project check still failing after the last round is «unresolved»', async () => {
    const s = steps({ verdicts: [ok, ok], scripts: [script('failed')], maxRounds: 1 });
    const outcome = await runReviewLoop(s.value, script('failed'));

    assert.equal(outcome.state, 'unresolved');
    assert.equal(outcome.verification?.status, 'failed');
  });

  it('stops redoing when the owner asked to stop', async () => {
    const s = steps({ verdicts: [changes('x')], aborted: true });

    assert.equal((await runReviewLoop(s.value, null)).state, 'unresolved');
    assert.ok(!s.calls.includes('rework'));
  });

  it('a redo that fails is the job\'s failure: it propagates', async () => {
    const s = steps({ verdicts: [changes('x')] });

    s.value.rework = async () => {
      throw new Error('timed out');
    };

    await assert.rejects(runReviewLoop(s.value, null), /timed out/);
  });
});
