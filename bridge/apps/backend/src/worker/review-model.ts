import { runsOnCodex } from './codex-models';
import { JobModel } from './entities/job.entity';

// The check of a result by a second model (Job.reviewModel, worker/src/review.ts). What may be asked for, in one place.

// How many times the main model may redo the work after the reviewer's remarks, when the owner did not say.
export const REVIEW_DEFAULT_ROUNDS = 1;
// The most it may be asked for: every round is another run of both models.
export const REVIEW_MAX_ROUNDS = 3;

export function reviewRoundsOf(maxRounds: number | null | undefined): number {
  return maxRounds == null
    ? REVIEW_DEFAULT_ROUNDS
    : Math.min(Math.max(Math.trunc(maxRounds), 0), REVIEW_MAX_ROUNDS);
}

// Why this reviewer cannot check this job, or null when it can. A check by the same model that made the work is not an independent look
// (a 'custom' server is told apart by its key, so two different custom servers are two different models).
export function whyReviewerUnusable(
  job: { model: JobModel; providerCredentialId?: number | null },
  review: { model: JobModel; providerCredentialId?: number | null },
): string | null {
  if (runsOnCodex(review.model)) {
    return 'Codex (и GPT, который идёт через него) не может проверять результат: его вход выдаётся одному запуску и не делится на два';
  }

  if (review.model === JobModel.Custom && review.providerCredentialId == null) {
    return 'Для проверки своей моделью (custom) нужен ключ её сервера';
  }

  const sameModel = review.model === job.model;
  const sameServer =
    review.model !== JobModel.Custom ||
    (job.providerCredentialId ?? null) ===
      (review.providerCredentialId ?? null);

  if (sameModel && sameServer) {
    return 'Проверять должна другая модель, не та, что делает задачу';
  }

  return null;
}
