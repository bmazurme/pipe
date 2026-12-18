import { type Taste, affinity } from '../habr/habr-learn';
import type { ForecastLine } from './forecast-text';
import { findSkill } from './taxonomy';

// Which skills a sprint is about, and which material goes to which skill. Pure. The skills are the gaps of the best directions of the latest forecast
// (what is missing for what the owner may become), the nearest horizon and the best direction first; the material comes from a pool of two sources (Habr's
// archive, GitHub), the owner's 👍/👎 on earlier sprints nudging the choice (the same taste model as the Habr digest), and nothing offered before is offered again.

export interface Candidate {
  source: 'habr' | 'github';
  kind: 'article' | 'repo';
  /** The source's own id (Habr article id, `owner/name`). */
  ref: string;
  title: string;
  url: string;
  tags: string[];
  author: string | null;
  /** How well it matches the skill's words, ~0..3. */
  relevance: number;
  minutes: number;
}

export interface Target {
  skillId: string;
  score: number;
  have: number | null;
  need: number | null;
  /** The directions that ask for it, best first. */
  directions: string[];
}

export interface PickedItem {
  target: Target;
  candidate: Candidate;
}

const HORIZON_WEIGHT: Record<number, number> = { 1: 1, 2: 0.8, 3: 0.6 };
const RANK_WEIGHT: Record<number, number> = { 1: 1, 2: 0.5 };
const TASTE_FACTOR = 0.4;
const DIVERSITY_BONUS = 0.5;

export const seenKey = (source: string, ref: string): string =>
  `${source}:${ref}`;

/** The `n` skills most worth working on, the most valuable first. Without a forecast, the weakest measured skills. */
export function targetSkills(
  lines: Array<
    Pick<ForecastLine, 'horizon' | 'rank' | 'directionName' | 'gaps'>
  >,
  profile: Array<{ skillId: string; level: number; confidence: number }>,
  n: number,
): Target[] {
  const byId = new Map<string, Target>();

  for (const line of lines) {
    const weight =
      (HORIZON_WEIGHT[line.horizon] ?? 0.5) * (RANK_WEIGHT[line.rank] ?? 0);

    if (weight === 0) continue;

    for (const gap of line.gaps) {
      if (!findSkill(gap.skillId)) continue;

      const shortfall = gap.need - gap.have;
      const target = byId.get(gap.skillId) ?? {
        skillId: gap.skillId,
        score: 0,
        have: gap.have,
        need: gap.need,
        directions: [],
      };

      target.score += weight * shortfall;

      if (shortfall > (target.need ?? 0) - (target.have ?? 0)) {
        target.have = gap.have;
        target.need = gap.need;
      }

      if (!target.directions.includes(line.directionName))
        target.directions.push(line.directionName);

      byId.set(gap.skillId, target);
    }
  }

  const ranked = [...byId.values()].sort(
    (a, b) => b.score - a.score || a.skillId.localeCompare(b.skillId),
  );

  if (ranked.length < n) {
    const weak = profile
      .filter(
        (skill) =>
          skill.level <= 2 && skill.confidence > 0 && !byId.has(skill.skillId),
      )
      .sort(
        (a, b) =>
          a.level - b.level ||
          b.confidence - a.confidence ||
          a.skillId.localeCompare(b.skillId),
      );

    for (const skill of weak) {
      if (ranked.length >= n) break;

      ranked.push({
        skillId: skill.skillId,
        score: (3 - skill.level) * 0.1,
        have: skill.level,
        need: null,
        directions: [],
      });
    }
  }

  return ranked.slice(0, n);
}

/** One item per skill (in the order of `targets`): the best unseen candidate, with a small bonus for a source not used yet in this sprint so both sources of the pool get a say. */
export function pickItems(
  targets: Target[],
  candidates: Map<string, Candidate[]>,
  taste: Taste,
  seen: Set<string>,
): PickedItem[] {
  const picked: PickedItem[] = [];
  const used = new Set<string>();
  const sources = new Set<string>();

  for (const target of targets) {
    let best: { candidate: Candidate; score: number } | null = null;

    for (const candidate of candidates.get(target.skillId) ?? []) {
      const key = seenKey(candidate.source, candidate.ref);

      if (seen.has(key) || used.has(key)) continue;

      const score =
        candidate.relevance +
        TASTE_FACTOR * affinity(candidate, taste) +
        (sources.has(candidate.source) ? 0 : DIVERSITY_BONUS);

      if (!best || score > best.score) best = { candidate, score };
    }

    if (!best) continue;

    used.add(seenKey(best.candidate.source, best.candidate.ref));
    sources.add(best.candidate.source);
    picked.push({ target, candidate: best.candidate });
  }

  return picked;
}
