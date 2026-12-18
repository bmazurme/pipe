import type { ForecastLine } from './forecast-text';
import { findSkill } from './taxonomy';

// Why a question is asked now. The skills the best directions ask for and the profile has no data on are the gaps in what the module knows; asking about
// them first is how it gets the missing information from the owner on its own. Pure.

const HORIZON_WEIGHT: Record<number, number> = { 1: 1, 2: 0.8, 3: 0.6 };
const RANK_WEIGHT: Record<number, number> = { 1: 1, 2: 0.5 };
const IMPORTANCE_FACTOR = 0.8;

export interface Importance {
  /** 0..1: how much the best directions need this skill and the profile lacks it (the most needed = 1). */
  weight: number;
  /** The directions that need it, best first. */
  directions: string[];
}

export function importanceOf(
  lines: Array<
    Pick<ForecastLine, 'horizon' | 'rank' | 'directionName' | 'unknown'>
  >,
): Map<string, Importance> {
  const raw = new Map<string, { sum: number; directions: string[] }>();

  for (const line of lines) {
    const weight =
      (HORIZON_WEIGHT[line.horizon] ?? 0.5) * (RANK_WEIGHT[line.rank] ?? 0);

    if (weight === 0) continue;

    for (const skillId of line.unknown) {
      const entry = raw.get(skillId) ?? { sum: 0, directions: [] };

      entry.sum += weight;

      if (!entry.directions.includes(line.directionName))
        entry.directions.push(line.directionName);

      raw.set(skillId, entry);
    }
  }

  const top = Math.max(0, ...[...raw.values()].map((entry) => entry.sum));

  return new Map(
    [...raw].map(([skillId, entry]) => [
      skillId,
      { weight: top > 0 ? entry.sum / top : 0, directions: entry.directions },
    ]),
  );
}

/** A skill the best directions need counts as more unknown: `unknown` (0..1) is lifted by up to IMPORTANCE_FACTOR of itself. */
export function importanceBoost(unknown: number, importance: number): number {
  return unknown * IMPORTANCE_FACTOR * importance;
}

/** One line for the question, or null when nothing in the forecast asks for this skill. */
export function reasonText(
  skillId: string,
  importance: Importance | undefined,
): string | null {
  if (!importance) return null;

  const name = findSkill(skillId)?.name ?? skillId;

  return `Зачем спрашиваю: данных по навыку «${name}» у меня нет, а он нужен для «${importance.directions.slice(0, 2).join('», «')}» — без него не могу оценить, подходит ли вам это направление.`;
}
