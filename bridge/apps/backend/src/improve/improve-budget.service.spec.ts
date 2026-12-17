import type { LoopControlService } from '../loop/loop-control.service';
import type { NotifyService } from '../telegram/notify.service';
import { ImproveBudgetService } from './improve-budget.service';

const NOW = new Date('2026-12-18T09:00:00Z');

function make(
  options: {
    owners?: Array<Record<string, unknown>>;
    spent?: number;
    loop?: { paused: boolean; pausedBy: string | null };
  } = {},
) {
  const owners = options.owners ?? [
    {
      userId: 7,
      weeklyBudgetUsd: 100,
      budgetWarnedAt: null,
      budgetPausedAt: null,
    },
  ];
  const settings = {
    find: jest.fn().mockResolvedValue(owners),
    update: jest.fn().mockResolvedValue(undefined),
  };
  const builder = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getRawOne: jest
      .fn()
      .mockResolvedValue({ sum: String(options.spent ?? 10) }),
  };
  const jobs = { createQueryBuilder: jest.fn().mockReturnValue(builder) };
  const notifier = { send: jest.fn().mockResolvedValue(true) };
  const control = {
    state: jest
      .fn()
      .mockResolvedValue(options.loop ?? { paused: false, pausedBy: null }),
    pause: jest.fn().mockResolvedValue(undefined),
    resume: jest.fn().mockResolvedValue(true),
  };
  const service = new ImproveBudgetService(
    settings as never,
    jobs as never,
    notifier as unknown as NotifyService,
    control as unknown as LoopControlService,
  );

  return { service, settings, builder, notifier, control };
}

describe('ImproveBudgetService', () => {
  it('adds up the Improve jobs of the last 7 days, of that owner', async () => {
    const { service, builder } = make({ spent: 12.5 });

    await expect(service.weekSpend(7, NOW)).resolves.toBe(12.5);
    expect(builder.where).toHaveBeenCalledWith('job.userId = :userId', {
      userId: 7,
    });
    expect(builder.andWhere).toHaveBeenCalledWith(
      "job.taskKey LIKE 'improve:%'",
    );
    expect(builder.andWhere).toHaveBeenCalledWith('job.createdAt >= :since', {
      since: new Date('2026-12-11T09:00:00Z'),
    });
  });

  it('says nothing and does nothing below 80 %', async () => {
    const { service, notifier, control } = make({ spent: 50 });

    await expect(service.sweep(NOW)).resolves.toBe(0);
    expect(notifier.send).not.toHaveBeenCalled();
    expect(control.pause).not.toHaveBeenCalled();
  });

  it('warns at 80 % (marked before it sends) and does not repeat it on the next pass', async () => {
    const { service, settings, notifier } = make({ spent: 85 });

    await expect(service.sweep(NOW)).resolves.toBe(1);
    expect(settings.update).toHaveBeenCalledWith(
      { userId: 7 },
      { budgetWarnedAt: NOW },
    );
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('ЧТО СДЕЛАТЬ'),
    );

    const again = make({
      spent: 85,
      owners: [
        {
          userId: 7,
          weeklyBudgetUsd: 100,
          budgetWarnedAt: NOW,
          budgetPausedAt: null,
        },
      ],
    });

    await expect(again.service.sweep(NOW)).resolves.toBe(0);
  });

  it('pauses the automation at 100 %, tells the owner urgently, and remembers it', async () => {
    const { service, settings, notifier, control } = make({ spent: 120 });

    await expect(service.sweep(NOW)).resolves.toBe(1);
    expect(control.pause).toHaveBeenCalledWith(
      expect.stringContaining('недельный бюджет'),
      'budget',
    );
    expect(settings.update).toHaveBeenCalledWith(
      { userId: 7 },
      { budgetPausedAt: NOW, budgetWarnedAt: NOW },
    );
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('на паузе'),
      { urgent: true },
    );
  });

  it('resumes what the budget paused once the spend is below it, and forgets the pause', async () => {
    const { service, settings, notifier, control } = make({
      spent: 60,
      loop: { paused: true, pausedBy: 'budget' },
      owners: [
        {
          userId: 7,
          weeklyBudgetUsd: 100,
          budgetWarnedAt: NOW,
          budgetPausedAt: NOW,
        },
      ],
    });

    await expect(service.sweep(NOW)).resolves.toBe(1);
    expect(control.resume).toHaveBeenCalled();
    expect(settings.update).toHaveBeenCalledWith(
      { userId: 7 },
      { budgetPausedAt: null },
    );
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('ниже бюджета'),
    );
  });

  it('never lifts a pause somebody else set', async () => {
    const { service, control } = make({
      spent: 1,
      loop: { paused: true, pausedBy: 'deploy' },
    });

    await expect(service.sweep(NOW)).resolves.toBe(0);
    expect(control.resume).not.toHaveBeenCalled();
  });

  it('lets go when no owner has a budget any more but the automation is still held by one', async () => {
    const { service, control, notifier } = make({
      owners: [],
      loop: { paused: true, pausedBy: 'budget' },
    });

    await expect(service.sweep(NOW)).resolves.toBe(1);
    expect(control.resume).toHaveBeenCalled();
    expect(notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('выключен'),
    );
  });

  it('does nothing without budgets, and never throws when something is down', async () => {
    const quiet = make({ owners: [] });

    await expect(quiet.service.sweep(NOW)).resolves.toBe(0);

    const broken = make();

    broken.settings.find.mockRejectedValueOnce(new Error('db down'));
    await expect(broken.service.sweep(NOW)).resolves.toBe(0);
  });
});
