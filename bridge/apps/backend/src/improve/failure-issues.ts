import {
  type FailureCategory,
  type FailureCategoryFigures,
  type FailuresView,
  REPEAT_THRESHOLD,
} from './failures';

// A cause of failures that keeps coming back deserves a task of its own: a diagnosis issue, filed once, that says what repeats, how often, and what to
// do about it. Pure — the service reads the figures and the open issues and files what this picks.

// What the diagnosis issues carry. Not `loop`: a diagnosis is for the owner to read, never for Improve to pick up and «do» by itself.
export const FAILURE_ISSUE_LABEL = 'improve-diagnosis';
export const FAILURE_ISSUE_MARKER = '[Improve: сбои]';
// A cause is filed again only after this long (a closed issue that did not fix it is not reopened by a robot every day).
export const REFILE_AFTER_DAYS = 14;
// Not worth an issue: a provider's bad moment (retried by itself, gone by itself) and what no rule recognised (nothing useful to say).
const NEVER_FILED: ReadonlySet<FailureCategory> = new Set([
  'provider',
  'other',
]);

export const failureIssueTitle = (
  entry: Pick<FailureCategoryFigures, 'label'>,
) => `${FAILURE_ISSUE_MARKER} ${entry.label}`;

export interface PickInput {
  failures: FailuresView;
  /** category → ISO instant it was last filed. */
  filedAt: Record<string, string>;
  /** Titles of the issues that are open on GitHub right now. */
  openTitles: ReadonlySet<string>;
  now: Date;
}

// Causes that repeated (as many times in the last 7 days as the Quality page warns about), were not filed lately and have no open issue.
export function pickCausesToFile({
  failures,
  filedAt,
  openTitles,
  now,
}: PickInput): FailureCategoryFigures[] {
  return failures.categories.filter((entry) => {
    if (NEVER_FILED.has(entry.category)) return false;
    if (entry.lastWeek < REPEAT_THRESHOLD) return false;
    if (openTitles.has(failureIssueTitle(entry))) return false;

    const last = filedAt[entry.category]
      ? Date.parse(filedAt[entry.category])
      : NaN;

    return (
      Number.isNaN(last) ||
      now.getTime() - last >= REFILE_AFTER_DAYS * 24 * 3_600_000
    );
  });
}

export function failureIssueBody(
  entry: FailureCategoryFigures,
  failures: FailuresView,
): string {
  const lines = [
    `Эта причина падений Improve повторилась **${entry.lastWeek} раз за 7 дней** (всего ${entry.count} из ${failures.failed} упавших запусков за ${failures.days} дн.).`,
    '',
    `**Что делать.** ${entry.advice}`,
    '',
    '**Примеры:**',
    ...entry.examples.map(
      (example) =>
        `- запуск #${example.runId}${example.issueNumber === null ? '' : ` (задача #${example.issueNumber})`}, ${example.model}: \`${example.error.replace(/`/g, "'").replace(/\s+/g, ' ').slice(0, 200)}\``,
    ),
    '',
    'Подробности: Improve → Качество → «Почему задачи падают». Это задача для человека: ярлыка `loop` у неё нет, Improve её сам не возьмёт. Закройте, когда причина устранена; если она вернётся, новая задача появится не раньше чем через ' +
      `${REFILE_AFTER_DAYS} дн.`,
    '',
    '_Создано автоматически (Improve → Настройки → «Задачи по повторяющимся сбоям»)._',
  ];

  return lines.join('\n');
}
