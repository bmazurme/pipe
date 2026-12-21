import { DIMENSIONS, type Dimension, findSkill, skillsOf } from './taxonomy';

// What the page draws as the radar: per dimension, the mean level of the skills that have any data. A skill with no data is «not measured», not zero (the same
// rule as the fit to a direction), so a dimension with nothing measured has no level at all rather than a flat 0. Pure.

export interface LevelRow {
  id: string;
  level: number;
  confidence: number;
}

export interface DimensionLevel {
  dimension: Dimension;
  /** Mean level 0..5 of the measured skills, one decimal; null when none is measured. */
  level: number | null;
  measured: number;
  total: number;
}

export function dimensionLevels(rows: LevelRow[]): DimensionLevel[] {
  const known = new Map(
    rows
      .filter((row) => row.confidence > 0 && findSkill(row.id))
      .map((row) => [row.id, row]),
  );

  return DIMENSIONS.map((dimension) => {
    const skills = skillsOf(dimension);
    const measured = skills.filter((skill) => known.has(skill.id));
    const sum = measured.reduce(
      (total, skill) => total + (known.get(skill.id)?.level ?? 0),
      0,
    );

    return {
      dimension,
      level:
        measured.length === 0
          ? null
          : Math.round((sum / measured.length) * 10) / 10,
      measured: measured.length,
      total: skills.length,
    };
  });
}
