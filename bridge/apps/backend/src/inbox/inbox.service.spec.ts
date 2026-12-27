import { InboxSources } from './inbox-sources';
import { InboxService } from './inbox.service';

const NOW = new Date('2026-10-30T12:00:00Z');

function setup(
  over: {
    runs?: Array<Record<string, unknown>>;
    githubReady?: boolean;
    getPull?: jest.Mock;
    cards?: unknown;
    failed?: Array<Record<string, unknown>>;
    succeeded?: Array<Record<string, unknown>>;
    active?: Array<Record<string, unknown>>;
    workers?: Array<Record<string, unknown>>;
  } = {},
) {
  const runs = { find: jest.fn().mockResolvedValue(over.runs ?? []) };
  const jobs = {
    find: jest.fn(async (query: { where: { status: unknown } }) => {
      if (query.where.status === 'failed') return over.failed ?? [];
      if (query.where.status === 'succeeded') return over.succeeded ?? [];
      return over.active ?? [];
    }),
  };
  const workers = { find: jest.fn().mockResolvedValue(over.workers ?? []) };
  const questions = {
    listCards: jest.fn().mockResolvedValue(over.cards ?? []),
  };
  const boards = { list: jest.fn().mockResolvedValue([]) };
  const github = {
    isReady: jest.fn().mockReturnValue(over.githubReady ?? true),
    getPull:
      over.getPull ??
      jest
        .fn()
        .mockResolvedValue({ state: 'open', merged: false, headSha: 'h' }),
    ciState: jest.fn().mockResolvedValue('success'),
  };
  const service = new InboxService(
    runs as never,
    jobs as never,
    workers as never,
    questions as never,
    boards as never,
    github as never,
  );

  return { service, runs, jobs, workers, questions, boards, github };
}

const run = (prNumber: number) => ({
  id: prNumber,
  prNumber,
  prUrl: `https://gh/pr/${prNumber}`,
  issueTitle: `Task ${prNumber}`,
  finishedAt: new Date('2026-10-30T10:00:00Z'),
  createdAt: new Date('2026-10-30T09:00:00Z'),
});

describe('InboxService', () => {
  it('lists an open PR with its CI state, and drops one that was merged meanwhile', async () => {
    const getPull = jest
      .fn()
      .mockResolvedValueOnce({ state: 'open', merged: false, headSha: 'a' })
      .mockResolvedValueOnce({ state: 'closed', merged: true, headSha: 'b' });
    const { service } = setup({ runs: [run(1), run(2)], getPull });

    const items = await service.list(7, NOW);

    expect(items.map((item) => [item.id, item.kind])).toEqual([
      ['pr:1', 'pr_ready'],
    ]);
  });

  it('asks GitHub once a minute per PR', async () => {
    const { service, github } = setup({ runs: [run(1)] });

    await service.list(7, NOW);
    await service.list(7, new Date(NOW.getTime() + 30_000));
    await service.list(7, new Date(NOW.getTime() + 61_000));

    expect(github.getPull).toHaveBeenCalledTimes(2);
  });

  it('still lists the PR, with an unknown state, when GitHub is not configured or fails', async () => {
    const off = setup({ runs: [run(1)], githubReady: false });
    const broken = setup({
      runs: [run(1)],
      getPull: jest.fn().mockRejectedValue(new Error('GitHub 502')),
    });

    expect((await off.service.list(7, NOW))[0].title).toContain(
      'статус неизвестен',
    );
    expect((await broken.service.list(7, NOW))[0].title).toContain(
      'статус неизвестен',
    );
  });

  it('keeps the other sources when one of them fails', async () => {
    const { service, questions } = setup({
      cards: [
        {
          openCount: 2,
          questions: [
            { resolved: false, createdAt: new Date('2026-10-29T00:00:00Z') },
            { resolved: false, createdAt: new Date('2026-10-30T00:00:00Z') },
          ],
        },
      ],
      runs: [run(1)],
    });
    questions.listCards.mockResolvedValueOnce(
      (await questions.listCards()) as never,
    );
    const failing = setup({ runs: [run(1)] });
    failing.questions.listCards.mockRejectedValue(new Error('db'));

    const items = await failing.service.list(7, NOW);

    expect(items.map((item) => item.kind)).toEqual([
      'pr_ready',
      'source_unavailable',
    ]);
    expect(items.at(-1)?.title).toBe('Не удалось проверить: вопросы');
    expect(
      (await service.list(7, NOW)).find((item) => item.kind === 'questions')
        ?.since,
    ).toBe('2026-10-29T00:00:00.000Z');
  });

  it('does not report a failed job that a later success of the same task recovered', async () => {
    const at = (h: number) => new Date(`2026-10-30T0${h}:00:00Z`);
    const { service } = setup({
      failed: [
        {
          id: 1,
          taskKey: 'a',
          model: 'sonnet',
          errorMessage: 'x',
          updatedAt: at(2),
        },
        {
          id: 2,
          taskKey: 'b',
          model: 'sonnet',
          errorMessage: 'y',
          updatedAt: at(3),
        },
      ],
      succeeded: [{ id: 9, taskKey: 'a', updatedAt: at(4) }],
    });

    const [item] = await service.list(7, NOW);

    expect(item.kind).toBe('jobs_failed');
    expect(item.title).toBe('Упавших запусков за сутки: 1');
    expect(item.detail).toContain('#2 b');
  });

  it('does not report a failed job while a later run of the same task is active, but does for an earlier one', async () => {
    const at = (h: number) => new Date(`2026-10-30T0${h}:00:00Z`);
    const failedJob = (id: number, taskKey: string) => ({
      id,
      taskKey,
      model: 'sonnet',
      errorMessage: 'x',
      createdAt: at(1),
      updatedAt: at(2),
    });
    const { service } = setup({
      failed: [failedJob(1, 'a'), failedJob(2, 'b'), failedJob(3, 'c')],
      active: [
        { id: 9, taskKey: 'a', createdAt: at(3) },
        { id: 8, taskKey: 'b', createdAt: new Date('2026-10-30T00:30:00Z') },
      ],
    });

    const [item] = await service.list(7, NOW);

    expect(item.title).toBe('Упавших запусков за сутки: 2');
    expect(item.detail).toContain('#2 b');
    expect(item.detail).toContain('#3 c');
    expect(item.detail).not.toContain('#1 a');
  });

  it('ignores a limit whose window already reset, and counts a live one', async () => {
    const future = Math.floor(NOW.getTime() / 1000) + 3600;
    const past = Math.floor(NOW.getTime() / 1000) - 3600;
    const base = { enabled: true, lastSeenAt: NOW, claudeCredentialId: null };
    const { service } = setup({
      workers: [
        {
          ...base,
          name: 'reset',
          claudeLimits: {
            status: 'rejected',
            windows: { five_hour: { utilization: 1, resetsAt: past } },
          },
        },
        {
          ...base,
          name: 'live',
          claudeLimits: {
            status: 'allowed',
            windows: { five_hour: { utilization: 0.9, resetsAt: future } },
          },
        },
      ],
    });

    const items = await service.list(7, NOW);

    expect(items.map((item) => item.id)).toEqual(['limit:live']);
  });

  it('selects only the columns it shows, not logs, encrypted context or the analysis result', async () => {
    const { service, runs, jobs } = setup({ runs: [run(1)] });

    await service.list(7, NOW);

    const runSelect = (runs.find.mock.calls[0][0] as { select: object }).select;
    const failedQuery = jobs.find.mock.calls.find(
      ([query]) => query.where.status === 'failed',
    )?.[0] as unknown as { select: object };

    expect(Object.keys(runSelect).sort()).toEqual(
      [
        'id',
        'prNumber',
        'issueTitle',
        'prUrl',
        'finishedAt',
        'createdAt',
      ].sort(),
    );
    expect(runSelect).not.toHaveProperty('result');
    expect(Object.keys(failedQuery.select).sort()).toEqual(
      [
        'id',
        'taskKey',
        'model',
        'errorMessage',
        'updatedAt',
        'createdAt',
      ].sort(),
    );
    for (const column of ['logs', 'contextText', 'historyText']) {
      expect(failedQuery.select).not.toHaveProperty(column);
    }
  });
});

describe('InboxService, when GitHub is slow or down', () => {
  afterEach(() => jest.useRealTimers());

  it('returns the other sources after the deadline when GitHub hangs, with the PR as unknown', async () => {
    jest.useFakeTimers();
    const { service } = setup({
      runs: [run(1)],
      getPull: jest.fn(() => new Promise(() => undefined)),
      failed: [
        {
          id: 3,
          taskKey: 'c',
          model: 'sonnet',
          errorMessage: 'x',
          updatedAt: new Date('2026-10-30T11:00:00Z'),
        },
      ],
    });
    let items: Awaited<ReturnType<typeof service.list>> | undefined;

    void service.list(7, NOW).then((result) => (items = result));
    await jest.advanceTimersByTimeAsync(2_999);
    expect(items).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);

    expect(items?.map((item) => item.kind)).toEqual(
      expect.arrayContaining(['pr_waiting', 'jobs_failed']),
    );
    expect(items?.find((item) => item.kind === 'pr_waiting')?.title).toContain(
      'статус неизвестен',
    );
  });

  it('does not ask again within 15 s after a timeout, and lets a late answer fill the cache', async () => {
    jest.useFakeTimers();
    let answer: (pull: unknown) => void = () => undefined;
    const getPull = jest.fn(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const { service, github } = setup({ runs: [run(1)], getPull });

    const first = service.list(7, NOW);
    await jest.advanceTimersByTimeAsync(3_000);
    await first;
    await service.list(7, new Date(NOW.getTime() + 10_000));
    expect(getPull).toHaveBeenCalledTimes(1);

    answer({ state: 'open', merged: false, headSha: 'h' });
    await jest.advanceTimersByTimeAsync(0);
    const items = await service.list(7, new Date(NOW.getTime() + 20_000));

    expect(getPull).toHaveBeenCalledTimes(1);
    expect(github.ciState).toHaveBeenCalledTimes(1);
    expect(items[0].title).not.toContain('статус неизвестен');
  });

  it('asks a failing GitHub once per 15 s, not on every poll', async () => {
    const getPull = jest.fn().mockRejectedValue(new Error('GitHub 502'));
    const { service } = setup({ runs: [run(1)], getPull });

    await service.list(7, NOW);
    await service.list(7, new Date(NOW.getTime() + 14_000));
    expect(getPull).toHaveBeenCalledTimes(1);

    await service.list(7, new Date(NOW.getTime() + 16_000));
    expect(getPull).toHaveBeenCalledTimes(2);
  });

  describe('unpulled results', () => {
    const resultJob = (id: number, resultFileId: number, taskKey = '9:1') => ({
      id,
      taskKey,
      model: 'sonnet',
      resultFileId,
      finishedAt: new Date('2026-10-30T09:00:00Z'),
    });

    function withFiles(jobRows: unknown[], fileIds: number[]) {
      const base = setup({ succeeded: jobRows as never });
      const files = {
        find: jest.fn().mockResolvedValue(fileIds.map((id) => ({ id }))),
      };
      const service = new InboxService(
        {} as never,
        base.jobs as never,
        base.workers as never,
        base.questions as never,
        base.boards as never,
        base.github as never,
        undefined,
        files as never,
      );

      return { service, files, jobs: base.jobs };
    }

    it('lists a result whose file is still in Storage, only for GitLab-issue keys', async () => {
      const { service, jobs } = withFiles(
        [resultJob(1, 10), resultJob(2, 11, 'file:5')],
        [10, 11],
      );
      const found = await service.unpulledResults(7, NOW);

      expect(found.map((r) => r.id)).toEqual([1]);

      const query = jobs.find.mock.calls[0][0] as {
        where: { status: string; finishedAt: unknown };
        take: number;
      };

      expect(query.where.status).toBe('succeeded');
      expect(query.where.finishedAt).toBeDefined();
      expect(query.take).toBe(20);
    });

    it('drops a result whose file was downloaded (row gone)', async () => {
      const { service } = withFiles([resultJob(1, 10)], []);

      expect(await service.unpulledResults(7, NOW)).toEqual([]);
    });

    it('reports a failing source as unavailable instead of failing the list', async () => {
      const { service, files } = withFiles([resultJob(1, 10)], [10]);

      files.find.mockRejectedValue(new Error('db down'));

      const items = await service.list(7, NOW);

      expect(items.map((i) => i.kind)).toEqual(['source_unavailable']);
      expect(items[0].title).toContain('результаты');
    });
  });
});

describe('InboxService, stale-while-revalidate', () => {
  afterEach(() => jest.useRealTimers());

  const later = (ms: number) => new Date(NOW.getTime() + ms);

  // Fills the cache with a successful lookup, then makes getPull hang.
  async function withExpiredEntry() {
    const getPull = jest
      .fn()
      .mockResolvedValueOnce({ state: 'open', merged: false, headSha: 'h' });
    const ctx = setup({ runs: [run(1)], getPull });

    await ctx.service.list(7, NOW);

    return { ...ctx, getPull };
  }

  it('answers from an expired entry without awaiting the refresh', async () => {
    const { service, getPull, github } = await withExpiredEntry();

    getPull.mockImplementation(() => new Promise(() => undefined));
    const items = await service.list(7, later(61_000));

    expect(getPull).toHaveBeenCalledTimes(2);
    expect(github.ciState).toHaveBeenCalledTimes(1);
    expect(items.find((item) => item.kind === 'pr_ready')).toBeDefined();
  });

  it('runs one lookup for two concurrent polls on an expired entry', async () => {
    const { service, getPull } = await withExpiredEntry();

    getPull.mockImplementation(() => new Promise(() => undefined));
    await Promise.all([
      service.list(7, later(61_000)),
      service.list(7, later(62_000)),
    ]);

    expect(getPull).toHaveBeenCalledTimes(2);
  });

  it('drops a PR the background refresh found closed on the next list', async () => {
    const { service, getPull } = await withExpiredEntry();

    getPull.mockResolvedValue({ state: 'closed', merged: true, headSha: 'h' });
    const first = await service.list(7, later(61_000));

    expect(first.some((item) => item.id === 'pr:1')).toBe(true);
    await new Promise((resolve) => setImmediate(resolve));

    const second = await service.list(7, later(62_000));

    expect(second.some((item) => item.id === 'pr:1')).toBe(false);
  });

  it('still applies the 3 s deadline when there is no cache entry', async () => {
    jest.useFakeTimers();
    const { service } = setup({
      runs: [run(1)],
      getPull: jest.fn(() => new Promise(() => undefined)),
    });
    let items: Awaited<ReturnType<typeof service.list>> | undefined;

    void service.list(7, NOW).then((result) => (items = result));
    await jest.advanceTimersByTimeAsync(2_999);
    expect(items).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);

    expect(items).toBeDefined();
  });

  it('waits for the lookup again when the entry is older than 10 minutes', async () => {
    jest.useFakeTimers();
    const { service, getPull } = await withExpiredEntry();

    getPull.mockImplementation(() => new Promise(() => undefined));
    let items: Awaited<ReturnType<typeof service.list>> | undefined;

    void service.list(7, later(11 * 60_000)).then((result) => (items = result));
    await jest.advanceTimersByTimeAsync(2_999);
    expect(items).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);

    expect(items).toBeDefined();
  });
});

describe('InboxService, items other modules registered', () => {
  const withRegistry = (register: (sources: InboxSources) => void) => {
    const base = setup();
    const registry = new InboxSources();

    register(registry);

    const service = new InboxService(
      base.runs as never,
      base.jobs as never,
      base.workers as never,
      base.questions as never,
      base.boards as never,
      base.github as never,
      undefined,
      undefined,
      registry,
    );

    return { service };
  };

  it('adds a registered source’s items with kind «module» and ids prefixed by the source, sorted with the rest', async () => {
    const { service } = withRegistry((r) =>
      r.register({
        name: 'income',
        items: async () => [
          {
            id: 'ideas',
            severity: 'low',
            title: 'Доход: 2 новые идеи ждут 👍/👎',
            link: '/income?tab=ideas',
          },
          {
            id: 'sources',
            severity: 'medium',
            title: 'Доход: не читаются источники — NGI',
            link: '/income?tab=grants',
          },
        ],
      }),
    );
    const items = await service.list(7, NOW);
    const mine = items.filter((i) => i.kind === 'module');

    expect(mine.map((i) => i.id)).toEqual(['income:sources', 'income:ideas']);
    expect(items.indexOf(mine[0])).toBeLessThan(items.indexOf(mine[1]));
  });

  it('a source that throws costs only its own items and is named as not checked', async () => {
    const { service } = withRegistry((r) => {
      r.register({
        name: 'broken',
        items: async () => {
          throw new Error('db down');
        },
      });
      r.register({
        name: 'income',
        items: async () => [
          { id: 'x', severity: 'low', title: 't', link: '/' },
        ],
      });
    });
    const items = await service.list(7, NOW);

    expect(items.some((i) => i.id === 'income:x')).toBe(true);
    expect(items.find((i) => i.kind === 'source_unavailable')?.title).toContain(
      'broken',
    );
  });

  it('registers a source once', () => {
    const registry = new InboxSources();
    const source = { name: 'income', items: async () => [] };

    registry.register(source);
    registry.register(source);

    expect(registry.list()).toHaveLength(1);
  });
});
