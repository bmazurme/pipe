import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { buildPatch, buildPatchResult } from './resultFiles';

const lines = (n: number, prefix = 'l') => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
const text = (arr: string[]) => `${arr.join('\n')}\n`;
const manifest = { '__sync_manifest__.json': strToU8('{}') };

describe('buildPatch', () => {
  it('writes modified files with 3 context lines and separate hunks for far-apart edits', () => {
    const old = lines(20);
    const next = [...old];
    next[1] = 'changed2';
    next[17] = 'changed18';
    const patch = buildPatch(
      zipSync({ ...manifest, 'a.txt': strToU8(text(next)), 'same.txt': strToU8('s\n') }),
      zipSync({ ...manifest, 'a.txt': strToU8(text(old)), 'same.txt': strToU8('s\n') }),
    );

    expect(patch).toBe(
      [
        'diff --git a/a.txt b/a.txt',
        '--- a/a.txt',
        '+++ b/a.txt',
        '@@ -1,5 +1,5 @@',
        ' l1',
        '-l2',
        '+changed2',
        ' l3',
        ' l4',
        ' l5',
        '@@ -15,6 +15,6 @@',
        ' l15',
        ' l16',
        ' l17',
        '-l18',
        '+changed18',
        ' l19',
        ' l20',
        '',
      ].join('\n'),
    );
  });

  it('writes added and deleted files', () => {
    const patch = buildPatch(zipSync({ ...manifest, 'new.txt': strToU8('x\ny\n') }), zipSync({ ...manifest, 'gone.txt': strToU8('g\n') }));

    expect(patch).toBe(
      [
        'diff --git a/gone.txt b/gone.txt',
        'deleted file mode 100644',
        '--- a/gone.txt',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-g',
        'diff --git a/new.txt b/new.txt',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/new.txt',
        '@@ -0,0 +1,2 @@',
        '+x',
        '+y',
        '',
      ].join('\n'),
    );
  });

  it('marks a missing trailing newline', () => {
    const patch = buildPatch(zipSync({ 'a.txt': strToU8('a\nb') }), zipSync({ 'a.txt': strToU8('a\nb\n') }));

    expect(patch).toContain('-b\n+b\n\\ No newline at end of file\n');
  });

  it('mentions binary files and reports them as skipped', () => {
    const result = buildPatchResult(zipSync({ 'b.bin': new Uint8Array([0, 2]) }), zipSync({ 'b.bin': new Uint8Array([0, 1]) }));

    expect(result.patch).toBe('diff --git a/b.bin b/b.bin\nBinary files a/b.bin and b/b.bin differ\n');
    expect(result.skipped).toEqual(['b.bin']);
  });

  it('is empty when nothing changed', () => {
    const z = zipSync({ ...manifest, 'a.txt': strToU8('a\n') });

    expect(buildPatch(z, z)).toBe('');
  });

  it('applies with git apply --check to the source tree', () => {
    const old = lines(20);
    const next = [...old];
    next[10] = 'edited';
    const source = { 'dir/a.txt': text(old), 'gone.txt': 'g\n', 'nonl.txt': 'p\nq\n' };
    const patch = buildPatch(
      zipSync({ ...manifest, 'dir/a.txt': strToU8(text(next)), 'new.txt': strToU8('n\n'), 'nonl.txt': strToU8('p\nq') }),
      zipSync({ ...manifest, ...Object.fromEntries(Object.entries(source).map(([k, v]) => [k, strToU8(v)])) }),
    );
    const dir = mkdtempSync(join(tmpdir(), 'patch-'));

    try {
      for (const [path, content] of Object.entries(source)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), content);
      }

      writeFileSync(join(dir, '.patch'), patch);

      try {
        execFileSync('git', ['--version'], { stdio: 'ignore' });
      } catch {
        return; // no git here: the golden-output tests above cover the format
      }

      execFileSync('git', ['init', '-q'], { cwd: dir });
      expect(() => execFileSync('git', ['apply', '--check', '.patch'], { cwd: dir, stdio: 'pipe' })).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
