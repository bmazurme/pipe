// Why Improve's runs fail, in numbers. Pure: the service reads the runs of a period, this sorts every failed one into a cause the owner can act on and
// counts them. Without it the only way to know why tasks fail was to open the cards one by one — and the same cause (a check that cannot run in the
// worker's sandbox, a token without a right, a limit) repeated for days unnoticed.

import {
  isTransientFailure,
  LOST_MESSAGE,
  SHUTDOWN_FAILURE_MESSAGE,
} from '../worker/infra-failure';
import { PREPARE_ABANDONED_ERROR } from './improve-shared';

export type FailureCategory =
  | 'infra' // the worker was lost or stopped, bridge restarted in the middle of a step
  | 'provider' // the model's provider had a bad moment (5xx, overloaded, connection)
  | 'limit' // the plan's usage limit, a rate limit, no credit
  | 'auth' // a rejected key or token (the model's, or GitHub's)
  | 'github-rights' // the GitHub token lacks a permission
  | 'check' // the check before the pull request stayed red
  | 'size' // the result is too big to publish
  | 'no-result' // the job ended without a result
  | 'prepare' // the snapshot could not be made
  | 'other';

export interface FailureCategoryInfo {
  label: string;
  /** What the owner can do about it, in one sentence. */
  advice: string;
}

export const FAILURE_CATEGORIES: Record<FailureCategory, FailureCategoryInfo> =
  {
    infra: {
      label: 'Сбой инфраструктуры',
      advice:
        'Worker потерян или остановлен, либо bridge перезапускался: такие запуски повторяются сами один раз; если их много — смотрите дрейф и перезапуски на странице «Платы».',
    },
    provider: {
      label: 'Сбой провайдера модели',
      advice:
        'Anthropic/OpenAI ответили ошибкой 5xx или перегрузкой. Пройдёт само; если повторяется — включите запасную модель или ключ.',
    },
    limit: {
      label: 'Лимит или кредиты',
      advice:
        'Кончился лимит плана или кредиты ключа. Добавьте второй ключ в пул или отложите несрочные запуски до сброса окна.',
    },
    auth: {
      label: 'Ключ или токен отклонён',
      advice:
        'Ключ модели или токен недействителен или отключён. Проверьте его на странице Worker → Credentials и замените.',
    },
    'github-rights': {
      label: 'У токена GitHub не хватает прав',
      advice:
        'Нужны Issues, Pull requests, Contents (запись) и Checks (чтение) для LOOP_GITHUB_TOKEN.',
    },
    check: {
      label: 'Проверка перед PR не прошла',
      advice:
        'Код не прошёл lint/тесты в песочнице worker. Если так падает всё подряд — проверка не может работать в песочнице (установка, сеть); смотрите вывод в карточке.',
    },
    size: {
      label: 'Слишком большой результат',
      advice:
        'Модель изменила слишком много файлов или байтов. Разбейте задачу на части.',
    },
    'no-result': {
      label: 'У задачи нет результата',
      advice:
        'Worker закончил, но результата нет. Посмотрите лог задачи worker.',
    },
    prepare: {
      label: 'Не удалось подготовить снимок',
      advice:
        'Не скачался или не собрался снимок репозитория (GitHub, сеть bridge). Повторите запуск.',
    },
    other: {
      label: 'Другое',
      advice:
        'Причина не распознана — откройте карточку запуска и посмотрите текст ошибки.',
    },
  };

const LIMIT =
  /usage limit|rate limit|limit reached|credit balance|quota|exceeded your/i;
const AUTH =
  /Failed to authenticate|\b401\b|\b403\b|has disabled Claude subscription access|invalid x-api-key|authentication/i;

export function classifyFailure(run: {
  error: string | null;
  failureCause?: string | null;
}): FailureCategory {
  const error = run.error ?? '';

  if (!error) return 'other';
  if (error === PREPARE_ABANDONED_ERROR) return 'prepare';
  if (
    error === SHUTDOWN_FAILURE_MESSAGE ||
    error === LOST_MESSAGE ||
    /перезапуск|перезапускался/i.test(error)
  )
    return 'infra';
  if (/Resource not accessible by personal access token/i.test(error))
    return 'github-rights';
  if (LIMIT.test(error)) return 'limit';
  if (AUTH.test(error)) return 'auth';
  if (isTransientFailure({ errorMessage: error })) return 'provider';
  if (/Проверка перед PR не прошла/i.test(error)) return 'check';
  if (/Слишком много изменённых файлов|Слишком большой результат/i.test(error))
    return 'size';
  if (/нет результата/i.test(error)) return 'no-result';
  if (/подготов|snapshot|снимок/i.test(error)) return 'prepare';

  return 'other';
}

export interface FailureRunRow {
  id: number;
  kind: string;
  issueNumber: number | null;
  model: string;
  status: string;
  error: string | null;
  failureCause?: string | null;
  createdAt: Date;
}

export interface FailureExample {
  runId: number;
  issueNumber: number | null;
  model: string;
  at: string;
  error: string;
}

export interface FailureCategoryFigures {
  category: FailureCategory;
  label: string;
  advice: string;
  count: number;
  /** Share of all failed runs of the period (0–1). */
  share: number;
  /** Failures of this cause in the last 7 days. */
  lastWeek: number;
  /** The newest few. */
  examples: FailureExample[];
}

export interface FailureModelFigures {
  model: string;
  runs: number;
  failed: number;
  /** failed / runs (0–1). */
  failureRate: number;
}

export interface FailuresView {
  days: number;
  runs: number;
  failed: number;
  /** failed / runs, null when there were no runs. */
  failureRate: number | null;
  categories: FailureCategoryFigures[];
  byModel: FailureModelFigures[];
  /** Causes that keep coming back: at least REPEAT_THRESHOLD failures in the last 7 days — said in a sentence each. */
  repeating: string[];
}

export const REPEAT_THRESHOLD = 3;
const WEEK_MS = 7 * 24 * 60 * 60_000;
const EXAMPLES = 3;
const MAX_EXAMPLE_CHARS = 300;

// The error of a run is often long (the tail of a check's output): an example shows the part a person reads first.
const shorten = (text: string) =>
  text.length > MAX_EXAMPLE_CHARS
    ? `${text.slice(0, MAX_EXAMPLE_CHARS)}…`
    : text;

export function summarizeFailures(
  rows: FailureRunRow[],
  days: number,
  now: Date = new Date(),
): FailuresView {
  const since = now.getTime() - days * 24 * 60 * 60_000;
  const inPeriod = rows.filter((row) => row.createdAt.getTime() >= since);
  const failed = inPeriod
    .filter((row) => row.status === 'failed')
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const weekStart = now.getTime() - WEEK_MS;
  const groups = new Map<FailureCategory, FailureRunRow[]>();

  for (const row of failed) {
    const category = classifyFailure(row);

    groups.set(category, [...(groups.get(category) ?? []), row]);
  }

  const categories: FailureCategoryFigures[] = [...groups.entries()]
    .map(([category, list]) => ({
      category,
      label: FAILURE_CATEGORIES[category].label,
      advice: FAILURE_CATEGORIES[category].advice,
      count: list.length,
      share: failed.length > 0 ? list.length / failed.length : 0,
      lastWeek: list.filter((row) => row.createdAt.getTime() >= weekStart)
        .length,
      examples: list.slice(0, EXAMPLES).map((row) => ({
        runId: row.id,
        issueNumber: row.issueNumber,
        model: row.model,
        at: row.createdAt.toISOString(),
        error: shorten(row.error ?? ''),
      })),
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  const models = new Map<string, { runs: number; failed: number }>();

  for (const row of inPeriod) {
    const entry = models.get(row.model) ?? { runs: 0, failed: 0 };

    entry.runs += 1;
    if (row.status === 'failed') entry.failed += 1;
    models.set(row.model, entry);
  }

  const byModel = [...models.entries()]
    .map(([model, { runs, failed: failedCount }]) => ({
      model,
      runs,
      failed: failedCount,
      failureRate: runs > 0 ? failedCount / runs : 0,
    }))
    .sort((a, b) => b.runs - a.runs || a.model.localeCompare(b.model));

  const repeating = categories
    .filter(
      (entry) =>
        entry.lastWeek >= REPEAT_THRESHOLD && entry.category !== 'other',
    )
    .map(
      (entry) =>
        `«${entry.label}» — ${entry.lastWeek} раз за 7 дней. ${entry.advice}`,
    );

  return {
    days,
    runs: inPeriod.length,
    failed: failed.length,
    failureRate: inPeriod.length > 0 ? failed.length / inPeriod.length : null,
    categories,
    byModel,
    repeating,
  };
}
