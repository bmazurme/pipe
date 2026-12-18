import type { Direction } from './directions';
import { type FitResult, type ProfileSkill, fitOf } from './gap';
import { INTEREST_BONUS } from './interests';
import { type Demand, type Horizon, scoreOf } from './signals';

export interface Ranked {
  direction: Direction;
  fit: FitResult;
  demand: Demand;
  score: number;
  /** 1 = the best for this horizon. */
  rank: number;
}

const NO_DEMAND: Demand = { demand: null, momentum: null, sources: [] };

/** The directions in the order of a horizon: fit to today's profile against what the market wants, weighted by how far ahead we look. Ties by id, so a rerun gives the same list. */
export function rankFor(
  directions: readonly Direction[],
  profile: Map<string, ProfileSkill>,
  demand: Map<string, Demand>,
  horizon: Horizon,
  interests: ReadonlySet<string> = new Set(),
): Ranked[] {
  return directions
    .map((direction) => {
      const fit = fitOf(direction, profile);
      const market = demand.get(direction.id) ?? NO_DEMAND;

      return {
        direction,
        fit,
        demand: market,
        score: Math.min(
          1,
          scoreOf(fit.fit, market.demand, market.momentum, horizon) +
            (interests.has(direction.id) ? INTEREST_BONUS : 0),
        ),
        rank: 0,
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score || a.direction.id.localeCompare(b.direction.id),
    )
    .map((entry, index) => ({ ...entry, rank: index + 1 }));
}
