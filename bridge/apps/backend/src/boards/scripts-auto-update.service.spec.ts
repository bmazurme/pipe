import { ScriptsAutoUpdateService } from './scripts-auto-update.service';

const SHA = 'c'.repeat(40);
const NIGHT = new Date('2026-11-27T01:00:00Z'); // 04:00 Moscow, inside 03:00-05:00
const NOON = new Date('2026-11-27T09:00:00Z');
const minutesAgo = (m: number, from = NIGHT) =>
  new Date(from.getTime() - m * 60_000);

const row = (over = {}) =>
  ({
    userId: 1,
    enabled: false,
    scripts: true,
    window: '03:00-05:00',
    timezone: 'Europe/Moscow',
    ...over,
  }) as never;
const report = (host: string, over: Record<string, unknown> = {}) => ({
  userId: 1,
  host,
  reportedAt: minutesAgo(10),
  mainSha: SHA,
  agentVersion: '10',
  scripts: [
    { repoPath: 'infra/notify/notify-telegram', status: 'outdated' },
    { repoPath: 'infra/backup/backup.sh', status: 'current' },
  ],
  ...over,
});

function make(
  options: {
    reports?: object[];
    decisions?: object[];
    settings?: object[];
  } = {},
) {
  const settings = {
    find: jest.fn().mockResolvedValue(options.settings ?? []),
  };
  const reports = {
    find: jest
      .fn()
      .mockResolvedValue(options.reports ?? [report('ubuntu-red')]),
  };
  const updates = {
    find: jest.fn().mockResolvedValue(options.decisions ?? []),
  };
  const boards = { requestUpdate: jest.fn().mockResolvedValue({ id: 1 }) };
  const service = new ScriptsAutoUpdateService(
    settings as never,
    reports as never,
    updates as never,
    boards as never,
  );

  return { service, settings, reports, updates, boards };
}

describe('ScriptsAutoUpdateService', () => {
  it('asks only for users who switched scripts on', async () => {
    const { service, settings } = make();

    await service.tick();

    expect(settings.find).toHaveBeenCalledWith({ where: { scripts: true } });
  });

  it('requests an update (as «auto») for an outdated board inside the window', async () => {
    const { service, boards } = make();

    await expect(service.runFor(row(), NIGHT)).resolves.toBe('ubuntu-red');
    expect(boards.requestUpdate).toHaveBeenCalledWith(1, 'ubuntu-red', 'auto');
  });

  it('does nothing outside the window, and nothing with a window that cannot be read', async () => {
    const { service, boards, reports } = make();

    await expect(service.runFor(row(), NOON)).resolves.toBeNull();
    await expect(
      service.runFor(row({ window: 'nonsense' }), NIGHT),
    ).resolves.toBeNull();
    expect(boards.requestUpdate).not.toHaveBeenCalled();
    expect(reports.find).not.toHaveBeenCalled();
  });

  it('does not count what the board cannot be told to update (rollback.sh for an agent 9)', async () => {
    const { service, boards } = make({
      reports: [
        report('ubuntu-red', {
          agentVersion: '9',
          scripts: [
            { repoPath: 'infra/boardagent/rollback.sh', status: 'outdated' },
          ],
        }),
      ],
    });

    await expect(service.runFor(row(), NIGHT)).resolves.toBeNull();
    expect(boards.requestUpdate).not.toHaveBeenCalled();
  });

  it('updates one board per check: the second waits while the first has a decision waiting', async () => {
    const { service, boards } = make({
      reports: [report('ubuntu-red'), report('ubuntu-blue')],
      decisions: [
        {
          host: 'ubuntu-red',
          status: 'pending',
          finishedAt: null,
          sha: SHA,
          id: 5,
        },
      ],
    });

    await expect(service.runFor(row(), NIGHT)).resolves.toBeNull();
    expect(boards.requestUpdate).not.toHaveBeenCalled();
  });

  it('takes the next board only after the first one finished and settled', async () => {
    const { service, boards } = make({
      reports: [report('ubuntu-red'), report('ubuntu-blue')],
      decisions: [
        {
          host: 'ubuntu-red',
          status: 'applied',
          finishedAt: minutesAgo(2),
          sha: SHA,
          id: 5,
        },
      ],
    });

    // red finished 2 minutes ago, so blue waits
    await expect(service.runFor(row(), NIGHT)).resolves.toBeNull();
    expect(boards.requestUpdate).not.toHaveBeenCalled();
  });

  it('skips a board whose commit already failed and goes on to the next', async () => {
    const { service, boards } = make({
      reports: [report('ubuntu-red'), report('ubuntu-blue')],
      decisions: [
        {
          host: 'ubuntu-red',
          status: 'failed',
          finishedAt: minutesAgo(180),
          sha: SHA,
          id: 5,
        },
      ],
    });

    await expect(service.runFor(row(), NIGHT)).resolves.toBe('ubuntu-blue');
    expect(boards.requestUpdate).toHaveBeenCalledTimes(1);
    expect(boards.requestUpdate).toHaveBeenCalledWith(1, 'ubuntu-blue', 'auto');
  });

  it('survives a refused request (a conflict) and tries the next board', async () => {
    const { service, boards } = make({
      reports: [report('ubuntu-red'), report('ubuntu-blue')],
    });

    boards.requestUpdate.mockRejectedValueOnce(new Error('conflict'));

    await expect(service.runFor(row(), NIGHT)).resolves.toBe('ubuntu-blue');
  });

  it('a failing check does not stop the next one', async () => {
    const { service, settings } = make();

    settings.find.mockRejectedValueOnce(new Error('db'));
    await expect(service.tick()).resolves.toBeUndefined();
    settings.find.mockResolvedValueOnce([]);
    await expect(service.tick()).resolves.toBeUndefined();
  });
});
