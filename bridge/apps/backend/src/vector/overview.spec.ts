import { dimensionLevels } from './overview';

describe('dimensionLevels', () => {
  it('has no level for a dimension with nothing measured (not a flat 0)', () => {
    const levels = dimensionLevels([]);

    expect(levels.map((entry) => entry.dimension)).toEqual([
      'technical',
      'analytical',
      'sales',
      'industry',
    ]);
    expect(levels.every((entry) => entry.level === null)).toBe(true);
    expect(levels[0].total).toBeGreaterThan(0);
  });

  it('averages the measured skills only, to one decimal', () => {
    const levels = dimensionLevels([
      { id: 'technical.backend', level: 4, confidence: 0.5 },
      { id: 'technical.frontend', level: 3, confidence: 0.4 },
      { id: 'technical.infra', level: 2, confidence: 0.3 },
      { id: 'sales.pipeline', level: 1, confidence: 0.2 },
    ]);
    const technical = levels.find((entry) => entry.dimension === 'technical');

    expect(technical).toMatchObject({ level: 3, measured: 3 });
    expect(levels.find((entry) => entry.dimension === 'sales')).toMatchObject({
      level: 1,
      measured: 1,
    });
  });

  it('ignores rows without confidence and ids that are not in the taxonomy', () => {
    const levels = dimensionLevels([
      { id: 'technical.backend', level: 5, confidence: 0 },
      { id: 'technical.unknown', level: 5, confidence: 0.9 },
    ]);

    expect(levels[0]).toMatchObject({ level: null, measured: 0 });
  });
});
