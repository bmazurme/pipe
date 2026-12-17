import { type CostRunRow, summarizeCost } from './cost';

const NOW = new Date('2026-12-17T12:00:00Z'); // a Thursday
const daysAgo = (days: number) =>
  new Date(NOW.getTime() - days * 24 * 60 * 60_000);

let nextId = 1;
const row = (over: Partial<CostRunRow> = {}): CostRunRow => ({
  id: nextId++,
  kind: 'issue',
  issueNumber: 10,
  model: 'sonnet',
  status: 'pr_open',
  error: null,
  createdAt: daysAgo(1),
  costUsd: 1,
  ...over,
});

describe('summarizeCost', () => {
  beforeEach(() => {
    nextId = 1;
  });

  it('is empty and says nothing is wasted when there were no runs', () => {
    const view = summarizeCost([], 30, NOW);

    expect(view).toMatchObject({
      runs: 0,
      priced: 0,
      totalUsd: 0,
      wastedUsd: 0,
      wastedShare: null,
      byModel: [],
      priciest: [],
    });
  });

  it('adds up what the runs cost and counts the money of runs that ended with nothing as wasted', () => {
    const view = summarizeCost(
      [
        row({ costUsd: 2, status: 'pr_open' }),
        row({
          costUsd: 1,
          status: 'failed',
          error: 'Проверка перед PR не прошла',
        }),
        row({ costUsd: 0.5, status: 'no_changes' }),
        row({ costUsd: 0.5, status: 'cancelled' }),
        row({ kind: 'analysis', costUsd: 1, status: 'analyzed' }),
      ],
      30,
      NOW,
    );

    expect(view.totalUsd).toBe(5);
    expect(view.wastedUsd).toBe(2);
    expect(view.wastedShare).toBeCloseTo(0.4);
    expect(view.byKind).toEqual([
      { kind: 'issue', runs: 4, usd: 4 },
      { kind: 'analysis', runs: 1, usd: 1 },
    ]);
  });

  it('leaves out of the sums the runs that reported no cost, but still counts them as runs', () => {
    const view = summarizeCost(
      [
        row({ costUsd: 3 }),
        row({ costUsd: null }),
        row({ costUsd: null, model: 'qwen' }),
      ],
      30,
      NOW,
    );

    expect(view).toMatchObject({ runs: 3, priced: 1, totalUsd: 3 });
    expect(view.byModel.find((entry) => entry.model === 'qwen')).toMatchObject({
      runs: 1,
      priced: 0,
      usd: 0,
      avgUsd: null,
    });
  });

  it('shows per model what it cost on average and how much of it was wasted, the dearest first', () => {
    const view = summarizeCost(
      [
        row({ model: 'opus', costUsd: 4 }),
        row({ model: 'opus', costUsd: 2, status: 'failed', error: 'x' }),
        row({ model: 'haiku', costUsd: 0.2 }),
      ],
      30,
      NOW,
    );

    expect(view.byModel.map((entry) => entry.model)).toEqual(['opus', 'haiku']);
    expect(view.byModel[0]).toMatchObject({
      runs: 2,
      usd: 6,
      wastedUsd: 2,
      avgUsd: 3,
    });
  });

  it('sorts the wasted money by the cause of the failure', () => {
    const view = summarizeCost(
      [
        row({
          costUsd: 1,
          status: 'failed',
          error: 'Проверка перед PR не прошла: lint',
        }),
        row({
          costUsd: 2,
          status: 'failed',
          error: 'Проверка перед PR не прошла: tests',
        }),
        row({ costUsd: 0.5, status: 'failed', error: 'usage limit reached' }),
        row({ costUsd: 0.25, status: 'no_changes' }),
      ],
      30,
      NOW,
    );

    expect(
      view.wastedByCause.map((entry) => [
        entry.category,
        entry.runs,
        entry.usd,
      ]),
    ).toEqual([
      ['check', 2, 3],
      ['limit', 1, 0.5],
      ['other', 1, 0.25],
    ]);
  });

  it('puts every run in the week (Monday) it started in and compares the last 7 days with the 7 before', () => {
    const view = summarizeCost(
      [
        row({ costUsd: 1, createdAt: daysAgo(1) }), // Wed 16 Dec
        row({ costUsd: 2, createdAt: daysAgo(3) }), // Mon 14 Dec
        row({
          costUsd: 4,
          createdAt: daysAgo(10),
          status: 'failed',
          error: 'x',
        }), // Mon 7 Dec
        row({ costUsd: 8, createdAt: daysAgo(40) }), // outside a 30-day period
      ],
      30,
      NOW,
    );

    expect(view.byWeek).toEqual([
      { weekStart: '2026-12-07', usd: 4, wastedUsd: 4 },
      { weekStart: '2026-12-14', usd: 3, wastedUsd: 0 },
    ]);
    expect(view.lastWeekUsd).toBe(3);
    expect(view.previousWeekUsd).toBe(4);
    expect(view.totalUsd).toBe(7);
  });

  it('lists the five most expensive runs of the period', () => {
    const view = summarizeCost(
      Array.from({ length: 8 }, (_, index) =>
        row({ costUsd: index + 1, issueNumber: index }),
      ),
      30,
      NOW,
    );

    expect(view.priciest.map((entry) => entry.usd)).toEqual([8, 7, 6, 5, 4]);
    expect(view.priciest[0]).toMatchObject({
      kind: 'issue',
      model: 'sonnet',
      status: 'pr_open',
    });
  });
});
