import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import AdmZip from 'adm-zip';
import { buildArchive } from '@pipe/protocol';

import type { RemoteJob } from './bridgeClient.js';
import type { WorkerConfig } from './config.js';
import { processJob } from './jobRunner.js';

// The check of a result by a second model, through the whole job: qwen does the task, deepseek reviews it (both are fake servers answering `fetch`).

const originalFetch = globalThis.fetch;
const saved = { qwen: process.env.QWEN_API_KEY, deepseek: process.env.DEEPSEEK_API_KEY };

beforeEach(() => {
  process.env.QWEN_API_KEY = 'qwen-test-key';
  process.env.DEEPSEEK_API_KEY = 'deepseek-test-key';
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [name, value] of [['QWEN_API_KEY', saved.qwen], ['DEEPSEEK_API_KEY', saved.deepseek]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function parcel(): Buffer {
  return buildArchive(
    '__subscription_manifest__.json',
    [{ relPath: 'a.ts', content: 'export const x = 1;' }],
    { issueId: '1', issueIid: '7', issueTitle: 'Add a greeting', issueDescription: 'Please add greet()', projectId: 42, branch: 'task/42-7', createdAt: new Date().toISOString() },
    [],
  ).buffer;
}

function config(workDir: string): WorkerConfig {
  return { bridgeApiUrl: 'https://bridge.example.com', bridgeApiKey: 'worker-key', stateDir: path.join(workDir, '.state'), pollIntervalSec: 10, workDir, workerName: 'test-worker', jobTimeoutSec: 1800, chatTools: 'off', verify: false };
}

function fakeClient() {
  const reviews: { jobId: number; state: string; rounds: number; summary: string }[] = [];
  const uploads: Buffer[] = [];
  const logs: string[] = [];
  const statuses: unknown[][] = [];

  return {
    reviews,
    uploads,
    logs,
    statuses,
    client: {
      updateStatus: async (...args: unknown[]) => void statuses.push(args),
      appendLog: async (_id: number, chunk: string) => void logs.push(chunk),
      getRunState: async () => ({ cancelRequested: false, extraTimeoutSec: null }),
      downloadParcel: async () => parcel(),
      uploadResult: async (_id: number, _name: string, buffer: Buffer) => void uploads.push(buffer),
      reportReview: async (jobId: number, review: { state: string; rounds: number; summary: string }) => void reviews.push({ jobId, ...review }),
      reportClaudeUsage: async () => {},
      reportQuestions: async () => {},
    },
  };
}

// qwen-plus is the author, deepseek-chat the reviewer. The author writes `greet.ts` on each of its runs (so the files on disk change); the reviewer answers from a queue.
function servers(workDir: string, verdicts: string[]) {
  const calls: { model: string; prompt: string }[] = [];
  let authorRuns = 0;

  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { model: string; messages: { role: string; content: string }[] };
    const prompt = body.messages.map((message) => message.content).join('\n');

    calls.push({ model: body.model, prompt });

    if (body.model === 'qwen-plus') {
      authorRuns++;
      const jobDir = path.join(workDir, readdirSync(workDir).find((name) => name.startsWith('job-'))!);

      mkdirSync(jobDir, { recursive: true });
      writeFileSync(path.join(jobDir, 'greet.ts'), `// version ${authorRuns}\nexport const greet = () => 'hi';\n`);

      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: `NO CHANGE: author run ${authorRuns} done` } }] }), { status: 200 });
    }

    const verdict = verdicts.shift() ?? 'no verdict, sorry';

    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: verdict } }] }), { status: 200 });
  }) as typeof fetch;

  return calls;
}

const job = (review: RemoteJob['review']): RemoteJob => ({ id: 7, sourceFileId: 1, resultFileId: null, model: 'qwen', status: 'claimed', review });

describe('processJob with a check by a second model', () => {
  it('asks for changes, has the author redo the work with the remarks, and passes the second look', async () => {
    const workDir = mkdtempSync(path.join(tmpdir(), 'worker-review-'));
    const calls = servers(workDir, ['{"verdict":"changes","summary":"no tests","issues":["greet() has no test"]}', '{"verdict":"ok","summary":"good now","issues":[]}']);
    const fake = fakeClient();

    await processJob(fake.client as never, job({ model: 'deepseek', maxRounds: 1 }), config(workDir));

    assert.deepEqual(calls.map((call) => call.model), ['qwen-plus', 'deepseek-chat', 'qwen-plus', 'deepseek-chat']);
    // the reviewer saw the task and what the author changed
    assert.match(calls[1].prompt, /Please add greet\(\)/);
    assert.match(calls[1].prompt, /greet\.ts \(added\)/);
    // the author's second run carries the remarks as data, on top of the original task
    assert.match(calls[2].prompt, /Please add greet\(\)/);
    assert.match(calls[2].prompt, /greet\(\) has no test/);
    assert.match(calls[2].prompt, /ALREADY CONTAINS your previous changes/);
    // bridge was told how it ended, and the result is the REDONE one
    assert.deepEqual(fake.reviews.map(({ state, rounds }) => ({ state, rounds })), [{ state: 'passed', rounds: 1 }]);
    assert.match(fake.reviews[0].summary, /passed after 1 redo/);
    assert.equal(fake.uploads.length, 1);
    assert.match(new AdmZip(fake.uploads[0]).readAsText('greet.ts'), /version 2/);
    assert.ok(!fake.statuses.some((call) => call[1] === 'failed'));

    rmSync(workDir, { recursive: true, force: true });
  });

  it('a reviewer cannot change the result: what it writes in its copy is gone', async () => {
    const workDir = mkdtempSync(path.join(tmpdir(), 'worker-review-ro-'));
    const calls = servers(workDir, ['{"verdict":"ok","summary":"fine","issues":[]}']);
    const fake = fakeClient();

    await processJob(fake.client as never, job({ model: 'deepseek', maxRounds: 1 }), config(workDir));

    assert.equal(calls.length, 2);
    assert.deepEqual(fake.reviews.map((review) => review.state), ['passed']);
    assert.deepEqual(readdirSync(workDir).filter((name) => name.startsWith('review-')), [], 'the copy is removed');

    rmSync(workDir, { recursive: true, force: true });
  });

  it('remarks left after the last allowed redo are reported as unresolved, and the result is still delivered', async () => {
    const workDir = mkdtempSync(path.join(tmpdir(), 'worker-review-unres-'));
    const calls = servers(workDir, ['{"verdict":"changes","issues":["first"]}', '{"verdict":"changes","summary":"still bad","issues":["second"]}']);
    const fake = fakeClient();

    await processJob(fake.client as never, job({ model: 'deepseek', maxRounds: 1 }), config(workDir));

    assert.equal(calls.filter((call) => call.model === 'qwen-plus').length, 2);
    assert.deepEqual(fake.reviews.map(({ state, rounds }) => ({ state, rounds })), [{ state: 'unresolved', rounds: 1 }]);
    assert.match(fake.reviews[0].summary, /- second/);
    assert.equal(fake.uploads.length, 1);
    assert.ok(!fake.statuses.some((call) => call[1] === 'failed'));

    rmSync(workDir, { recursive: true, force: true });
  });

  it('a reviewer that cannot be run never fails the job: «unavailable», the first result is delivered', async () => {
    const workDir = mkdtempSync(path.join(tmpdir(), 'worker-review-down-'));
    const calls = servers(workDir, []);
    const fake = fakeClient();

    delete process.env.DEEPSEEK_API_KEY;
    await processJob(fake.client as never, job({ model: 'deepseek', maxRounds: 2 }), config(workDir));

    assert.deepEqual(calls.map((call) => call.model), ['qwen-plus'], 'the reviewer was never called');
    assert.deepEqual(fake.reviews.map((review) => review.state), ['unavailable']);
    assert.match(fake.reviews[0].summary, /nobody checked/);
    assert.match(fake.reviews[0].summary, /No API key for the "deepseek" model/);
    assert.equal(fake.uploads.length, 1);
    assert.ok(!fake.statuses.some((call) => call[1] === 'failed'));

    rmSync(workDir, { recursive: true, force: true });
  });

  it('an answer without a verdict is «unavailable» too', async () => {
    const workDir = mkdtempSync(path.join(tmpdir(), 'worker-review-noverdict-'));
    servers(workDir, ['It looks fine to me, I think.']);
    const fake = fakeClient();

    await processJob(fake.client as never, job({ model: 'deepseek', maxRounds: 1 }), config(workDir));

    assert.deepEqual(fake.reviews.map((review) => review.state), ['unavailable']);
    assert.equal(fake.uploads.length, 1);

    rmSync(workDir, { recursive: true, force: true });
  });

  it('a job with no review model runs exactly as before: one model run, no report', async () => {
    const workDir = mkdtempSync(path.join(tmpdir(), 'worker-review-none-'));
    const calls = servers(workDir, []);
    const fake = fakeClient();

    await processJob(fake.client as never, job(null), config(workDir));

    assert.deepEqual(calls.map((call) => call.model), ['qwen-plus']);
    assert.deepEqual(fake.reviews, []);
    assert.equal(fake.uploads.length, 1);

    rmSync(workDir, { recursive: true, force: true });
  });

  it('the reviewer\'s key never reaches the job log', async () => {
    const workDir = mkdtempSync(path.join(tmpdir(), 'worker-review-secret-'));
    servers(workDir, ['{"verdict":"ok","summary":"the key is deepseek-test-key","issues":[]}']);
    const fake = fakeClient();

    await processJob(fake.client as never, job({ model: 'deepseek', maxRounds: 1 }), config(workDir));

    assert.ok(!fake.logs.join('').includes('deepseek-test-key'));
    assert.ok(!fake.reviews[0].summary.includes('deepseek-test-key'));

    rmSync(workDir, { recursive: true, force: true });
  });
});
