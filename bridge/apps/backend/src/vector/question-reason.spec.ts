import { importanceBoost, importanceOf, reasonText } from './question-reason';

const line = (over: Record<string, unknown>) => ({
  horizon: 1,
  rank: 1,
  directionName: 'DevOps / SRE',
  unknown: [] as string[],
  ...over,
});

describe('importanceOf', () => {
  it('weighs the unmeasured skills of the best directions, nearer horizon and better rank more, the top one = 1', () => {
    const map = importanceOf([
      line({ unknown: ['sales.discovery', 'technical.security'] }),
      line({ horizon: 3, unknown: ['technical.security'] }),
      line({ rank: 2, directionName: 'SRE', unknown: ['sales.discovery'] }),
    ]);

    // discovery: 1 + 0.5 = 1.5; security: 1 + 0.6 = 1.6 → security is the top
    expect(map.get('technical.security')?.weight).toBe(1);
    expect(map.get('sales.discovery')?.weight).toBeCloseTo(1.5 / 1.6);
    expect(map.get('sales.discovery')?.directions).toEqual([
      'DevOps / SRE',
      'SRE',
    ]);
  });

  it('ignores directions below rank 2 and says nothing for an empty forecast', () => {
    expect(
      importanceOf([line({ rank: 3, unknown: ['sales.discovery'] })]).size,
    ).toBe(0);
    expect(importanceOf([]).size).toBe(0);
  });
});

describe('importanceBoost', () => {
  it('lifts an unknown skill and leaves a known one alone', () => {
    expect(importanceBoost(1, 1)).toBeCloseTo(0.8);
    expect(importanceBoost(0, 1)).toBe(0);
    expect(importanceBoost(1, 0)).toBe(0);
  });
});

describe('reasonText', () => {
  it('names the skill and the directions that need it; null when nothing asks for it', () => {
    const text = reasonText('sales.discovery', {
      weight: 1,
      directions: ['A', 'B', 'C'],
    });

    expect(text).toContain('данных по навыку «Выявление потребностей»');
    expect(text).toContain('«A», «B»');
    expect(text).not.toContain('«C»');
    expect(reasonText('sales.discovery', undefined)).toBeNull();
  });
});
