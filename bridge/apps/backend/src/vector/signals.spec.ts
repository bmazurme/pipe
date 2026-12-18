import { demandByDirection, scoreOf } from './signals';

const DAY = 24 * 60 * 60_000;
const now = new Date('2026-12-18T00:00:00Z');
const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * DAY);
const row = (
  directionId: string,
  source: string,
  value: number,
  daysAgo: number,
) => ({
  directionId,
  source,
  value,
  observedAt: at(daysAgo),
});

describe('demandByDirection', () => {
  it('says «no data» (null), not zero, when nothing was read', () => {
    const result = demandByDirection([], ['x', 'y'], now);

    expect(result.get('x')).toEqual({
      demand: null,
      momentum: null,
      sources: [],
    });
  });

  it('scales a source so its strongest direction is 1', () => {
    const result = demandByDirection(
      [row('x', 's', 100, 1), row('y', 's', 50, 1)],
      ['x', 'y'],
      now,
    );

    expect(result.get('x')?.demand).toBe(1);
    expect(result.get('y')?.demand).toBeCloseTo(0.5);
    expect(result.get('y')?.sources).toEqual(['s']);
  });

  it('averages the sources that answered and ignores a stale one', () => {
    const result = demandByDirection(
      [
        row('x', 'a', 100, 1),
        row('y', 'a', 100, 1),
        row('x', 'b', 10, 2),
        row('y', 'b', 30, 2),
        // an old reading of a third source: left out
        row('x', 'c', 1, 90),
        row('y', 'c', 9, 90),
      ],
      ['x', 'y'],
      now,
    );

    expect(result.get('x')?.sources).toEqual(['a', 'b']);
    expect(result.get('x')?.demand).toBeCloseTo((1 + 1 / 3) / 2);
  });

  it('has no momentum until a reading at least a week older exists', () => {
    const young = demandByDirection(
      [
        row('x', 's', 10, 1),
        row('y', 's', 10, 1),
        row('x', 's', 5, 3),
        row('y', 's', 15, 3),
      ],
      ['x', 'y'],
      now,
    );

    expect(young.get('x')?.momentum).toBeNull();
  });

  it('measures momentum as the change of a direction’s share', () => {
    const result = demandByDirection(
      [
        row('x', 's', 60, 1),
        row('y', 's', 40, 1),
        row('x', 's', 40, 15),
        row('y', 's', 60, 15),
      ],
      ['x', 'y'],
      now,
    );

    expect(result.get('x')?.momentum).toBeCloseTo(
      (0.6 - 0.4) / 0.4 > 1 ? 1 : (0.6 - 0.4) / 0.4,
    );
    expect(result.get('y')?.momentum).toBeCloseTo((0.4 - 0.6) / 0.6);
  });

  it('skips a reading whose total is zero', () => {
    const result = demandByDirection(
      [row('x', 's', 0, 1), row('y', 's', 0, 1)],
      ['x', 'y'],
      now,
    );

    expect(result.get('x')?.demand).toBeNull();
  });
});

describe('scoreOf', () => {
  it('gives the market more weight the further ahead we look', () => {
    // A weak fit in a booming market: the longer the horizon the better it scores.
    expect(scoreOf(0.2, 1, null, 3)).toBeGreaterThan(scoreOf(0.2, 1, null, 1));
    // A strong fit in a dead market: the other way round.
    expect(scoreOf(1, 0, null, 3)).toBeLessThan(scoreOf(1, 0, null, 1));
  });

  it('treats a missing demand as neutral', () => {
    expect(scoreOf(0.5, null, null, 2)).toBeCloseTo(0.5);
  });

  it('lets growing interest lift and falling interest lower the score, more at long horizons', () => {
    expect(scoreOf(0.5, 0.5, 1, 3)).toBeGreaterThan(scoreOf(0.5, 0.5, 0, 3));
    expect(scoreOf(0.5, 0.5, -1, 3)).toBeLessThan(scoreOf(0.5, 0.5, 0, 3));
    expect(scoreOf(0.5, 0.5, 1, 3) - scoreOf(0.5, 0.5, 0, 3)).toBeGreaterThan(
      scoreOf(0.5, 0.5, 1, 1) - scoreOf(0.5, 0.5, 0, 1),
    );
  });
});
