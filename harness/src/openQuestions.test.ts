import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { fetchOpenQuestions, formatOpenQuestions, type BridgeLiveConfigPaths } from './bridgeLive.js';

describe('formatOpenQuestions', () => {
  it('says "No open questions." for no cards', () => {
    assert.equal(formatOpenQuestions([]), 'No open questions.');
  });

  it('marks archived cards and cuts a long first line to 160 characters', () => {
    const long = 'q'.repeat(300);
    const text = formatOpenQuestions([
      { taskKey: '402:6', archived: false, openCount: 1, open: [{ id: 5, jobId: null, text: long }] },
      { taskKey: '402:7', archived: true, openCount: 0, open: [] },
    ]);
    const [first, second] = text.split('\n\n');
    assert.deepEqual(first.split('\n'), ['402:6  (1 open)', `  #5 [job #-] ${'q'.repeat(159)}…`]);
    assert.equal(second, '402:7  (0 open, archived)');
  });

  it('skips blank leading lines of a question', () => {
    const text = formatOpenQuestions([
      { taskKey: '1:2', archived: false, openCount: 1, open: [{ id: 3, jobId: 4, text: '\n   \nreal question\nmore' }] },
    ]);
    assert.equal(text, '1:2  (1 open)\n  #3 [job #4] real question');
  });
});

describe('fetchOpenQuestions', () => {
  let dir: string;
  let paths: BridgeLiveConfigPaths;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'harness-bridge-questions-'));
    paths = { syncCredentials: path.join(dir, 'credentials.json'), syncConfig: path.join(dir, 'config.json') };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  });

  function useKey() {
    writeFileSync(paths.syncCredentials, JSON.stringify({ apiKey: 'brk_test' }));
    writeFileSync(paths.syncConfig, JSON.stringify({ bridge: { apiUrl: 'https://api.example' } }));
  }

  it('is unavailable with the key hint when no API key is configured, without fetching', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return Response.json([]);
    }) as typeof fetch;
    const result = await fetchOpenQuestions({ paths });
    assert.equal(result.available, false);
    assert.match(result.available ? '' : result.reason, /login-api-key/);
    assert.equal(calls, 0);
  });

  it('is unavailable with the reason when bridge fails, and does not throw', async () => {
    useKey();
    globalThis.fetch = (async () => new Response('down', { status: 500 })) as typeof fetch;
    const result = await fetchOpenQuestions({ paths });
    assert.equal(result.available, false);
    assert.match(result.available ? '' : result.reason, /bridge questions check failed: .*\(500\)/);
  });

  it('maps cards to their unresolved questions only', async () => {
    useKey();
    globalThis.fetch = (async () =>
      Response.json([
        {
          taskKey: '402:6',
          project: 'demo',
          openCount: 1,
          archived: false,
          questions: [
            { id: 1, text: 'open', resolved: false, jobId: 9 },
            { id: 2, text: 'done', resolved: true, jobId: 9 },
          ],
        },
      ])) as typeof fetch;
    const result = await fetchOpenQuestions({ paths });
    assert.deepEqual(result, {
      available: true,
      cards: [{ taskKey: '402:6', archived: false, openCount: 1, open: [{ id: 1, jobId: 9, text: 'open' }] }],
    });
  });

  it('requests the archived list only when all is set', async () => {
    useKey();
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      requested.push(url);
      return Response.json([]);
    }) as typeof fetch;
    await fetchOpenQuestions({ all: true, paths });
    assert.deepEqual(requested, ['https://api.example/api/v1/questions', 'https://api.example/api/v1/questions?archived=true']);
  });
});
