// What Improve's runs cost, and how much of it bought nothing. Pure: the service reads the runs of a period with the cost their worker job reported
// (the Claude CLI's own figure — an API-price equivalent, not necessarily what a subscription plan was charged), this sums them up by kind, model,
// week and failure cause. The point is the one number the quality tab did not show: money spent on runs that ended without a pull request.

import { classifyFailure, FAILURE_CATEGORIES } from './failures';
import type { FailureCategory } from './failures';

export interface CostRunRow {
  id: number;
  kind: string;
  issueNumber: number | null;
  model: string;
  status: string;
  error: string | null;
  createdAt: Date;
  /** What the run's worker job reported; null when the job reported none (a local model, a job that never ran). */
  costUsd: number | null;
}

// A run that ended without anything to show: the work is gone. An analysis that finished, a pull request, a CI fix are not waste.
const WASTED_STATUSES = new Set(['failed', 'no_changes', 'cancelled']);

export interface CostByKind {
  kind: string;
  runs: number;
  usd: number;
}

export interface CostByModel {
  model: string;
  runs: number;
  /** Runs of this model that reported a cost. */
  priced: number;
  usd: number;
  wastedUsd: number;
  /** usd / priced, null when none reported a cost. */
  avgUsd: number | null;
}

export interface CostByCause {
  category: FailureCategory;
  label: string;
  runs: number;
  usd: number;
}

export interface CostByWeek {
  /** Monday of the week, YYYY-MM-DD (UTC). */
  weekStart: string;
  usd: number;
  wastedUsd: number;
}

export interface CostExpensiveRun {
  runId: number;
  issueNumber: number | null;
  kind: string;
  model: string;
  status: string;
  usd: number;
  at: string;
}

export interface CostView {
  days: number;
  runs: number;
  /** Runs that reported a cost; the rest are not in the sums. */
  priced: number;
  totalUsd: number;
  wastedUsd: number;
  /** wasted / total (0–1), null when nothing was spent. */
  wastedShare: number | null;
  byKind: CostByKind[];
  byModel: CostByModel[];
  /** Where the wasted money went, by failure cause (a no-changes or cancelled run counts under «other»). */
  wastedByCause: CostByCause[];
  byWeek: CostByWeek[];
  /** The last 7 days against the 7 before them. */
  lastWeekUsd: number;
  previousWeekUsd: number;
  /** The few most expensive runs of the period. */
  priciest: CostExpensiveRun[];
}

const WEEK_MS = 7 * 24 * 60 * 60_000;
const PRICIEST = 5;
const round = (value: number) => Math.round(value * 10_000) / 10_000;

function mondayOf(date: Date): string {
  const day = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );

  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));

  return day.toISOString().slice(0, 10);
}

export function summarizeCost(
  rows: CostRunRow[],
  days: number,
  now: Date = new Date(),
): CostView {
  const since = now.getTime() - days * 24 * 60 * 60_000;
  const inPeriod = rows.filter((row) => row.createdAt.getTime() >= since);
  const priced = inPeriod.filter(
    (row): row is CostRunRow & { costUsd: number } => row.costUsd !== null,
  );
  const wasted = priced.filter((row) => WASTED_STATUSES.has(row.status));
  const sum = (list: { costUsd: number }[]) =>
    list.reduce((total, row) => total + row.costUsd, 0);
  const totalUsd = sum(priced);
  const wastedUsd = sum(wasted);

  const kinds = new Map<string, CostByKind>();

  for (const row of priced) {
    const entry = kinds.get(row.kind) ?? { kind: row.kind, runs: 0, usd: 0 };

    entry.runs += 1;
    entry.usd += row.costUsd;
    kinds.set(row.kind, entry);
  }

  const models = new Map<string, CostByModel>();

  for (const row of inPeriod) {
    const entry = models.get(row.model) ?? {
      model: row.model,
      runs: 0,
      priced: 0,
      usd: 0,
      wastedUsd: 0,
      avgUsd: null,
    };

    entry.runs += 1;
    if (row.costUsd !== null) {
      entry.priced += 1;
      entry.usd += row.costUsd;
      if (WASTED_STATUSES.has(row.status)) entry.wastedUsd += row.costUsd;
    }
    models.set(row.model, entry);
  }

  const causes = new Map<FailureCategory, CostByCause>();

  for (const row of wasted) {
    const category = classifyFailure(row);
    const entry = causes.get(category) ?? {
      category,
      label: FAILURE_CATEGORIES[category].label,
      runs: 0,
      usd: 0,
    };

    entry.runs += 1;
    entry.usd += row.costUsd;
    causes.set(category, entry);
  }

  const weeks = new Map<string, CostByWeek>();

  for (const row of priced) {
    const key = mondayOf(row.createdAt);
    const entry = weeks.get(key) ?? { weekStart: key, usd: 0, wastedUsd: 0 };

    entry.usd += row.costUsd;
    if (WASTED_STATUSES.has(row.status)) entry.wastedUsd += row.costUsd;
    weeks.set(key, entry);
  }

  const inWindow = (from: number, to: number) =>
    sum(
      priced.filter((row) => {
        const at = row.createdAt.getTime();

        return at >= from && at < to;
      }),
    );

  return {
    days,
    runs: inPeriod.length,
    priced: priced.length,
    totalUsd: round(totalUsd),
    wastedUsd: round(wastedUsd),
    wastedShare: totalUsd > 0 ? wastedUsd / totalUsd : null,
    byKind: [...kinds.values()]
      .map((entry) => ({ ...entry, usd: round(entry.usd) }))
      .sort((a, b) => b.usd - a.usd || a.kind.localeCompare(b.kind)),
    byModel: [...models.values()]
      .map((entry) => ({
        ...entry,
        usd: round(entry.usd),
        wastedUsd: round(entry.wastedUsd),
        avgUsd: entry.priced > 0 ? round(entry.usd / entry.priced) : null,
      }))
      .sort((a, b) => b.usd - a.usd || a.model.localeCompare(b.model)),
    wastedByCause: [...causes.values()]
      .map((entry) => ({ ...entry, usd: round(entry.usd) }))
      .sort((a, b) => b.usd - a.usd || a.label.localeCompare(b.label)),
    byWeek: [...weeks.values()]
      .map((entry) => ({
        ...entry,
        usd: round(entry.usd),
        wastedUsd: round(entry.wastedUsd),
      }))
      .sort((a, b) => a.weekStart.localeCompare(b.weekStart)),
    lastWeekUsd: round(inWindow(now.getTime() - WEEK_MS, now.getTime() + 1)),
    previousWeekUsd: round(
      inWindow(now.getTime() - 2 * WEEK_MS, now.getTime() - WEEK_MS),
    ),
    priciest: [...priced]
      .sort((a, b) => b.costUsd - a.costUsd || b.id - a.id)
      .slice(0, PRICIEST)
      .map((row) => ({
        runId: row.id,
        issueNumber: row.issueNumber,
        kind: row.kind,
        model: row.model,
        status: row.status,
        usd: round(row.costUsd),
        at: row.createdAt.toISOString(),
      })),
  };
}
