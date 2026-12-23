import { ApiProperty } from '@nestjs/swagger';

import type { ClaudeRunUsage } from '../claude-limits';
import {
  Job,
  JobModel,
  JobStatus,
  type ReviewState,
} from '../entities/job.entity';

export class JobResponseDto {
  id: number;
  sourceFileId: number | null;
  resultFileId: number | null;
  model: JobModel;
  claudeCredentialId: number | null;
  // The stored token the run actually used (also a fallback one), or null.
  usedClaudeCredentialName: string | null;
  providerCredentialId: number | null;
  // The worker that took it, and the one it was pinned to (null = any).
  workerId: number | null;
  targetWorkerId: number | null;
  // A capability a worker needs to take it (e.g. 'fusion'), or null.
  requiredCapability: string | null;
  // The second model that checks the result, or null = no check (worker/src/review.ts).
  reviewModel: JobModel | null;
  // How many times the main model may redo the work after remarks; null when there is no check.
  reviewMaxRounds: number | null;
  // How the check ended once the worker reported it, or null; and what was said, for a person.
  reviewState: ReviewState | null;
  reviewRounds: number | null;
  reviewSummary: string | null;
  // The attached context's name, or null — never its text (see ClaimedJobResponseDto).
  contextName: string | null;
  // How many earlier runs' outcomes were mixed in, or null when none were.
  historyCount: number | null;
  // The task the job works on (parcel taskKey, or `file:<id>`), or null for older jobs.
  taskKey: string | null;
  // The run's time limit in seconds chosen at launch, or null = the worker's own setting.
  timeoutSec: number | null;
  // Seconds added to that limit while the job ran, or null.
  extraTimeoutSec: number | null;
  status: JobStatus;
  logs: string;
  // Only with ?logsFrom=N: then `logs` holds just the characters after the first N,
  // and this is the whole log's length in characters.
  logsLength?: number;
  errorMessage: string | null;
  // Tokens and cost of a Claude run, or null.
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  usage: ClaudeRunUsage | null;
  workerName: string | null;
  claimedAt: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  cancelRequestedAt: Date | null;
  // Queued job: not handed to a worker before this moment; null = right away.
  notBefore: Date | null;
  // The failed job this one automatically started over (R4), or null.
  autoRetryOfId: number | null;
  // The spare models still to try if this job's provider refuses or runs out (null = none), and the failed job a spare model took over from.
  fallbackModels: JobModel[] | null;
  fallbackOfId: number | null;
  createdAt: Date;
  updatedAt: Date;

  static fromEntity(job: Job): JobResponseDto {
    return {
      id: job.id,
      sourceFileId: job.sourceFileId,
      resultFileId: job.resultFileId,
      model: job.model,
      claudeCredentialId: job.claudeCredentialId,
      usedClaudeCredentialName: job.usedClaudeCredentialName ?? null,
      providerCredentialId: job.providerCredentialId ?? null,
      workerId: job.workerId ?? null,
      targetWorkerId: job.targetWorkerId ?? null,
      requiredCapability: job.requiredCapability ?? null,
      reviewModel: job.reviewModel ?? null,
      reviewMaxRounds: job.reviewMaxRounds ?? null,
      reviewState: job.reviewState ?? null,
      reviewRounds: job.reviewRounds ?? null,
      reviewSummary: job.reviewSummary ?? null,
      contextName: job.contextName ?? null,
      historyCount: job.historyCount ?? null,
      taskKey: job.taskKey ?? null,
      timeoutSec: job.timeoutSec ?? null,
      extraTimeoutSec: job.extraTimeoutSec ?? null,
      status: job.status,
      // Undefined when the list query deliberately skipped the column.
      logs: job.logs ?? '',
      errorMessage: job.errorMessage,
      usage: job.usage ?? null,
      workerName: job.workerName,
      claimedAt: job.claimedAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      cancelRequestedAt: job.cancelRequestedAt,
      notBefore: job.notBefore ?? null,
      autoRetryOfId: job.autoRetryOfId ?? null,
      fallbackModels: job.fallbackModels ?? null,
      fallbackOfId: job.fallbackOfId ?? null,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }
}
