import { Job, JobModel } from '../entities/job.entity';
import { JobResponseDto } from './job-response.dto';
import { ClaimedCodexDto } from './codex-credential.dto';
import { ClaimedProviderDto } from './provider-credential-response.dto';

// Used only by WorkerController.claim — the one route that hands the
// worker process an actual Claude credential value, never exposed through
// the human-facing job routes (JobResponseDto only ever carries the
// credential's id, never its token). The attached context's text travels the
// same way: only here, never in the human-facing responses.
// What the worker needs to run the check by the second model: who, how many redos, and the reviewer's own credentials (never in the human-facing responses).
export class ClaimedReviewDto {
  model: JobModel;
  maxRounds: number;
  claudeToken: string | null;
  provider: ClaimedProviderDto | null;
}

export class ClaimedJobResponseDto extends JobResponseDto {
  // The check of the result by a second model, or null = none asked: the job runs as it always did.
  review: ClaimedReviewDto | null;
  claudeToken: string | null;
  // The API key (and optional endpoint/model) for a gpt/deepseek/qwen job, resolved from the account's stored keys;
  // null when there is none (the worker then falls back to its own environment, as before).
  provider: ClaimedProviderDto | null;
  // A Codex job's leased ChatGPT sign-in; the worker hands it back (CodexCredentialsController.release) when the run ends.
  codex: ClaimedCodexDto | null;
  context: string | null;
  history: string | null;
  // Public key (PEM) to encrypt the result parcel with before uploading it, or null.
  resultPublicKey: string | null;

  static fromEntityWithToken(
    job: Job,
    claudeToken: string | null,
    provider: ClaimedProviderDto | null = null,
    codex: ClaimedCodexDto | null = null,
    review: ClaimedReviewDto | null = null,
  ): ClaimedJobResponseDto {
    return {
      ...JobResponseDto.fromEntity(job),
      review,
      claudeToken,
      provider,
      codex,
      context: job.contextText ?? null,
      history: job.historyText ?? null,
      resultPublicKey: job.resultPublicKey ?? null,
    };
  }
}
