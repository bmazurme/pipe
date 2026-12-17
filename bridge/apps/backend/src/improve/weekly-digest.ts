import type { FailuresView } from './failures';

// The Monday message about the week of Improve that just ended: what was done, what failed and why, what waits for the owner. Pure — the service reads
// the rows and sends the text. null = nothing happened worth a message.

export interface DigestRun {
  kind: string;
  status: string;
  createdAt: Date;
}

export interface DigestOutcome {
  state: 'open' | 'merged' | 'closed';
  openedAt: Date;
  mergedAt: Date | null;
  closedAt: Date | null;
  costUsd: number | null;
}

export interface DigestInput {
  runs: DigestRun[];
  outcomes: DigestOutcome[];
  /** Failure figures for the same period (summarizeFailures). */
  failures: FailuresView;
  days: number;
  now: Date;
}

const DAY_MS = 24 * 3_600_000;
// A pull request that has waited this long for a decision is named in the message.
const STALE_PR_DAYS = 3;
const MAX_CAUSES = 3;

const percent = (value: number) => `${Math.round(value * 100)} %`;
const usd = (value: number) => `$${value.toFixed(2)}`;

export function weeklyDigest({
  runs,
  outcomes,
  failures,
  days,
  now,
}: DigestInput): string | null {
  const since = now.getTime() - days * DAY_MS;
  const inPeriod = runs.filter((run) => run.createdAt.getTime() >= since);

  if (inPeriod.length === 0) return null;

  const count = (...statuses: string[]) =>
    inPeriod.filter((run) => statuses.includes(run.status)).length;
  const opened = count('pr_open', 'pr_updated');
  const noChanges = count('no_changes');
  const analyses = inPeriod.filter((run) => run.kind === 'analysis').length;
  const merged = outcomes.filter(
    (outcome) => outcome.mergedAt && outcome.mergedAt.getTime() >= since,
  ).length;
  const closedUnmerged = outcomes.filter(
    (outcome) =>
      outcome.state === 'closed' &&
      outcome.closedAt &&
      outcome.closedAt.getTime() >= since,
  ).length;
  const waiting = outcomes.filter((outcome) => outcome.state === 'open');
  const stale = waiting.filter(
    (outcome) =>
      now.getTime() - outcome.openedAt.getTime() >= STALE_PR_DAYS * DAY_MS,
  );
  const spent = outcomes
    .filter((outcome) => outcome.openedAt.getTime() >= since)
    .reduce((sum, outcome) => sum + (outcome.costUsd ?? 0), 0);

  const lines = [
    `📅 Improve: итоги недели (${days} дн.)`,
    `Запусков ${inPeriod.length}${analyses > 0 ? ` (из них анализов ${analyses})` : ''}: PR открыто ${opened}, без изменений ${noChanges}, упало ${failures.failed}${failures.failureRate === null ? '' : ` (${percent(failures.failureRate)})`}.`,
    `Слито PR: ${merged}${closedUnmerged > 0 ? `, закрыто без слияния: ${closedUnmerged}` : ''}${spent > 0 ? `. Потрачено по API-цене ≈ ${usd(spent)}` : ''}.`,
  ];

  if (waiting.length > 0) {
    lines.push(
      '',
      `Ждут вашего решения: ${waiting.length} PR${stale.length > 0 ? `, из них дольше ${STALE_PR_DAYS} дн. — ${stale.length}` : ''}.`,
    );
  }

  const causes = failures.categories.slice(0, MAX_CAUSES);

  if (causes.length > 0) {
    lines.push('', 'Почему падали:');
    for (const cause of causes) lines.push(`• ${cause.label} — ${cause.count}`);
    lines.push(
      '',
      `ЧТО СДЕЛАТЬ: ${causes[0].advice}`,
      'Подробности и примеры: Improve → Качество → «Почему задачи падают».',
    );
  }

  return lines.join('\n');
}
