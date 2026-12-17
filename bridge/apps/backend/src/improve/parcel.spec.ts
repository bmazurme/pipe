import { readFileSync } from 'fs';
import { join } from 'path';

import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

import {
  applyChanges,
  BASELINE_ENTRY,
  buildIssueParcel,
  readResultVerification,
  VERIFY_RESULT_ENTRY,
  diffResult,
  isExcludedPath,
  MANIFEST_ENTRY,
  PARCEL_SCHEMA_VERSION,
  readResultParcel,
  selectParcelFiles,
  sha256,
  snapshotBaseline,
  SnapshotFile,
} from './parcel';

const file = (path: string, text: string): SnapshotFile => ({
  path,
  bytes: strToU8(text),
});

describe('selectParcelFiles', () => {
  it('keeps source and docs', () => {
    expect(
      selectParcelFiles([file('src/a.ts', 'x'), file('README.md', 'y')]),
    ).toHaveLength(2);
  });

  it('drops vendored/generated dirs, lockfiles, binaries and big files', () => {
    const selected = selectParcelFiles([
      file('src/a.ts', 'ok'),
      file('node_modules/pkg/index.js', 'x'),
      file('apps/web/dist/main.js', 'x'),
      file('package-lock.json', '{}'),
      { path: 'logo.png', bytes: new Uint8Array([0xff, 0xfe, 0x00, 0x80]) },
      { path: 'big.txt', bytes: new Uint8Array(300 * 1024).fill(97) },
    ]);

    expect(selected.map((entry) => entry.path)).toEqual(['src/a.ts']);
  });
});

describe('buildIssueParcel / readResultParcel / diffResult', () => {
  const issue = {
    number: 12,
    title: 'Fix x',
    body: 'details',
    repo: 'o/r',
    baseBranch: 'main',
  };
  const files = [
    file('a.ts', 'one'),
    file('b.ts', 'two'),
    file('c.ts', 'three'),
  ];

  it('writes the issue into a manifest the worker recognises, and a baseline of hashes', async () => {
    const { buffer, baseline } = await buildIssueParcel(
      files,
      issue,
      new Date('2026-10-08T00:00:00Z'),
    );
    const read = new Map([...(await readResultParcel(buffer))]);

    expect(read.has('a.ts')).toBe(true);
    expect(read.has(MANIFEST_ENTRY)).toBe(false);
    expect(baseline['a.ts']).toBe(sha256(strToU8('one')));
    expect(Object.keys(baseline)).toHaveLength(3);
  });

  it('puts the baseline into the parcel only when asked, and a result carrying it back never counts it as a change (A2)', async () => {
    const without = await buildIssueParcel(files, issue);
    const withIt = await buildIssueParcel(files, issue, new Date(), undefined, {
      includeBaseline: true,
    });

    expect(unzipSync(without.buffer)[BASELINE_ENTRY]).toBeUndefined();
    expect(
      JSON.parse(strFromU8(unzipSync(withIt.buffer)[BASELINE_ENTRY])),
    ).toEqual(withIt.baseline);
    // The worker's result is every file left on disk, the baseline included: it must not become a 'added' file of the pull request.
    const read = await readResultParcel(withIt.buffer);

    expect(read.has(BASELINE_ENTRY)).toBe(false);
    expect(
      diffResult(withIt.baseline, read).map((change) => change.path),
    ).toEqual([]);
  });

  it('stamps the manifest with the current schemaVersion', async () => {
    const { buffer } = await buildIssueParcel(files, issue);
    const manifest = JSON.parse(
      strFromU8(unzipSync(buffer)[MANIFEST_ENTRY]),
    ) as { schemaVersion?: number };

    expect(manifest.schemaVersion).toBe(2);
  });

  it('keeps PARCEL_SCHEMA_VERSION in step with packages/protocol', () => {
    const source = readFileSync(
      join(__dirname, '../../../../../packages/protocol/src/manifest.ts'),
      'utf8',
    );
    const match = /export const PROTOCOL_SCHEMA_VERSION\s*=\s*(\d+)/.exec(
      source,
    );

    expect(match).not.toBeNull();
    expect(PARCEL_SCHEMA_VERSION).toBe(Number(match![1]));
  });

  it('classifies modified, added and deleted files against the baseline', async () => {
    const { baseline } = await buildIssueParcel(files, issue);
    const result = new Map<string, Uint8Array>([
      ['a.ts', strToU8('one')], // untouched
      ['b.ts', strToU8('TWO')], // modified
      ['new.ts', strToU8('n')], // added
      // c.ts gone → deleted
    ]);

    expect(
      diffResult(baseline, result).map((c) => `${c.kind}:${c.path}`),
    ).toEqual(['modified:b.ts', 'deleted:c.ts', 'added:new.ts']);
  });

  it('reports no changes for an untouched result', async () => {
    const { baseline } = await buildIssueParcel(files, issue);

    expect(
      diffResult(baseline, new Map(files.map((f) => [f.path, f.bytes]))),
    ).toEqual([]);
  });

  it('ignores build output and lockfiles a worker leaves behind (they are not a change to publish)', async () => {
    const zip = zipSync({
      'a.ts': strToU8('x'),
      'packages/protocol/dist/index.js': strToU8('built'),
      'apps/backend/dist/tsconfig.tsbuildinfo': strToU8('{}'),
      'node_modules/x/index.js': strToU8('v'),
      'coverage/lcov.info': strToU8('c'),
      'package-lock.json': strToU8('{}'),
      'packages/protocol/tsconfig.tsbuildinfo': strToU8('{}'),
    });

    expect([...(await readResultParcel(zip)).keys()]).toEqual(['a.ts']);
  });

  it('ignores the manifest and binary assets in the worker result', async () => {
    const zip = zipSync({
      'a.ts': strToU8('x'),
      [MANIFEST_ENTRY]: strToU8('{}'),
      '__issue_assets__/img.png': new Uint8Array([1, 2, 3]),
    });

    expect([...(await readResultParcel(zip)).keys()]).toEqual(['a.ts']);
  });

  it('does not block the event loop while building a multi-MB parcel', async () => {
    let seed = 1;
    const big = Array.from({ length: 40 }, (_, i) => {
      const bytes = new Uint8Array(200 * 1024);

      for (let j = 0; j < bytes.length; j++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        bytes[j] = 97 + (seed % 26);
      }

      return { path: `f${i}.txt`, bytes };
    });
    const order: string[] = [];

    setImmediate(() => order.push('immediate'));
    await buildIssueParcel(big, issue).then(() => order.push('parcel'));

    expect(order).toEqual(['immediate', 'parcel']);
  });
});

describe('snapshotBaseline', () => {
  const issue = {
    number: 12,
    title: 'Fix x',
    body: 'details',
    repo: 'o/r',
    baseBranch: 'main',
  };
  const files = [file('a.ts', 'one'), file('dir/b.ts', 'two')];

  it('hashes every file with sha256', () => {
    expect(snapshotBaseline(files)).toEqual({
      'a.ts': sha256(strToU8('one')),
      'dir/b.ts': sha256(strToU8('two')),
    });
  });

  it('gives buildIssueParcel the same baseline whether precomputed or not', async () => {
    const now = new Date('2026-10-08T00:00:00Z');
    const computed = await buildIssueParcel(files, issue, now);
    const passed = await buildIssueParcel(
      files,
      issue,
      now,
      snapshotBaseline(files),
    );

    expect(passed.baseline).toEqual(computed.baseline);
  });
});

describe('readResultParcel limits', () => {
  it('rejects an entry that inflates past the limit without returning data', async () => {
    const data = zipSync({ 'bomb.txt': new Uint8Array(100000) });

    expect(data.length).toBeLessThan(1000);
    await expect(
      readResultParcel(data, {
        maxEntries: 10,
        maxEntryBytes: 1000,
        maxTotalBytes: 5000,
      }),
    ).rejects.toThrow(/bomb\.txt/);
  });

  it('still reads a normal result', async () => {
    const data = zipSync({ 'a.md': strToU8('hi') });

    expect([...(await readResultParcel(data)).keys()]).toEqual(['a.md']);
  });
});

describe('buildIssueParcel: the binaries of a parcel are stored, not deflated', () => {
  it('keeps assets uncompressed (method 0) while text is still compressed, and the content is unchanged', async () => {
    const png = new Uint8Array(5000).map((_, i) => (i * 7) % 251);
    const { buffer } = await buildIssueParcel(
      [
        { path: 'README.md', bytes: strToU8('hello '.repeat(500)) },
        { path: '__issue_assets__/refs/a.png', bytes: png },
      ],
      { number: 'lab', title: 't', body: 'b', repo: 'o/r', baseBranch: 'main' },
    );
    const methods: Record<string, number> = {};
    const out = unzipSync(new Uint8Array(buffer), {
      filter: (entry) => {
        methods[entry.name] = entry.compression;

        return true;
      },
    });

    expect(methods['__issue_assets__/refs/a.png']).toBe(0);
    expect(methods['README.md']).toBe(8);
    expect(
      Buffer.from(out['__issue_assets__/refs/a.png']).equals(Buffer.from(png)),
    ).toBe(true);
    expect(strFromU8(out['README.md'])).toBe('hello '.repeat(500));
  });
});

describe("the worker's verdict in the result parcel (A3)", () => {
  it('is read from the result, and is not part of what a pull request is made of', async () => {
    const zip = zipSync({
      'a.ts': strToU8('one'),
      [VERIFY_RESULT_ENTRY]: strToU8('{"status":"failed"}'),
    });

    expect(await readResultVerification(zip)).toBe('{"status":"failed"}');
    expect([...(await readResultParcel(zip)).keys()]).toEqual(['a.ts']);
  });

  it('is null when the result carries none', async () => {
    expect(
      await readResultVerification(zipSync({ 'a.ts': strToU8('one') })),
    ).toBeNull();
  });
});

describe('applyChanges', () => {
  const base = [
    { path: 'a.ts', bytes: strToU8('one') },
    { path: 'b.ts', bytes: strToU8('two') },
    { path: 'c.ts', bytes: strToU8('three') },
  ];

  it('puts modified, added and deleted files on a snapshot, leaving the rest and not touching the input', () => {
    const out = applyChanges(base, [
      { path: 'b.ts', kind: 'modified', bytes: strToU8('TWO') },
      { path: 'new.ts', kind: 'added', bytes: strToU8('n') },
      { path: 'c.ts', kind: 'deleted' },
    ]);
    const text = Object.fromEntries(
      out.map((f) => [f.path, strFromU8(f.bytes)]),
    );

    expect(text).toEqual({ 'a.ts': 'one', 'b.ts': 'TWO', 'new.ts': 'n' });
    expect(base).toHaveLength(3);
    expect(strFromU8(base[1].bytes)).toBe('two');
  });

  it('is the same snapshot for no changes', () => {
    expect(applyChanges(base, [])).toEqual(base);
  });
});

describe('isExcludedPath: what a test run leaves in the gitignored uploads directory is never a change', () => {
  it('excludes bridge/apps/backend/uploads/, and only that — src/uploads/ is code', () => {
    expect(isExcludedPath('bridge/apps/backend/uploads/chat/0.123.png')).toBe(
      true,
    );
    expect(isExcludedPath('bridge/apps/backend/uploads/x.txt')).toBe(true);
    expect(
      isExcludedPath('bridge/apps/backend/src/uploads/upload-files.ts'),
    ).toBe(false);
    expect(isExcludedPath('bridge/apps/backend/src/chat/chat.service.ts')).toBe(
      false,
    );
  });

  it('keeps such files out of a result parcel, so they cannot end up in a pull request', async () => {
    const zip = zipSync({
      'a.ts': strToU8('one'),
      'bridge/apps/backend/uploads/chat/0.5.png': strToU8('bytes'),
    });
    const result = await readResultParcel(zip);

    expect([...result.keys()]).toEqual(['a.ts']);
  });
});
