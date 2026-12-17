import {
  type BudgetInput,
  decideBudget,
  pauseMessage,
  resumeMessage,
  warnMessage,
  WEEK_MS,
} from './budget';

const NOW = new Date('2026-12-18T09:00:00Z');
const DAY = 24 * 3_600_000;

const input = (over: Partial<BudgetInput> = {}): BudgetInput => ({
  budgetUsd: 100,
  spentUsd: 10,
  now: NOW,
  warnedAt: null,
  pausedAt: null,
  loop: { paused: false, pausedBy: null },
  ...over,
});

describe('decideBudget', () => {
  it('does nothing without a budget, and below 80 %', () => {
    expect(decideBudget(input({ budgetUsd: 0, spentUsd: 500 }))).toEqual({
      action: 'none',
    });
    expect(decideBudget(input({ spentUsd: 79.9 }))).toEqual({ action: 'none' });
  });

  it('warns once at 80 %, and again only after a week', () => {
    expect(decideBudget(input({ spentUsd: 80 }))).toEqual({ action: 'warn' });
    expect(
      decideBudget(
        input({ spentUsd: 90, warnedAt: new Date(NOW.getTime() - 2 * DAY) }),
      ),
    ).toEqual({ action: 'none' });
    expect(
      decideBudget(
        input({
          spentUsd: 90,
          warnedAt: new Date(NOW.getTime() - WEEK_MS - 1),
        }),
      ),
    ).toEqual({ action: 'warn' });
  });

  it('pauses the automation at 100 %', () => {
    expect(decideBudget(input({ spentUsd: 100 }))).toEqual({
      action: 'pause',
    });
    expect(decideBudget(input({ spentUsd: 250 }))).toEqual({
      action: 'pause',
    });
  });

  it('adds nothing when someone else has already paused the automation', () => {
    expect(
      decideBudget(
        input({
          spentUsd: 150,
          loop: { paused: true, pausedBy: 'owner' },
        }),
      ),
    ).toEqual({ action: 'none' });
  });

  it('does not pause again, for a week, an owner who resumed by hand while the spend is still over', () => {
    const resumedAfterBudgetPause = (daysAgo: number) =>
      decideBudget(
        input({
          spentUsd: 150,
          pausedAt: new Date(NOW.getTime() - daysAgo * DAY),
        }),
      );

    expect(resumedAfterBudgetPause(2)).toEqual({ action: 'none' });
    expect(resumedAfterBudgetPause(8)).toEqual({ action: 'pause' });
  });

  it('lets go when the spend falls below the budget, or the budget is raised or switched off — and only of its own pause', () => {
    const held = { paused: true, pausedBy: 'budget' };

    expect(decideBudget(input({ spentUsd: 99, loop: held }))).toEqual({
      action: 'resume',
      why: 'below',
    });
    expect(decideBudget(input({ spentUsd: 100, loop: held }))).toEqual({
      action: 'none',
    });
    expect(
      decideBudget(input({ budgetUsd: 0, spentUsd: 500, loop: held })),
    ).toEqual({ action: 'resume', why: 'off' });
    expect(
      decideBudget(
        input({
          spentUsd: 1,
          loop: { paused: true, pausedBy: 'deploy' },
        }),
      ),
    ).toEqual({ action: 'none' });
  });
});

describe('messages', () => {
  it('say how much, of what, and what to do', () => {
    const warn = warnMessage(82.4, 100);

    expect(warn).toContain('$82');
    expect(warn).toContain('82 %');
    expect(warn).toContain('ЧТО СДЕЛАТЬ');
    expect(warn).toContain('Расход на запуски');

    const pause = pauseMessage(103.5, 100);

    expect(pause).toContain('на паузе');
    expect(pause).toContain('ЧТО СДЕЛАТЬ');
    expect(pause).toContain('/resume');
    expect(pause).toContain('Недельный бюджет');

    expect(resumeMessage('below', 40, 100)).toContain('ниже бюджета');
    expect(resumeMessage('off', 0, 0)).toContain('выключен');
    expect(resumeMessage('off', 0, 0)).toContain('ЧТО СДЕЛАТЬ');
  });
});
