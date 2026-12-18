import {
  MAX_COUNTER_CONFIDENCE,
  MAX_COUNTER_LEVEL,
  confidenceOf,
  countersOf,
  decay,
  evidenceHash,
  levelOf,
} from './profile-counters';

const NOW = new Date('2026-12-18T00:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

describe('profile counters', () => {
  it('halves the weight of work a year old', () => {
    expect(decay(NOW, NOW)).toBe(1);
    expect(decay(daysAgo(365), NOW)).toBeCloseTo(0.5);
    expect(decay(daysAgo(730), NOW)).toBeCloseTo(0.25);
    expect(decay(new Date(NOW.getTime() + 1000), NOW)).toBe(1);
  });

  it('never reads mastery from counters: the level rises with the score but stops at the cap', () => {
    expect(levelOf(0)).toBe(0);
    expect(levelOf(0.05)).toBeGreaterThanOrEqual(1);

    let previous = 0;

    for (const score of [0.1, 0.5, 1, 2, 5, 20, 1000]) {
      const level = levelOf(score);

      expect(level).toBeGreaterThanOrEqual(previous);
      expect(level).toBeLessThanOrEqual(MAX_COUNTER_LEVEL);
      previous = level;
    }

    expect(levelOf(1000)).toBe(MAX_COUNTER_LEVEL);
  });

  it('is only as sure as the number of facts allows, and never sure past the cap', () => {
    expect(confidenceOf(1)).toBeLessThan(confidenceOf(3));
    expect(confidenceOf(100)).toBe(MAX_COUNTER_CONFIDENCE);
  });

  it('sums a skill’s evidence with decay and reports the freshest date', () => {
    const counters = countersOf(
      [
        {
          skillId: 'technical.backend',
          weight: 1,
          observedAt: daysAgo(0),
          hash: 'a',
        },
        {
          skillId: 'technical.backend',
          weight: 1,
          observedAt: daysAgo(365),
          hash: 'b',
        },
        {
          skillId: 'technical.data',
          weight: 0.2,
          observedAt: daysAgo(900),
          hash: 'c',
        },
      ],
      NOW,
    );

    expect(counters.map((c) => c.skillId)).toEqual([
      'technical.backend',
      'technical.data',
    ]);

    const backend = counters[0];

    expect(backend.evidenceCount).toBe(2);
    expect(backend.lastEvidenceAt).toEqual(daysAgo(0));
    expect(backend.level).toBeGreaterThan(counters[1].level);
    expect(countersOf([], NOW)).toEqual([]);
  });

  it('hashes the evidence set the same whatever the order, and differently when a fact changes', () => {
    const rows = [
      { skillId: 'a', hash: '1' },
      { skillId: 'b', hash: '2' },
    ];

    expect(evidenceHash(rows)).toBe(evidenceHash([...rows].reverse()));
    expect(evidenceHash(rows)).not.toBe(
      evidenceHash([
        { skillId: 'a', hash: '1' },
        { skillId: 'b', hash: '3' },
      ]),
    );
  });
});
