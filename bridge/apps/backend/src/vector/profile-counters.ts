import { createHash } from 'node:crypto';

// Turns evidence into levels, with no model: the profile that exists even when every model is down. Sums the weights of a skill's evidence, older work counting
// for less (half after a year), and reads the sum off a log scale. Traces in code never say «5» (mastery is shown, not read from a repository), and
// confidence stays under what an interview or a model can add.

export interface EvidenceRow {
  skillId: string;
  weight: number;
  observedAt: Date;
  hash: string;
}

export interface Counter {
  skillId: string;
  level: number;
  confidence: number;
  evidenceCount: number;
  lastEvidenceAt: Date | null;
}

export const MAX_COUNTER_LEVEL = 4;
export const MAX_COUNTER_CONFIDENCE = 0.5;
const HALF_LIFE_DAYS = 365;
const DAY_MS = 86_400_000;

/** 1 for work done today, 0.5 a year ago, 0.25 two years ago. */
export function decay(observedAt: Date, now: Date): number {
  const days = Math.max(0, (now.getTime() - observedAt.getTime()) / DAY_MS);

  return Math.pow(0.5, days / HALF_LIFE_DAYS);
}

export function levelOf(score: number): number {
  if (score <= 0) return 0;

  return Math.min(
    MAX_COUNTER_LEVEL,
    Math.max(1, Math.round(1.4 * Math.log2(1 + 2 * score))),
  );
}

export function confidenceOf(evidenceCount: number): number {
  return Math.min(
    MAX_COUNTER_CONFIDENCE,
    Math.round((0.1 + 0.07 * evidenceCount) * 100) / 100,
  );
}

export function countersOf(rows: EvidenceRow[], now = new Date()): Counter[] {
  const bySkill = new Map<string, EvidenceRow[]>();

  for (const row of rows) {
    const list = bySkill.get(row.skillId) ?? [];

    list.push(row);
    bySkill.set(row.skillId, list);
  }

  return [...bySkill.entries()]
    .map(([skillId, list]) => {
      const score = list.reduce(
        (sum, row) => sum + row.weight * decay(row.observedAt, now),
        0,
      );
      const last = list.reduce<Date | null>(
        (latest, row) =>
          !latest || row.observedAt > latest ? row.observedAt : latest,
        null,
      );

      return {
        skillId,
        level: levelOf(score),
        confidence: confidenceOf(list.length),
        evidenceCount: list.length,
        lastEvidenceAt: last,
      };
    })
    .sort((a, b) => a.skillId.localeCompare(b.skillId));
}

/** A digest of the evidence set: equal when nothing changed, so an unchanged set is not rebuilt (and no model is asked) again. */
export function evidenceHash(
  rows: Array<{ skillId: string; hash: string }>,
): string {
  const lines = rows.map((row) => `${row.skillId}:${row.hash}`).sort();

  return createHash('sha256').update(lines.join('\n')).digest('hex');
}
