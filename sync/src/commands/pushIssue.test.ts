import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { extractIssueArchive } from '../issuePack.js';
import { CREDENTIALS_PATH } from '../paths.js';
import { saveApiKey } from '../credentials.js';
import type { GitlabIssue } from '../gitlabClient.js';
import type { ProjectConfig, SyncConfig } from '../types.js';
import {
  assertRunOptions,
  buildAndUploadIssueParcel,
  formatStartAt,
  parseReview,
  parseReviewRounds,
  parseStartAt,
} from './pushIssue.js';

// Backs up/restores the real CREDENTIALS_PATH (a fixed path, not injectable)
// so a developer's actual saved credentials survive running this suite.
// That file is shared with gitlabWorker.test.ts's own backup/restore of the
// same path — the "test" script's --test-concurrency=1 (see package.json)
// is required so the two files' before/after hooks never interleave.
const originalFetch = globalThis.fetch;
const originalCredentials = existsSync(CREDENTIALS_PATH) ? readFileSync(CREDENTIALS_PATH, 'utf-8') : null;

before(() => {
  // buildAndUploadIssueParcel's client.upload() call needs *some* credential
  // to authorize with — an API key (item #8) skips the refresh-token dance
  // entirely, so the test only has to mock the one upload request below.
  saveApiKey('brk_test-key');
});

after(() => {
  if (originalCredentials === null) {
    rmSync(CREDENTIALS_PATH, { force: true });
  } else {
    writeFileSync(CREDENTIALS_PATH, originalCredentials);
  }
  globalThis.fetch = originalFetch;
});

function makeProject(projectPath: string, overrides: Partial<ProjectConfig> = {}): ProjectConfig {
  return { name: 'demo', path: projectPath, dictionary: undefined, ...overrides };
}

const config: SyncConfig = { bridge: { apiUrl: 'https://bridge.example.com' }, projects: [] };

const issue: GitlabIssue = {
  id: 14324,
  iid: 628,
  project_id: 173,
  title: 'Fix ClearingIdentifier',
  description: 'See ClearingIdentifier for details',
};

describe('buildAndUploadIssueParcel', () => {
  it('anonymizes files and issue text, then uploads the parcel', async () => {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'export const owner = "ClearingIdentifier";');
    const dictionaryPath = path.join(projectPath, 'dict.json');
    writeFileSync(dictionaryPath, JSON.stringify({ ClearingIdentifier: '{{ENTITY}}' }));

    let uploadedBuffer: Buffer | undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      assert.equal(url, 'https://bridge.example.com/api/v1/storage');
      const body = init?.body as unknown as { get(name: string): unknown };
      const file = body.get('file') as Blob;
      uploadedBuffer = Buffer.from(await file.arrayBuffer());
      return new Response(
        JSON.stringify({ id: 1, originalName: '173-628.subscription.zip', mimeType: 'application/zip', size: uploadedBuffer.length, createdAt: new Date().toISOString() }),
        { status: 201 },
      );
    }) as typeof fetch;

    const project = makeProject(projectPath, { dictionary: dictionaryPath, include: ['**/*.ts'] });
    const result = await buildAndUploadIssueParcel(project, config, issue, 'task/173-628', 'gitlab-token');

    assert.ok(result);
    assert.equal(result!.filename, '173-628.subscription.zip');
    assert.equal(result!.fileCount, 1);
    assert.equal(result!.encrypted, false);

    const { manifest, files } = extractIssueArchive(uploadedBuffer!);
    assert.equal(manifest.branch, 'task/173-628');
    assert.equal(manifest.issueTitle, 'Fix {{ENTITY}}');
    assert.equal(manifest.issueDescription, 'See {{ENTITY}} for details');
    assert.equal(files[0].content, 'export const owner = "{{ENTITY}}";');

    rmSync(projectPath, { recursive: true, force: true });
  });

  it('--strict aborts (and uploads nothing) when the leak scan finds something', async () => {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-strict-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'const contact = "oncall@acme-corp.example";');

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('should not be called');
    }) as typeof fetch;

    const project = makeProject(projectPath, { include: ['**/*.ts'] });

    await assert.rejects(
      buildAndUploadIssueParcel(project, config, issue, 'task/173-628', 'gitlab-token', { strict: true }),
      /--strict/,
    );
    assert.equal(fetchCalled, false);

    rmSync(projectPath, { recursive: true, force: true });
  });

  it('without --strict, a leak finding only warns and the upload still proceeds', async () => {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-warn-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'const contact = "oncall@acme-corp.example";');

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(
        JSON.stringify({ id: 1, originalName: '173-628.subscription.zip', mimeType: 'application/zip', size: 1, createdAt: new Date().toISOString() }),
        { status: 201 },
      );
    }) as typeof fetch;

    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    const result = await buildAndUploadIssueParcel(project, config, issue, 'task/173-628', 'gitlab-token');

    assert.ok(result);
    assert.equal(fetchCalled, true);

    rmSync(projectPath, { recursive: true, force: true });
  });

  it('--dry-run previews and uploads nothing', async () => {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-dry-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'export const a = 1;');

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('should not be called');
    }) as typeof fetch;

    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    const result = await buildAndUploadIssueParcel(project, config, issue, 'task/173-628', 'gitlab-token', {
      dryRun: true,
    });

    assert.equal(result, null);
    assert.equal(fetchCalled, false);

    rmSync(projectPath, { recursive: true, force: true });
  });

  it('--dry-run --strict still aborts on a leak finding', async () => {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-dry-strict-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'const contact = "oncall@acme-corp.example";');

    globalThis.fetch = (async () => {
      throw new Error('should not be called');
    }) as typeof fetch;

    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    await assert.rejects(
      buildAndUploadIssueParcel(project, config, issue, 'task/173-628', 'gitlab-token', { dryRun: true, strict: true }),
      /--strict/,
    );

    rmSync(projectPath, { recursive: true, force: true });
  });

  it('returns null and uploads nothing when no files match', async () => {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-empty-'));
    mkdirSync(projectPath, { recursive: true });

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('should not be called');
    }) as typeof fetch;

    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    const result = await buildAndUploadIssueParcel(project, config, issue, 'task/173-628', 'gitlab-token');

    assert.equal(result, null);
    assert.equal(fetchCalled, false);

    rmSync(projectPath, { recursive: true, force: true });
  });
});

describe('buildAndUploadIssueParcel — issue comments', () => {
  const gitlabConfig: SyncConfig = { ...config, gitlab: { apiUrl: 'https://gitlab.example.com/api/v4' } };
  const PNG_BYTES = new Uint8Array([1, 2, 3, 4]);

  // Routes the notes request, image downloads and the bridge upload; `notes` is what the notes API answers
  // (a Response for a failure), and the uploaded parcel is handed back for inspection.
  function mockFetch(notes: unknown[] | Response): { uploaded: () => Buffer | undefined; urls: string[] } {
    let uploadedBuffer: Buffer | undefined;
    const urls: string[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      urls.push(url);
      if (url.includes('/issues/628/notes')) {
        return notes instanceof Response ? notes : new Response(JSON.stringify(notes), { status: 200 });
      }
      if (url.includes('/uploads/')) {
        return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes('/api/v1/storage')) {
        const body = init?.body as unknown as { get(name: string): unknown };
        uploadedBuffer = Buffer.from(await (body.get('file') as Blob).arrayBuffer());
        return new Response(
          JSON.stringify({ id: 1, originalName: '173-628.subscription.zip', mimeType: 'application/zip', size: uploadedBuffer.length, createdAt: new Date().toISOString() }),
          { status: 201 },
        );
      }
      throw new Error(`Unexpected fetch to ${url}`);
    }) as typeof fetch;
    return { uploaded: () => uploadedBuffer, urls };
  }

  function makeProjectDir(prefix: string): string {
    const projectPath = mkdtempSync(path.join(tmpdir(), prefix));
    writeFileSync(path.join(projectPath, 'a.ts'), 'export const a = 1;');
    return projectPath;
  }

  it('anonymizes the non-system notes into issueComments, oldest first, and takes images from them', async () => {
    const projectPath = makeProjectDir('sync-cli-push-issue-comments-');
    const dictionaryPath = path.join(projectPath, 'dict.json');
    writeFileSync(dictionaryPath, JSON.stringify({ ClearingIdentifier: '{{ENTITY}}', 'Ivan Petrov': '{{PERSON}}' }));

    const fetchMock = mockFetch([
      { id: 1, body: 'ClearingIdentifier must also cover refunds', system: false, created_at: '2026-11-01T10:00:00Z', author: { name: 'Ivan Petrov' } },
      { id: 2, body: 'changed the description', system: true, created_at: '2026-11-01T11:00:00Z', author: { name: 'Ivan Petrov' } },
      { id: 3, body: 'Screenshot: ![shot](/uploads/abc/shot.png)', system: false, created_at: '2026-11-02T09:00:00Z', author: { username: 'qa' } },
    ]);

    const project = makeProject(projectPath, { dictionary: dictionaryPath, include: ['**/*.ts'] });
    const result = await buildAndUploadIssueParcel(project, gitlabConfig, issue, 'task/173-628', 'gitlab-token');

    assert.ok(result);
    const { manifest, assets } = extractIssueArchive(fetchMock.uploaded()!);
    assert.deepEqual(manifest.issueComments, [
      { author: '{{PERSON}}', createdAt: '2026-11-01T10:00:00Z', body: '{{ENTITY}} must also cover refunds' },
      { author: 'qa', createdAt: '2026-11-02T09:00:00Z', body: 'Screenshot: ![shot](/uploads/abc/shot.png)' },
    ]);
    assert.deepEqual(
      assets.map((asset) => asset.relPath),
      ['issue-images/shot.png'],
    );

    rmSync(projectPath, { recursive: true, force: true });
  });

  it('leaves issueComments out when the issue has no comments', async () => {
    const projectPath = makeProjectDir('sync-cli-push-issue-no-comments-');
    const fetchMock = mockFetch([]);

    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    await buildAndUploadIssueParcel(project, gitlabConfig, issue, 'task/173-628', 'gitlab-token');

    const { manifest } = extractIssueArchive(fetchMock.uploaded()!);
    assert.equal('issueComments' in manifest, false);

    rmSync(projectPath, { recursive: true, force: true });
  });

  it('--strict aborts on a leak found in a comment', async () => {
    const projectPath = makeProjectDir('sync-cli-push-issue-comment-leak-');
    const fetchMock = mockFetch([
      { id: 1, body: 'ping oncall@acme-corp.example', system: false, created_at: '2026-11-01T10:00:00Z', author: { name: 'x' } },
    ]);

    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(' '));
    try {
      await assert.rejects(
        buildAndUploadIssueParcel(project, gitlabConfig, issue, 'task/173-628', 'gitlab-token', { strict: true }),
        /--strict/,
      );
    } finally {
      console.warn = originalWarn;
    }
    assert.ok(warnings.some((line) => line.includes('issue comment 1')));
    assert.equal(fetchMock.uploaded(), undefined);

    rmSync(projectPath, { recursive: true, force: true });
  });

  it('pushes without comments when the notes request fails', async () => {
    const projectPath = makeProjectDir('sync-cli-push-issue-notes-fail-');
    const fetchMock = mockFetch(new Response('boom', { status: 500 }));

    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    const result = await buildAndUploadIssueParcel(project, gitlabConfig, issue, 'task/173-628', 'gitlab-token');

    assert.ok(result);
    const { manifest } = extractIssueArchive(fetchMock.uploaded()!);
    assert.equal(manifest.issueComments, undefined);

    rmSync(projectPath, { recursive: true, force: true });
  });
});

describe('buildAndUploadIssueParcel — operator note', () => {
  const gitlabConfig: SyncConfig = { ...config, gitlab: { apiUrl: 'https://gitlab.example.com/api/v4' } };

  function mockFetch(notes: unknown[]): { uploaded: () => Buffer | undefined; calls: string[] } {
    let uploadedBuffer: Buffer | undefined;
    const calls: string[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.includes('/issues/628/notes')) return new Response(JSON.stringify(notes), { status: 200 });
      if (url.includes('/api/v1/storage')) {
        const body = init?.body as unknown as { get(name: string): unknown };
        uploadedBuffer = Buffer.from(await (body.get('file') as Blob).arrayBuffer());
        return new Response(
          JSON.stringify({ id: 1, originalName: 'x.zip', mimeType: 'application/zip', size: uploadedBuffer.length, createdAt: new Date().toISOString() }),
          { status: 201 },
        );
      }
      throw new Error(`Unexpected fetch to ${url}`);
    }) as typeof fetch;
    return { uploaded: () => uploadedBuffer, calls };
  }

  function makeDir(prefix: string): string {
    const dir = mkdtempSync(path.join(tmpdir(), prefix));
    writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;');
    return dir;
  }

  it('appends the note as the last issueComments entry, anonymized, without touching GitLab', async () => {
    const dir = makeDir('sync-cli-note-');
    const dictionaryPath = path.join(dir, 'dict.json');
    writeFileSync(dictionaryPath, JSON.stringify({ ClearingIdentifier: '{{ENTITY}}' }));
    const fetchMock = mockFetch([
      { id: 1, body: 'first', system: false, created_at: '2026-11-01T10:00:00Z', author: { name: 'qa' } },
    ]);

    const project = makeProject(dir, { dictionary: dictionaryPath, include: ['**/*.ts'] });
    await buildAndUploadIssueParcel(project, gitlabConfig, issue, 'task/173-628', 'gitlab-token', {
      note: 'only change ClearingIdentifier parser',
    });

    const { manifest } = extractIssueArchive(fetchMock.uploaded()!);
    const comments = manifest.issueComments!;
    assert.equal(comments.length, 2);
    assert.equal(comments[0]!.body, 'first');
    assert.equal(comments[1]!.author, 'operator note (sync-cli)');
    assert.equal(comments[1]!.body, 'only change {{ENTITY}} parser');
    assert.equal(fetchMock.calls.some((c) => c.startsWith('POST') && c.includes('/notes')), false);

    rmSync(dir, { recursive: true, force: true });
  });

  it('ignores an empty note', async () => {
    const dir = makeDir('sync-cli-note-empty-');
    const fetchMock = mockFetch([]);
    const project = makeProject(dir, { include: ['**/*.ts'] });
    await buildAndUploadIssueParcel(project, gitlabConfig, issue, 'task/173-628', 'gitlab-token', { note: '  ' });
    const { manifest } = extractIssueArchive(fetchMock.uploaded()!);
    assert.equal('issueComments' in manifest, false);
    rmSync(dir, { recursive: true, force: true });
  });

  it('--strict aborts on a leak in the note', async () => {
    const dir = makeDir('sync-cli-note-leak-');
    const fetchMock = mockFetch([]);
    const project = makeProject(dir, { include: ['**/*.ts'] });
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(' '));
    try {
      await assert.rejects(
        buildAndUploadIssueParcel(project, gitlabConfig, issue, 'task/173-628', 'gitlab-token', {
          strict: true,
          note: 'ping oncall@acme-corp.example',
        }),
        /--strict/,
      );
    } finally {
      console.warn = originalWarn;
    }
    assert.ok(warnings.some((line) => line.includes('operator note')));
    assert.equal(fetchMock.uploaded(), undefined);
    rmSync(dir, { recursive: true, force: true });
  });

  it('--dry-run reports the note and uploads nothing', async () => {
    const dir = makeDir('sync-cli-note-dry-');
    const fetchMock = mockFetch([]);
    const project = makeProject(dir, { include: ['**/*.ts'] });
    const infos: string[] = [];
    const originalLog = console.log;
    const originalInfo = console.info;
    console.log = console.info = (...args: unknown[]) => void infos.push(args.map(String).join(' '));
    try {
      const result = await buildAndUploadIssueParcel(project, gitlabConfig, issue, 'task/173-628', 'gitlab-token', {
        dryRun: true,
        note: 'abc',
      });
      assert.equal(result, null);
    } finally {
      console.log = originalLog;
      console.info = originalInfo;
    }
    assert.ok(infos.some((l) => l.includes('Note: yes (3 chars)')));
    assert.equal(fetchMock.uploaded(), undefined);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('buildAndUploadIssueParcel — --run', () => {
  function setup(): { projectPath: string; calls: { url: string; body?: unknown }[] } {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-run-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'export const a = 1;');
    const calls: { url: string; body?: unknown }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/v1/worker/jobs')) {
        calls.push({ url, body: JSON.parse(String(init?.body)) });
        return Response.json({ id: 42, status: 'queued' }, { status: 201 });
      }
      calls.push({ url });
      return Response.json({ id: 7, originalName: 'x.zip', mimeType: 'application/zip', size: 1, createdAt: '2026-01-01' });
    }) as typeof fetch;
    return { projectPath, calls };
  }

  it('queues a job for the uploaded file', async () => {
    const { projectPath, calls } = setup();
    const result = await buildAndUploadIssueParcel(
      makeProject(projectPath, { include: ['**/*.ts'] }),
      config,
      issue,
      'task/173-628',
      'gitlab-token',
      { run: 'sonnet' },
    );
    const jobCalls = calls.filter((c) => c.url.endsWith('/worker/jobs'));
    assert.equal(jobCalls.length, 1);
    assert.deepEqual(jobCalls[0].body, { sourceFileId: 7, model: 'sonnet' });
    assert.deepEqual(result?.job, { id: 42, status: 'queued', model: 'sonnet' });
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('--run with --with-history asks bridge to mix in the earlier runs; --run alone posts the body unchanged', async () => {
    const { projectPath, calls } = setup();
    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    const withHistory = await buildAndUploadIssueParcel(project, config, issue, 'b', 't', { run: 'sonnet', withHistory: true });
    const plain = await buildAndUploadIssueParcel(project, config, issue, 'b', 't', { run: 'sonnet' });
    const jobCalls = calls.filter((c) => c.url.endsWith('/worker/jobs'));
    assert.equal(jobCalls.length, 2);
    assert.deepEqual(jobCalls[0].body, { sourceFileId: 7, model: 'sonnet', includeHistory: true });
    assert.deepEqual(jobCalls[1].body, { sourceFileId: 7, model: 'sonnet' });
    assert.ok(!('includeHistory' in (jobCalls[1].body as object)), 'no includeHistory key at all without the flag');
    assert.deepEqual(withHistory?.job, { id: 42, status: 'queued', model: 'sonnet', withHistory: true });
    assert.deepEqual(plain?.job, { id: 42, status: 'queued', model: 'sonnet' });
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('--wait without --run, or with a bad value, fails before anything is uploaded', async () => {
    const { projectPath, calls } = setup();
    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    await assert.rejects(
      buildAndUploadIssueParcel(project, config, issue, 'b', 't', { wait: '10' }),
      /--wait.*--run/,
    );
    for (const wait of ['abc', '0', '-5']) {
      await assert.rejects(
        buildAndUploadIssueParcel(project, config, issue, 'b', 't', { run: 'sonnet', wait }),
        /--wait expects a positive number/,
      );
    }
    assert.equal(calls.length, 0, 'nothing was uploaded');
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('--with-history without --run fails before anything is uploaded', async () => {
    const { projectPath, calls } = setup();
    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    await assert.rejects(
      buildAndUploadIssueParcel(project, config, issue, 'b', 't', { withHistory: true }),
      /--with-history.*--run/,
    );
    await assert.rejects(
      buildAndUploadIssueParcel(project, config, issue, 'b', 't', { withHistory: true, dryRun: true }),
      /--with-history.*--run/,
    );
    assert.equal(calls.length, 0);
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('rejects an unknown model, --dry-run and encrypting projects before uploading', async () => {
    const { projectPath, calls } = setup();
    const base = makeProject(projectPath, { include: ['**/*.ts'] });
    const run = (p: ProjectConfig, o: { run?: string; dryRun?: boolean }) =>
      buildAndUploadIssueParcel(p, config, issue, 'b', 't', o);
    await assert.rejects(run(base, { run: 'foo' }), /unknown model/);
    await assert.rejects(run(base, { run: 'sonnet', dryRun: true }), /--dry-run/);
    await assert.rejects(run({ ...base, publicKeyPath: 'k.pem' }, { run: 'sonnet' }), /encrypts/);
    assert.equal(calls.length, 0);
    rmSync(projectPath, { recursive: true, force: true });
  });
});

describe('buildAndUploadIssueParcel — --context', () => {
  function setup(): { projectPath: string; calls: { url: string; body?: unknown }[] } {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-ctx-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'export const a = 1;');
    const calls: { url: string; body?: unknown }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: url.endsWith('/api/v1/worker/jobs') ? JSON.parse(String(init?.body)) : undefined });
      if (url.endsWith('/api/v1/worker/jobs')) return Response.json({ id: 42, status: 'queued' }, { status: 201 });
      return Response.json({ id: 7, originalName: 'x.zip', mimeType: 'application/zip', size: 1, createdAt: '2026-01-01' });
    }) as typeof fetch;
    return { projectPath, calls };
  }

  it('sends contextId in the job body', async () => {
    const { projectPath, calls } = setup();
    const result = await buildAndUploadIssueParcel(
      makeProject(projectPath, { include: ['**/*.ts'] }),
      config,
      issue,
      'b',
      't',
      { run: 'sonnet', context: '7' },
    );
    const jobCall = calls.find((c) => c.url.endsWith('/worker/jobs'));
    assert.deepEqual(jobCall?.body, { sourceFileId: 7, model: 'sonnet', contextId: 7 });
    assert.equal(result?.job?.contextId, 7);
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('rejects --context without --run, or with abc/0, before uploading', async () => {
    const { projectPath, calls } = setup();
    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    await assert.rejects(buildAndUploadIssueParcel(project, config, issue, 'b', 't', { context: '7' }), /--context only applies/);
    for (const bad of ['abc', '0', '-1', '1.5']) {
      await assert.rejects(
        buildAndUploadIssueParcel(project, config, issue, 'b', 't', { run: 'sonnet', context: bad }),
        /positive integer/,
      );
    }
    assert.equal(calls.length, 0);
    rmSync(projectPath, { recursive: true, force: true });
  });
});

describe('buildAndUploadIssueParcel — --timeout', () => {
  function setup(): { projectPath: string; bodies: unknown[] } {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-timeout-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'export const a = 1;');
    const bodies: unknown[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/v1/worker/jobs')) {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ id: 42, status: 'queued' }, { status: 201 });
      }
      return Response.json({ id: 7, originalName: 'x.zip', mimeType: 'application/zip', size: 1, createdAt: '2026-01-01' });
    }) as typeof fetch;
    return { projectPath, bodies };
  }

  it('--timeout 120 posts timeoutSec 7200 and reports it on the job', async () => {
    const { projectPath, bodies } = setup();
    const result = await buildAndUploadIssueParcel(
      makeProject(projectPath, { include: ['**/*.ts'] }),
      config,
      issue,
      'b',
      't',
      { run: 'opus', timeout: '120' },
    );
    assert.deepEqual(bodies, [{ sourceFileId: 7, model: 'opus', timeoutSec: 7200 }]);
    assert.deepEqual(result?.job, { id: 42, status: 'queued', model: 'opus', timeoutSec: 7200 });
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('without --timeout the job body has no timeoutSec key', async () => {
    const { projectPath, bodies } = setup();
    const result = await buildAndUploadIssueParcel(
      makeProject(projectPath, { include: ['**/*.ts'] }),
      config,
      issue,
      'b',
      't',
      { run: 'opus' },
    );
    assert.deepEqual(bodies, [{ sourceFileId: 7, model: 'opus' }]);
    assert.ok(!('timeoutSec' in (bodies[0] as object)));
    assert.ok(!('timeoutSec' in (result?.job ?? {})));
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('--timeout without --run is rejected before anything is uploaded', async () => {
    const { projectPath, bodies } = setup();
    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    await assert.rejects(
      buildAndUploadIssueParcel(project, config, issue, 'b', 't', { timeout: '120' }),
      /--timeout only applies to a queued job: add --run <model>\./,
    );
    assert.equal(bodies.length, 0);
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('rejects 4, 241, 1.5, abc and other non-integers or out-of-range values before uploading', async () => {
    const { projectPath, bodies } = setup();
    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    for (const bad of ['4', '241', '1.5', 'abc', '0', '-5', '', ' 30']) {
      await assert.rejects(
        buildAndUploadIssueParcel(project, config, issue, 'b', 't', { run: 'opus', timeout: bad }),
        /--timeout expects a whole number of minutes from 5 to 240/,
      );
    }
    assert.equal(bodies.length, 0);
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('accepts the range edges 5 and 240', () => {
    const project = makeProject('/nonexistent', {});
    assert.doesNotThrow(() => assertRunOptions(project, { run: 'opus', timeout: '5' }));
    assert.doesNotThrow(() => assertRunOptions(project, { run: 'opus', timeout: '240' }));
  });
});

describe('parseStartAt', () => {
  // Local wall-clock times, so the tests hold in any timezone.
  const now = new Date(2026, 11, 23, 22, 30, 0);
  const HOUR = 60 * 60 * 1000;

  it('HH:MM later today is today at that local time', () => {
    assert.deepEqual(parseStartAt('23:15', now), new Date(2026, 11, 23, 23, 15, 0));
  });

  it('HH:MM already passed (or exactly now) is the next day', () => {
    assert.deepEqual(parseStartAt('02:00', now), new Date(2026, 11, 24, 2, 0, 0));
    assert.deepEqual(parseStartAt('22:30', now), new Date(2026, 11, 24, 22, 30, 0));
  });

  it('+<n>h and +<n>m are that far from now', () => {
    assert.equal(parseStartAt('+2h', now).getTime(), now.getTime() + 2 * HOUR);
    assert.equal(parseStartAt('+45m', now).getTime(), now.getTime() + 45 * 60 * 1000);
  });

  it('accepts exactly 7 days ahead and refuses a moment beyond it', () => {
    assert.equal(parseStartAt('+168h', now).getTime(), now.getTime() + 168 * HOUR);
    assert.throws(() => parseStartAt('+169h', now), /at most 7 days ahead/);
    assert.throws(() => parseStartAt('+200h', now), /at most 7 days ahead/);
  });

  it('refuses +0m, unparsable and malformed values, naming the accepted forms', () => {
    for (const bad of ['+0m', '+0h', 'soon', '25:00', '2:0', '+2d', '+1.5h', '', '-1h', ' 02:00']) {
      assert.throws(() => parseStartAt(bad, now), /--at .*HH:MM .*\+<n>h or \+<n>m/, `accepted ${JSON.stringify(bad)}`);
    }
  });
});

describe('formatStartAt', () => {
  const now = new Date(2026, 11, 23, 22, 30, 0);

  it('shows only HH:MM for a time today and adds the date otherwise', () => {
    assert.equal(formatStartAt(new Date(2026, 11, 23, 23, 5), now), '23:05');
    assert.equal(formatStartAt(new Date(2026, 11, 24, 2, 0), now), '24.12 02:00');
  });
});

describe('assertRunOptions — --notify', () => {
  const project = makeProject('/nonexistent', {});

  it('refuses --notify without --run, before anything is uploaded', () => {
    assert.throws(
      () => assertRunOptions(project, { notify: true }),
      /--notify only applies to a queued job: add --run <model>\./,
    );
  });

  it('accepts --notify together with --run', () => {
    assert.doesNotThrow(() => assertRunOptions(project, { run: 'sonnet', notify: true }));
  });
});

describe('assertRunOptions — --at', () => {
  const project = makeProject('/nonexistent', {});

  it('refuses --at without --run and --at with --wait', () => {
    assert.throws(() => assertRunOptions(project, { at: '02:00' }), /--at only applies to a queued job: add --run <model>\./);
    assert.throws(
      () => assertRunOptions(project, { run: 'opus', at: '02:00', wait: '30' }),
      /--at cannot be combined with --wait/,
    );
  });

  it('refuses an unparsable or out-of-range --at, naming the accepted forms', () => {
    assert.throws(() => assertRunOptions(project, { run: 'opus', at: '+200h' }), /at most 7 days ahead/);
    assert.throws(() => assertRunOptions(project, { run: 'opus', at: 'tonight' }), /--at expects HH:MM/);
  });

  it('accepts HH:MM and +<n>h with --run', () => {
    assert.doesNotThrow(() => assertRunOptions(project, { run: 'opus', at: '02:00' }));
    assert.doesNotThrow(() => assertRunOptions(project, { run: 'opus', at: '+3h' }));
  });
});

describe('buildAndUploadIssueParcel — --at', () => {
  function setup(): { projectPath: string; bodies: unknown[] } {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-at-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'export const a = 1;');
    const bodies: unknown[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/v1/worker/jobs')) {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ id: 42, status: 'queued' }, { status: 201 });
      }
      return Response.json({ id: 7, originalName: 'x.zip', mimeType: 'application/zip', size: 1, createdAt: '2026-01-01' });
    }) as typeof fetch;
    return { projectPath, bodies };
  }

  it('--at +3h posts notBefore 3 h from now and reports startAt on the job', async () => {
    const { projectPath, bodies } = setup();
    const before = Date.now();
    const result = await buildAndUploadIssueParcel(
      makeProject(projectPath, { include: ['**/*.ts'] }),
      config,
      issue,
      'b',
      't',
      { run: 'opus', at: '+3h' },
    );
    const body = bodies[0] as { notBefore: string };
    const delta = Date.parse(body.notBefore) - (before + 3 * 60 * 60 * 1000);
    assert.ok(Math.abs(delta) <= 60_000, `notBefore is ${delta} ms off +3h`);
    assert.equal(result?.job?.startAt?.toISOString(), body.notBefore);
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('--at 02:00 posts the next 02:00 local time', async () => {
    const { projectPath, bodies } = setup();
    await buildAndUploadIssueParcel(makeProject(projectPath, { include: ['**/*.ts'] }), config, issue, 'b', 't', {
      run: 'opus',
      at: '02:00',
    });
    const expected = parseStartAt('02:00', new Date());
    assert.deepEqual(bodies, [{ sourceFileId: 7, model: 'opus', notBefore: expected.toISOString() }]);
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('without --at the job body has no notBefore key', async () => {
    const { projectPath, bodies } = setup();
    const result = await buildAndUploadIssueParcel(makeProject(projectPath, { include: ['**/*.ts'] }), config, issue, 'b', 't', {
      run: 'opus',
    });
    assert.ok(!('notBefore' in (bodies[0] as object)));
    assert.equal(result?.job?.startAt, undefined);
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('an invalid --at is refused before anything is uploaded', async () => {
    const { projectPath, bodies } = setup();
    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    await assert.rejects(
      buildAndUploadIssueParcel(project, config, issue, 'b', 't', { run: 'opus', at: '+0m' }),
      /--at expects|--at must be in the future/,
    );
    await assert.rejects(
      buildAndUploadIssueParcel(project, config, issue, 'b', 't', { at: '02:00' }),
      /--at only applies to a queued job/,
    );
    assert.equal(bodies.length, 0);
    rmSync(projectPath, { recursive: true, force: true });
  });
});

describe('parseReview / parseReviewRounds — --review, --review-rounds', () => {
  it('accepts another named model as the reviewer', () => {
    assert.equal(parseReview('opus', 'sonnet'), 'opus');
  });

  it('refuses custom, unknown models and the main model itself', () => {
    assert.throws(() => parseReview('custom', 'sonnet'), /unknown model "custom"/);
    assert.throws(() => parseReview('nope', 'sonnet'), /unknown model "nope"/);
    assert.throws(() => parseReview('sonnet', 'sonnet'), /already the main model/);
  });

  it('accepts whole numbers 0–3 for rounds and refuses anything else', () => {
    assert.equal(parseReviewRounds('0'), 0);
    assert.equal(parseReviewRounds('3'), 3);
    for (const bad of ['4', '-1', 'x', '1.5', '']) {
      assert.throws(() => parseReviewRounds(bad), /--review-rounds expects a whole number from 0 to 3/);
    }
  });
});

describe('buildAndUploadIssueParcel — --review', () => {
  it('sends reviewModel and reviewMaxRounds in the POST body; the body is unchanged without the flags', async () => {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-rv-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'export const a = 1;');
    const bodies: unknown[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/v1/worker/jobs')) {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ id: 43, status: 'queued' }, { status: 201 });
      }
      return Response.json({ id: 7, originalName: 'x.zip', mimeType: 'application/zip', size: 1, createdAt: '2026-01-01' });
    }) as typeof fetch;
    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    const withRounds = await buildAndUploadIssueParcel(project, config, issue, 'b', 't', {
      run: 'sonnet',
      review: 'opus',
      reviewRounds: '2',
    });
    await buildAndUploadIssueParcel(project, config, issue, 'b', 't', { run: 'sonnet', review: 'opus' });
    await buildAndUploadIssueParcel(project, config, issue, 'b', 't', { run: 'sonnet' });
    assert.deepEqual(bodies[0], { sourceFileId: 7, model: 'sonnet', reviewModel: 'opus', reviewMaxRounds: 2 });
    assert.deepEqual(bodies[1], { sourceFileId: 7, model: 'sonnet', reviewModel: 'opus' });
    assert.deepEqual(bodies[2], { sourceFileId: 7, model: 'sonnet' });
    assert.equal(withRounds?.job?.reviewModel, 'opus');
    assert.equal(withRounds?.job?.reviewMaxRounds, 2);
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('rejects bad --review values before anything is uploaded', async () => {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-rv2-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'export const a = 1;');
    let fetched = false;
    globalThis.fetch = (async () => {
      fetched = true;
      return Response.json({});
    }) as typeof fetch;
    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    const cases: [object, RegExp][] = [
      [{ review: 'opus' }, /--review only applies.*--run/],
      [{ run: 'sonnet', review: 'custom' }, /unknown model "custom"/],
      [{ run: 'sonnet', review: 'sonnet' }, /already the main model/],
      [{ run: 'sonnet', review: 'opus', reviewRounds: '4' }, /whole number from 0 to 3/],
      [{ run: 'sonnet', review: 'opus', reviewRounds: '-1' }, /whole number from 0 to 3/],
      [{ run: 'sonnet', review: 'opus', reviewRounds: 'x' }, /whole number from 0 to 3/],
      [{ run: 'sonnet', reviewRounds: '2' }, /--review-rounds only applies together with --review/],
    ];
    for (const [opts, re] of cases) {
      await assert.rejects(buildAndUploadIssueParcel(project, config, issue, 'b', 't', opts), re);
    }
    assert.equal(fetched, false);
    rmSync(projectPath, { recursive: true, force: true });
  });
});

describe('buildAndUploadIssueParcel — --fallback', () => {
  it('sends fallbackModels in the POST body and reports the chain; absent without the flag', async () => {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-fb-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'export const a = 1;');
    const bodies: unknown[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/v1/worker/jobs')) {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ id: 42, status: 'queued' }, { status: 201 });
      }
      return Response.json({ id: 7, originalName: 'x.zip', mimeType: 'application/zip', size: 1, createdAt: '2026-01-01' });
    }) as typeof fetch;
    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    const withFb = await buildAndUploadIssueParcel(project, config, issue, 'b', 't', { run: 'sonnet', fallback: 'gpt,deepseek' });
    await buildAndUploadIssueParcel(project, config, issue, 'b', 't', { run: 'sonnet' });
    assert.deepEqual(bodies[0], { sourceFileId: 7, model: 'sonnet', fallbackModels: ['gpt', 'deepseek'] });
    assert.deepEqual(bodies[1], { sourceFileId: 7, model: 'sonnet' });
    assert.deepEqual(withFb?.job?.fallbackModels, ['gpt', 'deepseek']);
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('rejects bad --fallback values before anything is uploaded', async () => {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-fb2-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'export const a = 1;');
    let fetched = false;
    globalThis.fetch = (async () => {
      fetched = true;
      return Response.json({});
    }) as typeof fetch;
    const project = makeProject(projectPath, { include: ['**/*.ts'] });
    const cases: [object, RegExp][] = [
      [{ fallback: 'gpt' }, /--fallback only applies.*--run/],
      [{ run: 'sonnet', fallback: 'nope' }, /unknown model "nope"/],
      [{ run: 'sonnet', fallback: 'gpt,gpt' }, /twice/],
      [{ run: 'sonnet', fallback: 'sonnet' }, /main model/],
      [{ run: 'sonnet', fallback: 'opus,haiku,gpt,qwen' }, /at most 3/],
    ];
    for (const [opts, re] of cases) {
      await assert.rejects(buildAndUploadIssueParcel(project, config, issue, 'b', 't', opts), re);
    }
    assert.equal(fetched, false);
    rmSync(projectPath, { recursive: true, force: true });
  });
});

describe('buildAndUploadIssueParcel — createJob failure cleanup', () => {
  function setupFailing(jobsResponse: () => Response | Promise<Response>, deleteResponse?: () => Response): { projectPath: string; deletes: string[] } {
    const projectPath = mkdtempSync(path.join(tmpdir(), 'sync-cli-push-issue-test-fail-'));
    writeFileSync(path.join(projectPath, 'a.ts'), 'export const a = 1;');
    const deletes: string[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/v1/worker/jobs')) return jobsResponse();
      if (init?.method === 'DELETE') {
        deletes.push(url);
        return deleteResponse ? deleteResponse() : new Response(null, { status: 200 });
      }
      return Response.json({ id: 7, originalName: 'x.zip', mimeType: 'application/zip', size: 1, createdAt: '2026-01-01' });
    }) as typeof fetch;
    return { projectPath, deletes };
  }

  const run = (projectPath: string) =>
    buildAndUploadIssueParcel(makeProject(projectPath, { include: ['**/*.ts'] }), config, issue, 'task/173-628', 'gitlab-token', { run: 'sonnet' });

  it('removes the parcel when bridge answers with an error status', async () => {
    const { projectPath, deletes } = setupFailing(() => new Response('bad model', { status: 400 }));
    await assert.rejects(run(projectPath), /Creating worker job failed \(400\).*parcel #7 was removed/);
    assert.deepEqual(deletes, ['https://bridge.example.com/api/v1/storage/7']);
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('keeps the parcel on a network error or timeout', async () => {
    for (const err of [new TypeError('fetch failed'), new DOMException('aborted', 'AbortError')]) {
      const { projectPath, deletes } = setupFailing(() => {
        throw err;
      });
      await assert.rejects(run(projectPath), /sync-cli jobs/);
      assert.equal(deletes.length, 0);
      rmSync(projectPath, { recursive: true, force: true });
    }
  });

  it('still throws the original error when the delete fails', async () => {
    const { projectPath, deletes } = setupFailing(
      () => new Response('nope', { status: 500 }),
      () => new Response('x', { status: 500 }),
    );
    await assert.rejects(run(projectPath), /Creating worker job failed \(500\).*parcel #7 is still on bridge — delete it on the Storage page/);
    assert.equal(deletes.length, 1);
    rmSync(projectPath, { recursive: true, force: true });
  });

  it('does not delete anything when createJob succeeds', async () => {
    const { projectPath, deletes } = setupFailing(() => Response.json({ id: 42, status: 'queued' }, { status: 201 }));
    const result = await run(projectPath);
    assert.equal(result!.job!.id, 42);
    assert.equal(deletes.length, 0);
    rmSync(projectPath, { recursive: true, force: true });
  });
});
