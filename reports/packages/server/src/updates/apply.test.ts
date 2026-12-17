import { createHash, generateKeyPairSync, sign } from 'crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import AdmZip from 'adm-zip';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../settings/props', () => ({ getSettings: () => ({}) }));

// AdmZip with a hook on getEntries, so a test can swap in entries that declare a size the zip does not really have.
const entriesHook = vi.hoisted(() => ({ replace: null as null | ((entries: unknown[]) => unknown[]) }));

vi.mock('adm-zip', async (importOriginal) => {
  const Real = ((await importOriginal()) as { default: typeof import('adm-zip') }).default;

  // adm-zip assigns its methods per instance, so a subclass cannot override them — wrap the instance instead.
  function Wrapped(this: unknown, ...args: ConstructorParameters<typeof Real>) {
    const zip = new Real(...args);
    const getEntries = zip.getEntries.bind(zip);

    zip.getEntries = () => {
      const entries = getEntries();

      return (entriesHook.replace ? entriesHook.replace(entries) : entries) as typeof entries;
    };

    return zip;
  }

  return { default: Wrapped };
});

import { releaseStatement, keyIdOf } from './release-signature';
import { assertSelfUpdatable, computeReleaseId, forceStopUpdate, readProgress, readRollbackInfo, startRollback, startUpdate, unpackRelease, type ReleaseDownload } from './apply';

type Files = Record<string, string>;

// A zip the way bridge cuts it: the files, plus reports/release.json carrying their content id.
function releaseZip(files: Files, overrides: { releaseId?: string; extra?: Files } = {}) {
  const entries = new Map(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)]));
  const releaseId = overrides.releaseId ?? computeReleaseId(entries);
  const zip = new AdmZip();

  for (const [path, data] of entries) zip.addFile(path, data);
  for (const [path, text] of Object.entries(overrides.extra ?? {})) zip.addFile(path, Buffer.from(text));
  zip.addFile('reports/release.json', Buffer.from(JSON.stringify({ releaseId, version: '2.0.0', files: Object.keys(files) })));

  return { bytes: zip.toBuffer(), releaseId };
}

const download = (bytes: Buffer, over: Partial<ReleaseDownload> = {}): ReleaseDownload => ({
  bytes,
  releaseId: null,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  ...over,
});

function install({ git = false, protocol = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'reports-self-'));

  mkdirSync(join(root, 'reports'), { recursive: true });
  if (protocol) {
    mkdirSync(join(root, 'packages', 'protocol'), { recursive: true });
    writeFileSync(join(root, 'packages', 'protocol', 'package.json'), '{}');
  }
  if (git) mkdirSync(join(root, '.git'));

  return root;
}

const FILES = {
  'reports/package.json': '{"version":"2.0.0"}',
  'reports/scripts/apply-update.mjs': '// the new applier',
  'packages/protocol/package.json': '{}',
};

function deps(root: string, zip: { bytes: Buffer; releaseId: string }, over: Record<string, unknown> = {}) {
  const launches: { script: string; args: string[] }[] = [];

  return {
    launches,
    deps: {
      installRoot: root,
      download: async () => download(zip.bytes),
      latestReleaseId: async () => zip.releaseId,
      launch: (script: string, args: string[]) => void launches.push({ script, args }),
      downloads: { current: null as AbortController | null },
      mode: 'other' as const,
      pid: 4242,
      now: () => Date.UTC(2026, 9, 20, 9, 0, 0),
      // The tests of the update itself run with the signature check off; the ones about it pass their own keys.
      trustedKeys: [] as string[],
      ...over,
    },
  };
}

describe('startUpdate', () => {
  it('downloads, checks and unpacks the release outside src/, then starts the applier from the new release', async () => {
    const root = install();
    const zip = releaseZip(FILES);
    const { deps: d, launches } = deps(root, zip);

    const started = await startUpdate(d);

    expect(started.releaseId).toBe(zip.releaseId);
    await started.done;

    const staging = join(root, '.update', 'staging');

    expect(readFileSync(join(staging, 'files', 'reports', 'package.json'), 'utf-8')).toBe('{"version":"2.0.0"}');
    expect(existsSync(join(staging, 'files', 'reports', 'release.json'))).toBe(true);
    expect(launches).toHaveLength(1);
    expect(launches[0].script).toBe(join(staging, 'files', 'reports', 'scripts', 'apply-update.mjs'));
    expect(launches[0].args).toEqual(['--root', root, '--staging', staging]);
    expect(readProgress(root, Date.UTC(2026, 9, 20, 9, 0, 1))?.phase).toBe('staged');
  });

  describe('release signature', () => {
    const keyPair = () => {
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      const spki = publicKey.export({ format: 'der', type: 'spki' });

      return { privateKey, trusted: spki.toString('base64'), keyId: keyIdOf(spki) };
    };
    // What bridge sends: one `keyId:signature` per key, over the release id and the hash of the release.json inside the zip.
    const signed = (zip: { bytes: Buffer; releaseId: string }, key: ReturnType<typeof keyPair>) => {
      const manifest = new AdmZip(zip.bytes).readFile('reports/release.json')!;
      const statement = releaseStatement(zip.releaseId, createHash('sha256').update(manifest).digest('hex'));

      return `${key.keyId}:${sign(null, statement, key.privateKey).toString('base64')}`;
    };

    it('installs a release signed by a trusted key', async () => {
      const root = install();
      const zip = releaseZip(FILES);
      const key = keyPair();
      const { deps: d, launches } = deps(root, zip, { trustedKeys: [key.trusted], download: async () => download(zip.bytes, { signatures: [signed(zip, key)] }) });

      await (await startUpdate(d)).done;
      expect(launches).toHaveLength(1);
    });

    it('refuses an unsigned release when a key is trusted, and nothing is staged for the applier', async () => {
      const root = install();
      const zip = releaseZip(FILES);
      const { deps: d, launches } = deps(root, zip, { trustedKeys: [keyPair().trusted] });

      await (await startUpdate(d)).done;
      expect(launches).toEqual([]);
      expect(readProgress(root)?.phase).toBe('failed');
      expect(readProgress(root)?.message).toMatch(/не подписан/);
    });

    it('refuses a release signed by a key that is not trusted', async () => {
      const root = install();
      const zip = releaseZip(FILES);
      const stranger = keyPair();
      const { deps: d, launches } = deps(root, zip, { trustedKeys: [keyPair().trusted], download: async () => download(zip.bytes, { signatures: [signed(zip, stranger)] }) });

      await (await startUpdate(d)).done;
      expect(launches).toEqual([]);
      expect(readProgress(root)?.message).toMatch(/Подпись релиза не совпала/);
    });

    it('installs an unsigned release when no key is trusted (the check is off)', async () => {
      const root = install();
      const { deps: d, launches } = deps(root, releaseZip(FILES), { trustedKeys: [] });

      await (await startUpdate(d)).done;
      expect(launches).toHaveLength(1);
    });
  });

  it('under the launcher (run.cmd / run.sh) tells the applier which server to stop so the launcher starts it again', async () => {
    const root = install();
    const { deps: d, launches } = deps(root, releaseZip(FILES), { mode: 'launcher' });

    await (await startUpdate(d)).done;

    expect(launches[0].args.slice(-4)).toEqual(['--restart', 'launcher', '--pid', '4242']);
  });

  it('refuses an archive whose checksum is not the announced one', async () => {
    const root = install();
    const zip = releaseZip(FILES);
    const { deps: d, launches } = deps(root, zip, { download: async () => download(zip.bytes, { sha256: 'f'.repeat(64) }) });

    await (await startUpdate(d)).done;
    expect(launches).toEqual([]);
    expect(readProgress(root)?.phase).toBe('failed');
    expect(readProgress(root)?.message).toMatch(/Контрольная сумма/);
  });

  it('refuses an archive whose content is not what its id says (altered, or another build)', async () => {
    const root = install();
    const forged = releaseZip(FILES, { releaseId: 'c'.repeat(64) });
    const { deps: d, launches } = deps(root, forged);

    await (await startUpdate(d)).done;
    expect(readProgress(root)?.message).toMatch(/не соответствует идентификатору/);
    expect(launches).toEqual([]);

    const other = releaseZip(FILES);
    const { deps: d2 } = deps(root, other, { download: async () => download(other.bytes, { releaseId: 'd'.repeat(64) }) });
    await (await startUpdate(d2)).done;
    expect(readProgress(root)?.message).toMatch(/другую сборку/);
  });

  it('refuses an archive with a path that leaves the code folders, and one without release.json', async () => {
    const root = install();
    const evil = releaseZip(FILES, { extra: { '../../outside.txt': 'x' } });
    await (await startUpdate(deps(root, evil).deps)).done;
    expect(readProgress(root)?.message).toMatch(/недопустимый путь/);

    const bare = new AdmZip();
    bare.addFile('reports/a.ts', Buffer.from('a'));
    const bytes = bare.toBuffer();
    await (await startUpdate(deps(root, { bytes, releaseId: 'x' }).deps)).done;
    expect(readProgress(root)?.message).toMatch(/нет reports\/release\.json/);
  });

  it('says there is nothing to update when no newer release is on offer', async () => {
    const root = install();
    const { deps: d } = deps(root, releaseZip(FILES), { latestReleaseId: async () => null });

    await expect(startUpdate(d)).rejects.toThrow(/обновлять нечего/);
  });

  it('refuses to start a second update while one is running — and takes a stalled one for dead', async () => {
    const root = install();
    const zip = releaseZip(FILES);
    mkdirSync(join(root, '.update'), { recursive: true });
    const status = (updatedAt: string) =>
      writeFileSync(join(root, '.update', 'status.json'), JSON.stringify({ phase: 'building', message: 'x', releaseId: 'r', startedAt: updatedAt, updatedAt }));

    status(new Date(Date.UTC(2026, 9, 20, 8, 55, 0)).toISOString());
    await expect(startUpdate(deps(root, zip).deps)).rejects.toThrow(/уже идёт/);

    status(new Date(Date.UTC(2026, 9, 20, 8, 0, 0)).toISOString());
    await expect(startUpdate(deps(root, zip).deps)).resolves.toBeDefined();
  });

  it('returns before the download finishes and refuses a second start while the background chain runs', async () => {
    const root = install();
    const zip = releaseZip(FILES);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { deps: d, launches } = deps(root, zip, {
      download: async () => {
        await gate;

        return download(zip.bytes);
      },
    });

    const started = await startUpdate(d);

    expect(readProgress(root, Date.UTC(2026, 9, 20, 9, 0, 1), 4242)?.phase).toBe('downloading');
    expect(launches).toEqual([]);
    await expect(startUpdate(deps(root, zip).deps)).rejects.toThrow(/уже идёт/);

    release();
    await started.done;
    expect(launches).toHaveLength(1);
    expect(readProgress(root, Date.UTC(2026, 9, 20, 9, 0, 1))?.phase).toBe('staged');
  });

  it('records a failed background download as failed without an unhandled rejection', async () => {
    const root = install();
    const { deps: d } = deps(root, releaseZip(FILES), {
      download: async () => {
        throw new Error('сеть упала');
      },
    });

    const started = await startUpdate(d);

    await expect(started.done).resolves.toBeUndefined();
    expect(readProgress(root)).toMatchObject({ phase: 'failed', message: 'сеть упала' });
  });
});

describe('where self-update is allowed', () => {
  it('refuses a git work tree (the developer\'s own) and a folder that is not the zip layout', () => {
    expect(() => assertSelfUpdatable(install({ git: true }))).toThrow(/git pull/);
    expect(() => assertSelfUpdatable(install({ protocol: false }))).toThrow(/не из архива/);
    expect(() => assertSelfUpdatable(install())).not.toThrow();
  });

  it('is off in a Docker image — it is rebuilt, never patched', () => {
    expect(() => assertSelfUpdatable(install(), { REPORTS_SELF_UPDATE: 'off' })).toThrow(/docker compose up -d --build/);
    expect(() => assertSelfUpdatable(install(), {})).not.toThrow();
  });

  it('is checked before anything is downloaded', async () => {
    const download = vi.fn();
    const root = install({ git: true });

    await expect(startUpdate({ installRoot: root, download, latestReleaseId: async () => 'x', launch: vi.fn(), mode: 'other', pid: 1, now: Date.now })).rejects.toThrow(/git pull/);
    expect(download).not.toHaveBeenCalled();
  });
});

describe('unpackRelease', () => {
  it('keeps the files of the zip by path and ignores folders', () => {
    const { bytes } = releaseZip(FILES);

    expect([...unpackRelease(bytes).keys()].sort()).toEqual([
      'packages/protocol/package.json',
      'reports/package.json',
      'reports/release.json',
      'reports/scripts/apply-update.mjs',
    ]);
  });
});

describe('unpackRelease limits', () => {
  const zipOf = (files: Files) => {
    const zip = new AdmZip();

    for (const [path, text] of Object.entries(files)) zip.addFile(path, Buffer.from(text));

    return zip.toBuffer();
  };
  const three = zipOf({ 'reports/a.ts': 'aaaa', 'reports/b.ts': 'bbbb', 'reports/c.ts': 'cccc' });

  it('refuses an archive with more files than the entry cap', () => {
    expect(() => unpackRelease(three, { maxEntries: 2 })).toThrow(/слишком много файлов/);
  });

  it('accepts an archive with exactly as many files as the entry cap', () => {
    expect(unpackRelease(three, { maxEntries: 3 }).size).toBe(3);
  });

  it('refuses an archive one byte over the unpacked-size cap', () => {
    expect(() => unpackRelease(three, { maxUnpackedBytes: 11 })).toThrow(/слишком велик/);
  });

  it('accepts an archive whose unpacked size equals the cap', () => {
    expect(unpackRelease(three, { maxUnpackedBytes: 12 }).size).toBe(3);
  });

  it('applies the default limits when none are given', () => {
    expect(unpackRelease(three).size).toBe(3);
  });
});

describe('unpackRelease size bound', () => {
  it('rejects an entry whose declared size exceeds the budget without inflating it', () => {
    const getData = vi.fn(() => Buffer.alloc(0));
    const entry = { isDirectory: false, entryName: 'reports/big.bin', header: { size: 301 * 1024 * 1024 }, getData };

    entriesHook.replace = () => [entry];
    try {
      expect(() => unpackRelease(releaseZip(FILES).bytes)).toThrow(/слишком велик/);
      expect(getData).not.toHaveBeenCalled();
    } finally {
      entriesHook.replace = null;
    }
  });
});

describe('computeReleaseId', () => {
  it('depends on the paths and the bytes, not on the order the files come in, and ignores release.json', () => {
    const a = new Map([['reports/a.ts', Buffer.from('1')], ['reports/b.ts', Buffer.from('2')]]);
    const b = new Map([['reports/b.ts', Buffer.from('2')], ['reports/a.ts', Buffer.from('1')], ['reports/release.json', Buffer.from('{}')]]);
    const changed = new Map([['reports/a.ts', Buffer.from('1')], ['reports/b.ts', Buffer.from('3')]]);
    const renamed = new Map([['reports/a.ts', Buffer.from('1')], ['reports/c.ts', Buffer.from('2')]]);

    expect(computeReleaseId(a)).toBe(computeReleaseId(b));
    expect(computeReleaseId(a)).not.toBe(computeReleaseId(changed));
    expect(computeReleaseId(a)).not.toBe(computeReleaseId(renamed));
    expect(computeReleaseId(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is the id bridge computes: the same algorithm over the same entries', () => {
    // bridge's hashContents: sha256 over (path, \0, byteLength, \0, bytes) in path order
    const entries = new Map([['packages/protocol/package.json', Buffer.from('{}')], ['reports/package.json', Buffer.from('{"v":1}')]]);
    const expected = createHash('sha256');

    for (const path of ['packages/protocol/package.json', 'reports/package.json']) {
      const data = entries.get(path)!;

      expected.update(path).update('\0').update(String(data.byteLength)).update('\0').update(data);
    }

    expect(computeReleaseId(entries)).toBe(expected.digest('hex'));
  });
});


const T0 = Date.UTC(2026, 9, 20, 9, 0, 0);
const statusOf = (root: string) => JSON.parse(readFileSync(join(root, '.update', 'status.json'), 'utf-8')) as Record<string, unknown>;

function writeStatus(root: string, status: Record<string, unknown>) {
  mkdirSync(join(root, '.update'), { recursive: true });
  writeFileSync(join(root, '.update', 'status.json'), JSON.stringify({ releaseId: 'r1', startedAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString(), message: 'm', ...status }));
}

describe('readProgress: an update that is not going on any more is not shown as going on', () => {
  it('a download that belongs to a server process that is gone failed at once (the server was restarted)', () => {
    const root = install();

    writeStatus(root, { phase: 'downloading', serverPid: 111 });

    expect(readProgress(root, T0 + 1000, 222)).toMatchObject({ phase: 'failed', message: expect.stringContaining('перезапущен') });
    expect(readProgress(root, T0 + 1000, 111)?.phase).toBe('downloading');
  });

  it('a download that has not ended within its own deadline plus a minute failed, not after twenty minutes', () => {
    const root = install();

    writeStatus(root, { phase: 'downloading', serverPid: 111 });

    expect(readProgress(root, T0 + 4 * 60 * 1000 - 1000, 111)?.phase).toBe('downloading');
    expect(readProgress(root, T0 + 4 * 60 * 1000 + 1000, 111)?.phase).toBe('failed');
  });

  it('«staged» that the applier did not pick up within minutes failed, while a long npm install is still going on', () => {
    const root = install();

    writeStatus(root, { phase: 'staged' });
    expect(readProgress(root, T0 + 4 * 60 * 1000)?.phase).toBe('failed');

    writeStatus(root, { phase: 'installing', pid: 5 });
    expect(readProgress(root, T0 + 10 * 60 * 1000)?.phase).toBe('installing');
    expect(readProgress(root, T0 + 21 * 60 * 1000)?.phase).toBe('failed');
  });
});

describe('forceStopUpdate («stop and start again»)', () => {
  const fakes = (root: string, over: Record<string, unknown> = {}) => {
    const killed: number[] = [];
    const launches: { script: string; args: string[] }[] = [];
    let alive = true;

    return {
      killed,
      launches,
      deps: {
        installRoot: root,
        downloads: { current: null as AbortController | null },
        now: () => T0,
        isNodeProcess: () => true,
        isAlive: () => alive,
        killTree: (pid: number) => {
          killed.push(pid);
          alive = false;
        },
        wait: async () => {},
        launch: (script: string, args: string[]) => void launches.push({ script, args }),
        ...over,
      },
    };
  };

  it('cuts off a hung download, and the download that fails because of it does not overwrite the final status', async () => {
    const root = install();
    const zip = releaseZip(FILES);
    const { deps: d } = deps(root, zip, {
      download: (signal?: AbortSignal) => new Promise<ReleaseDownload>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('Скачивание остановлено вручную')))),
    });
    const started = await startUpdate(d);

    expect(d.downloads.current).not.toBeNull();

    const result = await forceStopUpdate({ ...fakes(root).deps, downloads: d.downloads });

    await started.done;

    expect(result).toEqual({ stopped: ['скачивание'], rollingBack: false });
    expect(statusOf(root)).toMatchObject({ phase: 'failed', message: 'Обновление остановлено вручную.' });
    expect(d.downloads.current).toBeNull();
  });

  it('kills the applier of a hung npm install, and only when its pid is a live Node process', async () => {
    const root = install();

    writeStatus(root, { phase: 'installing', pid: 777 });
    mkdirSync(join(root, '.update', 'staging', 'files'), { recursive: true });

    const f = fakes(root);
    const result = await forceStopUpdate(f.deps);

    expect(f.killed).toEqual([777]);
    expect(result).toEqual({ stopped: ['процесс обновления'], rollingBack: false });
    expect(existsSync(join(root, '.update', 'staging'))).toBe(false);

    // the same pid, but it is not Node any more (the number was reused): nothing is killed
    writeStatus(root, { phase: 'installing', pid: 778 });

    const other = fakes(root, { isNodeProcess: () => false });

    expect((await forceStopUpdate(other.deps)).stopped).toEqual([]);
    expect(other.killed).toEqual([]);
  });

  it('never kills on the strength of a finished update\'s pid', async () => {
    const root = install();

    writeStatus(root, { phase: 'done', pid: 777 });

    const f = fakes(root);

    await forceStopUpdate(f.deps);

    expect(f.killed).toEqual([]);
  });

  it('puts the files back through a rollback process when the update had already changed some', async () => {
    const root = install();

    writeStatus(root, { phase: 'building', pid: 777 });
    writeFileSync(join(root, '.update', 'journal.log'), 'T\treports/a.ts\nC\treports/b.ts\n');

    const f = fakes(root);
    const result = await forceStopUpdate(f.deps);

    expect(result).toEqual({ stopped: ['процесс обновления'], rollingBack: true });
    expect(statusOf(root)).toMatchObject({ phase: 'rolling-back' });
    expect(f.launches).toHaveLength(1);
    expect(f.launches[0].args).toEqual(['--root', root, '--rollback', '1']);
    // a new update must wait for the rollback to end
    await expect(startUpdate(deps(root, releaseZip(FILES)).deps)).rejects.toThrow(/уже идёт/);
  });

  it('does not start a rollback when the journal is empty (nothing was touched)', async () => {
    const root = install();

    writeStatus(root, { phase: 'staged', pid: 777 });
    writeFileSync(join(root, '.update', 'journal.log'), '');

    const f = fakes(root);

    expect((await forceStopUpdate(f.deps)).rollingBack).toBe(false);
    expect(f.launches).toEqual([]);
  });

  it('is harmless when nothing is running: it only clears the old status', async () => {
    const root = install();
    const f = fakes(root);

    expect(await forceStopUpdate(f.deps)).toEqual({ stopped: [], rollingBack: false });
    expect(statusOf(root)).toMatchObject({ phase: 'failed', message: 'Прежнее состояние обновления сброшено.' });
  });
});

describe('going back to the previous version', () => {
  const withUpdateRecord = (root: string, over: Record<string, unknown> = {}) => {
    mkdirSync(join(root, '.update', 'backup', 'reports'), { recursive: true });
    writeFileSync(join(root, '.update', 'backup', 'reports', 'a.ts'), 'old');
    writeFileSync(join(root, 'reports', 'release.json'), JSON.stringify({ releaseId: 'r2', files: [] }));
    writeFileSync(
      join(root, '.update', 'last-update.json'),
      JSON.stringify({ from: 'r1', fromVersion: '1.0.0', to: 'r2', toVersion: '1.1.0', at: '2026-10-20T09:00:00.000Z', touched: ['reports/a.ts'], created: [], ...over }),
    );
  };
  const fakes = (root: string) => {
    const launches: { script: string; args: string[] }[] = [];

    return { launches, over: { installRoot: root, launch: (script: string, args: string[]) => void launches.push({ script, args }), mode: 'other' as const, pid: 4242, now: () => T0 } };
  };

  it('says nothing when no update was made here, and what it would go back to when one was', () => {
    const root = install();

    expect(readRollbackInfo(root)).toBeNull();

    withUpdateRecord(root);
    expect(readRollbackInfo(root)).toEqual({ available: true, reason: null, toVersion: '1.0.0', toReleaseId: 'r1', updatedAt: '2026-10-20T09:00:00.000Z' });
  });

  it('writes the status first, then starts the installed applier in its rollback mode', () => {
    const root = install();
    const { launches, over } = fakes(root);

    withUpdateRecord(root);

    expect(startRollback(over)).toEqual({ toVersion: '1.0.0' });
    expect(statusOf(root)).toMatchObject({ phase: 'rolling-back', action: 'rollback', serverPid: 4242 });
    expect(launches).toHaveLength(1);
    expect(launches[0].args).toEqual(['--root', root, '--rollback-previous', '1']);
  });

  it('under the launcher asks the applier to stop this server so the launcher starts it again', () => {
    const root = install();
    const { launches, over } = fakes(root);

    withUpdateRecord(root);
    startRollback({ ...over, mode: 'launcher' });

    expect(launches[0].args).toEqual(['--root', root, '--rollback-previous', '1', '--restart', 'launcher', '--pid', '4242']);
  });

  it('refuses while an update is running, without a record, and when the backup is not whole — and starts nothing', () => {
    const root = install();
    const { launches, over } = fakes(root);

    expect(() => startRollback(over)).toThrow('откатываться некуда');

    withUpdateRecord(root);
    writeStatus(root, { phase: 'building', pid: 5, serverPid: 4242 });
    expect(() => startRollback(over)).toThrow('Обновление уже идёт');

    rmSync(join(root, '.update', 'status.json'));
    rmSync(join(root, '.update', 'backup'), { recursive: true });
    expect(() => startRollback(over)).toThrow('неполна');
    expect(launches).toHaveLength(0);
  });

  it('is refused where self-update is (a git work tree)', () => {
    const root = install({ git: true });
    const { over } = fakes(root);

    withUpdateRecord(root);
    expect(() => startRollback(over)).toThrow();
  });
});
