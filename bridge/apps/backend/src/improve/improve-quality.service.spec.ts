import { ImproveQualityService } from './improve-quality.service';

const NOW = new Date('2026-11-27T12:00:00Z');
const iso = (hoursAgo: number) =>
  new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();

const run = (over: Record<string, unknown> = {}) => ({
  id: 1,
  kind: 'issue',
  trigger: 'manual',
  prNumber: 100,
  jobId: 11,
  model: 'haiku',
  routing: { tier: 2 },
  ...over,
});

function make(
  options: {
    runs?: object[];
    known?: object[];
    jobs?: object[];
    pull?: object;
    ci?: string;
    titles?: Array<{ number: number; title: string }>;
    configured?: boolean;
    origin?: object | null;
    outcome?: object | null;
  } = {},
) {
  const runs = {
    find: jest.fn().mockResolvedValue(options.runs ?? [run()]),
    findOne: jest.fn().mockResolvedValue(options.origin ?? null),
    createQueryBuilder: jest.fn(),
  };
  const upserts: object[] = [];
  const outcomes = {
    find: jest.fn().mockResolvedValue(options.known ?? []),
    findOne: jest.fn().mockResolvedValue(options.outcome ?? null),
    save: jest.fn(async (row: object) => row),
    upsert: jest.fn(async (row: object) => {
      upserts.push(row);
    }),
  };
  const jobs = {
    find: jest
      .fn()
      .mockResolvedValue(options.jobs ?? [{ id: 11, usage: { costUsd: 0.4 } }]),
  };
  const github = {
    isConfigured: jest.fn().mockReturnValue(options.configured ?? true),
    pullTimes: jest.fn().mockResolvedValue(
      options.pull ?? {
        open: false,
        merged: true,
        createdAt: iso(10),
        mergedAt: iso(9),
        closedAt: iso(9),
      },
    ),
    firstCommitSha: jest.fn().mockResolvedValue('abc'),
    ciState: jest.fn().mockResolvedValue(options.ci ?? 'success'),
    recentMergedTitles: jest.fn().mockResolvedValue(options.titles ?? []),
  };
  const service = new ImproveQualityService(
    runs as never,
    outcomes as never,
    jobs as never,
    github as never,
  );

  return { service, upserts, github, outcomes, runs, jobs };
}

describe('ImproveQualityService.sync — A9 escalation', () => {
  it('knows a pull request that came from a step up after a failed run, and counts what the failed run cost', async () => {
    const { service, upserts } = make({
      runs: [run({ id: 5, model: 'sonnet', jobId: 21, escalatedFromRunId: 4 })],
      origin: {
        id: 4,
        model: 'haiku',
        jobId: 20,
        kind: 'issue',
        prNumber: null,
      },
      jobs: [
        { id: 21, usage: { costUsd: 0.8 } },
        { id: 20, usage: { costUsd: 0.3 } },
      ],
    });

    await service.sync(1, NOW);

    expect(upserts[0]).toMatchObject({
      model: 'sonnet',
      escalatedFrom: 'haiku',
    });
    expect((upserts[0] as { costUsd: number }).costUsd).toBeCloseTo(1.1);
  });

  it('knows a step-up CI repair, and does not count it as one more automatic repair', async () => {
    const { service, upserts } = make({
      runs: [
        run({ id: 1, escalatedFromRunId: null }),
        run({
          id: 2,
          kind: 'repair',
          trigger: 'ci',
          jobId: 12,
          escalatedFromRunId: null,
        }),
        run({
          id: 3,
          kind: 'repair',
          trigger: 'ci',
          jobId: 13,
          escalatedFromRunId: null,
        }),
        run({
          id: 4,
          kind: 'repair',
          trigger: 'ci',
          jobId: 14,
          model: 'sonnet',
          escalatedFromRunId: 3,
        }),
      ],
      jobs: [
        { id: 11, usage: { costUsd: 0.1 } },
        { id: 12, usage: { costUsd: 0.1 } },
        { id: 13, usage: { costUsd: 0.1 } },
        { id: 14, usage: { costUsd: 0.5 } },
      ],
    });

    await service.sync(1, NOW);

    expect(upserts[0]).toMatchObject({
      model: 'haiku',
      ciRepairs: 2,
      escalatedFrom: 'haiku',
      runId: 1,
    });
    expect((upserts[0] as { costUsd: number }).costUsd).toBeCloseTo(0.8);
  });

  it('leaves escalatedFrom empty for work that never escalated', async () => {
    const { service, upserts } = make();

    await service.sync(1, NOW);

    expect(upserts[0]).toMatchObject({ escalatedFrom: null });
  });
});

describe('ImproveQualityService.sync', () => {
  it('records a merged pull request with its first CI, cost, model and tier', async () => {
    const { service, upserts } = make();

    await expect(service.sync(1, NOW)).resolves.toEqual({
      checked: 1,
      remaining: 0,
    });
    expect(upserts[0]).toMatchObject({
      userId: 1,
      prNumber: 100,
      runId: 1,
      model: 'haiku',
      tier: 2,
      state: 'merged',
      firstCi: 'success',
      ciRepairs: 0,
      costUsd: 0.4,
      reverted: false,
    });
  });

  it('counts CI repairs and adds up the cost of every run of the pull request', async () => {
    const { service, upserts } = make({
      runs: [
        run(),
        run({ id: 2, kind: 'repair', trigger: 'ci', jobId: 12 }),
        run({ id: 3, kind: 'repair', trigger: 'chat', jobId: 13 }),
      ],
      jobs: [
        { id: 11, usage: { costUsd: 0.4 } },
        { id: 12, usage: { costUsd: 0.1 } },
        { id: 13, usage: null },
      ],
    });

    await service.sync(1, NOW);

    expect(upserts[0]).toMatchObject({ ciRepairs: 1, runId: 1 });
    expect((upserts[0] as { costUsd: number }).costUsd).toBeCloseTo(0.5);
  });

  it('has no cost when no run reported one', async () => {
    const { service, upserts } = make({ jobs: [{ id: 11, usage: null }] });

    await service.sync(1, NOW);

    expect((upserts[0] as { costUsd: number | null }).costUsd).toBeNull();
  });

  it('does not call a running CI a failure: the first result stays unknown until it finishes', async () => {
    const { service, upserts } = make({
      ci: 'pending',
      pull: {
        open: true,
        merged: false,
        createdAt: iso(1),
        mergedAt: null,
        closedAt: null,
      },
    });

    await service.sync(1, NOW);

    expect(upserts[0]).toMatchObject({ state: 'open', firstCi: null });
  });

  it('keeps a first-CI result it already has instead of asking again (later commits would change the answer)', async () => {
    const { service, github, upserts } = make({
      known: [
        {
          prNumber: 100,
          state: 'open',
          firstCi: 'failure',
          mergedAt: null,
          checkedAt: new Date(NOW.getTime() - 60_000),
        },
      ],
      pull: {
        open: true,
        merged: false,
        createdAt: iso(1),
        mergedAt: null,
        closedAt: null,
      },
    });

    await service.sync(1, NOW);

    expect(github.firstCommitSha).not.toHaveBeenCalled();
    expect(upserts[0]).toMatchObject({ firstCi: 'failure' });
  });

  it('marks a pull request that a later one reverted', async () => {
    const { service, upserts } = make({
      titles: [{ number: 150, title: 'Revert "improve: x (#100)"' }],
    });

    await service.sync(1, NOW);

    expect(upserts[0]).toMatchObject({ reverted: true });
  });

  it('maps an unmerged closed pull request to closed', async () => {
    const { service, upserts } = make({
      pull: {
        open: false,
        merged: false,
        createdAt: iso(5),
        mergedAt: null,
        closedAt: iso(4),
      },
    });

    await service.sync(1, NOW);

    expect(upserts[0]).toMatchObject({ state: 'closed', mergedAt: null });
  });

  it('leaves a settled pull request alone', async () => {
    const { service, github, upserts } = make({
      known: [
        {
          prNumber: 100,
          state: 'closed',
          firstCi: 'failure',
          mergedAt: null,
          checkedAt: new Date(0),
        },
      ],
    });

    await expect(service.sync(1, NOW)).resolves.toEqual({
      checked: 0,
      remaining: 0,
    });
    expect(github.pullTimes).not.toHaveBeenCalled();
    expect(upserts).toEqual([]);
  });

  it('skips a pull request GitHub cannot read and goes on with the rest', async () => {
    const { service, github, upserts } = make({
      runs: [run(), run({ id: 2, prNumber: 101 })],
    });

    github.pullTimes.mockRejectedValueOnce(new Error('rate limit'));

    await expect(service.sync(1, NOW)).resolves.toEqual({
      checked: 1,
      remaining: 0,
    });
    expect(upserts).toHaveLength(1);
  });

  it('does nothing without GitHub configured', async () => {
    const { service, github } = make({ configured: false });

    await expect(service.sync(1, NOW)).resolves.toEqual({
      checked: 0,
      remaining: 0,
    });
    expect(github.pullTimes).not.toHaveBeenCalled();
  });
});

describe('ImproveQualityService — A10 work time and model cards', () => {
  it('records how long the agent worked: the jobs’ own clock, the cheap attempt a step up came after included', async () => {
    const { service, upserts } = make({
      runs: [run({ id: 5, model: 'sonnet', jobId: 21, escalatedFromRunId: 4 })],
      origin: {
        id: 4,
        model: 'haiku',
        jobId: 20,
        kind: 'issue',
        prNumber: null,
      },
      jobs: [
        {
          id: 21,
          usage: { costUsd: 0.8 },
          startedAt: new Date('2026-12-01T10:00:00Z'),
          finishedAt: new Date('2026-12-01T10:10:00Z'),
        },
        {
          id: 20,
          usage: { costUsd: 0.3 },
          startedAt: new Date('2026-12-01T09:00:00Z'),
          finishedAt: new Date('2026-12-01T09:05:00Z'),
        },
      ],
    });

    await service.sync(1, NOW);

    expect((upserts[0] as { workSeconds: number }).workSeconds).toBe(900);
  });

  it('records nothing when no job has a finish time', async () => {
    const { service, upserts } = make({
      jobs: [{ id: 11, usage: { costUsd: 0.4 } }],
    });

    await service.sync(1, NOW);

    expect(
      (upserts[0] as { workSeconds: number | null }).workSeconds,
    ).toBeNull();
  });

  it('builds the cards and the advice from the stored outcomes and the router table it is given', async () => {
    const { service, outcomes } = make();
    const merged = (n: number) => ({
      prNumber: n,
      model: 'haiku',
      tier: 2,
      state: 'merged',
      firstCi: 'success',
      ciRepairs: 0,
      costUsd: 0.2,
      openedAt: new Date(),
      mergedAt: new Date(),
      reverted: false,
      escalatedFrom: null,
      workSeconds: 300,
    });

    outcomes.find.mockResolvedValue([1, 2, 3, 4, 5, 6].map(merged));

    const cards = await service.modelCards(1, 90, {
      1: 'haiku',
      2: 'haiku',
      3: 'haiku',
      4: 'opus',
    });

    expect(cards.cells).toEqual([
      expect.objectContaining({
        model: 'haiku',
        tier: 2,
        merged: 6,
        medianWorkMinutes: 5,
        verdict: 'solid',
      }),
    ]);
    expect(cards.advice.find((a) => a.tier === 2)?.status).toBe('keep');
  });
});

describe('ImproveQualityService — A5 proposals and close reasons', () => {
  const analysis = (items: object[]) => ({
    result: JSON.stringify({ categories: [], autoCreate: false, items }),
  });

  it('counts what the owner did with the proposals of the analysis runs, by direction', async () => {
    const { service, runs, outcomes } = make();

    runs.find.mockResolvedValueOnce([
      analysis([
        { category: 'security', title: 'a', issueNumber: 7 },
        {
          category: 'security',
          title: 'b',
          declined: { reason: 'too-small', at: 'x' },
        },
        { category: 'tests', title: 'c' },
      ]),
      { result: 'not json' },
    ]);
    outcomes.find.mockResolvedValueOnce([]);

    const view = await service.proposals(1, 28);

    expect(view.days).toBe(28);
    expect(view.proposals).toMatchObject({
      made: 3,
      accepted: 1,
      declined: 1,
      pending: 1,
    });
    expect(view.proposals.byCategory.map((entry) => entry.category)).toEqual([
      'security',
      'tests',
    ]);
    expect(view.closed).toMatchObject({ total: 0, withReason: 0 });
  });

  it('lists the pull requests closed without a merge with the title of the issue they came from, and the reason when one was given', async () => {
    const { service, runs, outcomes } = make();
    const closed = (
      prNumber: number,
      runId: number,
      closeReason: string | null,
    ) => ({
      prNumber,
      runId,
      state: 'closed',
      closeReason,
      closedAt: new Date('2026-11-20T10:00:00Z'),
    });

    runs.find
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 5, issueTitle: 'Cache the list' }]);
    outcomes.find.mockResolvedValueOnce([
      closed(101, 5, 'wrong'),
      closed(102, 6, null),
    ]);

    const view = await service.proposals(1, 90);

    expect(view.closed.total).toBe(2);
    expect(view.closed.byReason.wrong).toBe(1);
    // the same day: the higher number (the newer pull request) first
    expect(
      view.closed.recent.map((entry) => [
        entry.prNumber,
        entry.title,
        entry.reason,
      ]),
    ).toEqual([
      [102, 'PR #102', null],
      [101, 'Cache the list', 'wrong'],
    ]);
  });

  it('keeps a closed pull request whose date was never recorded in the count (the query asks for both)', async () => {
    const { service, runs, outcomes } = make();

    runs.find.mockResolvedValueOnce([]);
    outcomes.find.mockResolvedValueOnce([]);
    await service.proposals(1, 30);

    const where = outcomes.find.mock.calls.at(-1)?.[0].where as Array<
      Record<string, unknown>
    >;

    expect(where).toHaveLength(2);
    expect(
      where.every((clause) => clause.state === 'closed' && clause.userId === 1),
    ).toBe(true);
  });

  it('says why a closed pull request was closed, and takes it back', async () => {
    const { service, outcomes, runs } = make({
      outcome: {
        prNumber: 101,
        runId: 5,
        state: 'closed',
        closeReason: null,
        closedAt: new Date('2026-11-20T10:00:00Z'),
      },
    });

    runs.findOne.mockResolvedValue({ id: 5, issueTitle: 'Cache the list' });

    const set = await service.setCloseReason(1, 101, 'duplicate');

    expect(outcomes.save).toHaveBeenCalledWith(
      expect.objectContaining({ prNumber: 101, closeReason: 'duplicate' }),
    );
    expect(set).toEqual({
      prNumber: 101,
      title: 'Cache the list',
      closedAt: '2026-11-20T10:00:00.000Z',
      reason: 'duplicate',
    });

    const cleared = await service.setCloseReason(1, 101, null);

    expect(cleared.reason).toBeNull();
    expect(outcomes.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ closeReason: null }),
    );
  });

  it('only a closed pull request has a reason to give, and an unknown one is not found', async () => {
    const merged = make({
      outcome: { prNumber: 101, runId: 5, state: 'merged', closeReason: null },
    });

    await expect(
      merged.service.setCloseReason(1, 101, 'wrong'),
    ).rejects.toThrow(/только у закрытого/);
    expect(merged.outcomes.save).not.toHaveBeenCalled();

    const missing = make({ outcome: null });

    await expect(
      missing.service.setCloseReason(1, 999, 'wrong'),
    ).rejects.toThrow('Pull request not found');
  });
});

describe('ImproveQualityService — failures', () => {
  it('reads the runs of the period and sorts the failed ones by cause', async () => {
    const { service, runs } = make();

    runs.find.mockResolvedValueOnce([
      {
        id: 1,
        kind: 'issue',
        issueNumber: 5,
        model: 'sonnet',
        status: 'failed',
        error: 'Проверка перед PR не прошла',
        createdAt: new Date(),
      },
      {
        id: 2,
        kind: 'issue',
        issueNumber: 6,
        model: 'sonnet',
        status: 'pr_open',
        error: null,
        createdAt: new Date(),
      },
    ]);

    const view = await service.failures(1, 30);

    expect(view).toMatchObject({ days: 30, runs: 2, failed: 1 });
    expect(view.categories[0].category).toBe('check');
    expect(runs.find.mock.calls[0][0].where.userId).toBe(1);
  });
});

describe('ImproveQualityService — cost', () => {
  it('takes the cost of each run from its worker job and sums them up', async () => {
    const { service, runs, jobs } = make();

    runs.find.mockResolvedValueOnce([
      {
        id: 1,
        kind: 'issue',
        issueNumber: 5,
        model: 'sonnet',
        status: 'pr_open',
        error: null,
        jobId: 11,
        createdAt: new Date(),
      },
      {
        id: 2,
        kind: 'issue',
        issueNumber: 6,
        model: 'sonnet',
        status: 'failed',
        error: 'usage limit reached',
        jobId: 12,
        createdAt: new Date(),
      },
      {
        id: 3,
        kind: 'issue',
        issueNumber: 7,
        model: 'qwen',
        status: 'pr_open',
        error: null,
        jobId: null,
        createdAt: new Date(),
      },
    ]);
    jobs.find.mockResolvedValueOnce([
      { id: 11, usage: { costUsd: 0.5 } },
      { id: 12, usage: { costUsd: 0.25 } },
    ]);

    const view = await service.cost(1, 30);

    expect(view).toMatchObject({
      days: 30,
      runs: 3,
      priced: 2,
      totalUsd: 0.75,
      wastedUsd: 0.25,
    });
    expect(view.wastedByCause[0].category).toBe('limit');
    expect(runs.find.mock.calls[0][0].where.userId).toBe(1);
    expect(jobs.find.mock.calls[0][0].where.id._value).toEqual([11, 12]);
  });

  it('does not ask for jobs when no run has one', async () => {
    const { service, runs, jobs } = make();

    runs.find.mockResolvedValueOnce([
      {
        id: 1,
        kind: 'issue',
        issueNumber: 5,
        model: 'qwen',
        status: 'pr_open',
        error: null,
        jobId: null,
        createdAt: new Date(),
      },
    ]);

    await expect(service.cost(1, 30)).resolves.toMatchObject({
      runs: 1,
      priced: 0,
      totalUsd: 0,
    });
    expect(jobs.find).not.toHaveBeenCalled();
  });
});
