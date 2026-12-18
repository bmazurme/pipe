import { fitOf } from './gap';

const direction = {
  requires: { a: 4, b: 4, c: 2 } as Record<string, number>,
};

describe('fitOf', () => {
  it('is 1 when every skill meets the requirement', () => {
    const result = fitOf(
      direction,
      new Map([
        ['a', { level: 4, confidence: 0.5 }],
        ['b', { level: 5, confidence: 0.5 }],
        ['c', { level: 2, confidence: 0.5 }],
      ]),
    );

    expect(result.fit).toBe(1);
    expect(result.coverage).toBe(1);
    expect(result.gaps).toEqual([]);
    expect(result.unknown).toEqual([]);
  });

  it('counts a skill with no data as half-met, not zero, and lists it apart', () => {
    const result = fitOf(
      direction,
      new Map([['a', { level: 4, confidence: 0.5 }]]),
    );

    expect(result.fit).toBeCloseTo((1 + 0.5 + 0.5) / 3);
    expect(result.coverage).toBeCloseTo(1 / 3);
    expect(result.unknown).toEqual(['b', 'c']);
    expect(result.gaps).toEqual([]);
  });

  it('treats zero confidence as no data', () => {
    const result = fitOf(
      direction,
      new Map([['a', { level: 4, confidence: 0 }]]),
    );

    expect(result.unknown).toContain('a');
  });

  it('lists measured shortfalls, the largest first, and counts partial progress', () => {
    const result = fitOf(
      direction,
      new Map([
        ['a', { level: 3, confidence: 0.5 }],
        ['b', { level: 1, confidence: 0.5 }],
        ['c', { level: 2, confidence: 0.5 }],
      ]),
    );

    expect(result.gaps).toEqual([
      { skillId: 'b', have: 1, need: 4 },
      { skillId: 'a', have: 3, need: 4 },
    ]);
    expect(result.fit).toBeCloseTo((0.75 + 0.25 + 1) / 3);
  });

  it('is 0 for a direction that asks for nothing', () => {
    expect(fitOf({ requires: {} }, new Map()).fit).toBe(0);
  });
});
