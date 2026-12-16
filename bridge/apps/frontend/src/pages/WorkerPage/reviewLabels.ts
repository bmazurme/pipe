import type { WorkerJob } from '../../store/api';
import { MODEL_OPTIONS } from './constants';

type ReviewState = NonNullable<WorkerJob['reviewState']>;

export const REVIEW_STATE_LABEL: Record<ReviewState, string> = {
  passed: 'Замечаний нет',
  unresolved: 'Замечания остались',
  unavailable: 'Проверить не удалось',
};

export const REVIEW_THEME: Record<ReviewState, 'success' | 'warning' | 'info'> = {
  passed: 'success',
  unresolved: 'warning',
  unavailable: 'info',
};

/** One line for the job card: who checks, what came of it and how many times the work was redone. */
export function describeReview(job: Pick<WorkerJob, 'reviewModel' | 'reviewState' | 'reviewRounds' | 'reviewMaxRounds'>): string {
  const who = MODEL_OPTIONS.find((option) => option.value === job.reviewModel)?.content ?? String(job.reviewModel);

  if (!job.reviewState) return `${who} — проверит после выполнения`;
  const redone = job.reviewRounds ? `, переделок: ${job.reviewRounds}` : '';

  return `${who} — ${REVIEW_STATE_LABEL[job.reviewState].toLowerCase()}${redone}`;
}
