import type { Direction } from './directions';

// How well a profile fits a direction, and what is missing. Pure. A skill the profile has no data for is NOT counted as zero: it is neither a strength nor a
// weakness, so it counts as half-met (NEUTRAL) and is listed apart as «not measured» — the answer to it is a question in the interview, not a guess.

export const NEUTRAL = 0.5;

export interface ProfileSkill {
  level: number;
  confidence: number;
}

export interface Gap {
  skillId: string;
  have: number;
  need: number;
}

export interface FitResult {
  /** 0..1: how much of what the direction asks for the measured skills meet, unmeasured ones counted at NEUTRAL. */
  fit: number;
  /** 0..1: the share of the direction's skills the profile has any data for. */
  coverage: number;
  /** Measured skills below what the direction asks, the largest shortfall first. */
  gaps: Gap[];
  /** Skills the direction asks for and the profile has no data on, the most demanded first. */
  unknown: string[];
}

export function fitOf(
  direction: Pick<Direction, 'requires'>,
  profile: Map<string, ProfileSkill>,
): FitResult {
  const entries = Object.entries(direction.requires);

  if (entries.length === 0)
    return { fit: 0, coverage: 0, gaps: [], unknown: [] };

  let sum = 0;
  let measured = 0;
  const gaps: Gap[] = [];
  const unknown: Array<[string, number]> = [];

  for (const [skillId, need] of entries) {
    const have = profile.get(skillId);

    if (!have || have.confidence <= 0) {
      sum += NEUTRAL;
      unknown.push([skillId, need]);
      continue;
    }

    measured += 1;
    sum += Math.min(have.level, need) / need;

    if (have.level < need) gaps.push({ skillId, have: have.level, need });
  }

  gaps.sort(
    (a, b) =>
      b.need - b.have - (a.need - a.have) || a.skillId.localeCompare(b.skillId),
  );
  unknown.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  return {
    fit: sum / entries.length,
    coverage: measured / entries.length,
    gaps,
    unknown: unknown.map(([skillId]) => skillId),
  };
}
