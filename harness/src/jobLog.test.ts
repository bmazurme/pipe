import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  clampJobLogLines,
  DEFAULT_JOB_LOG_LINES,
  fetchJobLog,
  formatJobLog,
  MAX_JOB_LOG_LINES,
  tailLines,
  type BridgeLiveConfigPaths,
} from './bridgeLive.js';

// A fake bridge behind globalThis.fetch: the four list endpoints fetchLiveStatus
// reads, plus GET /worker/jobs/:id with a configurable log. Anything unexpected throws.
interface FakeBridgeOptions {
  jobs?: unknown[];
  jobDetail?: (id: number, url: string) => Response | Promise<Response>;
  seenUrls?: string[];
}

function makeConfigPaths(dir: string): BridgeLiveConfigPaths {
  return {
    syncCredentials: path.join(dir, 'credentials.json'),
    syncConfig: path.join(dir, 'config.json'),
  };
}

function installFakeBridge(options: FakeBridgeOptions = {}): void {
  const jobs = options.jobs ?? [
    {
      id: 42,
      sourceFileId: 1,
      resultFileId: null,
      model: 'gpt',
      status: 'failed',
      errorMessage: 'model refused',
      createdAt: '2026-10-04T08:00:00.000Z',
      finishedAt: '2026-10-04T08:05:00.000Z',
    },
  ];
  globalThis.fetch = (async (url: string) => {
    options.seenUrls?.push(url);
    if (url.endsWith('/api/v1/worker/status')) return Response.json({ isUp: true, workers: [] });
    if (url.endsWith('/api/v1/storage')) return Response.json([{ id: 1, taskKey: '402:6', direction: 'outbound' }]);
    if (url.endsWith('/api/v1/worker/claude-credentials')) return Response.json([]);
    if (url.endsWith('/api/v1/worker/jobs')) return Response.json(jobs);
    const detail = /\/api\/v1\/worker\/jobs\/(\d+)(\?.*)?$/.exec(url);
    if (detail) {
      const id = Number(detail[1]);
      if (options.jobDetail) return options.jobDetail(id, url);
      return Response.json({ id, logs: '', logsLength: 0 });
    }
    throw new Error(`unexpected URL: ${url}`);
  }) as typeof fetch;
}

function logWithLines(count: number): string {
  return Array.from({ length: count }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
}

describe('tailLines', () => {
  it('keeps only the last N lines and counts all of them', () => {
    assert.deepEqual(tailLines('a\nb\nc\nd\n', 2), { tail: 'c\nd', totalLines: 4, shownLines: 2 });
  });

  it('treats a trailing newline as ending the last line, not starting an empty one', () => {
    assert.equal(tailLines('a\nb\n', 10).totalLines, 2);
    assert.equal(tailLines('a\nb', 10).totalLines, 2);
  });

  it('is empty for an empty log', () => {
    assert.deepEqual(tailLines('', 5), { tail: '', totalLines: 0, shownLines: 0 });
  });
});

describe('clampJobLogLines', () => {
  it('defaults when no count is given and caps at the maximum', () => {
    assert.equal(clampJobLogLines(undefined), DEFAULT_JOB_LOG_LINES);
    assert.equal(clampJobLogLines(NaN), DEFAULT_JOB_LOG_LINES);
    assert.equal(clampJobLogLines(5000), MAX_JOB_LOG_LINES);
    assert.equal(clampJobLogLines(0), 1);
    assert.equal(clampJobLogLines(12.9), 12);
  });
});

describe('fetchJobLog', () => {
  let dir: string;
  let paths: BridgeLiveConfigPaths;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'harness-job-log-'));
    paths = makeConfigPaths(dir);
    writeFileSync(paths.syncCredentials, JSON.stringify({ apiKey: 'brk_test' }));
    writeFileSync(paths.syncConfig, JSON.stringify({ bridge: { apiUrl: 'https://api.example' } }));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    globalThis.fetch = originalFetch;
  });

  it('returns the latest job status, error and only the last N log lines', async () => {
    const seenUrls: string[] = [];
    installFakeBridge({
      seenUrls,
      jobDetail: (id) => Response.json({ id, logs: logWithLines(120), logsLength: 0 }),
    });

    const result = await fetchJobLog('402:6', { lines: 3, paths });

    assert.equal(result.available, true);
    if (!result.available) throw new Error('unreachable');
    assert.equal(result.job.id, 42);
    assert.equal(result.job.model, 'gpt');
    assert.equal(result.job.status, 'failed');
    assert.equal(result.job.errorMessage, 'model refused');
    assert.equal(result.job.finishedAt, '2026-10-04T08:05:00.000Z');
    assert.equal(result.job.totalLines, 120);
    assert.equal(result.job.shownLines, 3);
    assert.equal(result.job.tail, 'line 118\nline 119\nline 120');
    // The whole log is requested (logsFrom=0) so the tail can be taken from its end.
    assert.ok(seenUrls.some((url) => url.endsWith('/api/v1/worker/jobs/42?logsFrom=0')));
  });

  it('shows the default 80 lines when no count is given', async () => {
    installFakeBridge({ jobDetail: (id) => Response.json({ id, logs: logWithLines(100), logsLength: 0 }) });

    const result = await fetchJobLog('402:6', { paths });

    assert.equal(result.available, true);
    if (!result.available) throw new Error('unreachable');
    assert.equal(result.job.shownLines, 80);
    assert.match(result.job.tail, /^line 21\n/);
  });

  it('says there is no worker job when the task has none', async () => {
    installFakeBridge({ jobs: [] });

    const result = await fetchJobLog('402:6', { paths });

    assert.deepEqual(result, { available: false, reason: 'no worker job for 402:6' });
  });

  it('rejects a malformed key without calling bridge', async () => {
    const seenUrls: string[] = [];
    installFakeBridge({ seenUrls });

    const result = await fetchJobLog('../secrets', { paths });

    assert.equal(result.available, false);
    if (result.available) throw new Error('unreachable');
    assert.match(result.reason, /Invalid task key/);
    assert.deepEqual(seenUrls, []);
  });

  it('reports the missing API key instead of calling bridge', async () => {
    rmSync(paths.syncCredentials);

    const result = await fetchJobLog('402:6', { paths });

    assert.equal(result.available, false);
    if (result.available) throw new Error('unreachable');
    assert.match(result.reason, /no bridge API key configured/);
  });

  it('reports a failed job lookup as data, not a thrown error', async () => {
    installFakeBridge({ jobDetail: () => new Response('', { status: 500 }) });

    const result = await fetchJobLog('402:6', { paths });

    assert.equal(result.available, false);
    if (result.available) throw new Error('unreachable');
    assert.match(result.reason, /bridge job lookup failed/);
  });
});

describe('formatJobLog', () => {
  it('prints the header, the error and the tail', () => {
    const text = formatJobLog('402:6', {
      id: 42,
      model: 'gpt',
      status: 'failed',
      errorMessage: 'model refused',
      finishedAt: '2026-10-04T08:05:00.000Z',
      totalLines: 120,
      shownLines: 2,
      tail: 'line 119\nline 120',
    });

    assert.equal(
      text,
      [
        'Worker job #42 for 402:6 — gpt, failed, finished 2026-10-04T08:05:00.000Z',
        'Error: model refused',
        'Log: last 2 of 120 lines',
        'line 119\nline 120',
      ].join('\n'),
    );
  });

  it('says so for an unfinished job with an empty log', () => {
    const text = formatJobLog('402:6', {
      id: 43,
      model: 'claude',
      status: 'running',
      errorMessage: null,
      finishedAt: null,
      totalLines: 0,
      shownLines: 0,
      tail: '',
    });

    assert.equal(text, 'Worker job #43 for 402:6 — claude, running, not finished\nLog: (empty)');
  });
});
