import { strToU8, unzipSync, zipSync } from 'fflate';

import { ImproveHandoffService } from './improve-handoff.service';
import * as parcel from './parcel';
import { MANIFEST_ENTRY } from './parcel';

// A model the owner named: the router lets it through unchanged.
const passThroughRouter = {
  resolve: async ({ model }: { model: string }) => ({ model, routing: null }),
} as never;

function setup(settingsRow: { reviewModel: string | null } | null = null) {
  const github = {
    repoName: jest.fn().mockReturnValue('o/r'),
    baseBranch: jest.fn().mockReturnValue('main'),
    getBranchSha: jest.fn().mockResolvedValue('base-sha'),
    downloadZipball: jest.fn().mockResolvedValue(
      zipSync({
        'o-r-sha/a.ts': strToU8('one'),
        'o-r-sha/b.ts': strToU8('two'),
      }),
    ),
  };
  const storage = {
    createFromBuffer: jest.fn().mockResolvedValue({ id: 99 }),
  };
  const workers = { create: jest.fn().mockResolvedValue({ id: 321 }) };
  const service = new ImproveHandoffService(
    github as never,
    storage as never,
    workers as never,
    passThroughRouter,
    { findOneBy: jest.fn().mockResolvedValue(settingsRow) } as never,
  );

  return { service, github, storage, workers };
}

const task = { number: 7, title: 'Fix it', body: 'b' };

describe('ImproveHandoffService zipball reuse', () => {
  it('downloads the zipball once for several snapshots on the same SHA', async () => {
    const { service, github } = setup();

    const first = await service.prepareSnapshot();
    const second = await service.prepareSnapshot();
    await service.snapshotAt('base-sha');

    expect(github.downloadZipball).toHaveBeenCalledTimes(1);
    expect(github.downloadZipball).toHaveBeenCalledWith('base-sha');
    expect(second.files).toBe(first.files);
    expect(second.baseline).toBe(first.baseline);
  });

  it('downloads again when the SHA changes', async () => {
    const { service, github } = setup();
    github.getBranchSha
      .mockResolvedValueOnce('sha-1')
      .mockResolvedValueOnce('sha-1')
      .mockResolvedValue('sha-2');

    await service.prepareSnapshot();
    await service.prepareSnapshot();
    await service.prepareSnapshot();

    expect(github.downloadZipball).toHaveBeenCalledTimes(2);
    expect(github.downloadZipball).toHaveBeenNthCalledWith(1, 'sha-1');
    expect(github.downloadZipball).toHaveBeenNthCalledWith(2, 'sha-2');
  });

  it('shares one in-flight download between concurrent snapshots of one SHA', async () => {
    const { service, github } = setup();
    let release: (bytes: Uint8Array) => void = () => undefined;
    github.downloadZipball.mockReturnValueOnce(
      new Promise<Uint8Array>((resolve) => (release = resolve)),
    );

    github.getBranchSha.mockResolvedValue('sha-1');
    const pending = Promise.all([
      service.snapshotAt('sha-1'),
      service.snapshotAt('sha-1'),
      service.prepareSnapshot('feature'),
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    release(zipSync({ 'o-r-sha/a.ts': strToU8('one') }));
    const [a, b, c] = await pending;

    expect(github.downloadZipball).toHaveBeenCalledTimes(1);
    expect(b.files).toBe(a.files);
    expect(c.files).toBe(a.files);
  });

  it('downloads again once the cached entry is older than the TTL', async () => {
    const { service, github } = setup();
    const t0 = Date.now();
    const now = jest.spyOn(Date, 'now');
    try {
      now.mockReturnValue(t0);
      await service.snapshotAt('base-sha');
      now.mockReturnValue(t0 + 11 * 60 * 1000);
      await service.snapshotAt('base-sha');
    } finally {
      now.mockRestore();
    }

    expect(github.downloadZipball).toHaveBeenCalledTimes(2);
  });
});

describe('ImproveHandoffService snapshot baseline reuse', () => {
  let hash: jest.SpyInstance;
  beforeEach(() => {
    hash = jest.spyOn(parcel, 'snapshotBaseline');
  });
  afterEach(() => hash.mockRestore());

  it('hashes the snapshot once per SHA', async () => {
    const { service } = setup();

    await service.snapshotAt('sha-1');
    await service.snapshotAt('sha-1');
    expect(hash).toHaveBeenCalledTimes(1);

    await service.snapshotAt('sha-2');
    expect(hash).toHaveBeenCalledTimes(2);
  });
});

describe('ImproveHandoffService.handToWorker', () => {
  it('builds the parcel, stores it and starts a worker job', async () => {
    const { service, storage, workers } = setup();

    const result = await service.handToWorker(
      3,
      'sonnet',
      task,
      'improve:7',
      'improve-7.subscription.zip',
      undefined,
      undefined,
      4,
    );

    expect(storage.createFromBuffer).toHaveBeenCalledWith(
      3,
      expect.any(Buffer),
      'improve-7.subscription.zip',
      expect.objectContaining({ channel: 'issue', taskKey: 'improve:7' }),
    );
    expect(workers.create).toHaveBeenCalledWith(
      3,
      {
        sourceFileId: 99,
        model: 'sonnet',
        contextId: 4,
      },
      undefined,
      'urgent',
    );
    expect(result).toEqual(
      expect.objectContaining({
        job: { id: 321 },
        baseSha: 'base-sha',
        fileCount: 2,
      }),
    );
    const zip = unzipSync(
      new Uint8Array(storage.createFromBuffer.mock.calls[0][1] as Buffer),
    );
    expect(Object.keys(zip)).toContain(MANIFEST_ENTRY);
  });

  describe('the check by a second model (Improve settings)', () => {
    const hand = (
      service: ImproveHandoffService,
      withBaseline = true,
    ): Promise<unknown> =>
      service.handToWorker(
        3,
        'sonnet',
        task,
        'improve:7',
        'improve-7.subscription.zip',
        undefined,
        undefined,
        null,
        withBaseline,
      );

    it("a run that changes the repository carries the account's review model", async () => {
      const { service, workers } = setup({ reviewModel: 'deepseek' });

      await hand(service);

      expect(workers.create).toHaveBeenCalledWith(
        3,
        { sourceFileId: 99, model: 'sonnet', reviewModel: 'deepseek' },
        undefined,
        'urgent',
      );
    });

    it('no review model in the settings: the job is made as it always was', async () => {
      const { service, workers } = setup({ reviewModel: null });

      await hand(service);

      expect(workers.create.mock.calls[0][1]).not.toHaveProperty('reviewModel');
    });

    it('an analysis, which only reads the task, is not checked', async () => {
      const { service, workers } = setup({ reviewModel: 'deepseek' });

      await hand(service, false);

      expect(workers.create.mock.calls[0][1]).not.toHaveProperty('reviewModel');
    });

    it('a settings read that fails never stops the run', async () => {
      const { service, workers } = setup({ reviewModel: 'deepseek' });

      (
        service as unknown as {
          settings: { findOneBy: jest.Mock };
        }
      ).settings.findOneBy.mockRejectedValue(new Error('db down'));

      await hand(service);

      expect(workers.create).toHaveBeenCalledTimes(1);
      expect(workers.create.mock.calls[0][1]).not.toHaveProperty('reviewModel');
    });

    it("a job that is itself on the reviewer's model runs unchecked rather than failing", async () => {
      const { service, workers } = setup({ reviewModel: 'sonnet' });

      await hand(service);

      expect(workers.create.mock.calls[0][1]).not.toHaveProperty('reviewModel');
    });
  });

  it('snapshots the given branch head instead of the base branch', async () => {
    const { service, github, workers } = setup();

    const result = await service.handToWorker(
      3,
      'opus',
      task,
      'improve:7',
      'f.zip',
      { sha: 'head-sha', branch: 'improve/7' },
    );

    expect(github.getBranchSha).not.toHaveBeenCalled();
    expect(github.downloadZipball).toHaveBeenCalledWith('head-sha');
    expect(result.baseSha).toBe('head-sha');
    expect(workers.create).toHaveBeenCalledWith(
      3,
      {
        sourceFileId: 99,
        model: 'opus',
      },
      undefined,
      'urgent',
    );
  });
});

describe('ImproveHandoffService base and PR-head snapshot caches', () => {
  const head = { sha: 'head-sha', branch: 'improve/7' };

  it('keeps the base snapshot cached across a PR-head hand-off', async () => {
    const { service, github } = setup();

    await service.prepareSnapshot();
    await service.handToWorker(3, 'opus', task, 'improve:7', 'f.zip', head);
    await service.prepareSnapshot();

    expect(github.downloadZipball).toHaveBeenCalledTimes(2);
    expect(github.downloadZipball).toHaveBeenNthCalledWith(1, 'base-sha');
    expect(github.downloadZipball).toHaveBeenNthCalledWith(2, 'head-sha');
  });

  it('downloads one PR head once for consecutive hand-offs', async () => {
    const { service, github } = setup();

    await service.handToWorker(3, 'opus', task, 'improve:7', 'f.zip', head);
    await service.handToWorker(3, 'opus', task, 'improve:7', 'f.zip', head);

    expect(github.downloadZipball).toHaveBeenCalledTimes(1);
    expect(github.downloadZipball).toHaveBeenCalledWith('head-sha');
  });
});

describe('ImproveHandoffService snapshot filtering', () => {
  it('never inflates excluded or oversize entries', async () => {
    const { service, github } = setup();
    github.downloadZipball.mockResolvedValue(
      zipSync({
        'o-r-sha/a.ts': strToU8('one'),
        'o-r-sha/node_modules/x.js': strToU8('excluded'),
        'o-r-sha/big.txt': strToU8('x'.repeat(parcel.MAX_FILE_BYTES + 1)),
      }),
    );

    const { files, baseline } = await service.snapshotAt('sha-f');

    expect(files.map((f) => f.path)).toEqual(['a.ts']);
    expect(Object.keys(baseline)).toEqual(['a.ts']);
  });
});

describe('ImproveHandoffService snapshot download retry', () => {
  const zip = zipSync({ 'o-r-sha/a.ts': strToU8('one') });

  function retrySetup() {
    const ctx = setup();
    (ctx.service as unknown as { retryDelayMs: number }).retryDelayMs = 1;

    return ctx;
  }

  it('retries a timed-out download once and serves all concurrent callers', async () => {
    const { service, github } = retrySetup();
    const timeout = Object.assign(new Error('timed out'), {
      name: 'TimeoutError',
    });
    github.downloadZipball
      .mockRejectedValueOnce(timeout)
      .mockResolvedValue(zip);

    const [a, b] = await Promise.all([
      service.snapshotAt('s'),
      service.snapshotAt('s'),
    ]);

    expect(github.downloadZipball).toHaveBeenCalledTimes(2);
    expect(a.files).toHaveLength(1);
    expect(b).toBe(a);
  });

  it.each(['GitHub 404: Not Found', 'GitHub 401: Bad credentials'])(
    'does not retry %s',
    async (text) => {
      const { service, github } = retrySetup();
      github.downloadZipball.mockRejectedValue(new Error(text));

      await expect(service.snapshotAt('s')).rejects.toThrow(text);
      expect(github.downloadZipball).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects with the last error after two transient failures', async () => {
    const { service, github } = retrySetup();
    github.downloadZipball
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockRejectedValueOnce(new Error('GitHub 502: bad gateway'));

    await expect(service.snapshotAt('s')).rejects.toThrow('GitHub 502');
    expect(github.downloadZipball).toHaveBeenCalledTimes(2);
  });
});

describe('ImproveHandoffService.handToWorker — who asked (R10)', () => {
  it.each([
    ['manual', 'urgent'],
    ['chat', 'urgent'],
    ['schedule', 'deferrable'],
    ['ci', 'deferrable'],
    ['conflict', 'deferrable'],
  ])('a %s run is %s for the limit planner', async (trigger, urgency) => {
    const { service, workers } = setup();

    await service.handToWorker(
      3,
      'sonnet',
      { number: 7, title: 't', body: 'b' },
      'improve:7',
      'improve-7.subscription.zip',
      undefined,
      undefined,
      null,
      true,
      trigger,
    );

    expect(workers.create).toHaveBeenCalledWith(
      3,
      expect.anything(),
      undefined,
      urgency,
    );
  });
});
