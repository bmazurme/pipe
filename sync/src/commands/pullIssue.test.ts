import { describe, it, before, after, beforeEach, mock } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import AdmZip from 'adm-zip';

import { buildArchive, SYNC_MANIFEST_ENTRY } from '@pipe/protocol';

import { saveApiKey, saveGitlabToken } from '../credentials.js';
import { saveConfig } from '../config.js';
import { buildIssueArchive, ISSUE_FILE_NAME } from '../issuePack.js';
import { CONFIG_PATH, CREDENTIALS_PATH } from '../paths.js';
import type { SyncConfig } from '../types.js';

import { pullIssueCommand, watchForResult } from './pullIssue.js';

describe('watchForResult', () => {
  it('keeps polling after a thrown error and notifies once a pull succeeds', async () => {
    const results: Array<Error | boolean> = [new Error('bridge 503'), false, true];
    let calls = 0;
    let found = 0;
    const sleeps: number[] = [];

    await watchForResult(5, {
      pullOnce: async () => {
        const next = results[calls++];
        if (next instanceof Error) throw next;
        return next as boolean;
      },
      onFound: () => {
        found++;
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    assert.equal(calls, 3);
    assert.equal(found, 1);
    assert.deepEqual(sleeps, [5000, 5000]);
  });

  it('still rejects immediately on an invalid --watch value', async () => {
    await assert.rejects(pullIssueCommand('p', '1', '2', { watch: 'abc' }), /--watch expects a positive number/);
    await assert.rejects(pullIssueCommand('p', '1', '2', { watch: '0' }), /--watch expects a positive number/);
  });
});

// Same fixed-path backup dance as pull.test.ts — CONFIG_PATH/CREDENTIALS_PATH
// aren't injectable, and --test-concurrency=1 keeps the hooks from interleaving.
describe('pullIssueCommand assets', () => {
  const NAME = 'pull-issue-assets-test-project';
  const apiUrl = 'https://bridge.example.com';
  const originalFetch = globalThis.fetch;
  const backedUp = [CONFIG_PATH, CREDENTIALS_PATH].map((p) => ({
    path: p,
    content: existsSync(p) ? readFileSync(p, 'utf-8') : null,
  }));
  const manifest = {
    issueId: '1',
    issueIid: '42',
    issueTitle: 'Fix bug',
    issueDescription: 'Details',
    projectId: 173,
    branch: 'user-20260914-42',
    createdAt: '2026-09-14T10:00:00.000Z',
  };
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
  const binaryResult = Buffer.from([0xff, 0xfe, 0x00, 0xc3, 0x28]);

  let root: string;
  let projectPath: string;
  let deletes: string[];

  function serve(buffer: Buffer): void {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith(`${apiUrl}/api/v1/storage?`)) {
        return new Response(
          JSON.stringify([{ id: 9, originalName: 'issue-42.zip', createdAt: '2026-09-14T10:00:00Z' }]),
          { status: 200 },
        );
      }
      if (/\/storage\/9\/peek$/.test(u)) return new Response(new Uint8Array(buffer), { status: 200 });
      if (/\/storage\/9$/.test(u) && init?.method === 'DELETE') {
        deletes.push(u);
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected request ${u}`);
    }) as typeof fetch;
  }

  before(() => {
    saveApiKey('brk_test-key');
  });

  after(() => {
    for (const { path: p, content } of backedUp) {
      if (content === null) rmSync(p, { force: true });
      else writeFileSync(p, content);
    }
    globalThis.fetch = originalFetch;
  });

  beforeEach(() => {
    deletes = [];
    root = mkdtempSync(path.join(tmpdir(), 'sync-cli-pull-issue-test-'));
    projectPath = path.join(root, 'project');
    mkdirSync(projectPath);
    const config: SyncConfig = { bridge: { apiUrl }, projects: [{ name: NAME, path: projectPath }] };
    saveConfig(config);
  });

  it('writes image and binary result assets byte for byte and lists them in ISSUE.md', async () => {
    serve(
      buildIssueArchive([{ relPath: 'src/a.ts', content: 'export const a = 1;' }], manifest, [
        { relPath: 'issue-images/shot.png', base64: pngBytes.toString('base64') },
        { relPath: 'out/result.bin', base64: binaryResult.toString('base64') },
      ]),
    );

    await pullIssueCommand(NAME, '173', '42', { force: true });

    assert.deepEqual(deletes, [`${apiUrl}/api/v1/storage/9`]);
    assert.equal(readFileSync(path.join(projectPath, 'src/a.ts'), 'utf-8'), 'export const a = 1;');
    assert.deepEqual(readFileSync(path.join(projectPath, 'issue-images/shot.png')), pngBytes);
    assert.deepEqual(readFileSync(path.join(projectPath, 'out/result.bin')), binaryResult);
    const issueMd = readFileSync(path.join(projectPath, ISSUE_FILE_NAME), 'utf-8');
    assert.match(issueMd, /## Images\n\n- issue-images\/shot\.png\n/);
  });

  it('writes assets from a legacy-manifest parcel too', async () => {
    const { buffer } = buildArchive(SYNC_MANIFEST_ENTRY, [{ relPath: 'a.ts', content: 'x' }], { createdAt: 'now' }, [
      { relPath: 'out/result.bin', base64: binaryResult.toString('base64') },
    ]);
    serve(buffer);

    await pullIssueCommand(NAME, '173', '42', { force: true });

    assert.deepEqual(readFileSync(path.join(projectPath, 'out/result.bin')), binaryResult);
    assert.equal(existsSync(path.join(projectPath, ISSUE_FILE_NAME)), false);
  });

  it('rejects an asset path that escapes the project dir before writing anything', async () => {
    // adm-zip normalizes "__issue_assets__/../evil.png" to "evil.png" on addFile,
    // so put the raw entry name back by hand — the manifest's contentHash was
    // computed over "../evil.png".
    const zip = new AdmZip(
      buildIssueArchive([{ relPath: 'src/a.ts', content: 'export const a = 1;' }], manifest, [
        { relPath: '../evil.png', base64: pngBytes.toString('base64') },
      ]),
    );
    const assetEntry = zip.getEntry('evil.png');
    assert.ok(assetEntry);
    assetEntry.entryName = '__issue_assets__/../evil.png';
    serve(zip.toBuffer());

    await assert.rejects(pullIssueCommand(NAME, '173', '42', { force: true }), /escapes/);

    assert.equal(existsSync(path.join(root, 'evil.png')), false);
    assert.equal(existsSync(path.join(projectPath, 'src/a.ts')), false);
    assert.equal(existsSync(path.join(projectPath, ISSUE_FILE_NAME)), false);
    assert.deepEqual(deletes, []);
  });

  it('leaves the parcel on bridge when it is encrypted and no privateKeyPath is configured', async () => {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith(`${apiUrl}/api/v1/storage?`)) {
        return new Response(
          JSON.stringify([{ id: 9, originalName: 'issue-42.zip.enc', createdAt: '2026-09-14T10:00:00Z' }]),
          { status: 200 },
        );
      }
      if (/\/storage\/9\/peek$/.test(u)) return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      if (init?.method === 'DELETE') deletes.push(u);
      return new Response(null, { status: 204 });
    }) as typeof fetch;

    await assert.rejects(pullIssueCommand(NAME, '173', '42', { force: true }), /no privateKeyPath/);
    await assert.rejects(pullIssueCommand(NAME, '173', '42', { force: true }), /no privateKeyPath/);

    assert.deepEqual(deletes, []);
  });

  it('leaves the parcel on bridge when the zip is corrupt', async () => {
    serve(Buffer.from('not a zip'));

    await assert.rejects(pullIssueCommand(NAME, '173', '42', { force: true }));

    assert.deepEqual(deletes, []);
  });
});

describe('pullIssueCommand --comment', () => {
  const NAME = 'pull-issue-comment-test-project';
  const apiUrl = 'https://bridge.example.com';
  const gitlabUrl = 'https://gitlab.example.com/api/v4';
  const originalFetch = globalThis.fetch;
  const backedUp = [CONFIG_PATH, CREDENTIALS_PATH].map((p) => ({
    path: p,
    content: existsSync(p) ? readFileSync(p, 'utf-8') : null,
  }));
  const manifest = {
    issueId: '1',
    issueIid: '42',
    issueTitle: 'Fix bug',
    issueDescription: 'Details',
    projectId: 173,
    branch: 'user-20260914-42',
    createdAt: '2026-09-14T10:00:00.000Z',
  };

  let root: string;
  let projectPath: string;
  let requests: string[];
  let notes: Array<{ url: string; body: string }>;
  let noteStatus: number;

  function serve(): void {
    const buffer = buildIssueArchive([{ relPath: 'src/a.ts', content: 'export const a = 1;' }], manifest, []);
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      requests.push(`${init?.method ?? 'GET'} ${u}`);
      if (u.startsWith(`${apiUrl}/api/v1/storage?`)) {
        return new Response(
          JSON.stringify([{ id: 9, originalName: 'issue-42.zip', createdAt: '2026-09-14T10:00:00Z' }]),
          { status: 200 },
        );
      }
      if (/\/storage\/9\/peek$/.test(u)) return new Response(new Uint8Array(buffer), { status: 200 });
      if (/\/storage\/9$/.test(u) && init?.method === 'DELETE') return new Response(null, { status: 204 });
      if (u.startsWith(gitlabUrl)) {
        notes.push({ url: u, body: String(init?.body) });
        return new Response('{}', { status: noteStatus });
      }
      throw new Error(`unexpected request ${u}`);
    }) as typeof fetch;
  }

  function configure(withGitlab: boolean): void {
    const config: SyncConfig = {
      bridge: { apiUrl },
      projects: [{ name: NAME, path: projectPath }],
      ...(withGitlab ? { gitlab: { apiUrl: gitlabUrl } } : {}),
    };
    saveConfig(config);
  }

  before(() => {
    saveApiKey('brk_test-key');
  });

  after(() => {
    for (const { path: p, content } of backedUp) {
      if (content === null) rmSync(p, { force: true });
      else writeFileSync(p, content);
    }
    globalThis.fetch = originalFetch;
  });

  beforeEach(() => {
    requests = [];
    notes = [];
    noteStatus = 201;
    root = mkdtempSync(path.join(tmpdir(), 'sync-cli-pull-issue-comment-test-'));
    projectPath = path.join(root, 'project');
    mkdirSync(projectPath);
    saveApiKey('brk_test-key');
    saveGitlabToken('glpat-test');
    configure(true);
    serve();
  });

  it('posts the note with the branch substituted', async () => {
    await pullIssueCommand(NAME, '173', '42', { force: true, comment: 'ветка {{branch}}' });

    assert.equal(notes.length, 1);
    assert.equal(notes[0].url, `${gitlabUrl}/projects/173/issues/42/notes`);
    assert.deepEqual(JSON.parse(notes[0].body), { body: 'ветка user-20260914-42' });
  });

  it('makes no GitLab request without --comment', async () => {
    await pullIssueCommand(NAME, '173', '42', { force: true });

    assert.deepEqual(notes, []);
    assert.equal(existsSync(path.join(projectPath, 'src/a.ts')), true);
  });

  it('fails before the download when GitLab is not configured', async () => {
    configure(false);

    await assert.rejects(pullIssueCommand(NAME, '173', '42', { force: true, comment: 'x' }), /GitLab is not configured/);

    assert.deepEqual(requests, []);
  });

  it('fails before the download when there is no GitLab token', async () => {
    rmSync(CREDENTIALS_PATH, { force: true });
    saveApiKey('brk_test-key');

    await assert.rejects(pullIssueCommand(NAME, '173', '42', { force: true, comment: 'x' }), /Not logged in to GitLab/);

    assert.deepEqual(requests, []);
  });

  it('keeps the pulled files when the note POST fails', async () => {
    noteStatus = 500;

    await pullIssueCommand(NAME, '173', '42', { force: true, comment: 'ветка {{branch}}' });

    assert.equal(notes.length, 1);
    assert.equal(readFileSync(path.join(projectPath, 'src/a.ts'), 'utf-8'), 'export const a = 1;');
  });
});

describe('pullIssueCommand --checkout', () => {
  const NAME = 'pull-issue-checkout-test-project';
  const apiUrl = 'https://bridge.example.com';
  const originalFetch = globalThis.fetch;
  const backedUp = [CONFIG_PATH, CREDENTIALS_PATH].map((p) => ({
    path: p,
    content: existsSync(p) ? readFileSync(p, 'utf-8') : null,
  }));
  const manifest = {
    issueId: '1',
    issueIid: '42',
    issueTitle: 'Fix bug',
    issueDescription: 'Details',
    projectId: 173,
    branch: 'task/173-42',
    createdAt: '2026-09-14T10:00:00.000Z',
  };

  let projectPath: string;
  let deletes: string[];

  function git(args: string[]): string {
    return execFileSync('git', args, { cwd: projectPath, encoding: 'utf-8' }).trim();
  }

  function serve(buffer: Buffer): void {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith(`${apiUrl}/api/v1/storage?`)) {
        return new Response(
          JSON.stringify([{ id: 9, originalName: 'issue-42.zip', createdAt: '2026-09-14T10:00:00Z' }]),
          { status: 200 },
        );
      }
      if (/\/storage\/9\/peek$/.test(u)) return new Response(new Uint8Array(buffer), { status: 200 });
      if (/\/storage\/9$/.test(u) && init?.method === 'DELETE') {
        deletes.push(u);
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected request ${u}`);
    }) as typeof fetch;
  }

  function serveBranch(branch: string): void {
    serve(buildIssueArchive([{ relPath: 'src/a.ts', content: 'export const a = 1;' }], { ...manifest, branch }, []));
  }

  before(() => {
    saveApiKey('brk_test-key');
  });

  after(() => {
    for (const { path: p, content } of backedUp) {
      if (content === null) rmSync(p, { force: true });
      else writeFileSync(p, content);
    }
    globalThis.fetch = originalFetch;
  });

  beforeEach(() => {
    deletes = [];
    const root = mkdtempSync(path.join(tmpdir(), 'sync-cli-pull-issue-checkout-test-'));
    projectPath = path.join(root, 'project');
    mkdirSync(projectPath);
    git(['init', '--quiet']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    writeFileSync(path.join(projectPath, 'README.md'), 'placeholder');
    git(['add', '-A']);
    git(['commit', '-m', 'initial', '--quiet']);
    git(['branch', '-M', 'main']);
    saveConfig({ bridge: { apiUrl }, projects: [{ name: NAME, path: projectPath, baseBranch: 'develop' }] });
  });

  it('writes the result onto the task branch and leaves main untouched', async () => {
    serveBranch('task/173-42');

    await pullIssueCommand(NAME, '173', '42', { checkout: true });

    assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD']), 'task/173-42');
    assert.equal(readFileSync(path.join(projectPath, 'src/a.ts'), 'utf-8'), 'export const a = 1;');
    assert.deepEqual(deletes, [`${apiUrl}/api/v1/storage/9`]);

    git(['add', '-A']);
    git(['commit', '-m', 'pulled', '--quiet']);
    git(['checkout', '--quiet', 'main']);
    assert.equal(git(['status', '--porcelain']), '');
    assert.equal(existsSync(path.join(projectPath, 'src/a.ts')), false);
  });

  it('reuses the task branch when it already exists locally', async () => {
    git(['checkout', '--quiet', '-b', 'task/173-42']);
    writeFileSync(path.join(projectPath, 'earlier.txt'), 'earlier pull');
    git(['add', '-A']);
    git(['commit', '-m', 'earlier', '--quiet']);
    const taskHead = git(['rev-parse', 'HEAD']);
    git(['checkout', '--quiet', 'main']);
    serveBranch('task/173-42');

    await pullIssueCommand(NAME, '173', '42', { checkout: true });

    assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD']), 'task/173-42');
    assert.equal(git(['rev-parse', 'HEAD']), taskHead);
    assert.equal(existsSync(path.join(projectPath, 'earlier.txt')), true);
  });

  for (const branch of ['main', 'develop', 'task/..evil']) {
    it(`refuses a parcel whose branch is ${JSON.stringify(branch)}, writing nothing and keeping it on bridge`, async () => {
      serveBranch(branch);

      await assert.rejects(pullIssueCommand(NAME, '173', '42', { checkout: true }), /refusing branch/);

      assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD']), 'main');
      assert.equal(existsSync(path.join(projectPath, 'src/a.ts')), false);
      assert.equal(existsSync(path.join(projectPath, ISSUE_FILE_NAME)), false);
      assert.deepEqual(deletes, []);
    });
  }

  it('refuses a legacy-manifest parcel and keeps it on bridge', async () => {
    const { buffer } = buildArchive(SYNC_MANIFEST_ENTRY, [{ relPath: 'a.ts', content: 'x' }], { createdAt: 'now' });
    serve(buffer);

    await assert.rejects(pullIssueCommand(NAME, '173', '42', { checkout: true }), /no branch name/);

    assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD']), 'main');
    assert.equal(existsSync(path.join(projectPath, 'a.ts')), false);
    assert.deepEqual(deletes, []);
  });
});

describe('pullIssueCommand --dry-run', () => {
  const NAME = 'pull-issue-dry-run-test-project';
  const apiUrl = 'https://bridge.example.com';
  const originalFetch = globalThis.fetch;
  const backedUp = [CONFIG_PATH, CREDENTIALS_PATH].map((p) => ({
    path: p,
    content: existsSync(p) ? readFileSync(p, 'utf-8') : null,
  }));
  const manifest = {
    issueId: '1',
    issueIid: '42',
    issueTitle: 'Fix bug',
    issueDescription: 'Details',
    projectId: 173,
    branch: 'user-20260914-42',
    createdAt: '2026-09-14T10:00:00.000Z',
  };
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

  let projectPath: string;
  let requests: string[];
  let deletes: string[];

  function serve(buffer: Buffer): void {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      requests.push(`${init?.method ?? 'GET'} ${u}`);
      if (u.startsWith(`${apiUrl}/api/v1/storage?`)) {
        return new Response(
          JSON.stringify([{ id: 9, originalName: 'issue-42.zip', createdAt: '2026-09-14T10:00:00Z' }]),
          { status: 200 },
        );
      }
      if (/\/storage\/9\/peek$/.test(u)) return new Response(new Uint8Array(buffer), { status: 200 });
      if (/\/storage\/9$/.test(u) && init?.method === 'DELETE') {
        deletes.push(u);
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected request ${u}`);
    }) as typeof fetch;
  }

  // Everything under dir, as base64 keyed by relative path — a byte-for-byte snapshot.
  function snapshot(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (current: string): void => {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walk(full);
        else out[path.relative(dir, full)] = readFileSync(full).toString('base64');
      }
    };
    walk(dir);
    return out;
  }

  async function capture(fn: () => Promise<void>): Promise<string[]> {
    const lines: string[] = [];
    const push = (...a: unknown[]): void => void lines.push(a.join(' '));
    const logSpy = mock.method(console, 'log', push);
    const warnSpy = mock.method(console, 'warn', push);
    try {
      await fn();
    } finally {
      logSpy.mock.restore();
      warnSpy.mock.restore();
    }
    return lines;
  }

  before(() => {
    saveApiKey('brk_test-key');
  });

  after(() => {
    for (const { path: p, content } of backedUp) {
      if (content === null) rmSync(p, { force: true });
      else writeFileSync(p, content);
    }
    globalThis.fetch = originalFetch;
  });

  beforeEach(() => {
    requests = [];
    deletes = [];
    const root = mkdtempSync(path.join(tmpdir(), 'sync-cli-pull-issue-dry-run-test-'));
    projectPath = path.join(root, 'project');
    mkdirSync(path.join(projectPath, 'src'), { recursive: true });
    // Not a git repo: a dry run must not need a clean tree, and a non-git dir counts as clean anyway.
    writeFileSync(path.join(projectPath, 'src/a.ts'), 'export const a = 1;');
    writeFileSync(path.join(projectPath, 'src/b.ts'), 'export const b = "old";');
    saveConfig({ bridge: { apiUrl }, projects: [{ name: NAME, path: projectPath }] });
  });

  const threeFileParcel = (): Buffer =>
    buildIssueArchive(
      [
        { relPath: 'src/a.ts', content: 'export const a = 1;' },
        { relPath: 'src/b.ts', content: 'export const b = 2;' },
        { relPath: 'src/c.ts', content: 'export const c = 3;' },
      ],
      manifest,
      [{ relPath: 'issue-images/shot.png', base64: pngBytes.toString('base64') }],
    );

  it('lists each file as new, changed or unchanged, with the title, branch and asset count', async () => {
    serve(threeFileParcel());

    const lines = await capture(() => pullIssueCommand(NAME, '173', '42', { dryRun: true }));

    assert.ok(lines.includes('  unchanged src/a.ts'), lines.join('\n'));
    assert.ok(lines.includes('  changed   src/b.ts'), lines.join('\n'));
    assert.ok(lines.includes('  new       src/c.ts'), lines.join('\n'));
    assert.ok(lines.includes('  new       ISSUE.md'), lines.join('\n'));
    assert.ok(lines.includes('Issue #42: Fix bug'), lines.join('\n'));
    assert.ok(lines.includes('Branch: user-20260914-42'), lines.join('\n'));
    assert.ok(lines.includes('Assets: 1'), lines.join('\n'));
    assert.ok(lines.includes('Would add 2, change 1 and leave 1 unchanged in ' + projectPath + '.'), lines.join('\n'));
  });

  it('leaves the project directory byte-for-byte unchanged', async () => {
    serve(threeFileParcel());
    const before = snapshot(projectPath);

    await capture(() => pullIssueCommand(NAME, '173', '42', { dryRun: true }));

    assert.deepEqual(snapshot(projectPath), before);
    assert.equal(existsSync(path.join(projectPath, ISSUE_FILE_NAME)), false);
  });

  it('never deletes the parcel from bridge', async () => {
    serve(threeFileParcel());

    await capture(() => pullIssueCommand(NAME, '173', '42', { dryRun: true }));

    assert.deepEqual(deletes, []);
    assert.equal(requests.some((r) => r.startsWith('DELETE ')), false);
  });

  it('reports a legacy-manifest parcel without an ISSUE.md row or a title', async () => {
    const { buffer } = buildArchive(SYNC_MANIFEST_ENTRY, [{ relPath: 'src/a.ts', content: 'x' }], { createdAt: 'now' });
    serve(buffer);

    const lines = await capture(() => pullIssueCommand(NAME, '173', '42', { dryRun: true }));

    assert.ok(lines.includes('  changed   src/a.ts'), lines.join('\n'));
    assert.ok(lines.includes('Legacy manifest: no issue title or branch is available for it.'), lines.join('\n'));
    assert.equal(lines.some((line) => line.includes('ISSUE.md')), false);
    assert.deepEqual(deletes, []);
  });

  for (const flags of [{ comment: 'x' }, { checkout: true }, { watch: '30' }]) {
    const flag = Object.keys(flags)[0];
    it(`fails before any download when combined with --${flag}`, async () => {
      serve(threeFileParcel());

      await assert.rejects(pullIssueCommand(NAME, '173', '42', { dryRun: true, ...flags }), /--dry-run cannot be combined/);

      assert.deepEqual(requests, []);
      assert.deepEqual(deletes, []);
    });
  }
});

// Covers what the --dry-run suite above does not: the newest-first pick among several parcels, and --watch polling until a parcel
// shows up (its default sleep, pullOnce and onFound). Same fixed-path backup dance as the suites above.
describe('pullIssueCommand newest parcel and --watch', () => {
  const NAME = 'pull-issue-watch-test-project';
  const apiUrl = 'https://bridge.example.com';
  const originalFetch = globalThis.fetch;
  const backedUp = [CONFIG_PATH, CREDENTIALS_PATH].map((p) => ({
    path: p,
    content: existsSync(p) ? readFileSync(p, 'utf-8') : null,
  }));
  const manifest = {
    issueId: '1',
    issueIid: '42',
    issueTitle: 'Fix bug',
    issueDescription: 'Details',
    projectId: 173,
    branch: 'user-20260914-42',
    createdAt: '2026-09-14T10:00:00.000Z',
  };

  let projectPath: string;
  let requests: string[];
  let listing: () => unknown[];

  function serve(buffer: Buffer): void {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? 'GET';
      requests.push(`${method} ${u}`);
      if (u.startsWith(`${apiUrl}/api/v1/storage?`)) {
        return new Response(JSON.stringify(listing()), { status: 200 });
      }
      if (/\/storage\/\d+\/peek$/.test(u)) return new Response(new Uint8Array(buffer), { status: 200 });
      if (/\/storage\/\d+$/.test(u) && method === 'DELETE') return new Response(null, { status: 204 });
      throw new Error(`unexpected request ${u}`);
    }) as typeof fetch;
  }

  before(() => {
    saveApiKey('brk_test-key');
  });

  after(() => {
    for (const { path: p, content } of backedUp) {
      if (content === null) rmSync(p, { force: true });
      else writeFileSync(p, content);
    }
    globalThis.fetch = originalFetch;
  });

  beforeEach(() => {
    requests = [];
    listing = () => [];
    const root = mkdtempSync(path.join(tmpdir(), 'sync-cli-pull-issue-watch-test-'));
    projectPath = path.join(root, 'project');
    mkdirSync(projectPath);
    saveConfig({ bridge: { apiUrl }, projects: [{ name: NAME, path: projectPath }] });
  });

  it('pulls the newest of several parcels for the issue, not the oldest', async () => {
    listing = () => [
      { id: 9, originalName: 'issue-42-old.zip', createdAt: '2026-09-14T10:00:00Z' },
      { id: 10, originalName: 'issue-42-new.zip', createdAt: '2026-09-15T10:00:00Z' },
      { id: 11, originalName: 'issue-42-mid.zip', createdAt: '2026-09-14T12:00:00Z' },
    ];
    serve(buildIssueArchive([{ relPath: 'src/a.ts', content: 'export const a = 1;' }], manifest, []));

    await pullIssueCommand(NAME, '173', '42', { dryRun: true });

    const peeks = requests.filter((r) => r.includes('/peek'));
    assert.deepEqual(peeks, [`GET ${apiUrl}/api/v1/storage/10/peek`]);
  });

  it('keeps polling until a parcel appears, then pulls it and deletes it from bridge', async () => {
    const parcel = { id: 9, originalName: 'issue-42.zip', createdAt: '2026-09-14T10:00:00Z' };
    let polls = 0;
    listing = () => (++polls < 3 ? [] : [parcel]);
    serve(buildIssueArchive([{ relPath: 'src/a.ts', content: 'export const a = 1;' }], manifest, []));

    await pullIssueCommand(NAME, '173', '42', { watch: '0.01' });

    assert.equal(polls, 3);
    assert.ok(existsSync(path.join(projectPath, 'src/a.ts')));
    assert.ok(requests.includes(`DELETE ${apiUrl}/api/v1/storage/9`));
  });
});
