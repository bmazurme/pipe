import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { jobsCommand } from './jobs.js';
import type { WorkerJobSummary } from '../bridgeClient.js';

const NOW = Date.parse('2026-01-01T01:00:00Z');

function job(id: number, status: string, extra: Partial<WorkerJobSummary> = {}): WorkerJobSummary {
  return {
    id,
    status,
    model: 'opus',
    taskKey: `7:${id}`,
    errorMessage: null,
    workerName: 'w1',
    createdAt: '2026-01-01T00:59:00Z',
    finishedAt: null,
    ...extra,
  };
}

async function capture(run: () => Promise<void>): Promise<string> {
  const original = console.log;
  const lines: string[] = [];
  console.log = (...args: unknown[]) => void lines.push(args.join(' '));
  try {
    await run();
  } finally {
    console.log = original;
  }
  return lines.join('\n');
}

function stub(jobs: WorkerJobSummary[]) {
  const limits: number[] = [];
  return {
    limits,
    client: {
      listJobs: async (limit: number) => {
        limits.push(limit);
        return jobs;
      },
    },
  };
}

describe('jobsCommand', () => {
  it('prints one line per job and the first error line of a failed one, cut to 120 chars', async () => {
    const long = 'x'.repeat(300);
    const { client, limits } = stub([
      job(2, 'failed', { errorMessage: `${long}\nsecond line` }),
      job(1, 'succeeded', { createdAt: '2026-01-01T00:00:00Z', workerName: null }),
    ]);
    const out = await capture(() => jobsCommand({}, { client, now: () => NOW }));
    const lines = out.split('\n');
    assert.deepEqual(limits, [20]);
    assert.match(lines[0], /^#2\s+failed\s+opus\s+7:2\s+1m\s+w1$/);
    assert.equal(lines[1], `    ${'x'.repeat(119)}…`);
    assert.match(lines[2], /^#1\s+succeeded\s+opus\s+7:1\s+1h\s+-$/);
    assert.equal(lines.length, 3);
  });

  it('--status filters client-side', async () => {
    const { client } = stub([job(2, 'failed', { errorMessage: 'boom' }), job(1, 'succeeded')]);
    const out = await capture(() => jobsCommand({ status: 'failed' }, { client, now: () => NOW }));
    assert.match(out, /#2/);
    assert.match(out, /boom/);
    assert.doesNotMatch(out, /#1/);
  });

  it('--json prints the mapped list', async () => {
    const { client } = stub([job(1, 'queued')]);
    const out = await capture(() => jobsCommand({ json: true, limit: '5' }, { client }));
    const parsed = JSON.parse(out) as Array<Record<string, unknown>>;
    assert.equal(parsed[0].id, 1);
    assert.equal('logs' in parsed[0], false);
  });

  it('says so when nothing matches', async () => {
    const { client } = stub([job(1, 'queued')]);
    const out = await capture(() => jobsCommand({ status: 'failed' }, { client }));
    assert.match(out, /No worker jobs/);
  });

  it('rejects a bad limit', async () => {
    const { client } = stub([]);
    await assert.rejects(jobsCommand({ limit: '0' }, { client }), /--limit/);
    await assert.rejects(jobsCommand({ limit: '201' }, { client }), /--limit/);
    await assert.rejects(jobsCommand({ limit: 'abc' }, { client }), /--limit/);
  });
});
