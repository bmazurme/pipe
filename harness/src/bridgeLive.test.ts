import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  clampRecentJobsLimit,
  DEFAULT_RECENT_JOBS_LIMIT,
  fetchLiveStatus,
  fetchRecentJobs,
  formatRecentJobs,
  loadBridgeLiveConfig,
  MAX_RECENT_JOBS_LIMIT,
  type BridgeLiveConfigPaths,
  type RecentJob,
} from './bridgeLive.js';

function makeConfigPaths(dir: string): BridgeLiveConfigPaths {
  return {
    syncCredentials: path.join(dir, 'credentials.json'),
    syncConfig: path.join(dir, 'config.json'),
  };
}

describe('loadBridgeLiveConfig', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'harness-bridge-live-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('is undefined when neither file exists', () => {
    assert.equal(loadBridgeLiveConfig(makeConfigPaths(dir)), undefined);
  });

  it('is undefined when the credentials file has no apiKey (refresh-token-only login)', () => {
    const paths = makeConfigPaths(dir);
    writeFileSync(paths.syncCredentials, JSON.stringify({ refreshToken: 'r' }));
    writeFileSync(paths.syncConfig, JSON.stringify({ bridge: { apiUrl: 'https://api.example' } }));

    assert.equal(loadBridgeLiveConfig(paths), undefined);
  });

  it('combines apiKey + apiUrl from the two files when both are present', () => {
    const paths = makeConfigPaths(dir);
    writeFileSync(paths.syncCredentials, JSON.stringify({ apiKey: 'brk_test' }));
    writeFileSync(paths.syncConfig, JSON.stringify({ bridge: { apiUrl: 'https://api.example' } }));

    assert.deepEqual(loadBridgeLiveConfig(paths), { apiUrl: 'https://api.example', apiKey: 'brk_test' });
  });
});

describe('fetchLiveStatus', () => {
  let dir: string;
  let paths: BridgeLiveConfigPaths;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'harness-bridge-live-'));
    paths = makeConfigPaths(dir);
    writeFileSync(paths.syncCredentials, JSON.stringify({ apiKey: 'brk_test' }));
    writeFileSync(paths.syncConfig, JSON.stringify({ bridge: { apiUrl: 'https://api.example' } }));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    globalThis.fetch = originalFetch;
  });

  it('reports unavailable with a clear reason when there is no API key configured', async () => {
    rmSync(paths.syncCredentials);

    const result = await fetchLiveStatus(paths);

    assert.equal(result.available, false);
    if (result.available) throw new Error('unreachable');
    assert.match(result.reason, /no bridge API key configured/);
  });

  it('reports unavailable with the error message when a bridge call fails', async () => {
    globalThis.fetch = (async () => new Response('', { status: 500 })) as typeof fetch;

    const result = await fetchLiveStatus(paths);

    assert.equal(result.available, false);
    if (result.available) throw new Error('unreachable');
    assert.match(result.reason, /bridge live check failed/);
  });

  it('joins jobs and storage files into a per-task view, by taskKey', async () => {
    globalThis.fetch = (async (url: string) => {
      if (url.endsWith('/api/v1/worker/status')) {
        return Response.json({ isUp: true, workers: [{ name: 'worker-1', lastSeenAt: '2026-10-04T09:00:00.000Z', isUp: true }] });
      }
      if (url.endsWith('/api/v1/storage')) {
        return Response.json([
          { id: 1, taskKey: '402:6', direction: 'outbound' },
          { id: 2, taskKey: '402:6', direction: 'result' },
          { id: 3, taskKey: null, direction: null },
        ]);
      }
      if (url.endsWith('/api/v1/worker/jobs')) {
        return Response.json([
          {
            id: 42,
            sourceFileId: 1,
            resultFileId: 2,
            model: 'gpt',
            status: 'succeeded',
            errorMessage: null,
            createdAt: '2026-10-04T08:00:00.000Z',
            finishedAt: '2026-10-04T08:05:00.000Z',
          },
        ]);
      }
      if (url.endsWith('/api/v1/worker/claude-credentials')) {
        return Response.json([{ id: 1, name: 'sonnet-key', createdAt: '2026-10-01T00:00:00.000Z' }]);
      }
      throw new Error(`unexpected URL: ${url}`);
    }) as typeof fetch;

    const result = await fetchLiveStatus(paths);

    assert.equal(result.available, true);
    if (!result.available) throw new Error('unreachable');
    assert.equal(result.data.worker.isUp, true);
    assert.deepEqual(result.data.claudeCredentials, [{ name: 'sonnet-key', createdAt: '2026-10-01T00:00:00.000Z' }]);

    const task = result.data.tasks.get('402:6');
    assert.ok(task);
    assert.equal(task?.hasResultInStorage, true);
    assert.deepEqual(task?.job, {
      id: 42,
      status: 'succeeded',
      model: 'gpt',
      errorMessage: null,
      createdAt: '2026-10-04T08:00:00.000Z',
      finishedAt: '2026-10-04T08:05:00.000Z',
    });
  });

  it('marks a task with an outbound file but no result file as not-yet-resulted', async () => {
    globalThis.fetch = (async (url: string) => {
      if (url.endsWith('/api/v1/worker/status')) {
        return Response.json({ isUp: false, workers: [] });
      }
      if (url.endsWith('/api/v1/storage')) {
        return Response.json([{ id: 1, taskKey: '402:7', direction: 'outbound' }]);
      }
      if (url.endsWith('/api/v1/worker/jobs')) {
        return Response.json([]);
      }
      if (url.endsWith('/api/v1/worker/claude-credentials')) {
        return Response.json([]);
      }
      throw new Error(`unexpected URL: ${url}`);
    }) as typeof fetch;

    const result = await fetchLiveStatus(paths);

    assert.equal(result.available, true);
    if (!result.available) throw new Error('unreachable');
    assert.equal(result.data.tasks.get('402:7')?.hasResultInStorage, false);
    assert.equal(result.data.tasks.get('402:7')?.job, undefined);
  });

  it('exposes configured Claude credential names without their token values', async () => {
    globalThis.fetch = (async (url: string) => {
      if (url.endsWith('/api/v1/worker/status')) return Response.json({ isUp: true, workers: [] });
      if (url.endsWith('/api/v1/storage')) return Response.json([]);
      if (url.endsWith('/api/v1/worker/jobs')) return Response.json([]);
      if (url.endsWith('/api/v1/worker/claude-credentials')) {
        return Response.json([
          { id: 1, name: 'personal', createdAt: '2026-09-01T00:00:00.000Z' },
          { id: 2, name: 'work', createdAt: '2026-09-15T00:00:00.000Z' },
        ]);
      }
      throw new Error(`unexpected URL: ${url}`);
    }) as typeof fetch;

    const result = await fetchLiveStatus(paths);

    assert.equal(result.available, true);
    if (!result.available) throw new Error('unreachable');
    assert.deepEqual(result.data.claudeCredentials, [
      { name: 'personal', createdAt: '2026-09-01T00:00:00.000Z' },
      { name: 'work', createdAt: '2026-09-15T00:00:00.000Z' },
    ]);
  });
});

describe('fetchRecentJobs', () => {
  let dir: string;
  let paths: BridgeLiveConfigPaths;
  const originalFetch = globalThis.fetch;

  // Job 1 (source file 1 → 402:6, failed, multi-line error), job 2 (no source file, newest), job 3 (same task, oldest, failed).
  const jobs = [
    { id: 1, sourceFileId: 1, resultFileId: null, model: 'gpt', status: 'failed', errorMessage: 'boom\nstack line', createdAt: '2026-10-04T08:00:00.000Z', finishedAt: null },
    { id: 2, sourceFileId: null, resultFileId: null, model: 'deepseek', status: 'succeeded', errorMessage: null, createdAt: '2026-10-04T09:00:00.000Z', finishedAt: null },
    { id: 3, sourceFileId: 1, resultFileId: null, model: 'gpt', status: 'failed', errorMessage: 'timed out', createdAt: '2026-10-04T07:00:00.000Z', finishedAt: null },
  ];

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'harness-recent-jobs-'));
    paths = makeConfigPaths(dir);
    writeFileSync(paths.syncCredentials, JSON.stringify({ apiKey: 'brk_test' }));
    writeFileSync(paths.syncConfig, JSON.stringify({ bridge: { apiUrl: 'https://api.example' } }));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    globalThis.fetch = originalFetch;
  });

  function useFakeBridge(bridgeJobs: unknown[]) {
    globalThis.fetch = (async (url: string) => {
      if (url.endsWith('/api/v1/storage')) return Response.json([{ id: 1, taskKey: '402:6', direction: 'outbound' }]);
      if (url.endsWith('/api/v1/worker/jobs')) return Response.json(bridgeJobs);
      throw new Error(`unexpected URL: ${url}`);
    }) as typeof fetch;
  }

  async function ids(options: Parameters<typeof fetchRecentJobs>[0] = {}): Promise<number[]> {
    const result = await fetchRecentJobs({ ...options, paths });
    if (!result.available) throw new Error(result.reason);
    return result.jobs.map((job) => job.id);
  }

  it('reports unavailable with a clear reason when there is no API key configured', async () => {
    rmSync(paths.syncCredentials);

    const result = await fetchRecentJobs({ paths });

    assert.equal(result.available, false);
    if (result.available) throw new Error('unreachable');
    assert.match(result.reason, /no bridge API key configured/);
  });

  it('reports unavailable with the error message when bridge is unreachable', async () => {
    globalThis.fetch = (async () => new Response('', { status: 500 })) as typeof fetch;

    const result = await fetchRecentJobs({ paths });

    assert.equal(result.available, false);
    if (result.available) throw new Error('unreachable');
    assert.match(result.reason, /bridge jobs check failed/);
  });

  it('sorts newest first and maps each job to its task key (or null without a source file)', async () => {
    useFakeBridge(jobs);

    const result = await fetchRecentJobs({ paths });

    assert.equal(result.available, true);
    if (!result.available) throw new Error('unreachable');
    assert.deepEqual(
      result.jobs.map((job) => [job.id, job.taskKey]),
      [
        [2, null],
        [1, '402:6'],
        [3, '402:6'],
      ],
    );
  });

  it('filters by status before applying the limit', async () => {
    useFakeBridge(jobs);

    assert.deepEqual(await ids({ status: 'failed' }), [1, 3]);
    assert.deepEqual(await ids({ status: 'failed', limit: 1 }), [1]);
    assert.deepEqual(await ids({ status: 'cancelled' }), []);
  });

  it('limits to the default count and clamps an out-of-range limit', async () => {
    useFakeBridge(Array.from({ length: 250 }, (_, i) => ({ ...jobs[0], id: i + 1, createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString() })));

    assert.equal((await ids()).length, DEFAULT_RECENT_JOBS_LIMIT);
    assert.equal((await ids({ limit: 500 })).length, MAX_RECENT_JOBS_LIMIT);
    assert.deepEqual(await ids({ limit: 2 }), [250, 249]);
  });

  it('clampRecentJobsLimit defaults a missing or non-numeric limit and clamps to 1..200', () => {
    assert.equal(clampRecentJobsLimit(undefined), DEFAULT_RECENT_JOBS_LIMIT);
    assert.equal(clampRecentJobsLimit(Number.NaN), DEFAULT_RECENT_JOBS_LIMIT);
    assert.equal(clampRecentJobsLimit(0), 1);
    assert.equal(clampRecentJobsLimit(7.9), 7);
    assert.equal(clampRecentJobsLimit(10_000), MAX_RECENT_JOBS_LIMIT);
  });
});

describe('formatRecentJobs', () => {
  const now = Date.parse('2026-10-04T10:00:00.000Z');
  const recent = (overrides: Partial<RecentJob>): RecentJob => ({
    id: 1,
    status: 'succeeded',
    model: 'gpt',
    errorMessage: null,
    createdAt: '2026-10-04T09:00:00.000Z',
    taskKey: null,
    ...overrides,
  });

  it('prints one aligned row per job, with the first error line only under a failed job', () => {
    const text = formatRecentJobs(
      [
        recent({ id: 2, status: 'succeeded', model: 'deepseek', createdAt: '2026-10-04T09:00:00.000Z' }),
        recent({ id: 1, status: 'failed', taskKey: '402:6', errorMessage: '\nboom\nstack line', createdAt: '2026-10-04T08:00:00.000Z' }),
        recent({ id: 3, status: 'cancelled', taskKey: '402:6', errorMessage: 'not shown', createdAt: '2026-09-30T10:00:00.000Z' }),
      ],
      now,
    );

    assert.equal(
      text,
      ['#2  succeeded  deepseek  -      1h', '#1  failed     gpt       402:6  2h', '    boom', '#3  cancelled  gpt       402:6  4d'].join('\n'),
    );
  });

  it('cuts a long error line to 120 characters', () => {
    const text = formatRecentJobs([recent({ status: 'failed', errorMessage: 'x'.repeat(300) })], now);
    const [, errorLine] = text.split('\n');
    assert.equal(errorLine.trim().length, 120);
    assert.ok(errorLine.trim().endsWith('…'));
  });

  it('says so when there are no jobs, naming the status when one was asked for', () => {
    assert.equal(formatRecentJobs([], now), 'No worker jobs found.');
    assert.equal(formatRecentJobs([], now, 'failed'), 'No worker jobs with status failed.');
  });

  it('shows seconds and minutes for a very recent job, and "?" for an unparseable time', () => {
    const text = formatRecentJobs(
      [
        recent({ id: 1, createdAt: '2026-10-04T09:59:30.000Z' }),
        recent({ id: 2, createdAt: '2026-10-04T09:30:00.000Z' }),
        recent({ id: 3, createdAt: 'not a date' }),
      ],
      now,
    );
    assert.match(text, /#1 .* 30s$/m);
    assert.match(text, /#2 .* 30m$/m);
    assert.match(text, /#3 .* \?$/m);
  });
});
