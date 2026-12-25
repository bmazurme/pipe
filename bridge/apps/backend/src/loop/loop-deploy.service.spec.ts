import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

import { DeployReportDto } from './loop-deploy.controller';
import { COMMIT_LOOKUP_MS, LoopDeployService } from './loop-deploy.service';

const SHA = '9781a0d'.padEnd(40, 'a');
const PREV = 'c823ea5'.padEnd(40, 'b');

function setup(
  over: {
    existing?: object | null;
    subjects?: string[];
    githubFails?: boolean;
    githubReady?: boolean;
    ownSite?: string;
    pause?: { pausedBy: string | null; reason?: string } | null;
    resumeThrows?: boolean;
  } = {},
) {
  const saved: object[] = [];
  const records = {
    findOne: jest.fn().mockResolvedValue(over.existing ?? null),
    create: jest.fn((row: object) => row),
    save: jest.fn(async (row: object) => {
      saved.push(row);

      return row;
    }),
  };
  const runs = { update: jest.fn().mockResolvedValue({ affected: 1 }) };
  const github = {
    isReady: jest.fn().mockReturnValue(over.githubReady ?? true),
    commitSubjects: over.githubFails
      ? jest.fn().mockRejectedValue(new Error('GitHub 502'))
      : jest
          .fn()
          .mockResolvedValue(over.subjects ?? ['Fix A (#41)', 'Fix B (#42)']),
  };
  const notifier = { send: jest.fn().mockResolvedValue(true) };
  const control = {
    pause: jest.fn().mockResolvedValue(undefined),
    state: jest.fn().mockResolvedValue(
      over.pause
        ? {
            paused: true,
            reason: over.pause.reason ?? 'версия 105fe6f (#1353) откатилась',
            pausedBy: over.pause.pausedBy,
            pausedAt: '2026-11-27T11:58:13.000Z',
          }
        : { paused: false, reason: null, pausedBy: null, pausedAt: null },
    ),
    resume: over.resumeThrows
      ? jest.fn().mockRejectedValue(new Error('db down'))
      : jest.fn().mockResolvedValue(true),
  };
  const service = new LoopDeployService(
    records as never,
    runs as never,
    github as never,
    notifier as never,
    control as never,
    (over.ownSite === undefined
      ? undefined
      : { site: () => over.ownSite }) as never,
  );

  return { service, records, runs, github, notifier, control, saved };
}

describe('LoopDeployService.record', () => {
  it('records a release that went out with the PRs in it, and does not pause or message', async () => {
    const { service, github, control, notifier, saved } = setup();

    const outcome = await service.record({
      result: 'deployed',
      sha: SHA,
      previousSha: PREV,
    });

    expect(github.commitSubjects).toHaveBeenCalledWith(PREV, SHA);
    expect(outcome).toEqual({
      prNumbers: [41, 42],
      paused: false,
      duplicate: false,
    });
    expect(saved[0]).toMatchObject({
      sha: SHA,
      previousSha: PREV,
      result: 'deployed',
      site: 'pi',
      prNumbers: [41, 42],
    });
    expect(control.pause).not.toHaveBeenCalled();
    expect(notifier.send).not.toHaveBeenCalled();
  });

  it('pauses the automation on a rollback, says which PRs were in it, and marks their runs', async () => {
    const { service, control, notifier, runs } = setup();

    const outcome = await service.record({
      result: 'rolled_back',
      sha: SHA,
      previousSha: PREV,
      detail: 'не поднялась',
    });

    expect(outcome).toMatchObject({ prNumbers: [41, 42], paused: true });
    expect(control.pause).toHaveBeenCalledWith(
      'версия 9781a0d (#41, #42) откатилась',
      'deploy',
    );
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('#41, #42'),
      { urgent: true },
    );
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('/resume'),
      { urgent: true },
    );
    expect(runs.update).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'issue' }),
      expect.objectContaining({ note: expect.stringContaining('откатился') }),
    );
  });

  it('pauses for a release that never came up too, worded differently', async () => {
    const { service, control } = setup();

    await service.record({ result: 'failed', sha: SHA });

    expect(control.pause).toHaveBeenCalledWith(
      'версия 9781a0d (#41, #42) не поднялась',
      'deploy',
    );
  });

  it('stores a report once: a retry of the same release and result changes nothing', async () => {
    const { service, control, notifier, records } = setup({
      existing: { prNumbers: [41] },
    });

    const outcome = await service.record({ result: 'rolled_back', sha: SHA });

    expect(outcome).toEqual({
      prNumbers: [41],
      paused: false,
      duplicate: true,
    });
    expect(records.save).not.toHaveBeenCalled();
    expect(control.pause).not.toHaveBeenCalled();
    expect(notifier.send).not.toHaveBeenCalled();
  });

  it('two copies of one report at once (a retry that overtook the first request): the second is a duplicate, not a 500', async () => {
    const { service, control, notifier, records } = setup();

    records.findOne
      .mockResolvedValueOnce(null) // the check before the slow GitHub question: nothing yet
      .mockResolvedValueOnce({ prNumbers: [41, 42] }); // after the other request stored it
    records.save.mockRejectedValueOnce(
      Object.assign(new Error('duplicate key value'), {
        driverError: { code: '23505' },
      }),
    );

    const outcome = await service.record({ result: 'deployed', sha: SHA });

    expect(outcome).toEqual({
      prNumbers: [41, 42],
      paused: false,
      duplicate: true,
    });
    expect(control.pause).not.toHaveBeenCalled();
    expect(notifier.send).not.toHaveBeenCalled();
  });

  it('any other failure to store the report is still an error', async () => {
    const { service, records } = setup();

    records.save.mockRejectedValueOnce(
      Object.assign(new Error('connection lost'), {
        driverError: { code: '08006' },
      }),
    );

    await expect(
      service.record({ result: 'deployed', sha: SHA }),
    ).rejects.toThrow('connection lost');
  });

  it('still pauses and reports when GitHub cannot say which PRs were in the release', async () => {
    const { service, control, notifier } = setup({ githubFails: true });

    const outcome = await service.record({
      result: 'rolled_back',
      sha: SHA,
      previousSha: PREV,
    });

    expect(outcome.prNumbers).toEqual([]);
    expect(control.pause).toHaveBeenCalledWith(
      'версия 9781a0d (без PR) откатилась',
      'deploy',
    );
    expect(notifier.send).toHaveBeenCalledTimes(1);
  });

  it('does not wait for a slow GitHub: past the limit the report is stored without the PR list, and a rollback still pauses', async () => {
    jest.useFakeTimers();

    try {
      const { service, github, control, saved } = setup();

      github.commitSubjects.mockReturnValue(new Promise(() => undefined)); // GitHub never answers

      const pending = service.record({ result: 'rolled_back', sha: SHA });

      await jest.advanceTimersByTimeAsync(COMMIT_LOOKUP_MS);
      const outcome = await pending;

      expect(outcome.duplicate).toBe(false);
      expect(outcome.prNumbers).toEqual([]);
      expect(saved).toHaveLength(1);
      expect(control.pause).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a GitHub that answers in time still gives the PR list', async () => {
    jest.useFakeTimers();

    try {
      const { service } = setup({ subjects: ['Fix A (#41)'] });
      const outcome = await service.record({ result: 'deployed', sha: SHA });

      expect(outcome.prNumbers).toEqual([41]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not touch runs when there are no PRs, and skips GitHub when it is not configured', async () => {
    const { service, runs, github } = setup({ githubReady: false });

    await service.record({ result: 'rolled_back', sha: SHA });

    expect(github.commitSubjects).not.toHaveBeenCalled();
    expect(runs.update).not.toHaveBeenCalled();
  });
});

describe('LoopDeployService.record — the site of a release', () => {
  it('stores the site the board named, and looks for a duplicate within that site only', async () => {
    const { service, records, saved } = setup();

    await service.record({ result: 'deployed', sha: SHA, site: 'vm' });

    expect(records.findOne).toHaveBeenCalledWith({
      where: { sha: SHA, result: 'deployed', site: 'vm' },
    });
    expect(saved[0]).toMatchObject({ site: 'vm' });
  });

  it('a report without a site is the home boards (pi)', async () => {
    const { service, records } = setup();

    await service.record({ result: 'deployed', sha: SHA });

    expect(records.findOne).toHaveBeenCalledWith({
      where: { sha: SHA, result: 'deployed', site: 'pi' },
    });
  });

  it('a failure on the site this bridge runs on pauses the automation, as before', async () => {
    const { service, control } = setup({ ownSite: 'vm' });

    const outcome = await service.record({
      result: 'rolled_back',
      sha: SHA,
      site: 'vm',
    });

    expect(outcome.paused).toBe(true);
    expect(control.pause).toHaveBeenCalledWith(
      'версия 9781a0d (#41, #42) на площадке vm откатилась',
      'deploy',
    );
  });

  it('a failure on another site is recorded and told to the owner, but does not pause', async () => {
    const { service, control, notifier, saved } = setup({ ownSite: 'pi' });

    const outcome = await service.record({
      result: 'failed',
      sha: SHA,
      site: 'vm',
    });

    expect(outcome).toEqual({
      prNumbers: [41, 42],
      paused: false,
      duplicate: false,
    });
    expect(saved[0]).toMatchObject({ result: 'failed', site: 'vm' });
    expect(control.pause).not.toHaveBeenCalled();
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('на площадке vm'),
      { urgent: true },
    );
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('не остановлена'),
      { urgent: true },
    );
  });

  it('a bridge with no SITE_ID cannot tell sites apart, so any failure pauses', async () => {
    const { service, control } = setup({ ownSite: 'single' });

    await service.record({ result: 'failed', sha: SHA, site: 'vm' });

    expect(control.pause).toHaveBeenCalledTimes(1);
  });
});

describe('LoopDeployService.record — a release that came up lifts a deploy pause', () => {
  it('lifts a pause that a failed release set, and tells the owner why and which release', async () => {
    const { service, control, notifier } = setup({
      pause: { pausedBy: 'deploy' },
    });

    const outcome = await service.record({ result: 'deployed', sha: SHA });

    expect(control.resume).toHaveBeenCalledTimes(1);
    expect(outcome.paused).toBe(false);
    expect(notifier.send).toHaveBeenCalledTimes(1);
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('Автоматика возобновлена'),
    );
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('9781a0d'),
    );
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('105fe6f (#1353) откатилась'),
    );
  });

  it('leaves a pause the owner set alone, whoever released what', async () => {
    const owner = setup({ pause: { pausedBy: 'owner' } });
    await owner.service.record({ result: 'deployed', sha: SHA });
    expect(owner.control.resume).not.toHaveBeenCalled();

    const telegram = setup({ pause: { pausedBy: 'telegram' } });
    await telegram.service.record({ result: 'deployed', sha: SHA });
    expect(telegram.control.resume).not.toHaveBeenCalled();
    expect(telegram.notifier.send).not.toHaveBeenCalled();
  });

  it('does nothing when the automation is not paused', async () => {
    const { service, control, notifier } = setup();

    await service.record({ result: 'deployed', sha: SHA });

    expect(control.resume).not.toHaveBeenCalled();
    expect(notifier.send).not.toHaveBeenCalled();
  });

  it("a release of another site does not lift this bridge's pause", async () => {
    const { service, control } = setup({
      ownSite: 'vm',
      pause: { pausedBy: 'deploy' },
    });

    await service.record({ result: 'deployed', sha: SHA, site: 'pi' });

    expect(control.resume).not.toHaveBeenCalled();
  });

  it("a release of this bridge's own site lifts it, and names the site when it is not the home", async () => {
    const { service, control, notifier } = setup({
      ownSite: 'vm',
      pause: { pausedBy: 'deploy' },
    });

    await service.record({ result: 'deployed', sha: SHA, site: 'vm' });

    expect(control.resume).toHaveBeenCalledTimes(1);
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('на площадке vm'),
    );
  });

  it('a retry of the same report (a duplicate) does not touch the pause again', async () => {
    const { service, control } = setup({
      existing: { prNumbers: [41], sha: SHA, result: 'deployed' },
      pause: { pausedBy: 'deploy' },
    });

    const outcome = await service.record({ result: 'deployed', sha: SHA });

    expect(outcome.duplicate).toBe(true);
    expect(control.resume).not.toHaveBeenCalled();
  });

  it('a switch that cannot be read or written does not fail the report', async () => {
    const { service, saved } = setup({
      pause: { pausedBy: 'deploy' },
      resumeThrows: true,
    });

    const outcome = await service.record({ result: 'deployed', sha: SHA });

    expect(outcome.duplicate).toBe(false);
    expect(saved).toHaveLength(1);
  });

  it('a failed release still pauses, and does not lift anything', async () => {
    const { service, control } = setup({ pause: { pausedBy: 'deploy' } });

    await service.record({ result: 'rolled_back', sha: SHA });

    expect(control.resume).not.toHaveBeenCalled();
    expect(control.pause).toHaveBeenCalledTimes(1);
  });
});

describe('DeployReportDto', () => {
  const check = (body: object) =>
    validate(plainToInstance(DeployReportDto, body));

  it('accepts the three results with a short or full sha', async () => {
    for (const result of ['deployed', 'rolled_back', 'failed']) {
      expect(
        await check({ result, sha: SHA, previousSha: 'c823ea5' }),
      ).toHaveLength(0);
    }
  });

  it('accepts a site in the SITE_ID shape and rejects anything else', async () => {
    expect(
      await check({ result: 'failed', sha: SHA, site: 'vm' }),
    ).toHaveLength(0);
    for (const site of ['VM', '', 'vm one', 'a'.repeat(17), '1vm']) {
      expect(
        (await check({ result: 'failed', sha: SHA, site })).map(
          (e) => e.property,
        ),
      ).toEqual(['site']);
    }
  });

  it('rejects an unknown result and a malformed sha', async () => {
    expect(
      (await check({ result: 'ok', sha: SHA })).map((e) => e.property),
    ).toEqual(['result']);
    expect(
      (await check({ result: 'failed', sha: 'XYZ' })).map((e) => e.property),
    ).toEqual(['sha']);
    expect(
      (await check({ result: 'failed', sha: SHA, previousSha: 'nope' })).map(
        (e) => e.property,
      ),
    ).toEqual(['previousSha']);
  });
});
