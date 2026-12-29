import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { changedFiles, collectResult, describeChangedFiles, MAX_RESULT_BYTES, ResultTooLargeError, writeParcelToDir } from './jobFiles.js';
import type { ExtractedParcel } from './parcel.js';

function parcel(): ExtractedParcel {
  return {
    manifestEntry: '__sync_manifest__.json',
    manifest: { schemaVersion: 1 } as ExtractedParcel['manifest'],
    files: [
      { relPath: 'a.ts', content: 'export const a = 1;\n' },
      { relPath: 'nested/dir/b.md', content: '# b\n' },
    ],
    assets: [{ relPath: 'img/logo.png', base64: Buffer.from([0x89, 0x50, 0xff, 0x00]).toString('base64') }],
  };
}

describe('writeParcelToDir / collectResult', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'jobfiles-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes text files and assets into nested directories', () => {
    writeParcelToDir(dir, parcel());
    assert.equal(readFileSync(join(dir, 'nested/dir/b.md'), 'utf-8'), '# b\n');
    assert.ok(readFileSync(join(dir, 'img/logo.png')).equals(Buffer.from([0x89, 0x50, 0xff, 0x00])));
  });

  it('round-trips edits, a new text file and a new binary file', () => {
    const input = parcel();
    writeParcelToDir(dir, input);

    writeFileSync(join(dir, 'a.ts'), 'export const a = 2;\n');
    writeFileSync(join(dir, 'new.txt'), 'hello');
    const binary = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28]);
    mkdirSync(join(dir, 'out'));
    writeFileSync(join(dir, 'out/blob.bin'), binary);
    mkdirSync(join(dir, '.claude'));
    writeFileSync(join(dir, '.claude/settings.json'), '{}');
    mkdirSync(join(dir, 'sub/node_modules/pkg'), { recursive: true });
    writeFileSync(join(dir, 'sub/node_modules/pkg/index.js'), 'module.exports = 1;');

    const { files, assets } = collectResult(dir);

    const byPath = new Map(files.map((f) => [f.relPath, f.content]));
    assert.equal(byPath.get('a.ts'), 'export const a = 2;\n');
    assert.equal(byPath.get('new.txt'), 'hello');
    assert.equal(byPath.get('nested/dir/b.md'), '# b\n');
    assert.ok(!byPath.has('out/blob.bin'));
    assert.ok(!byPath.has('img/logo.png'));

    assert.deepEqual(assets.find((a) => a.relPath === 'img/logo.png'), input.assets[0]);
    assert.equal(assets.filter((a) => a.relPath === 'img/logo.png').length, 1);
    const blob = assets.find((a) => a.relPath === 'out/blob.bin');
    assert.ok(blob, 'binary file should be collected as an asset');
    assert.ok(Buffer.from(blob.base64, 'base64').equals(binary));

    const all = [...files.map((f) => f.relPath), ...assets.map((a) => a.relPath)];
    assert.ok(!all.some((p) => p.includes('.claude') || p.includes('node_modules')), all.join(', '));
  });

  it('returns a binary the parcel brought as it is on disk now: unchanged, regenerated, or gone', () => {
    const input: ExtractedParcel = {
      ...parcel(),
      assets: [
        { relPath: 'cad/v1/hull.f3d', base64: Buffer.from([0xff, 0x01]).toString('base64') },
        { relPath: 'cad/v1/shot.png', base64: Buffer.from([0x89, 0x50, 0xff, 0x02]).toString('base64') },
        { relPath: 'cad/v1/plan_check.png', base64: Buffer.from([0x89, 0x50, 0xff, 0x03]).toString('base64') },
      ],
    };
    writeParcelToDir(dir, input);

    const regenerated = Buffer.from([0xff, 0xfe, 0x00, 0x80]);

    writeFileSync(join(dir, 'cad/v1/hull.f3d'), regenerated); // the model rebuilt it (revision 2)
    rmSync(join(dir, 'cad/v1/plan_check.png')); // and removed a picture it no longer needs

    const { assets } = collectResult(dir);
    const byPath = new Map(assets.map((asset) => [asset.relPath, Buffer.from(asset.base64, 'base64')]));

    assert.ok(byPath.get('cad/v1/hull.f3d')?.equals(regenerated), 'the regenerated file must come back, not the old one');
    assert.ok(byPath.get('cad/v1/shot.png')?.equals(Buffer.from([0x89, 0x50, 0xff, 0x02])), 'an untouched file comes back as it was');
    assert.ok(!byPath.has('cad/v1/plan_check.png'), 'a deleted file must not come back');
  });

  it('turns a binary the model replaced with text into a text file, not a stale asset', () => {
    const input: ExtractedParcel = { ...parcel(), assets: [{ relPath: 'notes.dat', base64: Buffer.from([0xff, 0xfe]).toString('base64') }] };
    writeParcelToDir(dir, input);
    writeFileSync(join(dir, 'notes.dat'), 'now plain text');

    const { files, assets } = collectResult(dir);

    assert.equal(files.find((file) => file.relPath === 'notes.dat')?.content, 'now plain text');
    assert.ok(!assets.some((asset) => asset.relPath === 'notes.dat'));
  });
});

describe('changedFiles', () => {
  it('reports added and modified files and assets, not unchanged ones', () => {
    const base = parcel();
    const collected = {
      files: [
        { relPath: 'a.ts', content: 'export const a = 2;\n' },
        { relPath: 'nested/dir/b.md', content: '# b\n' },
        { relPath: 'new.ts', content: 'x' },
      ],
      assets: [
        { relPath: 'img/logo.png', base64: base.assets[0].base64 },
        { relPath: 'img/new.png', base64: 'AAAA' },
      ],
    };
    assert.deepEqual(changedFiles(base, collected), ['a.ts', 'img/new.png', 'new.ts']);
  });

  it('detects a modified asset and returns nothing when nothing changed', () => {
    const base = parcel();
    assert.deepEqual(changedFiles(base, { files: base.files, assets: base.assets }), []);
    assert.deepEqual(changedFiles(base, { files: base.files, assets: [{ relPath: 'img/logo.png', base64: 'AAAA' }] }), ['img/logo.png']);
  });

  it('describes the list, capped at 20 names', () => {
    assert.match(describeChangedFiles([]), /no files changed/);
    const names = Array.from({ length: 23 }, (_, i) => `f${String(i).padStart(2, '0')}`);
    const line = describeChangedFiles(names);
    assert.match(line, /changed 23 files: f00,/);
    assert.match(line, /\(\+3 more\)/);
    assert.ok(!line.includes('f20'));
  });
});

describe('collectResult credential files', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'jobfiles-cred-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('leaves out files the run created and logs only the path', () => {
    mkdirSync(join(dir, 'sync'));
    writeFileSync(join(dir, 'sync', '.sync-credentials.json'), '{"token":"SECRET-VALUE"}');
    writeFileSync(join(dir, '.env'), 'KEY=SECRET-VALUE');
    writeFileSync(join(dir, 'k.pem'), 'SECRET-VALUE');
    writeFileSync(join(dir, 'id_rsa'), 'SECRET-VALUE');
    writeFileSync(join(dir, 'ok.txt'), 'fine');
    const logs: string[] = [];
    const { files, assets } = collectResult(dir, undefined, (m) => logs.push(m));
    assert.deepEqual(files.map((f) => f.relPath), ['ok.txt']);
    assert.equal(assets.length, 0);
    assert.ok(logs.some((m) => m.includes('Left out a credential file: ' + join('sync', '.sync-credentials.json'))));
    assert.ok(!logs.join('').includes('SECRET-VALUE'));
  });

  it('still collects .env.example and .pub files', () => {
    writeFileSync(join(dir, '.env.example'), 'KEY=');
    writeFileSync(join(dir, 'id_rsa.pub'), 'ssh-rsa AAA');
    writeFileSync(join(dir, '.env.local'), 'x');
    const { files } = collectResult(dir);
    assert.deepEqual(files.map((f) => f.relPath).sort(), ['.env.example', 'id_rsa.pub']);
  });

  it('keeps a credential-named file from the source parcel unchanged, drops it if changed', () => {
    const source = { files: [{ relPath: '.env', content: 'A=1\n' }], assets: [] };
    writeFileSync(join(dir, '.env'), 'A=1\n');
    assert.deepEqual(collectResult(dir, undefined, undefined, source).files, [{ relPath: '.env', content: 'A=1\n' }]);
    writeFileSync(join(dir, '.env'), 'A=2\n');
    assert.deepEqual(collectResult(dir, undefined, undefined, source).files, []);
  });
});

describe('collectResult unreadable files', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'jobfiles-eacces-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('skips a file it cannot read and names it in the log', { skip: process.getuid?.() === 0 }, () => {
    writeFileSync(join(dir, 'ok.txt'), 'ok');
    writeFileSync(join(dir, 'secret.json'), '{}');
    chmodSync(join(dir, 'secret.json'), 0o000);
    const logs: string[] = [];
    const result = collectResult(dir, undefined, (m) => logs.push(m));
    assert.deepEqual(
      result.files.map((f) => f.relPath),
      ['ok.txt'],
    );
    assert.deepEqual(result.skipped, ['secret.json']);
    assert.ok(logs.some((l) => l.includes('Skipped unreadable file secret.json (EACCES)')));
  });

  it('reports nothing skipped when every file is readable', () => {
    writeFileSync(join(dir, 'ok.txt'), 'ok');
    assert.deepEqual(collectResult(dir).skipped, []);
  });
});

describe('collectResult size budget', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'jobfiles-size-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('throws before reading anything, naming the largest files (even if one is unreadable)', { skip: process.getuid?.() === 0 }, () => {
    writeFileSync(join(dir, 'small.txt'), 'x'.repeat(10));
    writeFileSync(join(dir, 'big.bin'), '');
    truncateSync(join(dir, 'big.bin'), 3 * 1024 * 1024);
    chmodSync(join(dir, 'big.bin'), 0o000);
    writeFileSync(join(dir, 'mid.bin'), '');
    truncateSync(join(dir, 'mid.bin'), 2 * 1024 * 1024);
    assert.throws(
      () => collectResult(dir, undefined, undefined, undefined, 1024 * 1024),
      (error: unknown) => {
        assert.ok(error instanceof ResultTooLargeError);
        assert.match(error.message, /result is 5 MB \(limit 1 MB\): big\.bin 3 MB, mid\.bin 2 MB, small\.txt 0 MB/);
        return true;
      },
    );
  });

  it('names at most 5 files', () => {
    for (let i = 0; i < 7; i++) writeFileSync(join(dir, `f${i}.txt`), 'x'.repeat(100 + i));
    assert.throws(
      () => collectResult(dir, undefined, undefined, undefined, 10),
      (error: unknown) => error instanceof ResultTooLargeError && error.largest.length === 5 && error.largest[0].relPath === 'f6.txt',
    );
  });

  it('behaves as before under the limit, and the default is bridge\'s 200 MB', () => {
    writeFileSync(join(dir, 'a.txt'), 'hello');
    assert.deepEqual(collectResult(dir, undefined, undefined, undefined, 1024).files, [{ relPath: 'a.txt', content: 'hello' }]);
    assert.equal(MAX_RESULT_BYTES, 200 * 1024 * 1024);
  });
});
