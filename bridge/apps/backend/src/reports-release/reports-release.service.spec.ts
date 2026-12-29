import { createHash, generateKeyPairSync, verify } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { strToU8, unzip, zip, type Zippable } from 'fflate';

import type { ConfigService } from '@nestjs/config';

import { releaseStatement } from './release-signing';
import { ReportsReleaseService } from './reports-release.service';
import * as zipModule from '../common/zip';
import type { GithubApiService } from '../loop/github-api.service';

function zipAsync(entries: Zippable): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zip(entries, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

function unzipAsync(data: Uint8Array): Promise<Record<string, Uint8Array>> {
  return new Promise((resolve, reject) => {
    unzip(data, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

function fakeGithubApi(
  overrides: Partial<GithubApiService> = {},
): GithubApiService {
  return {
    isConfigured: () => true,
    getBranchSha: async () => 'abc1234567',
    downloadZipball: async () => new Uint8Array(),
    ...overrides,
  } as unknown as GithubApiService;
}

describe('ReportsReleaseService', () => {
  it('refuses when GitHub is not configured', async () => {
    const service = new ReportsReleaseService(
      fakeGithubApi({ isConfigured: () => false }),
    );

    await expect(service.getInfo()).rejects.toThrow('GITHUB_REPO');
    await expect(service.downloadReportsZip()).rejects.toThrow('GITHUB_REPO');
  });

  async function releaseZipball(
    reportsVersion: string | null = '1.4.0',
    extra: Record<string, string> = {},
  ): Promise<Uint8Array> {
    return zipAsync({
      'owner-pipe-abc1234/README.md': strToU8('root readme'),
      'owner-pipe-abc1234/reports/package.json': strToU8(
        JSON.stringify(
          reportsVersion
            ? { name: 'reports', version: reportsVersion }
            : { name: 'reports' },
        ),
      ),
      'owner-pipe-abc1234/reports/src/index.ts': strToU8('// entry'),
      'owner-pipe-abc1234/packages/protocol/package.json': strToU8('{}'),
      ...Object.fromEntries(
        Object.entries(extra).map(([path, text]) => [
          `owner-pipe-abc1234/${path}`,
          strToU8(text),
        ]),
      ),
    });
  }

  it('describes the build on offer: the head of main, a content id, the version and the zip checksum', async () => {
    const zipball = await releaseZipball();
    const service = new ReportsReleaseService(
      fakeGithubApi({ downloadZipball: async () => zipball }),
    );

    const info = await service.getInfo();
    const { bytes } = await service.getRelease();

    expect(info).toMatchObject({
      sha: 'abc1234567',
      shortSha: 'abc1234',
      version: '1.4.0',
      size: bytes.byteLength,
    });
    expect(info.releaseId).toMatch(/^[0-9a-f]{64}$/);
    expect(info.shortId).toBe(info.releaseId.slice(0, 12));
    expect(info.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('keeps the release id when only something outside reports/ and protocol changed — and changes it when they change', async () => {
    const releaseOf = async (zipball: Uint8Array, sha: string) =>
      (
        await new ReportsReleaseService(
          fakeGithubApi({
            getBranchSha: async () => sha,
            downloadZipball: async () => zipball,
          }),
        ).getInfo()
      ).releaseId;

    const base = await releaseOf(await releaseZipball(), 'sha-1');
    const bridgeOnlyChange = await releaseOf(
      await releaseZipball('1.4.0', { 'bridge/src/main.ts': '// changed' }),
      'sha-2',
    );
    const reportsChange = await releaseOf(
      await releaseZipball('1.4.0', { 'reports/src/new.ts': '// new' }),
      'sha-3',
    );
    const protocolChange = await releaseOf(
      await releaseZipball('1.4.0', {
        'packages/protocol/src/new.ts': '// new',
      }),
      'sha-4',
    );

    expect(bridgeOnlyChange).toBe(base);
    expect(reportsChange).not.toBe(base);
    expect(protocolChange).not.toBe(base);
    expect(new Set([base, reportsChange, protocolChange]).size).toBe(3);
  });

  it('writes reports/release.json into the zip: its id, version, source commit and the list of files', async () => {
    const zipball = await releaseZipball();
    const service = new ReportsReleaseService(
      fakeGithubApi({ downloadZipball: async () => zipball }),
    );

    const unzipped = await unzipAsync(await service.downloadReportsZip());
    const manifest = JSON.parse(
      Buffer.from(unzipped['reports/release.json']).toString(),
    );
    const { releaseId } = await service.getInfo();

    expect(manifest).toMatchObject({
      releaseId,
      version: '1.4.0',
      sourceSha: 'abc1234567',
    });
    expect(manifest.files).toEqual([
      'packages/protocol/package.json',
      'reports/package.json',
      'reports/src/index.ts',
    ]);
    // The manifest does not list itself, and so does not change the id it carries.
    expect(manifest.files).not.toContain('reports/release.json');
  });

  it('has no version when reports/package.json has none', async () => {
    const zipball = await releaseZipball(null);
    const service = new ReportsReleaseService(
      fakeGithubApi({ downloadZipball: async () => zipball }),
    );

    expect((await service.getInfo()).version).toBeNull();
  });

  it('keeps reports/ and packages/protocol/ from the zipball and strips the repo-root prefix', async () => {
    const fakeZipball = await zipAsync({
      'owner-pipe-abc1234/README.md': strToU8('root readme'),
      'owner-pipe-abc1234/bridge/package.json': strToU8('{}'),
      'owner-pipe-abc1234/reports/package.json': strToU8('{"name":"reports"}'),
      'owner-pipe-abc1234/reports/packages/server/src/index.ts':
        strToU8('// entry'),
      'owner-pipe-abc1234/packages/protocol/package.json': strToU8(
        '{"name":"@pipe/protocol"}',
      ),
      'owner-pipe-abc1234/packages/protocol/src/pack.ts':
        strToU8('// protocol source'),
      'owner-pipe-abc1234/harness/package.json': strToU8('{}'),
    });

    const service = new ReportsReleaseService(
      fakeGithubApi({ downloadZipball: async () => fakeZipball }),
    );

    const result = await service.downloadReportsZip();
    const unzipped = await unzipAsync(result);

    expect(Object.keys(unzipped).sort()).toEqual([
      'packages/protocol/package.json',
      'packages/protocol/src/pack.ts',
      'reports/package.json',
      'reports/packages/server/src/index.ts',
      'reports/release.json',
    ]);
    expect(Buffer.from(unzipped['reports/package.json']).toString()).toBe(
      '{"name":"reports"}',
    );
    expect(
      Buffer.from(unzipped['packages/protocol/package.json']).toString(),
    ).toBe('{"name":"@pipe/protocol"}');
  });

  it('errors when the branch has no reports/ folder', async () => {
    const fakeZipball = await zipAsync({
      'owner-pipe-abc1234/README.md': strToU8('root readme'),
      'owner-pipe-abc1234/packages/protocol/package.json': strToU8('{}'),
    });

    const service = new ReportsReleaseService(
      fakeGithubApi({ downloadZipball: async () => fakeZipball }),
    );

    await expect(service.downloadReportsZip()).rejects.toThrow('reports/');
  });

  describe('caching', () => {
    async function validZipball(): Promise<Uint8Array> {
      return zipAsync({
        'owner-pipe-abc1234/reports/package.json': strToU8('{}'),
        'owner-pipe-abc1234/packages/protocol/package.json': strToU8('{}'),
      });
    }

    it('builds once for the same sha and again for a new one', async () => {
      const zipball = await validZipball();
      const downloadZipball = jest.fn(async () => zipball);
      let sha = 'sha-1';
      const service = new ReportsReleaseService(
        fakeGithubApi({ getBranchSha: async () => sha, downloadZipball }),
      );

      const first = await service.downloadReportsZip();
      const second = await service.downloadReportsZip();

      expect(second).toBe(first);
      expect(downloadZipball).toHaveBeenCalledTimes(1);

      sha = 'sha-2';
      // The head of main is remembered for a short while — let that pass.
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
      await service.downloadReportsZip();
      jest.restoreAllMocks();

      expect(downloadZipball).toHaveBeenCalledTimes(2);
    });

    it('shares one build between concurrent calls', async () => {
      const zipball = await validZipball();
      const downloadZipball = jest.fn(async () => zipball);
      const service = new ReportsReleaseService(
        fakeGithubApi({ downloadZipball }),
      );

      await Promise.all([
        service.downloadReportsZip(),
        service.downloadReportsZip(),
      ]);

      expect(downloadZipball).toHaveBeenCalledTimes(1);
    });

    it('retries a failed build once the cooldown has passed', async () => {
      const zipball = await validZipball();
      const downloadZipball = jest
        .fn()
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValue(zipball);
      const service = new ReportsReleaseService(
        fakeGithubApi({ downloadZipball }),
      );

      await expect(service.downloadReportsZip()).rejects.toThrow('boom');
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
      await expect(service.downloadReportsZip()).resolves.toBeDefined();
      jest.restoreAllMocks();
      expect(downloadZipball).toHaveBeenCalledTimes(2);
    });
  });

  describe('failed build cooldown', () => {
    const COOLDOWN = 5 * 60_000;

    async function validZipball(): Promise<Uint8Array> {
      return zipAsync({
        'owner-pipe-abc1234/reports/package.json': strToU8('{}'),
        'owner-pipe-abc1234/packages/protocol/package.json': strToU8('{}'),
      });
    }

    beforeEach(() =>
      jest.useFakeTimers({
        now: new Date('2026-01-01T00:00:00Z'),
        doNotFake: ['setImmediate'],
      }),
    );
    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    it('cold path: rejects fast with the remembered message, retries after the cooldown', async () => {
      const zipball = await validZipball();
      const downloadZipball = jest
        .fn()
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValue(zipball);
      const service = new ReportsReleaseService(
        fakeGithubApi({ downloadZipball }),
      );

      await expect(service.getInfo()).rejects.toThrow('boom');
      jest.setSystemTime(Date.now() + COOLDOWN - 1000);
      await expect(service.getInfo()).rejects.toThrow('boom');
      await expect(service.getRelease()).rejects.toThrow('boom');
      expect(downloadZipball).toHaveBeenCalledTimes(1);

      jest.setSystemTime(Date.now() + 2000);
      await expect(service.getInfo()).resolves.toMatchObject({
        sha: 'abc1234567',
      });
      expect(downloadZipball).toHaveBeenCalledTimes(2);
    });

    it('warm path: keeps the previous info without another background build', async () => {
      const first = await validZipball();
      let sha = 'sha-1';
      const downloadZipball = jest
        .fn()
        .mockResolvedValueOnce(first)
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValue(first);
      const service = new ReportsReleaseService(
        fakeGithubApi({ getBranchSha: async () => sha, downloadZipball }),
      );

      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      const old = await service.getInfo();

      sha = 'sha-2';
      jest.setSystemTime(Date.now() + 2 * 60_000);
      await expect(service.getInfo()).resolves.toBe(old);
      await new Promise((resolve) => setImmediate(resolve));
      expect(downloadZipball).toHaveBeenCalledTimes(2);

      jest.setSystemTime(Date.now() + 60_000);
      await expect(service.getInfo()).resolves.toBe(old);
      await expect(service.getRelease()).rejects.toThrow('boom');
      expect(downloadZipball).toHaveBeenCalledTimes(2);

      jest.setSystemTime(Date.now() + COOLDOWN);
      await service.getInfo();
      await new Promise((resolve) => setImmediate(resolve));
      expect(downloadZipball).toHaveBeenCalledTimes(3);
    });

    it('builds a different sha immediately and a success clears the failure', async () => {
      const zipball = await validZipball();
      let sha = 'sha-1';
      const downloadZipball = jest
        .fn()
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValue(zipball);
      const service = new ReportsReleaseService(
        fakeGithubApi({ getBranchSha: async () => sha, downloadZipball }),
      );

      await expect(service.getInfo()).rejects.toThrow('boom');
      sha = 'sha-2';
      jest.setSystemTime(Date.now() + 2 * 60_000);
      await expect(service.getInfo()).resolves.toMatchObject({ sha: 'sha-2' });
      expect(downloadZipball).toHaveBeenCalledTimes(2);

      // The success cleared sha-1's failure, so it is built again right away.
      sha = 'sha-1';
      jest.setSystemTime(Date.now() + 2 * 60_000);
      await service.getInfo();
      await new Promise((resolve) => setImmediate(resolve));
      expect(downloadZipball).toHaveBeenCalledTimes(3);
    });
  });

  it('errors when the branch has no packages/protocol/ folder', async () => {
    const fakeZipball = await zipAsync({
      'owner-pipe-abc1234/reports/package.json': strToU8('{}'),
    });

    const service = new ReportsReleaseService(
      fakeGithubApi({ downloadZipball: async () => fakeZipball }),
    );

    await expect(service.downloadReportsZip()).rejects.toThrow(
      'packages/protocol/',
    );
  });

  describe('serving info while main is rebuilt', () => {
    async function zipballWith(marker: string): Promise<Uint8Array> {
      return zipAsync({
        'owner-pipe-abc1234/reports/package.json': strToU8('{}'),
        'owner-pipe-abc1234/reports/marker.txt': strToU8(marker),
        'owner-pipe-abc1234/packages/protocol/package.json': strToU8('{}'),
      });
    }

    afterEach(() => jest.restoreAllMocks());

    function moveClock(ms: number): void {
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + ms);
    }

    it('answers with the previous release without waiting for the build of the new sha', async () => {
      const first = await zipballWith('one');
      const second = await zipballWith('two');
      let sha = 'sha-1';
      let finish!: (zipball: Uint8Array) => void;
      const downloadZipball = jest
        .fn()
        .mockResolvedValueOnce(first)
        .mockImplementationOnce(
          () => new Promise<Uint8Array>((resolve) => (finish = resolve)),
        );
      const service = new ReportsReleaseService(
        fakeGithubApi({ getBranchSha: async () => sha, downloadZipball }),
      );

      const old = await service.getInfo();

      sha = 'sha-2';
      moveClock(120_000);

      await expect(service.getInfo()).resolves.toBe(old);
      await new Promise((resolve) => setImmediate(resolve));
      expect(downloadZipball).toHaveBeenCalledTimes(2);

      finish(second);
      await service.getRelease();

      const fresh = await service.getInfo();

      expect(fresh.sha).toBe('sha-2');
      expect(fresh.releaseId).not.toBe(old.releaseId);
    });

    it('asks GitHub for the head of main once within the ttl', async () => {
      const zipball = await zipballWith('one');
      const getBranchSha = jest.fn(async () => 'sha-1');
      const service = new ReportsReleaseService(
        fakeGithubApi({ getBranchSha, downloadZipball: async () => zipball }),
      );

      await service.getInfo();
      await service.getInfo();
      await service.getInfo();

      expect(getBranchSha).toHaveBeenCalledTimes(1);
    });

    it('does not wait for an expired sha check: answers at once, the next call sees the new release', async () => {
      const first = await zipballWith('one');
      const second = await zipballWith('two');
      let resolveSha!: (sha: string) => void;
      const getBranchSha = jest
        .fn<Promise<string>, []>()
        .mockResolvedValueOnce('sha-1')
        .mockImplementationOnce(
          () => new Promise<string>((resolve) => (resolveSha = resolve)),
        );
      const downloadZipball = jest
        .fn()
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(second);
      const service = new ReportsReleaseService(
        fakeGithubApi({ getBranchSha, downloadZipball }),
      );

      const old = await service.getInfo();

      moveClock(120_000);

      // getBranchSha is still pending, yet getInfo resolves with the previous info.
      await expect(service.getInfo()).resolves.toBe(old);
      await expect(service.getInfo()).resolves.toBe(old);
      expect(getBranchSha).toHaveBeenCalledTimes(2);

      resolveSha('sha-2');
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));

      const fresh = await service.getInfo();

      expect(fresh.sha).toBe('sha-2');
      expect(fresh.releaseId).not.toBe(old.releaseId);
    });

    it('serves the last good info when the sha check fails after the ttl', async () => {
      const zipball = await zipballWith('one');
      const getBranchSha = jest
        .fn<Promise<string>, []>()
        .mockResolvedValueOnce('sha-1')
        .mockRejectedValueOnce(new Error('github down'))
        .mockResolvedValue('sha-1');
      const service = new ReportsReleaseService(
        fakeGithubApi({ getBranchSha, downloadZipball: async () => zipball }),
      );
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const old = await service.getInfo();

      moveClock(120_000);

      await expect(service.getInfo()).resolves.toBe(old);
      await new Promise((resolve) => setImmediate(resolve));
      expect(warn).toHaveBeenCalled();
      await expect(service.getInfo()).resolves.toBe(old);
    });

    it('keeps answering with the last good info when the background build fails', async () => {
      const first = await zipballWith('one');
      let sha = 'sha-1';
      const downloadZipball = jest
        .fn()
        .mockResolvedValueOnce(first)
        .mockRejectedValueOnce(new Error('boom'));
      const service = new ReportsReleaseService(
        fakeGithubApi({ getBranchSha: async () => sha, downloadZipball }),
      );
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const old = await service.getInfo();

      sha = 'sha-2';
      moveClock(120_000);

      await expect(service.getInfo()).resolves.toBe(old);
      await new Promise((resolve) => setImmediate(resolve));
      expect(warn).toHaveBeenCalled();
      await expect(service.getInfo()).resolves.toBe(old);
    });

    it('download returns bytes matching the advertised sha256', async () => {
      const zipball = await zipballWith('one');
      const service = new ReportsReleaseService(
        fakeGithubApi({ downloadZipball: async () => zipball }),
      );

      const { bytes, info } = await service.getRelease();

      expect(createHash('sha256').update(bytes).digest('hex')).toBe(
        info.sha256,
      );
    });
  });

  describe('inflating only what goes into the release', () => {
    afterEach(() => jest.restoreAllMocks());

    it('inflates only reports/ and packages/protocol/ and keeps the release id of the same content', async () => {
      const largeBridgeFile = 'x'.repeat(2_000_000);
      const mixed = await releaseZipball('1.4.0', {
        'bridge/apps/backend/big.bin': largeBridgeFile,
        'worker/src/index.ts': '// worker',
      });
      const plain = await releaseZipball('1.4.0');
      const readZipball = jest.spyOn(zipModule, 'readZipball');

      const mixedService = new ReportsReleaseService(
        fakeGithubApi({ downloadZipball: async () => mixed }),
      );
      const { bytes, info } = await mixedService.getRelease();

      expect(readZipball).toHaveBeenCalledWith(mixed, expect.any(Function));
      const accept = readZipball.mock.calls[0][1]!;
      expect(accept('reports/package.json', 10)).toBe(true);
      expect(accept('packages/protocol/src/pack.ts', 10)).toBe(true);
      expect(accept('bridge/apps/backend/big.bin', 2_000_000)).toBe(false);
      expect(accept('README.md', 10)).toBe(false);

      const inflated = (await readZipball.mock.results[0].value) as {
        path: string;
      }[];
      expect(inflated.map((file) => file.path).sort()).toEqual([
        'packages/protocol/package.json',
        'reports/package.json',
        'reports/src/index.ts',
      ]);

      const unzipped = await unzipAsync(bytes);
      expect(Object.keys(unzipped).sort()).toEqual([
        'packages/protocol/package.json',
        'reports/package.json',
        'reports/release.json',
        'reports/src/index.ts',
      ]);
      const manifest = JSON.parse(
        Buffer.from(unzipped['reports/release.json']).toString(),
      ) as { files: string[] };
      expect(manifest.files).toEqual([
        'packages/protocol/package.json',
        'reports/package.json',
        'reports/src/index.ts',
      ]);

      const plainService = new ReportsReleaseService(
        fakeGithubApi({ downloadZipball: async () => plain }),
      );
      expect((await plainService.getInfo()).releaseId).toBe(info.releaseId);
    });
  });
});

describe('ReportsReleaseService — signatures', () => {
  const keyPair = () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');

    return {
      publicKey,
      env: privateKey
        .export({ format: 'der', type: 'pkcs8' })
        .toString('base64'),
    };
  };
  const config = (value: string | undefined) =>
    ({ get: () => value }) as unknown as ConfigService;
  const zipball = () =>
    zipAsync({
      'owner-pipe-abc1234/reports/package.json': strToU8('{"version":"1.0.0"}'),
      'owner-pipe-abc1234/packages/protocol/package.json': strToU8('{}'),
    });
  const github = async () =>
    ({
      isConfigured: () => true,
      getBranchSha: async () => 'abc1234567',
      downloadZipball: async () => zipball(),
    }) as unknown as GithubApiService;

  it('signs the release id and the hash of the manifest it carries with every configured key', async () => {
    const [a, b] = [keyPair(), keyPair()];
    const service = new ReportsReleaseService(
      await github(),
      config(`${a.env},\n${b.env}`),
    );
    const { bytes, info } = await service.getRelease();
    const manifest = (await unzipAsync(bytes))['reports/release.json'];
    const statement = releaseStatement(
      info.releaseId,
      createHash('sha256').update(manifest).digest('hex'),
    );

    expect(info.signatures).toHaveLength(2);
    for (const [index, pair] of [a, b].entries()) {
      const [keyId, signature] = info.signatures[index].split(':');

      expect(keyId).toMatch(/^[0-9a-f]{8}$/);
      expect(
        verify(
          null,
          statement,
          pair.publicKey,
          Buffer.from(signature, 'base64'),
        ),
      ).toBe(true);
    }
  });

  it('gives no signatures when no key is configured', async () => {
    const service = new ReportsReleaseService(
      await github(),
      config(undefined),
    );

    expect((await service.getInfo()).signatures).toEqual([]);
    expect(
      (await new ReportsReleaseService(await github()).getInfo()).signatures,
    ).toEqual([]);
  });

  it('signs with the keys that can be read and warns about the rest without printing them', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const good = keyPair();
    const service = new ReportsReleaseService(
      await github(),
      config(`not-a-key ${good.env}`),
    );

    expect((await service.getInfo()).signatures).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('№ 1'));
    expect(warn.mock.calls.flat().join('')).not.toContain('not-a-key');
    warn.mockRestore();
  });

  describe('getSigningStatus', () => {
    it('names the keys by id and counts the unreadable ones — never a key', async () => {
      const [a, b] = [keyPair(), keyPair()];
      const service = new ReportsReleaseService(
        await github(),
        config(`${a.env} not-a-key ${b.env}`),
      );
      const status = service.getSigningStatus();
      const { info } = await service.getRelease();

      expect(status.enabled).toBe(true);
      expect(status.invalid).toBe(1);
      expect(status.keyIds).toHaveLength(2);
      // the ids are the ones the release's signatures carry
      expect(
        info.signatures.map((signature) => signature.split(':')[0]),
      ).toEqual(status.keyIds);
      expect(JSON.stringify(status)).not.toContain(a.env);
    });

    it('says signing is off when nothing, or nothing readable, is configured', async () => {
      const none = new ReportsReleaseService(await github(), config(undefined));
      const broken = new ReportsReleaseService(await github(), config('junk'));

      expect(none.getSigningStatus()).toEqual({
        enabled: false,
        keyIds: [],
        invalid: 0,
      });
      expect(broken.getSigningStatus()).toEqual({
        enabled: false,
        keyIds: [],
        invalid: 1,
      });
    });

    it('works without any config service (as the other specs build the service)', async () => {
      const service = new ReportsReleaseService(await github());

      expect(service.getSigningStatus().enabled).toBe(false);
    });
  });
});
