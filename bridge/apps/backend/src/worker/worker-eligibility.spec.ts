import { JobModel } from './entities/job.entity';
import {
  claimCapabilityChatSql,
  claimCustomChatSql,
  claimEligibilitySql,
  whyWorkerCannotRun,
  workerHasCapability,
  workerSupportsCapabilityChat,
  workerSupportsCodex,
  workerSupportsCustom,
} from './worker-eligibility';

const worker = (over: Record<string, unknown> = {}) =>
  ({
    name: 'w1',
    enabled: true,
    models: null,
    capabilities: null,
    ...over,
  }) as never;

describe('whyWorkerCannotRun', () => {
  it('rejects a paused worker', () => {
    expect(
      whyWorkerCannotRun(worker({ enabled: false }), {
        model: JobModel.Sonnet,
      }),
    ).toBe('Worker "w1" is paused');
  });

  it('rejects a «chat only» worker (jobs switched off), and a worker from before the setting is not affected', () => {
    expect(
      whyWorkerCannotRun(worker({ jobsEnabled: false }), {
        model: JobModel.Sonnet,
      }),
    ).toBe(
      'Worker "w1" takes chat only — jobs are switched off on the Worker page',
    );
    expect(
      whyWorkerCannotRun(worker({ jobsEnabled: true }), {
        model: JobModel.Sonnet,
      }),
    ).toBeNull();
    expect(
      workerHasCapability(
        worker({ capabilities: ['fusion'], jobsEnabled: false }),
        'fusion',
      ),
    ).toBe(false);
    expect(
      workerHasCapability(worker({ capabilities: ['fusion'] }), 'fusion'),
    ).toBe(true);
  });

  it('rejects a model not in models', () => {
    expect(
      whyWorkerCannotRun(worker({ models: [JobModel.Haiku] }), {
        model: JobModel.Sonnet,
      }),
    ).toBe('Worker "w1" is not set up to run sonnet');
  });

  it('allows any model when models is null', () => {
    expect(whyWorkerCannotRun(worker(), { model: JobModel.Sonnet })).toBeNull();
  });

  it('rejects a missing capability', () => {
    expect(
      whyWorkerCannotRun(worker(), {
        model: JobModel.Sonnet,
        requiredCapability: 'fusion',
      }),
    ).toBe('Worker "w1" does not have fusion');
  });

  it('accepts a present capability', () => {
    expect(
      whyWorkerCannotRun(worker({ capabilities: ['fusion'] }), {
        model: JobModel.Sonnet,
        requiredCapability: 'fusion',
      }),
    ).toBeNull();
  });
});

describe('workerHasCapability', () => {
  it('needs an enabled worker with the capability', () => {
    expect(
      workerHasCapability(worker({ capabilities: ['fusion'] }), 'fusion'),
    ).toBe(true);
    expect(
      workerHasCapability(
        worker({ capabilities: ['fusion'], enabled: false }),
        'fusion',
      ),
    ).toBe(false);
    expect(workerHasCapability(worker(), 'fusion')).toBe(false);
  });
});

describe('claimEligibilitySql', () => {
  it('restricts a legacy worker to unpinned, capability-free jobs', () => {
    const params: unknown[] = [];

    expect(claimEligibilitySql(null, params)).toBe(
      ` AND "targetWorkerId" IS NULL AND "requiredCapability" IS NULL AND model::text NOT IN ('custom', 'codex', 'gpt')`,
    );
    expect(params).toEqual([]);
  });

  it('filters by models and capabilities', () => {
    const params: unknown[] = [1, 2, 3, 4, 5];
    const sql = claimEligibilitySql(
      worker({ models: [JobModel.Haiku], capabilities: ['fusion'] }),
      params,
    );

    expect(sql).toContain('model::text = ANY($6::text[])');
    expect(sql).toContain('"requiredCapability" = ANY($7::text[])');
    expect(params.slice(5)).toEqual([['haiku'], ['fusion']]);
  });

  it('keeps an automatic retry off the worker that failed it, for a while only (R4)', () => {
    const sql = claimEligibilitySql(worker(), [1, 2, 3, 4, 5]);

    expect(sql).toContain(
      `("avoidWorkerId" IS NULL OR "avoidWorkerId" <> $5 OR "createdAt" < now() - interval '10 minutes')`,
    );
    // A legacy worker has no id to avoid.
    expect(claimEligibilitySql(null, [])).not.toContain('avoidWorkerId');
  });

  it('does not offer a capability the worker reports as unavailable', () => {
    const params: unknown[] = [1, 2, 3, 4, 5];

    claimEligibilitySql(worker({ capabilities: ['fusion'] }), params, [
      'fusion',
    ]);

    expect(params.slice(5)).toEqual([[]]);
  });

  it('skips the model filter when models is null', () => {
    const params: unknown[] = [1, 2, 3, 4, 5];
    const sql = claimEligibilitySql(worker(), params);

    expect(sql).not.toContain('model::text = ANY');
    expect(sql).toContain('"requiredCapability" = ANY($6::text[])');
    expect(params.slice(5)).toEqual([[]]);
  });
});

describe('custom models', () => {
  const custom = { model: JobModel.Custom };

  it('workerSupportsCustom compares versions numerically and refuses unknown ones', () => {
    expect(workerSupportsCustom('0.2.0')).toBe(true);
    expect(workerSupportsCustom('0.10.1')).toBe(true);
    expect(workerSupportsCustom('1.0.0')).toBe(true);
    expect(workerSupportsCustom('0.1.9')).toBe(false);
    expect(workerSupportsCustom('unknown')).toBe(false);
    expect(workerSupportsCustom(null)).toBe(false);
  });

  it("whyWorkerCannotRun refuses an old worker and a worker outside the key's list", () => {
    expect(whyWorkerCannotRun(worker({ version: '0.1.0' }), custom)).toMatch(
      /old version \(0\.1\.0\)/,
    );
    expect(
      whyWorkerCannotRun(worker({ version: '0.2.0', id: 3 }), {
        ...custom,
        allowedWorkerIds: [1, 2],
      }),
    ).toMatch(/not allowed on worker "w1"/);
    expect(
      whyWorkerCannotRun(worker({ version: '0.2.0', id: 2 }), {
        ...custom,
        allowedWorkerIds: [1, 2],
      }),
    ).toBeNull();
    expect(
      whyWorkerCannotRun(worker({ version: '0.2.0', id: 9 }), custom),
    ).toBeNull();
  });

  it("claimEligibilitySql keeps custom jobs from an old worker, and limits a new one by the key's list", () => {
    const old = claimEligibilitySql(
      worker({ version: '0.1.0' }),
      [1, 2, 3, 4, 5],
    );
    const fresh = claimEligibilitySql(
      worker({ version: '0.2.0' }),
      [1, 2, 3, 4, 5],
    );

    expect(old).toContain(`model::text <> 'custom'`);
    expect(old).not.toContain('allowedWorkerIds');
    expect(fresh).toContain(
      '"allowedWorkerIds" IS NULL OR $5 = ANY("allowedWorkerIds")',
    );
  });
});

describe('Codex', () => {
  const worker = (over: Record<string, unknown> = {}) =>
    ({
      name: 'w',
      enabled: true,
      models: null,
      capabilities: [],
      version: '0.3.0',
      ...over,
    }) as never;

  it('workerSupportsCodex needs 0.3.0 or newer', () => {
    expect(workerSupportsCodex('0.3.0')).toBe(true);
    expect(workerSupportsCodex('1.0.0')).toBe(true);
    expect(workerSupportsCodex('0.2.9')).toBe(false);
    expect(workerSupportsCodex(null)).toBe(false);
  });

  it('whyWorkerCannotRun refuses a Codex job to an old worker only', () => {
    expect(
      whyWorkerCannotRun(worker({ version: '0.2.0' }), {
        model: 'codex' as never,
      }),
    ).toContain('cannot run Codex');
    expect(
      whyWorkerCannotRun(worker(), { model: 'codex' as never }),
    ).toBeNull();
  });

  it('«gpt» is held to the Codex rules: an old worker cannot take it, and the queue SQL treats it like codex', () => {
    expect(
      whyWorkerCannotRun(worker({ version: '0.2.0' }), {
        model: 'gpt' as never,
      }),
    ).toContain('cannot run Codex');
    expect(whyWorkerCannotRun(worker(), { model: 'gpt' as never })).toBeNull();
    expect(
      claimEligibilitySql(worker({ version: '0.2.0' }), [1, 2, 3, 4, 5]),
    ).toContain(`model::text NOT IN ('codex', 'gpt')`);
  });

  it('claimEligibilitySql: an old worker never gets a Codex job; a new one only while the account has a free sign-in', () => {
    const old = claimEligibilitySql(
      worker({ version: '0.2.0' }),
      [1, 2, 3, 4, 5],
    );
    const fresh = claimEligibilitySql(worker(), [1, 2, 3, 4, 5]);

    expect(old).toContain(`AND model::text NOT IN ('codex', 'gpt')`);
    expect(fresh).toContain(
      `model::text NOT IN ('codex', 'gpt') OR EXISTS (SELECT 1 FROM codex_credentials cc WHERE cc."userId" = $4`,
    );
    expect(fresh).toContain(`cc."authFailedAt" IS NULL`);
    expect(fresh).toContain(`cc."leaseUntil" < now()`);
  });

  it('claimCustomChatSql: the same for a Codex chat ($3 is the account there)', () => {
    expect(claimCustomChatSql(null, [1, 2, 3])).toContain(
      `c.model::text NOT IN ('codex', 'gpt')`,
    );
    expect(
      claimCustomChatSql({ id: 9, version: '0.2.0' }, [1, 2, 3]),
    ).toContain(`AND c.model::text NOT IN ('codex', 'gpt')`);
    expect(
      claimCustomChatSql({ id: 9, version: '0.3.0' }, [1, 2, 3]),
    ).toContain(
      `c.model::text NOT IN ('codex', 'gpt') OR EXISTS (SELECT 1 FROM codex_credentials cc WHERE cc."userId" = $3`,
    );
  });
});

describe('claimCapabilityChatSql', () => {
  it('workerSupportsCapabilityChat needs 0.4.0 or newer', () => {
    expect(workerSupportsCapabilityChat('0.4.0')).toBe(true);
    expect(workerSupportsCapabilityChat('1.0.0')).toBe(true);
    expect(workerSupportsCapabilityChat('0.3.9')).toBe(false);
    expect(workerSupportsCapabilityChat(null)).toBe(false);
  });

  it('a legacy worker (a personal API key) never gets a chat pinned to a capability', () => {
    expect(claimCapabilityChatSql(null, [])).toBe(
      ` AND c."requiredCapability" IS NULL`,
    );
  });

  it("a managed worker new enough gets it only when its own capabilities include the chat's", () => {
    const params: unknown[] = [];
    const clause = claimCapabilityChatSql(
      { version: '0.4.0', capabilities: ['fusion'] },
      params,
    );

    expect(clause).toBe(
      ` AND (c."requiredCapability" IS NULL OR c."requiredCapability" = ANY($1::text[]))`,
    );
    expect(params).toEqual([['fusion']]);
  });

  it('a worker with no capabilities still takes an ordinary (unpinned) chat', () => {
    const params: unknown[] = [];

    claimCapabilityChatSql({ version: '0.4.0', capabilities: null }, params);
    expect(params).toEqual([[]]);
  });

  it("an old worker never gets a capability-pinned chat, even one that already has 'fusion' ticked for Worker jobs", () => {
    const params: unknown[] = [];

    expect(
      claimCapabilityChatSql(
        { version: '0.3.0', capabilities: ['fusion'] },
        params,
      ),
    ).toBe(` AND c."requiredCapability" IS NULL`);
    expect(params).toEqual([]);
  });

  it('claimCustomChatSql folds the capability clause in too, so a Fusion chat only reaches a worker that has it', () => {
    const withFusion = claimCustomChatSql(
      { id: 9, version: '0.4.0', capabilities: ['fusion'] },
      [1, 2, 3],
    );
    const without = claimCustomChatSql(
      { id: 9, version: '0.4.0', capabilities: [] },
      [1, 2, 3],
    );

    expect(withFusion).toMatch(
      /c\."requiredCapability" = ANY\(\$\d+::text\[\]\)/,
    );
    expect(without).toMatch(/c\."requiredCapability" = ANY\(\$\d+::text\[\]\)/);
  });
});
