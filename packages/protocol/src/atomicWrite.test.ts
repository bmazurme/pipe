import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { writeJsonFileSync } from './atomicWrite.js';

describe('writeJsonFileSync', () => {
  it('writes pretty-printed JSON with a trailing newline, matching the prior writeFileSync convention', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'atomic-write-test-'));
    const filePath = path.join(dir, 'state.json');

    try {
      writeJsonFileSync(filePath, { a: 1, b: [2, 3] });

      const content = readFileSync(filePath, 'utf-8');
      assert.equal(content, JSON.stringify({ a: 1, b: [2, 3] }, null, 2) + '\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates the parent directory if it does not exist yet', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'atomic-write-test-'));
    const filePath = path.join(dir, 'nested', 'deeper', 'state.json');

    try {
      writeJsonFileSync(filePath, { ok: true });

      assert.equal(existsSync(filePath), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves no temp file behind after a successful write', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'atomic-write-test-'));
    const filePath = path.join(dir, 'state.json');

    try {
      writeJsonFileSync(filePath, { ok: true });

      assert.deepEqual(readdirSync(dir), ['state.json']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('applies a given mode to the file, e.g. for a sensitive credentials file', { skip: process.platform === 'win32' }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'atomic-write-test-'));
    const filePath = path.join(dir, 'credentials.json');

    try {
      writeJsonFileSync(filePath, { apiKey: 'secret' }, { mode: 0o600 });

      assert.equal(statSync(filePath).mode & 0o777, 0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('overwrites an existing file atomically (old content never partially visible)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'atomic-write-test-'));
    const filePath = path.join(dir, 'state.json');

    try {
      writeJsonFileSync(filePath, { version: 1 });
      writeJsonFileSync(filePath, { version: 2 });

      assert.deepEqual(JSON.parse(readFileSync(filePath, 'utf-8')), { version: 2 });
      assert.deepEqual(readdirSync(dir), ['state.json']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('throws and leaves no temp file when the target is an existing directory', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'atomic-write-test-'));
    const filePath = path.join(dir, 'target');
    mkdirSync(filePath);

    try {
      assert.throws(() => writeJsonFileSync(filePath, { a: 1 }));
      assert.deepEqual(readdirSync(dir), ['target']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('still writes when the directory entry cannot be fsynced (best effort)', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'atomic-write-test-'));
    const filePath = path.join(dir, 'state.json');

    try {
      // write+execute but no read: creating files works, opening the directory for fsync does not
      chmodSync(dir, 0o300);
      writeJsonFileSync(filePath, { ok: true });
      chmodSync(dir, 0o700);

      assert.deepEqual(JSON.parse(readFileSync(filePath, 'utf-8')), { ok: true });
    } finally {
      chmodSync(dir, 0o700);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('round-trips content and keeps mode 0600 after the fsync path', { skip: process.platform === 'win32' }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'atomic-write-test-'));
    const filePath = path.join(dir, 'credentials.json');

    try {
      writeJsonFileSync(filePath, { v: 1 }, { mode: 0o600 });
      writeJsonFileSync(filePath, { v: 2 }, { mode: 0o600 });

      assert.deepEqual(JSON.parse(readFileSync(filePath, 'utf-8')), { v: 2 });
      assert.equal(statSync(filePath).mode & 0o777, 0o600);
      assert.deepEqual(readdirSync(dir), ['credentials.json']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
