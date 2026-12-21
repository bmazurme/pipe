import { findDirection } from './directions';
import type { Gap } from './gap';
import { findSkill } from './taxonomy';

// The check of a forecast against what happened (VECTOR-PLAN.md, point 6 and stage 6). Every forecast run is kept; a quarter later the run of then is put next
// to the run of now. This is a comparison, not a score of accuracy: nobody can say a forecast «was right» about a market after three months. What it can say
// honestly is: did the direction we put first stay first, did the gaps we named close, did the sprints work on them. Pure.

export const MIN_AGE_DAYS = 60;
export const TARGET_AGE_DAYS = 90;
const DAY_MS = 86_400_000;

export interface RunLine {
  horizon: number;
  rank: number;
  directionId: string;
  fit: number;
  score: number;
  probability: number | null;
  /** The measured skills below what the direction asks, as they were in that run. */
  gaps: Gap[];
}

export interface RunView {
  runAt: Date;
  lines: RunLine[];
}

export interface SkillNow {
  id: string;
  level: number;
  confidence: number;
}

export interface ItemView {
  skillId: string;
  /** When the sprint of the item was made. */
  sprintAt: Date;
  doneAt: Date | null;
}

export type Verdict = 'held' | 'moved' | 'fell' | 'gone';

export interface GapCheck {
  skillId: string;
  name: string;
  then: number;
  need: number;
  /** Null: the skill has no data now (the profile lost it). */
  now: number | null;
  closed: boolean;
}

export interface HorizonCheck {
  horizon: number;
  directionId: string;
  directionName: string;
  thenFit: number;
  thenProbability: number | null;
  /** Null when the direction is not in the kept top of the run of now. */
  nowRank: number | null;
  nowFit: number | null;
  topNowId: string | null;
  topNowName: string | null;
  verdict: Verdict;
  gaps: GapCheck[];
}

export interface SprintCheck {
  /** Items of the sprints made between the two runs. */
  items: number;
  done: number;
  /** The same, for the skills that were gaps of a first place. */
  onGaps: number;
  doneOnGaps: number;
}

export interface BacktestReport {
  ready: boolean;
  /** Why not ready, in words. */
  reason: string | null;
  thenAt: Date | null;
  nowAt: Date | null;
  days: number;
  horizons: HorizonCheck[];
  sprints: SprintCheck;
}

const EMPTY_SPRINTS: SprintCheck = {
  items: 0,
  done: 0,
  onGaps: 0,
  doneOnGaps: 0,
};

function notReady(
  reason: string,
  thenAt: Date | null = null,
  nowAt: Date | null = null,
): BacktestReport {
  return {
    ready: false,
    reason,
    thenAt,
    nowAt,
    days: 0,
    horizons: [],
    sprints: EMPTY_SPRINTS,
  };
}

/** The run of then: at least MIN_AGE_DAYS before the latest one, the nearest to TARGET_AGE_DAYS. Null when no run is old enough. */
export function pickBaseline(runs: Date[]): { then: Date; now: Date } | null {
  if (runs.length === 0) return null;

  const sorted = [...runs].sort((a, b) => b.getTime() - a.getTime());
  const now = sorted[0];
  const old = sorted.filter(
    (run) => (now.getTime() - run.getTime()) / DAY_MS >= MIN_AGE_DAYS,
  );

  if (old.length === 0) return null;

  const distance = (run: Date) =>
    Math.abs((now.getTime() - run.getTime()) / DAY_MS - TARGET_AGE_DAYS);

  return {
    then: old.reduce((best, run) =>
      distance(run) < distance(best) ? run : best,
    ),
    now,
  };
}

/** Sprint items made between two runs, and how many of them were done. */
export function sprintCheck(
  items: ItemView[],
  from: Date,
  to: Date,
  gapSkills: ReadonlySet<string>,
): SprintCheck {
  const inside = items.filter(
    (item) => item.sprintAt >= from && item.sprintAt <= to,
  );
  const onGaps = inside.filter((item) => gapSkills.has(item.skillId));

  return {
    items: inside.length,
    done: inside.filter((item) => item.doneAt !== null).length,
    onGaps: onGaps.length,
    doneOnGaps: onGaps.filter((item) => item.doneAt !== null).length,
  };
}

export function verdictOf(nowRank: number | null): Verdict {
  if (nowRank === null) return 'gone';
  if (nowRank === 1) return 'held';

  return nowRank <= 3 ? 'moved' : 'fell';
}

export function backtestOf(input: {
  runs: RunView[];
  skills: SkillNow[];
  items: ItemView[];
}): BacktestReport {
  const baseline = pickBaseline(input.runs.map((run) => run.runAt));

  if (input.runs.length === 0) {
    return notReady('Прогнозов ещё не было: /vector_forecast');
  }

  const latest = input.runs.reduce((a, b) => (b.runAt > a.runAt ? b : a));

  if (!baseline) {
    const first = input.runs.reduce((a, b) => (b.runAt < a.runAt ? b : a));
    const age = Math.floor(
      (latest.runAt.getTime() - first.runAt.getTime()) / DAY_MS,
    );

    return notReady(
      `Нужны два прогноза с разницей от ${MIN_AGE_DAYS} дней; сейчас между первым и последним ${age}.`,
      first.runAt,
      latest.runAt,
    );
  }

  const then = input.runs.find(
    (run) => run.runAt.getTime() === baseline.then.getTime(),
  );

  if (!then) return notReady('Старый прогноз не нашёлся.');

  const levelNow = new Map(
    input.skills.map((skill) => [skill.id, skill.level]),
  );
  const gapSkills = new Set<string>();
  const horizons: HorizonCheck[] = [];

  for (const horizon of [
    ...new Set(then.lines.map((line) => line.horizon)),
  ].sort((a, b) => a - b)) {
    const first = then.lines.find(
      (line) => line.horizon === horizon && line.rank === 1,
    );

    if (!first) continue;

    const nowLines = latest.lines.filter((line) => line.horizon === horizon);
    const same = nowLines.find(
      (line) => line.directionId === first.directionId,
    );
    const top = nowLines.find((line) => line.rank === 1);

    for (const gap of first.gaps) gapSkills.add(gap.skillId);

    horizons.push({
      horizon,
      directionId: first.directionId,
      directionName:
        findDirection(first.directionId)?.name ?? first.directionId,
      thenFit: first.fit,
      thenProbability: first.probability,
      nowRank: same?.rank ?? null,
      nowFit: same?.fit ?? null,
      topNowId: top?.directionId ?? null,
      topNowName: top
        ? (findDirection(top.directionId)?.name ?? top.directionId)
        : null,
      verdict: verdictOf(same?.rank ?? null),
      gaps: first.gaps.map((gap) => {
        const now = levelNow.get(gap.skillId) ?? null;

        return {
          skillId: gap.skillId,
          name: findSkill(gap.skillId)?.name ?? gap.skillId,
          then: gap.have,
          need: gap.need,
          now,
          closed: now !== null && now >= gap.need,
        };
      }),
    });
  }

  return {
    ready: true,
    reason: null,
    thenAt: baseline.then,
    nowAt: baseline.now,
    days: Math.round(
      (baseline.now.getTime() - baseline.then.getTime()) / DAY_MS,
    ),
    horizons,
    sprints: sprintCheck(input.items, baseline.then, baseline.now, gapSkills),
  };
}

/** `2027-Q1` of a local date (`YYYY-MM-DD`): the quarterly report goes out once per such key. */
export function quarterKey(localDate: string): string {
  const [year, month] = localDate.split('-');

  return `${year}-Q${Math.floor((Number(month) - 1) / 3) + 1}`;
}
