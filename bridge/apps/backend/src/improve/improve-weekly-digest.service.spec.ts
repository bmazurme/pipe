import { ImproveWeeklyDigestService } from './improve-weekly-digest.service';

// 2026-11-30 is a Monday. Moscow is UTC+3: 05:59Z is 08:59 there, 06:00Z is 09:00.
const MONDAY_EARLY = new Date('2026-11-30T05:59:00Z');
const MONDAY_NINE = new Date('2026-11-30T06:00:00Z');
const TUESDAY = new Date('2026-12-01T12:00:00Z');
const NEXT_MONDAY_NINE = new Date('2026-12-07T06:00:00Z');

const days = (n: number) => new Date(MONDAY_NINE.getTime() - n * 86_400_000);

function make(
  options: {
    users?: number[];
    lastWeek?: string | null;
    runRows?: object[];
    sendResult?: boolean | Error;
  } = {},
) {
  const builder = {
    select: jest.fn().mockReturnThis(),
    getRawMany: jest
      .fn()
      .mockResolvedValue((options.users ?? [1]).map((userId) => ({ userId }))),
  };
  const runs = {
    createQueryBuilder: jest.fn().mockReturnValue(builder),
    find: jest.fn().mockImplementation(
      async () =>
        options.runRows ?? [
          { kind: 'issue', status: 'pr_open', createdAt: days(1) },
          { kind: 'issue', status: 'failed', createdAt: days(2) },
        ],
    ),
  };
  const outcomes = { find: jest.fn().mockResolvedValue([]) };
  const settings = {
    findOne: jest
      .fn()
      .mockResolvedValue(
        options.lastWeek === undefined
          ? null
          : { lastWeeklyDigestWeek: options.lastWeek },
      ),
    upsert: jest.fn().mockResolvedValue(undefined),
  };
  const quality = {
    failures: jest.fn().mockResolvedValue({
      days: 7,
      runs: 2,
      failed: 1,
      failureRate: 0.5,
      categories: [
        {
          category: 'check',
          label: 'Проверка перед PR не прошла',
          advice: 'Код не прошёл lint/тесты.',
          count: 1,
          share: 1,
          lastWeek: 1,
          examples: [],
        },
      ],
      byModel: [],
      repeating: [],
    }),
  };
  const notifier = {
    send: jest.fn().mockImplementation(async () => {
      if (options.sendResult instanceof Error) throw options.sendResult;

      return options.sendResult ?? true;
    }),
  };
  const service = new ImproveWeeklyDigestService(
    runs as never,
    outcomes as never,
    settings as never,
    quality as never,
    notifier as never,
  );

  return { service, settings, quality, notifier, runs };
}

describe('ImproveWeeklyDigestService', () => {
  it('sends the week’s message on Monday after nine and marks the week first', async () => {
    const { service, settings, notifier } = make();

    await expect(service.sweep(MONDAY_NINE)).resolves.toBe(1);

    expect(settings.upsert).toHaveBeenCalledWith(
      { userId: 1, lastWeeklyDigestWeek: '2026-11-30' },
      ['userId'],
    );
    expect(notifier.send).toHaveBeenCalledTimes(1);
    expect(notifier.send.mock.calls[0][0]).toContain('итоги недели');
    expect(notifier.send.mock.calls[0][0]).toContain('ЧТО СДЕЛАТЬ');
  });

  it('waits until nine on Monday, and sends nothing a second time in the same week', async () => {
    expect(await make().service.sweep(MONDAY_EARLY)).toBe(0);

    const done = make({ lastWeek: '2026-11-30' });

    expect(await done.service.sweep(TUESDAY)).toBe(0);
    expect(done.notifier.send).not.toHaveBeenCalled();
    expect(done.settings.upsert).not.toHaveBeenCalled();
  });

  it('sends again the next week', async () => {
    const { service, notifier } = make({
      lastWeek: '2026-11-30',
      runRows: [
        {
          kind: 'issue',
          status: 'pr_open',
          createdAt: new Date(NEXT_MONDAY_NINE.getTime() - 86_400_000),
        },
      ],
    });

    expect(await service.sweep(NEXT_MONDAY_NINE)).toBe(1);
    expect(notifier.send).toHaveBeenCalledTimes(1);
  });

  it('is quiet (and still marks the week) when nothing ran', async () => {
    const { service, settings, notifier, quality } = make({ runRows: [] });

    expect(await service.sweep(MONDAY_NINE)).toBe(0);
    expect(settings.upsert).toHaveBeenCalled();
    expect(quality.failures).not.toHaveBeenCalled();
    expect(notifier.send).not.toHaveBeenCalled();
  });

  it('survives a send that throws, and is not retried every hour', async () => {
    const { service, settings } = make({ sendResult: new Error('boom') });

    await expect(service.sweep(MONDAY_NINE)).resolves.toBe(0);
    expect(settings.upsert).toHaveBeenCalledTimes(1);
  });
});
